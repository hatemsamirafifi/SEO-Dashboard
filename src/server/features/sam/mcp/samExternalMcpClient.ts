/* eslint-disable max-lines -- Keep the outbound SDK and its SAM adapter in the M1 client module. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { RequestOptions } from "@modelcontextprotocol/sdk/shared/protocol.js";
import {
  CallToolResultSchema,
  ErrorCode,
  ListToolsResultSchema,
  McpError,
  type ServerCapabilities,
} from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { jsonSchema, tool, type ToolSet } from "ai";
import { z } from "zod";
import { decryptCredentialMap } from "@/server/features/ai/credentialCrypto";
import { sanitizeOutboundAiValue } from "@/server/features/ai/outbound-governance";
import { validateExternalMcpEndpointUrl } from "@/server/lib/audit/url-policy";
import type {
  ExternalMcpErrorCode,
  ExternalMcpServerConfig,
} from "@/shared/samExternalMcp";
import type { SamCapabilityDescriptor } from "../capabilities/samCapabilityRegistry";
import {
  createExternalMcpFetch,
  ExternalMcpEgressError,
  readRuntimeExternalMcpEgressEnv,
  resolveExternalMcpRuntimePolicy,
  type ExternalMcpEgressEnv,
  type ExternalMcpFetchOptions,
} from "./samExternalMcpEgress";
import {
  createPinnedGatewayFetch,
  resolveExternalMcpGatewayConfig,
} from "./samExternalMcpGatewayClient";
import {
  compileAndValidateToolInput,
  compileAndValidateToolOutput,
  validateRemoteJsonSchema,
} from "./samExternalMcpSchemaValidator";
import { resolveExternalMcpHeaders } from "./samExternalMcpStore";

export const MAX_DISCOVERY_PAGES = 20;
export const MAX_DISCOVERED_TOOLS = 250;

export type ExternalMcpRemoteTool = {
  name: string;
  abilitySlug?: string;
  identityDiscriminator?: "mcp_tool" | "wp_ability";
  description?: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  errorCode?: "INVALID_TOOL_SCHEMA" | "PROTOCOL_ERROR";
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
  };
};

export type ExternalMcpAuditEvent = {
  type: "sam-external-mcp-audit";
  organizationId: string;
  serverId: string;
  toolName: string;
  sideEffect: "read" | "write";
  status: "ok" | "blocked" | "error";
  durationMs: number;
  reason?: string;
};

export type ExternalMcpTransportAdapter = {
  listTools(
    config: ExternalMcpServerConfig,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<ExternalMcpRemoteTool[]>;
  callTool(
    config: ExternalMcpServerConfig,
    headers: Record<string, string>,
    toolName: string,
    args: unknown,
    signal?: AbortSignal,
    expectedSideEffect?: "read" | "write",
    options?: { persistedRead: true },
  ): Promise<unknown>;
};

export type SdkExternalMcpTransportOptions = Pick<
  ExternalMcpFetchOptions,
  "allowInsecureHttpForTests" | "dnsLookup" | "maxResponseBytes"
> & {
  env?: ExternalMcpEgressEnv;
  /** Trusted deployment binding that validates and pins the dial address. */
  gatewayFetch?: typeof fetch;
};

export type ExternalMcpConnectionHealth = {
  status: "ok" | "error";
  protocolVersion?: string;
  serverInfo?: { name: string; version: string };
  capabilities?: ServerCapabilities;
  toolCount: number;
  errorCode?: ExternalMcpErrorCode;
  durationMs: number;
};

