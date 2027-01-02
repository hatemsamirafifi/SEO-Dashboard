# Changelog

All notable changes to the OpenSEO WordPress Companion plugin are documented here.

## [1.1.1] - 2027-01-02

### Security & Concurrency

- Upgraded draft mutation concurrency in `Concurrency::with_atomic_post_transaction()` to combine MySQL `GET_LOCK`, InnoDB engine verification (fail-closed `openseo_non_transactional_storage`), explicit `START TRANSACTION` with `SELECT ... FOR UPDATE` row/gap locks across `posts`, `postmeta`, and `term_relationships`, post-lock cache flushing, native WordPress `_edit_lock` detection (`openseo_editor_lock_active`), post-write invariant re-check before `COMMIT`, and deferred post-commit `save_post` dispatch.
- Added `native_editor_lock_active` to `openseo/get-draft-state` responses.

## [1.1.0] - 2027-01-02

### Added

- Separate approval-controlled draft-write MCP server `openseo-write-v1` mounted on `openseo-mcp/v1/write` (`/wp-json/openseo-mcp/v1/write` and `/?rest_route=/openseo-mcp/v1/write`), keeping `openseo-read-v1` (`openseo-mcp/v1/mcp`) strictly read-only.
- Dedicated least-privilege `openseo_draft_writer` role holding only `read`, `openseo_mcp_read`, `openseo_mcp_create_draft`, `openseo_mcp_edit_draft`, and `openseo_mcp_edit_draft_seo` (zero `edit_posts`, `edit_pages`, `publish_*`, `delete_*`, `unfiltered_html`, or `manage_options`).
- Durable idempotency receipt table (`{$wpdb->prefix}openseo_mcp_receipts`) created on activation/upgrade and dropped cleanly on uninstall.
- Deterministic SHA-256 concurrency token (`Concurrency::snapshot`) covering content, status, author, taxonomies, featured media, SEO overrides, and builder ownership, paired with per-post MySQL `GET_LOCK` advisory locking.
- Eight versioned (`1.1.0`) draft-write, concurrency, and receipt abilities under `openseo/*`:
  - `openseo/create-draft-post`
  - `openseo/create-draft-page`
  - `openseo/get-draft-state`
  - `openseo/update-draft-content`
  - `openseo/patch-draft-seo-metadata`
  - `openseo/apply-draft-internal-links`
  - `openseo/get-mutation-receipt`
  - `openseo/list-mutation-receipts`
- Allowlisted draft-only SEO metadata write+readback support for Yoast SEO and Rank Math (`seo_title`, `meta_description`, `focus_keyword`, `canonical_url`, `robots`, `og_*`, `twitter_*`), flagging `canonical_url` and `robots` as `high_impact_changes`.
- Mandatory server-side Elementor and unsupported-builder mutation guard (`openseo_elementor_protected` / `openseo_builder_protected`, HTTP `409`).
- Additive `current_user_scopes` booleans on `openseo/get-site-identity` (`create_draft`, `edit_draft`, `edit_draft_seo`, `edit_others_drafts`).

### Security & Compatibility

- Upgrading from `1.0.0` never grants write capabilities to `openseo_seo_reader` or existing accounts.
- Server forces `post_status = 'draft'` unconditionally and rejects publishing, scheduling, published-content edits, deletion, and forbidden arguments.

## [1.0.0] - 2027-01-01

### Added

- Initial Phase 2 read-only companion plugin release (`GPL-2.0-or-later`).
- Dedicated `openseo_seo_reader` WordPress role holding strictly `read` and `openseo_mcp_read` (no editorial write, upload, publish, delete, or administrative capabilities).
- Optional `openseo_mcp_read_private` capability (not granted by default) gating private, draft, pending, future, and password-protected content.
- Multisite site-membership enforcement and explicit grant enforcement even for network super admins.
- Dedicated MCP server `openseo-read-v1` mounted on `openseo-mcp/v1/mcp` (supporting both pretty permalinks `/wp-json/openseo-mcp/v1/mcp` and plain permalinks `/?rest_route=/openseo-mcp/v1/mcp`) using the official unmodified WordPress MCP Adapter (`0.7.4+`).
- Nine versioned (`1.0.0`), bounded, read-only abilities under `openseo/*`:
  - `openseo/get-site-identity`
  - `openseo/list-content`
  - `openseo/get-content`
  - `openseo/list-taxonomies`
  - `openseo/list-media`
  - `openseo/get-media`
  - `openseo/get-seo-metadata`
  - `openseo/inspect-internal-links`
  - `openseo/inspect-builder`
- Read-only SEO plugin adapters with field provenance for Yoast SEO and Rank Math, plus detection-only reporting for All in One SEO and SEOPress.
- Verified Elementor ownership detection (`_elementor_edit_mode`, bounded `_elementor_data` summary without dumping raw JSON) and Gutenberg custom-block preservation.
- Bounded stored-HTML link inspection (`DOMDocument` with safe fallback) without calling `do_shortcode`, preserving Arabic/RTL UTF-8 anchor text and withholding unreadable target post IDs.
- Clean activation, deactivation (preserves assignments), and uninstall (removes role and OpenSEO capabilities while preserving site content).

### Security & Compatibility

- Requires WordPress `6.9+`, PHP `8.0+`, and WordPress MCP Adapter `0.7.4+`.
- Zero write, draft, update, publish, delete, SQL, filesystem, shortcode execution, or outbound HTTP calls.
- Zero dependency on Webmastery Site Toolkit, external accounts, or paid services.
