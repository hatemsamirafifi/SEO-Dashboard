import { z } from "zod";
import {
  wpApplyDraftInternalLinksInputSchema,
  wpCreateDraftPageInputSchema,
  wpCreateDraftPostInputSchema,
  wpGetDraftStateInputSchema,
  wpGetMutationReceiptInputSchema,
  wpListMutationReceiptsInputSchema,
  wpPatchDraftSeoMetadataInputSchema,
  wpUpdateDraftContentInputSchema,
} from "@/shared/samWordPressWriteInputs";
import { OPENSEO_WP_WRITE_ABILITIES as abilities } from "./samWordPressAbilities";

export * from "@/shared/samWordPressWriteInputs";

const text = z.string();
const int = z.number().int();
const flag = z.boolean();
const nullableText = text.nullable();
const nullableInt = int.nullable();

export const wpReceiptSchema = z.object({
  receipt_id: int,
  blog_id: int,
  idempotency_key: text,
  actor_user_id: int,
  ability_slug: text,
  target_post_id: nullableInt,
  result_post_id: nullableInt,
  payload_hash: text,
  status: z.enum(["in_progress", "succeeded", "failed"]),
  before_concurrency_token: nullableText,
  after_concurrency_token: nullableText,
  error_code: nullableText,
  receipt: z.record(z.string(), z.unknown()).nullable(),
  created_at: text,
  completed_at: nullableText,
});

export const wpDraftStateSchema = z.object({
  contract_version: text,
  post_id: int,
  post_type: text,
  post_status: text,
  post_author: int,
  post_modified_gmt: text,
  latest_revision_id: nullableInt,
  builder: z.object({
    post_id: int,
    builder: z.enum(["elementor", "gutenberg", "classic", "unknown"]),
    is_elementor_managed: flag,
    safe_for_generic_content_edit: flag,
  }),
  content_sha256: text,
  taxonomies_sha256: text,
  seo_sha256: text,
  builder_sha256: text,
  concurrency_token: text,
  mutable_in_phase3: flag,
  proposal_only: flag,
});

export const wpDraftMutationOutputSchema = z.object({
  contract_version: text,
  replayed: flag,
  post_id: int,
  status: text,
  before_concurrency_token: nullableText.optional(),
  after_concurrency_token: nullableText,
  readback_verified: flag,
  idempotency_key: text,
  receipt: wpReceiptSchema.nullable().optional(),
});

export const wpGetMutationReceiptOutputSchema = z.object({
  contract_version: text,
  found: flag,
  receipt: wpReceiptSchema.nullable(),
});

export const wpListMutationReceiptsOutputSchema = z.object({
  contract_version: text,
  page: int,
  per_page: int,
  items: z.array(wpReceiptSchema),
});

export const wpWriteAbilityContracts = {
  createDraftPost: {
    ability: abilities.createDraftPost,
    input: wpCreateDraftPostInputSchema,
    output: wpDraftMutationOutputSchema,
  },
  createDraftPage: {
    ability: abilities.createDraftPage,
    input: wpCreateDraftPageInputSchema,
    output: wpDraftMutationOutputSchema,
  },
  getDraftState: {
    ability: abilities.getDraftState,
    input: wpGetDraftStateInputSchema,
    output: wpDraftStateSchema,
  },
  updateDraftContent: {
    ability: abilities.updateDraftContent,
    input: wpUpdateDraftContentInputSchema,
    output: wpDraftMutationOutputSchema,
  },
  patchDraftSeoMetadata: {
    ability: abilities.patchDraftSeoMetadata,
    input: wpPatchDraftSeoMetadataInputSchema,
    output: wpDraftMutationOutputSchema,
  },
  applyDraftInternalLinks: {
    ability: abilities.applyDraftInternalLinks,
    input: wpApplyDraftInternalLinksInputSchema,
    output: wpDraftMutationOutputSchema,
  },
  getMutationReceipt: {
    ability: abilities.getMutationReceipt,
    input: wpGetMutationReceiptInputSchema,
    output: wpGetMutationReceiptOutputSchema,
  },
  listMutationReceipts: {
    ability: abilities.listMutationReceipts,
    input: wpListMutationReceiptsInputSchema,
    output: wpListMutationReceiptsOutputSchema,
  },
} as const;
