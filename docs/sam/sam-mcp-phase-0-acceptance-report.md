# SAM External MCP & WordPress Integration — Phase 0 Acceptance Report

**Date:** 2027-01-01  
**Phase:** Phase 0 — Interoperability, Protocol Conformance & Security Validation  
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase0-worktree` (branch `feat/sam-mcp-phase-0`, base `origin/main` = `de58ab4696eba41dbf95a79075ed8b21b38be428`, PR #35 merged)

---

## Acceptance Verdict

> ### **CONDITIONAL PASS — SPECIFIC PREREQUISITES REQUIRED**

Real protocol interoperability, live WordPress MCP reads across two isolated sites (Yoast SEO + Elementor + Rank Math + EN/AR + Gutenberg + Classic + CPT + Media), cross-site isolation, plain-permalink compatibility, server-side WordPress role denials, and all 437 SAM regression tests **PASSED**.

A full unconditional `PASS` is withheld strictly because Phase 0 uncovered **4 concrete, verified prerequisites** that must be approved and addressed in Phase 1 / Phase 3 before enabling production external MCP or production WordPress connections:

1. **Outbound egress & SSRF gaps:** `src/server/lib/audit/url-policy.ts` has 3 verified bugs (NAT64 `64:ff9b::/96` allowed, `file:///etc/passwd` rewritten to `https://file///etc/passwd`, and DoH failures **failing open**), and preflight DNS validation cannot prevent DNS rebinding at dial time (self-hosted Docker / local `workerd` lacks Cloudflare's edge firewall).
2. **Webmastery read-only role mismatch & write-safety gaps:** Webmastery `v3.2.2` requires `edit_posts`/`edit_pages`/`edit_post` for every editorial and SEO read ability — a pure `read`-only WordPress user cannot read posts, pages, or SEO metadata. It also lacks revision preconditions, idempotency keys, draft-only enforcement, Elementor ownership protection, and Rank Math writes. A minimal GPL-2.0-or-later OpenSEO WordPress companion plugin (`openseo-wp-mcp-companion`) is required before production read-only separation or writes.
3. **Elementor & third-party tool injection:** Elementor `4.4.6` auto-registered `elementor-enable-elementor-abilities` as a top-level MCP tool on Site A's default server, and Webmastery's `get-page` returned fallback HTML with no builder flag. Phase 1/2 must default-deny unexpected top-level tools and inspect `_elementor_edit_mode`.
4. **Missing JSON Schema validator:** `package.json` ships `zod@4.6.7` only — no JSON Schema validator is installed yet to validate dynamic MCP `inputSchema` / `outputSchema` (and Phase 0 live test confirmed `list-content-blocks` rejects mismatched parameter names like `post_id` instead of `content_id`).

_(Also noted for production version floors: Yoast SEO `28.9`/`29.1` require WordPress `7.0+`; Yoast `28.0` supports WordPress `6.8+`.)_

---

## 1. Deliverables Index (8/8)

1. `docs/sam/sam-mcp-phase-0-baseline.md`
2. `docs/sam/sam-mcp-phase-0-upstream-verification.md`
3. `docs/sam/sam-mcp-phase-0-protocol-results.md`
4. `docs/sam/sam-mcp-phase-0-wordpress-capability-matrix.md`
5. `docs/sam/sam-mcp-phase-0-security-verification.md`
6. `docs/sam/sam-mcp-phase-0-companion-plugin-decision.md`
7. `docs/sam/sam-mcp-phase-1-revised-implementation-plan.md`
8. `docs/sam/sam-mcp-phase-0-acceptance-report.md` (this file)

---

## 2. Exact Test & Gate Results Observed

| Command / Gate                                                                  | Result                                                                      | Notes                                                                                   |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `pnpm vitest run` (7 pre-existing SAM/MCP + 4 Phase 0 incl. live WP Site A & B) | **PASS — 11/11 files, 71/71 tests** (`11.58s`)                              | Zero failures, zero unhandled errors                                                    |
| `pnpm vitest run src/server/features/sam/ --reporter=dot`                       | **PASS — 42/42 files, 437/437 tests** (`22.43s`)                            | Full SAM regression sweep                                                               |
| `pnpm types:check` (`tsc --noEmit`)                                             | **PASS — 0 errors**                                                         | Clean TypeScript check                                                                  |
| `pnpm lint` (`oxlint . --type-aware`)                                           | **PASS — 0 errors** (`167` pre-existing warnings, **`0`** in Phase 0 files) | `2165` files checked in `111.4s`                                                        |
| `pnpm prettier --check src/server/features/sam/mcp/phase0/`                     | **PASS**                                                                    | All matched files formatted                                                             |
| `sha256sum -c checksums.sha256`                                                 | **PASS — 5/5 OK**                                                           | `mcp-adapter v0.7.4` & `webmastery v3.2.2` matched GitHub release digests byte-for-byte |

