/* eslint-disable max-lines -- keeps WordPress draft proposal, approval, execution, and reconciliation orchestration together */
import { z } from "zod";
import {
  wpProposeMutationInputSchema,
  type WordPressApprovalDiffSummary,
  type WordPressProposeMutationInput,
  type WordPressPublicApproval,
} from "@/shared/samWordPressWriteInputs";
import {
  SamExternalMcpApprovalRepository,
  type SamMcpApprovalRow,
} from "../mcp/SamExternalMcpApprovalRepository";
import {
  SamExternalMcpExecutionService,
  type ExternalMcpEntryPoint,
} from "../mcp/SamExternalMcpExecutionService";
import {
  SamExternalMcpRepository,
  type ExternalMcpScope,
} from "../mcp/SamExternalMcpRepository";
import type { ExternalMcpServiceConnectionRef } from "../mcp/SamExternalMcpService";
import { ExternalMcpClientError } from "../mcp/samExternalMcpClient";
import { externalMcpWriteGrantMatches } from "../mcp/samExternalMcpConnectionAccess";
import { isOpenSeoWordPressMutatingTool } from "../mcp/samExternalMcpReadPolicy";
import { computeSchemaFingerprint } from "../mcp/samExternalMcpSchemaValidator";
import {
  OPENSEO_WP_WRITE_ABILITIES as writeAbilities,
  matchesWordPressReadAbility,
} from "./samWordPressAbilities";
import {
  SamWordPressAdapterService,
  WordPressAdapterError,
} from "./SamWordPressAdapterService";
import { SamWordPressRepository } from "./SamWordPressRepository";
import {
  normalizeExternalMcpWordPressPayload,
  wpGetContentSchema,
  wpGetSeoMetadataSchema,
  wpInspectBuilderSchema,
} from "./samWordPressContracts";
import {
  wpDraftStateSchema,
  wpWriteAbilityContracts,
} from "./samWordPressWriteContracts";

const APPROVAL_TTL_MS = 30 * 60 * 1000;
const HIGH_IMPACT_SEO_FIELDS = new Set(["canonical_url", "robots"]);

type Ref = ExternalMcpServiceConnectionRef;
type ProposalDraft = {
  targetObjectKind: "new_post" | "new_page" | "post" | "page";
  targetObjectId: number | null;
  baseConcurrencyToken: string | null;
  baseRevisionId: number | null;
  executionPolicy: "approval_required" | "published_proposal_only";
  status: "pending" | "proposal_only";
  executionState: "pending_approval" | "proposal_only";
  canonicalArgs: Record<string, unknown>;
  highImpactFlags: string[];
  diff: WordPressApprovalDiffSummary;
};

function excerptOf(text: string | null | undefined, max = 600): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function unwrapPayload(data: unknown): unknown {
  return normalizeExternalMcpWordPressPayload(data) ?? data;
}

