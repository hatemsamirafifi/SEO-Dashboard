/* eslint-disable max-lines -- keeps normalized external MCP and approval schema definitions together for SQLite/PG parity */
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { organization, user } from "./better-auth-schema";
import { projects } from "./app.schema";
import { samMcpColumnEnums } from "./samMcpColumnEnums";

const { authKind, costClass, transport } = samMcpColumnEnums;

export const samMcpConnections = sqliteTable(
  "sam_mcp_connections",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "cascade",
    }),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    kind: text("kind", { enum: ["generic_mcp", "wordpress"] }).notNull(),
    name: text("name").notNull(),
    description: text("description"),
    endpointUrl: text("endpoint_url").notNull(),
    transport: text("transport", {
      enum: transport,
    }).notNull(),
    authKind: text("auth_kind", {
      enum: authKind,
    }).notNull(),
    headerName: text("header_name"),
    costClass: text("cost_class", {
      enum: costClass,
    }).notNull(),
    executionMode: text("execution_mode", {
      enum: ["analysis_only", "approval_required", "autonomous"],
    })
      .notNull()
      .default("analysis_only"),
    status: text("status", { enum: ["active", "disabled", "disconnected"] })
      .notNull()
      .default("disabled"),
    maxTimeoutMs: integer("max_timeout_ms").notNull().default(20000),
    configVersion: integer("config_version").notNull().default(1),
    catalogVersion: integer("catalog_version").notNull().default(0),
    healthStatus: text("health_status", { enum: ["unknown", "ok", "error"] })
      .notNull()
      .default("unknown"),
    healthCode: text("health_code"),
    lastCheckedAt: text("last_checked_at"),
    lastSuccessAt: text("last_success_at"),
    disabledAt: text("disabled_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "sam_mcp_connections_scope_check",
      sql`((${table.projectId} IS NOT NULL AND ${table.ownerUserId} IS NULL) OR (${table.projectId} IS NULL AND ${table.ownerUserId} IS NOT NULL))`,
    ),
    unique("sam_mcp_connections_org_id_unique").on(
      table.organizationId,
      table.id,
    ),
    index("sam_mcp_connections_project_status_idx").on(
      table.organizationId,
      table.projectId,
      table.status,
    ),
    index("sam_mcp_connections_owner_status_idx").on(
      table.organizationId,
      table.ownerUserId,
      table.status,
    ),
  ],
);

export const samMcpLegacyQuarantine = sqliteTable(
  "sam_mcp_legacy_quarantine",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    legacyServerId: text("legacy_server_id").notNull(),
    name: text("name").notNull(),
    endpointUrl: text("endpoint_url").notNull(),
    transport: text("transport", {
      enum: transport,
    }).notNull(),
    authKind: text("auth_kind", {
      enum: authKind,
    }).notNull(),
    headerName: text("header_name"),
    costClass: text("cost_class", {
      enum: costClass,
    }).notNull(),
    allowedToolsJson: text("allowed_tools_json").notNull().default("[]"),
    blockedToolsJson: text("blocked_tools_json").notNull().default("[]"),
    readOnlyToolsJson: text("read_only_tools_json").notNull().default("[]"),
    maxTimeoutMs: integer("max_timeout_ms").notNull().default(20000),
    credentialCiphertext: text("credential_ciphertext"),
    credentialKeyId: text("credential_key_id"),
    credentialStatus: text("credential_status", {
      enum: ["none", "present", "unreadable"],
    })
      .notNull()
      .default("none"),
    legacyUpdatedAt: text("legacy_updated_at"),
    importStatus: text("import_status", {
      enum: ["quarantined", "promoted", "discarded"],
    })
      .notNull()
      .default("quarantined"),
    promotedConnectionId: text("promoted_connection_id").references(
      () => samMcpConnections.id,
      { onDelete: "set null" },
    ),
    promotedByUserId: text("promoted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    promotedAt: text("promoted_at"),
    importedAt: text("imported_at").notNull(),
  },
  (table) => [
    unique("sam_mcp_legacy_quarantine_org_legacy_unique").on(
      table.organizationId,
      table.legacyServerId,
    ),
  ],
);

