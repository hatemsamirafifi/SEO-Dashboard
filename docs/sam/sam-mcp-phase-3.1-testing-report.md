# OpenSEO Phase 3.1 — Testing & Verification Report

**Branch:** `feat/sam-mcp-phase-3.1`
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase3.1-worktree`
**Base Phase 3 Candidate:** `48ebeca6` (tree `4a27267a96a7729cbb6dd3fead99fafb816ac60b`)
**Exact Final Code Commit:** `586a5a83` (tree `1e07dbea276b9e2afb1b61abef44ecb31519d96c`)
**Companion Plugin:** `openseo-wordpress-companion` `1.1.1` (contract `1.1.0`, DB `1.1.1`)
**Reproducible ZIP SHA-256:** `ac8018079cb85359a96a2741e2e99fd44a471558007903830f6a43a4f797c3d2` (`dist/wordpress/openseo-wordpress-companion-1.1.1.zip`, 18 files, double-build verified)

---

## 1. Executive Summary

All automated, static, build, PHP, live disposable WordPress, and real Chrome Playwright E2E verification gates passed on the exact final Phase 3.1 code commit **`586a5a83`** with **0 failures** and **0 new lint warnings**. No Phase 3.1 test suites were skipped.

Pre-production gates explicitly kept out of scope by Phase 3.1 instructions (public HTTPS WordPress staging endpoint, live two-subsite Multisite `blog_id` test, staging migration dry-run, production gateway deployment, and post-publish rendered `<head>` verification) were **not executed** and are **not** counted as passed.

---

## 2. Exact Verification Matrix (Commit `586a5a83` / Companion `1.1.1`)

| #   | Gate / Command                                                                                                     | Observed Result                                                                                        | Duration / Notes                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| 1   | PHP syntax lint (`wordpress:cli-php8.3`)                                                                           | **`17/17` PHP files clean (`0` errors)**                                                               | All files in `wordpress/openseo-wordpress-companion/`                             |
| 2   | PHP unit tests (`wordpress:cli-php8.3`)                                                                            | **`68/68` read + `10/10` write = `78/78` passed, `0` failed**                                          | Includes `1.1.1` concurrency & 7-field SEO allowlist assertions                   |
| 3   | Companion `1.1.1` ZIP double-build                                                                                 | **MATCH — SHA-256 `ac8018079cb85359a96a2741e2e99fd44a471558007903830f6a43a4f797c3d2`**                 | `dist/wordpress/openseo-wordpress-companion-1.1.1.zip` (18 files)                 |
| 4   | Live Docker WP `6.9.4` Site A (Yoast `28.0` + Elementor `4.4.6`) & Site B (Rank Math `1.0.285`) concurrency probes | **6/6 scenarios passed on both sites + InnoDB row-lock race proof (`1.407s`)**                         | See Section 3 below; containers cleanly stopped (`Exited (0)`)                    |
| 5   | Live 10-field SEO set/readback/clear/readback matrix (Sites A & B)                                                 | **7 fields verified writable; 3 fields disabled (`og_image`, `twitter_title`, `twitter_description`)** | Removed unmanaged companion keys/flags from `WRITABLE_FIELDS` & Zod schema        |
| 6   | Full Vitest regression (`pnpm test --reporter=dot`)                                                                | **`644 passed \| 3 skipped (647)` files; `6522 passed \| 8 skipped (6530)` tests; `0` failed**         | `194.05s` (transform `36.44s`, setup `8.86s`, collect `688.46s`, tests `363.97s`) |
| 7   | Full repo lint (`pnpm lint` = `oxlint . --type-aware`)                                                             | **`0` errors, `167` pre-existing warnings (`0` new warnings)**                                         | `15.0s` across repository                                                         |
| 8   | Production build + TypeScript (`NODE_OPTIONS="--max-old-space-size=4096" pnpm build`)                              | **Exit `0` (`vite build` client `12.76s` / server `38.32s`, `tsc --noEmit` `0` errors)**               | Verified clean client + server bundles and full typecheck                         |
| 9   | Prettier check (`pnpm exec prettier --check` on all 35 new/modified TS/TSX files)                                  | **All matched files use Prettier code style! (`0` issues)**                                            | Verified across routes, UI, shared helpers, server, tests, and E2E                |
| 10  | Chrome Playwright E2E — `e2e/sam-external-mcp.spec.ts`                                                             | **`1 passed`, `0` failed**                                                                             | `17.5s` (isolated D1)                                                             |
| 11  | Chrome Playwright E2E — `e2e/sam-mcp-manager.spec.ts`                                                              | **`1 passed`, `0` failed**                                                                             | `19.1s`, total `43.4s` (captures 7 real UI screenshots)                           |
| 12  | Chrome Playwright E2E — `e2e/sam-wordpress-read.spec.ts`                                                           | **`1 passed`, `0` failed**                                                                             | `22.5s` (live pinned gateway + WP fixture)                                        |
| 13  | Chrome Playwright E2E — `e2e/sam-wordpress-write-approval.spec.ts`                                                 | **`1 passed`, `0` failed**                                                                             | `29.3s`, total `53.8s` (live pinned gateway + approved draft write + readback)    |

---

## 3. Phase 3.1-A Live WordPress Concurrency & Compatibility Evidence

Full detail is recorded in [`sam-mcp-phase-3.1-remediation-report.md`](./sam-mcp-phase-3.1-remediation-report.md). Summary of observed outcomes on Companion `1.1.1`:

- **Active native `_edit_lock` (other user):** Both Site A and Site B returned `snapshot_reports_locked=true`, rejected `update-draft-content`, `patch-draft-seo-metadata`, and `apply-draft-internal-links` with `409 openseo_editor_lock_active`, preserved the post title, and left no receipt.
- **Concurrent native content edit (stale token):** Rejected with `409 openseo_conflict_stale_revision`; native admin title preserved; no receipt left.
- **Concurrent native SEO meta edit (no revision bump):** Rejected with `409 openseo_conflict_stale_revision`; native SEO value preserved.
- **Concurrent native Elementor ownership switch:** Rejected with `409 openseo_elementor_protected`; title unchanged.
- **Concurrent native publish status switch:** Rejected with `409 openseo_published_immutable`; status remained `publish`; title unchanged.
- **Atomic transaction happy path:** `seo_tx_ok=true`, `content_tx_ok=true` on both sites.
- **Non-transactional storage engine guard (e.g., MyISAM):** Failed closed with `409 openseo_non_transactional_storage` on both sites.
- **Two-process InnoDB `FOR UPDATE` race proof (Site A, post `#31`):** Holder acquired `with_atomic_post_transaction(31)` at `t=0.002s` and held for `2.000s`. A concurrent native SQL writer launched `0.6s` later executing `$wpdb->update($wpdb->posts, ['post_status' => 'publish'], ['ID' => 31])` was physically blocked for **`1.407s`** until holder committed at `t=2.002s`.
- **SEO write allowlist (7 enabled / 3 disabled):** `seo_title`, `meta_description`, `focus_keyword`, `canonical_url`, `robots`, `og_title`, `og_description` remain enabled for writes. `og_image` (unmanaged `image-id` companion key), `twitter_title`, and `twitter_description` (unmanaged Rank Math `twitter_use_facebook` flag) were removed from `Seo_Adapter_Manager::WRITABLE_FIELDS` and `wpSeoPatchFieldsSchema`.
- **Container cleanup:** All three disposable containers verified stopped cleanly (`Exited (0)`):
  - `openseo-wp-mcp-phase0-site-a` — `Exited (0)`
  - `openseo-wp-mcp-phase0-site-b` — `Exited (0)`
  - `openseo-wp-mcp-phase0-db` — `Exited (0)`

