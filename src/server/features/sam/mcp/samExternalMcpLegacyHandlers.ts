import type {
  ExternalMcpCredentialPayload,
  ExternalMcpPublicActivity,
  ExternalMcpPublicLegacyEntry,
  ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  createExternalMcpHandlerDeps,
  toExternalMcpActionError,
  toExternalMcpScope,
  type ExternalMcpActorContext,
  type ExternalMcpCapabilitiesDeps,
} from "./samExternalMcpCapabilitiesSupport";

export async function listScopedExternalMcpActivity(
  actor: ExternalMcpActorContext,
  input: { scope: ExternalMcpScopeInput; connectionId: string; limit?: number },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { repo } = createExternalMcpHandlerDeps(deps);
  const scope = toExternalMcpScope(actor, input.scope);
  try {
    await repo.assertAuthorizedScope(scope, actor.userId);
    const rows = await repo.listRecentActivity({
      scope,
      connectionId: input.connectionId,
      limit: input.limit,
    });
    const activity: ExternalMcpPublicActivity[] = rows.map((row) => ({
      id: row.id,
      eventType: row.eventType,
      statusCode: row.statusCode,
      errorCode: row.errorCode,
      durationMs: row.durationMs,
      createdAt: row.createdAt,
    }));
    return { ok: true as const, activity };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function listScopedExternalMcpLegacyQuarantine(
  actor: ExternalMcpActorContext,
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const rows = await service.listLegacyQuarantineForOrg(
      actor.organizationId,
      actor.userId,
    );
    const entries: ExternalMcpPublicLegacyEntry[] = rows.map((row) => ({
      id: row.id,
      legacyServerId: row.legacyServerId,
      name: row.name,
      endpointUrl: row.endpointUrl,
      transport: row.transport,
      authKind: row.authKind,
      headerName: row.headerName,
      costClass: row.costClass,
      credentialStatus: row.credentialStatus,
      importStatus: row.importStatus,
      promotedConnectionId: row.promotedConnectionId,
      importedAt: row.importedAt,
    }));
    return { ok: true as const, entries };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function promoteScopedExternalMcpLegacyQuarantine(
  actor: ExternalMcpActorContext,
  input: {
    quarantineId: string;
    scope: ExternalMcpScopeInput;
    credential?: ExternalMcpCredentialPayload;
    requireValidation?: boolean;
  },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const promoted = await service.promoteLegacyQuarantinedConnection({
      organizationId: actor.organizationId,
      quarantineId: input.quarantineId,
      actorUserId: actor.userId,
      scope: toExternalMcpScope(actor, input.scope),
      credentialInput: input.credential,
      requireValidation: input.requireValidation ?? true,
    });
    return { ok: true as const, connectionId: promoted.id };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function discardScopedExternalMcpLegacyQuarantine(
  actor: ExternalMcpActorContext,
  input: { quarantineId: string },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    await service.discardLegacyQuarantinedConnection({
      organizationId: actor.organizationId,
      quarantineId: input.quarantineId,
      actorUserId: actor.userId,
    });
    return { ok: true as const };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}
