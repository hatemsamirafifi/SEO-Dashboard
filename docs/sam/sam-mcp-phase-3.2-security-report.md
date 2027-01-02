# OpenSEO Phase 3.2 — Security & Regression Report (P3.2-T06)

**Exact Verified Code Commit:** `b7ed6591ee30a5a28140e523c840368f1c33ebdb` (`b7ed6591`)
**Exact Git Tree SHA:** `d1dde75b603990a5d7dbd91a4d69d3622c8e04c6`
**Companion Plugin ZIP SHA-256:** `ac8018079cb85359a96a2741e2e99fd44a471558007903830f6a43a4f797c3d2`

---

## 1. Security Controls Verified

| Control                                               | Evidence                                                                                                                                                                                            | Status   |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Global kill switch (`SAM_EXTERNAL_MCP_ENABLED=false`) | Enforced on active `openseo-dev-app` (`docker inspect`); verified in `samPhase32LiveIntegration.test.ts` (`EGRESS_BLOCKED` before DB touch)                                                         | VERIFIED |
| 20-vector outbound gateway security suite             | `samExternalMcpGateway.integration.test.ts`: **`5/5` passed (`1931ms`)** — SSRF, DNS rebinding, TLS mismatch, req/res caps, SSE caps, abort, timeout, outage fail-closed, parallel origin isolation | VERIFIED |
| Unsupported transports blocked                        | `stdio`, `npx`/`uvx`/`docker exec`, `ws://`, `wss://` rejected with `UNSUPPORTED_TRANSPORT` in parser + UI + E2E                                                                                    | VERIFIED |
| Credentials encrypted at rest & redacted              | Raw SQLite `sam_mcp_credentials.ciphertext` contains zero plaintext secrets; JSON export emits `<REDACTED>`; activity logs redacted; E2E DOM contains zero passwords/tokens                         | VERIFIED |
| Default-deny grants & schema drift invalidation       | Unreviewed tools never exposed to SAM; schema mutation (`v1 -> v2`) invalidates prior grant -> `PERMISSION_DENIED`                                                                                  | VERIFIED |
| Scope, tenant & cross-project isolation               | `project-a` vs `project-a2` vs `org-b` vs `owner-a` strictly isolated in DB, toolset, gateway, and UI                                                                                               | VERIFIED |
| Skill privilege-escalation protection                 | Custom skill requesting ungranted/other-scope tool receives strict intersection with authorized tools                                                                                               | VERIFIED |
| All 6 entry points fail closed on revocation          | `chat_project`, `chat_standalone`, `skill`, `workflow`, `direct_api`, `resumed_session` return `PERMISSION_DENIED`                                                                                  | VERIFIED |
| Disposable WP credential hygiene                      | `6/6` `p32-disposable-verify` Application Passwords revoked (`REMAINING=0`), credential file deleted, disposable containers stopped (`Exited (0)`)                                                  | VERIFIED |
| No local command execution or auto-migrations         | `OPENSEO_ALLOW_AUTO_MIGRATE=false`; Companion `1.1.1` enforces `_edit_lock`, InnoDB `FOR UPDATE`, Elementor protection, and draft-only immutability                                                 | VERIFIED |

---

## 2. Exact Full Regression Matrix (Commit `b7ed6591`)

