import type { ExternalMcpErrorCode } from "@/shared/samExternalMcp";
import {
  SamExternalMcpRepository,
  type ExternalMcpDiscoveredTool,
} from "./SamExternalMcpRepository";
import type { ExternalMcpServiceConnectionRef } from "./SamExternalMcpService";
import {
  classifyExternalToolSideEffect,
  defaultExternalMcpTransport,
  ExternalMcpClientError,
  isExternalToolAllowed,
  MAX_DISCOVERED_TOOLS,
  sanitizeRemoteDescription,
  type ExternalMcpRemoteTool,
  type ExternalMcpTransportAdapter,
} from "./samExternalMcpClient";
import {
  getExternalMcpConnectionAuth,
  toExternalMcpTransportConfig,
} from "./samExternalMcpConnectionAccess";
import {
  readRuntimeExternalMcpEgressEnv,
  resolveExternalMcpEgressPolicy,
  withExternalMcpAbort,
} from "./samExternalMcpEgress";
import {
  computeSchemaFingerprint,
  validateRemoteJsonSchema,
} from "./samExternalMcpSchemaValidator";

export {
  createWordPressAbilityPolicy,
  evaluateNestedDispatchPolicy,
} from "./samExternalMcpReadPolicy";

export type ExternalMcpDiscoveryResult = {
  catalogVersion: number;
  toolCount: number;
  warnings: Readonly<Partial<Record<ExternalMcpErrorCode, number>>>;
};

export type ExternalMcpDiscoveryOptions = {
  repo?: SamExternalMcpRepository;
  transport?: ExternalMcpTransportAdapter;
};

function normalizeTool(
  remote: ExternalMcpRemoteTool,
  config: ReturnType<typeof toExternalMcpTransportConfig>,
) {
  if (remote.errorCode) throw new ExternalMcpClientError(remote.errorCode);
  if (
    !isExternalToolAllowed(config, remote.name) ||
    (remote.identityDiscriminator === "wp_ability"
      ? !remote.abilitySlug ||
        !/^[A-Za-z0-9_.:/-]{1,120}$/.test(remote.abilitySlug)
      : remote.abilitySlug !== undefined)
  )
    throw new ExternalMcpClientError("PROTOCOL_ERROR");
  const input = validateRemoteJsonSchema(remote.inputSchema);
  const output =
    remote.outputSchema === undefined
      ? undefined
      : validateRemoteJsonSchema(remote.outputSchema);
  if (
    !input.valid ||
    input.schema.type !== "object" ||
    (output && (!output.valid || output.schema.type !== "object"))
  ) {
    throw new ExternalMcpClientError("INVALID_TOOL_SCHEMA");
  }
  return {
    remoteName: remote.name,
    identityDiscriminator: remote.identityDiscriminator ?? "mcp_tool",
    abilitySlug: remote.abilitySlug ?? null,
    description: sanitizeRemoteDescription(
      remote.description?.normalize("NFKC"),
    ),
    inputSchema: input.schema,
    outputSchema: output?.schema,
    sideEffectHint:
      remote.annotations?.destructiveHint === true ||
      remote.annotations?.readOnlyHint === false
        ? "write"
        : classifyExternalToolSideEffect(config, remote) === "read"
          ? "read"
          : "unknown",
  };
}

async function prepareDiscoveredTools(
  remoteTools: ExternalMcpRemoteTool[],
  config: ReturnType<typeof toExternalMcpTransportConfig>,
) {
  const connectionHash = await computeSchemaFingerprint([
    config.organizationId,
    config.id,
  ]);
  const warnings: Partial<Record<ExternalMcpErrorCode, number>> = {};
  const tools = await Promise.all(
    remoteTools.map(
      async (remote): Promise<ExternalMcpDiscoveredTool | null> => {
        try {
          const tool = normalizeTool(remote, config);
          const identityHash = await computeSchemaFingerprint([
            connectionHash,
            tool.remoteName,
            tool.identityDiscriminator,
            tool.abilitySlug,
          ]);
          const label = tool.remoteName
            .replaceAll(/[^A-Za-z0-9_-]/g, "_")
            .slice(0, 26);
          return {
            ...tool,
            id: identityHash,
            modelAlias: `ext_${connectionHash.slice(0, 16)}_${label}_${identityHash.slice(0, 16)}`,
          };
        } catch (error) {
          if (!(error instanceof ExternalMcpClientError)) throw error;
          warnings[error.code] = (warnings[error.code] ?? 0) + 1;
          return null;
        }
      },
    ),
  );
  return { tools: tools.filter((tool) => tool !== null), warnings };
}

