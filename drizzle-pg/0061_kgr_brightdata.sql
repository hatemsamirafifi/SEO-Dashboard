CREATE TABLE IF NOT EXISTS "kgr_allintitle_observations" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE cascade,
	"keyword" text NOT NULL,
	"outbound_query" text NOT NULL,
	"country_code" text NOT NULL,
	"location_code" integer NOT NULL,
	"language_code" text NOT NULL,
	"search_engine" text DEFAULT 'google' NOT NULL,
	"device" text DEFAULT 'desktop' NOT NULL,
	"allintitle_count" integer,
	"provider" text DEFAULT 'brightdata' NOT NULL,
	"observed_at" text,
	"expires_at" text,
	"confidence" text DEFAULT 'unavailable' NOT NULL,
	"validation_status" text DEFAULT 'NOT_CHECKED' NOT NULL,
	"provider_account_hash" text,
	"query_semantics_version" text DEFAULT 'v1-unquoted-allintitle' NOT NULL,
	"is_stale" boolean DEFAULT false NOT NULL,
	"last_attempt_status" text,
	"last_attempt_at" text,
	"last_error_reason" text,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL,
	"updated_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "kgr_obs_unique_idx" ON "kgr_allintitle_observations" ("project_id", "outbound_query", "location_code", "language_code", "search_engine", "device", "provider");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_obs_project_market_idx" ON "kgr_allintitle_observations" ("project_id", "location_code", "language_code");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_obs_project_keyword_idx" ON "kgr_allintitle_observations" ("project_id", "keyword");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "kgr_brightdata_account_rate_slots" (
	"slot_key" text PRIMARY KEY NOT NULL,
	"account_hash" text NOT NULL,
	"endpoint" text NOT NULL,
	"epoch" integer DEFAULT 1 NOT NULL,
	"window_started_at" text NOT NULL,
	"window_count" integer DEFAULT 0 NOT NULL,
	"acquired_at" text NOT NULL,
	"free_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_rate_slots_account_idx" ON "kgr_brightdata_account_rate_slots" ("account_hash", "endpoint");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "kgr_brightdata_quota_reservations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"account_hash" text NOT NULL,
	"project_id" text,
	"operation_type" text NOT NULL,
	"reserved_units" integer NOT NULL,
	"verified_units" integer,
	"outbound_attempts" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'reserved' NOT NULL,
	"request_fingerprint" text NOT NULL,
	"confirmation_token" text,
	"cache_key" text,
	"error_message" text,
	"day_key" text NOT NULL,
	"month_key" text NOT NULL,
	"expires_at" text NOT NULL,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL,
	"updated_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_res_acct_day_idx" ON "kgr_brightdata_quota_reservations" ("account_hash", "day_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_res_acct_month_idx" ON "kgr_brightdata_quota_reservations" ("account_hash", "month_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_res_org_day_idx" ON "kgr_brightdata_quota_reservations" ("organization_id", "day_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_res_org_status_idx" ON "kgr_brightdata_quota_reservations" ("organization_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_res_fingerprint_idx" ON "kgr_brightdata_quota_reservations" ("request_fingerprint");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "kgr_brightdata_usage_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"account_hash" text NOT NULL,
	"project_id" text,
	"reservation_id" text,
	"operation_type" text NOT NULL,
	"cache_hit" boolean DEFAULT false NOT NULL,
	"attempted_requests" integer DEFAULT 0 NOT NULL,
	"validated_requests" integer DEFAULT 0 NOT NULL,
	"upstream_requests" integer DEFAULT 0 NOT NULL,
	"billable_requests" integer DEFAULT 0 NOT NULL,
	"successful_deliveries" integer DEFAULT 0 NOT NULL,
	"logical_lookups" integer DEFAULT 0 NOT NULL,
	"avoided_requests" integer DEFAULT 0 NOT NULL,
	"observed_units" integer DEFAULT 0 NOT NULL,
	"reserved_units" integer DEFAULT 0 NOT NULL,
	"uncertain_units" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"summary" text NOT NULL,
	"day_key" text NOT NULL,
	"month_key" text NOT NULL,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_usage_org_created_idx" ON "kgr_brightdata_usage_events" ("organization_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_usage_acct_day_idx" ON "kgr_brightdata_usage_events" ("account_hash", "day_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "kgr_brightdata_confirmation_tokens" (
	"token" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"account_hash" text NOT NULL,
	"operation_type" text NOT NULL,
	"request_hash" text NOT NULL,
	"estimated_cost" integer NOT NULL,
	"expires_at" text NOT NULL,
	"used_at" text,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kgr_bd_confirm_org_proj_op_idx" ON "kgr_brightdata_confirmation_tokens" ("organization_id", "project_id", "operation_type");
