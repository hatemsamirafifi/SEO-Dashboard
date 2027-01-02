# SAM WordPress SEO & Builder Compatibility Matrix (Phase 2)

**Date:** 2027-01-02  
**Live Tested Stack:** WordPress `6.9.4`, PHP `8.3.31` (with `DOMDocument`), MCP Adapter `0.7.4`, OpenSEO Companion `1.0.0`.

---

## 1. SEO Plugin Adapters

| Plugin             | Slug                  | Version Tested                 | Support Status                       | Read Fields                                                                                                                                                                    | Provenance                                | Write Support       |
| ------------------ | --------------------- | ------------------------------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------- | ------------------- |
| **Yoast SEO**      | `wordpress-seo`       | `28.0` (Site A)                | **`supported_read`** (live verified) | `seo_title`, `meta_description`, `focus_keyword`, `canonical_url`, `robots`, `og_*`, `twitter_*`, `structured_data_summary` (page/article type)                                | `explicit` / `inherited` / `unsupported`  | **None in Phase 2** |
| **Rank Math**      | `seo-by-rank-math`    | `1.0.285` (Site B)             | **`supported_read`** (live verified) | `seo_title`, `meta_description`, `focus_keyword`, `canonical_url`, `robots` (array normalized), `og_*` (`facebook_*`), `twitter_*`, `structured_data_summary` (`rich_snippet`) | `explicit` / `inherited` / `unsupported`  | **None in Phase 2** |
| **SEOPress**       | `wp-seopress`         | Unit-tested constant detection | **`detection_only`**                 | Core fallback (`wp_posts.post_title`)                                                                                                                                          | `inherited` / `unsupported`               | None                |
| **All in One SEO** | `all-in-one-seo-pack` | Unit-tested constant detection | **`detection_only`**                 | Core fallback (`wp_posts.post_title`)                                                                                                                                          | `inherited` / `unsupported`               | None                |
| **No SEO Plugin**  | `wordpress_core`      | Unit-tested                    | Core fallback                        | `wp_posts.post_title`; optional local `wp_get_document_title` when matching singular query                                                                                     | `inherited` / `effective` / `unsupported` | None                |

- **Precedence:** If both Yoast and Rank Math are active, Yoast takes precedence and a warning is emitted.
- **No arbitrary meta keys:** Both adapters read strictly hardcoded allowlists (`Yoast_Adapter`, `RankMath_Adapter`).
- **Rendered HTML check:** Live Site A Yoast title/description verified in fetched HTML; live Site B Rank Math `<title>` verified in fetched HTML.
- **Arabic / RTL UTF-8:** Live Arabic post titles, Arabic Yoast title/description, Arabic taxonomy term (`أدلة السيو`), and Arabic internal-link anchor (`الدليل الإنجليزي`) preserved intact without mojibake.

---

## 2. Page Builder & Editor Compatibility

| Editor / Builder              | Detection Method                                                                             | Live Tested                       | `safe_for_generic_content_edit`                             | Behavior                                                                                                                                                                    |
| ----------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Elementor** (`4.4.6`)       | `_elementor_edit_mode === 'builder'` OR non-empty `_elementor_data` (survives deactivation!) | **YES** (Site A page `id: 10`)    | **`false`**                                                 | Returns bounded element/widget summary without dumping raw `_elementor_data` JSON. Manual optimization recommendations only; zero Elementor admin/enablement tools exposed. |
| **Gutenberg**                 | `has_blocks` / `parse_blocks` (with regex fallback)                                          | **YES** (Sites A & B EN/AR posts) | Core blocks only (`false` if custom/unknown blocks present) | Preserves block markup and reports `unknown_block_names[]` without stripping or mutating blocks.                                                                            |
| **Classic Editor**            | Non-Elementor, no block markers, no shortcode-like syntax                                    | **YES** (Site A post `id: 8`)     | `true` (informational only — Phase 2 has zero writes)       | Reads stored HTML, headings, and internal links without calling `do_shortcode`.                                                                                             |
| **Unknown / Shortcode-heavy** | Unclosed/malformed blocks, unknown `_elementor_edit_mode`, shortcode-like markup             | Unit-tested                       | **`false`**                                                 | Flags manual review required under `limitations[]`.                                                                                                                         |

---

## 3. Environment & Installation Compatibility

| Target                                                | Status                                                                                                         | Evidence                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| WordPress `6.9.4` + PHP `8.3.31`                      | **Verified live**                                                                                              | Sites A & B, `DOMDocument=YES`, `68/68` PHP tests inside `wordpress:cli-php8.3`.                             |
| PHP `8.0+` floor                                      | Compatible syntax                                                                                              | `declare(strict_types=1);` + PHP 8.0-compatible typing/syntax (`php -l` clean).                              |
| Pretty permalinks (`/wp-json/openseo-mcp/v1/mcp`)     | **Verified live**                                                                                              | Site A & Site B through pinned gateway.                                                                      |
| Plain permalinks (`/?rest_route=/openseo-mcp/v1/mcp`) | **Verified live**                                                                                              | Site A through pinned gateway (`site_url` matched).                                                          |
| Subdirectory installs                                 | **Verified** (endpoint builder + PHP identity flag + unit tests)                                               | `buildWordPressMcpEndpointUrl("https://example.com/blog", ...)` + `is_subdirectory_install`.                 |
| Multisite                                             | Unit-tested (PHP `is_multisite` + `is_user_member_of_blog` + super-admin explicit grants + network activation) | Live multisite network remains recommended before production rollout.                                        |
| Custom Post Types                                     | **Verified live**                                                                                              | Site A `seo_guide` CPT (`id: 11`) listed in `eligible_post_types` and read via `openseo/get-content`.        |
| Standalone without Webmastery                         | **Verified live**                                                                                              | Site A responded HTTP `200` on `openseo-mcp/v1/mcp` after `webmastery-site-toolkit-for-mcp` was deactivated. |
