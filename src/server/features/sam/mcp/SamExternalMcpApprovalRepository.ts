/* eslint-disable max-lines -- keeps scoped approval queries and atomic single-claim transitions together */
import { and, desc, eq, inArray, lte, gt, sql } from "drizzle-orm";
import { runBatch } from "@/db/runBatch";
import * as sqliteSam from "@/db/sam.schema";
import type {
  WordPressApprovalExecutionState,
  WordPressApprovalStatus,
} from "@/shared/samWordPressWriteInputs";
import {
  SamExternalMcpRepository,
  type ExternalMcpRepositoryDb,
  type ExternalMcpScope,
} from "./SamExternalMcpRepository";
import { scopeColumns } from "./samExternalMcpRepositoryQueries";

function approvalScopeWhere(
  approvals: typeof sqliteSam.samMcpApprovals,
  scope: ExternalMcpScope,
) {
  return scope.projectId
    ? and(
        eq(approvals.organizationId, scope.organizationId),
        eq(approvals.projectId, scope.projectId),
      )
    : and(
        eq(approvals.organizationId, scope.organizationId),
        eq(approvals.ownerUserId, scope.ownerUserId ?? ""),
      );
}

export type SamMcpApprovalRow = typeof sqliteSam.samMcpApprovals.$inferSelect;
export type SamMcpApprovalInsert =
  typeof sqliteSam.samMcpApprovals.$inferInsert;
export type SamMcpApprovalEventRow =
  typeof sqliteSam.samMcpApprovalEvents.$inferSelect;

type ApprovalDb = {
  select: ExternalMcpRepositoryDb["select"];
  insert: ExternalMcpRepositoryDb["insert"];
  update: ExternalMcpRepositoryDb["update"];
};

export type CreateApprovalInput = {
  scope: ExternalMcpScope;
  connectionId: string;
  actorUserId: string;
  now: string;
  approval: Omit<
    SamMcpApprovalInsert,
    "organizationId" | "connectionId" | "projectId" | "ownerUserId"
  >;
};

export type ClaimApprovalInput = {
  scope: ExternalMcpScope;
  connectionId: string;
  approvalId: string;
  actorUserId: string;
  operationId: string;
  expectedCredentialVersion: number;
  expectedCatalogVersion: number;
  expectedSchemaFingerprint: string;
  expectedPayloadHash: string;
  expectedSiteIdentityHash: string;
  now: string;
};

export class SamExternalMcpApprovalRepository {
  private readonly registry: SamExternalMcpRepository;

  constructor(private readonly injectedDb?: ExternalMcpRepositoryDb) {
    this.registry = new SamExternalMcpRepository(injectedDb);
  }

  private async context() {
    if (this.injectedDb) {
      return {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- libSQL and D1/PG share the Drizzle select/insert/update builders
        db: this.injectedDb as unknown as ApprovalDb,
        ...sqliteSam,
      };
    }
    const [{ db }, schema] = await Promise.all([
      import("@/db"),
      import("@/db/schema"),
    ]);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- libSQL and D1/PG share the Drizzle select/insert/update builders
    return { db: db as unknown as ApprovalDb, ...schema };
  }

  async createApproval(input: CreateApprovalInput): Promise<SamMcpApprovalRow> {
    await this.registry.assertAuthorizedScope(input.scope, input.actorUserId);
    const { samMcpApprovals: approvals, samMcpApprovalEvents: events } =
      await this.context();
    const scoped = scopeColumns(input.scope);
    const row: SamMcpApprovalInsert = {
      ...input.approval,
      organizationId: input.scope.organizationId,
      connectionId: input.connectionId,
      projectId: scoped.projectId,
      ownerUserId: scoped.ownerUserId,
    };
    const eventType =
      row.status === "proposal_only" ? "proposal_only_created" : "proposed";
    await runBatch(
      (tx) => [
        tx.insert(approvals).values(row),
        tx.insert(events).values({
          id: crypto.randomUUID(),
          organizationId: input.scope.organizationId,
          connectionId: input.connectionId,
          approvalId: row.id,
          eventType,
          actorUserId: input.actorUserId,
          fromStatus: null,
          toStatus: row.status ?? "pending",
          fromExecutionState: null,
          toExecutionState: row.executionState ?? "pending_approval",
          errorCode: null,
          note: null,
          createdAt: input.now,
        }),
      ],
      this.injectedDb,
    );
    const saved = await this.getApprovalForScope(
      input.scope,
      input.connectionId,
      row.id,
    );
    if (!saved) throw new Error("Failed to persist approval record.");
    return saved;
  }

