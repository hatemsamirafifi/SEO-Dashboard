import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SamExternalMcpExecutionService } from "../mcp/SamExternalMcpExecutionService";
import type { ExternalMcpTransportAdapter } from "../mcp/samExternalMcpClient";
import type {
  ExternalMcpDiscoveredTool,
  ExternalMcpTool,
} from "../mcp/SamExternalMcpRepository";
import { now, ownerScope } from "../mcp/samExternalMcpTestFixtures";
import { isExternalMcpReadTool } from "../mcp/samExternalMcpReadPolicy";
import { SamWordPressAdapterService } from "./SamWordPressAdapterService";
import { OPENSEO_WP_READ_ABILITIES } from "./samWordPressContracts";
import {
  createWordPressTestDb,
  wpEndpoint,
  wpIdentity,
  wpRef,
} from "./samWordPressTestFixtures";

const identityTool = {
  id: "site-identity",
  modelAlias: "ext_site_identity",
  remoteName: "openseo-get-site-identity",
  inputSchema: { type: "object", additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: { site_url: { type: "string" } },
    required: ["site_url"],
  },
} satisfies ExternalMcpDiscoveredTool;

const contentTool = {
  id: "content",
  modelAlias: "ext_content",
  remoteName: "openseo-list-content",
  inputSchema: { type: "object", additionalProperties: true },
} satisfies ExternalMcpDiscoveredTool;

const builderTool = {
  ...contentTool,
  id: "builder",
  modelAlias: "ext_builder",
  remoteName: "openseo-inspect-builder",
};
const builderData = {
  post_id: 9,
  contract_version: "1.0.0",
  builder: "elementor",
  is_elementor_managed: true,
  elementor: {
    detected: true,
    edit_mode: "builder",
    version: "3.4.5",
    has_data: true,
    widget_count: 2,
    element_types: ["heading"],
  },
  gutenberg: {
    has_blocks: false,
    block_count: 0,
    block_names: [],
    unknown_block_names: [],
  },
  safe_for_generic_content_edit: false,
  limitations: ["وصف عربي"],
  content_format_notes: "Elementor ownership",
};
const denied = [
  "openseo-create-draft",
  "openseo-update-post",
  "openseo-publish-post",
  "openseo-delete-post",
  "elementor-enable-elementor-abilities",
  "mcp-adapter-execute-ability",
];

