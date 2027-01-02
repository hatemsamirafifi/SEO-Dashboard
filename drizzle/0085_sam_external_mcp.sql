CREATE TABLE IF NOT EXISTS `sam_mcp_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`project_id` text,
	`owner_user_id` text,
	`created_by_user_id` text,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`endpoint_url` text NOT NULL,
	`transport` text NOT NULL,
	`auth_kind` text NOT NULL,
	`header_name` text,
	`cost_class` text NOT NULL,
	`execution_mode` text DEFAULT 'analysis_only' NOT NULL,
	`status` text DEFAULT 'disabled' NOT NULL,
	`max_timeout_ms` integer DEFAULT 20000 NOT NULL,
	`config_version` integer DEFAULT 1 NOT NULL,
	`catalog_version` integer DEFAULT 0 NOT NULL,
	`health_status` text DEFAULT 'unknown' NOT NULL,
	`health_code` text,
	`last_checked_at` text,
	`last_success_at` text,
	`disabled_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `sam_mcp_connections_scope_check` CHECK ((project_id IS NOT NULL AND owner_user_id IS NULL) OR (project_id IS NULL AND owner_user_id IS NOT NULL)),
	CONSTRAINT `sam_mcp_connections_org_id_unique` UNIQUE (`organization_id`, `id`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sam_mcp_connections_project_status_idx` ON `sam_mcp_connections` (`organization_id`, `project_id`, `status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sam_mcp_connections_owner_status_idx` ON `sam_mcp_connections` (`organization_id`, `owner_user_id`, `status`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sam_mcp_legacy_quarantine` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`legacy_server_id` text NOT NULL,
	`name` text NOT NULL,
	`endpoint_url` text NOT NULL,
	`transport` text NOT NULL,
	`auth_kind` text NOT NULL,
	`header_name` text,
	`cost_class` text NOT NULL,
	`allowed_tools_json` text DEFAULT '[]' NOT NULL,
	`blocked_tools_json` text DEFAULT '[]' NOT NULL,
	`read_only_tools_json` text DEFAULT '[]' NOT NULL,
	`max_timeout_ms` integer DEFAULT 20000 NOT NULL,
	`credential_ciphertext` text,
	`credential_key_id` text,
	`credential_status` text DEFAULT 'none' NOT NULL,
	`legacy_updated_at` text,
	`import_status` text DEFAULT 'quarantined' NOT NULL,
	`promoted_connection_id` text,
	`promoted_by_user_id` text,
	`promoted_at` text,
	`imported_at` text NOT NULL,
	CONSTRAINT `sam_mcp_legacy_quarantine_org_legacy_unique` UNIQUE (`organization_id`, `legacy_server_id`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`promoted_connection_id`) REFERENCES `sam_mcp_connections`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`promoted_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sam_mcp_credentials` (
	`organization_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`version` integer NOT NULL,
	`key_id` text NOT NULL,
	`ciphertext` text NOT NULL,
	`created_by_user_id` text,
	`created_at` text NOT NULL,
	`revoked_at` text,
	PRIMARY KEY (`organization_id`, `connection_id`, `version`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT `sam_mcp_credentials_connection_fk` FOREIGN KEY (`organization_id`, `connection_id`) REFERENCES `sam_mcp_connections`(`organization_id`, `id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `sam_mcp_credentials_active_idx` ON `sam_mcp_credentials` (`organization_id`, `connection_id`) WHERE `revoked_at` IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sam_mcp_tools` (
	`organization_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`id` text NOT NULL,
	`remote_name` text NOT NULL,
	`model_alias` text NOT NULL,
	`ability_slug` text,
	`identity_discriminator` text DEFAULT 'mcp_tool' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`input_schema_json` text NOT NULL,
	`output_schema_json` text,
	`schema_fingerprint` text NOT NULL,
	`catalog_version` integer NOT NULL,
	`side_effect_hint` text DEFAULT 'unknown' NOT NULL,
	`last_seen_at` text NOT NULL,
	`retired_at` text,
	PRIMARY KEY (`organization_id`, `connection_id`, `id`),
	CONSTRAINT `sam_mcp_tools_alias_unique` UNIQUE (`organization_id`, `connection_id`, `model_alias`),
	CONSTRAINT `sam_mcp_tools_identity_unique` UNIQUE (`organization_id`, `connection_id`, `remote_name`, `identity_discriminator`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `sam_mcp_tools_connection_fk` FOREIGN KEY (`organization_id`, `connection_id`) REFERENCES `sam_mcp_connections`(`organization_id`, `id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sam_mcp_tool_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`tool_id` text NOT NULL,
	`effect` text NOT NULL,
	`risk_class` text DEFAULT 'unknown' NOT NULL,
	`schema_fingerprint` text NOT NULL,
	`granted_by_user_id` text,
	`granted_at` text NOT NULL,
	`revoked_at` text,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`granted_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT `sam_mcp_tool_grants_connection_fk` FOREIGN KEY (`organization_id`, `connection_id`) REFERENCES `sam_mcp_connections`(`organization_id`, `id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT `sam_mcp_tool_grants_tool_fk` FOREIGN KEY (`organization_id`, `connection_id`, `tool_id`) REFERENCES `sam_mcp_tools`(`organization_id`, `connection_id`, `id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `sam_mcp_tool_grants_active_idx` ON `sam_mcp_tool_grants` (`organization_id`, `connection_id`, `tool_id`) WHERE `revoked_at` IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sam_mcp_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`tool_id` text,
	`project_id` text,
	`owner_user_id` text,
	`actor_user_id` text,
	`session_ref` text,
	`operation_kind` text NOT NULL,
	`remote_tool_name` text,
	`ability_slug` text,
	`idempotency_key` text NOT NULL,
	`argument_hash` text,
	`catalog_version` integer DEFAULT 0 NOT NULL,
	`credential_version` integer,
	`status` text NOT NULL,
	`error_code` text,
	`duration_ms` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`completed_at` text,
	CONSTRAINT `sam_mcp_operations_idempotency_unique` UNIQUE (`organization_id`, `connection_id`, `idempotency_key`),
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT `sam_mcp_operations_connection_fk` FOREIGN KEY (`organization_id`, `connection_id`) REFERENCES `sam_mcp_connections`(`organization_id`, `id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sam_mcp_operations_recent_idx` ON `sam_mcp_operations` (`organization_id`, `connection_id`, `created_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sam_mcp_operation_events` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`operation_id` text,
	`event_type` text NOT NULL,
	`actor_user_id` text,
	`status_code` text,
	`error_code` text,
	`duration_ms` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`operation_id`) REFERENCES `sam_mcp_operations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`actor_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT `sam_mcp_operation_events_connection_fk` FOREIGN KEY (`organization_id`, `connection_id`) REFERENCES `sam_mcp_connections`(`organization_id`, `id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `sam_mcp_operation_events_recent_idx` ON `sam_mcp_operation_events` (`organization_id`, `connection_id`, `created_at`);
