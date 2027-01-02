/* eslint-disable max-lines -- the repository keeps scoped queries and atomic lifecycle transitions together */
import {
  and,
  desc,
  eq,
  exists,
  getTableColumns,
  isNull,
  ne,
  sql,
  type SQL,
} from "drizzle-orm";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import { runBatch } from "@/db/runBatch";
import { projects as sqliteProjects } from "@/db/app.schema";
import {
  member as sqliteMember,
  organization as sqliteOrganization,
} from "@/db/better-auth-schema";
import * as sqliteSam from "@/db/sam.schema";
import {
  ExternalMcpClientError,
  type ExternalMcpConnectionHealth,
} from "./samExternalMcpClient";
import type { EncryptedExternalMcpCredential } from "./samExternalMcpCrypto";
import {
  catalogStatements,
  healthFields,
  metadataCode,
  prepareCatalog,
  scopeColumns,
  scopeWhere,
  type ExternalMcpCatalogSnapshot,
  type ExternalMcpConnection,
  type ExternalMcpConnectionRef,
  type ExternalMcpQueryDb,
  type ExternalMcpScope,
} from "./samExternalMcpRepositoryQueries";

export type {
  ExternalMcpCatalogSnapshot,
  ExternalMcpConnection,
  ExternalMcpConnectionRef,
  ExternalMcpDiscoveredTool,
  ExternalMcpScope,
  ExternalMcpTool,
} from "./samExternalMcpRepositoryQueries";

type ConnectionInsert = typeof sqliteSam.samMcpConnections.$inferInsert;
type QuarantineRow = typeof sqliteSam.samMcpLegacyQuarantine.$inferSelect;
type OperationInsert = typeof sqliteSam.samMcpOperations.$inferInsert;
type EventInsert = typeof sqliteSam.samMcpOperationEvents.$inferInsert;
type GrantInsert = typeof sqliteSam.samMcpToolGrants.$inferInsert;
type CredentialInsert = typeof sqliteSam.samMcpCredentials.$inferInsert;
type ScopedVersion = ExternalMcpConnectionRef & {
  expectedConfigVersion?: number;
};

export type ExternalMcpConnectionConfig = Pick<
  ConnectionInsert,
  | "kind"
  | "name"
  | "description"
  | "endpointUrl"
  | "transport"
  | "authKind"
  | "headerName"
  | "costClass"
  | "maxTimeoutMs"
>;
export type ExternalMcpNewConnection = ExternalMcpConnectionConfig & {
  scope: ExternalMcpScope;
  id: string;
  actorUserId: string;
  now: string;
  credential?: EncryptedExternalMcpCredential;
};
export type ExternalMcpLegacyQuarantineEntry = Omit<
  QuarantineRow,
  "credentialCiphertext"
>;
export type ExternalMcpLegacyImport = Omit<
  typeof sqliteSam.samMcpLegacyQuarantine.$inferInsert,
  "importStatus" | "promotedConnectionId" | "promotedByUserId" | "promotedAt"
>;
export type ExternalMcpOperationInput = Omit<
  OperationInsert,
  "organizationId" | "connectionId" | "projectId" | "ownerUserId"
>;
export type ExternalMcpOperationEventInput = Omit<
  EventInsert,
  "organizationId" | "connectionId"
>;
export type ExternalMcpToolGrantInput = Omit<
  GrantInsert,
  "organizationId" | "connectionId" | "revokedAt"
>;
export type ExternalMcpCredentialMutation = ScopedVersion & {
  actorUserId: string;
  now: string;
  credential: EncryptedExternalMcpCredential;
};
export type ExternalMcpRepositoryDb = Pick<
  LibSQLDatabase,
  "select" | "insert" | "update" | "delete" | "batch"
>;

