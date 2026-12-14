import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { projects } from "./app.schema";

/**
 * Durable KGR allintitle count observations & Bright Data account-aware
 * accounting / confirmation tables (SQLite / Cloudflare D1).
 * Paired 1:1 with `src/db/pg/kgr.schema.ts`.
 */

export const kgrAllintitleObservations = sqliteTable(
  "kgr_allintitle_observations",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    keyword: text("keyword").notNull(),
    outboundQuery: text("outbound_query").notNull(),
    countryCode: text("country_code").notNull(),
    locationCode: integer("location_code").notNull(),
    languageCode: text("language_code").notNull(),
    searchEngine: text("search_engine").notNull().default("google"),
    device: text("device").notNull().default("desktop"),
    allintitleCount: integer("allintitle_count"),
    provider: text("provider").notNull().default("brightdata"),
    observedAt: text("observed_at"),
    expiresAt: text("expires_at"),
    confidence: text("confidence").notNull().default("unavailable"),
    validationStatus: text("validation_status")
      .notNull()
      .default("NOT_CHECKED"),
    providerAccountHash: text("provider_account_hash"),
    querySemanticsVersion: text("query_semantics_version")
      .notNull()
      .default("v1-unquoted-allintitle"),
    isStale: integer("is_stale", { mode: "boolean" }).notNull().default(false),
    lastAttemptStatus: text("last_attempt_status"),
    lastAttemptAt: text("last_attempt_at"),
    lastErrorReason: text("last_error_reason"),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [
    uniqueIndex("kgr_obs_unique_idx").on(
      table.projectId,
      table.outboundQuery,
      table.locationCode,
      table.languageCode,
      table.searchEngine,
      table.device,
      table.provider,
    ),
    index("kgr_obs_project_market_idx").on(
      table.projectId,
      table.locationCode,
      table.languageCode,
    ),
    index("kgr_obs_project_keyword_idx").on(table.projectId, table.keyword),
  ],
);

export const kgrBrightdataAccountRateSlots = sqliteTable(
  "kgr_brightdata_account_rate_slots",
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
    index("kgr_bd_rate_slots_account_idx").on(
      table.accountHash,
      table.endpoint,
    ),
  ],
);

export const kgrBrightdataQuotaReservations = sqliteTable(
  "kgr_brightdata_quota_reservations",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    accountHash: text("account_hash").notNull(),
    projectId: text("project_id"),
    operationType: text("operation_type").notNull(),
    reservedUnits: integer("reserved_units").notNull(),
    verifiedUnits: integer("verified_units"),
    outboundAttempts: integer("outbound_attempts").notNull().default(1),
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
    index("kgr_bd_res_acct_day_idx").on(table.accountHash, table.dayKey),
    index("kgr_bd_res_acct_month_idx").on(table.accountHash, table.monthKey),
    index("kgr_bd_res_org_day_idx").on(table.organizationId, table.dayKey),
    index("kgr_bd_res_org_status_idx").on(table.organizationId, table.status),
    index("kgr_bd_res_fingerprint_idx").on(table.requestFingerprint),
  ],
);

export const kgrBrightdataUsageEvents = sqliteTable(
  "kgr_brightdata_usage_events",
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
    attemptedRequests: integer("attempted_requests").notNull().default(0),
    validatedRequests: integer("validated_requests").notNull().default(0),
    upstreamRequests: integer("upstream_requests").notNull().default(0),
    billableRequests: integer("billable_requests").notNull().default(0),
    successfulDeliveries: integer("successful_deliveries").notNull().default(0),
    logicalLookups: integer("logical_lookups").notNull().default(0),
    avoidedRequests: integer("avoided_requests").notNull().default(0),
    observedUnits: integer("observed_units").notNull().default(0),
    reservedUnits: integer("reserved_units").notNull().default(0),
    uncertainUnits: integer("uncertain_units").notNull().default(0),
    status: text("status").notNull(),
    summary: text("summary").notNull(),
    dayKey: text("day_key").notNull(),
    monthKey: text("month_key").notNull(),
    createdAt: text("created_at")
      .notNull()
      .default(sql`(current_timestamp)`),
  },
  (table) => [
    index("kgr_bd_usage_org_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("kgr_bd_usage_acct_day_idx").on(table.accountHash, table.dayKey),
  ],
);

export const kgrBrightdataConfirmationTokens = sqliteTable(
  "kgr_brightdata_confirmation_tokens",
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
    index("kgr_bd_confirm_org_proj_op_idx").on(
      table.organizationId,
      table.projectId,
      table.operationType,
    ),
  ],
);