function toPublicApproval(
  row: SamMcpApprovalRow,
  siteUrl: string,
  siteName: string | null,
): WordPressPublicApproval {
  const flagsParsed = z
    .array(z.string())
    .safeParse(JSON.parse(row.highImpactFlagsJson));
  return {
    id: row.id,
    connectionId: row.connectionId,
    siteUrl,
    siteName,
    siteIdentityHash: row.siteIdentityHash,
    remoteToolName: row.remoteToolName,
    abilitySlug: row.abilitySlug,
    targetObjectKind: row.targetObjectKind,
    targetObjectId: row.targetObjectId,
    payloadHash: row.payloadHash,
    baseConcurrencyToken: row.baseConcurrencyToken,
    baseRevisionId: row.baseRevisionId,
    credentialVersion: row.credentialVersion,
    catalogVersion: row.catalogVersion,
    executionPolicy: row.executionPolicy,
    riskLevel: row.riskLevel,
    highImpactFlags: flagsParsed.success ? flagsParsed.data : [],
    idempotencyKey: row.idempotencyKey,
    status: row.status,
    executionState: row.executionState,
    remoteObjectId: row.remoteObjectId,
    remoteReceiptId: row.remoteReceiptId,
    afterConcurrencyToken: row.afterConcurrencyToken,
    verificationStatus: row.verificationStatus,
    errorCode: row.errorCode,
    decisionNote: row.decisionNote,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- persisted exclusively by SamWordPressMutationService
    diff: JSON.parse(row.diffSummaryJson) as WordPressApprovalDiffSummary,
    expiresAt: row.expiresAt,
    decidedAt: row.decidedAt,
    claimedAt: row.claimedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function actionToAbility(action: WordPressProposeMutationInput["action"]) {
  switch (action) {
    case "create_draft_post":
      return writeAbilities.createDraftPost;
    case "create_draft_page":
      return writeAbilities.createDraftPage;
    case "update_draft_content":
      return writeAbilities.updateDraftContent;
    case "patch_draft_seo_metadata":
      return writeAbilities.patchDraftSeoMetadata;
    case "apply_draft_internal_links":
      return writeAbilities.applyDraftInternalLinks;
  }
}

function extractSeoChanges(
  patch: Record<
    string,
    { action: "set" | "clear"; value?: string | string[] | null } | undefined
  >,
  currentValues: Map<string, string | string[] | null>,
  label: string,
) {
  const seoChanges: WordPressApprovalDiffSummary["seoChanges"] = [];
  const highImpactFlags: string[] = [];
  const highImpactWarnings: string[] = [];
  for (const [field, op] of Object.entries(patch)) {
    if (!op) continue;
    const isHigh = HIGH_IMPACT_SEO_FIELDS.has(field);
    if (isHigh) {
      highImpactFlags.push(field);
      highImpactWarnings.push(
        `High-impact SEO field "${field}" will be modified on ${label}.`,
      );
    }
    seoChanges.push({
      field,
      action: op.action,
      before: currentValues.get(field) ?? null,
      after: op.action === "set" ? (op.value ?? null) : null,
      highImpact: isHigh,
    });
  }
  return { seoChanges, highImpactFlags, highImpactWarnings };
}

function buildCreateProposalDraft(
  input: Extract<
    WordPressProposeMutationInput,
    { action: "create_draft_post" | "create_draft_page" }
  >,
  idempotencyKey: string,
): ProposalDraft {
  const targetObjectKind =
    input.action === "create_draft_post" ? "new_post" : "new_page";
  const { action: _action, ...rest } = input;
  const seoInfo = input.seo_metadata
    ? extractSeoChanges(input.seo_metadata.patch, new Map(), "the new draft")
    : { seoChanges: [], highImpactFlags: [], highImpactWarnings: [] };
  return {
    targetObjectKind,
    targetObjectId: null,
    baseConcurrencyToken: null,
    baseRevisionId: null,
    executionPolicy: "approval_required",
    status: "pending",
    executionState: "pending_approval",
    canonicalArgs: { idempotency_key: idempotencyKey, ...rest },
    highImpactFlags: seoInfo.highImpactFlags,
    diff: {
      summary:
        input.action === "create_draft_post"
          ? `Create draft post: ${input.title}`
          : `Create draft page: ${input.title}`,
      targetTitle: input.title,
      targetStatus: "draft",
      builder: null,
      isPublishedProposalOnly: false,
      beforeContentExcerpt: null,
      afterContentExcerpt: excerptOf(input.content),
      seoChanges: seoInfo.seoChanges,
      linkChanges: [],
      highImpactWarnings: seoInfo.highImpactWarnings,
    },
  };
}

export class SamWordPressMutationService {
  private readonly registry: SamExternalMcpRepository;
  private readonly approvals: SamExternalMcpApprovalRepository;
  private readonly snapshots: SamWordPressRepository;
  private readonly adapter: SamWordPressAdapterService;
  private readonly execution: SamExternalMcpExecutionService;

  constructor(
    options: {
      registry?: SamExternalMcpRepository;
      approvals?: SamExternalMcpApprovalRepository;
      snapshots?: SamWordPressRepository;
      adapter?: SamWordPressAdapterService;
      execution?: SamExternalMcpExecutionService;
    } = {},
  ) {
    this.registry = options.registry ?? new SamExternalMcpRepository();
    this.approvals =
      options.approvals ?? new SamExternalMcpApprovalRepository();
    this.snapshots = options.snapshots ?? new SamWordPressRepository();
    this.execution =
      options.execution ??
      new SamExternalMcpExecutionService({
        repo: this.registry,
        approvals: this.approvals,
        snapshots: this.snapshots,
      });
    this.adapter =
      options.adapter ??
      new SamWordPressAdapterService({
        registry: this.registry,
        snapshots: this.snapshots,
        execution: this.execution,
      });
  }

  private async buildTargetProposalDraft(
    ref: Ref,
    input: Exclude<
      WordPressProposeMutationInput,
      { action: "create_draft_post" | "create_draft_page" }
    >,
    idempotencyKey: string,
  ): Promise<ProposalDraft> {
    // Run sequentially to respect maxConcurrentPerConnection (2) on a single WP site.
    const draftStateRes = await this.adapter.getDraftState(ref, {
      post_id: input.post_id,
    });
    const contentRes = await this.adapter.getContent(ref, {
      post_id: input.post_id,
    });
    const builderRes = await this.adapter.inspectBuilder(ref, {
      post_id: input.post_id,
    });
    const state = wpDraftStateSchema.parse(unwrapPayload(draftStateRes.data));
    const content = wpGetContentSchema.parse(unwrapPayload(contentRes.data));
    const builder = wpInspectBuilderSchema.parse(
      unwrapPayload(builderRes.data),
    );

    const targetObjectKind = state.post_type === "page" ? "page" : "post";
    const isDraft = state.post_status === "draft";
    const highImpactWarnings: string[] = [];

    if (!isDraft) {
      highImpactWarnings.push(
        `Object status is "${state.post_status}". Direct mutation is disabled in Phase 3; this record is proposal-only.`,
      );
    } else if (builder.is_elementor_managed) {
      throw new WordPressAdapterError(
        "PERMISSION_DENIED",
        "Elementor-managed drafts are protected from automated mutations in Phase 3.",
      );
    } else if (
      (input.action === "update_draft_content" ||
        input.action === "apply_draft_internal_links") &&
      !builder.safe_for_generic_content_edit
    ) {
      throw new WordPressAdapterError(
        "PERMISSION_DENIED",
        "This draft contains custom blocks, shortcodes, or unsupported structures and cannot be edited automatically.",
      );
    }

    const { action: _action, ...rest } = input;
    const canonicalArgs = {
      idempotency_key: idempotencyKey,
      expected_concurrency_token: state.concurrency_token,
      ...rest,
    };

    let afterContentExcerpt: string | null = null;
    let seoChanges: WordPressApprovalDiffSummary["seoChanges"] = [];
    let highImpactFlags: string[] = [];
    const linkChanges: WordPressApprovalDiffSummary["linkChanges"] = [];

    if (input.action === "update_draft_content") {
      afterContentExcerpt = excerptOf(
        input.content ??
          (input.targeted_replacements
            ? input.targeted_replacements.reduce(
                (acc, item) => acc.replace(item.find, item.replace),
                content.content_raw,
              )
            : content.content_raw),
      );
    } else if (input.action === "patch_draft_seo_metadata") {
      const seoRes = await this.adapter.getSeoMetadata(ref, {
        post_id: input.post_id,
      });
      const seo = wpGetSeoMetadataSchema.parse(unwrapPayload(seoRes.data));
      const currentValues = new Map<string, string | string[] | null>();
      for (const [k, v] of Object.entries(seo.fields)) {
        currentValues.set(
          k,
          typeof v.value === "string" || Array.isArray(v.value)
            ? v.value
            : null,
        );
      }
      const seoInfo = extractSeoChanges(
        input.patch,
        currentValues,
        `draft #${input.post_id}`,
      );
      seoChanges = seoInfo.seoChanges;
      highImpactFlags = seoInfo.highImpactFlags;
      highImpactWarnings.push(...seoInfo.highImpactWarnings);
    } else {
      for (const op of input.operations) {
        linkChanges.push({
          op: op.op,
          anchorText: op.anchor_text,
          currentUrl: op.current_url,
          targetUrl: op.target_url,
        });
      }
    }

    return {
      targetObjectKind,
      targetObjectId: input.post_id,
      baseConcurrencyToken: state.concurrency_token,
      baseRevisionId: state.latest_revision_id,
      executionPolicy: isDraft
        ? "approval_required"
        : "published_proposal_only",
      status: isDraft ? "pending" : "proposal_only",
      executionState: isDraft ? "pending_approval" : "proposal_only",
      canonicalArgs,
      highImpactFlags,
      diff: {
        summary: isDraft
          ? `${input.action.replaceAll("_", " ")} on draft #${input.post_id}`
          : `Proposal only for ${state.post_status} ${targetObjectKind} #${input.post_id}`,
        targetTitle: content.title,
        targetStatus: state.post_status,
        builder: builder.builder,
        isPublishedProposalOnly: !isDraft,
        beforeContentExcerpt: excerptOf(content.content_raw),
        afterContentExcerpt,
        seoChanges,
        linkChanges,
        highImpactWarnings,
      },
    };
  }

  async proposeMutation(
    ref: Ref,
    rawInput: WordPressProposeMutationInput,
    options: {
      entryPoint?: ExternalMcpEntryPoint;
      idempotencyKey?: string;
    } = {},
  ): Promise<WordPressPublicApproval> {
    const parsed = wpProposeMutationInputSchema.safeParse(rawInput);
    if (!parsed.success) throw new ExternalMcpClientError("INVALID_TOOL_INPUT");
    const input = parsed.data;

    await this.registry.assertAuthorizedScope(ref.scope, ref.actorUserId);
    const connection = await this.registry.getConnectionForScope(
      ref.scope,
      ref.connectionId,
    );
    if (!connection || connection.kind !== "wordpress") {
      throw new ExternalMcpClientError("PERMISSION_DENIED");
    }
    const snapshot = await this.snapshots.getSiteSnapshotForScope(
      ref.scope,
      ref.connectionId,
      ref.actorUserId,
    );
    if (!snapshot) {
      throw new WordPressAdapterError(
        "PERMISSION_DENIED",
        "Verify the WordPress site identity before creating draft proposals.",
      );
    }
    const activeCredential = await this.registry.getActiveCredential({
      ...ref,
      expectedConfigVersion: connection.configVersion,
    });
    if (!activeCredential) {
      throw new ExternalMcpClientError("AUTHENTICATION_FAILED");
    }

    const ability = actionToAbility(input.action);
    const [catalog, grants] = await Promise.all([
      this.registry.listCatalog(ref),
      this.registry.listActiveToolGrants(ref),
    ]);
    const tool = catalog.find(
      (item) =>
        matchesWordPressReadAbility(item, ability) &&
        isOpenSeoWordPressMutatingTool(item, connection),
    );
    const idempotencyKey =
      options.idempotencyKey ?? `wp_${crypto.randomUUID().replaceAll("-", "")}`;

    const draft =
      input.action === "create_draft_post" ||
      input.action === "create_draft_page"
        ? buildCreateProposalDraft(input, idempotencyKey)
        : await this.buildTargetProposalDraft(ref, input, idempotencyKey);

    if (
      draft.executionPolicy === "approval_required" &&
      (!tool ||
        connection.executionMode !== "approval_required" ||
        !grants.some((g) => externalMcpWriteGrantMatches(tool, g)))
    ) {
      throw new WordPressAdapterError(
        "PERMISSION_DENIED",
        "Enable Approval Mode on the WordPress write connection and grant this write ability with approval first.",
      );
    }

    const payloadHash = await computeSchemaFingerprint(draft.canonicalArgs);
    const now = new Date();
    const row = await this.approvals.createApproval({
      scope: ref.scope,
      connectionId: ref.connectionId,
      actorUserId: ref.actorUserId,
      now: now.toISOString(),
      approval: {
        id: crypto.randomUUID(),
        requestedByUserId: ref.actorUserId,
        approvedByUserId: null,
        siteIdentityHash: snapshot.site.siteIdentityHash,
        toolId: tool?.id ?? null,
        remoteToolName: tool?.remoteName ?? ability.toolName,
        abilitySlug: ability.slug,
        targetObjectKind: draft.targetObjectKind,
        targetObjectId: draft.targetObjectId,
        canonicalArgsJson: JSON.stringify(draft.canonicalArgs),
        payloadHash,
        diffSummaryJson: JSON.stringify(draft.diff),
        baseConcurrencyToken: draft.baseConcurrencyToken,
        baseRevisionId: draft.baseRevisionId,
        credentialVersion: activeCredential.version,
        catalogVersion: connection.catalogVersion,
        schemaFingerprint: tool?.schemaFingerprint ?? "proposal_only",
        executionPolicy: draft.executionPolicy,
        riskLevel: draft.highImpactFlags.length > 0 ? "high" : "medium",
        highImpactFlagsJson: JSON.stringify(draft.highImpactFlags),
        idempotencyKey,
        status: draft.status,
        executionState: draft.executionState,
        operationId: null,
        remoteObjectId: null,
        remoteReceiptId: null,
        afterConcurrencyToken: null,
        verificationStatus: "pending",
        errorCode: null,
        decisionNote: options.entryPoint
          ? `Proposed via ${options.entryPoint}`
          : null,
        expiresAt: new Date(now.getTime() + APPROVAL_TTL_MS).toISOString(),
        decidedAt: null,
        claimedAt: null,
        completedAt: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
    });
    return toPublicApproval(row, snapshot.site.siteUrl, snapshot.site.siteName);
  }

  async approveProposal(
    ref: Ref,
    approvalId: string,
    expectedPayloadHash: string,
    decisionNote?: string,
  ): Promise<WordPressPublicApproval> {
    const existing = await this.approvals.getApprovalForScope(
      ref.scope,
      ref.connectionId,
      approvalId,
    );
    if (!existing) throw new ExternalMcpClientError("PERMISSION_DENIED");
    if (existing.executionPolicy === "published_proposal_only") {
      throw new WordPressAdapterError(
        "PERMISSION_DENIED",
        "Published content proposals cannot be approved for execution in Phase 3.",
      );
    }
    const updated = await this.approvals.approvePending({
      scope: ref.scope,
      connectionId: ref.connectionId,
      approvalId,
      actorUserId: ref.actorUserId,
      expectedPayloadHash,
      decisionNote,
      now: new Date().toISOString(),
    });
    if (!updated) {
      throw new WordPressAdapterError(
        "APPROVAL_STALE",
        "This approval is expired, already decided, or no longer matches the reviewed payload.",
      );
    }
    return this.formatApproval(ref, updated);
  }

  async rejectProposal(
    ref: Ref,
    approvalId: string,
    decisionNote?: string,
  ): Promise<WordPressPublicApproval> {
    const updated = await this.approvals.rejectOrCancel({
      scope: ref.scope,
      connectionId: ref.connectionId,
      approvalId,
      actorUserId: ref.actorUserId,
      targetStatus: "rejected",
      decisionNote,
      now: new Date().toISOString(),
    });
    if (!updated) throw new ExternalMcpClientError("APPROVAL_STALE");
    return this.formatApproval(ref, updated);
  }

  async cancelProposal(
    ref: Ref,
    approvalId: string,
    decisionNote?: string,
  ): Promise<WordPressPublicApproval> {
    const updated = await this.approvals.rejectOrCancel({
      scope: ref.scope,
      connectionId: ref.connectionId,
      approvalId,
      actorUserId: ref.actorUserId,
      targetStatus: "cancelled",
      decisionNote,
      now: new Date().toISOString(),
    });
    if (!updated) throw new ExternalMcpClientError("APPROVAL_STALE");
    return this.formatApproval(ref, updated);
  }

  async executeApprovedProposal(
    ref: Ref,
    approvalId: string,
    signal?: AbortSignal,
  ) {
    const result = await this.execution.invokeApprovedWrite({
      ...ref,
      approvalId,
      entryPoint: "direct_api",
      signal,
    });
    const updated = await this.approvals.getApprovalForScope(
      ref.scope,
      ref.connectionId,
      approvalId,
    );
    return {
      result,
      approval: updated ? await this.formatApproval(ref, updated) : null,
    };
  }

  async reconcileProposal(ref: Ref, approvalId: string, signal?: AbortSignal) {
    const result = await this.execution.reconcileWriteOperation({
      ...ref,
      approvalId,
      signal,
    });
    const updated = await this.approvals.getApprovalForScope(
      ref.scope,
      ref.connectionId,
      approvalId,
    );
    return {
      result,
      approval: updated ? await this.formatApproval(ref, updated) : null,
    };
  }

  async listProposals(ref: Ref): Promise<WordPressPublicApproval[]> {
    const [rows, snapshot] = await Promise.all([
      this.approvals.listApprovalsForConnection(
        ref.scope,
        ref.connectionId,
        ref.actorUserId,
      ),
      this.snapshots.getSiteSnapshotForScope(
        ref.scope,
        ref.connectionId,
        ref.actorUserId,
      ),
    ]);
    const siteUrl = snapshot?.site.siteUrl ?? "";
    const siteName = snapshot?.site.siteName ?? null;
    return rows.map((row) => toPublicApproval(row, siteUrl, siteName));
  }

  async listProposalsForScope(input: {
    scope: ExternalMcpScope;
    actorUserId: string;
    connectionId?: string;
    status?: WordPressPublicApproval["status"];
    limit?: number;
  }): Promise<Array<WordPressPublicApproval & { connectionName: string }>> {
    const connections = input.scope.projectId
      ? await this.registry.listConnectionsForProject(
          input.scope.organizationId,
          input.scope.projectId,
        )
      : await this.registry.listConnectionsForStandaloneOwner(
          input.scope.organizationId,
          input.scope.ownerUserId ?? input.actorUserId,
        );
    const names = new Map(connections.map((c) => [c.id, c.name]));
    const rows = await this.approvals.listApprovalsForScope({
      scope: input.scope,
      actorUserId: input.actorUserId,
      connectionId: input.connectionId,
      status: input.status,
      limit: input.limit,
    });
    const siteMap = new Map<
      string,
      { siteUrl: string; siteName: string | null }
    >();
    const uniqueConnectionIds = [...new Set(rows.map((r) => r.connectionId))];
    await Promise.all(
      uniqueConnectionIds.map(async (connectionId) => {
        const snapshot = await this.snapshots.getSiteSnapshotForScope(
          input.scope,
          connectionId,
          input.actorUserId,
        );
        siteMap.set(connectionId, {
          siteUrl: snapshot?.site.siteUrl ?? "",
          siteName: snapshot?.site.siteName ?? null,
        });
      }),
    );
    return rows.map((row) => {
      const site = siteMap.get(row.connectionId);
      return {
        ...toPublicApproval(row, site?.siteUrl ?? "", site?.siteName ?? null),
        connectionName: names.get(row.connectionId) ?? "Unknown",
      };
    });
  }

  private async formatApproval(ref: Ref, row: SamMcpApprovalRow) {
    const snapshot = await this.snapshots.getSiteSnapshotForScope(
      ref.scope,
      ref.connectionId,
      ref.actorUserId,
    );
    return toPublicApproval(
      row,
      snapshot?.site.siteUrl ?? "",
      snapshot?.site.siteName ?? null,
    );
  }
}

export const _wpWriteContractSchemas = z.object({
  createDraftPost: wpWriteAbilityContracts.createDraftPost.output,
});