  async getApprovalForScope(
    scope: ExternalMcpScope,
    connectionId: string,
    approvalId: string,
  ): Promise<SamMcpApprovalRow | null> {
    const { db, samMcpApprovals: approvals } = await this.context();
    const [row] = await db
      .select()
      .from(approvals)
      .where(
        and(
          approvalScopeWhere(approvals, scope),
          eq(approvals.connectionId, connectionId),
          eq(approvals.id, approvalId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async getApprovalByIdempotencyKey(
    scope: ExternalMcpScope,
    connectionId: string,
    idempotencyKey: string,
  ): Promise<SamMcpApprovalRow | null> {
    const { db, samMcpApprovals: approvals } = await this.context();
    const [row] = await db
      .select()
      .from(approvals)
      .where(
        and(
          approvalScopeWhere(approvals, scope),
          eq(approvals.connectionId, connectionId),
          eq(approvals.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  async listApprovalsForConnection(
    scope: ExternalMcpScope,
    connectionId: string,
    actorUserId: string,
    limit = 50,
  ): Promise<SamMcpApprovalRow[]> {
    await this.registry.assertAuthorizedScope(scope, actorUserId);
    const { db, samMcpApprovals: approvals } = await this.context();
    return db
      .select()
      .from(approvals)
      .where(
        and(
          approvalScopeWhere(approvals, scope),
          eq(approvals.connectionId, connectionId),
        ),
      )
      .orderBy(desc(approvals.createdAt))
      .limit(Math.min(Math.max(1, limit), 100));
  }

  async listApprovalsForScope(input: {
    scope: ExternalMcpScope;
    actorUserId: string;
    connectionId?: string;
    status?: WordPressApprovalStatus;
    limit?: number;
  }): Promise<SamMcpApprovalRow[]> {
    await this.registry.assertAuthorizedScope(input.scope, input.actorUserId);
    const { db, samMcpApprovals: approvals } = await this.context();
    return db
      .select()
      .from(approvals)
      .where(
        and(
          approvalScopeWhere(approvals, input.scope),
          input.connectionId
            ? eq(approvals.connectionId, input.connectionId)
            : undefined,
          input.status ? eq(approvals.status, input.status) : undefined,
        ),
      )
      .orderBy(desc(approvals.createdAt))
      .limit(Math.min(Math.max(1, input.limit ?? 50), 100));
  }

  async listApprovalEventsForScope(input: {
    scope: ExternalMcpScope;
    actorUserId: string;
    connectionId?: string;
    limit?: number;
  }): Promise<SamMcpApprovalEventRow[]> {
    await this.registry.assertAuthorizedScope(input.scope, input.actorUserId);
    const {
      db,
      samMcpApprovals: approvals,
      samMcpApprovalEvents: events,
    } = await this.context();
    const rows = await db
      .select({
        id: events.id,
        organizationId: events.organizationId,
        connectionId: events.connectionId,
        approvalId: events.approvalId,
        eventType: events.eventType,
        actorUserId: events.actorUserId,
        fromStatus: events.fromStatus,
        toStatus: events.toStatus,
        fromExecutionState: events.fromExecutionState,
        toExecutionState: events.toExecutionState,
        errorCode: events.errorCode,
        note: events.note,
        createdAt: events.createdAt,
      })
      .from(events)
      .innerJoin(
        approvals,
        and(
          eq(events.organizationId, approvals.organizationId),
          eq(events.approvalId, approvals.id),
        ),
      )
      .where(
        and(
          approvalScopeWhere(approvals, input.scope),
          input.connectionId
            ? eq(events.connectionId, input.connectionId)
            : undefined,
        ),
      )
      .orderBy(desc(events.createdAt))
      .limit(Math.min(Math.max(1, input.limit ?? 50), 100));
    return rows;
  }

  async approvePending(input: {
    scope: ExternalMcpScope;
    connectionId: string;
    approvalId: string;
    actorUserId: string;
    expectedPayloadHash: string;
    decisionNote?: string;
    now: string;
  }): Promise<SamMcpApprovalRow | null> {
    await this.registry.assertAuthorizedScope(input.scope, input.actorUserId);
    const { samMcpApprovals: approvals } = await this.context();

    const updated = await runBatch(
      (tx) => [
        tx
          .update(approvals)
          .set({
            status: "approved",
            executionState: "approved",
            approvedByUserId: input.actorUserId,
            decisionNote: input.decisionNote ?? null,
            decidedAt: input.now,
            updatedAt: input.now,
          })
          .where(
            and(
              approvalScopeWhere(approvals, input.scope),
              eq(approvals.connectionId, input.connectionId),
              eq(approvals.id, input.approvalId),
              eq(approvals.status, "pending"),
              eq(approvals.executionState, "pending_approval"),
              eq(approvals.executionPolicy, "approval_required"),
              eq(approvals.payloadHash, input.expectedPayloadHash),
              gt(approvals.expiresAt, input.now),
            ),
          )
          .returning(),
      ],
      this.injectedDb,
    );
    const row = (updated[0] as SamMcpApprovalRow[] | undefined)?.[0] ?? null;
    if (!row) return null;
    await this.recordEvent({
      organizationId: input.scope.organizationId,
      connectionId: input.connectionId,
      approvalId: input.approvalId,
      eventType: "approved",
      actorUserId: input.actorUserId,
      fromStatus: "pending",
      toStatus: "approved",
      fromExecutionState: "pending_approval",
      toExecutionState: "approved",
      note: input.decisionNote ?? null,
      createdAt: input.now,
    });
    return row;
  }

  async rejectOrCancel(input: {
    scope: ExternalMcpScope;
    connectionId: string;
    approvalId: string;
    actorUserId: string;
    targetStatus: "rejected" | "cancelled";
    decisionNote?: string;
    now: string;
  }): Promise<SamMcpApprovalRow | null> {
    await this.registry.assertAuthorizedScope(input.scope, input.actorUserId);
    const { samMcpApprovals: approvals } = await this.context();
    const allowedFrom: WordPressApprovalStatus[] =
      input.targetStatus === "rejected"
        ? ["pending", "proposal_only"]
        : ["pending", "approved", "proposal_only"];
    const nextState: WordPressApprovalExecutionState =
      "cancelled_before_dispatch";
    const result = await runBatch(
      (tx) => [
        tx
          .update(approvals)
          .set({
            status: input.targetStatus,
            executionState: nextState,
            approvedByUserId:
              input.targetStatus === "rejected" ? input.actorUserId : undefined,
            decisionNote: input.decisionNote ?? null,
            decidedAt: input.now,
            completedAt: input.now,
            updatedAt: input.now,
          })
          .where(
            and(
              approvalScopeWhere(approvals, input.scope),
              eq(approvals.connectionId, input.connectionId),
              eq(approvals.id, input.approvalId),
              inArray(approvals.status, allowedFrom),
              inArray(approvals.executionState, [
                "pending_approval",
                "approved",
                "proposal_only",
              ]),
            ),
          )
          .returning(),
      ],
      this.injectedDb,
    );
    const row = (result[0] as SamMcpApprovalRow[] | undefined)?.[0] ?? null;
    if (!row) return null;
    await this.recordEvent({
      organizationId: input.scope.organizationId,
      connectionId: input.connectionId,
      approvalId: input.approvalId,
      eventType: input.targetStatus,
      actorUserId: input.actorUserId,
      toStatus: input.targetStatus,
      toExecutionState: nextState,
      note: input.decisionNote ?? null,
      createdAt: input.now,
    });
    return row;
  }

  /**
   * Atomic single-claim transition from approved -> consumed/dispatching BEFORE
   * opening any remote MCP call. Zero DB transaction is held across network I/O.
   */
  async claimApprovedForDispatch(
    input: ClaimApprovalInput,
  ): Promise<SamMcpApprovalRow | null> {
    await this.registry.assertAuthorizedScope(input.scope, input.actorUserId);
    const { samMcpApprovals: approvals } = await this.context();
    const result = await runBatch(
      (tx) => [
        tx
          .update(approvals)
          .set({
            status: "consumed",
            executionState: "dispatching",
            operationId: input.operationId,
            claimedAt: input.now,
            updatedAt: input.now,
          })
          .where(
            and(
              approvalScopeWhere(approvals, input.scope),
              eq(approvals.connectionId, input.connectionId),
              eq(approvals.id, input.approvalId),
              eq(approvals.status, "approved"),
              eq(approvals.executionState, "approved"),
              eq(approvals.executionPolicy, "approval_required"),
              eq(approvals.credentialVersion, input.expectedCredentialVersion),
              eq(approvals.catalogVersion, input.expectedCatalogVersion),
              eq(approvals.schemaFingerprint, input.expectedSchemaFingerprint),
              eq(approvals.payloadHash, input.expectedPayloadHash),
              eq(approvals.siteIdentityHash, input.expectedSiteIdentityHash),
              gt(approvals.expiresAt, input.now),
            ),
          )
          .returning(),
      ],
      this.injectedDb,
    );
    const row = (result[0] as SamMcpApprovalRow[] | undefined)?.[0] ?? null;
    if (!row) return null;
    await this.recordEvent({
      organizationId: input.scope.organizationId,
      connectionId: input.connectionId,
      approvalId: input.approvalId,
      eventType: "claimed_for_dispatch",
      actorUserId: input.actorUserId,
      fromStatus: "approved",
      toStatus: "consumed",
      fromExecutionState: "approved",
      toExecutionState: "dispatching",
      createdAt: input.now,
    });
    return row;
  }

  async transitionExecutionOutcome(input: {
    scope: ExternalMcpScope;
    connectionId: string;
    approvalId: string;
    actorUserId: string;
    fromStates: WordPressApprovalExecutionState[];
    toState: WordPressApprovalExecutionState;
    eventType: string;
    remoteObjectId?: number | null;
    remoteReceiptId?: number | null;
    afterConcurrencyToken?: string | null;
    verificationStatus?: "pending" | "verified" | "mismatch" | "unavailable";
    errorCode?: string | null;
    note?: string | null;
    now: string;
  }): Promise<SamMcpApprovalRow | null> {
    const { samMcpApprovals: approvals } = await this.context();
    const isTerminal = [
      "succeeded",
      "failed",
      "cancelled_before_dispatch",
    ].includes(input.toState);
    const result = await runBatch(
      (tx) => [
        tx
          .update(approvals)
          .set({
            executionState: input.toState,
            remoteObjectId:
              input.remoteObjectId !== undefined
                ? input.remoteObjectId
                : undefined,
            remoteReceiptId:
              input.remoteReceiptId !== undefined
                ? input.remoteReceiptId
                : undefined,
            afterConcurrencyToken:
              input.afterConcurrencyToken !== undefined
                ? input.afterConcurrencyToken
                : undefined,
            verificationStatus: input.verificationStatus ?? undefined,
            errorCode: input.errorCode ?? null,
            completedAt: isTerminal ? input.now : undefined,
            updatedAt: input.now,
          })
          .where(
            and(
              approvalScopeWhere(approvals, input.scope),
              eq(approvals.connectionId, input.connectionId),
              eq(approvals.id, input.approvalId),
              inArray(approvals.executionState, input.fromStates),
            ),
          )
          .returning(),
      ],
      this.injectedDb,
    );
    const row = (result[0] as SamMcpApprovalRow[] | undefined)?.[0] ?? null;
    if (!row) return null;
    await this.recordEvent({
      organizationId: input.scope.organizationId,
      connectionId: input.connectionId,
      approvalId: input.approvalId,
      eventType: input.eventType,
      actorUserId: input.actorUserId,
      toExecutionState: input.toState,
      errorCode: input.errorCode ?? null,
      note: input.note ?? null,
      createdAt: input.now,
    });
    return row;
  }

  async markStaleForConnection(input: {
    scope: ExternalMcpScope;
    connectionId: string;
    reason: string;
    now: string;
  }): Promise<number> {
    const { samMcpApprovals: approvals } = await this.context();
    const result = await runBatch(
      (tx) => [
        tx
          .update(approvals)
          .set({
            status: "stale",
            errorCode: "APPROVAL_STALE",
            decisionNote: input.reason,
            updatedAt: input.now,
          })
          .where(
            and(
              approvalScopeWhere(approvals, input.scope),
              eq(approvals.connectionId, input.connectionId),
              inArray(approvals.status, ["pending", "approved"]),
            ),
          )
          .returning({ id: approvals.id }),
      ],
      this.injectedDb,
    );
    return (result[0] as { id: string }[] | undefined)?.length ?? 0;
  }

  async expireDueApprovals(input: {
    scope: ExternalMcpScope;
    connectionId: string;
    now: string;
  }): Promise<number> {
    const { samMcpApprovals: approvals } = await this.context();
    const result = await runBatch(
      (tx) => [
        tx
          .update(approvals)
          .set({
            status: "expired",
            updatedAt: input.now,
          })
          .where(
            and(
              approvalScopeWhere(approvals, input.scope),
              eq(approvals.connectionId, input.connectionId),
              inArray(approvals.status, ["pending", "approved"]),
              lte(approvals.expiresAt, input.now),
            ),
          )
          .returning({ id: approvals.id }),
      ],
      this.injectedDb,
    );
    return (result[0] as { id: string }[] | undefined)?.length ?? 0;
  }

  async markApprovalStale(input: {
    scope: ExternalMcpScope;
    connectionId: string;
    approvalId: string;
    actorUserId: string;
    reason: string;
    now: string;
  }) {
    const { samMcpApprovals: approvals } = await this.context();
    await runBatch(
      (tx) => [
        tx
          .update(approvals)
          .set({
            status: "stale",
            errorCode: "APPROVAL_STALE",
            decisionNote: input.reason,
            updatedAt: input.now,
          })
          .where(
            and(
              approvalScopeWhere(approvals, input.scope),
              eq(approvals.connectionId, input.connectionId),
              eq(approvals.id, input.approvalId),
              inArray(approvals.status, ["pending", "approved"]),
            ),
          ),
      ],
      this.injectedDb,
    );
    await this.recordEvent({
      organizationId: input.scope.organizationId,
      connectionId: input.connectionId,
      approvalId: input.approvalId,
      eventType: "marked_stale",
      actorUserId: input.actorUserId,
      toStatus: "stale",
      errorCode: "APPROVAL_STALE",
      note: input.reason,
      createdAt: input.now,
    });
  }

  async recordEvent(
    event: Omit<
      SamMcpApprovalEventRow,
      | "id"
      | "fromStatus"
      | "toStatus"
      | "fromExecutionState"
      | "toExecutionState"
      | "errorCode"
      | "note"
    > & {
      fromStatus?: string | null;
      toStatus?: string | null;
      fromExecutionState?: string | null;
      toExecutionState?: string | null;
      errorCode?: string | null;
      note?: string | null;
    },
  ) {
    const { samMcpApprovalEvents: events } = await this.context();
    await runBatch(
      (tx) => [
        tx.insert(events).values({
          id: crypto.randomUUID(),
          organizationId: event.organizationId,
          connectionId: event.connectionId,
          approvalId: event.approvalId,
          eventType: event.eventType,
          actorUserId: event.actorUserId,
          fromStatus: event.fromStatus ?? null,
          toStatus: event.toStatus ?? null,
          fromExecutionState: event.fromExecutionState ?? null,
          toExecutionState: event.toExecutionState ?? null,
          errorCode: event.errorCode ?? null,
          note: event.note ?? null,
          createdAt: event.createdAt,
        }),
      ],
      this.injectedDb,
    );
  }

  async listEventsForApproval(
    scope: ExternalMcpScope,
    connectionId: string,
    approvalId: string,
    actorUserId: string,
  ): Promise<SamMcpApprovalEventRow[]> {
    await this.registry.assertAuthorizedScope(scope, actorUserId);
    const {
      db,
      samMcpApprovalEvents: events,
      samMcpApprovals: approvals,
    } = await this.context();
    return db
      .select({
        id: events.id,
        organizationId: events.organizationId,
        connectionId: events.connectionId,
        approvalId: events.approvalId,
        eventType: events.eventType,
        actorUserId: events.actorUserId,
        fromStatus: events.fromStatus,
        toStatus: events.toStatus,
        fromExecutionState: events.fromExecutionState,
        toExecutionState: events.toExecutionState,
        errorCode: events.errorCode,
        note: events.note,
        createdAt: events.createdAt,
      })
      .from(events)
      .innerJoin(
        approvals,
        and(
          eq(approvals.id, events.approvalId),
          eq(approvals.organizationId, events.organizationId),
        ),
      )
      .where(
        and(
          approvalScopeWhere(approvals, scope),
          eq(events.connectionId, connectionId),
          eq(events.approvalId, approvalId),
          sql`1 = 1`,
        ),
      )
      .orderBy(desc(events.createdAt))
      .limit(100);
  }
}