---

## 3. Complete Inventory of Created Files (Phase 0 Worktree Only)

No production application files, DB schemas, Docker OpenSEO configs, or unrelated branches were modified.

- `docs/sam/sam-mcp-phase-0-baseline.md`
- `docs/sam/sam-mcp-phase-0-upstream-verification.md`
- `docs/sam/sam-mcp-phase-0-protocol-results.md`
- `docs/sam/sam-mcp-phase-0-wordpress-capability-matrix.md`
- `docs/sam/sam-mcp-phase-0-security-verification.md`
- `docs/sam/sam-mcp-phase-0-companion-plugin-decision.md`
- `docs/sam/sam-mcp-phase-1-revised-implementation-plan.md`
- `docs/sam/sam-mcp-phase-0-acceptance-report.md`
- `src/server/features/sam/mcp/phase0/phase0AbilityPolicy.ts`
- `src/server/features/sam/mcp/phase0/samMcpPhase0Protocol.test.ts`
- `src/server/features/sam/mcp/phase0/samMcpPhase0NetworkSecurity.test.ts`
- `src/server/features/sam/mcp/phase0/samMcpPhase0Security.test.ts`
- `src/server/features/sam/mcp/phase0/samMcpPhase0WordPress.integration.test.ts`
- `tests/fixtures/wordpress-mcp/compose.wp-mcp-phase0.yaml`
- `tests/fixtures/wordpress-mcp/init-db.sql`
- `tests/fixtures/wordpress-mcp/mu-plugins/phase0-test-fixtures.php`
- `tests/fixtures/wordpress-mcp/setup-harness.sh`
- `tests/fixtures/wordpress-mcp/README.md`
- `tests/fixtures/wordpress-mcp/artifacts/.gitignore`
- `tests/fixtures/wordpress-mcp/artifacts/checksums.sha256`
- Gitignored local artifacts (NOT tracked by Git): `artifacts/*.zip`, `artifacts/phase0-fixture.png`, `artifacts/runtime-credentials.json` (`0600`), `artifacts/phase0-wp-evidence.json`.

---

## 4. Created Docker Resources (Stopped & Isolated)

- **Compose project:** `openseo-wp-mcp-phase0`
- **Containers (stopped cleanly, `Exited (0)`):** `openseo-wp-mcp-phase0-db`, `openseo-wp-mcp-phase0-site-a`, `openseo-wp-mcp-phase0-site-b`
- **Network:** `openseo-wp-mcp-phase0-net` (isolated bridge; no overlap with `openseo_*`)
- **Volumes:** `openseo-wp-mcp-phase0-db-data`, `openseo-wp-mcp-phase0-site-a-data`, `openseo-wp-mcp-phase0-site-b-data`
- **Existing OpenSEO stack status:** `openseo-dev-app`, `openseo-sam-browser-bridge`, `openseo-sam-searxng` remained running and **healthy** throughout.

---

## 5. Remaining Risks & Unverified Items

- WordPress **Multisite** (subdomain/subdirectory network) and live **public HTTPS** staging endpoint were not exercised in Phase 0 (isolated standalone loopback Site A & Site B were used).
- AIOSEO, SEOPress, and ACF live probes remain unverified.
- No production write, schedule, publish, or rollback tests were performed (Phase 0 is strictly read-only).
- Full `pnpm build` and Playwright E2E were not re-run since zero production source or UI files were modified.

---

## 6. Corrected Phase 1 Specification Reference

See `docs/sam/sam-mcp-phase-1-revised-implementation-plan.md`, which resolves:

1. Legacy KV migration via separate **`sam_mcp_legacy_quarantine`** table (preserving `CHECK` scope invariant on `sam_mcp_connections`).
2. Unified non-bypassable **`SamExternalMcpExecutionService.invoke()`** with external tools merged **before** `wrapSamToolsWithLifecycle`.
3. Execution modes (`analysis_only`, `approval_mode`, disabled `autonomous_mode`), 10-field action-bound approvals, separate publish approval, and optional future two-person publishing (`required_approvals_count` + `sam_mcp_approval_signatures`).

**Phase 0 is COMPLETE. Stopping here pending user review and approval before Phase 1.**
