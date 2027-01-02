# SAM External MCP & WordPress Integration — Phase 0 Live Capability Matrix

**Date:** 2027-01-01  
**Environment:** Disposable local Docker harness (`wordpress:6.9.4-php8.3-apache`, `mariadb:11.4`, `mcp-adapter v0.7.4`, `webmastery-site-toolkit-for-mcp v3.2.2`).  
**Site A:** Yoast SEO `28.0` + Elementor `4.4.6` (`http://127.0.0.1:18081`).  
**Site B:** Rank Math `1.0.285` (`http://127.0.0.1:18082`).  
**Policy:** Strictly **READ-ONLY** calls executed during Phase 0. Zero writes or mutations performed.

Status values: `available`, `denied`, `missing`, `unsupported`, `unverified`.

---

## 1. Live Read Capability Results

| Capability                                     | Site A (`sam_seo_reader`)    | Site A (`editor`)                                 | Site B (`editor`)     | Method / Live Evidence                                                                                                                                                         |
| ---------------------------------------------- | ---------------------------- | ------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Connect to MCP Adapter transport               | `available`                  | `available`                                       | `available`           | `initialize` → `200`, `Mcp-Session-Id` issued                                                                                                                                  |
| List & search posts (`list-posts`)             | **`denied`**                 | `available`                                       | `available`           | Live Webmastery MCP returned EN & AR posts (IDs `6`, `7`, `8` on A; `4`, `5` on B)                                                                                             |
| Read English Gutenberg post (`get-post`)       | **`denied`**                 | `available`                                       | `available`           | Returned full Gutenberg block markup + slug + URL                                                                                                                              |
| Read Arabic RTL Gutenberg post (`get-post`)    | **`denied`**                 | `available`                                       | `available`           | Returned intact Arabic Unicode title (`دليل تحسين محركات البحث - Site A`), heading, and internal link                                                                          |
| Read Classic Editor post                       | **`denied`**                 | `available`                                       | `unverified`          | Included in Site A `list-posts` (`site-a-classic-editor-post`)                                                                                                                 |
| List & read pages (`list-pages`, `get-page`)   | **`denied`**                 | `available`                                       | `unverified`          | Returned Site A pages including Elementor page (`id: 10`)                                                                                                                      |
| Read content blocks (`list-content-blocks`)    | **`denied`**                 | `unverified` (schema mismatch in probe)           | `unverified`          | Returned `isError: true`, `invalid_input`: expects `$.content_id`, NOT `post_id` (proves schema-validated dispatch is mandatory)                                               |
| Read post revisions (`list-revisions`)         | **`denied`**                 | `available`                                       | `unverified`          | Returned `{ post_id: 6, type: "post", revisions: [] }`                                                                                                                         |
| Read eligible CPT (`seo_guide`)                | `unverified` via MCP         | `available` via REST (`/wp-json/wp/v2/seo_guide`) | N/A                   | REST returned HTTP `200` with `1` item                                                                                                                                         |
| Read categories & tags                         | `unverified` via MCP         | `available` via REST                              | `unverified`          | Site A REST returned `3` categories (incl. Arabic), `1` tag                                                                                                                    |
| Read media metadata & alt text (`list-media`)  | **`denied`**                 | `available`                                       | `unverified`          | Returned PNG mime type + `alt_text: "Site A SEO diagram alt text"`                                                                                                             |
| Post SEO analysis (`seo-analyze-post`)         | **`denied`**                 | `available`                                       | `available` (partial) | Site A read Yoast desc/focus kw + 2 internal links + `score: "3/6 checks passed"` + `untrusted_fields`. Site B returned empty Yoast/SEOPress fields (does NOT read Rank Math!) |
| Site SEO overview (`seo-site-overview`)        | **`denied`**                 | **`denied`**                                      | `unverified`          | Returned `forbidden: "Requires manage_options capability."`                                                                                                                    |
| Yoast SEO metadata (`get-yoast-metadata`)      | **`denied`**                 | `available`                                       | N/A                   | Returned `yoast_active: true`, title, meta desc, focus kw, canonical, OG title/desc, `raw_meta`, `untrusted_fields`                                                            |
| Yoast `generated_head`                         | `unsupported`                | **`unsupported`**                                 | N/A                   | Explicitly returned `code: "unsupported"`, `reason: "key_authorization_unavailable"`                                                                                           |
| Rank Math metadata (`get-rankmath-metadata`)   | N/A                          | N/A                                               | `available`           | Returned `rankmath_active: true`, title, meta desc, focus kw, canonical, `robots: ["index"]`, derived `robots_noindex..nosnippet`, OG title/desc, `untrusted_fields`           |
| Rank Math writes                               | N/A                          | N/A                                               | **`unsupported`**     | Verified in PHP source `class-post-meta.php:54` (_"Inspect-only: never writable"_)                                                                                             |
| Site info (`get-site-info`)                    | `unverified`                 | `available`                                       | `unverified`          | Returned blog name, `site_url`, `home_url`, `language: "en-US"`, active theme (`Twenty Twenty-Five`)                                                                           |
| Internal link inspection (`scan-broken-links`) | `unverified`                 | `available`                                       | `unverified`          | Returned `{ url: ".../site-a-arabic-seo-guide/", kind: "internal", status: "ok", anchor_text: "Arabic SEO Guide" }`                                                            |
| Elementor ownership detection                  | `denied` (REST edit context) | `available` via REST (`context=edit`)             | N/A                   | `_elementor_edit_mode: "builder"` detected on Site A page `id: 10`; **Webmastery MCP returned fallback `<p>Elementor fallback text.</p>` only with no builder flag**           |
| Elementor layout-safe mutations                | **`unsupported`**            | **`unsupported`**                                 | N/A                   | Must stay manual-recommendation-only                                                                                                                                           |
| AIOSEO / SEOPress / ACF                        | `unverified`                 | `unverified`                                      | `unverified`          | Not deployed in Phase 0 harness                                                                                                                                                |
| Live multisite (subdomain / subdirectory)      | `unverified`                 | `unverified`                                      | `unverified`          | Phase 0 used two isolated standalone WP sites with overlapping post IDs; full WP multisite network test remains a Phase 1/2 staging check                                      |