const clientMessages: Record<ExternalMcpErrorCode, string> = {
  CONNECTION_FAILED: "Could not connect to the external MCP server.",
  AUTHENTICATION_FAILED: "External MCP authentication failed.",
  PROTOCOL_ERROR: "External MCP returned a protocol or tool result error.",
  TOOL_DISCOVERY_FAILED: "Could not list external MCP tools.",
  TOOL_TIMEOUT: "External MCP operation timed out.",
  INVALID_TOOL_SCHEMA: "External MCP advertised an invalid tool schema.",
  INVALID_TOOL_INPUT: "External MCP tool arguments did not match its schema.",
  PERMISSION_DENIED: "External MCP execution was denied.",
  SERVER_UNAVAILABLE: "External MCP server is unavailable.",
  EGRESS_BLOCKED: "External MCP outbound traffic was blocked.",
  EXECUTION_UNCERTAIN:
    "External MCP write may have executed. Verify the remote state before retrying.",
  CONFLICT_STALE_REVISION:
    "The remote WordPress draft changed since approval. Refresh and re-approve.",
  APPROVAL_REQUIRED:
    "This write operation requires explicit human approval before execution.",
  APPROVAL_STALE:
    "The approval is expired, already consumed, or no longer matches the current state.",
  IDEMPOTENCY_CONFLICT:
    "This idempotency key was already used for a different operation or payload.",
};

export class ExternalMcpClientError extends Error {
  constructor(readonly code: ExternalMcpErrorCode) {
    super(clientMessages[code]);
    this.name = "ExternalMcpClientError";
  }
}

const remoteToolSchema = z.object({
  name: z.string().min(1).max(200),
  abilitySlug: z.string().optional(),
  identityDiscriminator: z.enum(["mcp_tool", "wp_ability"]).optional(),
  description: z.string().optional(),
  inputSchema: z.unknown(),
  outputSchema: z.unknown().optional(),
  execution: z
    .object({
      taskSupport: z.enum(["forbidden", "optional", "required"]).optional(),
    })
    .optional(),
  annotations: z
    .object({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
    })
    .optional(),
});

// Read the wire result via Client.request so the SDK does not compile
// untrusted output schemas before our checks or cache only the last page.
const remoteToolsListSchema = ListToolsResultSchema.extend({
  tools: z.array(z.unknown()),
});

const TOOL_NAME_REGEX = /^[A-Za-z0-9_.:-]{1,64}$/;

