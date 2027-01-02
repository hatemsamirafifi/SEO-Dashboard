// Phase 0: Real Disposable WordPress MCP Interoperability & SEO Read Verification.
//
// Connects via @modelcontextprotocol/sdk (Client + StreamableHTTPClientTransport)
// using WordPress Application Passwords (HTTP Basic auth over loopback HTTP,
// enabled solely by WP_ENVIRONMENT_TYPE=local inside the disposable harness) to:
//   - Site A: http://127.0.0.1:18081 (Yoast SEO 28.0 + Elementor 4.4.6 + Gutenberg + Classic + CPT + EN/AR)
//   - Site B: http://127.0.0.1:18082 (Rank Math 1.0.285 + Gutenberg + EN/AR + overlapping post IDs)
//
// Strictly executes READ-ONLY abilities during Phase 0.
// Records observed evidence to `artifacts/phase0-wp-evidence.json` (gitignored, zero secrets).

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

type SiteCreds = {
  baseUrl: string;
  mcpUrl: string;
  mcpPlainUrl: string;
  users: Record<
    string,
    { username: string; appPassword: string; role: string }
  >;
  fixtures: Record<string, number>;
};

type RuntimeCreds = {
  siteA: SiteCreds;
  siteB: SiteCreds;
};

const CREDS_PATH = path.resolve(
  process.cwd(),
  "tests/fixtures/wordpress-mcp/artifacts/runtime-credentials.json",
);
const EVIDENCE_PATH = path.resolve(
  process.cwd(),
  "tests/fixtures/wordpress-mcp/artifacts/phase0-wp-evidence.json",
);

const hasCreds = fs.existsSync(CREDS_PATH);
const creds: RuntimeCreds | null = hasCreds
  ? (JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as RuntimeCreds)
  : null;

function basicAuthHeader(username: string, appPassword: string): string {
  return `Basic ${Buffer.from(`${username}:${appPassword}`, "utf8").toString("base64")}`;
}

async function connectWpMcp(
  url: string,
  username: string,
  appPassword: string,
) {
  const client = new Client({ name: "sam-phase0-wp-probe", version: "0.1.0" });
  const observedHeaders: Array<{
    status: number;
    sessionId: string | null;
    contentType: string | null;
    proto: string | null;
  }> = [];
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: {
        authorization: basicAuthHeader(username, appPassword),
      },
    },
    fetch: async (reqUrl, init) => {
      const res = await fetch(reqUrl, init);
      observedHeaders.push({
        status: res.status,
        sessionId: res.headers.get("mcp-session-id"),
        contentType: res.headers.get("content-type"),
        proto: res.headers.get("mcp-protocol-version"),
      });
      return res;
    },
  });
  await client.connect(transport);
  return { client, transport, observedHeaders };
}

