import {
  boolean,
  foreignKey,
  integer,
  primaryKey,
  pgTable,
  text,
} from "drizzle-orm/pg-core";
import { samMcpConnections } from "./sam-mcp.schema";

export const samWordPressSites = pgTable(
  "sam_wordpress_sites",
  {
    organizationId: text("organization_id").notNull(),
    connectionId: text("connection_id").notNull(),
    siteUrl: text("site_url").notNull(),
    homeUrl: text("home_url").notNull(),
    blogId: integer("blog_id").notNull(),
    isMultisite: boolean("is_multisite").notNull(),
    isSubdirectoryInstall: boolean("is_subdirectory_install").notNull(),
    siteName: text("site_name").notNull(),
    wpVersion: text("wp_version").notNull(),
    phpVersion: text("php_version").notNull(),
    mcpAdapterVersion: text("mcp_adapter_version"),
    companionVersion: text("companion_version").notNull(),
    contractVersion: text("contract_version").notNull(),
    locale: text("locale").notNull(),
    timezone: text("timezone").notNull(),
    activeThemeName: text("active_theme_name"),
    activeThemeStylesheet: text("active_theme_stylesheet"),
    activeThemeVersion: text("active_theme_version"),
    readPublicGranted: boolean("read_public_granted").notNull(),
    readPrivateGranted: boolean("read_private_granted").notNull(),
    writeCreateDraftGranted: boolean("write_create_draft_granted")
      .notNull()
      .default(false),
    writeEditDraftGranted: boolean("write_edit_draft_granted")
      .notNull()
      .default(false),
    writeEditDraftSeoGranted: boolean("write_edit_draft_seo_granted")
      .notNull()
      .default(false),
    siteIdentityHash: text("site_identity_hash").notNull(),
    lastVerifiedAt: text("last_verified_at").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.connectionId] }),
    foreignKey({
      name: "sam_wordpress_sites_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);

export const samWordPressDetectedPlugins = pgTable(
  "sam_wordpress_detected_plugins",
  {
    organizationId: text("organization_id").notNull(),
    connectionId: text("connection_id").notNull(),
    pluginSlug: text("plugin_slug").notNull(),
    pluginKind: text("plugin_kind", {
      enum: ["seo", "builder", "mcp"],
    }).notNull(),
    displayName: text("display_name").notNull(),
    version: text("version"),
    active: boolean("active").notNull(),
    supportStatus: text("support_status", {
      enum: [
        "supported",
        "supported_read",
        "supported_draft_write",
        "detection_only",
        "ownership_detection_only",
        "inactive",
      ],
    }).notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.organizationId, table.connectionId, table.pluginSlug],
    }),
    foreignKey({
      name: "sam_wordpress_detected_plugins_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);

export const samWordPressContentTypes = pgTable(
  "sam_wordpress_content_types",
  {
    organizationId: text("organization_id").notNull(),
    connectionId: text("connection_id").notNull(),
    postType: text("post_type").notNull(),
    label: text("label").notNull(),
    public: boolean("public").notNull(),
    readable: boolean("readable").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.organizationId, table.connectionId, table.postType],
    }),
    foreignKey({
      name: "sam_wordpress_content_types_connection_fk",
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [samMcpConnections.organizationId, samMcpConnections.id],
    }).onDelete("cascade"),
  ],
);
