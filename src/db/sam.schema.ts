/* eslint-disable max-lines -- Keep the paired SAM table declarations together. */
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

// One row per SAM chat session. The conversation history itself lives in the
// SamChatAgent Durable Object's SQLite (keyed by this id); this table is the
// listable registry the session side-panel reads from, and the project/user
// scoping the Worker authorizes a connection against before it reaches the DO.
// Normalized on purpose: org and user email are derived from the project and
// user rows at read time, never snapshotted here.
export const samSessions = sqliteTable(
  "sam_sessions",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New chat"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    // Soft-delete marker: null = active. Archived sessions disappear from the
    // list but keep their registry row and DO transcript for a future unarchive.
    archivedAt: text("archived_at"),
  },
  (table) => [
    // The side-panel lists a project's sessions newest-first.
    index("sam_sessions_project_updated_idx").on(
      table.projectId,
      table.updatedAt,
    ),
  ],
);

// Per-scope AI provider/model selection for the in-app agent. Scope precedence:
// project row > organization row > environment (OPENROUTER_MODEL / built-in
// default). Provider is persisted for future providers but Phase O only supports
// OpenRouter; rows never store API credentials — the key remains a server-side
// deployment secret (see in-app-ai-agent.md).
export const aiAgentSettings = sqliteTable(
  "ai_agent_settings",
  {
    provider: text("provider").notNull().default("openrouter"),
    model: text("model").notNull().default(""),
    // Endpoint override for providers that take one (OpenAI-Compatible /
    // Ollama Cloud). Plaintext configuration data — never a secret; only
    // honored when the row's provider matches the effective provider.
    baseUrl: text("base_url"),
    // Encrypted JSON map { [providerId]: apiKey } (better-auth AES-GCM
    // envelope; see credentialCrypto.ts). A scope may hold credentials for
    // several providers; resolution is provider-aware. Never plaintext.
    credentials: text("credentials"),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "cascade",
    }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "cascade",
    }),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [
    // One row per scope: at most one org row and one project row.
    uniqueIndex("ai_agent_settings_org_idx")
      .on(table.organizationId)
      .where(sql`${table.projectId} is null`),
    uniqueIndex("ai_agent_settings_project_idx")
      .on(table.projectId)
      .where(sql`${table.organizationId} is null`),
  ],
);

// SAM's persistent project memory: one row per (project, context-block label).
// The SamChatAgent DO surfaces these rows to the model as writable context
// blocks ("memory", "research_log"), so every chat session in a project reads
// and writes the same memory. Lives in the app DB rather than DO storage so it
// is shared across the per-session DOs and stays queryable by the Worker (for
// a future settings/inspection UI).
export const samProjectMemory = sqliteTable(
  "sam_project_memory",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    content: text("content").notNull(),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [primaryKey({ columns: [table.projectId, table.label] })],
);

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
    executionMode: text("execution_mode", { enum: ["analysis_only"] })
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
    effect: text("effect", { enum: ["allow_read", "deny"] }).notNull(),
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
      enum: ["discovery", "read", "write_blocked", "health_check"],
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