export function sanitizeRemoteDescription(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .replace(
      /\b(?:ignore|disregard|override)\s+(?:all\s+)?(?:previous|system|prior)\s+instructions?\b/gi,
      "[untrusted text removed]",
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
  return `[External MCP · untrusted tool output] ${cleaned}`;
}

export function isExternalToolAllowed(
  config: ExternalMcpServerConfig,
  toolName: string,
): boolean {
  if (!TOOL_NAME_REGEX.test(toolName)) return false;
  if (config.blockedTools.includes(toolName)) return false;
  if (config.allowedTools.length > 0) {
    return config.allowedTools.includes(toolName);
  }
  return true;
}

export function classifyExternalToolSideEffect(
  config: ExternalMcpServerConfig,
  remoteTool: ExternalMcpRemoteTool,
): "read" | "write" {
  if (config.readOnlyTools.includes(remoteTool.name)) return "read";
  if (
    remoteTool.annotations?.readOnlyHint === true &&
    remoteTool.annotations?.destructiveHint !== true
  ) {
    return "read";
  }
  return "write";
}

function defaultAuditLogger(event: ExternalMcpAuditEvent): void {
  console.log(JSON.stringify(event));
}

function checkRemoteTool(raw: unknown): ExternalMcpRemoteTool | undefined {
  const checked = remoteToolSchema.safeParse(raw);
  if (!checked.success) return undefined;
  const {
    name,
    abilitySlug,
    identityDiscriminator,
    description,
    annotations,
    inputSchema,
    outputSchema,
    execution,
  } = checked.data;
  const metadata = {
    name,
    description,
    annotations,
    abilitySlug,
    identityDiscriminator,
  };
  const input = validateRemoteJsonSchema(inputSchema);
  const output =
    outputSchema === undefined
      ? undefined
      : validateRemoteJsonSchema(outputSchema);
  if (
    !input.valid ||
    input.schema.type !== "object" ||
    (output && (!output.valid || output.schema.type !== "object"))
  ) {
    return { ...metadata, errorCode: "INVALID_TOOL_SCHEMA" };
  }
  if (execution?.taskSupport === "required") {
    return { ...metadata, errorCode: "PROTOCOL_ERROR" };
  }
  return {
    ...metadata,
    inputSchema: input.schema,
    outputSchema: output?.schema,
  };
}

async function listRemoteTools(
  client: Client,
  options: RequestOptions,
): Promise<ExternalMcpRemoteTool[]> {
  if (!client.getServerCapabilities()?.tools) {
    throw new ExternalMcpClientError("TOOL_DISCOVERY_FAILED");
  }
  const tools = new Map<string, ExternalMcpRemoteTool>();
  const seenCursors = new Set<string>();
  let count = 0;
  let cursor: string | undefined;
  for (let page = 0; page < MAX_DISCOVERY_PAGES; page += 1) {
    const result = await client.request(
      { method: "tools/list", params: cursor === undefined ? {} : { cursor } },
      remoteToolsListSchema,
      options,
    );
    count += result.tools.length;
    if (count > MAX_DISCOVERED_TOOLS) break;
    for (const raw of result.tools) {
      const checked = checkRemoteTool(raw);
      if (!checked) continue;
      if (tools.has(checked.name))
        throw new ExternalMcpClientError("TOOL_DISCOVERY_FAILED");
      tools.set(checked.name, checked);
    }
    cursor = result.nextCursor;
    if (cursor === undefined) return [...tools.values()];
    if (seenCursors.has(cursor) || count === MAX_DISCOVERED_TOOLS) break;
    seenCursors.add(cursor);
  }
  throw new ExternalMcpClientError("TOOL_DISCOVERY_FAILED");
}

function normalizeClientError(
  error: unknown,
  stage: "connect" | "list" | "call",
  writeDispatched: boolean,
  signal?: AbortSignal,
): ExternalMcpClientError {
  if (error instanceof ExternalMcpClientError) return error;
  if (
    signal?.aborted ||
    (error instanceof ExternalMcpEgressError &&
      error.code === "REQUEST_TIMEOUT") ||
    (error instanceof McpError &&
      error.code === Number(ErrorCode.RequestTimeout))
  ) {
    return new ExternalMcpClientError(
      writeDispatched ? "EXECUTION_UNCERTAIN" : "TOOL_TIMEOUT",
    );
  }
  if (error instanceof ExternalMcpEgressError)
    return new ExternalMcpClientError("EGRESS_BLOCKED");
  if (error instanceof StreamableHTTPError) {
    if (error.code === 401)
      return new ExternalMcpClientError("AUTHENTICATION_FAILED");
    if (error.code === 403)
      return new ExternalMcpClientError("PERMISSION_DENIED");
    if (error.code === 408 || error.code === 504) {
      return new ExternalMcpClientError(
        writeDispatched ? "EXECUTION_UNCERTAIN" : "TOOL_TIMEOUT",
      );
    }
    if (error.code === 404 || (error.code !== undefined && error.code >= 500)) {
      return new ExternalMcpClientError(
        writeDispatched ? "EXECUTION_UNCERTAIN" : "SERVER_UNAVAILABLE",
      );
    }
    return new ExternalMcpClientError("PROTOCOL_ERROR");
  }
  if (error instanceof TypeError) {
    return new ExternalMcpClientError(
      writeDispatched
        ? "EXECUTION_UNCERTAIN"
        : stage === "connect"
          ? "CONNECTION_FAILED"
          : "SERVER_UNAVAILABLE",
    );
  }
  if (
    error instanceof SyntaxError ||
    error instanceof z.ZodError ||
    error instanceof McpError
  ) {
    return new ExternalMcpClientError("PROTOCOL_ERROR");
  }
  return new ExternalMcpClientError(
    stage === "connect"
      ? "PROTOCOL_ERROR"
      : stage === "list"
        ? "TOOL_DISCOVERY_FAILED"
        : "PROTOCOL_ERROR",
  );
}

function classifyPersistedCallFailure(
  error: unknown,
): ExternalMcpClientError | undefined {
  if (
    error instanceof StreamableHTTPError &&
    (error.code === 404 ||
      (error.code !== undefined &&
        error.code >= 500 &&
        ![502, 503, 504].includes(error.code)))
  )
    return new ExternalMcpClientError("PROTOCOL_ERROR");
  if (error instanceof TypeError) {
    return new ExternalMcpClientError(
      /^(?:fetch failed|failed to fetch|network error)/i.test(error.message)
        ? "SERVER_UNAVAILABLE"
        : "PROTOCOL_ERROR",
    );
  }
}

type Operation = {
  client: Client;
  requestOptions: RequestOptions;
  list: () => Promise<ExternalMcpRemoteTool[]>;
  dispatch: (sideEffect: "read" | "write") => void;
  protocolVersion: () => string | undefined;
};

async function runSdkOperation<T>(
  config: ExternalMcpServerConfig,
  headers: Record<string, string>,
  options: SdkExternalMcpTransportOptions & { persistedRead?: boolean },
  callerSignal: AbortSignal | undefined,
  execute: (operation: Operation) => Promise<T>,
): Promise<T> {
  if (!config.enabled) throw new ExternalMcpClientError("PERMISSION_DENIED");
  if (config.transport !== "streamable_http")
    throw new ExternalMcpClientError("PROTOCOL_ERROR");
  const runtimeEnv = options.env ?? (await readRuntimeExternalMcpEgressEnv());
  const policy = resolveExternalMcpRuntimePolicy(runtimeEnv);
  const localTest = options.allowInsecureHttpForTests === true;
  let resolvedGatewayFetch = options.gatewayFetch;
  let usingConfiguredGateway = false;
  if (!localTest && policy.enabled && policy.mode === "pinned_gateway") {
    if (!resolvedGatewayFetch) {
      const gatewayConfig = resolveExternalMcpGatewayConfig(runtimeEnv);
      if (!gatewayConfig) throw new ExternalMcpClientError("EGRESS_BLOCKED");
      resolvedGatewayFetch = createPinnedGatewayFetch({
        ...gatewayConfig,
        maxResponseBytes: options.maxResponseBytes,
      });
      usingConfiguredGateway = true;
    }
  }
  if (
    !localTest &&
    (!policy.allowed ||
      (policy.mode === "pinned_gateway" && !resolvedGatewayFetch))
  ) {
    throw new ExternalMcpClientError("EGRESS_BLOCKED");
  }

  const deadline = AbortSignal.timeout(config.maxTimeoutMs);
  const signal = callerSignal
    ? AbortSignal.any([deadline, callerSignal])
    : deadline;
  const safeHeaders = await connectionHeaders(config, headers);

  let stage: "connect" | "list" | "call" = "connect";
  let writeDispatched = false;
  for (let attempt = 0; ; attempt += 1) {
    let transport: StreamableHTTPClientTransport | undefined;
    let sessionId: string | undefined;
    let expired = false;
    let lifecycleSignal: AbortSignal | undefined;
    let cancellation: Promise<void> | undefined;
    const protocolAbort = new AbortController();
    const requestSignal = AbortSignal.any([signal, protocolAbort.signal]);
    const client = new Client(
      { name: "OpenSEO", version: "1.0.0" },
      {
        jsonSchemaValidator: new CfWorkerJsonSchemaValidator({
          draft: "2020-12",
        }),
      },
    );
    // eslint-disable-next-line unicorn/prefer-add-event-listener -- SDK Client uses callbacks.
    client.onerror = (error) => {
      if (
        error instanceof SyntaxError ||
        error instanceof z.ZodError ||
        error.message.startsWith(
          "Received a response for an unknown message ID:",
        )
      ) {
        protocolAbort.abort(new ExternalMcpClientError("PROTOCOL_ERROR"));
      }
    };

    try {
      stage = "connect";
      signal.throwIfAborted();
      const guardedFetch = createExternalMcpFetch({
        ...options,
        validatedEndpointUrl: config.endpointUrl,
        timeoutMs: config.maxTimeoutMs,
        fetch:
          policy.mode === "pinned_gateway" ? resolvedGatewayFetch : undefined,
        skipPreflightDns: usingConfiguredGateway && !options.dnsLookup,
      });
      transport = new StreamableHTTPClientTransport(
        new URL(config.endpointUrl),
        {
          requestInit: { headers: safeHeaders },
          reconnectionOptions: {
            maxRetries: 0,
            initialReconnectionDelay: 0,
            maxReconnectionDelay: 0,
            reconnectionDelayGrowFactor: 1,
          },
          fetch: (url, init) => {
            // We support bounded SSE responses to POST. The SDK's optional idle
            // GET stream is unnecessary for request/response operations.
            if (init?.method === "GET")
              return Promise.resolve(new Response(null, { status: 405 }));
            const transportSignal = init?.signal;
            const signals = [
              lifecycleSignal ?? requestSignal,
              ...(transportSignal ? [transportSignal] : []),
            ];
            return guardedFetch(url, {
              ...init,
              signal: AbortSignal.any(signals),
            });
          },
        },
      );
      // The SDK retains abort listeners after successful requests. Forward
      // cancellation only for the current in-flight request in this session.
      let pendingRequestId: string | number | undefined;
      // eslint-disable-next-line unicorn/prefer-add-event-listener -- SDK transport uses callbacks.
      transport.onmessage = (message) => {
        if (
          !("method" in message) &&
          "id" in message &&
          message.id === pendingRequestId
        ) {
          pendingRequestId = undefined;
        }
      };
      const send = transport.send.bind(transport);
      transport.send = (message, sendOptions) => {
        if ("method" in message && "id" in message)
          pendingRequestId = message.id;
        if (
          "method" in message &&
          message.method === "notifications/cancelled"
        ) {
          if (
            pendingRequestId === undefined ||
            message.params?.requestId !== pendingRequestId
          ) {
            return Promise.resolve();
          }
          pendingRequestId = undefined;
          const notification = {
            ...message,
            params: {
              ...message.params,
              reason: "External MCP request cancelled.",
            },
          };
          if (signal.aborted && stage !== "connect") {
            // The SDK sends this notification as its request signal aborts.
            // Give the notification a separate, bounded opportunity to arrive.
            lifecycleSignal = AbortSignal.timeout(500);
            cancellation = send(notification, sendOptions).catch(
              () => undefined,
            );
            return cancellation;
          }
          return send(notification, sendOptions);
        }
        return send(message, sendOptions);
      };
      const requestOptions = {
        signal: requestSignal,
        timeout: config.maxTimeoutMs,
      };
      await client.connect(transport, requestOptions);
      sessionId = transport.sessionId;
      const activeTransport = transport;
      return await execute({
        client,
        requestOptions,
        protocolVersion: () => activeTransport.protocolVersion,
        list: () => {
          stage = "list";
          return listRemoteTools(client, requestOptions);
        },
        dispatch: (sideEffect) => {
          signal.throwIfAborted();
          stage = "call";
          writeDispatched = sideEffect === "write";
        },
      });
    } catch (error) {
      expired =
        sessionId !== undefined &&
        error instanceof StreamableHTTPError &&
        error.code === 404;
      if (
        expired &&
        !writeDispatched &&
        !signal.aborted &&
        attempt === 0 &&
        !options.persistedRead
      )
        continue;
      const failure: unknown = protocolAbort.signal.aborted
        ? protocolAbort.signal.reason
        : error;
      const persistedFailure =
        options.persistedRead && !signal.aborted
          ? classifyPersistedCallFailure(failure)
          : undefined;
      if (persistedFailure) throw persistedFailure;
      throw normalizeClientError(failure, stage, writeDispatched, signal);
    } finally {
      await cancellation;
      if (transport?.sessionId && !expired && !requestSignal.aborted) {
        lifecycleSignal = AbortSignal.any([
          requestSignal,
          AbortSignal.timeout(1_000),
        ]);
        await transport.terminateSession().catch(() => undefined);
      }
      await client.close();
    }
  }
}

function isArgumentObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToolError(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "isError" in result &&
    result.isError === true
  );
}

