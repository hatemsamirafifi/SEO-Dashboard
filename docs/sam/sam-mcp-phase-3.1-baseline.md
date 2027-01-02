# OpenSEO Phase 3.1 — Baseline Verification & Gap Audit

**Branch:** `feat/sam-mcp-phase-3.1`
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase3.1-worktree`
**Base commit (Phase 3 candidate):** `48ebeca6` (`docs(sam-wp): add Phase 3 architecture, security, testing, and acceptance reports`)
**Phase 2 baseline:** `77a04f9c` (`feat/sam-mcp-phase-2`)
**Date:** 2027-01-02

---

## 1. Worktree Isolation & Protected Sibling Checkpoints

Created isolated worktree `/home/hatem/projects/SEO-Dashboard-phase3.1-worktree` on new branch `feat/sam-mcp-phase-3.1` branched cleanly from exact commit `48ebeca6`.

| Worktree Path                                          | Branch                                    | Commit     | Status    |
| ------------------------------------------------------ | ----------------------------------------- | ---------- | --------- |
| `/home/hatem/projects/SEO-Dashboard`                   | `fix/seranking-gsc-keyword-resilience`    | `f08297c8` | Untouched |
| `/media/hatem/Driver E/SEO-Dashboard`                  | `feat/keyword-intelligence-and-providers` | `30ce79bb` | Untouched |
| `/home/hatem/projects/SEO-Dashboard-phase0-worktree`   | `feat/sam-mcp-phase-0`                    | `95aeb143` | Untouched |
| `/home/hatem/projects/SEO-Dashboard-phase1-worktree`   | `feat/sam-mcp-phase-1`                    | `39381b3c` | Untouched |
| `/home/hatem/projects/SEO-Dashboard-phase2-worktree`   | `feat/sam-mcp-phase-2`                    | `77a04f9c` | Untouched |
| `/home/hatem/projects/SEO-Dashboard-phase3-worktree`   | `feat/sam-mcp-phase-3`                    | `48ebeca6` | Untouched |
| `/home/hatem/projects/SEO-Dashboard-phase3.1-worktree` | `feat/sam-mcp-phase-3.1`                  | `48ebeca6` | Active    |

## 2. Companion Plugin Baseline Verification

- **Source:** `wordpress/openseo-wordpress-companion/openseo-wordpress-companion.php`
- **Version:** `1.1.0` (`OPENSEO_WP_COMPANION_CONTRACT_VERSION = '1.1.0'`, `OPENSEO_WP_COMPANION_DB_VERSION = '1.1.0'`)
- **Distribution archive:** `dist/wordpress/openseo-wordpress-companion-1.1.0.zip`
- **Observed SHA-256:** `11788a30a75f9f19813e1d639863b85c284cd9e78922e2ecb661497e3b18d61f`
- **Expected SHA-256:** `11788a30a75f9f19813e1d639863b85c284cd9e78922e2ecb661497e3b18d61f` — **Exact Match**.

## 3. Phase 3 Commit Reconciliation (A2 Baseline)

The Phase 3 acceptance report cited verification runs across three distinct commits:

| Commit     | Diff Scope                                                                                         | Verification Recorded in Phase 3                                                         |
| ---------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `ca4eed5b` | `max-lines` lint exemptions on `SamWordPressAdapterService.ts` and `sam-mcp.schema.ts` (SQLite/PG) | Full Vitest (`642/645` passed), targeted Vitest (`96/99`), full `pnpm lint` (`0` errors) |
| `6303f98b` | `samWordPressProposalTools.ts` `SamCapabilityDescriptor` alignment (fixed `tsc --noEmit`)          | `pnpm build` + `tsc --noEmit`, file-level lint, WP/bootstrap Vitest (`5/7`)              |
| `48ebeca6` | 13 Markdown deliverables in `docs/sam/`                                                            | Documentation only — no unified test/build run on `48ebeca6`                             |

**Remediation requirement:** Execute all Phase 3.1-A verification gates on the exact remediation candidate commit (no split-SHA reporting).

## 4. Independent Gap Assessment (Phase 3.1-A Scope)

### A1. WordPress Concurrency Safety

- `wordpress/openseo-wordpress-companion/includes/class-concurrency.php` currently wraps mutations only in MySQL `GET_LOCK('openseo_draft_{blog}_{post}', 5)`.
- Missing protections:
  1. No InnoDB engine verification (`assert_transactional_storage`).
  2. No database transaction (`START TRANSACTION` / `COMMIT` / `ROLLBACK`).
  3. No `SELECT ... FOR UPDATE` row/gap locks on `{$wpdb->posts}`, `{$wpdb->postmeta}`, or `{$wpdb->term_relationships}` to physically block concurrent native WP Admin / REST / WP-CLI edits between validation and mutation.
  4. No in-process cache flush (`clean_post_cache`, `wp_cache_delete` on `post_meta`, `category_relationships`, `post_tag_relationships`) immediately after lock acquisition.
  5. No check against WordPress's native `_edit_lock` postmeta (active human editor in WP Admin).
  6. No post-write invariant verification (status still `draft`, Elementor ownership still false, SEO readback verified) before `COMMIT`.

### A3. SEO Capability Compatibility

- `Seo_Adapter_Manager::WRITABLE_FIELDS` and `src/shared/samWordPressWriteInputs.ts` (`wpSeoPatchFieldsSchema`) currently advertise 10 writable fields:
  - Live-verified on both Yoast `28.0` and Rank Math `1.0.285` in Phase 3: `seo_title`, `meta_description`, `canonical_url`, `robots`.
  - **Not live-verified in Phase 3:** `focus_keyword`, `og_title`, `og_description`, `og_image`, `twitter_title`, `twitter_description`.
- **Remediation requirement:** Live-test all 10 fields on both disposable Docker WP sites (Site A Yoast `28.0`, Site B Rank Math `1.0.285`) including set/readback/clear/readback and DB metadata inspection; disable any field that lacks a reliable, self-contained mutation and readback contract.

## 5. Existing MCP Surface Audit (Phase 3.1-B Preview)

Inspected components and confirmed reuse strategy (zero duplicate subsystem):

- **UI components to reuse/consolidate:**
  - `src/client/features/sam/skills/SamExternalMcpPanel.tsx` (currently embedded in both `ProjectSettings.tsx` `#external-mcp` and `SamSkillsTab.tsx`).
  - `SamExternalMcpConnectionCard.tsx`, `SamExternalMcpConnectionPanels.tsx`, `SamExternalMcpCredentialFields.tsx`, `SamExternalMcpLegacySection.tsx`.
  - `SamWordPressEndpointFields.tsx`, `SamWordPressDetailsDrawer.tsx`, `SamWordPressApprovalQueue.tsx`, `SamWordPressApprovalDiff.tsx`, `SamWordPressProposalForm.tsx`, `SamWordPressPreview.tsx`.
