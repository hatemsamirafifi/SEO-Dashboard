# WordPress SEO Write Compatibility Matrix (Phase 3)

**Scope:** Draft-only SEO metadata patching via `openseo/patch-draft-seo-metadata` and optional `seo_metadata` bundle during `openseo/create-draft-post` / `openseo/create-draft-page`.
**Source of truth:** `wordpress/openseo-wordpress-companion/includes/seo/class-{yoast,rankmath,seo-adapter-manager}-adapter.php`, `tests/fixtures/wordpress-mcp/artifacts/phase3-live-evidence.json`

## 1. Plugin Support Status

| SEO Plugin         | Tested Version | Status in Phase 3          | Notes                                                                                                                                                     |
| ------------------ | -------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Yoast SEO**      | `28.0`         | **Verified (live Site A)** | Allowlisted keys; numeric robots mapping (`noindex`: `1`/`2`, `nofollow`: `1`); `clean_post_cache` + `save_post`; Arabic + readback verified              |
| **Rank Math**      | `1.0.285`      | **Verified (live Site B)** | Allowlisted keys; array robots directives; `clean_post_cache` + `save_post`; `seo_title`, `meta_description`, `canonical_url`, `robots` readback verified |
| **SEOPress**       | Not tested     | Detection-only             | No metadata writes permitted in Phase 3                                                                                                                   |
| **All in One SEO** | Not tested     | Detection-only             | No metadata writes permitted in Phase 3                                                                                                                   |

## 2. Field-Level Write Matrix

| Logical Field             | Yoast SEO `28.0` Key                             | Rank Math `1.0.285` Key          | `set` / `clear` | High-Impact Flag | Live Phase 3 Readback                                       |
| ------------------------- | ------------------------------------------------ | -------------------------------- | --------------- | ---------------- | ----------------------------------------------------------- |
| `seo_title`               | `_yoast_wpseo_title`                             | `rank_math_title`                | Yes / Yes       | No               | Verified (Site A Arabic + Site B)                           |
| `meta_description`        | `_yoast_wpseo_metadesc`                          | `rank_math_description`          | Yes / Yes       | No               | Verified (`clear` on Site A + `set` on Site B)              |
| `focus_keyword`           | `_yoast_wpseo_focuskw`                           | `rank_math_focus_keyword`        | Yes / Yes       | No               | Unit-tested allowlist                                       |
| `canonical_url`           | `_yoast_wpseo_canonical`                         | `rank_math_canonical_url`        | Yes / Yes       | **Yes**          | Verified (Site A + Site B; `high_impact_changes` populated) |
| `robots`                  | `_yoast_wpseo_meta-robots-noindex` / `-nofollow` | `rank_math_robots`               | Yes / Yes       | **Yes**          | Verified (Site A `["noindex","nofollow"]` + Site B)         |
| `og_title`                | `_yoast_wpseo_opengraph-title`                   | `rank_math_facebook_title`       | Yes / Yes       | No               | Allowlisted (untested live)                                 |
| `og_description`          | `_yoast_wpseo_opengraph-description`             | `rank_math_facebook_description` | Yes / Yes       | No               | Allowlisted (untested live)                                 |
| `og_image`                | `_yoast_wpseo_opengraph-image`                   | `rank_math_facebook_image`       | Yes / Yes       | No               | Allowlisted (untested live)                                 |
| `twitter_title`           | `_yoast_wpseo_twitter-title`                     | `rank_math_twitter_title`        | Yes / Yes       | No               | Allowlisted (untested live)                                 |
| `twitter_description`     | `_yoast_wpseo_twitter-description`               | `rank_math_twitter_description`  | Yes / Yes       | No               | Allowlisted (untested live)                                 |
| `structured_data_summary` | Read-only                                        | Read-only                        | **No**          | N/A              | Explicitly excluded from writes                             |

## 3. Robots Directive Constraints

- **Yoast SEO `28.0`:** Accepts only `index`, `noindex`, `follow`, and `nofollow` via post meta. Supplying unsupported directives (e.g., `noarchive`, `nosnippet`) returns `WP_Error('openseo_unsupported_seo_field', ..., 400)`. Supplying both `index` and `noindex` returns `400 openseo_invalid_input`.
- **Rank Math `1.0.285`:** Accepts `index`, `noindex`, `follow`, `nofollow`, `noarchive`, `noimageindex`, `nosnippet`, `notranslate`, `none`, `all`. Rejects conflicting `index` + `noindex` (`400 openseo_invalid_input`).

## 4. Safety & Builder Boundaries

- Any unknown field key outside `Seo_Adapter_Manager::WRITABLE_FIELDS` is rejected by JSON Schema (`additionalProperties: false`), Zod (`z.strictObject`), and the PHP adapter.
- Unrelated SEO metadata fields on the draft remain untouched when patching a subset of fields.
- Published objects are never patched directly (`proposal_only` in OpenSEO; server-side rejection in WordPress).
- Elementor-managed objects cannot receive content/layout edits; `canonical_url` and `robots` changes are always surfaced as high-impact warnings in the approval UI.
- Note: live rendered HTML preview checks for Yoast/Rank Math indexable caches on public HTTPS staging remain a pre-production gate before Phase 4 publishing.
