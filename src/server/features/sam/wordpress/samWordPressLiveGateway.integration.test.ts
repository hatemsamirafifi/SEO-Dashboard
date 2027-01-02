import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGatewayServer } from "../../../../../docker/sam-mcp-gateway/server.mjs";
import { createPinnedGatewayFetch } from "../mcp/samExternalMcpGatewayClient";
import {
  isExternalMcpConnectionReadTool,
  isExternalMcpReadTool,
} from "../mcp/samExternalMcpReadPolicy";
import {
  normalizeExternalMcpWordPressPayload,
  OPENSEO_WP_READ_ABILITIES,
  wpGetContentSchema,
  wpGetMediaSchema,
  wpGetSeoMetadataSchema,
  wpInspectBuilderSchema,
  wpInspectInternalLinksSchema,
  wpListContentSchema,
  wpListMediaSchema,
  wpListTaxonomiesSchema,
  wpSiteIdentitySchema,
} from "./samWordPressContracts";

type SiteFixture = {
  baseUrl: string;
  mcpUrl: string;
  mcpPlainUrl: string;
  users: {
    reader: { username: string; appPassword: string };
    denied: { username: string; appPassword: string };
  };
  fixtures: Record<string, number>;
};

type Phase2Creds = {
  siteA: SiteFixture;
  siteB: SiteFixture;
};

const CREDS_PATH = path.resolve(
  process.cwd(),
  "tests/fixtures/wordpress-mcp/artifacts/phase2-runtime-credentials.json",
);
const EVIDENCE_PATH = path.resolve(
  process.cwd(),
  "tests/fixtures/wordpress-mcp/artifacts/phase2-live-evidence.json",
);

const hasCreds = fs.existsSync(CREDS_PATH);
const creds: Phase2Creds | null = hasCreds
  ? (JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as Phase2Creds)
  : null;

const GATEWAY_TOKEN = "phase2-live-gateway-token-local-only";

function basicAuth(username: string, appPassword: string): string {
  return `Basic ${Buffer.from(`${username}:${appPassword}`, "utf8").toString("base64")}`;
}

function makeFakeTool(remoteName: string, abilitySlug: string | null = null) {
  return {
    id: `t_${remoteName}`,
    organizationId: "org-a",
    connectionId: "conn-a",
    modelAlias: `ext_${remoteName.replace(/[^a-zA-Z0-9_-]/g, "_")}`,
    remoteName,
    abilitySlug,
    identityDiscriminator: abilitySlug ? "wp_ability" : "mcp_tool",
    description: "",
    inputSchemaJson: "{}",
    outputSchemaJson: null,
    schemaFingerprint: "fp",
    sideEffectHint: "read",
    catalogVersion: 1,
    lastSeenAt: "",
    retiredAt: null,
  };
}