function extractPayload(result: unknown): unknown {
  if (!result || typeof result !== "object") return null;
  const r = result as {
    structuredContent?: unknown;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (r.structuredContent !== undefined) return r.structuredContent;
  const text = r.content?.find((c) => c.type === "text")?.text;
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function execReadAbility(
  client: Client,
  execToolName: string,
  abilityName: string,
  parameters: Record<string, unknown>,
) {
  const res = await client.callTool({
    name: execToolName,
    arguments: { ability_name: abilityName, parameters },
  });
  return {
    isError: Boolean((res as { isError?: boolean }).isError),
    payload: extractPayload(res),
  };
}

async function restGet(url: string, username: string, appPassword: string) {
  const res = await fetch(url, {
    headers: { authorization: basicAuthHeader(username, appPassword) },
  });
  const body = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {
    json = body.slice(0, 300);
  }
  return { status: res.status, json };
}

describe.skipIf(!hasCreds)(
  "Phase 0 — Real WordPress MCP Adapter + Webmastery Interoperability",
  () => {
    it("executes live MCP negotiation, cross-site isolation, plain-permalink routing, and full read-only SEO probes", async () => {
      const c = creds!;
      const evidence: Record<string, unknown> = {
        capturedAt: new Date().toISOString(),
      };

      // 1. Restricted reader connects via MCP transport (proves transport allows `read`)
      const aReader = await connectWpMcp(
        c.siteA.mcpUrl,
        c.siteA.users.readonly.username,
        c.siteA.users.readonly.appPassword,
      );
      const aReaderTools = await aReader.client.listTools();
      const discoverName = aReaderTools.tools.find((t) =>
        t.name.includes("discover-abilities"),
      )!.name;
      const execName = aReaderTools.tools.find((t) =>
        t.name.includes("execute-ability"),
      )!.name;
      const readerDiscovered = extractPayload(
        await aReader.client.callTool({ name: discoverName, arguments: {} }),
      );
      await aReader.client.close();

      // 2. Site A Editor: full read-only SEO probes over real MCP Adapter + Webmastery
      const a = await connectWpMcp(
        c.siteA.mcpUrl,
        c.siteA.users.editor.username,
        c.siteA.users.editor.appPassword,
      );
      const siteAReads: Record<string, unknown> = {};
      try {
        const aTools = await a.client.listTools();
        const aDiscovered = extractPayload(
          await a.client.callTool({ name: discoverName, arguments: {} }),
        );
        const enId = c.siteA.fixtures.gutenbergEnPostId;
        const arId = c.siteA.fixtures.gutenbergArPostId;
        const elemId = c.siteA.fixtures.elementorPageId;

        siteAReads["list-posts"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/list-posts",
          { per_page: 10 },
        );
        siteAReads["get-post-en"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/get-post",
          { post_id: enId },
        );
        siteAReads["get-post-ar"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/get-post",
          { post_id: arId },
        );
        siteAReads["list-pages"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/list-pages",
          { per_page: 10 },
        );
        siteAReads["get-page-elementor"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/get-page",
          { page_id: elemId },
        );
        siteAReads["list-content-blocks"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/list-content-blocks",
          { post_id: enId },
        );
        siteAReads["list-revisions"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/list-revisions",
          { post_id: enId },
        );
        siteAReads["list-media"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/list-media",
          { per_page: 10 },
        );
        siteAReads["seo-analyze-post"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/seo-analyze-post",
          { post_id: enId },
        );
        siteAReads["seo-site-overview"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/seo-site-overview",
          {},
        );
        siteAReads["get-yoast-metadata"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/get-yoast-metadata",
          { post_id: enId },
        );
        siteAReads["get-site-info"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/get-site-info",
          {},
        );
        siteAReads["scan-broken-links"] = await execReadAbility(
          a.client,
          execName,
          "webmastery-site-toolkit-for-mcp/scan-broken-links",
          { post_id: enId },
        );

        // Plain-permalink route check (?rest_route=...)
        const aPlain = await connectWpMcp(
          c.siteA.mcpPlainUrl,
          c.siteA.users.editor.username,
          c.siteA.users.editor.appPassword,
        );
        const plainTools = await aPlain.client.listTools();
        expect(plainTools.tools.map((t) => t.name)).toEqual(
          aTools.tools.map((t) => t.name),
        );
        await aPlain.client.close();

        evidence.siteA = {
          serverInfo: a.client.getServerVersion(),
          capabilities: a.client.getServerCapabilities(),
          sessionId: a.transport.sessionId,
          wrapperTools: aTools.tools.map((t) => ({
            name: t.name,
            hasInputSchema: Boolean(t.inputSchema),
            hasOutputSchema: Boolean(t.outputSchema),
          })),
          observedHeaders: a.observedHeaders,
          plainPermalinkOk: true,
          readerDiscoveredAbilities: readerDiscovered,
          editorDiscoveredAbilities: aDiscovered,
          reads: siteAReads,
        };
      } finally {
        await a.client.close();
      }

      // 3. Site B Editor (Rank Math)
      const b = await connectWpMcp(
        c.siteB.mcpUrl,
        c.siteB.users.editor.username,
        c.siteB.users.editor.appPassword,
      );
      const siteBReads: Record<string, unknown> = {};
      try {
        const bTools = await b.client.listTools();
        const bDiscovered = extractPayload(
          await b.client.callTool({ name: discoverName, arguments: {} }),
        );
        const bEnId = c.siteB.fixtures.gutenbergEnPostId;

        siteBReads["list-posts"] = await execReadAbility(
          b.client,
          execName,
          "webmastery-site-toolkit-for-mcp/list-posts",
          { per_page: 10 },
        );
        siteBReads["get-rankmath-metadata"] = await execReadAbility(
          b.client,
          execName,
          "webmastery-site-toolkit-for-mcp/get-rankmath-metadata",
          { post_id: bEnId },
        );
        siteBReads["seo-analyze-post"] = await execReadAbility(
          b.client,
          execName,
          "webmastery-site-toolkit-for-mcp/seo-analyze-post",
          { post_id: bEnId },
        );

        evidence.siteB = {
          serverInfo: b.client.getServerVersion(),
          capabilities: b.client.getServerCapabilities(),
          sessionId: b.transport.sessionId,
          wrapperTools: bTools.tools.map((t) => t.name),
          observedHeaders: b.observedHeaders,
          editorDiscoveredAbilities: bDiscovered,
          reads: siteBReads,
        };
      } finally {
        await b.client.close();
      }

      // 4. Cross-site credential isolation: Site A creds MUST fail on Site B
      await expect(
        connectWpMcp(
          c.siteB.mcpUrl,
          c.siteA.users.editor.username,
          c.siteA.users.editor.appPassword,
        ),
      ).rejects.toThrow();

      // 5. REST probes (CPT, categories, tags, Elementor ownership meta, overlapping post IDs)
      const restPostA = await restGet(
        `${c.siteA.baseUrl}/wp-json/wp/v2/posts?per_page=10`,
        c.siteA.users.editor.username,
        c.siteA.users.editor.appPassword,
      );
      const restPostB = await restGet(
        `${c.siteB.baseUrl}/wp-json/wp/v2/posts?per_page=10`,
        c.siteB.users.editor.username,
        c.siteB.users.editor.appPassword,
      );
      const restElemA = await restGet(
        `${c.siteA.baseUrl}/wp-json/wp/v2/pages/${c.siteA.fixtures.elementorPageId}?context=edit`,
        c.siteA.users.editor.username,
        c.siteA.users.editor.appPassword,
      );
      const restCptA = await restGet(
        `${c.siteA.baseUrl}/wp-json/wp/v2/seo_guide?per_page=10`,
        c.siteA.users.editor.username,
        c.siteA.users.editor.appPassword,
      );
      const restCatsA = await restGet(
        `${c.siteA.baseUrl}/wp-json/wp/v2/categories?per_page=20`,
        c.siteA.users.editor.username,
        c.siteA.users.editor.appPassword,
      );
      const restTagsA = await restGet(
        `${c.siteA.baseUrl}/wp-json/wp/v2/tags?per_page=20`,
        c.siteA.users.editor.username,
        c.siteA.users.editor.appPassword,
      );
      const restMediaA = await restGet(
        `${c.siteA.baseUrl}/wp-json/wp/v2/media?per_page=10`,
        c.siteA.users.editor.username,
        c.siteA.users.editor.appPassword,
      );

      expect(restPostA.status).toBe(200);
      expect(restPostB.status).toBe(200);
      const titlesA = Array.isArray(restPostA.json)
        ? restPostA.json.map(
            (p: { title?: { rendered?: string } }) => p.title?.rendered,
          )
        : [];
      const titlesB = Array.isArray(restPostB.json)
        ? restPostB.json.map(
            (p: { title?: { rendered?: string } }) => p.title?.rendered,
          )
        : [];
      expect(titlesA.some((t) => String(t).includes("Site A"))).toBe(true);
      expect(titlesB.some((t) => String(t).includes("Site B"))).toBe(true);
      expect(titlesA).not.toEqual(titlesB);

      const elemMeta = (
        restElemA.json as { meta?: { _elementor_edit_mode?: string } }
      )?.meta;
      expect(elemMeta?._elementor_edit_mode).toBe("builder");

      evidence.restProbes = {
        siteAPostTitles: titlesA,
        siteBPostTitles: titlesB,
        elementorEditModeDetected: elemMeta?._elementor_edit_mode ?? null,
        cptAStatus: restCptA.status,
        cptACount: Array.isArray(restCptA.json) ? restCptA.json.length : 0,
        catsAStatus: restCatsA.status,
        catsACount: Array.isArray(restCatsA.json) ? restCatsA.json.length : 0,
        tagsAStatus: restTagsA.status,
        tagsACount: Array.isArray(restTagsA.json) ? restTagsA.json.length : 0,
        mediaAStatus: restMediaA.status,
        mediaAAltTexts: Array.isArray(restMediaA.json)
          ? restMediaA.json.map((m: { alt_text?: string }) => m.alt_text)
          : [],
      };

      fs.writeFileSync(EVIDENCE_PATH, JSON.stringify(evidence, null, 2));
      expect(fs.existsSync(EVIDENCE_PATH)).toBe(true);
    }, 90_000);
  },
);
