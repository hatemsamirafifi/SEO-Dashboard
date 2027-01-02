# SAM Universal MCP & WordPress — Phase 4 Revised Implementation Plan

**Status:** **NOT APPROVED FOR IMPLEMENTATION.** Requires explicit approval after reviewing `sam-mcp-phase-3-final-acceptance-report.md` and closing the pre-production gates below.

## 1. Mandatory Pre-Production Gates (Before Any Production Enablement or Phase 4 Rollout)

1. **Public HTTPS WordPress staging endpoint:** Verify `openseo-wordpress-companion 1.1.0` + `mcp-adapter 0.7.4` over real public TLS (no `allowInsecureHttpForTests` or `testPinnedLoopbackAddresses`), including Yoast/Rank Math rendered HTML `<head>` verification after indexable cache updates.
2. **Live Multisite Docker/staging network:** Verify two-subsite isolation (`blog_id` `1` vs `2`), non-member denial, and super-admin explicit-grant enforcement on a real Multisite WordPress install.
3. **Production gateway deployment:** Deploy `compose.mcp-gateway.yaml` on an internal Docker network with no public port, rotated `SAM_MCP_GATEWAY_TOKEN`, caller allowlist, resource limits, and healthchecks before ever setting `SAM_EXTERNAL_MCP_ENABLED=true`.
4. **D1 & PostgreSQL staging migration dry-run:** Run `drizzle/0085`–`0087` and `drizzle-pg/0062`–`0064` against staging backups with rollback verification.
5. **Expanded live SEO metadata coverage:** Live-verify `focus_keyword`, `og_*`, and `twitter_*` write/readback on both Yoast `28.0` and Rank Math `1.0.285` (currently allowlisted and unit-tested; `seo_title`, `meta_description`, `canonical_url`, and `robots` were verified live in Phase 3).

## 2. Proposed Phase 4 Scope (Separate Approval Required)

1. **Approved updates to existing published content:**
   - Extend `openseo-wordpress-companion` (`1.2.0`) with dedicated published-update abilities gated behind a separate `openseo_mcp_edit_published` capability and separate MCP scope.
   - Preserve Elementor unconditional protection (read + proposal only until a dedicated Elementor builder phase is approved).
   - Snapshot full pre-edit WordPress revision + SEO metadata before mutation to support explicit rollback proposals.
2. **Approval-controlled publishing & scheduling:**
   - Explicit separate `openseo_mcp_publish` capability; never bundled with `openseo_draft_writer`.
   - Separate explicit human approval step for `publish` / `future` status transitions, distinct from draft-creation approval.
   - Optional configurable **two-person publishing approval** policy (`approver_user_id !== requester_user_id`) for high-traffic production sites.
3. **Post-publish verification & monitoring:**
   - Automated read-only verification of live HTTP status, rendered `<title>`, meta description, canonical URL, and `robots` meta after publish/update.
   - Integration with existing GSC / Bing / Rank Tracking monitors for content-refresh triggers.
4. **Media upload & featured-image association (optional sub-phase):**
   - MIME-allowlisted, size-bounded media upload with alt-text requirement and malware/SVG sanitization.
5. **Additional SEO plugins & CMS connectors:**
   - Optional adapters for SEOPress / All in One SEO once live test fixtures are provisioned.
   - Reuse the unchanged generic External MCP foundation (`sam_mcp_*` + `docker/sam-mcp-gateway`) for future CMS connectors (e.g., Shopify, Ghost, Webflow).