- **Backend services & repositories to reuse/extend:**
  - `src/server/features/sam/mcp/SamExternalMcpRepository.ts`
  - `src/server/features/sam/mcp/SamExternalMcpApprovalRepository.ts`
  - `src/server/features/sam/mcp/SamExternalMcpService.ts`
  - `src/server/features/sam/mcp/SamExternalMcpExecutionService.ts`
  - `src/server/features/sam/wordpress/SamWordPressAdapterService.ts`
  - `src/server/features/sam/wordpress/SamWordPressMutationService.ts`
  - `src/serverFunctions/samCapabilities.ts`
- **Schema deletion readiness:** All child tables of `sam_mcp_connections` (`sam_wordpress_*`, `sam_mcp_credentials`, `sam_mcp_tools`, `sam_mcp_tool_grants`, `sam_mcp_operations`, `sam_mcp_operation_events`, `sam_mcp_approvals`, `sam_mcp_approval_events`) already enforce `ON DELETE CASCADE`, and `sam_mcp_legacy_quarantine.promoted_connection_id` enforces `ON DELETE SET NULL`. No DB migration is needed for safe connection deletion.
- **Navigation entry points:** `src/routes/_app/sam.tsx`, `src/routes/_project/p/$projectId/sam.tsx`, `src/client/features/sam/SamChat.tsx`, `src/client/components/Sidebar.tsx`, `src/client/features/sam/SamSidebarPanel.tsx`.
- **Production default posture:** `SAM_EXTERNAL_MCP_ENABLED=false`, egress mode `"disabled"`, `execution_mode="analysis_only"`.

## 6. Preserved Open Pre-Production Gates

- Real public HTTPS WordPress staging endpoint verification.
- Live two-subsite Multisite `blog_id` isolation testing.
- Production deployment of `compose.mcp-gateway.yaml` with rotated `SAM_MCP_GATEWAY_TOKEN`.
- Staging migration dry-run & rollback for `drizzle/0085`–`0087` and `drizzle-pg/0062`–`0064`.
- Phase 4 remains unapproved.
