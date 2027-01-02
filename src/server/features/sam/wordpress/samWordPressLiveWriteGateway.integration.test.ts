import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGatewayServer } from "../../../../../docker/sam-mcp-gateway/server.mjs";
import { createPinnedGatewayFetch } from "../mcp/samExternalMcpGatewayClient";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { normalizeExternalMcpWordPressPayload } from "./samWordPressContracts";

const credsPath = path.resolve(
  process.cwd(),
  "tests/fixtures/wordpress-mcp/artifacts/phase3-runtime-credentials.json",
);
const evidencePath = path.resolve(
  process.cwd(),
  "tests/fixtures/wordpress-mcp/artifacts/phase3-live-evidence.json",
);

type SiteCreds = {
  siteUrl: string;
  writerUser: string;
  writerPassword: string;
  writerId: number;
  readerUser: string;
  readerPassword: string;
};

type RuntimeCreds = {
  siteA: SiteCreds;
  siteB: SiteCreds;
};

const hasCreds = existsSync(credsPath);

function basicAuth(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}

async function connectMcp(
  gatewayUrl: string,
  gatewayToken: string,
  endpointUrl: string,
  authHeader: string,
) {
  const gwFetch = createPinnedGatewayFetch({
    gatewayUrl,
    token: gatewayToken,
    caller: "openseo-app",
  });
  const transport = new StreamableHTTPClientTransport(new URL(endpointUrl), {
    requestInit: { headers: { Authorization: authHeader } },
    fetch: gwFetch,
  });
  const client = new Client(
    { name: "openseo-phase3-live-test", version: "1.1.0" },
    { capabilities: {} },
  );
  await client.connect(transport);
  return { client, transport };
}

function unwrap(raw: unknown): Record<string, unknown> {
  const payload = normalizeExternalMcpWordPressPayload(raw);
  if (!payload || typeof payload !== "object") {
    throw new Error(`Unexpected WP MCP payload: ${JSON.stringify(raw)}`);
  }
  return payload as Record<string, unknown>;
}

