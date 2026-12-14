CREATE TABLE IF NOT EXISTS "serper_account_rate_slots" (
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
CREATE INDEX IF NOT EXISTS "serper_rate_slots_account_idx" ON "serper_account_rate_slots" ("account_hash", "endpoint");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "serper_quota_reservations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"account_hash" text NOT NULL,
	"project_id" text,
	"operation_type" text NOT NULL,
	"reserved_units" integer NOT NULL,
	"verified_units" integer,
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
CREATE INDEX IF NOT EXISTS "serper_res_acct_day_idx" ON "serper_quota_reservations" ("account_hash", "day_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "serper_res_acct_month_idx" ON "serper_quota_reservations" ("account_hash", "month_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "serper_res_org_day_idx" ON "serper_quota_reservations" ("organization_id", "day_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "serper_res_org_status_idx" ON "serper_quota_reservations" ("organization_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "serper_res_fingerprint_idx" ON "serper_quota_reservations" ("request_fingerprint");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "serper_usage_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"account_hash" text NOT NULL,
	"project_id" text,
	"reservation_id" text,
	"operation_type" text NOT NULL,
	"cache_hit" boolean DEFAULT false NOT NULL,
	"units_consumed" integer DEFAULT 0 NOT NULL,
	"provider_reported_credits" integer,
	"status" text NOT NULL,
	"summary" text NOT NULL,
	"day_key" text NOT NULL,
	"month_key" text NOT NULL,
	"created_at" text DEFAULT to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "serper_usage_org_created_idx" ON "serper_usage_events" ("organization_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "serper_usage_acct_day_idx" ON "serper_usage_events" ("account_hash", "day_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "serper_confirmation_tokens" (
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
CREATE INDEX IF NOT EXISTS "serper_confirm_org_proj_op_idx" ON "serper_confirmation_tokens" ("organization_id", "project_id", "operation_type");