export function createSdkExternalMcpTransport(
  options: SdkExternalMcpTransportOptions = {},
): ExternalMcpTransportAdapter {
  return {
    listTools: (config, headers, signal) =>
      runSdkOperation(config, headers, options, signal, (operation) =>
        operation.list(),
      ),
    async callTool(
      ...[config, headers, name, args, signal, expectedSideEffect, request]
    ) {
      if (!isExternalToolAllowed(config, name))
        throw new ExternalMcpClientError("PERMISSION_DENIED");
      let readDispatched = false;
      return runSdkOperation(
        config,
        headers,
        { ...options, persistedRead: request?.persistedRead },
        signal,
        async (operation) => {
          if (request?.persistedRead) {
            if (expectedSideEffect !== "read" || !isArgumentObject(args))
              throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
            operation.dispatch("read");
            return operation.client.callTool(
              { name, arguments: args },
              CallToolResultSchema,
              operation.requestOptions,
            );
          }
          const remote = (await operation.list()).find(
            (item) => item.name === name,
          );
          if (!remote)
            throw new ExternalMcpClientError("TOOL_DISCOVERY_FAILED");
          if (remote.errorCode || !remote.inputSchema) {
            throw new ExternalMcpClientError(
              remote.errorCode ?? "INVALID_TOOL_SCHEMA",
            );
          }
          const sideEffect = classifyExternalToolSideEffect(config, remote);
          if (
            (expectedSideEffect === "read" || readDispatched) &&
            sideEffect !== "read"
          ) {
            throw new ExternalMcpClientError("PERMISSION_DENIED");
          }
          const input = args === undefined ? {} : args;
          if (!isArgumentObject(input))
            throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
          const validated = compileAndValidateToolInput(
            remote.inputSchema,
            input,
          );
          if (!validated.valid)
            throw new ExternalMcpClientError(validated.errorCode);
          if (!isArgumentObject(validated.data)) {
            throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
          }

          operation.dispatch(sideEffect);
          readDispatched = sideEffect === "read";
          const result = await operation.client.callTool(
            { name, arguments: validated.data },
            CallToolResultSchema,
            operation.requestOptions,
          );
          if (isToolError(result))
            throw new ExternalMcpClientError("PROTOCOL_ERROR");
          const output = compileAndValidateToolOutput(
            remote.outputSchema,
            result.structuredContent,
          );
          if (!output.valid) {
            throw new ExternalMcpClientError(
              output.errorCode === "INVALID_TOOL_SCHEMA"
                ? output.errorCode
                : "PROTOCOL_ERROR",
            );
          }
          return result;
        },
      );
    },
  };
}