---

## 2. Editable vs. Read-Only Field Findings

| Field                                        | Yoast SEO `28.0` (Webmastery `3.2.2`)                                        | Rank Math `1.0.285` (Webmastery `3.2.2`) |
| -------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------- |
| SEO Title                                    | Read + allowlisted write (`update-post-meta`)                                | **Read-only**                            |
| Meta Description                             | Read + allowlisted write                                                     | **Read-only**                            |
| Focus Keyword                                | Read + allowlisted write                                                     | **Read-only**                            |
| Canonical URL                                | Read + allowlisted write (`url`)                                             | **Read-only**                            |
| Robots Directives                            | Read + allowlisted write (`boolean_string`)                                  | **Read-only** (`rank_math_robots` array) |
| Open Graph / Twitter                         | Read + allowlisted write                                                     | **Read-only**                            |
| Generated `<head>` / effective rendered tags | **`unsupported`** via ability                                                | **`unsupported`** via ability            |
| Structured Data (JSON-LD)                    | `schema_page_type` / `schema_article_type` only                              | **`missing`** in Webmastery read keys    |
| Elementor `_elementor_data`                  | **`unsupported`** — must never be written via generic `post_content` or meta | N/A                                      |

---

## 3. Key Architectural Takeaway

1. **Elementor blind spot:** Webmastery's `get-page` on Elementor page `10` returned plain fallback HTML with **no** builder indicator — without checking `_elementor_edit_mode`, SAM could mistakenly propose a generic `post_content` edit that corrupts an Elementor layout.
2. **Rank Math blind spot in `seo-analyze-post`:** `seo-analyze-post` checks Yoast and SEOPress only; on Rank Math sites, SAM must call `get-rankmath-metadata` explicitly.
3. **Read-only role mismatch:** `sam_seo_reader` sees all 101 discovered abilities but is denied every editorial and SEO read — reinforcing the Phase 0 Companion Plugin Decision (`sam-mcp-phase-0-companion-plugin-decision.md`).
