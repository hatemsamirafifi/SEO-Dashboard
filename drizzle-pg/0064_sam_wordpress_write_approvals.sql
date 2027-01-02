ALTER TABLE "sam_wordpress_sites" ADD COLUMN IF NOT EXISTS "write_create_draft_granted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "sam_wordpress_sites" ADD COLUMN IF NOT EXISTS "write_edit_draft_granted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "sam_wordpress_sites" ADD COLUMN IF NOT EXISTS "write_edit_draft_seo_granted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sam_mcp_approvals" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"project_id" text,
	"owner_user_id" text,
	"requested_by_user_id" text,
	"approved_by_user_id" text,
	"site_identity_hash" text NOT NULL,
	"tool_id" text,
	"remote_tool_name" text NOT NULL,
	"ability_slug" text NOT NULL,
	"target_object_kind" text NOT NULL,
	"target_object_id" integer,
	"canonical_args_json" text NOT NULL,
	"payload_hash" text NOT NULL,
	"diff_summary_json" text NOT NULL,
	"base_concurrency_token" text,
	"base_revision_id" integer,
	"credential_version" integer NOT NULL,
	"catalog_version" integer NOT NULL,
	"schema_fingerprint" text NOT NULL,
	"execution_policy" text NOT NULL,
	"risk_level" text NOT NULL,
	"high_impact_flags_json" text DEFAULT '[]' NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"execution_state" text DEFAULT 'pending_approval' NOT NULL,
	"operation_id" text,
	"remote_object_id" integer,
	"remote_receipt_id" integer,
	"after_concurrency_token" text,
	"verification_status" text DEFAULT 'pending' NOT NULL,
	"error_code" text,
	"decision_note" text,
	"expires_at" text NOT NULL,
	"decided_at" text,
	"claimed_at" text,
	"completed_at" text,
	"created_at" text NOT NULL,
	"updated_at" text NOT NULL,
	CONSTRAINT "sam_mcp_approvals_scope_check" CHECK ((project_id IS NOT NULL AND owner_user_id IS NULL) OR (project_id IS NULL AND owner_user_id IS NOT NULL)),
	FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action,
	FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action,
	FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action,
	FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."sam_mcp_connections"("organization_id","id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sam_mcp_approvals_idempotency_unique" ON "sam_mcp_approvals" ("organization_id","connection_id","idempotency_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sam_mcp_approvals_connection_status_idx" ON "sam_mcp_approvals" ("organization_id","connection_id","status","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sam_mcp_approvals_project_status_idx" ON "sam_mcp_approvals" ("organization_id","project_id","status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sam_mcp_approval_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"approval_id" text NOT NULL,
	"event_type" text NOT NULL,
	"actor_user_id" text,
	"from_status" text,
	"to_status" text,
	"from_execution_state" text,
	"to_execution_state" text,
	"error_code" text,
	"note" text,
	"created_at" text NOT NULL,
	FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action,
	FOREIGN KEY ("approval_id") REFERENCES "public"."sam_mcp_approvals"("id") ON DELETE cascade ON UPDATE no action,
	FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action,
	FOREIGN KEY ("organization_id","connection_id") REFERENCES "public"."sam_mcp_connections"("organization_id","id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sam_mcp_approval_events_approval_idx" ON "sam_mcp_approval_events" ("organization_id","approval_id","created_at");
