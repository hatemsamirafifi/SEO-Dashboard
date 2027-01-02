# SAM External MCP & WordPress Integration — Phase 1 Testing Report

**Date:** 2027-01-01  
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase1-worktree`  
**Tested HEAD:** `06744324` (`feat/sam-mcp-phase-1`)

---

## 1. Gate Summary Table

| Gate / Command                                                                                                                                                               | Result                  | Exact Observed Counts                                                                                                                                                                                 | Duration                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| **Targeted Phase 1 suites** (`pnpm vitest run src/server/features/sam/ src/server/mcp/ src/db/schema-parity.test.ts src/server/lib/audit/url-policy.test.ts --reporter=dot`) | **PASS**                | `87 passed \| 1 skipped (88)` files, `1239 passed \| 2 skipped (1241)` tests                                                                                                                          | `84.09s`                |
| **Live Phase 0 WordPress suite** (`samMcpPhase0WordPress.integration.test.ts` w/ restarted disposable stack)                                                                 | **PASS**                | `1 passed (1)` file, `1 passed (1)` test                                                                                                                                                              | `2.64s` (`2131ms` test) |
| **Live Phase 1 SDK + Discovery + Execution probe** (disposable Sites A & B; scratch test removed after run)                                                                  | **PASS**                | `1 passed (1)` test — Site A `4` tools (`0` errors), Site B `3` tools (`0` errors), `activeGrantsAfterDiscovery: 0`, Elementor/wrapper/cross-site `PERMISSION_DENIED`, raw `http://` `EGRESS_BLOCKED` | `1.83s` (`440ms` test)  |
| **Full Vitest suite** (`pnpm test --reporter=dot`)                                                                                                                           | **1 UNRELATED FAILURE** | `1 failed \| 632 passed \| 1 skipped (634)` files, `1 failed \| 6347 passed \| 6 skipped (6354)` tests                                                                                                | `185.07s`               |
| **TypeScript** (`tsc --noEmit`, run via `pnpm build`)                                                                                                                        | **PASS**                | `0` errors                                                                                                                                                                                            | included in build       |
| **Production Build** (`NODE_OPTIONS="--max-old-space-size=4096" pnpm build`)                                                                                                 | **PASS**                | `vite build && tsc --noEmit` exit `0` (client + server bundles built)                                                                                                                                 | `43.20s`                |
| **Full Repo Lint** (`pnpm lint` → `oxlint . --type-aware`)                                                                                                                   | **PASS**                | `0` errors, `167` pre-existing warnings (`2195` files) — `0` new warnings in Phase 1                                                                                                                  | `71.3s`                 |
| **Prettier** (`prettier --check` on all 53 Phase 1 `.ts`/`.tsx` files)                                                                                                       | **PASS**                | All `53` matched files formatted                                                                                                                                                                      | `<1s`                   |
| **Playwright E2E**                                                                                                                                                           | **NOT EXECUTED**        | No external MCP E2E spec exists yet (see Section 4)                                                                                                                                                   | N/A                     |

_Note: Skipped tests are NOT counted as passed. The 1 skipped file in non-live Vitest runs is `samMcpPhase0WordPress.integration.test.ts` (skips cleanly when `runtime-credentials.json` is absent); it was executed and passed separately against the live disposable WordPress stack._

---

## 2. Full `pnpm test` Failure Analysis (Unrelated Pre-Existing Test)

Only **1 of 6,354** tests failed across the entire repository:

- **File:** `src/server/features/intelligence/services/OpportunityService.test.ts:341` (`narrows by the recent-day window on lastDetectedAt`)
- **Failure:** `AssertionError: expected [ 'occ-fresh' ] to have a length of 2 but got 1`
- **Verified root cause:** Lines `325–326` hardcode `"2026-01-01T00:00:00.000Z"`. The container clock at test time was `Fri Jan 1 17:33:48 UTC 2027` (**365 days + 17.5 hours later**), so `recentDays: 365` excluded `occ-old`.
- **Action taken:** Left untouched per strict Phase 1 scope (do not modify unrelated files). Zero Phase 1 tests failed.

---

## 3. Phase 1 New / Updated Test Suites