export const samMcpCredentials = sqliteTable(
  "sam_mcp_credentials",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    version: integer("version").notNull(),
    keyId: text("key_id").notNull(),
    ciphertext: text("ciphertext").notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    primaryKey({
      columns: [table.organizationId, table.connectionId, table.version],
    }),
    uniqueIndex("sam_mcp_credentials_active_idx")
      .on(table.organizationId, table.connectionId)
      .where(sql`${table.revokedAt} IS NULL`),
    foreignKey({
      name: "sam_mcp_credentials_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);

export const samMcpTools = sqliteTable(
  "sam_mcp_tools",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    id: text("id").notNull(),
    remoteName: text("remote_name").notNull(),
    modelAlias: text("model_alias").notNull(),
    abilitySlug: text("ability_slug"),
    identityDiscriminator: text("identity_discriminator")
      .notNull()
      .default("mcp_tool"),
    description: text("description").notNull().default(""),
    inputSchemaJson: text("input_schema_json").notNull(),
    outputSchemaJson: text("output_schema_json"),
    schemaFingerprint: text("schema_fingerprint").notNull(),
    catalogVersion: integer("catalog_version").notNull(),
    sideEffectHint: text("side_effect_hint").notNull().default("unknown"),
    lastSeenAt: text("last_seen_at").notNull(),
    retiredAt: text("retired_at"),
  },
  (table) => [
    primaryKey({
      columns: [table.organizationId, table.connectionId, table.id],
    }),
    unique("sam_mcp_tools_alias_unique").on(
      table.organizationId,
      table.connectionId,
      table.modelAlias,
    ),
    unique("sam_mcp_tools_identity_unique").on(
      table.organizationId,
      table.connectionId,
      table.remoteName,
      table.identityDiscriminator,
    ),
    foreignKey({
      name: "sam_mcp_tools_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);

export const samMcpToolGrants = sqliteTable(
  "sam_mcp_tool_grants",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    toolId: text("tool_id").notNull(),
    effect: text("effect", {
      enum: ["allow_read", "allow_write_with_approval", "deny"],
    }).notNull(),
    riskClass: text("risk_class").notNull().default("unknown"),
    schemaFingerprint: text("schema_fingerprint").notNull(),
    grantedByUserId: text("granted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    grantedAt: text("granted_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    uniqueIndex("sam_mcp_tool_grants_active_idx")
      .on(table.organizationId, table.connectionId, table.toolId)
      .where(sql`${table.revokedAt} IS NULL`),
    foreignKey({
      name: "sam_mcp_tool_grants_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "sam_mcp_tool_grants_tool_fk",
      columns: [table.organizationId, table.connectionId, table.toolId],
      foreignColumns: [
        samMcpTools.organizationId,
        samMcpTools.connectionId,
        samMcpTools.id,
      ],
    }).onDelete("cascade"),
  ],
);

export const samMcpOperations = sqliteTable(
  "sam_mcp_operations",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    toolId: text("tool_id"),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    sessionRef: text("session_ref"),
    operationKind: text("operation_kind", {
      enum: [
        "discovery",
        "read",
        "write_blocked",
        "write_approved",
        "write_reconcile",
        "health_check",
      ],
    }).notNull(),
    remoteToolName: text("remote_tool_name"),
    abilitySlug: text("ability_slug"),
    idempotencyKey: text("idempotency_key").notNull(),
    argumentHash: text("argument_hash"),
    catalogVersion: integer("catalog_version").notNull().default(0),
    credentialVersion: integer("credential_version"),
    status: text("status").notNull(),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms").notNull().default(0),
    createdAt: text("created_at").notNull(),
    completedAt: text("completed_at"),
  },
  (table) => [
    unique("sam_mcp_operations_idempotency_unique").on(
      table.organizationId,
      table.connectionId,
      table.idempotencyKey,
    ),
    index("sam_mcp_operations_recent_idx").on(
      table.organizationId,
      table.connectionId,
      table.createdAt,
    ),
    foreignKey({
      name: "sam_mcp_operations_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);

export const samMcpOperationEvents = sqliteTable(
  "sam_mcp_operation_events",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    operationId: text("operation_id").references(() => samMcpOperations.id, {
      onDelete: "cascade",
    }),
    eventType: text("event_type").notNull(),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    statusCode: text("status_code"),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("sam_mcp_operation_events_recent_idx").on(
      table.organizationId,
      table.connectionId,
      table.createdAt,
    ),
    foreignKey({
      name: "sam_mcp_operation_events_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);

export const samMcpApprovals = sqliteTable(
  "sam_mcp_approvals",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    ownerUserId: text("owner_user_id").references(() => user.id, {
      onDelete: "cascade",
    }),
    requestedByUserId: text("requested_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    approvedByUserId: text("approved_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    siteIdentityHash: text("site_identity_hash").notNull(),
    toolId: text("tool_id"),
    remoteToolName: text("remote_tool_name").notNull(),
    abilitySlug: text("ability_slug").notNull(),
    targetObjectKind: text("target_object_kind", {
      enum: ["new_post", "new_page", "post", "page"],
    }).notNull(),
    targetObjectId: integer("target_object_id"),
    canonicalArgsJson: text("canonical_args_json").notNull(),
    payloadHash: text("payload_hash").notNull(),
    diffSummaryJson: text("diff_summary_json").notNull(),
    baseConcurrencyToken: text("base_concurrency_token"),
    baseRevisionId: integer("base_revision_id"),
    credentialVersion: integer("credential_version").notNull(),
    catalogVersion: integer("catalog_version").notNull(),
    schemaFingerprint: text("schema_fingerprint").notNull(),
    executionPolicy: text("execution_policy", {
      enum: ["approval_required", "published_proposal_only"],
    }).notNull(),
    riskLevel: text("risk_level", { enum: ["medium", "high"] }).notNull(),
    highImpactFlagsJson: text("high_impact_flags_json").notNull().default("[]"),
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status", {
      enum: [
        "pending",
        "approved",
        "rejected",
        "expired",
        "cancelled",
        "stale",
        "consumed",
        "proposal_only",
      ],
    })
      .notNull()
      .default("pending"),
    executionState: text("execution_state", {
      enum: [
        "pending_approval",
        "approved",
        "dispatching",
        "succeeded",
        "failed",
        "outcome_unknown",
        "reconciling",
        "cancelled_before_dispatch",
        "proposal_only",
      ],
    })
      .notNull()
      .default("pending_approval"),
    operationId: text("operation_id"),
    remoteObjectId: integer("remote_object_id"),
    remoteReceiptId: integer("remote_receipt_id"),
    afterConcurrencyToken: text("after_concurrency_token"),
    verificationStatus: text("verification_status", {
      enum: ["pending", "verified", "mismatch", "unavailable"],
    })
      .notNull()
      .default("pending"),
    errorCode: text("error_code"),
    decisionNote: text("decision_note"),
    expiresAt: text("expires_at").notNull(),
    decidedAt: text("decided_at"),
    claimedAt: text("claimed_at"),
    completedAt: text("completed_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "sam_mcp_approvals_scope_check",
      sql`((${table.projectId} IS NOT NULL AND ${table.ownerUserId} IS NULL) OR (${table.projectId} IS NULL AND ${table.ownerUserId} IS NOT NULL))`,
    ),
    unique("sam_mcp_approvals_idempotency_unique").on(
      table.organizationId,
      table.connectionId,
      table.idempotencyKey,
    ),
    index("sam_mcp_approvals_connection_status_idx").on(
      table.organizationId,
      table.connectionId,
      table.status,
      table.createdAt,
    ),
    index("sam_mcp_approvals_project_status_idx").on(
      table.organizationId,
      table.projectId,
      table.status,
    ),
    foreignKey({
      name: "sam_mcp_approvals_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);

export const samMcpApprovalEvents = sqliteTable(
  "sam_mcp_approval_events",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    approvalId: text("approval_id")
      .notNull()
      .references(() => samMcpApprovals.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    fromExecutionState: text("from_execution_state"),
    toExecutionState: text("to_execution_state"),
    errorCode: text("error_code"),
    note: text("note"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("sam_mcp_approval_events_approval_idx").on(
      table.organizationId,
      table.approvalId,
      table.createdAt,
    ),
    foreignKey({
      name: "sam_mcp_approval_events_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);
