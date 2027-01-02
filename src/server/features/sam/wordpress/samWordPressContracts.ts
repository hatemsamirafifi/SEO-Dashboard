import { z } from "zod";
import {
  wordPressPluginKindSchema,
  wordPressPluginSupportSchema,
} from "@/shared/samExternalMcp";
import type { WordPressSiteSnapshotPublic } from "@/shared/samExternalMcp";

export * from "./samWordPressAbilities";
export * from "@/shared/samWordPressInputs";
export {
  buildWordPressMcpEndpointUrl,
  OPENSEO_WP_PLAIN_MCP_ROUTE,
  OPENSEO_WP_PRETTY_MCP_PATH,
} from "@/shared/samWordPressEndpoint";

export type WordPressSiteSnapshot = WordPressSiteSnapshotPublic & {
  connectionId: string;
};

const text = z.string();
const int = z.number().int();
const flag = z.boolean();
const texts = z.array(text);
const nullableText = text.nullable();
const nullableInt = int.nullable();
const core = { contract_version: text };
const untrusted = { untrusted_fields: texts };
const page = { page: int, per_page: int };
const builderType = z.enum(["elementor", "gutenberg", "classic", "unknown"]);

const builder = z.object({
  post_id: int,
  builder: builderType,
  is_elementor_managed: flag,
  elementor: z.object({
    detected: flag,
    edit_mode: nullableText,
    version: nullableText,
    has_data: flag,
    widget_count: nullableInt,
    element_types: texts,
  }),
  gutenberg: z.object({
    has_blocks: flag,
    block_count: int,
    block_names: texts,
    unknown_block_names: texts,
  }),
  safe_for_generic_content_edit: flag,
  limitations: texts,
  content_format_notes: text,
});

const post = z.object({
  id: int,
  post_type: text,
  status: text,
  title: text,
  slug: text,
  url: text,
  modified_gmt: text,
  date_gmt: text,
  author_display_name: text,
  language_hint: text,
  builder: builderType,
  is_elementor_managed: flag,
  featured_media_id: nullableInt,
  has_password: flag,
  excerpt: text.optional(),
});
const media = z.object({
  id: int,
  title: text,
  url: text,
  mime_type: text,
  alt_text: text,
  caption: text,
  width: nullableInt,
  height: nullableInt,
  filesize: nullableInt,
  parent_post_id: int,
  modified_gmt: text,
});
const terms = z.array(
  z.object({
    id: int,
    taxonomy: text,
    name: text,
    slug: text,
    parent_id: int,
  }),
);

export const wpSiteIdentitySchema = z.object({
  ...core,
  site_url: text,
  home_url: text,
  blog_id: int,
  is_multisite: flag,
  is_subdirectory_install: flag,
  wp_version: text,
  php_version: text,
  mcp_adapter_version: nullableText,
  companion_version: text,
  locale: text,
  timezone: text,
  site_name: text,
  active_theme: z.object({ stylesheet: text, name: text, version: text }),
  detected_plugins: z.array(
    z.object({
      plugin_slug: text,
      plugin_kind: wordPressPluginKindSchema,
      display_name: text,
      version: nullableText,
      active: flag,
      support_status: wordPressPluginSupportSchema,
    }),
  ),
  eligible_post_types: z.array(
    z.object({
      post_type: text,
      label: text,
      public: flag,
      readable: flag,
    }),
  ),
  current_user_scopes: z.object({
    read_public: flag,
    read_private: flag,
    create_draft: flag.optional().default(false),
    edit_draft: flag.optional().default(false),
    edit_draft_seo: flag.optional().default(false),
    edit_others_drafts: flag.optional().default(false),
  }),
  available_abilities: texts,
});
export type WordPressSiteIdentity = z.infer<typeof wpSiteIdentitySchema>;

