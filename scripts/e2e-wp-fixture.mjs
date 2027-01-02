/**
 * Test-only E2E harness spinning up:
 *   1. An ephemeral HTTPS WordPress Companion MCP server (serving real
 *      `openseo-mcp/v1/mcp` JSON-RPC responses for all 9 read abilities, EN + AR
 *      content, Yoast SEO metadata, and an Elementor-owned page).
 *   2. The real `docker/sam-mcp-gateway/server.mjs` pinned egress gateway with
 *      a fresh ephemeral bearer token and `testCa` pinning `example.com` to
 *      127.0.0.1.
 *   3. A local loopback control endpoint (`POST /stop-gateway`) so Playwright
 *      can verify gateway outage fails closed with zero direct fallback.
 *
 * Strictly invoked by `scripts/e2e-isolated-server.mjs` when
 * `OPENSEO_E2E_WP_FIXTURE === "1"`. Never imported by app or production code.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { createGatewayServer } from "../docker/sam-mcp-gateway/server.mjs";

const READER_USER = "openseo_reader_e2e";
const READER_PASS = `wp-e2e-${crypto.randomBytes(12).toString("hex")}`;
const EXPECTED_BASIC = `Basic ${Buffer.from(`${READER_USER}:${READER_PASS}`, "utf8").toString("base64")}`;

function generateCerts(dir) {
  const caKey = path.join(dir, "ca.key");
  const caCrt = path.join(dir, "ca.crt");
  const leafKey = path.join(dir, "leaf.key");
  const leafCsr = path.join(dir, "leaf.csr");
  const leafCrt = path.join(dir, "leaf.crt");
  const ext = path.join(dir, "leaf.ext");

  execFileSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-keyout",
    caKey,
    "-out",
    caCrt,
    "-days",
    "2",
    "-nodes",
    "-subj",
    "/CN=OpenSEO-E2E-CA",
  ]);
  fs.writeFileSync(
    ext,
    "subjectAltName=DNS:example.com\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n",
  );
  execFileSync("openssl", [
    "req",
    "-newkey",
    "rsa:2048",
    "-keyout",
    leafKey,
    "-out",
    leafCsr,
    "-nodes",
    "-subj",
    "/CN=example.com",
  ]);
  execFileSync("openssl", [
    "x509",
    "-req",
    "-in",
    leafCsr,
    "-CA",
    caCrt,
    "-CAkey",
    caKey,
    "-CAcreateserial",
    "-out",
    leafCrt,
    "-days",
    "2",
    "-extfile",
    ext,
  ]);

  return {
    ca: fs.readFileSync(caCrt, "utf8"),
    key: fs.readFileSync(leafKey, "utf8"),
    cert: fs.readFileSync(leafCrt, "utf8"),
  };
}

const TOOL_DEFS = [
  {
    name: "openseo-get-site-identity",
    description: "Get WordPress site identity and detected plugins.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "openseo-list-content",
    description: "List readable WordPress posts and pages.",
    inputSchema: {
      type: "object",
      properties: {
        post_type: { type: "string" },
        per_page: { type: "integer" },
        page: { type: "integer" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "openseo-get-content",
    description: "Read one WordPress post or page.",
    inputSchema: {
      type: "object",
      properties: { post_id: { type: "integer" } },
      required: ["post_id"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-list-taxonomies",
    description: "List WordPress taxonomies.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "openseo-list-media",
    description: "List WordPress media items.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "openseo-get-media",
    description: "Get one WordPress media item.",
    inputSchema: {
      type: "object",
      properties: { media_id: { type: "integer" } },
      required: ["media_id"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-get-seo-metadata",
    description: "Inspect SEO metadata with provenance.",
    inputSchema: {
      type: "object",
      properties: { post_id: { type: "integer" } },
      required: ["post_id"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-inspect-internal-links",
    description: "Inspect internal links.",
    inputSchema: {
      type: "object",
      properties: { post_id: { type: "integer" } },
      required: ["post_id"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-inspect-builder",
    description: "Inspect Elementor, Gutenberg, or Classic builder ownership.",
    inputSchema: {
      type: "object",
      properties: { post_id: { type: "integer" } },
      required: ["post_id"],
      additionalProperties: false,
    },
  },
];

function buildPayload(siteUrl, toolName, args) {
  const core = { contract_version: "1.0.0" };
  const untrusted = { untrusted_fields: ["title", "content_raw"] };
  const postEn = {
    id: 6,
    post_type: "post",
    status: "publish",
    title: "E2E English Gutenberg Guide",
    slug: "e2e-english-guide",
    url: `${siteUrl}/e2e-english-guide/`,
    modified_gmt: "2027-01-01T12:00:00Z",
    date_gmt: "2027-01-01T10:00:00Z",
    author_display_name: "OpenSEO Fixture",
    language_hint: "en",
    builder: "gutenberg",
    is_elementor_managed: false,
    featured_media_id: null,
    has_password: false,
  };
  const postAr = {
    id: 7,
    post_type: "post",
    status: "publish",
    title: "دليل تحسين محركات البحث للموقع",
    slug: "e2e-arabic-guide",
    url: `${siteUrl}/e2e-arabic-guide/`,
    modified_gmt: "2027-01-01T12:00:00Z",
    date_gmt: "2027-01-01T10:00:00Z",
    author_display_name: "OpenSEO Fixture",
    language_hint: "ar",
    builder: "gutenberg",
    is_elementor_managed: false,
    featured_media_id: null,
    has_password: false,
  };
  const builderEl = {
    post_id: 10,
    builder: "elementor",
    is_elementor_managed: true,
    elementor: {
      detected: true,
      edit_mode: "builder",
      version: "4.4.6",
      has_data: true,
      widget_count: 3,
      element_types: ["section", "column", "widget"],
    },
    gutenberg: {
      has_blocks: false,
      block_count: 0,
      block_names: [],
      unknown_block_names: [],
    },
    safe_for_generic_content_edit: false,
    limitations: [
      "Elementor owns this layout. Generic content editing could damage it.",
    ],
    content_format_notes: "Inspection reports stored structure only.",
  };

  switch (toolName) {
    case "openseo-get-site-identity":
      return {
        ...core,
        site_url: siteUrl,
        home_url: siteUrl,
        blog_id: 1,
        is_multisite: false,
        is_subdirectory_install: false,
        wp_version: "6.9.4",
        php_version: "8.3.31",
        mcp_adapter_version: "0.7.4",
        companion_version: "1.0.0",
        locale: "en_US",
        timezone: "UTC",
        site_name: "E2E Companion Site A",
        active_theme: {
          stylesheet: "twentytwentyfive",
          name: "Twenty Twenty-Five",
          version: "1.0",
        },
        detected_plugins: [
          {
            plugin_slug: "wordpress-seo",
            plugin_kind: "seo",
            display_name: "Yoast SEO",
            version: "28.0",
            active: true,
            support_status: "supported_read",
          },
          {
            plugin_slug: "elementor",
            plugin_kind: "builder",
            display_name: "Elementor",
            version: "4.4.6",
            active: true,
            support_status: "ownership_detection_only",
          },
          {
            plugin_slug: "mcp-adapter",
            plugin_kind: "mcp",
            display_name: "WordPress MCP Adapter",
            version: "0.7.4",
            active: true,
            support_status: "supported",
          },
        ],
        eligible_post_types: [
          { post_type: "post", label: "Posts", public: true, readable: true },
          { post_type: "page", label: "Pages", public: true, readable: true },
        ],
        current_user_scopes: { read_public: true, read_private: false },
        available_abilities: TOOL_DEFS.map((t) =>
          t.name.replace("openseo-", "openseo/"),
        ),
      };
    case "openseo-list-content":
      return {
        ...core,
        ...untrusted,
        page: 1,
        per_page: 5,
        total: 2,
        total_pages: 1,
        items: [postEn, postAr],
      };
    case "openseo-get-content": {
      const target = args?.post_id === 7 ? postAr : postEn;
      return {
        ...core,
        ...untrusted,
        ...target,
        builder: {
          ...builderEl,
          post_id: target.id,
          builder: "gutenberg",
          is_elementor_managed: false,
          safe_for_generic_content_edit: true,
          elementor: {
            detected: false,
            edit_mode: null,
            version: null,
            has_data: false,
            widget_count: null,
            element_types: [],
          },
          gutenberg: {
            has_blocks: true,
            block_count: 2,
            block_names: ["core/heading", "core/paragraph"],
            unknown_block_names: [],
          },
          limitations: [],
        },
        excerpt: target.title,
        content_raw: `<p>${target.title}</p>`,
        truncated: false,
        headings: [{ level: 2, text: target.title }],
        word_count: 6,
        taxonomies: { categories: [], tags: [], public_terms: [] },
        featured_media: null,
        revisions_summary: { count: 1, latest_modified_gmt: null },
      };
    }
    case "openseo-get-seo-metadata": {
      const field = (value, source, provenance) => ({
        value,
        source,
        provenance,
        read_only: true,
      });
      return {
        ...core,
        post_id: Number(args?.post_id ?? 6),
        active_seo_plugin: "wordpress-seo",
        active_seo_version: "28.0",
        fields: {
          seo_title: field(
            "E2E Yoast Title | دليل السيو",
            "explicit",
            "_yoast_wpseo_title",
          ),
          meta_description: field(
            "E2E Yoast meta description.",
            "explicit",
            "_yoast_wpseo_metadesc",
          ),
          canonical_url: field(
            `${siteUrl}/e2e-english-guide/`,
            "explicit",
            "_yoast_wpseo_canonical",
          ),
          robots: field(["index", "follow"], "inherited", "default"),
          focus_keyword: field(
            "technical seo",
            "explicit",
            "_yoast_wpseo_focuskw",
          ),
          og_title: field(null, "unsupported", "absent"),
          og_description: field(null, "unsupported", "absent"),
          og_image: field(null, "unsupported", "absent"),
          twitter_title: field(null, "unsupported", "absent"),
          twitter_description: field(null, "unsupported", "absent"),
          structured_data_summary: field(null, "unsupported", "absent"),
        },
        effective_head_status: "not_requested",
        rendered_head_summary: null,
        unsupported_fields: ["og_title"],
        untrusted_fields: ["seo_title"],
        warnings: [],
      };
    }
    case "openseo-inspect-builder":
      return { ...core, ...builderEl };
    default:
      return { ...core, ...untrusted };
  }
}

export async function startE2eWordPressFixture() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "openseo-e2e-wp-"));
  const certs = generateCerts(certDir);
  const gatewayToken = crypto.randomBytes(24).toString("hex");
  let siteUrl = "";

  const wpServer = https.createServer(
    { key: certs.key, cert: certs.cert },
    (req, res) => {
      if (
        !req.url?.startsWith("/wp-json/openseo-mcp/v1/mcp") &&
        !req.url?.startsWith("/?rest_route=/openseo-mcp/v1/mcp")
      ) {
        res.writeHead(404);
        res.end();
        return;
      }
      if (req.headers.authorization !== EXPECTED_BASIC) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "unauthorized" }));
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        const msg = JSON.parse(raw || "{}");
        const reply = (result) => {
          res.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": "e2e-wp-session-1",
            "mcp-protocol-version": "2025-03-26",
          });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        };
        if (msg.method === "initialize") {
          reply({
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "openseo-read-v1", version: "1.0.0" },
          });
        } else if (msg.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
        } else if (msg.method === "tools/list") {
          reply({ tools: TOOL_DEFS });
        } else if (msg.method === "tools/call") {
          const payload = buildPayload(
            siteUrl,
            msg.params?.name,
            msg.params?.arguments ?? {},
          );
          reply({
            isError: false,
            structuredContent: payload,
            content: [{ type: "text", text: JSON.stringify(payload) }],
          });
        } else {
          res.writeHead(404);
          res.end();
        }
      });
    },
  );

  await new Promise((resolve) => wpServer.listen(0, "127.0.0.1", resolve));
  const wpPort = wpServer.address().port;
  siteUrl = `https://example.com:${wpPort}`;

  const gatewayServer = createGatewayServer({
    token: gatewayToken,
    allowedCallers: ["openseo-app"],
    allowInsecureHttpForTests: true,
    testPinnedLoopbackAddresses: ["127.0.0.1"],
    testCa: certs.ca,
    lookup: async () => [{ address: "127.0.0.1", family: 4 }],
  });
  await new Promise((resolve) => gatewayServer.listen(0, "127.0.0.1", resolve));
  const gatewayPort = gatewayServer.address().port;
  const gatewayUrl = `http://127.0.0.1:${gatewayPort}`;

  const controlServer = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/stop-gateway") {
      gatewayServer.close(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ stopped: true }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => controlServer.listen(0, "127.0.0.1", resolve));
  const controlUrl = `http://127.0.0.1:${controlServer.address().port}`;

  const metaPath = process.env.OPENSEO_E2E_WP_META_FILE?.trim();
  if (metaPath) {
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        siteUrl,
        username: READER_USER,
        appPassword: READER_PASS,
        controlUrl,
      }),
      { mode: 0o600 },
    );
  }

  return {
    envOverrides: {
      SAM_EXTERNAL_MCP_ENABLED: "true",
      SAM_EXTERNAL_MCP_EGRESS_MODE: "pinned_gateway",
      SAM_MCP_GATEWAY_URL: gatewayUrl,
      SAM_MCP_GATEWAY_TOKEN: gatewayToken,
      SAM_MCP_GATEWAY_CALLER: "openseo-app",
    },
    async close() {
      await Promise.all([
        new Promise((r) => controlServer.close(r)),
        new Promise((r) => gatewayServer.close(r)),
        new Promise((r) => wpServer.close(r)),
      ]);
      fs.rmSync(certDir, { recursive: true, force: true });
      if (metaPath && fs.existsSync(metaPath)) fs.rmSync(metaPath);
    },
  };
}
