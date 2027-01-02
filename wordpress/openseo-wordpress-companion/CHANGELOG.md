# Changelog

All notable changes to the OpenSEO WordPress Companion plugin are documented here.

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
