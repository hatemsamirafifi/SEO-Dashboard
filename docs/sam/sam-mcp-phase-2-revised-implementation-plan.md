# SAM External MCP & WordPress Integration — Revised Phase 2 & Phase 3 Implementation Plan

**Status:** Planning Specification Only — **NOT APPROVED FOR IMPLEMENTATION**  
**Prerequisite:** Formal user approval of Phase 1 (`sam-mcp-phase-1-final-acceptance-report.md`) and outbound egress gateway decision.

Based on Phase 0's verified upstream findings (`webmastery v3.2.2` requires `edit_posts`/`edit_pages`/`edit_post` for editorial/SEO reads and lacks revision preconditions, idempotency keys, draft-only enforcement, Rank Math writes, and Elementor ownership flags) and Phase 1's completed universal MCP foundation, Phase 2 and Phase 3 are revised to include a **minimal GPL-2.0-or-later OpenSEO WordPress Companion Plugin** built on the official WordPress Abilities API and MCP Adapter (**without forking MCP Adapter**).

---

## 1. Phase 2 — WordPress Read-Only Integration & Onboarding (Revised)

### 2A. OpenSEO WordPress Companion Plugin — Read-Only Scope (`openseo-wp-mcp-companion`, GPL-2.0-or-later)

- Registers **explicit read-only WordPress abilities** under `openseo/*` exposed via the official unmodified WordPress MCP Adapter (`v0.7.4+`).
- **No editorial write capabilities required:** Dedicated read-only WordPress role (`openseo_mcp_reader`) grants only `read` + `openseo_mcp_read` (no `edit_posts`, `edit_pages`, `upload_files`, or admin caps).
- Minimum read abilities:
  - `openseo/get-site-identity` (site URL, blog ID, WP/PHP versions, active theme, timezone, multisite flag, active SEO plugins & versions, Elementor/builder presence)
  - `openseo/list-content` (posts, pages, eligible public CPTs; supports EN/AR, status, pagination, modified-since)
  - `openseo/get-content` (content, slug, author, taxonomy terms, featured media, revision/modified token, **builder ownership flags** inspecting `_elementor_edit_mode` / `_elementor_data` presence, Gutenberg vs Classic)
  - `openseo/list-taxonomies` & `openseo/list-media` (metadata & alt text)
  - `openseo/get-seo-metadata` (normalized read adapter detecting Rank Math, Yoast SEO, and future AIOSEO/SEOPress; returns `title`, `meta_description`, `focus_keyword`, `canonical`, `robots`, `og_*`, `schema_present`, and explicit `editable_fields[]` vs `read_only_fields[]`)
  - `openseo/inspect-internal-links` (bounded link extraction from rendered/stored content without executing shortcodes)
- **Webmastery `v3.2.2` remains optional** and restricted to individually verified read abilities; never expose `mcp-adapter-execute-ability` generically.

### 2B. OpenSEO Dashboard & WordPress Adapter Layer

- Extend `SamExternalMcpPanel` / add WordPress-specific onboarding flow (strictly outside SAM's core agent loop):
  1. Select project (or standalone scope).
  2. Provide HTTPS WordPress site URL + MCP endpoint.
  3. Configure dedicated least-privilege Application Password (`basic_app_password`).
  4. Test connection, negotiate protocol, discover abilities, detect WP version, SEO plugins (Rank Math / Yoast), post types, and Elementor ownership.
  5. Review explicit `allow_read` grants before enabling.
- Persist `sam_wordpress_sites` and `sam_wordpress_capabilities` (SQLite/D1 + PG parity) so SAM never assumes every WordPress site supports identical capabilities.
- For **Elementor-owned pages**, return `builder: "elementor"` and manual optimization recommendations only — zero mutation attempts.
- **Public HTTPS staging & Multisite verification:** Verify against a real HTTPS WordPress staging endpoint and a subdirectory/subdomain Multisite fixture before production rollout.
- **Egress gateway deployment:** Implement/approve the dedicated outbound pinned egress gateway (or verified Workers deployment policy) before enabling `SAM_EXTERNAL_MCP_ENABLED=true`.
- **Playwright E2E:** Add specs covering Project Settings + Standalone onboarding, Arabic RTL layout, disabled banner, tool review, and legacy quarantine rebinding.

---

## 2. Phase 3 — Safe WordPress Write Abilities & Action-Bound Approvals (Revised)

_Remains strictly disabled until Phase 2 passes acceptance and Phase 3 is separately approved._

### 3A. Companion Plugin — Safe Write Abilities (`openseo/*`)

- Separate capability gate (`openseo_mcp_write_draft`, `openseo_mcp_write_seo`), still denying `publish_posts`, plugin/theme/settings/user/DB/filesystem operations.
- Required safety contracts on every write ability:
  - **Draft-only creation:** `openseo/create-draft` hardcodes `post_status = 'draft'` server-side; ignores any caller-supplied status.
  - **Revision preconditions:** Updates (`openseo/update-draft`, `openseo/update-seo-metadata`) require exact `expected_modified_gmt` / `expected_revision_id` and return `409 Conflict` on drift.
  - **Idempotency keys:** Persist bounded idempotency receipts inside WordPress (`openseo_mcp_receipts`) keyed by `(connection_id, idempotency_key)` so retries never duplicate drafts/mutations.
  - **Typed SEO metadata writes:** Only write verified allowlisted fields for detected plugin (Yoast SEO / Rank Math); reject arbitrary postmeta keys.
  - **Elementor mutation protection:** Server-side WordPress check rejects content mutations on any post/page where `_elementor_edit_mode === 'builder'`.
  - **Readback & reconciliation:** Return post-write canonical state + revision ID for OpenSEO verification.

### 3B. OpenSEO Action-Bound Approvals

- Enable `approval_required` mode with `sam_mcp_approvals` binding all 10 immutable fields (org/scope, connection & site identity, exact ability, target object, SHA-256 payload/diff digest, base revision, credential & catalog versions, expiration, idempotency key, single-use actor decision).
- **Separate explicit approval for publishing/scheduling** (`publish` / `future` status with UTC + site timezone), with optional future two-person policy (`required_approvals_count` + `sam_mcp_approval_signatures`, disabled by default).
- **`autonomous_mode` remains disabled** until separately approved in a later phase.
- Integrate bilingual (EN/AR) `human-first-seo-writer` workflow with draft previews, before/after diffs, real internal linking URLs, and post-publish verification.

---

## 3. Hard Prerequisites Before Phase 2 Start

1. User approval of `sam-mcp-phase-1-final-acceptance-report.md`.
2. Architectural decision approving the outbound pinned egress gateway (or confirming Workers-only `workers_platform_https_only` deployment).
3. Explicit approval to scaffold the GPL-2.0-or-later `openseo-wp-mcp-companion` plugin repository/directory.
4. Separate confirmation before introducing any public HTTPS staging endpoint.