---

## 4. Phase 3.1-B New Automated Test Coverage

Included and passing inside the full `644 passed | 3 skipped (647)` Vitest run:

1. **`src/shared/samExternalMcpImportExport.test.ts` (5 tests)**
   - Standard MCP JSON config import parsing & normalization.
   - Explicit rejection of unsupported transports (`stdio`, `command`/`args`, `npx`, `uvx`, `docker exec`, `ws://`/`wss://`) with `UNSUPPORTED_TRANSPORT`.
   - Secret stripping on import (`Authorization`, API keys, tokens, cookies, passwords, `env`).
   - Redacted JSON export replacing all credentials with `<REDACTED>`.
   - Truthful health state derivation (`configured`, `disabled`, `connected`, `degraded`, `unauthorized`, `unreachable`, `disconnected`).
2. **`src/server/features/sam/mcp/samMcpManagerCapabilities.test.ts` (4 tests)**
   - Full connection CRUD across multiple MCP servers and multiple WordPress websites.
   - Safe deletion blocking `dispatching`/`reconciling` approvals and cascading dependency cleanup inside `runBatch`.
   - Credential rotation and schema/grant/policy changes invalidating pending/approved approvals to `stale`.
   - Tool allowlists with untrusted remote annotation guard (unclassified tools denied write grants).
   - Scope/tenant isolation and unauthorized direct call rejection (`PERMISSION_DENIED`).
   - Disabled production gateway behavior (`SAM_EXTERNAL_MCP_ENABLED=false`).