function connectionValues(
  input: ExternalMcpNewConnection,
  tx: ExternalMcpQueryDb,
  table: typeof sqliteProjects,
) {
  const scope = scopeColumns(input.scope);
  const project = scope.projectId
    ? tx
        .select({ id: table.id })
        .from(table)
        .where(
          and(
            eq(table.id, scope.projectId),
            eq(table.organizationId, scope.organizationId),
            isNull(table.archivedAt),
          ),
        )
    : null;
  return {
    ...scope,
    projectId: project ? sql`(${project})` : null,
    id: input.id,
    kind: input.kind,
    name: input.name,
    description: input.description,
    endpointUrl: input.endpointUrl,
    transport: input.transport,
    authKind: input.authKind,
    headerName: input.headerName,
    costClass: input.costClass,
    maxTimeoutMs: input.maxTimeoutMs,
    createdByUserId: input.actorUserId,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function initialCredential(
  input: ExternalMcpNewConnection,
  secret: EncryptedExternalMcpCredential,
): CredentialInsert {
  return {
    organizationId: input.scope.organizationId,
    connectionId: input.id,
    version: 1,
    keyId: secret.keyId,
    ciphertext: secret.ciphertext,
    createdByUserId: input.actorUserId,
    createdAt: input.now,
  };
}

function revokeGrants(
  tx: ExternalMcpQueryDb,
  table: typeof sqliteSam.samMcpToolGrants,
  input: ExternalMcpConnectionRef & { now: string },
  guard: SQL,
) {
  return tx
    .update(table)
    .set({ revokedAt: input.now })
    .where(
      and(
        eq(table.organizationId, input.scope.organizationId),
        eq(table.connectionId, input.connectionId),
        isNull(table.revokedAt),
        guard,
      ),
    );
}

export class SamExternalMcpRepository {
  constructor(private readonly injectedDb?: ExternalMcpRepositoryDb) {}

  private async context() {
    if (this.injectedDb) {
      return {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- libSQL and D1 share the SQLite query builders
        db: this.injectedDb as unknown as ExternalMcpQueryDb,
        ...sqliteSam,
        projects: sqliteProjects,
        member: sqliteMember,
        organization: sqliteOrganization,
      };
    }
    const [{ db }, schema] = await Promise.all([
      import("@/db"),
      import("@/db/schema"),
    ]);
    return { db, ...schema };
  }

  async assertAuthorizedScope(
    scope: ExternalMcpScope,
    actorUserId: string,
  ): Promise<void> {
    const target = scopeColumns(scope);
    const { db, member, organization, projects } = await this.context();
    if (target.ownerUserId !== null && target.ownerUserId !== actorUserId) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    const projectExists = target.projectId
      ? exists(
          db
            .select({ id: projects.id })
            .from(projects)
            .where(
              and(
                eq(projects.id, target.projectId),
                eq(projects.organizationId, target.organizationId),
                isNull(projects.archivedAt),
              ),
            ),
        )
      : undefined;
    if (target.organizationId === `delegated-${actorUserId}`) {
      const [org] = await db
        .select({ id: organization.id })
        .from(organization)
        .where(and(eq(organization.id, target.organizationId), projectExists))
        .limit(1);
      if (!org) throw new ExternalMcpClientError("PERMISSION_DENIED");
      return;
    }
    const [membership] = await db
      .select({ id: member.id })
      .from(member)
      .where(
        and(
          eq(member.organizationId, target.organizationId),
          eq(member.userId, actorUserId),
          projectExists,
        ),
      )
      .limit(1);
    if (!membership) throw new ExternalMcpClientError("PERMISSION_DENIED");
  }

  async assertCanManageQuarantine(
    organizationId: string,
    actorUserId: string,
  ): Promise<void> {
    const { db, member, organization } = await this.context();
    if (organizationId === `delegated-${actorUserId}`) {
      const [org] = await db
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.id, organizationId))
        .limit(1);
      if (!org) throw new ExternalMcpClientError("PERMISSION_DENIED");
      return;
    }
    const memberships = await db
      .select({ role: member.role })
      .from(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, actorUserId),
        ),
      );
    if (
      !memberships.some(({ role }) =>
        role
          .split(",")
          .some((entry) => ["owner", "admin"].includes(entry.trim())),
      )
    ) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
  }

  listConnectionsForProject(organizationId: string, projectId: string) {
    return this.listConnections({ organizationId, projectId });
  }

  listConnectionsForStandaloneOwner(
    organizationId: string,
    ownerUserId: string,
  ) {
    return this.listConnections({ organizationId, ownerUserId });
  }

  listActiveConnectionsForScope(scope: ExternalMcpScope) {
    return this.listConnections(scope, true);
  }

  private async listConnections(scope: ExternalMcpScope, activeOnly = false) {
    const { db, samMcpConnections: table } = await this.context();
    return db
      .select()
      .from(table)
      .where(
        and(
          scopeWhere(table, scope),
          activeOnly ? eq(table.status, "active") : undefined,
        ),
      )
      .orderBy(desc(table.createdAt), table.id);
  }

  async getConnectionForScope(scope: ExternalMcpScope, connectionId: string) {
    const { db, samMcpConnections: table } = await this.context();
    const [row] = await db
      .select()
      .from(table)
      .where(and(scopeWhere(table, scope), eq(table.id, connectionId)));
    return row ?? null;
  }

  async getActiveCredential(input: ScopedVersion) {
    const {
      db,
      samMcpConnections: connections,
      samMcpCredentials: table,
    } = await this.context();
    const [row] = await db
      .select(getTableColumns(table))
      .from(table)
      .innerJoin(
        connections,
        and(
          eq(table.organizationId, connections.organizationId),
          eq(table.connectionId, connections.id),
        ),
      )
      .where(
        and(
          this.connectionWhere(connections, input),
          ne(connections.status, "disconnected"),
          isNull(table.revokedAt),
        ),
      );
    return row ?? null;
  }

  async createConnection(
    input: ExternalMcpNewConnection,
  ): Promise<ExternalMcpConnection> {
    const {
      db,
      samMcpConnections: table,
      samMcpCredentials: credentials,
      projects: projectTable,
    } = await this.context();
    const secret = input.credential;
    if (!secret) {
      const [row] = await db
        .insert(table)
        .values(connectionValues(input, db, projectTable))
        .returning();
      return row;
    }
    const [[row]] = await runBatch(
      (tx) => [
        tx
          .insert(table)
          .values(connectionValues(input, tx, projectTable))
          .returning(),
        tx.insert(credentials).values(initialCredential(input, secret)),
      ],
      this.injectedDb,
    );
    return row;
  }

  private connectionWhere(
    table: typeof sqliteSam.samMcpConnections,
    input: ScopedVersion,
  ) {
    return and(
      scopeWhere(table, input.scope),
      eq(table.id, input.connectionId),
      input.expectedConfigVersion === undefined
        ? undefined
        : eq(table.configVersion, input.expectedConfigVersion),
    );
  }

  private lockConnection(
    tx: ExternalMcpQueryDb,
    table: typeof sqliteSam.samMcpConnections,
    input: ExternalMcpConnectionRef,
  ) {
    // PG holds this row lock until the batch commits. D1 and libSQL serialize writes.
    return tx
      .update(table)
      .set({ configVersion: table.configVersion })
      .where(
        this.connectionWhere(table, {
          scope: input.scope,
          connectionId: input.connectionId,
        }),
      );
  }

  async updateConnection(
    input: ScopedVersion & {
      patch: Partial<ExternalMcpConnectionConfig>;
      now: string;
    },
  ) {
    const current = await this.getConnectionForScope(
      input.scope,
      input.connectionId,
    );
    if (
      !current ||
      (input.expectedConfigVersion !== undefined &&
        input.expectedConfigVersion !== current.configVersion)
    ) {
      return null;
    }
    const patch = input.patch;
    const revoke = (["endpointUrl", "authKind", "headerName"] as const).some(
      (key) => patch[key] !== undefined && patch[key] !== current[key],
    );
    const invalidateCatalog =
      revoke ||
      (["kind", "transport"] as const).some(
        (key) => patch[key] !== undefined && patch[key] !== current[key],
      );
    return this.changeConnection(
      { ...input, expectedConfigVersion: current.configVersion },
      {
        kind: patch.kind,
        name: patch.name,
        description: patch.description,
        endpointUrl: patch.endpointUrl,
        transport: patch.transport,
        authKind: patch.authKind,
        headerName: patch.headerName,
        costClass: patch.costClass,
        maxTimeoutMs: patch.maxTimeoutMs,
        status: "disabled",
        disabledAt: input.now,
        healthStatus: "unknown",
        healthCode: null,
        lastCheckedAt: null,
        lastSuccessAt: null,
      },
      { revoke, invalidateCatalog },
    );
  }

  async setExecutionMode(
    input: ScopedVersion & {
      executionMode: "analysis_only" | "approval_required";
      now: string;
    },
  ) {
    if (
      input.executionMode !== "analysis_only" &&
      input.executionMode !== "approval_required"
    ) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    return this.changeConnection(
      input,
      { executionMode: input.executionMode },
      { staleApprovals: input.executionMode === "analysis_only" },
    );
  }

  async setConnectionEnabled(
    input: ScopedVersion & {
      enabled: boolean;
      now: string;
      health?: ExternalMcpConnectionHealth;
    },
  ) {
    return this.changeConnection(
      input,
      {
        status: input.enabled ? "active" : "disabled",
        disabledAt: input.enabled ? null : input.now,
        ...(input.health ? healthFields(input.health, input.now) : {}),
      },
      { staleApprovals: !input.enabled },
    );
  }

  async updateConnectionHealth(
    input: ScopedVersion & { now: string; health: ExternalMcpConnectionHealth },
  ) {
    const { db, samMcpConnections: table } = await this.context();
    const [row] = await db
      .update(table)
      .set(healthFields(input.health, input.now))
      .where(
        and(
          this.connectionWhere(table, input),
          ne(table.status, "disconnected"),
        ),
      )
      .returning();
    return row ?? null;
  }

  async revokeActiveCredential(input: ScopedVersion & { now: string }) {
    return this.changeConnection(
      input,
      {
        status: "disabled",
        disabledAt: input.now,
        healthStatus: "unknown",
        healthCode: null,
        lastCheckedAt: null,
        lastSuccessAt: null,
      },
      { revoke: true, invalidateCatalog: true },
    );
  }

  async disconnectConnection(
    input: ScopedVersion & { now: string; actorUserId: string },
  ) {
    return this.changeConnection(
      input,
      { status: "disconnected", disabledAt: input.now },
      {
        revoke: true,
        invalidateCatalog: true,
        disconnectActor: input.actorUserId,
      },
    );
  }

  async reconnectConnection(
    input: ScopedVersion & { now: string; actorUserId: string },
  ) {
    const { samMcpConnections: table, samMcpOperationEvents: events } =
      await this.context();
    const where = and(
      this.connectionWhere(table, input),
      eq(table.status, "disconnected"),
    );
    const results = await runBatch((tx) => {
      const current = tx.select({ id: table.id }).from(table).where(where);
      return [
        this.lockConnection(tx, table, input),
        tx.insert(events).select(sql`
          select ${crypto.randomUUID()}, ${input.scope.organizationId}, ${input.connectionId}, null,
            'reconnected', ${input.actorUserId}, 'disabled', null, 0, ${input.now}
          where ${exists(current)}
        `),
        tx
          .update(table)
          .set({
            status: "disabled",
            disabledAt: input.now,
            healthStatus: "unknown",
            healthCode: null,
            lastCheckedAt: null,
            configVersion: sql`${table.configVersion} + 1`,
            updatedAt: input.now,
          })
          .where(where)
          .returning(),
      ];
    }, this.injectedDb);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- last batch statement is update().returning()
    const [row] = (results.at(-1) as ExternalMcpConnection[]) ?? [];
    return row ?? null;
  }

  async deleteConnection(
    input: ScopedVersion & { now: string; actorUserId: string },
  ): Promise<ExternalMcpConnection | null> {
    const {
      db,
      samMcpConnections: connections,
      samMcpCredentials: credentials,
      samMcpTools: tools,
      samMcpToolGrants: grants,
      samMcpOperations: operations,
      samMcpOperationEvents: events,
      samMcpApprovals: approvals,
      samMcpApprovalEvents: approvalEvents,
      samMcpLegacyQuarantine: quarantine,
      samWordPressSites: wpSites,
      samWordPressDetectedPlugins: wpPlugins,
      samWordPressContentTypes: wpTypes,
    } = await this.context();

    const current = await this.getConnectionForScope(
      input.scope,
      input.connectionId,
    );
    if (!current) return null;

    // Never allow deleting a connection while a write operation is in flight or reconciling.
    const [inFlight] = await db
      .select({ id: approvals.id })
      .from(approvals)
      .where(
        and(
          eq(approvals.organizationId, input.scope.organizationId),
          eq(approvals.connectionId, input.connectionId),
          sql`${approvals.executionState} in ('dispatching', 'reconciling')`,
        ),
      )
      .limit(1);
    if (inFlight) {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }

    const org = input.scope.organizationId;
    const id = input.connectionId;
    const connWhere = and(
      eq(connections.organizationId, org),
      eq(connections.id, id),
      scopeWhere(connections, input.scope),
    );
    const guard = exists(
      db.select({ id: connections.id }).from(connections).where(connWhere),
    );

    const results = await runBatch((tx) => {
      const txGuard = exists(
        tx.select({ id: connections.id }).from(connections).where(connWhere),
      );
      return [
        tx
          .delete(approvalEvents)
          .where(
            and(
              eq(approvalEvents.organizationId, org),
              eq(approvalEvents.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(approvals)
          .where(
            and(
              eq(approvals.organizationId, org),
              eq(approvals.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(events)
          .where(
            and(
              eq(events.organizationId, org),
              eq(events.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(operations)
          .where(
            and(
              eq(operations.organizationId, org),
              eq(operations.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(grants)
          .where(
            and(
              eq(grants.organizationId, org),
              eq(grants.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(tools)
          .where(
            and(
              eq(tools.organizationId, org),
              eq(tools.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(credentials)
          .where(
            and(
              eq(credentials.organizationId, org),
              eq(credentials.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(wpTypes)
          .where(
            and(
              eq(wpTypes.organizationId, org),
              eq(wpTypes.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(wpPlugins)
          .where(
            and(
              eq(wpPlugins.organizationId, org),
              eq(wpPlugins.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .delete(wpSites)
          .where(
            and(
              eq(wpSites.organizationId, org),
              eq(wpSites.connectionId, id),
              txGuard,
            ),
          ),
        tx
          .update(quarantine)
          .set({ promotedConnectionId: null })
          .where(
            and(
              eq(quarantine.organizationId, org),
              eq(quarantine.promotedConnectionId, id),
              guard,
            ),
          ),
        tx.delete(connections).where(connWhere).returning(),
      ];
    }, this.injectedDb);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- last batch statement is delete().returning()
    const [deleted] = (results.at(-1) as ExternalMcpConnection[]) ?? [];
    return deleted ?? null;
  }

  private async changeConnection(
    input: ScopedVersion & { now: string },
    patch: Partial<ConnectionInsert>,
    {
      revoke = false,
      invalidateCatalog = false,
      staleApprovals = false,
      disconnectActor,
    }: {
      revoke?: boolean;
      invalidateCatalog?: boolean;
      staleApprovals?: boolean;
      disconnectActor?: string;
    } = {},
  ) {
    const {
      db,
      samMcpConnections: table,
      samMcpCredentials: credentials,
      samMcpOperationEvents: events,
      samMcpToolGrants: grants,
      samMcpApprovals: approvals,
    } = await this.context();
    const shouldStaleApprovals = revoke || invalidateCatalog || staleApprovals;
    const where = and(
      this.connectionWhere(table, input),
      ne(table.status, "disconnected"),
    );
    const update = (tx: ExternalMcpQueryDb) =>
      tx
        .update(table)
        .set({
          ...patch,
          updatedAt: input.now,
          configVersion: sql`${table.configVersion} + 1`,
          catalogVersion: invalidateCatalog
            ? sql`${table.catalogVersion} + 1`
            : undefined,
        })
        .where(where)
        .returning();
    if (!shouldStaleApprovals) {
      const [row] = await update(db);
      return row ?? null;
    }
    const results = await runBatch((tx) => {
      const current = tx.select({ id: table.id }).from(table).where(where);
      const statements: Promise<unknown>[] = [
        this.lockConnection(tx, table, input),
      ];
      if (revoke)
        statements.push(
          tx
            .update(credentials)
            .set({ revokedAt: input.now })
            .where(
              and(
                eq(credentials.organizationId, input.scope.organizationId),
                eq(credentials.connectionId, input.connectionId),
                isNull(credentials.revokedAt),
                exists(current),
              ),
            ),
        );
      if (invalidateCatalog)
        statements.push(revokeGrants(tx, grants, input, exists(current)));
      if (shouldStaleApprovals)
        statements.push(
          tx
            .update(approvals)
            .set({
              status: "stale",
              errorCode: "APPROVAL_STALE",
              decisionNote: "Connection configuration or permissions changed.",
              updatedAt: input.now,
            })
            .where(
              and(
                eq(approvals.organizationId, input.scope.organizationId),
                eq(approvals.connectionId, input.connectionId),
                sql`${approvals.status} in ('pending', 'approved')`,
                exists(current),
              ),
            ),
        );
      if (disconnectActor)
        statements.push(
          tx.insert(events).select(sql`
          select ${crypto.randomUUID()}, ${input.scope.organizationId}, ${input.connectionId}, null,
            'disconnected', ${disconnectActor}, 'disconnected', null, 0, ${input.now}
          where ${exists(current)}
        `),
        );
      return [...statements, update(tx)] as const;
    }, this.injectedDb);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the last batch statement is update().returning()
    const [row] = results.at(-1) as ExternalMcpConnection[];
    return row ?? null;
  }

  async rotateCredential(input: ExternalMcpCredentialMutation) {
    const {
      samMcpConnections: table,
      samMcpCredentials: credentials,
      samMcpToolGrants: grants,
      samMcpApprovals: approvals,
    } = await this.context();
    const where = and(
      this.connectionWhere(table, input),
      ne(table.status, "disconnected"),
      ne(table.authKind, "none"),
    );
    const org = input.scope.organizationId;
    const id = input.connectionId;
    const target = and(
      eq(credentials.organizationId, org),
      eq(credentials.connectionId, id),
    );
    const [, , [row]] = await runBatch((tx) => {
      const current = tx.select({ id: table.id }).from(table).where(where);
      const latest = tx
        .select({ version: sql`coalesce(max(${credentials.version}), 0) + 1` })
        .from(credentials)
        .where(target);
      return [
        this.lockConnection(tx, table, input),
        tx
          .update(credentials)
          .set({ revokedAt: input.now })
          .where(and(target, isNull(credentials.revokedAt), exists(current))),
        tx
          .insert(credentials)
          .select(
            sql`
          select ${org}, ${id}, (${latest}), ${input.credential.keyId}, ${input.credential.ciphertext},
            ${input.actorUserId}, ${input.now}, null where ${exists(current)}
        `,
          )
          .returning(),
        revokeGrants(tx, grants, input, exists(current)),
        tx
          .update(approvals)
          .set({
            status: "stale",
            errorCode: "APPROVAL_STALE",
            decisionNote: "Connection credentials were rotated.",
            updatedAt: input.now,
          })
          .where(
            and(
              eq(approvals.organizationId, org),
              eq(approvals.connectionId, id),
              sql`${approvals.status} in ('pending', 'approved')`,
              exists(current),
            ),
          ),
        tx
          .update(table)
          .set({
            configVersion: sql`${table.configVersion} + 1`,
            catalogVersion: sql`${table.catalogVersion} + 1`,
            updatedAt: input.now,
            status: "disabled",
            disabledAt: input.now,
            healthStatus: "unknown",
            healthCode: null,
            lastCheckedAt: null,
            lastSuccessAt: null,
          })
          .where(where),
      ];
    }, this.injectedDb);
    return row ?? null;
  }

  async upsertDiscoveredCatalog(input: ExternalMcpCatalogSnapshot) {
    const tables = await this.context();
    const records = await prepareCatalog(input);
    const results = await runBatch((tx) => {
      const { statements, advance } = catalogStatements(
        tx,
        tables,
        input,
        records,
      );
      const current = tx
        .select({ id: tables.samMcpConnections.id })
        .from(tables.samMcpConnections)
        .where(
          and(
            this.connectionWhere(tables.samMcpConnections, input),
            eq(
              tables.samMcpConnections.catalogVersion,
              input.expectedCatalogVersion,
            ),
          ),
        );
      // Mark pending/approved proposals stale when the remote catalog advances.
      const stale = tx
        .update(tables.samMcpApprovals)
        .set({
          status: "stale",
          errorCode: "APPROVAL_STALE",
          decisionNote: "The remote tool catalog changed.",
          updatedAt: input.now,
        })
        .where(
          and(
            eq(
              tables.samMcpApprovals.organizationId,
              input.scope.organizationId,
            ),
            eq(tables.samMcpApprovals.connectionId, input.connectionId),
            sql`${tables.samMcpApprovals.status} in ('pending', 'approved')`,
            exists(current),
          ),
        );
      // The version advances after all writes so the guard uses the same snapshot.
      return [...statements, stale, advance];
    }, this.injectedDb);
    const advanced = results.at(-1);
    return Array.isArray(advanced) && advanced.length === 1
      ? input.expectedCatalogVersion + 1
      : null;
  }

  async listCatalog(input: ExternalMcpConnectionRef) {
    const {
      db,
      samMcpTools: table,
      samMcpConnections: connections,
    } = await this.context();
    return db
      .select(getTableColumns(table))
      .from(table)
      .innerJoin(
        connections,
        and(
          eq(table.organizationId, connections.organizationId),
          eq(table.connectionId, connections.id),
          eq(table.catalogVersion, connections.catalogVersion),
        ),
      )
      .where(
        and(this.connectionWhere(connections, input), isNull(table.retiredAt)),
      )
      .orderBy(table.modelAlias);
  }

  async setToolGrant(
    input: ExternalMcpConnectionRef & { grant: ExternalMcpToolGrantInput },
  ) {
    const {
      samMcpConnections: table,
      samMcpTools: tools,
      samMcpToolGrants: grants,
      samMcpApprovals: approvals,
    } = await this.context();
    const {
      id,
      toolId,
      effect,
      riskClass = "unknown",
      schemaFingerprint,
      grantedByUserId = null,
      grantedAt,
    } = input.grant;
    const org = input.scope.organizationId;
    const connectionId = input.connectionId;
    const results = await runBatch((tx) => {
      const current = tx
        .select({ id: tools.id })
        .from(tools)
        .innerJoin(
          table,
          and(
            eq(tools.organizationId, table.organizationId),
            eq(tools.connectionId, table.id),
            eq(tools.catalogVersion, table.catalogVersion),
          ),
        )
        .where(
          and(
            this.connectionWhere(table, input),
            ne(table.status, "disconnected"),
            eq(tools.id, toolId),
            eq(tools.schemaFingerprint, schemaFingerprint),
            isNull(tools.retiredAt),
          ),
        );
      return [
        this.lockConnection(tx, table, input),
        tx
          .update(grants)
          .set({ revokedAt: grantedAt })
          .where(
            and(
              eq(grants.organizationId, org),
              eq(grants.connectionId, connectionId),
              eq(grants.toolId, toolId),
              isNull(grants.revokedAt),
              exists(current),
            ),
          ),
        ...(effect !== "allow_write_with_approval"
          ? [
              tx
                .update(approvals)
                .set({
                  status: "stale",
                  errorCode: "APPROVAL_STALE",
                  decisionNote: "Tool write grant was revoked or changed.",
                  updatedAt: grantedAt,
                })
                .where(
                  and(
                    eq(approvals.organizationId, org),
                    eq(approvals.connectionId, connectionId),
                    eq(approvals.toolId, toolId),
                    sql`${approvals.status} in ('pending', 'approved')`,
                    exists(current),
                  ),
                ),
            ]
          : []),
        tx
          .insert(grants)
          .select(
            sql`
          select ${id}, ${org}, ${connectionId}, ${toolId}, ${effect}, ${riskClass},
            ${schemaFingerprint}, ${grantedByUserId}, ${grantedAt}, null where ${exists(current)}
        `,
          )
          .returning(),
      ];
    }, this.injectedDb);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the last batch statement is insert().returning()
    const [row] = (results.at(-1) as (typeof grants.$inferSelect)[]) ?? [];
    return row ?? null;
  }

  async listActiveToolGrants(input: ExternalMcpConnectionRef) {
    const {
      db,
      samMcpConnections: table,
      samMcpToolGrants: grants,
    } = await this.context();
    return db
      .select(getTableColumns(grants))
      .from(grants)
      .innerJoin(
        table,
        and(
          eq(grants.organizationId, table.organizationId),
          eq(grants.connectionId, table.id),
        ),
      )
      .where(and(this.connectionWhere(table, input), isNull(grants.revokedAt)));
  }

  async recordOperation(
    input: ExternalMcpConnectionRef & {
      operation: ExternalMcpOperationInput;
      dispatchGuard?: {
        configVersion: number;
        catalogVersion: number;
        grantId: string;
        schemaFingerprint: string;
        grantEffect?: "allow_read" | "allow_write_with_approval";
      };
    },
  ) {
    const {
      db,
      samMcpConnections: connections,
      samMcpOperations: table,
      samMcpTools: tools,
      samMcpToolGrants: grants,
    } = await this.context();
    const target = scopeColumns(input.scope);
    const operation = input.operation;
    const guard = input.dispatchGuard;
    const requiredGrantEffect = guard?.grantEffect ?? "allow_read";
    const authorized =
      guard &&
      db
        .select({ id: tools.id })
        .from(tools)
        .innerJoin(
          grants,
          and(
            eq(grants.organizationId, tools.organizationId),
            eq(grants.connectionId, tools.connectionId),
            eq(grants.toolId, tools.id),
            eq(grants.schemaFingerprint, tools.schemaFingerprint),
          ),
        )
        .where(
          and(
            eq(tools.organizationId, connections.organizationId),
            eq(tools.connectionId, connections.id),
            eq(tools.id, operation.toolId ?? ""),
            eq(tools.catalogVersion, guard.catalogVersion),
            isNull(tools.retiredAt),
            eq(tools.schemaFingerprint, guard.schemaFingerprint),
            eq(grants.id, guard.grantId),
            eq(grants.effect, requiredGrantEffect),
            isNull(grants.revokedAt),
          ),
        );
    const current = db
      .select({ id: connections.id })
      .from(connections)
      .where(
        and(
          this.connectionWhere(connections, input),
          guard && authorized
            ? and(
                eq(connections.status, "active"),
                eq(connections.configVersion, guard.configVersion),
                eq(connections.catalogVersion, guard.catalogVersion),
                exists(authorized),
              )
            : undefined,
        ),
      );
    const [row] = await db
      .insert(table)
      .select(
        sql`
      select ${operation.id}, ${target.organizationId}, ${input.connectionId}, ${operation.toolId ?? null},
        ${target.projectId}, ${target.ownerUserId}, ${operation.actorUserId ?? null}, ${operation.sessionRef ?? null},
        ${operation.operationKind}, ${operation.remoteToolName ?? null}, ${operation.abilitySlug ?? null},
        ${operation.idempotencyKey}, ${operation.argumentHash ?? null}, ${operation.catalogVersion ?? 0},
        ${operation.credentialVersion ?? null}, ${metadataCode(operation.status)}, ${metadataCode(operation.errorCode)},
        ${operation.durationMs ?? 0}, ${operation.createdAt}, ${operation.completedAt ?? null} where ${exists(current)}
    `,
      )
      .onConflictDoNothing({
        target: [
          table.organizationId,
          table.connectionId,
          table.idempotencyKey,
        ],
      })
      .returning();
    return row ?? null;
  }

  async finishOperation(
    input: ExternalMcpConnectionRef & {
      operationId: string;
      status: "ok" | "error" | "blocked" | "outcome_unknown" | "failed";
      errorCode?: string;
      durationMs: number;
      now: string;
    },
  ) {
    const {
      samMcpConnections: connections,
      samMcpOperations: operations,
      samMcpOperationEvents: events,
    } = await this.context();
    const [finished] = await runBatch((tx) => {
      const scope = tx
        .select({ id: connections.id })
        .from(connections)
        .where(this.connectionWhere(connections, input));
      const operation = and(
        eq(operations.id, input.operationId),
        eq(operations.organizationId, input.scope.organizationId),
        eq(operations.connectionId, input.connectionId),
        exists(scope),
      );
      return [
        tx
          .update(operations)
          .set({
            status: input.status,
            errorCode: metadataCode(input.errorCode),
            durationMs: input.durationMs,
            completedAt: input.now,
          })
          .where(and(operation, eq(operations.status, "executing")))
          .returning({ id: operations.id }),
        tx
          .insert(events)
          .select(
            sql`
          select ${operations.id}, ${operations.organizationId}, ${operations.connectionId},
                 ${operations.id}, 'execution_finished', ${operations.actorUserId}, ${operations.status},
                 ${operations.errorCode}, ${operations.durationMs}, ${operations.completedAt}
          from ${operations}
          where ${and(operation, eq(operations.completedAt, input.now))}
        `,
          )
          .onConflictDoNothing({ target: events.id }),
      ];
    }, this.injectedDb);
    return finished.length === 1;
  }

  async appendOperationEvent(
    input: ExternalMcpConnectionRef & { event: ExternalMcpOperationEventInput },
  ) {
    const {
      db,
      samMcpConnections: connections,
      samMcpOperations: operations,
      samMcpOperationEvents: table,
    } = await this.context();
    const event = input.event;
    const current = db
      .select({ id: connections.id })
      .from(connections)
      .where(
        and(
          this.connectionWhere(connections, input),
          event.operationId != null
            ? exists(
                db
                  .select({ id: operations.id })
                  .from(operations)
                  .where(
                    and(
                      eq(operations.id, event.operationId),
                      eq(operations.organizationId, connections.organizationId),
                      eq(operations.connectionId, connections.id),
                    ),
                  ),
              )
            : undefined,
        ),
      );
    const [row] = await db
      .insert(table)
      .select(
        sql`
      select ${event.id}, ${input.scope.organizationId}, ${input.connectionId}, ${event.operationId ?? null},
        ${metadataCode(event.eventType)}, ${event.actorUserId ?? null}, ${metadataCode(event.statusCode)},
        ${metadataCode(event.errorCode)}, ${event.durationMs ?? 0}, ${event.createdAt} where ${exists(current)}
    `,
      )
      .returning();
    return row ?? null;
  }

  async listRecentActivity(
    input: ExternalMcpConnectionRef & { limit?: number },
  ) {
    const {
      db,
      samMcpConnections: connections,
      samMcpOperationEvents: events,
    } = await this.context();
    const limit = Number.isSafeInteger(input.limit)
      ? Math.max(1, Math.min(input.limit ?? 50, 100))
      : 50;
    return db
      .select(getTableColumns(events))
      .from(events)
      .innerJoin(
        connections,
        and(
          eq(events.organizationId, connections.organizationId),
          eq(events.connectionId, connections.id),
        ),
      )
      .where(this.connectionWhere(connections, input))
      .orderBy(desc(events.createdAt), desc(events.id))
      .limit(limit);
  }

  async listRecentActivityForScope(input: {
    scope: ExternalMcpScope;
    connectionId?: string;
    limit?: number;
  }) {
    const {
      db,
      samMcpConnections: connections,
      samMcpOperationEvents: events,
    } = await this.context();
    const limit = Number.isSafeInteger(input.limit)
      ? Math.max(1, Math.min(input.limit ?? 50, 100))
      : 50;
    return db
      .select({
        ...getTableColumns(events),
        connectionName: connections.name,
      })
      .from(events)
      .innerJoin(
        connections,
        and(
          eq(events.organizationId, connections.organizationId),
          eq(events.connectionId, connections.id),
        ),
      )
      .where(
        and(
          scopeWhere(connections, input.scope),
          input.connectionId
            ? eq(connections.id, input.connectionId)
            : undefined,
        ),
      )
      .orderBy(desc(events.createdAt), desc(events.id))
      .limit(limit);
  }

  async upsertLegacyQuarantineEntry(entry: ExternalMcpLegacyImport) {
    const { db, samMcpLegacyQuarantine: table } = await this.context();
    const [row] = await db
      .insert(table)
      .values({
        ...entry,
        importStatus: "quarantined",
        promotedConnectionId: null,
        promotedByUserId: null,
        promotedAt: null,
      })
      .onConflictDoNothing({
        target: [table.organizationId, table.legacyServerId],
      })
      .returning({ id: table.id });
    return Boolean(row);
  }

  async listLegacyQuarantineForOrg(
    organizationId: string,
  ): Promise<ExternalMcpLegacyQuarantineEntry[]> {
    const { db, samMcpLegacyQuarantine: table } = await this.context();
    const { credentialCiphertext: _ciphertext, ...metadata } =
      getTableColumns(table);
    return db
      .select(metadata)
      .from(table)
      .where(eq(table.organizationId, organizationId))
      .orderBy(desc(table.importedAt), table.id);
  }

  /** Internal promotion read. Callers return metadata via listLegacyQuarantineForOrg. */
  async getLegacyQuarantineEntry(organizationId: string, quarantineId: string) {
    const { db, samMcpLegacyQuarantine: table } = await this.context();
    const [row] = await db
      .select()
      .from(table)
      .where(
        and(
          eq(table.organizationId, organizationId),
          eq(table.id, quarantineId),
        ),
      );
    return row ?? null;
  }

  async markLegacyQuarantinePromoted(
    input: ExternalMcpNewConnection & { quarantineId: string },
  ) {
    const {
      samMcpLegacyQuarantine: table,
      samMcpConnections: connections,
      samMcpCredentials: credentials,
      samMcpOperationEvents: events,
      projects: projectTable,
    } = await this.context();
    const org = input.scope.organizationId;
    const where = and(
      eq(table.organizationId, org),
      eq(table.id, input.quarantineId),
      eq(table.importStatus, "quarantined"),
    );
    const secret = input.credential;
    const [, [row]] = await runBatch((tx) => {
      const current = tx
        .select({ organizationId: table.organizationId })
        .from(table)
        .where(where);
      return [
        tx.update(table).set({ importStatus: "quarantined" }).where(where),
        tx
          .insert(connections)
          .values({
            ...connectionValues(input, tx, projectTable),
            organizationId: sql`(${current})`,
          })
          .returning(),
        ...(secret
          ? [tx.insert(credentials).values(initialCredential(input, secret))]
          : []),
        tx
          .update(table)
          .set({
            importStatus: "promoted",
            promotedConnectionId: input.id,
            promotedByUserId: input.actorUserId,
            promotedAt: input.now,
          })
          .where(where),
        tx.insert(events).values({
          id: crypto.randomUUID(),
          organizationId: org,
          connectionId: input.id,
          eventType: "legacy_promoted",
          actorUserId: input.actorUserId,
          createdAt: input.now,
        }),
      ];
    }, this.injectedDb);
    return row;
  }

  async markLegacyQuarantineDiscarded(
    organizationId: string,
    quarantineId: string,
  ) {
    const { db, samMcpLegacyQuarantine: table } = await this.context();
    const [row] = await db
      .update(table)
      .set({ importStatus: "discarded" })
      .where(
        and(
          eq(table.organizationId, organizationId),
          eq(table.id, quarantineId),
          eq(table.importStatus, "quarantined"),
        ),
      )
      .returning({ id: table.id });
    return Boolean(row);
  }
}
