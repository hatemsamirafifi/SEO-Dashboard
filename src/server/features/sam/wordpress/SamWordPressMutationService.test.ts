import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyExternalMcpMigration,
  createExternalMcpTestDb,
} from "../mcp/samExternalMcpTestFixtures";
import { SamExternalMcpApprovalRepository } from "../mcp/SamExternalMcpApprovalRepository";
import { SamExternalMcpExecutionService } from "../mcp/SamExternalMcpExecutionService";
import { SamExternalMcpRepository } from "../mcp/SamExternalMcpRepository";
import {
  ExternalMcpClientError,
  type ExternalMcpTransportAdapter,
} from "../mcp/samExternalMcpClient";
import { encryptExternalMcpCredential } from "../mcp/samExternalMcpCrypto";
import { SamWordPressAdapterService } from "./SamWordPressAdapterService";
import { SamWordPressMutationService } from "./SamWordPressMutationService";
import {
  computeWordPressSiteIdentityHash,
  SamWordPressRepository,
} from "./SamWordPressRepository";

async function applySql(
  client: Awaited<ReturnType<typeof createExternalMcpTestDb>>["client"],
  path: string,
) {
  for (const s of readFileSync(path, "utf8").split(
    "--> statement-breakpoint",
  )) {
    const t = s.trim();
    if (t) await client.execute(t);
  }
}

const createDraftSchema = {
  type: "object",
  additionalProperties: false,
  required: ["idempotency_key", "title", "content"],
  properties: {
    idempotency_key: { type: "string" },
    title: { type: "string" },
    content: { type: "string" },
    seo_metadata: {
      type: "object",
      additionalProperties: false,
      required: ["seo_plugin", "patch"],
      properties: {
        seo_plugin: { type: "string" },
        patch: {
          type: "object",
          additionalProperties: false,
          properties: {
            canonical_url: {
              type: "object",
              additionalProperties: false,
              required: ["action"],
              properties: {
                action: { type: "string" },
                value: { type: "string" },
              },
            },
            robots: {
              type: "object",
              additionalProperties: false,
              required: ["action"],
              properties: {
                action: { type: "string" },
                value: { type: "array", items: { type: "string" } },
              },
            },
          },
        },
      },
    },
  },
};

const receiptLookupSchema = {
  type: "object",
  additionalProperties: false,
  required: ["idempotency_key"],
  properties: { idempotency_key: { type: "string" } },
};

const draftStateSchema = {
  type: "object",
  additionalProperties: false,
  required: ["post_id"],
  properties: { post_id: { type: "integer" } },
};

const idSchema = {
  type: "object",
  additionalProperties: false,
  required: ["post_id"],
  properties: { post_id: { type: "integer" } },
};

const patchSeoSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "idempotency_key",
    "post_id",
    "expected_concurrency_token",
    "seo_plugin",
    "patch",
  ],
  properties: {
    idempotency_key: { type: "string" },
    post_id: { type: "integer" },
    expected_concurrency_token: { type: "string" },
    seo_plugin: { type: "string" },
    patch: { type: "object" },
  },
};