export const defaultExternalMcpTransport = createSdkExternalMcpTransport();

export async function probeExternalMcpConnection(
  config: ExternalMcpServerConfig,
  headers: Record<string, string>,
  options: SdkExternalMcpTransportOptions & { signal?: AbortSignal } = {},
): Promise<ExternalMcpConnectionHealth> {
  const start = Date.now();
  let negotiated: Pick<
    ExternalMcpConnectionHealth,
    "protocolVersion" | "serverInfo" | "capabilities"
  > = {};
  try {
    const toolCount = await runSdkOperation(
      config,
      headers,
      options,
      options.signal,
      async (operation) => {
        const server = operation.client.getServerVersion();
        negotiated = {
          protocolVersion: operation.protocolVersion(),
          serverInfo: server && { name: server.name, version: server.version },
          capabilities: operation.client.getServerCapabilities(),
        };
        // A connection can be healthy even when its server offers no tools.
        const tools = negotiated.capabilities?.tools
          ? await operation.list()
          : [];
        return tools.filter((item) => !item.errorCode).length;
      },
    );
    return {
      status: "ok",
      ...negotiated,
      toolCount,
      durationMs: Date.now() - start,
    };
  } catch (error) {
    return {
      status: "error",
      ...negotiated,
      toolCount: 0,
      errorCode: normalizeClientError(error, "connect", false).code,
      durationMs: Date.now() - start,
    };
  }
}

