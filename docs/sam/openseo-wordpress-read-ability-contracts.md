# OpenSEO WordPress Companion — Read Ability Contracts (`v1.0.0`)

**Date:** 2027-01-02  
**Server ID:** `openseo-read-v1`  
**REST Namespace / Route:** `openseo-mcp/v1/mcp`  
**Endpoints:** `/wp-json/openseo-mcp/v1/mcp` (pretty) · `/?rest_route=/openseo-mcp/v1/mcp` (plain)  
**Contract Version:** `1.0.0` (verified in TypeScript by `src/server/features/sam/wordpress/samWordPressContracts.ts`)

Every ability is registered with:

- `category: "openseo-read"`
- `meta.mcp: { public: true, type: "tool" }`
- `meta.annotations: { readonly: true, destructive: false, idempotent: true }`
- `meta.show_in_rest: false`
- `'contract_version' => '1.0.0'` in every success payload.
- Predictable `WP_Error` codes: `openseo_forbidden` (`401`/`403`), `openseo_not_found` (`404`), `openseo_invalid_input` (`400`), `openseo_unsupported`.

> WordPress MCP Adapter `McpNameSanitizer` replaces `/` with `-` on the wire.

---

## 1. Registered Read Abilities (9/9)

| #   | Ability Slug                     | MCP Tool Name                    | Key Inputs                                                                                                                                                                               | Key Outputs & Bounds                                                                                                                                                                                                                                                                                                                                                   |
| --- | -------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `openseo/get-site-identity`      | `openseo-get-site-identity`      | `{}`                                                                                                                                                                                     | `site_url`, `home_url`, `blog_id`, `is_multisite`, `is_subdirectory_install`, `wp_version`, `php_version`, `mcp_adapter_version`, `companion_version`, `locale`, `timezone`, `site_name`, `active_theme`, `detected_plugins[]`, `eligible_post_types[]`, `current_user_scopes`, `available_abilities[]`.                                                               |
| 2   | `openseo/list-content`           | `openseo-list-content`           | `post_type`, `page` (`1..1000`), `per_page` (`1..50`, default `20`), `search`, `category`, `tag`, `modified_after` (ISO-8601 w/ TZ), `status` (default `["publish"]`), `include_excerpt` | `page`, `per_page`, `total`, `total_pages`, `items[]` with `builder`, `is_elementor_managed`, `language_hint`, `has_password`. Non-publish statuses require `openseo_mcp_read_private`.                                                                                                                                                                                |
| 3   | `openseo/get-content`            | `openseo-get-content`            | `post_id` OR `slug` (+ optional `post_type`)                                                                                                                                             | Metadata, `content_raw` (truncated safely on UTF-8 boundary at `64 KiB` + `truncated: bool`), `headings[]`, UTF-8-aware EN/AR `word_count`, `taxonomies`, `featured_media`, `revisions_summary` (count + latest GMT only), full `builder` inspection.                                                                                                                  |
| 4   | `openseo/list-taxonomies`        | `openseo-list-taxonomies`        | `taxonomy`, `search`, `page`, `per_page` (`<=100`)                                                                                                                                       | Public `taxonomies[]` (`taxonomy`, `label`, `public`, `hierarchical`) and bounded `terms[]`.                                                                                                                                                                                                                                                                           |
| 5   | `openseo/list-media`             | `openseo-list-media`             | `page`, `per_page` (`<=50`), `search`, `mime_type_prefix`, `missing_alt_only`                                                                                                            | Permission-filtered `items[]` (`id`, `title`, `url`, `mime_type`, `alt_text`, `caption`, `width`, `height`, `filesize`, `parent_post_id`, `modified_gmt`).                                                                                                                                                                                                             |
| 6   | `openseo/get-media`              | `openseo-get-media`              | `media_id`                                                                                                                                                                               | Single attachment metadata + `used_as_featured_on[]` containing **only** readable post IDs.                                                                                                                                                                                                                                                                            |
| 7   | `openseo/get-seo-metadata`       | `openseo-get-seo-metadata`       | `post_id`, optional `verify_rendered_head`                                                                                                                                               | `active_seo_plugin`, `active_seo_version`, 11 normalized `fields` (`{ value, source: "explicit"                                                                                                                                                                                                                                                                        | "inherited" | "effective" | "unsupported", provenance, read_only: true }`), `effective_head_status`, `rendered_head_summary`, `unsupported_fields[]`, `untrusted_fields[]`, `warnings[]`. |
| 8   | `openseo/inspect-internal-links` | `openseo-inspect-internal-links` | `post_id`, optional `limit` (`1..200`, default `100`)                                                                                                                                    | Scans up to `512 KiB` stored HTML without `do_shortcode`. Returns `total_found`, `truncated`, `internal_count`, `external_count`, `suspicious_count`, `links[]` (`href`, `normalized_url`, `anchor_text`, `rel`, `kind`, `is_suspicious`, `target_post_id`, `target_status`). Withholds target post IDs for unreadable targets.                                        |
| 9   | `openseo/inspect-builder`        | `openseo-inspect-builder`        | `post_id`                                                                                                                                                                                | `builder` (`elementor`/`gutenberg`/`classic`/`unknown`), `is_elementor_managed`, bounded `elementor` summary (`detected`, `edit_mode`, `version`, `has_data`, `widget_count`, `element_types[]` — never raw `_elementor_data`), `gutenberg` (`has_blocks`, `block_count`, `block_names[]`, `unknown_block_names[]`), `safe_for_generic_content_edit`, `limitations[]`. |

---

## 2. Excluded Capabilities (By Design)

No generic SQL, arbitrary `get_post_meta`, filesystem access, plugin/theme/settings management, user management, `mcp-adapter/execute-ability`, `elementor/enable-elementor-abilities`, or write/draft/update/publish/delete abilities exist in `openseo-read-v1`.

---

## 3. Contract Compatibility & Validation

- TypeScript Zod contracts in `src/server/features/sam/wordpress/samWordPressContracts.ts` enforce major version `OPENSEO_WP_SUPPORTED_CONTRACT_MAJOR = 1`.
- All 9 live responses from WordPress `6.9.4` + `mcp-adapter 0.7.4` + `openseo-wordpress-companion 1.0.0` passed Zod validation in `samWordPressLiveGateway.integration.test.ts`.
