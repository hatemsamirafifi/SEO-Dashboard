import { z } from "zod";

export const wpSeoPluginSlugSchema = z.enum([
  "wordpress-seo",
  "seo-by-rank-math",
]);
export type WordPressSeoPluginSlug = z.infer<typeof wpSeoPluginSlugSchema>;

export const wpIdempotencyKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{16,128}$/, "Invalid idempotency key");

export const wpConcurrencyTokenSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, "Invalid concurrency token");

const wpSeoRobotsDirectiveSchema = z.enum([
  "index",
  "noindex",
  "follow",
  "nofollow",
  "noarchive",
  "noimageindex",
  "nosnippet",
  "notranslate",
  "none",
  "all",
]);

const wpSeoTextOpSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("set"),
    value: z.string().trim().min(1).max(2000),
  }),
  z.strictObject({
    action: z.literal("clear"),
    value: z.null().optional(),
  }),
]);

const wpSeoRobotsOpSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("set"),
    value: z.array(wpSeoRobotsDirectiveSchema).min(1).max(10),
  }),
  z.strictObject({
    action: z.literal("clear"),
    value: z.null().optional(),
  }),
]);

export const wpSeoPatchFieldsSchema = z
  .strictObject({
    seo_title: wpSeoTextOpSchema.optional(),
    meta_description: wpSeoTextOpSchema.optional(),
    focus_keyword: wpSeoTextOpSchema.optional(),
    canonical_url: wpSeoTextOpSchema.optional(),
    robots: wpSeoRobotsOpSchema.optional(),
    og_title: wpSeoTextOpSchema.optional(),
    og_description: wpSeoTextOpSchema.optional(),
    og_image: wpSeoTextOpSchema.optional(),
    twitter_title: wpSeoTextOpSchema.optional(),
    twitter_description: wpSeoTextOpSchema.optional(),
  })
  .refine((fields) => Object.keys(fields).length > 0, {
    message: "Provide at least one SEO field change.",
  });
export type WordPressSeoPatchFields = z.infer<typeof wpSeoPatchFieldsSchema>;

export const wpSeoBundleSchema = z.strictObject({
  seo_plugin: wpSeoPluginSlugSchema,
  patch: wpSeoPatchFieldsSchema,
});

export const wpCreateDraftPostInputSchema = z.strictObject({
  idempotency_key: wpIdempotencyKeySchema,
  title: z.string().trim().min(1).max(250),
  content: z.string().max(131_072),
  excerpt: z.string().max(8_192).optional(),
  slug: z.string().max(200).optional(),
  category_ids: z.array(z.number().int().min(1)).max(50).optional(),
  tag_ids: z.array(z.number().int().min(1)).max(50).optional(),
  featured_media_id: z.number().int().min(1).optional(),
  seo_metadata: wpSeoBundleSchema.optional(),
});

export const wpCreateDraftPageInputSchema = z.strictObject({
  idempotency_key: wpIdempotencyKeySchema,
  title: z.string().trim().min(1).max(250),
  content: z.string().max(131_072),
  excerpt: z.string().max(8_192).optional(),
  slug: z.string().max(200).optional(),
  parent_id: z.number().int().min(1).optional(),
  featured_media_id: z.number().int().min(1).optional(),
  seo_metadata: wpSeoBundleSchema.optional(),
});

export const wpGetDraftStateInputSchema = z.strictObject({
  post_id: z.number().int().min(1),
});

export const wpTargetedReplacementSchema = z.strictObject({
  find: z.string().min(1).max(4000),
  replace: z.string().max(4000),
});

export const wpUpdateDraftContentInputSchema = z.strictObject({
  idempotency_key: wpIdempotencyKeySchema,
  post_id: z.number().int().min(1),
  expected_concurrency_token: wpConcurrencyTokenSchema,
  title: z.string().trim().min(1).max(250).optional(),
  content: z.string().max(131_072).optional(),
  excerpt: z.string().max(8_192).optional(),
  slug: z.string().max(200).optional(),
  category_ids: z.array(z.number().int().min(1)).max(50).optional(),
  tag_ids: z.array(z.number().int().min(1)).max(50).optional(),
  featured_media_id: z.number().int().min(1).nullable().optional(),
  targeted_replacements: z
    .array(wpTargetedReplacementSchema)
    .max(20)
    .optional(),
});

export const wpPatchDraftSeoMetadataInputSchema = z.strictObject({
  idempotency_key: wpIdempotencyKeySchema,
  post_id: z.number().int().min(1),
  expected_concurrency_token: wpConcurrencyTokenSchema,
  seo_plugin: wpSeoPluginSlugSchema,
  patch: wpSeoPatchFieldsSchema,
});

export const wpInternalLinkOperationSchema = z.strictObject({
  op: z.enum(["add_link", "update_link", "remove_link"]),
  anchor_text: z.string().min(1).max(300),
  target_url: z.string().max(500).optional(),
  current_url: z.string().max(500).optional(),
  rel: z.string().max(100).optional(),
});

