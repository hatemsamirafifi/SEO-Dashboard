import { z } from "zod";

const id = z.number().int().positive();
const filter = z.string().max(200);
const nonemptyFilter = filter.refine((value) => value.trim().length > 0);
const term = z.union([id, nonemptyFilter]);
const flag = z.boolean().optional();
const page = {
  page: z.number().int().min(1).max(1000).optional(),
  search: filter.optional(),
};
const contentPage = {
  ...page,
  per_page: z.number().int().min(1).max(50).optional(),
};

export const wpGetSiteIdentityInputSchema = z.strictObject({});
export const wpListContentInputSchema = z.strictObject({
  ...contentPage,
  post_type: nonemptyFilter.optional(),
  category: term.optional(),
  tag: term.optional(),
  modified_after: z.iso
    .datetime({ offset: true })
    .regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/)
    .optional(),
  status: z
    .array(z.enum(["publish", "private", "draft", "pending", "future"]))
    .min(1)
    .max(5)
    .optional(),
  include_excerpt: flag,
});
export const wpGetContentInputSchema = z.union([
  z.strictObject({ post_id: id }),
  z.strictObject({
    slug: nonemptyFilter,
    post_type: nonemptyFilter.optional(),
  }),
]);
export const wpListTaxonomiesInputSchema = z.strictObject({
  ...page,
  per_page: z.number().int().min(1).max(100).optional(),
  taxonomy: filter.optional(),
});
export const wpListMediaInputSchema = z.strictObject({
  ...contentPage,
  mime_type_prefix: filter
    .regex(/^(?:[a-z0-9.-]+(?:\/[a-z0-9.+-]*)?)?$/i)
    .optional(),
  missing_alt_only: flag,
});
export const wpGetMediaInputSchema = z.strictObject({ media_id: id });
export const wpGetSeoMetadataInputSchema = z.strictObject({
  post_id: id,
  verify_rendered_head: flag,
});
export const wpInspectInternalLinksInputSchema = z.strictObject({
  post_id: id,
  limit: z.number().int().min(1).max(200).optional(),
});
export const wpInspectBuilderInputSchema = z.strictObject({ post_id: id });