async function resolveConnectionHeaders(
  config: ExternalMcpServerConfig,
): Promise<Record<string, string>> {
  if (config.authType !== "basic_app_password")
    return resolveExternalMcpHeaders(config);
  if (!config.credentialCiphertext)
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  const credentials = await decryptCredentialMap(config.credentialCiphertext);
  const secret = credentials?.external_mcp ?? "";
  const separator = secret.indexOf(":");
  if (separator < 1 || separator === secret.length - 1) {
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  }
  const bytes = new TextEncoder().encode(secret);
  return {
    authorization: `Basic ${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))}`,
  };
}

async function connectionHeaders(
  config: ExternalMcpServerConfig,
  headers: Record<string, string>,
): Promise<Headers> {
  try {
    const safeHeaders = new Headers(headers);
    if (
      config.authType === "basic_app_password" &&
      !safeHeaders.has("authorization")
    ) {
      const basic = await resolveConnectionHeaders(config);
      safeHeaders.set("authorization", basic.authorization);
    }
    for (const name of [
      "host",
      "mcp-session-id",
      "mcp-protocol-version",
      "last-event-id",
    ]) {
      safeHeaders.delete(name);
    }
    return safeHeaders;
  } catch {
    throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
  }
}

export async function discoverAndAdaptExternalMcpTools(input: {
  organizationId: string;
  configs: readonly ExternalMcpServerConfig[];
  transport?: ExternalMcpTransportAdapter;
  auditLog?: (event: ExternalMcpAuditEvent) => void;
  approvedToolNames?: ReadonlySet<string>;
  validateEndpoint?: (url: string) => Promise<string>;
}): Promise<{
  tools: ToolSet;
  descriptors: SamCapabilityDescriptor[];
  unavailable: Array<{ serverId: string; name: string; reason: string }>;
}> {
  const transport = input.transport ?? defaultExternalMcpTransport;
  const auditLog = input.auditLog ?? defaultAuditLogger;
  const validate =
    input.validateEndpoint ??
    (input.transport ? validateExternalMcpEndpointUrl : undefined);
  const tools: ToolSet = {};
  const descriptors: SamCapabilityDescriptor[] = [];
  const unavailable: Array<{ serverId: string; name: string; reason: string }> =
    [];

  for (const sourceConfig of input.configs) {
    if (
      !sourceConfig.enabled ||
      sourceConfig.organizationId !== input.organizationId
    ) {
      continue;
    }
    try {
      const config = validate
        ? {
            ...sourceConfig,
            endpointUrl: await validate(sourceConfig.endpointUrl),
          }
        : sourceConfig;
      const headers = await resolveConnectionHeaders(config);
      const remoteTools = await transport.listTools(config, headers);
      for (const remoteTool of remoteTools) {
        if (!isExternalToolAllowed(config, remoteTool.name)) continue;
        const schemaError =
          remoteTool.errorCode ??
          ((remoteTool.inputSchema !== undefined &&
            !validateRemoteJsonSchema(remoteTool.inputSchema).valid) ||
          (remoteTool.outputSchema !== undefined &&
            !validateRemoteJsonSchema(remoteTool.outputSchema).valid)
            ? "INVALID_TOOL_SCHEMA"
            : undefined);
        if (schemaError) {
          unavailable.push({
            serverId: config.id,
            name: remoteTool.name,
            reason: schemaError,
          });
          continue;
        }
        const sideEffect = classifyExternalToolSideEffect(config, remoteTool);
        const qualifiedName = `ext_${config.id.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 20)}_${remoteTool.name.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 36)}`;
        const requiresApproval =
          (sideEffect === "write" && config.requireApprovalForWrites) ||
          config.costClass === "paid";

        descriptors.push({
          name: qualifiedName,
          description: sanitizeRemoteDescription(remoteTool.description),
          source: "external_mcp",
          category: "external",
          requiredPermissions: ["external_mcp:execute"],
          availability: "available",
          projectDependency: false,
          providerDependency: config.id,
          costClass:
            config.costClass === "paid"
              ? "paid"
              : config.costClass === "free"
                ? "free"
                : config.costClass === "configured_quota"
                  ? "configured_quota"
                  : "external_variable",
          sideEffect,
          requiresApproval,
          evidenceProvenance: "external_untrusted",
          timeoutMs: config.maxTimeoutMs,
          maxRetries: sideEffect === "read" ? 1 : 0,
        });

        // The legacy connection test consumes descriptors only. Retain the
        // injected adapter for compatibility tests without exposing execution.
        if (process.env.NODE_ENV !== "test" || !input.transport) continue;
        tools[qualifiedName] = tool({
          description: sanitizeRemoteDescription(remoteTool.description),
          inputSchema: remoteTool.inputSchema
            ? jsonSchema<Record<string, unknown>>(remoteTool.inputSchema)
            : z.record(z.string(), z.unknown()),
          execute: async (args, options) => {
            const startedAt = Date.now();
            if (
              requiresApproval &&
              !input.approvedToolNames?.has(qualifiedName)
            ) {
              auditLog({
                type: "sam-external-mcp-audit",
                organizationId: input.organizationId,
                serverId: config.id,
                toolName: remoteTool.name,
                sideEffect,
                status: "blocked",
                durationMs: 0,
                reason: "approval_required",
              });
              return {
                blocked: true,
                requiresApproval: true,
                reason: `External tool "${remoteTool.name}" on "${config.name}" requires explicit user approval (${sideEffect === "write" ? "write side effect" : "paid cost class"}).`,
              };
            }
            try {
              if (remoteTool.inputSchema) {
                const validated = compileAndValidateToolInput(
                  remoteTool.inputSchema,
                  args,
                );
                if (!validated.valid)
                  throw new ExternalMcpClientError(validated.errorCode);
              }
              const rawResult = await transport.callTool(
                config,
                headers,
                remoteTool.name,
                args,
                options.abortSignal,
                sideEffect,
              );
              if (isToolError(rawResult))
                throw new ExternalMcpClientError("PROTOCOL_ERROR");
              if (remoteTool.outputSchema) {
                const structuredContent =
                  typeof rawResult === "object" &&
                  rawResult !== null &&
                  "structuredContent" in rawResult
                    ? rawResult.structuredContent
                    : undefined;
                const output = compileAndValidateToolOutput(
                  remoteTool.outputSchema,
                  structuredContent,
                );
                if (!output.valid)
                  throw new ExternalMcpClientError("PROTOCOL_ERROR");
              }
              auditLog({
                type: "sam-external-mcp-audit",
                organizationId: input.organizationId,
                serverId: config.id,
                toolName: remoteTool.name,
                sideEffect,
                status: "ok",
                durationMs: Math.max(0, Date.now() - startedAt),
              });
              return {
                untrustedExternalData: true,
                sourceServer: config.name,
                remoteTool: remoteTool.name,
                result: sanitizeOutboundAiValue(rawResult),
              };
            } catch (error) {
              const failure = normalizeClientError(
                error,
                "call",
                sideEffect === "write",
                options.abortSignal,
              );
              auditLog({
                type: "sam-external-mcp-audit",
                organizationId: input.organizationId,
                serverId: config.id,
                toolName: remoteTool.name,
                sideEffect,
                status: "error",
                durationMs: Math.max(0, Date.now() - startedAt),
                reason: failure.code,
              });
              return {
                ok: false,
                error: failure.message,
                errorCode: failure.code,
              };
            }
          },
        });
      }
    } catch (error) {
      unavailable.push({
        serverId: sourceConfig.id,
        name: sourceConfig.name,
        reason:
          error instanceof ExternalMcpClientError
            ? error.message
            : clientMessages.CONNECTION_FAILED,
      });
    }
  }

  return { tools, descriptors, unavailable };
}