describe.skipIf(!hasCreds)(
  "Phase 2 Live WordPress Companion + Pinned Egress Gateway E2E",
  () => {
    const gatewayLogs: Array<Record<string, unknown>> = [];
    let gatewayServer: ReturnType<typeof createGatewayServer>;
    let gatewayUrl = "";

    beforeAll(async () => {
      gatewayServer = createGatewayServer({
        token: GATEWAY_TOKEN,
        allowedCallers: ["openseo-app"],
        allowInsecureHttpForTests: true,
        testPinnedLoopbackAddresses: ["127.0.0.1"],
        logger: { log: (line: string) => gatewayLogs.push(JSON.parse(line)) },
      });
      await new Promise<void>((resolve) =>
        gatewayServer.listen(0, "127.0.0.1", resolve),
      );
      gatewayUrl = `http://127.0.0.1:${(gatewayServer.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) =>
        gatewayServer.close(() => resolve()),
      );
    });

    async function connectSite(
      mcpUrl: string,
      user: { username: string; appPassword: string },
    ) {
      const gwFetch = createPinnedGatewayFetch({
        gatewayUrl,
        token: GATEWAY_TOKEN,
        caller: "openseo-app",
      });
      const client = new Client({
        name: "openseo-phase2-live",
        version: "1.0.0",
      });
      const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: {
          headers: {
            authorization: basicAuth(user.username, user.appPassword),
          },
        },
        fetch: gwFetch,
      });
      await client.connect(transport);
      return client;
    }

    async function callAbility(
      client: Client,
      toolName: string,
      args: Record<string, unknown> = {},
    ) {
      const raw = await client.callTool({ name: toolName, arguments: args });
      const isError = Boolean((raw as { isError?: boolean }).isError);
      const payload = normalizeExternalMcpWordPressPayload(raw);
      return { isError, payload, raw };
    }

    it(
      "verifies all 9 read abilities across Sites A (Yoast+Elementor) & B (Rank Math), plain permalinks, and security denials through the real pinned gateway",
      { timeout: 60_000 },
      async () => {
        assert.ok(creds);
        const expectedTools = Object.values(OPENSEO_WP_READ_ABILITIES).map(
          (a) => a.toolName,
        );

        // --- Site A (Yoast 28.0 + Elementor 4.4.6 + Gutenberg + Classic + CPT + EN/AR) ---
        const clientA = await connectSite(
          creds.siteA.mcpUrl,
          creds.siteA.users.reader,
        );
        const listedA = await clientA.listTools();
        const namesA = listedA.tools.map((t) => t.name).toSorted();
        expect(namesA).toEqual([...expectedTools].toSorted());
        expect(namesA).not.toContain("mcp-adapter-execute-ability");
        expect(namesA).not.toContain("mcp-adapter-discover-abilities");
        expect(namesA).not.toContain("elementor-enable-elementor-abilities");

        // All 9 advertised tools satisfy the strict read policy
        for (const name of namesA) {
          expect(
            isExternalMcpConnectionReadTool(makeFakeTool(name), {
              kind: "wordpress",
              endpointUrl: "https://example.com/wp-json/openseo-mcp/v1/mcp",
            }),
          ).toBe(true);
        }
        // Forbidden tools remain rejected
        expect(
          isExternalMcpReadTool(
            makeFakeTool("elementor-enable-elementor-abilities"),
          ),
        ).toBe(false);
        expect(
          isExternalMcpReadTool(makeFakeTool("mcp-adapter-execute-ability")),
        ).toBe(false);
        expect(
          isExternalMcpReadTool(makeFakeTool("openseo-create-draft")),
        ).toBe(false);

        // 1. Site Identity (Site A)
        const idARes = await callAbility(clientA, "openseo-get-site-identity");
        expect(idARes.isError).toBe(false);
        const idA = wpSiteIdentitySchema.parse(idARes.payload);
        expect(idA.companion_version).toBe("1.0.0");
        expect(idA.contract_version).toBe("1.0.0");
        expect(idA.current_user_scopes).toEqual({
          read_public: true,
          read_private: false,
        });
        expect(
          idA.detected_plugins.find((p) => p.plugin_slug === "wordpress-seo")
            ?.support_status,
        ).toBe("supported_read");
        expect(
          idA.detected_plugins.find((p) => p.plugin_slug === "elementor")
            ?.support_status,
        ).toBe("ownership_detection_only");
        expect(
          idA.eligible_post_types.some((t) => t.post_type === "seo_guide"),
        ).toBe(true);

        // 2. List content (excludes draft/private/password-protected posts!)
        const listARes = await callAbility(clientA, "openseo-list-content", {
          post_type: "post",
          per_page: 50,
          include_excerpt: true,
        });
        expect(listARes.isError).toBe(false);
        const listA = wpListContentSchema.parse(listARes.payload);
        const listedIdsA = listA.items.map((p) => p.id);
        expect(listedIdsA).toContain(creds.siteA.fixtures.enPostId);
        expect(listedIdsA).toContain(creds.siteA.fixtures.arPostId);
        expect(listedIdsA).toContain(creds.siteA.fixtures.classicPostId);
        expect(listedIdsA).not.toContain(creds.siteA.fixtures.draftId);
        expect(listedIdsA).not.toContain(creds.siteA.fixtures.privateId);
        expect(listedIdsA).not.toContain(creds.siteA.fixtures.passwordId);

        // Non-publish status query denied for read-only role
        const draftList = await callAbility(clientA, "openseo-list-content", {
          status: ["draft"],
        });
        expect(draftList.isError).toBe(true);

        // 3. Get content (EN, AR, Classic, CPT) + deny draft/private/password
        const enARes = await callAbility(clientA, "openseo-get-content", {
          post_id: creds.siteA.fixtures.enPostId,
        });
        expect(enARes.isError).toBe(false);
        const enA = wpGetContentSchema.parse(enARes.payload);
        expect(enA.builder.builder).toBe("gutenberg");
        expect(enA.builder.is_elementor_managed).toBe(false);

        const arARes = await callAbility(clientA, "openseo-get-content", {
          post_id: creds.siteA.fixtures.arPostId,
        });
        expect(arARes.isError).toBe(false);
        const arA = wpGetContentSchema.parse(arARes.payload);
        expect(arA.title).toContain("دليل تحسين محركات البحث");
        expect(arA.word_count).toBeGreaterThan(5);

        const cptRes = await callAbility(clientA, "openseo-get-content", {
          post_id: creds.siteA.fixtures.cptGuideId,
        });
        expect(cptRes.isError).toBe(false);
        expect(wpGetContentSchema.parse(cptRes.payload).post_type).toBe(
          "seo_guide",
        );

        for (const deniedKey of ["draftId", "privateId", "passwordId"]) {
          const deniedPost = await callAbility(clientA, "openseo-get-content", {
            post_id: creds.siteA.fixtures[deniedKey],
          });
          expect(deniedPost.isError).toBe(true);
        }

        // 4. Taxonomies
        const taxRes = await callAbility(clientA, "openseo-list-taxonomies");
        expect(taxRes.isError).toBe(false);
        const taxA = wpListTaxonomiesSchema.parse(taxRes.payload);
        expect(taxA.taxonomies.some((t) => t.taxonomy === "category")).toBe(
          true,
        );
        expect(taxA.terms.some((t) => t.name.includes("أدلة السيو"))).toBe(
          true,
        );

        // 5 & 6. Media list & get
        const mediaListRes = await callAbility(clientA, "openseo-list-media");
        expect(mediaListRes.isError).toBe(false);
        const mediaList = wpListMediaSchema.parse(mediaListRes.payload);
        expect(mediaList.items.length).toBeGreaterThan(0);
        const mediaId = creds.siteA.fixtures.mediaId || mediaList.items[0].id;
        const mediaGetRes = await callAbility(clientA, "openseo-get-media", {
          media_id: mediaId,
        });
        expect(mediaGetRes.isError).toBe(false);
        wpGetMediaSchema.parse(mediaGetRes.payload);

        // 7. Yoast SEO metadata (EN + AR) + verify against rendered HTML
        const seoARes = await callAbility(clientA, "openseo-get-seo-metadata", {
          post_id: creds.siteA.fixtures.enPostId,
        });
        expect(seoARes.isError).toBe(false);
        const seoA = wpGetSeoMetadataSchema.parse(seoARes.payload);
        expect(seoA.active_seo_plugin).toBe("wordpress-seo");
        expect(seoA.fields.seo_title.source).toBe("explicit");
        expect(seoA.fields.meta_description.source).toBe("explicit");
        expect(String(seoA.fields.meta_description.value)).toContain("Yoast");

        const htmlA = await (await fetch(enA.url)).text();
        expect(htmlA).toContain("Site A Yoast");

        const seoArRes = await callAbility(
          clientA,
          "openseo-get-seo-metadata",
          { post_id: creds.siteA.fixtures.arPostId },
        );
        expect(seoArRes.isError).toBe(false);
        expect(
          String(
            wpGetSeoMetadataSchema.parse(seoArRes.payload).fields.seo_title
              .value,
          ),
        ).toContain("عنوان سيو عربي");

        // 8. Internal links (real PHP DOMDocument path on WordPress!)
        const linksRes = await callAbility(
          clientA,
          "openseo-inspect-internal-links",
          { post_id: creds.siteA.fixtures.enPostId },
        );
        expect(linksRes.isError).toBe(false);
        const linksA = wpInspectInternalLinksSchema.parse(linksRes.payload);
        expect(linksA.internal_count).toBeGreaterThanOrEqual(1);

        const arLinksRes = await callAbility(
          clientA,
          "openseo-inspect-internal-links",
          { post_id: creds.siteA.fixtures.arPostId },
        );
        expect(arLinksRes.isError).toBe(false);
        const arLinks = wpInspectInternalLinksSchema.parse(arLinksRes.payload);
        expect(
          arLinks.links.some((l) => l.anchor_text.includes("الدليل الإنجليزي")),
        ).toBe(true);

        // 9. Builder ownership inspection on Elementor published page (ID 10)
        const elRes = await callAbility(clientA, "openseo-inspect-builder", {
          post_id: 10,
        });
        expect(elRes.isError).toBe(false);
        const el = wpInspectBuilderSchema.parse(elRes.payload);
        expect(el.builder).toBe("elementor");
        expect(el.is_elementor_managed).toBe(true);
        expect(el.safe_for_generic_content_edit).toBe(false);
        expect(el.elementor.has_data).toBe(true);

        // Plain-permalink endpoint works identically through the gateway
        const clientAPlain = await connectSite(
          creds.siteA.mcpPlainUrl,
          creds.siteA.users.reader,
        );
        const plainIdRes = await callAbility(
          clientAPlain,
          "openseo-get-site-identity",
        );
        expect(plainIdRes.isError).toBe(false);
        expect(wpSiteIdentitySchema.parse(plainIdRes.payload).site_url).toBe(
          idA.site_url,
        );
        await clientAPlain.close().catch(() => {});

        // REST write denial for openseo_seo_reader (zero editorial write caps!)
        const restWrite = await fetch(
          `${creds.siteA.baseUrl}/wp-json/wp/v2/posts`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: basicAuth(
                creds.siteA.users.reader.username,
                creds.siteA.users.reader.appPassword,
              ),
            },
            body: JSON.stringify({
              title: "Should fail",
              status: "draft",
            }),
          },
        );
        expect([401, 403]).toContain(restWrite.status);

        // Subscriber without openseo_mcp_read denied MCP server access
        let deniedRejected = false;
        try {
          await connectSite(creds.siteA.mcpUrl, creds.siteA.users.denied);
        } catch {
          deniedRejected = true;
        }
        expect(deniedRejected).toBe(true);

        // Invalid credentials rejected
        let invalidRejected = false;
        try {
          await connectSite(creds.siteA.mcpUrl, {
            username: creds.siteA.users.reader.username,
            appPassword: "invalid-password-value",
          });
        } catch {
          invalidRejected = true;
        }
        expect(invalidRejected).toBe(true);

        await clientA.close().catch(() => {});

        // --- Site B (Rank Math 1.0.285 + EN/AR) ---
        const clientB = await connectSite(
          creds.siteB.mcpUrl,
          creds.siteB.users.reader,
        );
        const idBRes = await callAbility(clientB, "openseo-get-site-identity");
        expect(idBRes.isError).toBe(false);
        const idB = wpSiteIdentitySchema.parse(idBRes.payload);
        expect(idB.site_url).not.toBe(idA.site_url);
        expect(
          idB.detected_plugins.find((p) => p.plugin_slug === "seo-by-rank-math")
            ?.support_status,
        ).toBe("supported_read");

        const seoBRes = await callAbility(clientB, "openseo-get-seo-metadata", {
          post_id: creds.siteB.fixtures.enPostId,
        });
        expect(seoBRes.isError).toBe(false);
        const seoB = wpGetSeoMetadataSchema.parse(seoBRes.payload);
        expect(seoB.active_seo_plugin).toBe("seo-by-rank-math");
        expect(seoB.fields.seo_title.source).toBe("explicit");
        expect(seoB.fields.robots.value).toBeTruthy();

        const enBRes = await callAbility(clientB, "openseo-get-content", {
          post_id: creds.siteB.fixtures.enPostId,
        });
        expect(enBRes.isError).toBe(false);
        const htmlB = await (
          await fetch(wpGetContentSchema.parse(enBRes.payload).url)
        ).text();
        expect(htmlB).toContain("<title>");

        await clientB.close().catch(() => {});

        // Verify ALL requests actually traversed the pinned gateway across both origins
        const forwardEvents = gatewayLogs.filter(
          (e) => e.event === "forward_result",
        );
        const origins = new Set(forwardEvents.map((e) => String(e.origin)));
        expect(origins.has("http://127.0.0.1:18081")).toBe(true);
        expect(origins.has("http://127.0.0.1:18082")).toBe(true);
        expect(forwardEvents.length).toBeGreaterThanOrEqual(20);

        // Cross-origin mismatch rejected by gateway
        const mismatch = await fetch(`${gatewayUrl}/v1/mcp/forward`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${GATEWAY_TOKEN}`,
            "x-openseo-caller": "openseo-app",
          },
          body: JSON.stringify({
            targetUrl: creds.siteB.mcpUrl,
            expectedOrigin: new URL(creds.siteA.mcpUrl).origin,
            method: "POST",
          }),
        });
        expect(mismatch.status).toBe(400);
        expect(mismatch.headers.get("x-sam-mcp-gateway-error")).toBe(
          "INVALID_ENDPOINT",
        );

        // Save non-secret evidence artifact
        fs.writeFileSync(
          EVIDENCE_PATH,
          JSON.stringify(
            {
              verifiedAt: new Date().toISOString(),
              siteA: {
                siteUrl: idA.site_url,
                wpVersion: idA.wp_version,
                phpVersion: idA.php_version,
                mcpAdapterVersion: idA.mcp_adapter_version,
                companionVersion: idA.companion_version,
                toolCount: namesA.length,
                yoastStatus: idA.detected_plugins.find(
                  (p) => p.plugin_slug === "wordpress-seo",
                )?.support_status,
                elementorManaged: el.is_elementor_managed,
                elementorSafeForEdit: el.safe_for_generic_content_edit,
                arLinksCount: arLinks.links.length,
                plainPermalinkVerified: true,
                restWriteDeniedStatus: restWrite.status,
                subscriberDenied: deniedRejected,
                invalidCredsDenied: invalidRejected,
              },
              siteB: {
                siteUrl: idB.site_url,
                rankMathStatus: idB.detected_plugins.find(
                  (p) => p.plugin_slug === "seo-by-rank-math",
                )?.support_status,
                rankMathTitleSource: seoB.fields.seo_title.source,
              },
              gatewayForwardCount: forwardEvents.length,
              originsSeen: [...origins].toSorted(),
            },
            null,
            2,
          ),
          "utf8",
        );

        // Gateway outage fails closed with EGRESS_BLOCKED (zero direct fallback!)
        await new Promise<void>((resolve) =>
          gatewayServer.close(() => resolve()),
        );
        const deadFetch = createPinnedGatewayFetch({
          gatewayUrl,
          token: GATEWAY_TOKEN,
          caller: "openseo-app",
        });
        await expect(
          deadFetch(creds.siteA.mcpUrl, { method: "POST", body: "{}" }),
        ).rejects.toMatchObject({ code: "EGRESS_BLOCKED" });
      },
    );
  },
);
