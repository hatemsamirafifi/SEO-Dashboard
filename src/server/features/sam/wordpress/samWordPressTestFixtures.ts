import { readFileSync } from "node:fs";
import type { ExternalMcpDiscoveredTool } from "../mcp/SamExternalMcpRepository";
import type { ExternalMcpServiceConnectionRef } from "../mcp/SamExternalMcpService";
import {
  createExternalMcpTestDb,
  now,
  projectScope,
} from "../mcp/samExternalMcpTestFixtures";
import { SamWordPressRepository } from "./SamWordPressRepository";
import type { WordPressSiteIdentity } from "./samWordPressContracts";

export const wpRef = {
  scope: projectScope,
  connectionId: "wp-blog",
  actorUserId: "owner-a",
};
export const wpEndpoint = "https://wp.example/blog/wp-json/openseo-mcp/v1/mcp";

export const wpIdentity: WordPressSiteIdentity = {
  contract_version: "1.0.0",
  site_url: "https://wp.example/blog",
  home_url: "https://wp.example/blog",
  blog_id: 7,
  is_multisite: true,
  is_subdirectory_install: true,
  site_name: "مدونة عربية",
  wp_version: "6.9.1",
  php_version: "8.3.0",
  mcp_adapter_version: "0.7.4",
  companion_version: "1.0.0",
  locale: "ar",
  timezone: "Africa/Cairo",
  active_theme: { name: "Theme", stylesheet: "theme", version: "1.0" },
  detected_plugins: [
    {
      plugin_slug: "elementor",
      plugin_kind: "builder",
      display_name: "Elementor",
      version: "3.4.5",
      active: true,
      support_status: "ownership_detection_only",
    },
    {
      plugin_slug: "wordpress-seo",
      plugin_kind: "seo",
      display_name: "Yoast SEO",
      version: null,
      active: true,
      support_status: "supported_read",
    },
  ],
  eligible_post_types: [
    { post_type: "post", label: "مقالات", public: true, readable: true },
  ],
  current_user_scopes: {
    read_public: true,
    read_private: false,
    create_draft: false,
    edit_draft: false,
    edit_draft_seo: false,
    edit_others_drafts: false,
  },
  available_abilities: ["openseo/get-site-identity"],
};

export async function createWordPressTestDb() {
  const env = await createExternalMcpTestDb({ migrate: false });
  for (const file of [
    "drizzle/0085_sam_external_mcp.sql",
    "drizzle/0086_sam_wordpress_read.sql",
    "drizzle/0087_sam_wordpress_write_approvals.sql",
  ]) {
    const migration = readFileSync(file, "utf8");
    await env.client.executeMultiple(
      migration.replaceAll("--> statement-breakpoint", ""),
    );
  }
  const snapshots = new SamWordPressRepository(env.db);

  async function connect(
    ref: ExternalMcpServiceConnectionRef = wpRef,
    endpointUrl = wpEndpoint,
    kind: "wordpress" | "generic_mcp" = "wordpress",
  ) {
    await env.repo.createConnection({
      ...ref,
      id: ref.connectionId,
      now,
      kind,
      name: "WordPress tests",
      endpointUrl,
      transport: "streamable_http",
      authKind: "none",
      costClass: "free",
    });
    const row = await env.repo.setConnectionEnabled({
      ...ref,
      enabled: true,
      now,
    });
    if (!row) throw new Error("Cannot enable fixture connection");
    return row;
  }

  async function publish(
    tools: ExternalMcpDiscoveredTool[],
    ref: ExternalMcpServiceConnectionRef = wpRef,
  ) {
    const row = await env.repo.getConnectionForScope(
      ref.scope,
      ref.connectionId,
    );
    if (!row) throw new Error("Fixture connection missing");
    await env.repo.upsertDiscoveredCatalog({
      ...ref,
      now,
      tools,
      expectedConfigVersion: row.configVersion,
      expectedCatalogVersion: row.catalogVersion,
    });
  }

  async function grant(
    toolId: string,
    ref: ExternalMcpServiceConnectionRef = wpRef,
  ) {
    const tool = (await env.repo.listCatalog(ref)).find(
      (item) => item.id === toolId,
    );
    if (!tool) throw new Error("Fixture tool missing");
    return env.repo.setToolGrant({
      ...ref,
      grant: {
        id: crypto.randomUUID(),
        toolId,
        schemaFingerprint: tool.schemaFingerprint,
        effect: "allow_read",
        riskClass: "read",
        grantedAt: now,
        grantedByUserId: ref.actorUserId,
      },
    });
  }

  return { ...env, snapshots, connect, publish, grant };
}