describe.skipIf(!hasCreds)(
  "Phase 3 live WordPress 1.1.0 draft-write + SEO + receipt + reconciliation via pinned gateway",
  () => {
    let creds: RuntimeCreds;
    let gateway: ReturnType<typeof createGatewayServer>;
    let gatewayUrl: string;
    const gatewayToken = "phase3-live-gateway-token-32-chars!";
    const gatewayLogs: Array<Record<string, unknown>> = [];

    beforeAll(async () => {
      creds = JSON.parse(readFileSync(credsPath, "utf8")) as RuntimeCreds;
      gateway = createGatewayServer({
        token: gatewayToken,
        allowedCallers: ["openseo-app"],
        allowInsecureHttpForTests: true,
        testPinnedLoopbackAddresses: ["127.0.0.1"],
        logger: {
          log: (line: string) => {
            try {
              gatewayLogs.push(JSON.parse(line) as Record<string, unknown>);
            } catch {
              // ignore non-JSON log lines
            }
          },
        },
      });
      await new Promise<void>((resolve) =>
        gateway.listen(0, "127.0.0.1", resolve),
      );
      const addr = gateway.address();
      if (!addr || typeof addr === "string") {
        throw new Error("Could not bind live gateway");
      }
      gatewayUrl = `http://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
      if (gateway.listening) {
        await new Promise<void>((resolve, reject) =>
          gateway.close((err) => (err ? reject(err) : resolve())),
        );
      }
    });

    it("verifies full draft lifecycle, Yoast & Rank Math writes, idempotency, receipts, Elementor/published protection, and role separation", async () => {
      const siteAReadUrl = `${creds.siteA.siteUrl}/wp-json/openseo-mcp/v1/mcp`;
      const siteAWriteUrl = `${creds.siteA.siteUrl}/wp-json/openseo-mcp/v1/write`;
      const siteBWriteUrl = `${creds.siteB.siteUrl}/wp-json/openseo-mcp/v1/write`;

      // 1. Read server still exposes strictly 9 tools; write server exposes 17 tools.
      const readConn = await connectMcp(
        gatewayUrl,
        gatewayToken,
        siteAReadUrl,
        basicAuth(creds.siteA.readerUser, creds.siteA.readerPassword),
      );
      const readTools = await readConn.client.listTools();
      expect(readTools.tools).toHaveLength(9);
      await readConn.client.close();

      // 2. Reader identity is DENIED on /openseo-mcp/v1/write.
      await expect(
        connectMcp(
          gatewayUrl,
          gatewayToken,
          siteAWriteUrl,
          basicAuth(creds.siteA.readerUser, creds.siteA.readerPassword),
        ),
      ).rejects.toThrow();

      // 3. Writer identity is DENIED on native REST POST /wp-json/wp/v2/posts (403).
      const nativeRest = await fetch(
        `${creds.siteA.siteUrl}/wp-json/wp/v2/posts`,
        {
          method: "POST",
          headers: {
            Authorization: basicAuth(
              creds.siteA.writerUser,
              creds.siteA.writerPassword,
            ),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ title: "Bypass", status: "publish" }),
        },
      );
      expect(nativeRest.status).toBe(403);

      // 4. Connect Site A writer via pinned gateway.
      const connA = await connectMcp(
        gatewayUrl,
        gatewayToken,
        siteAWriteUrl,
        basicAuth(creds.siteA.writerUser, creds.siteA.writerPassword),
      );
      const writeTools = await connA.client.listTools();
      expect(writeTools.tools).toHaveLength(17);

      // Check identity reports additive draft scopes.
      const identity = unwrap(
        await connA.client.callTool({
          name: "openseo-get-site-identity",
          arguments: {},
        }),
      );
      expect(identity.companion_version).toMatch(/^1\.1\.[01]$/);
      expect(identity.current_user_scopes).toMatchObject({
        read_public: true,
        create_draft: true,
        edit_draft: true,
        edit_draft_seo: true,
      });

      // 5. Reject forbidden publish argument.
      const badArg = await connA.client.callTool({
        name: "openseo-create-draft-post",
        arguments: {
          idempotency_key: `p3_bad_${Date.now()}`,
          title: "No Publish",
          content: "<p>Blocked</p>",
          status: "publish",
        },
      });
      expect(badArg.isError).toBe(true);

      // 6. Create Arabic + Gutenberg draft post with Yoast SEO metadata.
      const createKey = `p3_ar_post_${Date.now()}`;
      const arContent =
        "<!-- wp:paragraph --><p>اقرأ دليل تحسين محركات البحث الكامل في ووردبريس.</p><!-- /wp:paragraph -->";
      const createdPayload = {
        idempotency_key: createKey,
        title: "مسودة سيو عربية 1.1.0",
        content: arContent,
        excerpt: "ملخص تجريبي للمسودة",
        seo_metadata: {
          seo_plugin: "wordpress-seo",
          patch: {
            seo_title: { action: "set", value: "عنوان يوست للمسودة" },
            meta_description: { action: "set", value: "وصف ميتا للمسودة" },
            robots: { action: "set", value: ["noindex", "nofollow"] },
          },
        },
      };
      const created = unwrap(
        await connA.client.callTool({
          name: "openseo-create-draft-post",
          arguments: createdPayload,
        }),
      );
      const postIdA = Number(created.post_id);
      expect(postIdA).toBeGreaterThan(0);
      expect(created.status).toBe("draft");
      expect(created.readback_verified).toBe(true);
      expect(created.replayed).toBe(false);
      expect(
        (created.seo_patch as { readback_verified?: boolean })
          .readback_verified,
      ).toBe(true);

      // 7. Idempotent replay returns same post_id with zero duplicate.
      const replayed = unwrap(
        await connA.client.callTool({
          name: "openseo-create-draft-post",
          arguments: createdPayload,
        }),
      );
      expect(replayed.replayed).toBe(true);
      expect(Number(replayed.post_id)).toBe(postIdA);

      // 8. Reusing idempotency_key with changed payload conflicts.
      const conflict = await connA.client.callTool({
        name: "openseo-create-draft-post",
        arguments: { ...createdPayload, title: "Changed Title" },
      });
      expect(conflict.isError).toBe(true);

      // 9. Create draft page.
      const pageKey = `p3_page_${Date.now()}`;
      const pageRes = unwrap(
        await connA.client.callTool({
          name: "openseo-create-draft-page",
          arguments: {
            idempotency_key: pageKey,
            title: "Phase 3 Draft Page",
            content: "<p>Draft page body</p>",
          },
        }),
      );
      expect(pageRes.post_type).toBe("page");
      expect(pageRes.status).toBe("draft");

      // 10. Targeted content update + internal link add + Yoast SEO patch.
      let state = unwrap(
        await connA.client.callTool({
          name: "openseo-get-draft-state",
          arguments: { post_id: postIdA },
        }),
      );
      expect(state.mutable_in_phase3).toBe(true);
      const initialToken = String(state.concurrency_token);

      const updated = unwrap(
        await connA.client.callTool({
          name: "openseo-update-draft-content",
          arguments: {
            idempotency_key: `p3_upd_${Date.now()}`,
            post_id: postIdA,
            expected_concurrency_token: initialToken,
            targeted_replacements: [
              { find: "ووردبريس", replace: "ووردبريس الحديث" },
            ],
          },
        }),
      );
      expect(updated.readback_verified).toBe(true);
      const tokenAfterUpdate = String(updated.after_concurrency_token);

      // Stale token rejected cleanly.
      const staleRes = await connA.client.callTool({
        name: "openseo-update-draft-content",
        arguments: {
          idempotency_key: `p3_stale_${Date.now()}`,
          post_id: postIdA,
          expected_concurrency_token: initialToken,
          title: "Should Fail",
        },
      });
      expect(staleRes.isError).toBe(true);

      // Internal link add + readback.
      const linked = unwrap(
        await connA.client.callTool({
          name: "openseo-apply-draft-internal-links",
          arguments: {
            idempotency_key: `p3_link_${Date.now()}`,
            post_id: postIdA,
            expected_concurrency_token: tokenAfterUpdate,
            operations: [
              {
                op: "add_link",
                anchor_text: "دليل تحسين محركات البحث",
                target_url: `${creds.siteA.siteUrl}/sample-page/`,
              },
            ],
          },
        }),
      );
      expect(linked.readback_verified).toBe(true);

      // Yoast SEO patch + readback + high-impact flag check.
      const seoPatched = unwrap(
        await connA.client.callTool({
          name: "openseo-patch-draft-seo-metadata",
          arguments: {
            idempotency_key: `p3_yoast_${Date.now()}`,
            post_id: postIdA,
            expected_concurrency_token: String(linked.after_concurrency_token),
            seo_plugin: "wordpress-seo",
            patch: {
              canonical_url: {
                action: "set",
                value: `${creds.siteA.siteUrl}/arabic-canonical/`,
              },
              meta_description: { action: "clear" },
            },
          },
        }),
      );
      expect(seoPatched.readback_verified).toBe(true);
      expect(seoPatched.high_impact_changes).toEqual(["canonical_url"]);

      // 11. Reconciliation lookup via receipt store.
      const receipt = unwrap(
        await connA.client.callTool({
          name: "openseo-get-mutation-receipt",
          arguments: { idempotency_key: createKey },
        }),
      );
      expect(receipt.found).toBe(true);
      expect(
        (receipt.receipt as { status?: string; result_post_id?: number })
          .status,
      ).toBe("succeeded");
      expect(
        (receipt.receipt as { result_post_id?: number }).result_post_id,
      ).toBe(postIdA);

      // 12. Elementor page (10) & published post (6) rejected server-side.
      const elMut = await connA.client.callTool({
        name: "openseo-update-draft-content",
        arguments: {
          idempotency_key: `p3_el_${Date.now()}`,
          post_id: 10,
          expected_concurrency_token: "0".repeat(64),
          title: "Break Elementor",
        },
      });
      expect(elMut.isError).toBe(true);

      const pubContentMut = await connA.client.callTool({
        name: "openseo-update-draft-content",
        arguments: {
          idempotency_key: `p3_pub_content_${Date.now()}`,
          post_id: 6,
          expected_concurrency_token: "0".repeat(64),
          title: "Overwrite Published Post",
        },
      });
      expect(pubContentMut.isError).toBe(true);

      const pubSeoMut = await connA.client.callTool({
        name: "openseo-patch-draft-seo-metadata",
        arguments: {
          idempotency_key: `p3_pub_seo_${Date.now()}`,
          post_id: 6,
          expected_concurrency_token: "0".repeat(64),
          seo_plugin: "wordpress-seo",
          patch: {
            seo_title: { action: "set", value: "Overwrite Published SEO" },
          },
        },
      });
      expect(pubSeoMut.isError).toBe(true);

      await connA.client.close();

      // 13. Site B (Rank Math) draft creation + SEO write + readback.
      const connB = await connectMcp(
        gatewayUrl,
        gatewayToken,
        siteBWriteUrl,
        basicAuth(creds.siteB.writerUser, creds.siteB.writerPassword),
      );
      const createdB = unwrap(
        await connB.client.callTool({
          name: "openseo-create-draft-post",
          arguments: {
            idempotency_key: `p3_rm_post_${Date.now()}`,
            title: "Rank Math Live Draft",
            content: "<p>Testing Rank Math 1.0.285 draft metadata write.</p>",
            seo_metadata: {
              seo_plugin: "seo-by-rank-math",
              patch: {
                seo_title: { action: "set", value: "Rank Math Draft Title" },
                meta_description: {
                  action: "set",
                  value: "Rank Math Draft Description",
                },
                canonical_url: {
                  action: "set",
                  value: `${creds.siteB.siteUrl}/rm-canonical/`,
                },
                robots: { action: "set", value: ["noindex", "nofollow"] },
              },
            },
          },
        }),
      );
      expect(createdB.status).toBe("draft");
      expect(createdB.readback_verified).toBe(true);
      expect(
        (createdB.seo_patch as { readback_verified?: boolean })
          .readback_verified,
      ).toBe(true);
      expect(
        (createdB.seo_patch as { high_impact_changes?: string[] })
          .high_impact_changes,
      ).toEqual(expect.arrayContaining(["canonical_url", "robots"]));
      await connB.client.close();

      // 14. Cross-origin gateway isolation check.
      const crossRes = await fetch(`${gatewayUrl}/v1/mcp/forward`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${gatewayToken}`,
          "x-openseo-caller": "openseo-app",
        },
        body: JSON.stringify({
          targetUrl: siteBWriteUrl,
          expectedOrigin: creds.siteA.siteUrl,
          method: "POST",
          headers: {},
        }),
      });
      expect(crossRes.status).toBe(400);
      const crossErrCode = crossRes.headers.get("x-sam-mcp-gateway-error");
      expect(crossErrCode).toBeTruthy();

      // 15. Gateway outage fail-closed check (no direct fallback).
      await new Promise<void>((resolve, reject) =>
        gateway.close((err) => (err ? reject(err) : resolve())),
      );
      const outageFetch = createPinnedGatewayFetch({
        gatewayUrl,
        token: gatewayToken,
        caller: "openseo-app",
      });
      await expect(
        outageFetch(siteAWriteUrl, {
          method: "POST",
          headers: {
            Authorization: basicAuth(
              creds.siteA.writerUser,
              creds.siteA.writerPassword,
            ),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 99,
            method: "tools/list",
          }),
        }),
      ).rejects.toThrow(
        /egress|blocked|GATEWAY_UNAVAILABLE|fetch failed|ECONNREFUSED/i,
      );

      const forwardLogs = gatewayLogs.filter((l) => l.event === "forward");
      const originsSeen = [
        ...new Set(
          forwardLogs
            .map((l) => l.origin)
            .filter((o): o is string => typeof o === "string"),
        ),
      ];

      writeFileSync(
        evidencePath,
        JSON.stringify(
          {
            verifiedAt: new Date().toISOString(),
            companionVersion: "1.1.1",
            gatewayForwardCount: forwardLogs.length,
            gatewayLogEvents: gatewayLogs.length,
            originsSeen,
            siteA: {
              readToolCount: readTools.tools.length,
              writeToolCount: writeTools.tools.length,
              readerDeniedOnWriteServer: true,
              nativeRestWriteDeniedStatus: nativeRest.status,
              draftPostId: postIdA,
              draftPageId: Number(pageRes.post_id),
              yoastWriteReadbackVerified: true,
              idempotentReplayVerified: true,
              idempotencyConflictVerified: true,
              staleTokenRejected: true,
              internalLinkRoundTripVerified: true,
              receiptLookupVerified: true,
              elementorRejected: true,
              publishedContentWriteRejected: true,
              publishedSeoWriteRejected: true,
            },
            siteB: {
              rankMathDraftPostId: Number(createdB.post_id),
              rankMathWriteReadbackVerified: true,
            },
            crossOriginRejectedStatus: crossRes.status,
            crossOriginErrorCode: crossErrCode,
            gatewayOutageFailClosed: true,
          },
          null,
          2,
        ) + "\n",
      );
    }, 60_000);
  },
);