export const wpListContentSchema = z.object({
  ...core,
  ...page,
  ...untrusted,
  items: z.array(post),
});
export const wpGetContentSchema = post.extend({
  ...core,
  ...untrusted,
  builder,
  excerpt: text,
  content_raw: text,
  truncated: flag,
  headings: z.array(z.object({ level: int, text })),
  word_count: int,
  taxonomies: z.object({ categories: terms, tags: terms, public_terms: terms }),
  featured_media: media.nullable(),
  revisions_summary: z.object({
    count: int,
    latest_modified_gmt: nullableText,
  }),
});
export const wpListTaxonomiesSchema = z.object({
  ...core,
  ...page,
  ...untrusted,
  taxonomy: nullableText,
  terms,
  taxonomies: z.array(
    z.object({ taxonomy: text, label: text, public: flag, hierarchical: flag }),
  ),
});
export const wpListMediaSchema = z.object({
  ...core,
  ...page,
  ...untrusted,
  items: z.array(media),
});
export const wpGetMediaSchema = media.extend({
  ...core,
  ...untrusted,
  used_as_featured_on: z.array(int),
});

const robots = texts.nullable();
const seoField = <T extends z.ZodType>(value: T) =>
  z.object({
    value,
    source: z.enum(["explicit", "inherited", "effective", "unsupported"]),
    provenance: text,
    read_only: z.literal(true),
  });
const seoText = seoField(nullableText);

export const wpGetSeoMetadataSchema = z.object({
  ...core,
  ...untrusted,
  post_id: int,
  active_seo_plugin: text,
  active_seo_version: nullableText,
  fields: z.object({
    seo_title: seoText,
    meta_description: seoText,
    canonical_url: seoText,
    robots: seoField(robots),
    focus_keyword: seoText,
    og_title: seoText,
    og_description: seoText,
    og_image: seoText,
    twitter_title: seoText,
    twitter_description: seoText,
    structured_data_summary: seoField(
      z
        .object({
          type: text,
          page_type: text,
          article_type: text,
        })
        .partial()
        .nullable(),
    ),
  }),
  effective_head_status: z.enum(["not_requested", "unsupported", "available"]),
  rendered_head_summary: z
    .object({
      title: nullableText,
      meta_description: nullableText,
      canonical: nullableText,
      robots,
    })
    .nullable(),
  unsupported_fields: texts,
  warnings: texts,
});
export const wpInspectInternalLinksSchema = z.object({
  ...core,
  ...untrusted,
  post_id: int,
  truncated: flag,
  total_found: int,
  internal_count: int,
  external_count: int,
  suspicious_count: int,
  links: z.array(
    z.object({
      href: text,
      normalized_url: nullableText,
      anchor_text: text,
      rel: text,
      kind: z.enum([
        "internal",
        "external",
        "anchor",
        "mailto",
        "tel",
        "suspicious",
        "invalid",
      ]),
      is_suspicious: flag,
      target_post_id: nullableInt,
      target_status: z.enum([
        "resolved_readable",
        "unresolved_or_not_found",
        "outside_read_scope",
        "not_checked",
      ]),
    }),
  ),
});
export const wpInspectBuilderSchema = builder.extend(core);

export function normalizeExternalMcpWordPressPayload(data: unknown): unknown {
  if (
    !data ||
    typeof data !== "object" ||
    ("isError" in data && data.isError === true)
  )
    return undefined;
  if ("structuredContent" in data && data.structuredContent !== undefined)
    return data.structuredContent;
  if (
    !("content" in data) ||
    !Array.isArray(data.content) ||
    data.content.length !== 1
  )
    return undefined;
  const item: unknown = data.content[0];
  if (
    !item ||
    typeof item !== "object" ||
    !("type" in item) ||
    item.type !== "text" ||
    !("text" in item) ||
    typeof item.text !== "string"
  )
    return undefined;
  try {
    const parsed: unknown = JSON.parse(item.text);
    return parsed;
  } catch {
    return undefined;
  }
}