describe("WordPress adapter through the scoped MCP execution service", () => {
  let fixture: Awaited<ReturnType<typeof createWordPressTestDb>>;
  let adapter: SamWordPressAdapterService;
  let execution: SamExternalMcpExecutionService;
  const callTool = vi.fn<ExternalMcpTransportAdapter["callTool"]>();
  const fetch = vi.fn();

  beforeEach(async () => {
    fixture = await createWordPressTestDb();
    await fixture.connect();
    vi.stubGlobal("fetch", fetch);
    callTool.mockReset().mockResolvedValue({ structuredContent: wpIdentity });
    execution = new SamExternalMcpExecutionService({
      repo: fixture.repo,
      egressPolicy: { enabled: true, mode: "pinned_gateway" },
      transport: { callTool, listTools: vi.fn().mockResolvedValue([]) },
    });
    adapter = new SamWordPressAdapterService({
      registry: fixture.repo,
      snapshots: fixture.snapshots,
      execution,
    });
    await fixture.publish([identityTool]);
  });

  afterEach(() => {
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    fixture.client.close();
  });

  it("verifies and persists the Companion identity using a granted tool and records its read operation", async () => {
    await fixture.grant(identityTool.id);
    const result = await adapter.verifyAndSaveSiteIdentity(wpRef);
    expect(result).toMatchObject({
      contractCompatible: true,
      snapshot: {
        site: {
          siteUrl: wpIdentity.site_url,
          siteName: "مدونة عربية",
          blogId: 7,
          locale: "ar",
        },
        contentTypes: [{ label: "مقالات" }],
        elementorDetected: true,
        seoPluginsSummary: [{ pluginSlug: "wordpress-seo" }],
      },
    });
    expect(callTool).toHaveBeenCalledWith(
      expect.objectContaining({ endpointUrl: wpEndpoint }),
      {},
      identityTool.remoteName,
      {},
      expect.any(AbortSignal),
      "read",
      { persistedRead: true },
    );
    const activities = await fixture.repo.listRecentActivity(wpRef);
    expect(activities).toEqual(
      expect.arrayContaining([expect.objectContaining({ statusCode: "ok" })]),
    );
  });

  it("accepts a single JSON text response on plain permalinks and validates the advertised output schema", async () => {
    const plain = { ...wpRef, connectionId: "plain" };
    await fixture.connect(
      plain,
      "https://wp.example/blog/?rest_route=/openseo-mcp/v1/mcp",
    );
    await fixture.publish([identityTool], plain);
    await fixture.grant(identityTool.id, plain);
    callTool.mockResolvedValueOnce({
      content: [{ type: "text", text: JSON.stringify(wpIdentity) }],
    });
    expect(
      (await adapter.verifyAndSaveSiteIdentity(plain)).snapshot.site.blogId,
    ).toBe(7);
    callTool.mockResolvedValueOnce({
      content: [{ type: "text", text: JSON.stringify({ site_url: 7 }) }],
    });
    await expect(
      adapter.verifyAndSaveSiteIdentity(plain),
    ).rejects.toMatchObject({ code: "PROTOCOL_ERROR" });
  });

  it.each([
    [
      "a different origin",
      { site_url: "https://elsewhere.example/blog" },
      /does not match/,
    ],
    [
      "a different subsite on the same origin",
      { site_url: "https://wp.example/different-blog" },
      /does not match/,
    ],
    ["an unsupported contract", { contract_version: "2.0.0" }, /unsupported/],
  ])(
    "rejects %s and leaves the existing snapshot intact",
    async (_case, patch, message) => {
      await fixture.grant(identityTool.id);
      const before = (await adapter.verifyAndSaveSiteIdentity(wpRef)).snapshot;
      callTool.mockResolvedValueOnce({
        structuredContent: { ...wpIdentity, ...patch },
      });
      await expect(
        adapter.verifyAndSaveSiteIdentity(wpRef),
      ).rejects.toMatchObject({
        code: "PROTOCOL_ERROR",
        userMessage: expect.stringMatching(message),
      });
      expect(
        (await adapter.getConnectionWordPressCapabilities(wpRef)).snapshot,
      ).toEqual(before);
    },
  );

  it("preserves Arabic and typed Elementor flags through framing and Zod validation", async () => {
    await fixture.publish([contentTool, builderTool]);
    await fixture.grant(contentTool.id);
    await fixture.grant(builderTool.id);
    const item = {
      id: 9,
      post_type: "post",
      status: "publish",
      title: "عنوان عربي",
      slug: "مقال",
      url: "https://wp.example/blog/post",
      modified_gmt: now,
      date_gmt: now,
      author_display_name: "أحمد",
      language_hint: "ar",
      builder: "elementor",
      is_elementor_managed: true,
      featured_media_id: null,
      has_password: false,
    };
    callTool
      .mockResolvedValueOnce({
        structuredContent: {
          contract_version: "1.0.0",
          page: 1,
          per_page: 5,
          items: [item],
          untrusted_fields: ["items[].title"],
        },
      })
      .mockResolvedValueOnce({ structuredContent: builderData });
    await expect(
      adapter.listContent(wpRef, { per_page: 5 }),
    ).resolves.toMatchObject({
      provenance: "external_untrusted",
      data: { items: [item] },
    });
    await expect(
      adapter.inspectBuilder(wpRef, { post_id: 9 }),
    ).resolves.toMatchObject({ data: builderData });
    await expect(
      adapter.inspectBuilder(wpRef, { post_id: 0 }),
    ).rejects.toMatchObject({ code: "INVALID_TOOL_INPUT" });
    expect(callTool).toHaveBeenCalledTimes(2);
  });

  it("requires explicit grants and reports a schema change after discovery revokes one", async () => {
    await expect(
      adapter.verifyAndSaveSiteIdentity(wpRef),
    ).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
      userMessage: expect.stringMatching(/grant this OpenSEO ability/),
    });
    const statuses = async () =>
      (await adapter.getConnectionWordPressCapabilities(wpRef)).toolStatuses;
    expect(await statuses()).toHaveLength(9);
    expect(await statuses()).toContainEqual(
      expect.objectContaining({
        name: identityTool.remoteName,
        status: "discovered_ungranted",
      }),
    );
    await fixture.grant(identityTool.id);
    expect(await statuses()).toContainEqual(
      expect.objectContaining({
        name: identityTool.remoteName,
        status: "granted",
      }),
    );
    await fixture.publish([
      {
        ...identityTool,
        inputSchema: { ...identityTool.inputSchema, maxProperties: 0 },
      },
    ]);
    expect(await statuses()).toContainEqual(
      expect.objectContaining({
        name: identityTool.remoteName,
        status: "schema_changed",
      }),
    );
    await expect(
      adapter.verifyAndSaveSiteIdentity(wpRef),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("reports unexpected tools and rejects their dispatch even with an injected grant", async () => {
    const unexpected = [...denied, "openseo-get-unreviewed-data"].map(
      (remoteName, index) => ({
        ...identityTool,
        id: `unexpected-${index}`,
        modelAlias: `ext_unexpected_${index}`,
        remoteName,
      }),
    );
    await fixture.publish([identityTool, ...unexpected]);
    const { toolStatuses } =
      await adapter.getConnectionWordPressCapabilities(wpRef);
    for (const tool of unexpected) {
      expect(toolStatuses).toContainEqual({
        name: tool.remoteName,
        abilitySlug: null,
        status: "blocked_unknown",
      });
      await fixture.grant(tool.id);
      await expect(
        execution.invoke({
          ...wpRef,
          entryPoint: "direct_api",
          toolId: tool.id,
          args: {},
        }),
      ).resolves.toEqual({ ok: false, errorCode: "PERMISSION_DENIED" });
    }
    expect(callTool).not.toHaveBeenCalled();
  });

  it("rejects other projects, standalone owners, generic MCP, and a second site's ungranted catalog", async () => {
    await fixture.grant(identityTool.id);
    const generic = { ...wpRef, connectionId: "generic" };
    const second = { ...wpRef, connectionId: "second-site" };
    await fixture.connect(generic, wpEndpoint, "generic_mcp");
    await fixture.connect(second, wpEndpoint.replace("/blog/", "/another/"));
    await fixture.publish(
      [{ ...identityTool, id: "second-site-identity" }],
      second,
    );
    for (const ref of [
      { ...wpRef, scope: { ...wpRef.scope, projectId: "project-a2" } },
      { ...wpRef, scope: ownerScope },
      { ...wpRef, actorUserId: "owner-b" },
      generic,
      second,
    ]) {
      await expect(
        adapter.verifyAndSaveSiteIdentity(ref),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    }
    expect(callTool).not.toHaveBeenCalled();
  });
});

describe("OpenSEO read names", () => {
  const row: ExternalMcpTool = {
    id: "test-tool",
    organizationId: "org-a",
    connectionId: "wp-blog",
    modelAlias: "ext_tool",
    remoteName: "",
    identityDiscriminator: "mcp_tool",
    abilitySlug: null,
    description: "",
    inputSchemaJson: "{}",
    outputSchemaJson: null,
    schemaFingerprint: "fingerprint",
    sideEffectHint: "unknown",
    catalogVersion: 1,
    lastSeenAt: now,
    retiredAt: null,
  };

  it.each(Object.values(OPENSEO_WP_READ_ABILITIES))(
    "admits $toolName and $slug",
    ({ toolName, slug }) => {
      expect(isExternalMcpReadTool({ ...row, remoteName: toolName })).toBe(
        true,
      );
      expect(
        isExternalMcpReadTool({
          ...row,
          remoteName: slug,
          abilitySlug: slug,
          identityDiscriminator: "wp_ability",
        }),
      ).toBe(true);
    },
  );

  it.each(denied)("denies %s regardless of claimed read hint", (remoteName) => {
    expect(
      isExternalMcpReadTool({ ...row, remoteName, sideEffectHint: "read" }),
    ).toBe(false);
    expect(
      isExternalMcpReadTool({
        ...row,
        remoteName: remoteName.replace("openseo-", "openseo/"),
      }),
    ).toBe(false);
  });
});