| Test File                                                                | Coverage                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/server/lib/audit/url-policy.test.ts`                                | NAT64, IPv4-mapped IPv6, special IPv4/IPv6 ranges, pre-normalization non-HTTP(S) rejection, fail-closed DoH/DNS                                                                                                                                                                                                          |
| `src/server/features/sam/mcp/samExternalMcpEgress.test.ts`               | Disabled default flag, HTTPS-only, redirects blocked, byte caps, timeouts, cancellation, TLS classification                                                                                                                                                                                                              |
| `src/server/features/sam/mcp/samExternalMcpSchemaValidator.test.ts`      | `CfWorkerJsonSchemaValidator`, size/depth caps, external `$ref` rejection, `content_id` vs `post_id` mismatch, output validation, SHA-256 fingerprint                                                                                                                                                                    |
| `src/server/features/sam/mcp/samExternalMcpClient.test.ts`               | Streamable HTTP JSON & bounded POST SSE, session lifecycle/reinit, pagination, `isError: true`, abort propagation, typed errors                                                                                                                                                                                          |
| `src/server/features/sam/mcp/phase0/samMcpPhase0NetworkSecurity.test.ts` | Updated assertions confirming Phase 0 SSRF/scheme/DoH defects are fixed                                                                                                                                                                                                                                                  |
| `src/server/features/sam/mcp/samExternalMcpCrypto.test.ts`               | `:sam-mcp-credentials-v1`, rotation, revocation, keyId mismatch, fail-closed decryption, origin-binding, forbidden headers, Basic App Password, redaction                                                                                                                                                                |
| `src/server/features/sam/mcp/SamExternalMcpRepository.test.ts`           | Project/owner/tenant isolation, `CHECK` scope invariant, atomic catalog/grant/credential/operation batches                                                                                                                                                                                                               |
| `src/server/features/sam/mcp/samExternalMcpMigration.test.ts`            | Fresh install + upgrade migration verification in disposable libSQL                                                                                                                                                                                                                                                      |
| `src/server/features/sam/mcp/samExternalMcpLegacyMigration.test.ts`      | Idempotent quarantine import, duplicate runs, unreadable credentials, unauthorized rebind denial, rollback retention                                                                                                                                                                                                     |
| `src/db/schema-parity.test.ts`                                           | SQLite/D1 ↔ PostgreSQL column/constraint/index parity across all 7 tables                                                                                                                                                                                                                                                |
| `src/server/features/sam/mcp/SamExternalMcpDiscoveryService.test.ts`     | Bounded pagination (`20`) & cap (`250`), alias collision resistance, prompt-injection stripping, `elementor-enable-elementor-abilities` injection regression, schema-change grant revocation, wrapper block                                                                                                              |
| `src/server/features/sam/mcp/SamExternalMcpExecutionService.test.ts`     | All 6 `entryPoint` values, strict read-only enforcement, revocation on next call, `post_id` vs `content_id` pre-dispatch rejection, `isError: true`, untrusted framing, secret/PII redaction, retry limit, concurrency cap (`2`), abort/timeout, trace bus emission, native research preserved when disabled/unavailable |
| `src/server/features/sam/samToolSelection.test.ts`                       | Empty-allowlist `[]` vs `undefined`, untargeted turn exclusion, pre-wrap `registerSamTurnTools` lifecycle & separate provenance                                                                                                                                                                                          |
| `src/server/features/sam/mcp/samCapabilitiesServerFunctions.test.ts`     | Scoped handlers, truthful disabled egress status, secret-free DTOs, Elementor/write/schema-mismatch grant denial, credential rotation, org-admin quarantine gate                                                                                                                                                         |

---

## 4. Playwright E2E Feasibility Assessment

- `playwright.config.ts` exists and launches a disposable isolated D1/R2 server (`scripts/e2e-isolated-server.mjs`), and `chromium-1223` is cached in `~/.cache/ms-playwright/`.
- However, **no external MCP Playwright E2E spec exists yet** in `e2e/` (`sam-3-autonomous.spec.ts`, `sam-autopilot.spec.ts`, and `sam-rtl.spec.ts` do not cover the new `SamExternalMcpPanel`).
- Phase 2 should add dedicated E2E specs covering Project Settings & Standalone SAM external MCP onboarding, Arabic RTL layout, disabled-flag banner, tool review, and legacy quarantine rebinding.

---

## 5. Docker Harness Final State

- Disposable stack `openseo-wp-mcp-phase0` (`db`, `site-a`, `site-b`): cleanly **stopped** (`Exited (0)`).
- Existing OpenSEO services: `openseo-dev-app` (`Up 5 hours (healthy)`), `openseo-sam-browser-bridge` (`Up 5 hours (healthy)`), `openseo-sam-searxng` (`Up 5 hours (healthy)`).
- No destructive Docker cleanup (`down -v`, `prune`) was executed.
