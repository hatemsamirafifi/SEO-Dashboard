// Authorized, tenant-isolated external MCP client adapter for SAM-3.
//
// Treats ALL remote tool descriptions and outputs as untrusted data.
// Validates endpoints with normalizeAndValidateStartUrl (SSRF), enforces
// per-tool allowlists/blocklists, read/write classification, explicit approval
// gates for writes or paid servers, safe read-only retries, outbound AI
// governance sanitization, and structured audit logging (never credentials).

import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { sanitizeOutboundAiValue } from "@/server/features/ai/outbound-governance";
import { normalizeAndValidateStartUrl } from "@/server/lib/audit/url-policy";
import type { ExternalMcpServerConfig } from "@/shared/samExternalMcp";
import type { SamCapabilityDescriptor } from "../capabilities/samCapabilityRegistry";
import { resolveExternalMcpHeaders } from "./samExternalMcpStore";

export type ExternalMcpRemoteTool = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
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

const externalMcpRemoteToolSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  annotations: z
    .object({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
    })
    .optional(),
});

const externalMcpToolsListResponseSchema = z.object({
  result: z
    .object({
      tools: z.array(z.unknown()).optional(),
    })
    .optional(),
});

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
  ): Promise<unknown>;
};

const TOOL_NAME_REGEX = /^[A-Za-z0-9_.:-]{1,64}$/;

function sanitizeRemoteDescription(raw: string | undefined): string {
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

async function jsonRpcPost(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const safeUrl = await normalizeAndValidateStartUrl(url);
  const combinedSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  const response = await fetch(safeUrl, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
    signal: combinedSignal,
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error("External MCP redirects are rejected by security policy.");
  }
  if (!response.ok) {
    throw new Error(`External MCP HTTP ${response.status}`);
  }
  const text = await response.text();
  if (text.length > 1_000_000) {
    throw new Error("External MCP response exceeded size limit.");
  }
  const parsed: unknown = JSON.parse(text);
  const checked = z.record(z.string(), z.unknown()).safeParse(parsed);
  if (!checked.success) {
    throw new Error("External MCP returned an invalid JSON-RPC response.");
  }
  return checked.data;
}

export const defaultExternalMcpTransport: ExternalMcpTransportAdapter = {
  async listTools(config, headers, signal) {
    const payload = await jsonRpcPost(
      config.endpointUrl,
      headers,
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      config.maxTimeoutMs,
      signal,
    );
    const checkedResponse =
      externalMcpToolsListResponseSchema.safeParse(payload);
    const rawTools = checkedResponse.success
      ? (checkedResponse.data.result?.tools ?? [])
      : [];
    const tools: ExternalMcpRemoteTool[] = [];
    for (const item of rawTools) {
      const checkedTool = externalMcpRemoteToolSchema.safeParse(item);
      if (checkedTool.success) {
        tools.push(checkedTool.data);
      }
    }
    return tools;
  },
  async callTool(config, headers, toolName, args, signal) {
    const payload = await jsonRpcPost(
      config.endpointUrl,
      headers,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: toolName, arguments: args ?? {} },
      },
      config.maxTimeoutMs,
      signal,
    );
    if (payload.error) {
      throw new Error("External MCP tool returned an error.");
    }
    return payload.result ?? null;
  },
};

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
  const validate = input.validateEndpoint ?? normalizeAndValidateStartUrl;
  const tools: ToolSet = {};
  const descriptors: SamCapabilityDescriptor[] = [];
  const unavailable: Array<{ serverId: string; name: string; reason: string }> =
    [];

  for (const config of input.configs) {
    if (!config.enabled || config.organizationId !== input.organizationId) {
      continue;
    }
    try {
      await validate(config.endpointUrl);
      const headers = await resolveExternalMcpHeaders(config);
      const remoteTools = await transport.listTools(config, headers);
      for (const remoteTool of remoteTools) {
        if (!isExternalToolAllowed(config, remoteTool.name)) continue;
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

        tools[qualifiedName] = tool({
          description: sanitizeRemoteDescription(remoteTool.description),
          inputSchema: z.record(z.string(), z.unknown()),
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
            const maxAttempts = sideEffect === "read" ? 2 : 1;
            let lastError: unknown;
            for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
              try {
                const rawResult = await transport.callTool(
                  config,
                  headers,
                  remoteTool.name,
                  args,
                  options.abortSignal,
                );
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
                lastError = error;
              }
            }
            auditLog({
              type: "sam-external-mcp-audit",
              organizationId: input.organizationId,
              serverId: config.id,
              toolName: remoteTool.name,
              sideEffect,
              status: "error",
              durationMs: Math.max(0, Date.now() - startedAt),
              reason:
                lastError instanceof Error ? lastError.message : "call_failed",
            });
            return {
              ok: false,
              error: `External MCP tool "${remoteTool.name}" failed.`,
            };
          },
        });
      }
    } catch (error) {
      unavailable.push({
        serverId: config.id,
        name: config.name,
        reason:
          error instanceof Error
            ? error.message
            : "Unable to connect to server",
      });
    }
  }

  return { tools, descriptors, unavailable };
}
