import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Durable Mangools coordination & accounting tables (SQLite / Cloudflare D1).
 * Paired 1:1 with `src/db/pg/mangools.schema.ts` and guarded by `schema-parity.test.ts`.
 */

export const mangoolsAccountRateSlots = sqliteTable(
  "mangools_account_rate_slots",
  {
    // Format: "<sha256_account_hash>:<pool>" (never raw API key).
    slotKey: text("slot_key").primaryKey(),
    accountHash: text("account_hash").notNull(),
    poolName: text("pool_name").notNull(),
    epoch: integer("epoch").notNull().default(1),
    windowStartedAt: text("window_started_at").notNull(),
    windowCount: integer("window_count").notNull().default(0),
    acquiredAt: text("acquired_at").notNull(),
    freeAt: text("free_at").notNull(),
  },
  (table) => [
    index("mangools_rate_slots_account_pool_idx").on(
      table.accountHash,
      table.poolName,
    ),
  ],
);

export const mangoolsQuotaReservations = sqliteTable(
  "mangools_quota_reservations",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    accountHash: text("account_hash").notNull(),
    projectId: text("project_id"),
    operationType: text("operation_type").notNull(),
    poolName: text("pool_name").notNull(),
    chargeSource: text("charge_source").notNull().default("daily"),
    reservedUnits: integer("reserved_units").notNull(),
    verifiedUnits: integer("verified_units"),
    status: text("status").notNull().default("reserved"),
    requestFingerprint: text("request_fingerprint").notNull(),
    limitsBeforeJson: text("limits_before_json"),
    limitsAfterJson: text("limits_after_json"),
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
    index("mangools_res_org_pool_day_idx").on(
      table.organizationId,
      table.poolName,
      table.dayKey,
    ),
    index("mangools_res_org_pool_month_idx").on(
      table.organizationId,
      table.poolName,
      table.monthKey,
    ),
    index("mangools_res_org_status_idx").on(table.organizationId, table.status),
    index("mangools_res_fingerprint_idx").on(table.requestFingerprint),
  ],
);

export const mangoolsUsageEvents = sqliteTable(
  "mangools_usage_events",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    accountHash: text("account_hash").notNull(),
    projectId: text("project_id"),
    reservationId: text("reservation_id"),
    operationType: text("operation_type").notNull(),
    poolName: text("pool_name").notNull(),
    chargeSource: text("charge_source").notNull().default("cache"),
    cacheHit: integer("cache_hit", { mode: "boolean" })
      .notNull()
      .default(false),
    unitsConsumed: integer("units_consumed").notNull().default(0),
    status: text("status").notNull(),
    summary: text("summary").notNull(),
    dayKey: text("day_key").notNull(),
    monthKey: text("month_key").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [
    index("mangools_usage_org_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("mangools_usage_org_pool_day_idx").on(
      table.organizationId,
      table.poolName,
      table.dayKey,
    ),
  ],
);

export const mangoolsConfirmationTokens = sqliteTable(
  "mangools_confirmation_tokens",
  {
    token: text("token").primaryKey(),
    organizationId: text("organization_id").notNull(),
    projectId: text("project_id").notNull(),
    operationType: text("operation_type").notNull(),
    poolName: text("pool_name").notNull(),
    requestHash: text("request_hash").notNull(),
    estimatedCost: integer("estimated_cost").notNull(),
    chargeSource: text("charge_source").notNull().default("daily"),
    expiresAt: text("expires_at").notNull(),
    usedAt: text("used_at"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [
    index("mangools_confirm_org_proj_op_idx").on(
      table.organizationId,
      table.projectId,
      table.operationType,
    ),
  ],
);
