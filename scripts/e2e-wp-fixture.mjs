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
const WRITER_USER = "openseo_writer_e2e";
const WRITER_PASS = `wp-e2e-w-${crypto.randomBytes(12).toString("hex")}`;
const EXPECTED_WRITER_BASIC = `Basic ${Buffer.from(`${WRITER_USER}:${WRITER_PASS}`, "utf8").toString("base64")}`;

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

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

const WRITE_TOOL_DEFS = [
  {
    name: "openseo-create-draft-post",
    description: "Create a WordPress draft post.",
    inputSchema: {
      type: "object",
      properties: {
        idempotency_key: { type: "string" },
        title: { type: "string" },
        content: { type: "string" },
        excerpt: { type: "string" },
        slug: { type: "string" },
        seo_metadata: { type: "object" },
      },
      required: ["idempotency_key", "title", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-create-draft-page",
    description: "Create a WordPress draft page.",
    inputSchema: {
      type: "object",
      properties: {
        idempotency_key: { type: "string" },
        title: { type: "string" },
        content: { type: "string" },
        excerpt: { type: "string" },
        slug: { type: "string" },
        seo_metadata: { type: "object" },
      },
      required: ["idempotency_key", "title", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-get-draft-state",
    description: "Read current draft state and concurrency token.",
    inputSchema: {
      type: "object",
      properties: { post_id: { type: "integer" } },
      required: ["post_id"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-update-draft-content",
    description: "Update authorized draft content.",
    inputSchema: {
      type: "object",
      properties: {
        idempotency_key: { type: "string" },
        post_id: { type: "integer" },
        expected_concurrency_token: { type: "string" },
        title: { type: "string" },
        content: { type: "string" },
        excerpt: { type: "string" },
        slug: { type: "string" },
        targeted_replacements: { type: "array" },
      },
      required: ["idempotency_key", "post_id", "expected_concurrency_token"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-patch-draft-seo-metadata",
    description: "Patch supported SEO metadata on a draft.",
    inputSchema: {
      type: "object",
      properties: {
        idempotency_key: { type: "string" },
        post_id: { type: "integer" },
        expected_concurrency_token: { type: "string" },
        seo_plugin: { type: "string" },
        patch: { type: "object" },
      },
      required: [
        "idempotency_key",
        "post_id",
        "expected_concurrency_token",
        "seo_plugin",
        "patch",
      ],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-apply-draft-internal-links",
    description: "Apply internal link changes to a draft.",
    inputSchema: {
      type: "object",
      properties: {
        idempotency_key: { type: "string" },
        post_id: { type: "integer" },
        expected_concurrency_token: { type: "string" },
        operations: { type: "array" },
      },
      required: [
        "idempotency_key",
        "post_id",
        "expected_concurrency_token",
        "operations",
      ],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-get-mutation-receipt",
    description: "Get mutation receipt by idempotency key.",
    inputSchema: {
      type: "object",
      properties: { idempotency_key: { type: "string" } },
      required: ["idempotency_key"],
      additionalProperties: false,
    },
  },
  {
    name: "openseo-list-mutation-receipts",
    description: "List mutation receipts.",
    inputSchema: {
      type: "object",
      properties: {
        page: { type: "integer" },
        per_page: { type: "integer" },
      },
      additionalProperties: false,
    },
  },
];

function createFixtureStore() {
  let nextPostId = 101;
  let nextReceiptId = 1;
  const posts = new Map();
  posts.set(6, {
    id: 6,
    post_type: "post",
    status: "publish",
    title: "E2E English Gutenberg Guide",
    content: "<p>E2E English Gutenberg Guide</p>",
    builder: "gutenberg",
    is_elementor_managed: false,
    seo: {
      seo_title: "E2E Yoast Title | دليل السيو",
      meta_description: "E2E Yoast meta description.",
      canonical_url: null,
      robots: ["index", "follow"],
    },
    version: 1,
  });
  posts.set(7, {
    id: 7,
    post_type: "post",
    status: "publish",
    title: "دليل تحسين محركات البحث للموقع",
    content: "<p>دليل تحسين محركات البحث للموقع</p>",
    builder: "gutenberg",
    is_elementor_managed: false,
    seo: {},
    version: 1,
  });
  posts.set(10, {
    id: 10,
    post_type: "page",
    status: "publish",
    title: "Elementor Landing Page",
    content: "<p>Elementor content</p>",
    builder: "elementor",
    is_elementor_managed: true,
    seo: {},
    version: 1,
  });
  const receipts = new Map();

  function tokenFor(post) {
    const contentHash = sha256(
      JSON.stringify([post.title, post.content, post.version]),
    );
    const seoHash = sha256(JSON.stringify(post.seo ?? {}));
    const builderHash = sha256(
      JSON.stringify([post.builder, post.is_elementor_managed]),
    );
    return {
      content_sha256: contentHash,
      taxonomies_sha256: sha256("[]"),
      seo_sha256: seoHash,
      builder_sha256: builderHash,
      concurrency_token: sha256(
        `${post.id}|${post.status}|${contentHash}|${seoHash}|${builderHash}`,
      ),
    };
  }

  function draftState(post) {
    const tokens = tokenFor(post);
    const mutable = post.status === "draft" && !post.is_elementor_managed;
    return {
      contract_version: "1.1.0",
      post_id: post.id,
      post_type: post.post_type,
      post_status: post.status,
      post_author: 42,
      post_modified_gmt: "2027-01-02T12:00:00Z",
      latest_revision_id: post.version,
      builder: {
        post_id: post.id,
        builder: post.builder,
        is_elementor_managed: post.is_elementor_managed,
        safe_for_generic_content_edit: !post.is_elementor_managed,
      },
      ...tokens,
      mutable_in_phase3: mutable,
      proposal_only: !mutable,
    };
  }

  function saveReceipt(
    idempotencyKey,
    abilitySlug,
    targetPostId,
    resultPostId,
    args,
    beforeToken,
    afterToken,
  ) {
    const rec = {
      receipt_id: nextReceiptId++,
      blog_id: 1,
      idempotency_key: idempotencyKey,
      actor_user_id: 42,
      ability_slug: abilitySlug,
      target_post_id: targetPostId,
      result_post_id: resultPostId,
      payload_hash: sha256(JSON.stringify(args)),
      status: "succeeded",
      before_concurrency_token: beforeToken,
      after_concurrency_token: afterToken,
      error_code: null,
      receipt: { post_id: resultPostId, status: "draft" },
      created_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
    };
    receipts.set(idempotencyKey, rec);
    return rec;
  }

  return {
    posts,
    receipts,
    draftState,
    tokenFor,
    saveReceipt,
    createDraft(postType, args) {
      const id = nextPostId++;
      const seo = {};
      const patch = args?.seo_metadata?.patch;
      if (patch && typeof patch === "object") {
        for (const [k, v] of Object.entries(patch)) {
          if (v?.action === "set") seo[k] = v.value;
          if (v?.action === "clear") seo[k] = null;
        }
      }
      const post = {
        id,
        post_type: postType,
        status: "draft",
        title: String(args.title ?? ""),
        content: String(args.content ?? ""),
        builder: "gutenberg",
        is_elementor_managed: false,
        seo,
        version: 1,
      };
      posts.set(id, post);
      return post;
    },
    bumpDraft(postId) {
      const post = posts.get(Number(postId));
      if (!post) return null;
      post.version += 1;
      post.content = `${post.content} <!-- external edit v${post.version} -->`;
      return draftState(post);
    },
  };
}

function buildPayload(
  siteUrl,
  toolName,
  args,
  isWriteServer = false,
  store = null,
) {
  const core = { contract_version: isWriteServer ? "1.1.0" : "1.0.0" };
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
        current_user_scopes: isWriteServer
          ? {
              read_public: true,
              read_private: false,
              create_draft: true,
              edit_draft: true,
              edit_draft_seo: true,
            }
          : { read_public: true, read_private: false },
        available_abilities: (isWriteServer
          ? [...TOOL_DEFS, ...WRITE_TOOL_DEFS]
          : TOOL_DEFS
        ).map((t) => t.name.replace("openseo-", "openseo/")),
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
      const pid = Number(args?.post_id ?? 6);
      const stored = store?.posts.get(pid);
      const target =
        pid === 7
          ? postAr
          : stored && pid >= 100
            ? {
                ...postEn,
                id: stored.id,
                post_type: stored.post_type,
                status: stored.status,
                title: stored.title,
                slug: `draft-${stored.id}`,
                url: `${siteUrl}/?p=${stored.id}`,
              }
            : postEn;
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
    case "openseo-inspect-builder": {
      const pid = Number(args?.post_id ?? 10);
      const stored = store?.posts.get(pid);
      const isEl = stored ? stored.is_elementor_managed : pid === 10;
      if (isEl) return { ...core, ...builderEl, post_id: pid };
      return {
        ...core,
        post_id: pid,
        builder: "gutenberg",
        is_elementor_managed: false,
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
          block_count: 1,
          block_names: ["core/paragraph"],
          unknown_block_names: [],
        },
        safe_for_generic_content_edit: true,
        limitations: [],
        content_format_notes: "Inspection reports stored structure only.",
      };
    }
    default:
      return { ...core, ...untrusted };
  }
}

function handleWriteTool(store, toolName, args) {
  const errorReply = (code, message) => ({
    isError: true,
    structuredContent: { code, message },
    content: [{ type: "text", text: JSON.stringify({ code, message }) }],
  });
  const okReply = (payload) => ({
    isError: false,
    structuredContent: payload,
    content: [{ type: "text", text: JSON.stringify(payload) }],
  });

  if (toolName === "openseo-get-draft-state") {
    const post = store.posts.get(Number(args.post_id));
    if (!post) return errorReply("openseo_not_found", "Post not found");
    return okReply(store.draftState(post));
  }
  if (toolName === "openseo-get-mutation-receipt") {
    const rec = store.receipts.get(String(args.idempotency_key ?? "")) ?? null;
    return okReply({
      contract_version: "1.1.0",
      found: Boolean(rec),
      receipt: rec,
    });
  }
  if (toolName === "openseo-list-mutation-receipts") {
    const items = [...store.receipts.values()];
    return okReply({
      contract_version: "1.1.0",
      page: Number(args.page ?? 1),
      per_page: Number(args.per_page ?? 20),
      items,
    });
  }

  const key = String(args.idempotency_key ?? "");
  const existing = key ? store.receipts.get(key) : null;
  if (existing) {
    return okReply({
      contract_version: "1.1.0",
      replayed: true,
      post_id: existing.result_post_id,
      status: "draft",
      before_concurrency_token: existing.before_concurrency_token,
      after_concurrency_token: existing.after_concurrency_token,
      readback_verified: true,
      idempotency_key: key,
      receipt: existing,
    });
  }

  if (
    toolName === "openseo-create-draft-post" ||
    toolName === "openseo-create-draft-page"
  ) {
    const postType = toolName === "openseo-create-draft-page" ? "page" : "post";
    const abilitySlug =
      postType === "page"
        ? "openseo/create-draft-page"
        : "openseo/create-draft-post";
    const post = store.createDraft(postType, args);
    const afterToken = store.tokenFor(post).concurrency_token;
    const rec = store.saveReceipt(
      key,
      abilitySlug,
      null,
      post.id,
      args,
      null,
      afterToken,
    );
    return okReply({
      contract_version: "1.1.0",
      replayed: false,
      post_id: post.id,
      status: "draft",
      before_concurrency_token: null,
      after_concurrency_token: afterToken,
      readback_verified: true,
      idempotency_key: key,
      receipt: rec,
    });
  }

  const post = store.posts.get(Number(args.post_id));
  if (!post) return errorReply("openseo_not_found", "Post not found");
  if (post.is_elementor_managed) {
    return errorReply(
      "openseo_elementor_protected",
      "Elementor-managed objects cannot be mutated.",
    );
  }
  if (post.status !== "draft") {
    return errorReply(
      "openseo_published_mutation_forbidden",
      "Only draft objects may be mutated in Phase 3.",
    );
  }
  const currentToken = store.tokenFor(post).concurrency_token;
  if (args.expected_concurrency_token !== currentToken) {
    return errorReply(
      "openseo_revision_conflict",
      "Concurrency token mismatch: draft changed in WordPress.",
    );
  }

  if (toolName === "openseo-update-draft-content") {
    if (args.title) post.title = String(args.title);
    if (args.content) post.content = String(args.content);
  } else if (toolName === "openseo-patch-draft-seo-metadata") {
    for (const [k, v] of Object.entries(args.patch ?? {})) {
      if (v?.action === "set") post.seo[k] = v.value;
      if (v?.action === "clear") post.seo[k] = null;
    }
  } else if (toolName === "openseo-apply-draft-internal-links") {
    post.content = `${post.content} <!-- links:${JSON.stringify(args.operations ?? [])} -->`;
  }
  post.version += 1;
  const afterToken = store.tokenFor(post).concurrency_token;
  const rec = store.saveReceipt(
    key,
    toolName.replace("openseo-", "openseo/"),
    post.id,
    post.id,
    args,
    currentToken,
    afterToken,
  );
  return okReply({
    contract_version: "1.1.0",
    replayed: false,
    post_id: post.id,
    status: "draft",
    before_concurrency_token: currentToken,
    after_concurrency_token: afterToken,
    readback_verified: true,
    idempotency_key: key,
    receipt: rec,
  });
}

export async function startE2eWordPressFixture() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "openseo-e2e-wp-"));
  const certs = generateCerts(certDir);
  const gatewayToken = crypto.randomBytes(24).toString("hex");
  const store = createFixtureStore();
  let siteUrl = "";

  const wpServer = https.createServer(
    { key: certs.key, cert: certs.cert },
    (req, res) => {
      const isReadRoute =
        req.url?.startsWith("/wp-json/openseo-mcp/v1/mcp") ||
        req.url?.startsWith("/?rest_route=/openseo-mcp/v1/mcp");
      const isWriteRoute =
        req.url?.startsWith("/wp-json/openseo-mcp/v1/write") ||
        req.url?.startsWith("/?rest_route=/openseo-mcp/v1/write");
      if (!isReadRoute && !isWriteRoute) {
        res.writeHead(404);
        res.end();
        return;
      }
      const allowed = isWriteRoute
        ? req.headers.authorization === EXPECTED_WRITER_BASIC
        : req.headers.authorization === EXPECTED_BASIC ||
          req.headers.authorization === EXPECTED_WRITER_BASIC;
      if (!allowed) {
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
            "mcp-session-id": isWriteRoute
              ? "e2e-wp-write-session-1"
              : "e2e-wp-session-1",
            "mcp-protocol-version": "2025-03-26",
          });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        };
        if (msg.method === "initialize") {
          reply({
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: {
              name: isWriteRoute ? "openseo-write-v1" : "openseo-read-v1",
              version: isWriteRoute ? "1.1.0" : "1.0.0",
            },
          });
        } else if (msg.method === "notifications/initialized") {
          res.writeHead(202);
          res.end();
        } else if (msg.method === "tools/list") {
          reply({
            tools: isWriteRoute
              ? [...TOOL_DEFS, ...WRITE_TOOL_DEFS]
              : TOOL_DEFS,
          });
        } else if (msg.method === "tools/call") {
          const toolName = msg.params?.name;
          const toolArgs = msg.params?.arguments ?? {};
          if (
            isWriteRoute &&
            WRITE_TOOL_DEFS.some((t) => t.name === toolName)
          ) {
            reply(handleWriteTool(store, toolName, toolArgs));
            return;
          }
          const payload = buildPayload(
            siteUrl,
            toolName,
            toolArgs,
            isWriteRoute,
            store,
          );
          if (toolName === "openseo-get-seo-metadata") {
            const p = store.posts.get(Number(toolArgs.post_id ?? 6));
            if (p?.seo) {
              for (const [k, val] of Object.entries(p.seo)) {
                if (payload.fields[k]) {
                  payload.fields[k] = {
                    value: val,
                    source: val === null ? "inherited" : "explicit",
                    provenance: val === null ? "default" : `_yoast_wpseo_${k}`,
                    read_only: !isWriteRoute,
                  };
                }
              }
            }
          }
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
    if (req.method === "POST" && req.url?.startsWith("/bump-draft/")) {
      const postId = Number(req.url.split("/").pop());
      const state = store.bumpDraft(postId);
      res.writeHead(state ? 200 : 404, { "content-type": "application/json" });
      res.end(JSON.stringify(state ?? { error: "not_found" }));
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
        writerUsername: WRITER_USER,
        writerAppPassword: WRITER_PASS,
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