| #   | Check                                                                             | Result                                                                                         | Notes / Duration                                                                                                                      |
| --- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Full Vitest (`pnpm test`)                                                         | **`647 passed \| 3 skipped (650)` files; `6531 passed \| 9 skipped (6540)` tests; `0` failed** | `203.55s` (3 skipped files are gated live-WP suites after creds revoked — see Section 3)                                              |
| 2   | Live Universal MCP + WP (`samPhase32LiveIntegration.test.ts` while WP up)         | **`2/2` passed**                                                                               | `1.45s` (generic real-protocol + simultaneous live WP Sites A & B `1.1.1`)                                                            |
| 3   | 20-Vector Gateway Security (`samExternalMcpGateway.integration.test.ts`)          | **`5/5` passed**                                                                               | `1.93s`                                                                                                                               |
| 4   | Live WordPress Write Gateway (`samWordPressLiveWriteGateway.integration.test.ts`) | **`1/1` passed**                                                                               | `2.63s` (disposable WP Sites A & B `1.1.1`)                                                                                           |
| 5   | Live WordPress 9-Read + Stale-Editor Probe                                        | **Passed**                                                                                     | Sites A & B (`9/9` read tools, post `#36` lock/stale/revision proof)                                                                  |
| 6   | TypeScript (`pnpm run types:check` + `badseo/tsconfig.json`)                      | **`0` errors**                                                                                 | Both main app and `badseo` clean                                                                                                      |
| 7   | Full Lint (`pnpm lint` — `oxlint . --type-aware`)                                 | **`0` errors, `167` pre-existing warnings (`0` new warnings)**                                 | `23.0s` across `2,261` files                                                                                                          |
| 8   | Prettier (`--check` on all 10 Phase 3.2 TS/TSX files)                             | **Clean**                                                                                      | Zero formatting drift                                                                                                                 |
| 9   | Production Build (`pnpm build`: `vite build && tsc --noEmit`)                     | **Exit `0`**                                                                                   | Built in `37.04s`, `tsc` `0` errors                                                                                                   |
| 10  | PHP Syntax Lint (`wordpress:cli-php8.3`)                                          | **`17/17` clean**                                                                              | Zero syntax errors                                                                                                                    |
| 11  | PHP Unit Tests (`run-unit-tests.php` + `run-phase3-unit-tests.php`)               | **`78/78` passed (`68` read + `10` write)**                                                    | `0` failed                                                                                                                            |
| 12  | Chrome E2E — `e2e/sam-mcp-manager.spec.ts`                                        | **`1 passed`**                                                                                 | `23.0s`                                                                                                                               |
| 13  | Chrome E2E — `e2e/sam-external-mcp.spec.ts`                                       | **`1 passed`**                                                                                 | `22.3s` _(initial cold-start timeout on `waitForURL`)_                                                                                |
| 14  | Chrome E2E — `e2e/sam-wordpress-read.spec.ts`                                     | **`1 passed`**                                                                                 | `36.0s` (live pinned gateway + WP fixture)                                                                                            |
| 15  | Chrome E2E — `e2e/sam-wordpress-write-approval.spec.ts`                           | **`1 passed`**                                                                                 | `40.0s` _(initial cold-start timeout on `waitForURL`)_                                                                                |
| 16  | Active Local D1 Integrity                                                         | **Clean**                                                                                      | `PRAGMA quick_check=[('ok',)]`, `FK_ROWS=0`, `88/88` migrations (`93` rows), `11` projects, `88` SAM sessions, `9,928` rank snapshots |
| 17  | Controlled App Restart + Live Browser Check                                       | **Pass**                                                                                       | `openseo-dev-app` healthy in `28s`, `0` OpenSEO console errors, `0` HTTP 4xx/5xx                                                      |

---

## 3. Honest Accounting of Skipped Tests in Offline Full Regression

The `3 skipped` files (`9 skipped` tests) reported by `pnpm test` were **not** counted as passed in that offline run:

1. `src/server/features/sam/wordpress/samWordPressLiveGateway.integration.test.ts` (1 test — gated on live WP credentials; read abilities verified separately via live probe against Sites A & B).
2. `src/server/features/sam/wordpress/samWordPressLiveWriteGateway.integration.test.ts` (1 test — executed and passed while disposable WP Sites A & B were running, then skipped post-revocation).
3. `src/server/features/sam/mcp/phase0/samMcpPhase0WordPress.integration.test.ts` (1 test — gated Phase 0 live WP probe).
4. `samPhase32LiveIntegration.test.ts` simultaneous live-WP subtest (1 test — executed and passed while WP Sites A & B were running, then skipped post-revocation).
5. Remaining 5 skipped tests are pre-existing environment-gated tests outside Phase 3.2 scope.
