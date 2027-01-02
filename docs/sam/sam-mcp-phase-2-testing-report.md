# SAM Universal MCP & WordPress Integration — Phase 2 Testing Report

**Date:** 2027-01-02  
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase2-worktree`  
**Branch:** `feat/sam-mcp-phase-2`  
**Final Code Candidate Commit:** `143d438c59d8bd6a3787a7614de4bba28c46d664` (`143d438c`)  
**Live WordPress & Playwright E2E Verified On:** `2a7a114180ee0118c242523c689694f66fb2e27f` (`2a7a1141`; `143d438c` modified only `src/server/features/sam/mcp/samExternalMcpMigration.test.ts`)

---

## 1. Final Candidate Gate Results (`143d438c`)

| Gate                                                         | Exact Command                                                                                                                                                              | Observed Result                                                                                                                     | Exit |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---: |
| **Migration journal fix check**                              | `pnpm exec oxlint --type-aware src/server/features/sam/mcp/samExternalMcpMigration.test.ts && pnpm vitest run src/server/features/sam/mcp/samExternalMcpMigration.test.ts` | `0 warnings, 0 errors`; `1/1` file, `5/5` tests (`27ms`, total `1.68s`)                                                             |  `0` |
| **Companion Plugin PHP syntax lint**                         | `find wordpress/openseo-wordpress-companion -name '*.php' -exec php -l {} +`                                                                                               | `13/13` PHP files clean — zero syntax errors                                                                                        |  `0` |
| **Companion Plugin PHP unit tests (`wordpress:cli-php8.3`)** | `docker run --rm -v "$PWD/wordpress/openseo-wordpress-companion:/plugin:ro" wordpress:cli-php8.3 php /plugin/tests/run-unit-tests.php`                                     | **`68 passed, 0 failed`** (with real PHP 8.3 `DOMDocument`)                                                                         |  `0` |
| **Reproducible plugin ZIP double-build**                     | `node scripts/build-wp-companion-zip.mjs` (run twice + `sha256sum`)                                                                                                        | `15` clean files; identical SHA-256 **`a3acf522ce393c2cbb669e86a3c07f867874ee7a13d2995d785ecf1e8a7bff66`** (`ZIP_REPRODUCIBLE=YES`) |  `0` |
| **Gateway Docker image build**                               | `docker build -t open-seo-sam-mcp-gateway:phase2-test ./docker/sam-mcp-gateway`                                                                                            | Built cleanly (`3.6s`)                                                                                                              |  `0` |
| **Targeted Vitest (SAM, MCP, parity, URL policy)**           | `pnpm vitest run src/server/features/sam/ src/server/mcp/ src/db/schema-parity.test.ts src/server/lib/audit/url-policy.test.ts --reporter=dot`                             | **`93 passed \| 2 skipped (95)`** files, **`1385 passed \| 3 skipped (1388)`** tests (`42.08s`, `0` failures)                       |  `0` |
| **Full repository Vitest suite**                             | `pnpm test --reporter=dot`                                                                                                                                                 | **`639 passed \| 2 skipped (641)`** files, **`6494 passed \| 7 skipped (6501)`** tests (`235.60s`, `0` failures)                    |  `0` |
| **TypeScript typecheck**                                     | `pnpm exec tsc --noEmit`                                                                                                                                                   | `0` errors                                                                                                                          |  `0` |
| **Full repository lint**                                     | `pnpm lint`                                                                                                                                                                | **`0 errors, 167 warnings`** (`27.5s` on `2225` files; `0` new warnings vs Phase 1.1's `167` pre-existing warnings)                 |  `0` |
| **Production build (client + server)**                       | `NODE_OPTIONS="--max-old-space-size=4096" pnpm build`                                                                                                                      | Client built in `22.33s`; server built in `1m 48s` (`src/routeTree.gen.ts` restored after build)                                    |  `0` |

### Explicitly Disclosed Skipped Opt-In Suites (Not Claimed as Passed in the Automated Run)

The default offline Vitest runs above skip credential-gated live-WordPress integration suites via `describe.skipIf(!hasCreds)`:

- `src/server/features/sam/wordpress/samWordPressLiveGateway.integration.test.ts` (live Sites A & B via pinned gateway — executed separately with live disposable credentials during M5; see Section 2).
- `src/server/features/sam/mcp/phase0/samMcpPhase0WordPress.integration.test.ts` (Phase 0 live WordPress credential-gated suite).
- `src/server/features/sam/mcp/phase0/samMcpPhase0Security.test.ts` (Phase 0 live-credential security block).

---

## 2. Live WordPress + Pinned Gateway Interoperability (`2a7a1141`)

Executed against real disposable **WordPress `6.9.4` / PHP `8.3.31`** (`DOMDocument=YES`) containers with the packaged `openseo-wordpress-companion-1.0.0.zip` + official unmodified `mcp-adapter 0.7.4`:

- **Site A** (`http://127.0.0.1:18081`): Yoast SEO `28.0` + Elementor `4.4.6`
- **Site B** (`http://127.0.0.1:18082`): Rank Math `1.0.285`
- **Evidence artifact (non-secret):** `tests/fixtures/wordpress-mcp/artifacts/phase2-live-evidence.json` (`verifiedAt: 2027-01-02T14:43:14.542Z`)

