/* eslint-disable max-lines -- keeps scoped external MCP handler entry points together */
import type {
  ExternalMcpConnectionConfigInput,
  ExternalMcpCredentialPayload,
  ExternalMcpPublicTool,
  ExternalMcpScopeActivityItem,
  ExternalMcpScopeInput,
} from "@/shared/samExternalMcp";
import {
  parseStandardMcpJsonConfig,
  redactSensitiveText,
} from "@/shared/samExternalMcpImportExport";
import { SamExternalMcpApprovalRepository } from "./SamExternalMcpApprovalRepository";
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
        riskClass: isOpenSeoWordPressMutatingTool(tool, connection)
          ? "write_draft_approval"
          : isExternalMcpConnectionReadTool(tool, connection)
            ? "read"
            : "unknown",
        inputSchemaJson: tool.inputSchemaJson,
        lastSeenAt: tool.lastSeenAt,
        connectionId: connection.id,
        connectionName: connection.name,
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

export async function reconnectScopedExternalMcpConnection(
  actor: ExternalMcpActorContext,
  input: { scope: ExternalMcpScopeInput; connectionId: string },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const updated = await service.reconnectConnection({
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

export async function deleteScopedExternalMcpConnection(
  actor: ExternalMcpActorContext,
  input: {
    scope: ExternalMcpScopeInput;
    connectionId: string;
    confirmName: string;
  },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service } = createExternalMcpHandlerDeps(deps);
  try {
    const deleted = await service.deleteConnection({
      scope: toExternalMcpScope(actor, input.scope),
      connectionId: input.connectionId,
      actorUserId: actor.userId,
      confirmName: input.confirmName,
    });
    return { ok: true as const, deletedId: deleted.id };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function importScopedExternalMcpJson(
  actor: ExternalMcpActorContext,
  input: { scope: ExternalMcpScopeInput; rawJson: string },
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { service, repo } = createExternalMcpHandlerDeps(deps);
  const scope = toExternalMcpScope(actor, input.scope);
  try {
    await repo.assertAuthorizedScope(scope, actor.userId);
    const parsed = parseStandardMcpJsonConfig(input.rawJson);
    if (!parsed.ok) {
      return {
        ok: false as const,
        errorCode: "INVALID_TOOL_INPUT" as const,
        error: parsed.error ?? "Invalid MCP JSON configuration.",
      };
    }

    const imported: Array<{
      id: string;
      name: string;
      kind: "generic_mcp" | "wordpress";
      endpointUrl: string;
      needsCredentials: boolean;
      secretsStripped: boolean;
    }> = [];
    const rejected: Array<{ key: string; reasonCode: string; reason: string }> =
      [...parsed.rejected];

    for (const candidate of parsed.candidates) {
      try {
        const created = await service.createConnection({
          scope,
          actorUserId: actor.userId,
          config: {
            kind: candidate.kind,
            name: candidate.name,
            endpointUrl: candidate.endpointUrl,
            transport: candidate.transport,
            authKind: candidate.authKind,
            headerName: candidate.headerName,
            costClass: "unknown",
            maxTimeoutMs: 20_000,
          },
        });
        imported.push({
          id: created.id,
          name: created.name,
          kind: created.kind,
          endpointUrl: created.endpointUrl,
          needsCredentials: candidate.needsCredentials,
          secretsStripped: candidate.secretsStripped,
        });
      } catch (error) {
        const failure = toExternalMcpActionError(error);
        rejected.push({
          key: candidate.key,
          reasonCode: failure.errorCode,
          reason: redactSensitiveText(failure.error),
        });
      }
    }

    return { ok: true as const, imported, rejected };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

export async function listScopeExternalMcpTools(
  actor: ExternalMcpActorContext,
  scopeInput: ExternalMcpScopeInput,
  deps?: ExternalMcpCapabilitiesDeps,
) {
  const { repo } = createExternalMcpHandlerDeps(deps);
  const scope = toExternalMcpScope(actor, scopeInput);
  try {
    await repo.assertAuthorizedScope(scope, actor.userId);
    const connections =
      scopeInput.kind === "project"
        ? await repo.listConnectionsForProject(
            actor.organizationId,
            scopeInput.projectId,
          )
        : await repo.listConnectionsForStandaloneOwner(
            actor.organizationId,
            actor.userId,
          );
    const tools: ExternalMcpPublicTool[] = [];
    for (const connection of connections) {
      const ref = { scope, connectionId: connection.id };
      const [catalog, grants] = await Promise.all([
        repo.listCatalog(ref),
        repo.listActiveToolGrants(ref),
      ]);
      const grantByTool = new Map(grants.map((grant) => [grant.toolId, grant]));
      for (const tool of catalog) {
        const grant = grantByTool.get(tool.id);
        const isWrite = isOpenSeoWordPressMutatingTool(tool, connection);
        const isRead = isExternalMcpConnectionReadTool(tool, connection);
        tools.push({
          id: tool.id,
          connectionId: connection.id,
          connectionName: connection.name,
          modelAlias: tool.modelAlias,
          remoteName: tool.remoteName,
          identityDiscriminator:
            tool.identityDiscriminator === "wp_ability"
              ? "wp_ability"
              : "mcp_tool",
          abilitySlug: tool.abilitySlug,
          description: tool.description,
          inputSchemaJson: tool.inputSchemaJson,
          sideEffectHint:
            tool.sideEffectHint === "read" || tool.sideEffectHint === "write"
              ? tool.sideEffectHint
              : "unknown",
          riskClass: isWrite
            ? "write_draft_approval"
            : isRead
              ? "read"
              : "unknown",
          isReadEligible: isRead,
          isWriteEligible: isWrite,
          schemaFingerprint: tool.schemaFingerprint,
          catalogVersion: tool.catalogVersion,
          lastSeenAt: tool.lastSeenAt,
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
        });
      }
    }
    return { ok: true as const, tools };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}

function classifyActivityCategory(eventType: string, errorCode: string | null) {
  if (errorCode || /fail|error|unknown|blocked/i.test(eventType)) {
    return "failure";
  }
  if (/discover|catalog/i.test(eventType)) return "discovery";
  if (/approv|reject|cancel|propos|reconcil|stale/i.test(eventType)) {
    return "approval";
  }
  if (/credential|rotate|revoke|grant/i.test(eventType)) return "security";
  if (/connect|disconnect|enable|disable|legacy/i.test(eventType)) {
    return "connection";
  }
  return "execution";
}

export async function listScopeExternalMcpActivity(
  actor: ExternalMcpActorContext,
  input: {
    scope: ExternalMcpScopeInput;
    connectionId?: string;
    category?:
      | "all"
      | "connection"
      | "discovery"
      | "execution"
      | "approval"
      | "security"
      | "failure";
    search?: string;
    limit?: number;
  },
  deps?: ExternalMcpCapabilitiesDeps & {
    approvals?: SamExternalMcpApprovalRepository;
  },
) {
  const { repo } = createExternalMcpHandlerDeps(deps);
  const approvals = deps?.approvals ?? new SamExternalMcpApprovalRepository();
  const scope = toExternalMcpScope(actor, input.scope);
  try {
    await repo.assertAuthorizedScope(scope, actor.userId);
    const limit = Math.min(Math.max(1, input.limit ?? 50), 100);
    const [connections, opEvents, approvalEvents] = await Promise.all([
      input.scope.kind === "project"
        ? repo.listConnectionsForProject(
            actor.organizationId,
            input.scope.projectId,
          )
        : repo.listConnectionsForStandaloneOwner(
            actor.organizationId,
            actor.userId,
          ),
      repo.listRecentActivityForScope({
        scope,
        connectionId: input.connectionId,
        limit,
      }),
      approvals.listApprovalEventsForScope({
        scope,
        actorUserId: actor.userId,
        connectionId: input.connectionId,
        limit,
      }),
    ]);
    const nameById = new Map(connections.map((c) => [c.id, c.name]));

    const merged: ExternalMcpScopeActivityItem[] = [
      ...opEvents.map((row) => ({
        id: row.id,
        source: "operation" as const,
        connectionId: row.connectionId,
        connectionName: row.connectionName,
        eventType: row.eventType,
        statusCode: row.statusCode,
        errorCode: row.errorCode,
        durationMs: row.durationMs,
        note: null,
        approvalId: null,
        createdAt: row.createdAt,
      })),
      ...approvalEvents.map((row) => ({
        id: `appr-${row.id}`,
        source: "approval" as const,
        connectionId: row.connectionId,
        connectionName: nameById.get(row.connectionId) ?? "Unknown",
        eventType: `approval_${row.eventType}`,
        statusCode: row.toStatus ?? row.toExecutionState ?? null,
        errorCode: row.errorCode,
        durationMs: null,
        note: row.note ? redactSensitiveText(row.note) : null,
        approvalId: row.approvalId,
        createdAt: row.createdAt,
      })),
    ];

    const q = (input.search ?? "").trim().toLowerCase();
    const cat = input.category ?? "all";
    const filtered = merged
      .filter((item) => {
        if (
          cat !== "all" &&
          classifyActivityCategory(item.eventType, item.errorCode) !== cat
        ) {
          return false;
        }
        if (!q) return true;
        return [
          item.connectionName,
          item.eventType,
          item.statusCode ?? "",
          item.errorCode ?? "",
          item.note ?? "",
          item.approvalId ?? "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      })
      .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);

    return { ok: true as const, activity: filtered };
  } catch (error) {
    return toExternalMcpActionError(error);
  }
}