export class SamExternalMcpDiscoveryService {
  private readonly repo: SamExternalMcpRepository;
  private readonly transport: ExternalMcpTransportAdapter;

  constructor(options: ExternalMcpDiscoveryOptions = {}) {
    this.repo = options.repo ?? new SamExternalMcpRepository();
    this.transport = options.transport ?? defaultExternalMcpTransport;
  }

  /** Explicit management action. The SDK adapter enforces the tools/list page bound. */
  async refreshCatalog(
    input: ExternalMcpServiceConnectionRef & { signal?: AbortSignal },
  ): Promise<ExternalMcpDiscoveryResult> {
    if (
      !resolveExternalMcpEgressPolicy(await readRuntimeExternalMcpEgressEnv())
        .enabled
    )
      throw new ExternalMcpClientError("EGRESS_BLOCKED");
    await this.repo.assertAuthorizedScope(input.scope, input.actorUserId);
    const connection = await this.repo.getConnectionForScope(
      input.scope,
      input.connectionId,
    );
    if (!connection || connection.status === "disconnected")
      throw new ExternalMcpClientError("PERMISSION_DENIED");

    const timeout = AbortSignal.timeout(connection.maxTimeoutMs);
    const signal = input.signal
      ? AbortSignal.any([input.signal, timeout])
      : timeout;
    const config = toExternalMcpTransportConfig(connection);
    const { headers } = await getExternalMcpConnectionAuth(
      this.repo,
      input,
      connection,
    );
    if (signal.aborted) throw new ExternalMcpClientError("TOOL_TIMEOUT");
    const remote = await withExternalMcpAbort(
      this.transport.listTools(config, headers, signal),
      signal,
    ).catch((error: unknown) => {
      if (signal.aborted) throw new ExternalMcpClientError("TOOL_TIMEOUT");
      throw error;
    });
    if (remote.length > MAX_DISCOVERED_TOOLS)
      throw new ExternalMcpClientError("TOOL_DISCOVERY_FAILED");

    const { tools, warnings } = await prepareDiscoveredTools(remote, config);
    const existing = await this.repo.listCatalog(input);
    const aliases = new Map(
      existing.map((tool) => [
        tool.modelAlias,
        JSON.stringify([
          tool.remoteName,
          tool.identityDiscriminator,
          tool.abilitySlug,
        ]),
      ]),
    );
    const seen = new Set<string>();
    for (const tool of tools) {
      const identity = JSON.stringify([
        tool.remoteName,
        tool.identityDiscriminator,
        tool.abilitySlug,
      ]);
      const present = aliases.get(tool.modelAlias);
      const key = JSON.stringify([tool.remoteName, tool.identityDiscriminator]);
      if ((present !== undefined && present !== identity) || seen.has(key))
        throw new ExternalMcpClientError("TOOL_DISCOVERY_FAILED");
      seen.add(key);
      aliases.set(tool.modelAlias, identity);
    }

    if (signal.aborted) throw new ExternalMcpClientError("TOOL_TIMEOUT");
    const now = new Date().toISOString();
    const catalogVersion = await this.repo.upsertDiscoveredCatalog({
      ...input,
      expectedConfigVersion: connection.configVersion,
      expectedCatalogVersion: connection.catalogVersion,
      tools,
      now,
    });
    if (catalogVersion === null)
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    for (const code of Object.keys(warnings)) {
      await this.repo.appendOperationEvent({
        ...input,
        event: {
          id: crypto.randomUUID(),
          actorUserId: input.actorUserId,
          eventType: "catalog_warning",
          errorCode: code,
          createdAt: now,
        },
      });
    }
    return { catalogVersion, toolCount: tools.length, warnings };
  }
}