| Check                                             | Observed Result                                                                                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `samWordPressLiveGateway.integration.test.ts`     | **`1/1` passed (`2.61s`)**                                                                                                                           |
| Real pinned gateway forwards                      | **`33`** forwards across `http://127.0.0.1:18081` and `http://127.0.0.1:18082`                                                                       |
| Registered & Zod-validated abilities              | All **`9`** `openseo/*` read abilities discovered and validated                                                                                      |
| Restricted role capabilities                      | `READER_CAPS_A=["read","openseo_mcp_read"]`, `READER_CAPS_B=["read","openseo_mcp_read"]`                                                             |
| Plain-permalink MCP endpoint                      | `/?rest_route=/openseo-mcp/v1/mcp` verified (`plainPermalinkVerified: true`)                                                                         |
| Yoast SEO read (Site A)                           | `yoastStatus: "supported_read"`                                                                                                                      |
| Rank Math SEO read (Site B)                       | `rankMathStatus: "supported_read"`, `rankMathTitleSource: "explicit"`                                                                                |
| Elementor ownership protection (Site A page `10`) | `elementorManaged: true`, `elementorSafeForEdit: false` (raw `_elementor_data` omitted)                                                              |
| Arabic UTF-8 & link inspection                    | Arabic title/taxonomy/anchor intact (`arLinksCount: 1`); live PHP 8.3 `DOMDocument` flagged `javascript:` and `java&#x09;script:` as `suspicious`    |
| REST write denial                                 | `POST /wp-json/wp/v2/posts` returned HTTP **`403`**                                                                                                  |
| Unpublished / protected denial                    | Draft (`13`), private (`14`), and password-protected (`15`) posts excluded from lists and denied by `get-content` (`isError: true`)                  |
| Subscriber / invalid / revoked credentials        | Subscriber denied (`subscriberDenied: true`); bad password denied (`invalidCredsDenied: true`); revoked Application Password returned HTTP **`401`** |
| Webmastery independence                           | Companion MCP endpoint returned HTTP **`200`** with Webmastery disabled (`HTTP_WITHOUT_WEBMASTERY=200`)                                              |
| Cross-origin gateway isolation                    | Rejected with HTTP **`400 INVALID_ENDPOINT`**                                                                                                        |
| Gateway outage fail-closed                        | Failed closed with **`EGRESS_BLOCKED`** (zero direct-network fallback)                                                                               |

Temporary credential file (`phase2-runtime-credentials.json`) was deleted, Site A/B Application Passwords were revoked, and disposable WordPress containers were cleanly stopped (`Exited (0)`).

---

## 3. Real Chrome Playwright E2E Results (`2a7a1141`)

| Spec                             | Mode                                                                                                                   | Result                                | Key Flows Verified                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `e2e/sam-wordpress-read.spec.ts` | Enabled test-only fixture (`OPENSEO_E2E_WP_FIXTURE=1`, pinned gateway + ephemeral `CN=example.com` TLS + Miniflare D1) | **`1 passed` (`1.2m`, test `27.2s`)** | Onboarding form, permalink builder switch, D1 persistence (87 migrations), zero DOM secret leakage, `Test` + `Refresh catalog` (9 tools), explicit `Allow read` grants, `Enable`, `Verify site identity`, Yoast + Elementor warnings, EN/AR & Elementor previews, standalone `/sam` isolation, gateway outage fail-closed, credential revocation, disconnect |
| `e2e/sam-external-mcp.spec.ts`   | Default disabled posture (`SAM_EXTERNAL_MCP_ENABLED=false`)                                                            | **`1 passed` (`46.1s`)**              | Truthful disabled-egress banner, `"Read-only"` badge, encrypted save/reload, zero DOM secret leakage, drawers, standalone `/sam` isolation, disconnect                                                                                                                                                                                                       |

---

## 4. Notable Defects Found & Fixed During Phase 2 Verification

1. **Real D1 compound SELECT bug (`2a7a1141`):** `samExternalMcpRepositoryQueries.ts` batched 6 rows using `UNION ALL`, triggering `D1_ERROR: too many terms in compound SELECT` in real Miniflare D1. Fixed by emitting one guarded `SELECT ... WHERE EXISTS (...)` per row (SQLite/D1/PostgreSQL compatible).
2. **Cloudflare `workerd` runtime env parity (`2a7a1141`):** Added `readRuntimeExternalMcpEgressEnv()` in `samExternalMcpEgress.ts` and wired it into `samExternalMcpClient.ts`, `SamExternalMcpDiscoveryService.ts`, `SamExternalMcpExecutionService.ts`, and `samExternalMcpCapabilitiesHandler.ts` so `workerd` reads live Worker env bindings correctly.
3. **Empty skill tool intersection (`3df6480c`):** Fixed `samSkillOrchestrator.ts` returning `[]` instead of `undefined` when an intersection yields zero permitted tools.
4. **Stale migration journal test position (`143d438c`):** Updated `src/server/features/sam/mcp/samExternalMcpMigration.test.ts` to locate `0085_sam_external_mcp` / `0062_sam_external_mcp` by tag and assert its immediate predecessor (`0084_kgr_brightdata` / `0061_kgr_brightdata`), rather than assuming it remains `entries.at(-1)` after M3 appended `0086_sam_wordpress_read` / `0063_sam_wordpress_read`.
5. **E2E badge selector (`2a7a1141`):** Updated `e2e/sam-external-mcp.spec.ts` from `"Phase 1 read-only"` to `"Read-only"`.
