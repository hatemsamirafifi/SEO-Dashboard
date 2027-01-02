# SAM External MCP & WordPress Integration — Revised Phase 3 Implementation Plan

**Status:** Planning Specification Only — **NOT APPROVED FOR IMPLEMENTATION**  
**Prerequisite:** Formal user approval of Phase 2 (`sam-mcp-phase-2-final-acceptance-report.md`).

Phase 2 delivers a verified read-only WordPress Companion Plugin (`1.0.0`), normalized `sam_wordpress_*` persistence, unified execution through the pinned egress gateway, bilingual EN/AR onboarding UI, and integrated read workflows. Phase 3 adds **safe, draft-only WordPress writes and typed SEO updates gated by action-bound human approvals** — still keeping publishing/scheduling as a separate explicit approval gate and keeping `autonomous_mode` disabled.

---

## 1. Phase 3A — Companion Plugin Safe Write Abilities (`v1.1.0`, `GPL-2.0-or-later`)

_Extend the existing unmodified `WordPress/mcp-adapter` server architecture — add a separate `openseo-write-v1` server (or capability-gated abilities) so read-only identities never even see write tools._

- Separate WordPress capabilities (never granted to `openseo_seo_reader`):
  - `openseo_mcp_write_draft` — draft-only creation and draft/content updates.
  - `openseo_mcp_write_seo` — typed allowlisted SEO metadata patches only.
  - `openseo_mcp_publish` — separate future capability for publish/schedule only.
- Narrow versioned write abilities:
  1. `openseo/create-draft` — **hardcodes `post_status = 'draft'` server-side** (ignores any caller status), requires `idempotency_key` stored in `openseo_mcp_receipts`, rejects Elementor targets.
  2. `openseo/update-draft` — requires `expected_modified_gmt` / `expected_revision_id` (returns `409 Conflict` on drift), rejects any status transition to `publish`/`future`, rejects Elementor-managed posts (`_elementor_edit_mode === 'builder'` or non-empty `_elementor_data`).
  3. `openseo/update-seo-metadata` — writes strictly verified allowlisted keys for detected plugin (Yoast SEO / Rank Math), requires `expected_modified_gmt` + `idempotency_key`, returns post-write readback.
  4. `openseo/lookup-operation` (`openseo_mcp_read` or `write_draft`) — reconciles timed-out calls by `idempotency_key` so retries never duplicate drafts.
  5. `openseo/publish-or-schedule` (`openseo_mcp_publish`) — separate explicit approval + UTC/site-timezone validation.
- **No** deletion, plugin/theme/settings/user/SQL/filesystem/Elementor-layout mutations.

---

## 2. Phase 3B — OpenSEO Action-Bound Approvals (`approval_required` mode)

- Additive Drizzle migrations (SQLite/D1 + PG parity):
  - `sam_mcp_approvals` binding all 10 immutable fields: organization & project/owner scope, connection & `site_identity_hash`, exact ability slug, target object ID, SHA-256 payload/diff digest, `base_revision` / `expected_modified_gmt`, `credential_version`, `catalog_version`, expiration timestamp, single-use `idempotency_key`, and actor decision.
  - Optional future two-person publishing approval (`required_approvals_count` + `sam_mcp_approval_signatures`, disabled by default).
- UI diff & preview:
  - Before/after comparison for draft content and SEO metadata in EN & AR RTL.
  - Explicit separate **Approve Publish/Schedule** button (never bundled with draft approval).
  - Post-write readback verification via Phase 2's read abilities (`openseo/get-content`, `openseo/get-seo-metadata`).
- `human-first-seo-writer` integration: optional **"Save as WordPress Draft"** step after Stage H, gated strictly by user approval.
- `autonomous_mode` remains **strictly disabled** until separately approved in a later phase.

---

## 3. Hard Prerequisites Before Phase 3 Start

1. User approval of `sam-mcp-phase-2-final-acceptance-report.md`.
2. Public HTTPS WordPress staging endpoint + live Multisite network test verification.
3. Explicit approval to introduce `openseo-write-v1` write capabilities and `sam_mcp_approvals` schema migrations.
4. Separate sign-off before enabling `SAM_EXTERNAL_MCP_ENABLED=true` in any production environment.
