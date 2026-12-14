import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Durable Serper.dev coordination, shared account-wide accounting & confirmation
 * tables (SQLite / Cloudflare D1). Paired 1:1 with `src/db/pg/serper.schema.ts`.
 */

export const serperAccountRateSlots = sqliteTable(
  "serper_account_rate_slots",
  {
    slotKey: text("slot_key").primaryKey(),
    accountHash: text("account_hash").notNull(),
    endpoint: text("endpoint").notNull(),
    epoch: integer("epoch").notNull().default(1),
    windowStartedAt: text("window_started_at").notNull(),
    windowCount: integer("window_count").notNull().default(0),
    acquiredAt: text("acquired_at").notNull(),
    freeAt: text("free_at").notNull(),
  },
  (table) => [
    index("serper_rate_slots_account_idx").on(
      table.accountHash,
      table.endpoint,
    ),
  ],
);

export const serperQuotaReservations = sqliteTable(
  "serper_quota_reservations",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    accountHash: text("account_hash").notNull(),
    projectId: text("project_id"),
    operationType: text("operation_type").notNull(),
    reservedUnits: integer("reserved_units").notNull(),
    verifiedUnits: integer("verified_units"),
    status: text("status").notNull().default("reserved"),
    requestFingerprint: text("request_fingerprint").notNull(),
    confirmationToken: text("confirmation_token"),
    cacheKey: text("cache_key"),
    errorMessage: text("error_message"),
    dayKey: text("day_key").notNull(),
    monthKey: text("month_key").notNull(),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [
    index("serper_res_acct_day_idx").on(table.accountHash, table.dayKey),
    index("serper_res_acct_month_idx").on(table.accountHash, table.monthKey),
    index("serper_res_org_day_idx").on(table.organizationId, table.dayKey),
    index("serper_res_org_status_idx").on(table.organizationId, table.status),
    index("serper_res_fingerprint_idx").on(table.requestFingerprint),
  ],
);

export const serperUsageEvents = sqliteTable(
  "serper_usage_events",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    accountHash: text("account_hash").notNull(),
    projectId: text("project_id"),
    reservationId: text("reservation_id"),
    operationType: text("operation_type").notNull(),
    cacheHit: integer("cache_hit", { mode: "boolean" })
      .notNull()
      .default(false),
    unitsConsumed: integer("units_consumed").notNull().default(0),
    providerReportedCredits: integer("provider_reported_credits"),
    status: text("status").notNull(),
    summary: text("summary").notNull(),
    dayKey: text("day_key").notNull(),
    monthKey: text("month_key").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [
    index("serper_usage_org_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("serper_usage_acct_day_idx").on(table.accountHash, table.dayKey),
  ],
);

export const serperConfirmationTokens = sqliteTable(
  "serper_confirmation_tokens",
  {
    token: text("token").primaryKey(),
    organizationId: text("organization_id").notNull(),
    projectId: text("project_id").notNull(),
    accountHash: text("account_hash").notNull(),
    operationType: text("operation_type").notNull(),
    requestHash: text("request_hash").notNull(),
    estimatedCost: integer("estimated_cost").notNull(),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [
    index("serper_confirm_org_proj_op_idx").on(
      table.organizationId,
      table.projectId,
      table.operationType,
    ),
  ],
);