### Real Chrome Playwright E2E Coverage

- **`e2e/sam-mcp-manager.spec.ts` (`1 passed`, `19.1s`, total `43.4s`):**
  - Verifies first-class `MCP Manager` navigation, all 8 sections (`Overview`, `Servers`, `Tools`, `Permissions`, `Approvals`, `Activity`, `Security`, `Settings`), multi-server CRUD (WordPress + generic MCP), edit & save, standard MCP JSON import with `stdio` rejection and secret stripping, redacted export reflecting persisted servers, truthful `Gateway disabled` / `configured` states, Arabic RTL mirroring, and responsive mobile layout (`390×844`).
  - Produces the 7 real UI screenshots documented in [`sam-universal-mcp-manager-ui-report.md`](./sam-universal-mcp-manager-ui-report.md) under `docs/sam/screenshots/phase-3.1/`.
- **`e2e/sam-external-mcp.spec.ts` (`1 passed`, `17.5s`):** Existing external MCP workflow regression, confirming preserved `#external-mcp` deep link and summary card behavior.
- **`e2e/sam-wordpress-read.spec.ts` (`1 passed`, `22.5s`):** Live pinned gateway + WordPress read-only discovery and truthful `connected` badge (executed against its own fresh fixture; runs before intentional `POST /stop-gateway`).
- **`e2e/sam-wordpress-write-approval.spec.ts` (`1 passed`, `29.3s`, total `53.8s`):** Live pinned gateway + approved draft mutation + readback verification (executed standalone against a fresh fixture after `sam-wordpress-read` intentionally stopped its gateway).

---

## 5. Exact Skipped Tests in Full Vitest (`8 skipped` across `6` `.skipIf` files)

Identical to the Phase 3 baseline (`8` skipped tests gated behind live external credentials/env flags — **none** are Phase 3.1 unit/UI/manager tests):

| File                                                                                 | Gate                                                                              | Count                                           |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| `src/server/email/loops.spike.test.ts`                                               | `describe.skipIf(!hasLiveEnv)` (spec 009 live email provider checks)              | `3`                                             |
| `src/server/features/rank-tracking/services/livePausedAccountCheck.test.ts`          | `it.skipIf(!runLive)`                                                             | `1`                                             |
| `src/server/features/sam/wordpress/samWordPressLiveWriteGateway.integration.test.ts` | `describe.skipIf(!hasCreds)` (2 `describe.skipIf` blocks; live WP creds required) | `1`                                             |
| `src/server/features/sam/wordpress/samWordPressLiveGateway.integration.test.ts`      | Live WP creds required                                                            | `1`                                             |
| `src/server/features/sam/mcp/phase0/samMcpPhase0Security.test.ts`                    | `describe.skipIf(!hasCreds)`                                                      | `1`                                             |
| `src/server/features/sam/mcp/phase0/samMcpPhase0WordPress.integration.test.ts`       | `describe.skipIf(!hasCreds)`                                                      | `1`                                             |
| **Total**                                                                            |                                                                                   | **`8` skipped tests (`3` fully skipped files)** |

---

## 6. Deferred / Out-of-Scope Verification (Not Executed — Not Counted as Passed)

Per Phase 3.1 Section 2 A3 and Section 15 strict constraints, the following were intentionally **not** run against staging or production environments:

1. Real public HTTPS WordPress staging endpoint verification (without loopback flags or test CA).
2. Live two-subsite WordPress Multisite `blog_id` isolation test.
3. Production deployment of `compose.mcp-gateway.yaml` with rotated `SAM_MCP_GATEWAY_TOKEN`.
4. Staging database migration dry-run & rollback for `drizzle/0085`–`0087` and `drizzle-pg/0062`–`0064` (note: Phase 3.1 itself added **zero** database migrations).
5. Post-publish rendered `<head>` SEO tag verification for Yoast `28.0` indexables and Rank Math social tags on staging.