export const wpApplyDraftInternalLinksInputSchema = z.strictObject({
  idempotency_key: wpIdempotencyKeySchema,
  post_id: z.number().int().min(1),
  expected_concurrency_token: wpConcurrencyTokenSchema,
  operations: z.array(wpInternalLinkOperationSchema).min(1).max(20),
});

export const wpGetMutationReceiptInputSchema = z.strictObject({
  idempotency_key: wpIdempotencyKeySchema,
});

export const wpListMutationReceiptsInputSchema = z.strictObject({
  page: z.number().int().min(1).default(1),
  per_page: z.number().int().min(1).max(50).default(20),
});

export const wpApprovalStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
  "cancelled",
  "stale",
  "consumed",
  "proposal_only",
]);
export type WordPressApprovalStatus = z.infer<typeof wpApprovalStatusSchema>;

export const wpApprovalExecutionStateSchema = z.enum([
  "pending_approval",
  "approved",
  "dispatching",
  "succeeded",
  "failed",
  "outcome_unknown",
  "reconciling",
  "cancelled_before_dispatch",
  "proposal_only",
]);
export type WordPressApprovalExecutionState = z.infer<
  typeof wpApprovalExecutionStateSchema
>;

export const wpProposeMutationInputSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create_draft_post"),
    title: z.string().trim().min(1).max(250),
    content: z.string().max(131_072),
    excerpt: z.string().max(8_192).optional(),
    slug: z.string().max(200).optional(),
    category_ids: z.array(z.number().int().min(1)).max(50).optional(),
    tag_ids: z.array(z.number().int().min(1)).max(50).optional(),
    featured_media_id: z.number().int().min(1).optional(),
    seo_metadata: wpSeoBundleSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("create_draft_page"),
    title: z.string().trim().min(1).max(250),
    content: z.string().max(131_072),
    excerpt: z.string().max(8_192).optional(),
    slug: z.string().max(200).optional(),
    parent_id: z.number().int().min(1).optional(),
    featured_media_id: z.number().int().min(1).optional(),
    seo_metadata: wpSeoBundleSchema.optional(),
  }),
  z.strictObject({
    action: z.literal("update_draft_content"),
    post_id: z.number().int().min(1),
    title: z.string().trim().min(1).max(250).optional(),
    content: z.string().max(131_072).optional(),
    excerpt: z.string().max(8_192).optional(),
    slug: z.string().max(200).optional(),
    category_ids: z.array(z.number().int().min(1)).max(50).optional(),
    tag_ids: z.array(z.number().int().min(1)).max(50).optional(),
    featured_media_id: z.number().int().min(1).nullable().optional(),
    targeted_replacements: z
      .array(wpTargetedReplacementSchema)
      .max(20)
      .optional(),
  }),
  z.strictObject({
    action: z.literal("patch_draft_seo_metadata"),
    post_id: z.number().int().min(1),
    seo_plugin: wpSeoPluginSlugSchema,
    patch: wpSeoPatchFieldsSchema,
  }),
  z.strictObject({
    action: z.literal("apply_draft_internal_links"),
    post_id: z.number().int().min(1),
    operations: z.array(wpInternalLinkOperationSchema).min(1).max(20),
  }),
]);
export type WordPressProposeMutationInput = z.infer<
  typeof wpProposeMutationInputSchema
>;

export type WordPressApprovalDiffSummary = {
  summary: string;
  targetTitle: string | null;
  targetStatus: string | null;
  builder: string | null;
  isPublishedProposalOnly: boolean;
  beforeContentExcerpt: string | null;
  afterContentExcerpt: string | null;
  seoChanges: Array<{
    field: string;
    action: "set" | "clear";
    before: string | string[] | null;
    after: string | string[] | null;
    highImpact: boolean;
  }>;
  linkChanges: Array<{
    op: "add_link" | "update_link" | "remove_link";
    anchorText: string;
    currentUrl?: string;
    targetUrl?: string;
  }>;
  highImpactWarnings: string[];
};

export type WordPressPublicApproval = {
  id: string;
  connectionId: string;
  siteUrl: string;
  siteName: string | null;
  siteIdentityHash: string;
  remoteToolName: string;
  abilitySlug: string;
  targetObjectKind: "new_post" | "new_page" | "post" | "page";
  targetObjectId: number | null;
  payloadHash: string;
  baseConcurrencyToken: string | null;
  baseRevisionId: number | null;
  credentialVersion: number;
  catalogVersion: number;
  executionPolicy: "approval_required" | "published_proposal_only";
  riskLevel: "medium" | "high";
  highImpactFlags: string[];
  idempotencyKey: string;
  status: WordPressApprovalStatus;
  executionState: WordPressApprovalExecutionState;
  remoteObjectId: number | null;
  remoteReceiptId: number | null;
  afterConcurrencyToken: string | null;
  verificationStatus: "pending" | "verified" | "mismatch" | "unavailable";
  errorCode: string | null;
  decisionNote: string | null;
  diff: WordPressApprovalDiffSummary;
  expiresAt: string;
  decidedAt: string | null;
  claimedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
