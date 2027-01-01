CREATE TABLE "sam_wordpress_sites" (
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT NOT NULL,
  "site_url" TEXT NOT NULL,
  "home_url" TEXT NOT NULL,
  "blog_id" INTEGER NOT NULL,
  "is_multisite" BOOLEAN NOT NULL,
  "is_subdirectory_install" BOOLEAN NOT NULL,
  "site_name" TEXT NOT NULL,
  "wp_version" TEXT NOT NULL,
  "php_version" TEXT NOT NULL,
  "mcp_adapter_version" TEXT,
  "companion_version" TEXT NOT NULL,
  "contract_version" TEXT NOT NULL,
  "locale" TEXT NOT NULL,
  "timezone" TEXT NOT NULL,
  "active_theme_name" TEXT,
  "active_theme_stylesheet" TEXT,
  "active_theme_version" TEXT,
  "read_public_granted" BOOLEAN NOT NULL,
  "read_private_granted" BOOLEAN NOT NULL,
  "site_identity_hash" TEXT NOT NULL,
  "last_verified_at" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("organization_id", "connection_id"),
  CONSTRAINT "sam_wordpress_sites_connection_fk" FOREIGN KEY ("organization_id", "connection_id")
    REFERENCES "sam_mcp_connections" ("organization_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE "sam_wordpress_detected_plugins" (
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT NOT NULL,
  "plugin_slug" TEXT NOT NULL,
  "plugin_kind" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "version" TEXT,
  "active" BOOLEAN NOT NULL,
  "support_status" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("organization_id", "connection_id", "plugin_slug"),
  CONSTRAINT "sam_wordpress_detected_plugins_connection_fk" FOREIGN KEY ("organization_id", "connection_id")
    REFERENCES "sam_mcp_connections" ("organization_id", "id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE "sam_wordpress_content_types" (
  "organization_id" TEXT NOT NULL,
  "connection_id" TEXT NOT NULL,
  "post_type" TEXT NOT NULL,
  "label" TEXT NOT NULL,
  "public" BOOLEAN NOT NULL,
  "readable" BOOLEAN NOT NULL,
  "updated_at" TEXT NOT NULL,
  PRIMARY KEY ("organization_id", "connection_id", "post_type"),
  CONSTRAINT "sam_wordpress_content_types_connection_fk" FOREIGN KEY ("organization_id", "connection_id")
    REFERENCES "sam_mcp_connections" ("organization_id", "id") ON DELETE CASCADE
);
