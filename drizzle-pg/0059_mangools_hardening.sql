CREATE TABLE IF NOT EXISTS "mangools_account_rate_slots" (
	"slot_key" text PRIMARY KEY NOT NULL,
	"account_hash" text NOT NULL,
	"pool_name" text NOT NULL,
	"epoch" integer DEFAULT 1 NOT NULL,
	"window_started_at" text NOT NULL,
	"window_count" integer DEFAULT 0 NOT NULL,
	"acquired_at" text NOT NULL,
	"free_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mangools_rate_slots_account_pool_idx" ON "mangools_account_rate_slots" ("account_hash", "pool_name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mangools_quota_reservations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"account_hash" text NOT NULL,
	"project_id" text,
	"operation_type" text NOT NULL,
	"pool_name" text NOT NULL,
	"charge_source" text DEFAULT 'daily' NOT NULL,
	"reserved_units" integer NOT NULL,
	"verified_units" integer,
	"status" text DEFAULT 'reserved' NOT NULL,
	"request_fingerprint" text NOT NULL,
	"limits_before_json" text,
	"limits_after_json" text,
	"error_message" text,
	"day_key" text NOT NULL,
	"month_key" text NOT NULL,
	"expires_at" text NOT NULL,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL,
	"updated_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mangools_res_org_pool_day_idx" ON "mangools_quota_reservations" ("organization_id", "pool_name", "day_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mangools_res_org_pool_month_idx" ON "mangools_quota_reservations" ("organization_id", "pool_name", "month_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mangools_res_org_status_idx" ON "mangools_quota_reservations" ("organization_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mangools_res_fingerprint_idx" ON "mangools_quota_reservations" ("request_fingerprint");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mangools_usage_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"account_hash" text NOT NULL,
	"project_id" text,
	"reservation_id" text,
	"operation_type" text NOT NULL,
	"pool_name" text NOT NULL,
	"charge_source" text DEFAULT 'cache' NOT NULL,
	"cache_hit" boolean DEFAULT false NOT NULL,
	"units_consumed" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"summary" text NOT NULL,
	"day_key" text NOT NULL,
	"month_key" text NOT NULL,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mangools_usage_org_created_idx" ON "mangools_usage_events" ("organization_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mangools_usage_org_pool_day_idx" ON "mangools_usage_events" ("organization_id", "pool_name", "day_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "mangools_confirmation_tokens" (
	"token" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text NOT NULL,
	"operation_type" text NOT NULL,
	"pool_name" text NOT NULL,
	"request_hash" text NOT NULL,
	"estimated_cost" integer NOT NULL,
	"charge_source" text DEFAULT 'daily' NOT NULL,
	"expires_at" text NOT NULL,
	"used_at" text,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mangools_confirm_org_proj_op_idx" ON "mangools_confirmation_tokens" ("organization_id", "project_id", "operation_type");
