import type {
  ExternalMcpActionError,
  ExternalMcpErrorCode,
  ExternalMcpPublicConnection,
  ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  SamExternalMcpRepository,
  type ExternalMcpConnection,
  type ExternalMcpScope,
} from "./SamExternalMcpRepository";
import {
  SamExternalMcpService,
  type ExternalMcpServiceOptions,
} from "./SamExternalMcpService";
import { ExternalMcpClientError } from "./samExternalMcpClient";
import {
  resolveExternalMcpEgressPolicy,
  type ExternalMcpEgressPolicy,
} from "./samExternalMcpEgress";

export type ExternalMcpActorContext = {
  organizationId: string;
  userId: string;
};

export type ExternalMcpCapabilitiesDeps = {
  repo?: SamExternalMcpRepository;
  service?: SamExternalMcpService;
  serviceOptions?: ExternalMcpServiceOptions;
  egressPolicy?: () => ExternalMcpEgressPolicy;
};

const safeErrorMessages: Record<ExternalMcpErrorCode, string> = {
  CONNECTION_FAILED: "Could not reach the external MCP endpoint.",
  AUTHENTICATION_FAILED:
    "Authentication failed or stored credentials could not be resolved.",
  PROTOCOL_ERROR: "The external MCP server returned an invalid response.",
  TOOL_DISCOVERY_FAILED: "Tool catalog discovery failed or exceeded bounds.",
  TOOL_TIMEOUT: "The external MCP request timed out.",
  INVALID_TOOL_SCHEMA: "A remote tool schema failed validation.",
  INVALID_TOOL_INPUT: "Invalid connection or tool input.",
  PERMISSION_DENIED: "Operation denied by scope or read-only policy.",
  SERVER_UNAVAILABLE: "The external MCP server is temporarily unavailable.",
  EGRESS_BLOCKED:
    "External MCP outbound access is blocked by the current egress policy.",
  EXECUTION_UNCERTAIN: "Execution outcome could not be confirmed.",
  CONFLICT_STALE_REVISION:
    "The draft changed since approval. Refresh and review again.",
  APPROVAL_REQUIRED: "Explicit human approval is required before this write.",
  APPROVAL_STALE:
    "This approval is expired, already consumed, or no longer valid.",
  IDEMPOTENCY_CONFLICT:
    "This idempotency key conflicts with an earlier operation.",
};

export function toExternalMcpScope(
  actor: ExternalMcpActorContext,
  scope: ExternalMcpScopeInput,
): ExternalMcpScope {
  return scope.kind === "project"
    ? { organizationId: actor.organizationId, projectId: scope.projectId }
    : { organizationId: actor.organizationId, ownerUserId: actor.userId };
}

export function toExternalMcpPublicConnection(
  row: ExternalMcpConnection,
): ExternalMcpPublicConnection {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    description: row.description,
    endpointUrl: row.endpointUrl,
    transport: row.transport,
    authKind: row.authKind,
    headerName: row.headerName,
    costClass: row.costClass,
    maxTimeoutMs: row.maxTimeoutMs,
    executionMode: row.executionMode,
    status: row.status,
    configVersion: row.configVersion,
    catalogVersion: row.catalogVersion,
    healthStatus: row.healthStatus,
    healthCode: row.healthCode,
    lastCheckedAt: row.lastCheckedAt,
    lastSuccessAt: row.lastSuccessAt,
    disabledAt: row.disabledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toExternalMcpActionError(
  error: unknown,
): ExternalMcpActionError {
  if (error instanceof ExternalMcpClientError) {
    return {
      ok: false,
      errorCode: error.code,
      error: safeErrorMessages[error.code],
    };
  }
  return {
    ok: false,
    errorCode: "SERVER_UNAVAILABLE",
    error: "External MCP operation failed.",
  };
}

export function createExternalMcpHandlerDeps(
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const repo = deps?.repo ?? new SamExternalMcpRepository();
  const service =
    deps?.service ??
    new SamExternalMcpService({ ...deps?.serviceOptions, repo });
  const egressPolicy = deps?.egressPolicy ?? resolveExternalMcpEgressPolicy;
  return { repo, service, egressPolicy };
}
