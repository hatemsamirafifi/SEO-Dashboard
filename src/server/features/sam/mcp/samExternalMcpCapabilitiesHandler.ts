import type {
  ExternalMcpConnectionConfigInput,
  ExternalMcpCredentialPayload,
  ExternalMcpPublicTool,
  ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import { ExternalMcpClientError } from "./samExternalMcpClient";
import {
  readRuntimeExternalMcpEgressEnv,
  resolveExternalMcpEgressPolicy,
} from "./samExternalMcpEgress";
import {
  isExternalMcpConnectionReadTool,
  isOpenSeoWordPressMutatingTool,
} from "./samExternalMcpReadPolicy";
import {
  createExternalMcpHandlerDeps,
  toExternalMcpActionError,
  toExternalMcpPublicConnection,
  toExternalMcpScope,
  type ExternalMcpActorContext,
  type ExternalMcpCapabilitiesDeps,
} from "./samExternalMcpCapabilitiesSupport";

export type {
  ExternalMcpActorContext,
  ExternalMcpCapabilitiesDeps,
} from "./samExternalMcpCapabilitiesSupport";
export {
  discardScopedExternalMcpLegacyQuarantine,
  listScopedExternalMcpActivity,
  listScopedExternalMcpLegacyQuarantine,
  promoteScopedExternalMcpLegacyQuarantine,
} from "./samExternalMcpLegacyHandlers";

export async function getExternalMcpStatusAndConnections(
  actor: ExternalMcpActorContext,
  scopeInput: ExternalMcpScopeInput,
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { repo } = createExternalMcpHandlerDeps(deps);
  const scope = toExternalMcpScope(actor, scopeInput);
  try {
    await repo.assertAuthorizedScope(scope, actor.userId);
    const policy = deps?.egressPolicy
      ? deps.egressPolicy()
      : resolveExternalMcpEgressPolicy(await readRuntimeExternalMcpEgressEnv());
    const rows =
      scopeInput.kind === "project"
        ? await repo.listConnectionsForProject(
            actor.organizationId,
            scopeInput.projectId,
          )
        : await repo.listConnectionsForStandaloneOwner(
            actor.organizationId,
            actor.userId,
          );
    let canManageQuarantine = false;
    try {
      await repo.assertCanManageQuarantine(actor.organizationId, actor.userId);
      canManageQuarantine = true;
    } catch {
      canManageQuarantine = false;
    }
    return {
      ok: true as const,
      egressPolicy: policy,
      canManageQuarantine,
      connections: rows.map(toExternalMcpPublicConnection),
    };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function saveScopedExternalMcpConnection(
  actor: ExternalMcpActorContext,
  input: {
    scope: ExternalMcpScopeInput;
    connectionId?: string;
    config: ExternalMcpConnectionConfigInput;
    credential?: ExternalMcpCredentialPayload;
  },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  const scope = toExternalMcpScope(actor, input.scope);
  try {
    if (input.connectionId) {
      const updated = await service.updateConnection({
        scope,
        connectionId: input.connectionId,
        actorUserId: actor.userId,
        patch: input.config,
      });
      if (input.credential) {
        await service.rotateCredential({
          scope,
          connectionId: updated.id,
          actorUserId: actor.userId,
          credentialInput: input.credential,
        });
      }
      return {
        ok: true as const,
        connection: toExternalMcpPublicConnection(updated),
      };
    }
    const created = await service.createConnection({
      scope,
      actorUserId: actor.userId,
      config: input.config,
      credentialInput: input.credential,
    });
    return {
      ok: true as const,
      connection: toExternalMcpPublicConnection(created),
    };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function testScopedExternalMcpConnection(
  actor: ExternalMcpActorContext,
  input: { scope: ExternalMcpScopeInput; connectionId: string },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const health = await service.testConnection({
      scope: toExternalMcpScope(actor, input.scope),
      connectionId: input.connectionId,
      actorUserId: actor.userId,
    });
    return { ok: true as const, health };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function refreshScopedExternalMcpCatalog(
  actor: ExternalMcpActorContext,
  input: { scope: ExternalMcpScopeInput; connectionId: string },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const result = await service.refreshCatalog({
      scope: toExternalMcpScope(actor, input.scope),
      connectionId: input.connectionId,
      actorUserId: actor.userId,
    });
    return { ok: true as const, ...result };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function listScopedExternalMcpTools(
  actor: ExternalMcpActorContext,
  input: { scope: ExternalMcpScopeInput; connectionId: string },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { repo } = createExternalMcpHandlerDeps(deps);
  const scope = toExternalMcpScope(actor, input.scope);
  try {
    await repo.assertAuthorizedScope(scope, actor.userId);
    const ref = { scope, connectionId: input.connectionId };
    const connection = await repo.getConnectionForScope(
      scope,
      input.connectionId,
    );
    if (!connection) throw new ExternalMcpClientError("PERMISSION_DENIED");
    const [catalog, grants] = await Promise.all([
      repo.listCatalog(ref),
      repo.listActiveToolGrants(ref),
    ]);
    const grantByTool = new Map(grants.map((grant) => [grant.toolId, grant]));
    const tools: ExternalMcpPublicTool[] = catalog.map((tool) => {
      const grant = grantByTool.get(tool.id);
      return {
        id: tool.id,
        modelAlias: tool.modelAlias,
        remoteName: tool.remoteName,
        identityDiscriminator:
          tool.identityDiscriminator === "wp_ability"
            ? "wp_ability"
            : "mcp_tool",
        abilitySlug: tool.abilitySlug,
        description: tool.description,
        sideEffectHint:
          tool.sideEffectHint === "read" || tool.sideEffectHint === "write"
            ? tool.sideEffectHint
            : "unknown",
        isReadEligible: isExternalMcpConnectionReadTool(tool, connection),
        isWriteEligible: isOpenSeoWordPressMutatingTool(tool, connection),
        schemaFingerprint: tool.schemaFingerprint,
        catalogVersion: tool.catalogVersion,
        grantEffect:
          grant &&
          (grant.effect === "allow_read" ||
            grant.effect === "allow_write_with_approval" ||
            grant.effect === "deny")
            ? grant.effect
            : null,
        grantMatchesSchema:
          grant !== undefined &&
          grant.schemaFingerprint === tool.schemaFingerprint,
        grantedAt: grant?.grantedAt ?? null,
      };
    });
    return {
      ok: true as const,
      catalogVersion: connection.catalogVersion,
      tools,
    };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function setScopedExternalMcpToolGrant(
  actor: ExternalMcpActorContext,
  input: {
    scope: ExternalMcpScopeInput;
    connectionId: string;
    toolId: string;
    effect: "allow_read" | "allow_write_with_approval" | "deny";
    schemaFingerprint: string;
  },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { repo } = createExternalMcpHandlerDeps(deps);
  const scope = toExternalMcpScope(actor, input.scope);
  try {
    await repo.assertAuthorizedScope(scope, actor.userId);
    const ref = { scope, connectionId: input.connectionId };
    const [connection, catalog] = await Promise.all([
      repo.getConnectionForScope(scope, input.connectionId),
      repo.listCatalog(ref),
    ]);
    const tool = catalog.find((item) => item.id === input.toolId);
    if (
      !connection ||
      !tool ||
      tool.schemaFingerprint !== input.schemaFingerprint
    ) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    if (
      input.effect === "allow_read" &&
      !isExternalMcpConnectionReadTool(tool, connection)
    ) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    if (
      input.effect === "allow_write_with_approval" &&
      !isOpenSeoWordPressMutatingTool(tool, connection)
    ) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    const row = await repo.setToolGrant({
      ...ref,
      grant: {
        id: crypto.randomUUID(),
        toolId: tool.id,
        effect: input.effect,
        riskClass:
          input.effect === "allow_read"
            ? "read"
            : input.effect === "allow_write_with_approval"
              ? "write_draft_approval"
              : "unknown",
        schemaFingerprint: tool.schemaFingerprint,
        grantedByUserId: actor.userId,
        grantedAt: new Date().toISOString(),
      },
    });
    if (!row) throw new ExternalMcpClientError("PERMISSION_DENIED");
    return { ok: true as const, grantEffect: row.effect };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function setScopedExternalMcpConnectionEnabled(
  actor: ExternalMcpActorContext,
  input: {
    scope: ExternalMcpScopeInput;
    connectionId: string;
    enabled: boolean;
  },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const updated = await service.setConnectionEnabled({
      scope: toExternalMcpScope(actor, input.scope),
      connectionId: input.connectionId,
      actorUserId: actor.userId,
      enabled: input.enabled,
    });
    return {
      ok: true as const,
      connection: toExternalMcpPublicConnection(updated),
    };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function rotateScopedExternalMcpCredential(
  actor: ExternalMcpActorContext,
  input: {
    scope: ExternalMcpScopeInput;
    connectionId: string;
    credential: ExternalMcpCredentialPayload;
  },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const result = await service.rotateCredential({
      scope: toExternalMcpScope(actor, input.scope),
      connectionId: input.connectionId,
      actorUserId: actor.userId,
      credentialInput: input.credential,
    });
    return { ok: true as const, version: result.version };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function revokeScopedExternalMcpCredentials(
  actor: ExternalMcpActorContext,
  input: { scope: ExternalMcpScopeInput; connectionId: string },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const updated = await service.revokeCredentials({
      scope: toExternalMcpScope(actor, input.scope),
      connectionId: input.connectionId,
      actorUserId: actor.userId,
    });
    return {
      ok: true as const,
      connection: toExternalMcpPublicConnection(updated),
    };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function disconnectScopedExternalMcpConnection(
  actor: ExternalMcpActorContext,
  input: { scope: ExternalMcpScopeInput; connectionId: string },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const updated = await service.disconnectConnection({
      scope: toExternalMcpScope(actor, input.scope),
      connectionId: input.connectionId,
      actorUserId: actor.userId,
    });
    return {
      ok: true as const,
      connection: toExternalMcpPublicConnection(updated),
    };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function setScopedExternalMcpExecutionMode(
  actor: ExternalMcpActorContext,
  input: {
    scope: ExternalMcpScopeInput;
    connectionId: string;
    executionMode: "analysis_only" | "approval_required";
  },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { repo } = createExternalMcpHandlerDeps(deps);
  const scope = toExternalMcpScope(actor, input.scope);
  try {
    await repo.assertAuthorizedScope(scope, actor.userId);
    if (
      input.executionMode !== "analysis_only" &&
      input.executionMode !== "approval_required"
    ) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    const updated = await repo.setExecutionMode({
      scope,
      connectionId: input.connectionId,
      executionMode: input.executionMode,
      now: new Date().toISOString(),
    });
    if (!updated) throw new ExternalMcpClientError("PERMISSION_DENIED");
    return {
      ok: true as const,
      connection: toExternalMcpPublicConnection(updated),
    };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}