describe("SamWordPressMutationService — approval, write gateway, Elementor, published & reconciliation", () => {
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;
  let registry: SamExternalMcpRepository;
  let approvals: SamExternalMcpApprovalRepository;
  let snapshots: SamWordPressRepository;
  let callTool: ReturnType<
    typeof vi.fn<ExternalMcpTransportAdapter["callTool"]>
  >;
  let execution: SamExternalMcpExecutionService;
  let service: SamWordPressMutationService;
  const scope = { organizationId: "org-a", projectId: "project-a" } as const;
  const ref = { scope, connectionId: "conn-wp", actorUserId: "owner-a" };

  beforeEach(async () => {
    process.env.BETTER_AUTH_SECRET = "test-secret-phase-3-32-chars-minimum!!";
    fixture = await createExternalMcpTestDb({ migrate: false });
    await applyExternalMcpMigration(fixture.client);
    await applySql(fixture.client, "drizzle/0086_sam_wordpress_read.sql");
    await applySql(
      fixture.client,
      "drizzle/0087_sam_wordpress_write_approvals.sql",
    );
    registry = new SamExternalMcpRepository(fixture.db);
    approvals = new SamExternalMcpApprovalRepository(fixture.db);
    snapshots = new SamWordPressRepository(fixture.db);

    const enc = await encryptExternalMcpCredential({
      authKind: "basic_app_password",
      username: "sam_writer",
      appPassword: "app-password-1",
    });
    await registry.createConnection({
      scope,
      id: "conn-wp",
      actorUserId: "owner-a",
      kind: "wordpress",
      name: "WP Site A",
      endpointUrl: "https://site-a.example/wp-json/openseo-mcp/v1/write",
      transport: "streamable_http",
      authKind: "basic_app_password",
      costClass: "free",
      maxTimeoutMs: 20_000,
      now: "2027-01-02T10:00:00.000Z",
      credential: enc,
    });
    await registry.setConnectionEnabled({
      scope,
      connectionId: "conn-wp",
      enabled: true,
      now: "2027-01-02T10:00:01.000Z",
    });
    await registry.setExecutionMode({
      scope,
      connectionId: "conn-wp",
      executionMode: "approval_required",
      now: "2027-01-02T10:00:02.000Z",
    });

    const rawDefs = [
      {
        id: "t-create",
        remoteName: "openseo-create-draft-post",
        abilitySlug: "openseo/create-draft-post",
        description: "Create draft post",
        inputSchema: createDraftSchema,
        sideEffectHint: "write",
      },
      {
        id: "t-seo",
        remoteName: "openseo-patch-draft-seo-metadata",
        abilitySlug: "openseo/patch-draft-seo-metadata",
        description: "Patch draft SEO",
        inputSchema: patchSeoSchema,
        sideEffectHint: "write",
      },
      {
        id: "t-state",
        remoteName: "openseo-get-draft-state",
        abilitySlug: "openseo/get-draft-state",
        description: "Get draft state",
        inputSchema: draftStateSchema,
        sideEffectHint: "read",
      },
      {
        id: "t-content",
        remoteName: "openseo-get-content",
        abilitySlug: "openseo/get-content",
        description: "Get content",
        inputSchema: idSchema,
        sideEffectHint: "read",
      },
      {
        id: "t-get-seo",
        remoteName: "openseo-get-seo-metadata",
        abilitySlug: "openseo/get-seo-metadata",
        description: "Get SEO",
        inputSchema: idSchema,
        sideEffectHint: "read",
      },
      {
        id: "t-builder",
        remoteName: "openseo-inspect-builder",
        abilitySlug: "openseo/inspect-builder",
        description: "Inspect builder",
        inputSchema: idSchema,
        sideEffectHint: "read",
      },
      {
        id: "t-receipt",
        remoteName: "openseo-get-mutation-receipt",
        abilitySlug: "openseo/get-mutation-receipt",
        description: "Get mutation receipt",
        inputSchema: receiptLookupSchema,
        sideEffectHint: "read",
      },
    ];
    const tools = await Promise.all(
      rawDefs.map(async (def) => ({
        remoteName: def.remoteName,
        modelAlias: `ext_wp_${def.id.replaceAll("-", "_")}`,
        abilitySlug: def.abilitySlug,
        identityDiscriminator: "wp_ability" as const,
        description: def.description,
        inputSchema: def.inputSchema,
        sideEffectHint: def.sideEffectHint,
        id: def.id,
      })),
    );

    const newCatVer = await registry.upsertDiscoveredCatalog({
      scope,
      connectionId: "conn-wp",
      expectedConfigVersion: 3,
      expectedCatalogVersion: 0,
      now: "2027-01-02T10:00:03.000Z",
      tools,
    });
    expect(newCatVer).toBe(1);
    const catalog = await registry.listCatalog(ref);

    for (const tool of catalog) {
      await registry.setToolGrant({
        scope,
        connectionId: "conn-wp",
        grant: {
          id: `grant-${tool.id}`,
          toolId: tool.id,
          effect:
            tool.sideEffectHint === "write"
              ? "allow_write_with_approval"
              : "allow_read",
          riskClass: tool.sideEffectHint === "write" ? "medium" : "low",
          schemaFingerprint: tool.schemaFingerprint,
          grantedByUserId: "owner-a",
          grantedAt: "2027-01-02T10:00:04.000Z",
        },
      });
    }

    const identityHash = await computeWordPressSiteIdentityHash({
      siteUrl: "https://site-a.example",
      homeUrl: "https://site-a.example",
      blogId: 1,
      isMultisite: false,
    });
    await snapshots.saveVerifiedSiteSnapshot({
      ...ref,
      expectedConfigVersion: 3,
      expectedCatalogVersion: 1,
      snapshot: {
        site: {
          siteUrl: "https://site-a.example",
          homeUrl: "https://site-a.example",
          blogId: 1,
          isMultisite: false,
          isSubdirectoryInstall: false,
          siteName: "Site A",
          wpVersion: "6.9.4",
          phpVersion: "8.3.31",
          mcpAdapterVersion: "0.7.4",
          companionVersion: "1.1.0",
          contractVersion: "1.1.0",
          locale: "en_US",
          timezone: "UTC",
          activeThemeName: "Test",
          activeThemeStylesheet: "test",
          activeThemeVersion: "1.0",
          readPublicGranted: true,
          readPrivateGranted: false,
          writeCreateDraftGranted: true,
          writeEditDraftGranted: true,
          writeEditDraftSeoGranted: true,
          siteIdentityHash: identityHash,
          lastVerifiedAt: "2027-01-02T10:00:05.000Z",
          updatedAt: "2027-01-02T10:00:05.000Z",
        },
        detectedPlugins: [],
        contentTypes: [],
      },
    });

    callTool = vi.fn();
    execution = new SamExternalMcpExecutionService({
      repo: registry,
      approvals,
      snapshots,
      egressPolicy: { enabled: true, mode: "pinned_gateway" },
      transport: {
        callTool,
        listTools: vi.fn(),
      },
    });
    service = new SamWordPressMutationService({
      registry,
      approvals,
      snapshots,
      execution,
      adapter: new SamWordPressAdapterService({
        registry,
        snapshots,
        execution,
      }),
    });
  });

  afterEach(() => fixture.client.close());

  it("never exposes mutating draft-write tools to the LLM toolset", async () => {
    const toolset = await execution.buildAuthorizedToolset({
      scope,
      actorUserId: "owner-a",
      entryPoint: "chat_project",
    });
    expect(Object.keys(toolset.tools)).not.toContain(
      "ext_wp_create_draft_post",
    );
    expect(Object.keys(toolset.tools)).not.toContain(
      "ext_wp_patch_draft_seo_metadata",
    );
  });

  it("executes approved draft creation with readback verification and blocks duplicate dispatch", async () => {
    const proposal = await service.proposeMutation(ref, {
      action: "create_draft_post",
      title: "Human-Approved Draft",
      content: "<p>Verified draft body</p>",
    });
    expect(proposal.status).toBe("pending");

    // Unapproved execution must fail.
    const unapproved = await service.executeApprovedProposal(ref, proposal.id);
    expect(unapproved.result.ok).toBe(false);
    expect(callTool).not.toHaveBeenCalled();

    const approved = await service.approveProposal(
      ref,
      proposal.id,
      proposal.payloadHash,
    );
    expect(approved.status).toBe("approved");

    callTool.mockResolvedValueOnce({
      structuredContent: {
        contract_version: "1.1.0",
        replayed: false,
        post_id: 501,
        status: "draft",
        after_concurrency_token: "a".repeat(64),
        readback_verified: true,
        idempotency_key: proposal.idempotencyKey,
        receipt: {
          receipt_id: 77,
          blog_id: 1,
          idempotency_key: proposal.idempotencyKey,
          actor_user_id: 7,
          ability_slug: "openseo/create-draft-post",
          target_post_id: null,
          result_post_id: 501,
          payload_hash: "b".repeat(64),
          status: "succeeded",
          before_concurrency_token: null,
          after_concurrency_token: "a".repeat(64),
          error_code: null,
          receipt: null,
          created_at: "2027-01-02 10:00:00",
          completed_at: "2027-01-02 10:00:01",
        },
      },
    });

    const executed = await service.executeApprovedProposal(ref, proposal.id);
    expect(executed.result.ok).toBe(true);
    expect(executed.approval?.status).toBe("consumed");
    expect(executed.approval?.executionState).toBe("succeeded");
    expect(executed.approval?.remoteObjectId).toBe(501);
    expect(executed.approval?.verificationStatus).toBe("verified");
    expect(callTool).toHaveBeenCalledTimes(1);

    // Re-executing must NOT call remote transport again.
    const replay = await service.executeApprovedProposal(ref, proposal.id);
    expect(replay.result.ok).toBe(false);
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("handles post-dispatch timeout as outcome_unknown and reconciles via get-mutation-receipt without blind retry", async () => {
    const proposal = await service.proposeMutation(ref, {
      action: "create_draft_post",
      title: "Timeout Recovery Draft",
      content: "<p>Body</p>",
    });
    await service.approveProposal(ref, proposal.id, proposal.payloadHash);

    callTool.mockRejectedValueOnce(
      new ExternalMcpClientError("EXECUTION_UNCERTAIN"),
    );
    const failed = await service.executeApprovedProposal(ref, proposal.id);
    expect(failed.result).toEqual({
      ok: false,
      errorCode: "EXECUTION_UNCERTAIN",
    });
    expect(failed.approval?.executionState).toBe("outcome_unknown");

    // Reconcile resolves via receipt lookup to succeeded.
    callTool.mockResolvedValueOnce({
      structuredContent: {
        contract_version: "1.1.0",
        found: true,
        receipt: {
          receipt_id: 88,
          blog_id: 1,
          idempotency_key: proposal.idempotencyKey,
          actor_user_id: 7,
          ability_slug: "openseo/create-draft-post",
          target_post_id: null,
          result_post_id: 502,
          payload_hash: "c".repeat(64),
          status: "succeeded",
          before_concurrency_token: null,
          after_concurrency_token: "d".repeat(64),
          error_code: null,
          receipt: null,
          created_at: "2027-01-02 10:00:00",
          completed_at: "2027-01-02 10:00:02",
        },
      },
    });
    const reconciled = await service.reconcileProposal(ref, proposal.id);
    expect(reconciled.result.ok).toBe(true);
    expect(reconciled.approval?.executionState).toBe("succeeded");
    expect(reconciled.approval?.remoteObjectId).toBe(502);
    expect(reconciled.approval?.verificationStatus).toBe("verified");
  });

  it("classifies published posts as proposal_only and rejects approval/execution", async () => {
    const token = "e".repeat(64);
    callTool
      .mockResolvedValueOnce({
        structuredContent: {
          contract_version: "1.1.0",
          post_id: 42,
          post_type: "post",
          post_status: "publish",
          post_author: 1,
          post_modified_gmt: "2027-01-02 09:00:00",
          latest_revision_id: 9,
          builder: {
            post_id: 42,
            builder: "gutenberg",
            is_elementor_managed: false,
            safe_for_generic_content_edit: true,
          },
          content_sha256: token,
          taxonomies_sha256: token,
          seo_sha256: token,
          builder_sha256: token,
          concurrency_token: token,
          mutable_in_phase3: false,
          proposal_only: true,
        },
      })
      .mockResolvedValueOnce({
        structuredContent: {
          contract_version: "1.1.0",
          untrusted_fields: [],
          id: 42,
          post_type: "post",
          status: "publish",
          title: "Live Article",
          slug: "live-article",
          url: "https://site-a.example/live-article/",
          modified_gmt: "2027-01-02 09:00:00",
          date_gmt: "2027-01-01 09:00:00",
          author_display_name: "Admin",
          language_hint: "en",
          builder: {
            post_id: 42,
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
            content_format_notes: "",
          },
          is_elementor_managed: false,
          featured_media_id: null,
          has_password: false,
          excerpt: "",
          content_raw: "<p>Published</p>",
          truncated: false,
          headings: [],
          word_count: 1,
          taxonomies: { categories: [], tags: [], public_terms: [] },
          featured_media: null,
          revisions_summary: { count: 1, latest_modified_gmt: null },
        },
      })
      .mockResolvedValueOnce({
        structuredContent: {
          contract_version: "1.1.0",
          post_id: 42,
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
          content_format_notes: "",
        },
      });

    const proposal = await service.proposeMutation(ref, {
      action: "update_draft_content",
      post_id: 42,
      title: "Proposed Edit",
    });
    expect(proposal.status).toBe("proposal_only");
    expect(proposal.executionPolicy).toBe("published_proposal_only");
    await expect(
      service.approveProposal(ref, proposal.id, proposal.payloadHash),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("rejects Elementor-managed drafts for execution proposals", async () => {
    const token = "f".repeat(64);
    callTool
      .mockResolvedValueOnce({
        structuredContent: {
          contract_version: "1.1.0",
          post_id: 55,
          post_type: "page",
          post_status: "draft",
          post_author: 7,
          post_modified_gmt: "2027-01-02 09:00:00",
          latest_revision_id: 1,
          builder: {
            post_id: 55,
            builder: "elementor",
            is_elementor_managed: true,
            safe_for_generic_content_edit: false,
          },
          content_sha256: token,
          taxonomies_sha256: token,
          seo_sha256: token,
          builder_sha256: token,
          concurrency_token: token,
          mutable_in_phase3: false,
          proposal_only: false,
        },
      })
      .mockResolvedValueOnce({
        structuredContent: {
          contract_version: "1.1.0",
          untrusted_fields: [],
          id: 55,
          post_type: "page",
          status: "draft",
          title: "Elementor Draft",
          slug: "elementor-draft",
          url: "https://site-a.example/?page_id=55",
          modified_gmt: "2027-01-02 09:00:00",
          date_gmt: "2027-01-01 09:00:00",
          author_display_name: "Writer",
          language_hint: "en",
          builder: {
            post_id: 55,
            builder: "elementor",
            is_elementor_managed: true,
            elementor: {
              detected: true,
              edit_mode: "builder",
              version: "4.4.6",
              has_data: true,
              widget_count: 2,
              element_types: ["container", "widget"],
            },
            gutenberg: {
              has_blocks: false,
              block_count: 0,
              block_names: [],
              unknown_block_names: [],
            },
            safe_for_generic_content_edit: false,
            limitations: ["Elementor owns this layout."],
            content_format_notes: "",
          },
          is_elementor_managed: true,
          featured_media_id: null,
          has_password: false,
          excerpt: "",
          content_raw: "<p>Fallback</p>",
          truncated: false,
          headings: [],
          word_count: 1,
          taxonomies: { categories: [], tags: [], public_terms: [] },
          featured_media: null,
          revisions_summary: { count: 1, latest_modified_gmt: null },
        },
      })
      .mockResolvedValueOnce({
        structuredContent: {
          contract_version: "1.1.0",
          post_id: 55,
          builder: "elementor",
          is_elementor_managed: true,
          elementor: {
            detected: true,
            edit_mode: "builder",
            version: "4.4.6",
            has_data: true,
            widget_count: 2,
            element_types: ["container", "widget"],
          },
          gutenberg: {
            has_blocks: false,
            block_count: 0,
            block_names: [],
            unknown_block_names: [],
          },
          safe_for_generic_content_edit: false,
          limitations: ["Elementor owns this layout."],
          content_format_notes: "",
        },
      });

    await expect(
      service.proposeMutation(ref, {
        action: "update_draft_content",
        post_id: 55,
        title: "Break Elementor",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("flags canonical/robots changes as high risk, rejects tampered approvals, fails closed on egress outage, and reconciles missing receipts", async () => {
    const proposal = await service.proposeMutation(ref, {
      action: "create_draft_post",
      title: "High Impact Draft",
      content: "<p>SEO body</p>",
      seo_metadata: {
        seo_plugin: "wordpress-seo",
        patch: {
          canonical_url: {
            action: "set",
            value: "https://site-a.example/canonical/",
          },
          robots: { action: "set", value: ["noindex", "nofollow"] },
        },
      },
    });
    expect(proposal.riskLevel).toBe("high");
    expect(proposal.highImpactFlags).toEqual(
      expect.arrayContaining(["canonical_url", "robots"]),
    );

    // Payload tamper mismatch rejected.
    await expect(
      service.approveProposal(ref, proposal.id, "0".repeat(64)),
    ).rejects.toMatchObject({ code: "APPROVAL_STALE" });

    // Approve properly, then verify egress disabled fails closed with EGRESS_BLOCKED.
    await service.approveProposal(ref, proposal.id, proposal.payloadHash);
    const blockedExec = new SamExternalMcpExecutionService({
      repo: registry,
      approvals,
      snapshots,
      egressPolicy: { enabled: false, mode: "disabled" },
      transport: { callTool, listTools: vi.fn() },
    });
    const blocked = await blockedExec.invokeApprovedWrite({
      ...ref,
      approvalId: proposal.id,
      entryPoint: "direct_api",
    });
    expect(blocked).toEqual({ ok: false, errorCode: "EGRESS_BLOCKED" });
    expect(callTool).not.toHaveBeenCalled();

    // Dispatch with timeout -> outcome_unknown, then reconcile with found:false -> failed.
    callTool.mockRejectedValueOnce(new ExternalMcpClientError("TOOL_TIMEOUT"));
    const uncertain = await service.executeApprovedProposal(ref, proposal.id);
    expect(uncertain.approval?.executionState).toBe("outcome_unknown");

    callTool.mockResolvedValueOnce({
      structuredContent: {
        contract_version: "1.1.0",
        found: false,
        receipt: null,
      },
    });
    const rec = await service.reconcileProposal(ref, proposal.id);
    expect(rec.approval?.executionState).toBe("failed");
    expect(rec.approval?.verificationStatus).toBe("verified");
  });
});
