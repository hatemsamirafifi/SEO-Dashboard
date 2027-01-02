# SAM Universal External MCP — Phase 1.1 Security Closure Report

**Date:** 2027-01-01  
**Phase:** Phase 1.1 — Security Closure Only (Secure Outbound Egress Gateway & Final Phase 1 Acceptance)  
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase1-worktree`  
**Branch:** `feat/sam-mcp-phase-1`  
**Phase 0 Baseline:** `95aeb143`  
**Default Feature Posture:** `SAM_EXTERNAL_MCP_ENABLED = false` (`mode: "disabled"`)

---

## Final Phase 1 Acceptance Verdict

> ### **PASS — READY FOR PHASE 2 APPROVAL**

All prerequisites that held Phase 1 at `CONDITIONAL PASS` are now closed and verified with real integration, security, browser E2E, live WordPress interoperability, type-check, lint, build, and full-repository regression gates:

1. **Connect-time outbound MCP egress boundary:** Implemented as a dedicated minimal, zero-dependency pinned egress gateway (`docker/sam-mcp-gateway/`, `compose.mcp-gateway.yaml`) with threat model (`docs/sam/sam-mcp-phase-1.1-egress-threat-model.md`), zero direct-network fallback, and explicit deployment-specific runtime policies.
2. **20-vector real-gateway security verification:** Verified against the real HTTP/HTTPS gateway server with real `openssl`-generated CA/leaf/wrong-SAN certificates and real HTTPS JSON/SSE/redirect/slow MCP upstreams.
3. **Date-sensitive regression test:** Fixed hardcoded `"2026-01-01T00:00:00.000Z"` timestamp in `src/server/features/intelligence/services/OpportunityService.test.ts` — full repository Vitest suite now reports **0 failures** (`635 passed | 1 skipped` files, `6422 passed | 6 skipped` tests).
4. **Playwright browser E2E:** Added and passed `e2e/sam-external-mcp.spec.ts` in real Google Chrome against an isolated disposable D1/R2 dev server (`1 passed, 39.3s`). Writing and running this real E2E test caught and fixed a real production authorization bug affecting `local_noauth` and Cloudflare Access delegated workspaces (`delegated-${userId}` with no `member` row).

> **Scope note:** Phase 2 (WordPress Companion Plugin implementation), Phase 3–5, production migrations, and production external MCP enablement (`SAM_EXTERNAL_MCP_ENABLED=true`) remain **unapproved**.

---

## 1. Verified Git Baseline & Milestone Chain

| Commit          | Summary                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `95aeb143`      | Phase 0 baseline (`feat/sam-mcp-phase-0`) — 8 Phase 0 docs + disposable WordPress harness                    |
| `3fccc22e`      | Phase 1 M1 — Egress hardening (`url-policy.ts`), `cfworker` schema validator, MCP SDK client (`P1-T01..T03`) |
| `1da5dfba`      | Phase 1 M2 — Scoped Drizzle registry, legacy KV quarantine, versioned credentials (`P1-T04..T06`)            |
| `59eb5e95`      | Phase 1 M3 — Default-deny discovery & unified SAM execution gateway (`P1-T07..T08`)                          |
| `06744324`      | Phase 1 M4 — Scoped connection management UI & server functions (`P1-T09`)                                   |
| `bf58427e`      | Phase 1 verification, security, and initial acceptance reports                                               |
| `9ce659e1`      | Phase 1.1 `P1.1-T01` — Threat model + zero-dependency pinned outbound MCP egress gateway                     |
| `697901de`      | Phase 1.1 `P1.1-T02..T03` — Gateway client integration, 20-vector suite, `OpportunityService` date fix       |
| `d4b6d61d`      | Delegated-workspace auth fix, JSDoc typing on gateway modules (`0` lint warnings), Playwright E2E            |
| `3299ac46`      | Test-side narrowing fix in `samExternalMcpGatewayPolicy.test.ts` for `tsc --noEmit`                          |
| _(docs commit)_ | Phase 1.1 security closure report, threat model formatting, and Phase 1 acceptance addendum                  |

- Canonical repository `/home/hatem/projects/SEO-Dashboard`: untouched (`f08297c8`, clean).
- Secondary repository `/media/hatem/Driver E/SEO-Dashboard`: untouched (`30ce79bb`, 71 pre-existing dirty lines).
- Phase 0 worktree `/home/hatem/projects/SEO-Dashboard-phase0-worktree`: untouched (`95aeb143`, clean).
- No Git push, PR creation, merge, or deployment occurred.

---

## 2. P1.1-T01 — Pinned Outbound MCP Egress Gateway

- **Threat model:** [`sam-mcp-phase-1.1-egress-threat-model.md`](./sam-mcp-phase-1.1-egress-threat-model.md)
- **Service & Compose overlay:** `docker/sam-mcp-gateway/{package.json,Dockerfile,headers.mjs,policy.mjs,forwarder.mjs,server.mjs}` and `compose.mcp-gateway.yaml` (mirroring `compose.browser.yaml` conventions; zero npm runtime dependencies, `node:22-alpine`).
- **Container hardening:**
  - Non-root `node` user, `read_only: true`, `tmpfs /tmp:32m`, `cap_drop: ALL`, `no-new-privileges:true`, resource limits (`cpus: 0.5`, `mem_limit: 256m`, `pids_limit: 64`).
  - No public host ports; reachable strictly on internal Docker network `sam_mcp_ipc`.
  - Outbound access strictly on `sam_mcp_egress`.
  - `openseo-sam-browser-bridge` and `openseo-sam-searxng` left completely untouched and unexpanded.
- **Protocol & security invariants:**
  - Resolves DNS once (`{ all: true, verbatim: true }`), rejects if any answer is non-public (IPv4 private/loopback/link-local/CGNAT/reserved/multicast, IPv6 loopback/ULA/link-local/site-local/multicast/documentation/6to4/Teredo, IPv4-mapped IPv6, NAT64 `64:ff9b::/96` and `64:ff9b:1::/48`), fails closed on DNS errors/empty answers.
  - Pins the single vetted IP via custom `https.request` `lookup` with `agent: false`, verifies `socket.remoteAddress` on `connect`/`secureConnect` before sending payload, preserves `Host`, TLS SNI (`servername`), and strict cert verification (`rejectUnauthorized: true`).
  - Blocks `3xx` redirects (`502 REDIRECT_BLOCKED`), enforces `expectedOrigin === targetUrl.origin`, strips `location` and `set-cookie`, rejects `CONNECT` (`405`) and proxy-form URLs (`400`), authenticates callers via SHA-256 `crypto.timingSafeEqual` Bearer token + `x-openseo-caller` allowlist.
  - Enforces body/response/SSE byte caps (`256 KiB` request, `512 KiB` envelope, `1 MiB` default / `2 MiB` max response), connect/idle/total timeouts, global (`16`) and per-origin (`4`) concurrency caps, immediate client-abort propagation, and metadata-only structured logging with zero secret/payload leakage.
  - JSDoc-typed across all 4 `.mjs` modules: `oxlint docker/sam-mcp-gateway/ --type-aware` reports **`0 warnings and 0 errors`**.
  - Docker build verified: `docker build -t open-seo-sam-mcp-gateway:phase1.1-test ./docker/sam-mcp-gateway` (exit `0`).

---

## 3. P1.1-T02 — SAM Gateway Integration & Runtime Policy Matrix

- **Integration files:** `src/server/features/sam/mcp/samExternalMcpGatewayClient.ts`, `src/server/features/sam/mcp/samExternalMcpEgress.ts`, `src/server/features/sam/mcp/samExternalMcpClient.ts`.
- All external MCP network operations (connection testing, MCP initialization, capability discovery, tool listing, tool invocation, catalog refresh, session reinitialization, health checks) pass through `resolveExternalMcpRuntimePolicy` and `createPinnedGatewayFetch`.
- Inspects unspoofable `x-sam-mcp-gateway-error` header for typed error propagation.
- **Zero direct-network fallback:** when `mode === "pinned_gateway"`, gateway outages fail closed (`EGRESS_BLOCKED` / `SERVER_UNAVAILABLE`) without falling back to `globalThis.fetch`.

| Deployment Runtime             | Permitted Policy                                  | Enforcement                                                                                            | Default State                                 |
| ------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| **Self-hosted Docker**         | `pinned_gateway` ONLY                             | Mandatory `openseo-sam-mcp-gateway` over `sam_mcp_ipc`; `workers_platform_https_only` rejected on Node | `SAM_EXTERNAL_MCP_ENABLED=false` (`disabled`) |
| **Local Wrangler / `workerd`** | `pinned_gateway` ONLY                             | `workers_platform_https_only` rejected under `local_noauth` / development                              | `SAM_EXTERNAL_MCP_ENABLED=false` (`disabled`) |
| **Hosted Cloudflare Workers**  | `workers_platform_https_only` OR `pinned_gateway` | Cloudflare Workers edge firewall (`Cloudflare-Workers` UA + hosted non-local auth required)            | `SAM_EXTERNAL_MCP_ENABLED=false` (`disabled`) |

---

## 4. P1.1-T03 — 20-Vector Real-Gateway Security Verification

Unit suite: `src/server/features/sam/mcp/samExternalMcpGatewayPolicy.test.ts` (**68/68 passed**).  
Real-gateway integration suite: `src/server/features/sam/mcp/samExternalMcpGateway.integration.test.ts` (real `createGatewayServer` + real `openssl` CA/leaf/wrong-SAN certs + real HTTPS JSON/SSE/redirect/slow upstreams):

1. `vectors 1-7`: Pins DNS once (rebinding resistant) and blocks private IPv4/IPv6, IPv4-mapped IPv6, NAT64, loopback/link-local, mixed public+private DNS answers, and DNS resolution failure.
2. `vectors 8-11`: Blocks invalid/unsupported URL schemes, `3xx` redirects, cross-origin credential mismatch, and invalid/mismatched TLS certificates.
3. `vectors 12-14`: Enforces gateway Bearer auth, `x-openseo-caller` allowlist, and blocks `CONNECT`, proxy-form URLs, and unknown routes.
4. `vectors 15-17`: Enforces request/response size caps, bounded SSE streaming, oversized SSE cutoff, client abort cancellation, and connect/idle/total timeouts.
5. `vectors 18-20`: Verifies gateway outage fail-closed + recovery (zero direct fallback), full MCP SDK session lifecycle across the gateway, multiple simultaneous isolated connections, and runtime egress policy enforcement.

---

## 5. Additional Defects Caught & Fixed in Phase 1.1

### 5.1 Delegated Workspace Authorization Bug (Caught by Playwright E2E)

- **Symptom:** Real Chrome E2E hit `PERMISSION_DENIED` on both listing and saving connections under `AUTH_MODE=local_noauth`.
- **Root cause:** `ensureDelegatedOrganizationForUser` (`src/server/auth/delegated-organization.ts`) creates an `organization` row with `id = delegated-${userId}` and inserts **no** `member` row, while `SamExternalMcpRepository.assertAuthorizedScope` and `assertCanManageQuarantine` required a `member` row.
- **Fix (`d4b6d61d`):** In `src/server/features/sam/mcp/SamExternalMcpRepository.ts`, when `organizationId === delegated-${actorUserId}`, verify the `organization` row exists (and for project scope, a non-archived `projects` row belonging to that org). Cross-user, missing-org, archived-project, and cross-org project requests remain denied; non-delegated orgs retain strict `member` / role checks.
- **Regression tests:** Added unit tests in `src/server/features/sam/mcp/SamExternalMcpRepository.test.ts` (all passing in `2/2` files, `10/10` tests) and verified end-to-end in real Chrome.

### 5.2 Disposable E2E Encryption Key Wiring

- `scripts/e2e-isolated-server.mjs` now scrubs real `SAM_MCP_CREDENTIALS_ENCRYPTION_KEY`, `AI_CREDENTIALS_ENCRYPTION_KEY`, and `BETTER_AUTH_SECRET` values and generates a fresh per-run ephemeral `SAM_MCP_CREDENTIALS_ENCRYPTION_KEY` via `crypto.randomBytes(32).toString("hex")`.
- `vite.config.ts` forwards that ephemeral key into the isolated `workerd` `vars` strictly inside the validated `mode === "e2e"` block.

### 5.3 Date-Sensitive Regression Failure (`OpportunityService.test.ts`)

- Replaced hardcoded `"2026-01-01T00:00:00.000Z"` in `src/server/features/intelligence/services/OpportunityService.test.ts` (`697901de`) with relative `new Date(Date.now() - 30 * 86_400_000).toISOString()`, eliminating the sole pre-existing full-suite failure.

---

## 6. Final Acceptance Gates (Exact Commands & Results)

| Gate                                      | Command / Scope                                                                                                                                                                                                     | Result                                                                                                                                                                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Targeted SAM/MCP/Security/Regression**  | `pnpm vitest run src/server/features/sam/ src/server/mcp/ src/db/schema-parity.test.ts src/server/lib/audit/url-policy.test.ts src/server/features/intelligence/services/OpportunityService.test.ts --reporter=dot` | **PASS** — `90 passed \| 1 skipped (91)` files, `1329 passed \| 2 skipped (1331)` tests (`24.33s`; skipped file is env-gated live WP suite verified below)                                                                                  |
| **Live WordPress Re-check (Sites A & B)** | `samMcpPhase0WordPress.integration.test.ts` on restarted disposable harness (from `697901de`)                                                                                                                       | **PASS** — `1/1` (`3739ms`); harness stopped cleanly (`Exited (0)`)                                                                                                                                                                         |
| **Gateway Policy Unit Suite**             | `pnpm vitest run src/server/features/sam/mcp/samExternalMcpGatewayPolicy.test.ts --reporter=dot`                                                                                                                    | **PASS** — `1/1` file, `68/68` tests (`400ms`)                                                                                                                                                                                              |
| **Playwright Browser E2E (Real Chrome)**  | `pnpm exec playwright test e2e/sam-external-mcp.spec.ts` (default `channel: "chrome"`, isolated D1/R2 with 86 migrations incl. `0085_sam_external_mcp.sql`)                                                         | **PASS** — `1 passed (39.3s)` (truthful disabled-egress banner, `basic_app_password` save & reload persistence, zero secret leakage in DOM, `dir="ltr"` URLs, Tools/Activity/Rotate drawers, standalone `/sam` scope isolation, disconnect) |
| **Full Repository Vitest Suite**          | `pnpm test --reporter=dot`                                                                                                                                                                                          | **PASS** — `635 passed \| 1 skipped (636)` files, `6422 passed \| 6 skipped (6428)` tests (`174.49s`, **0 failures**)                                                                                                                       |
| **Full Type-Aware Lint**                  | `pnpm lint` (`oxlint . --type-aware`)                                                                                                                                                                               | **PASS** — `0 errors`, `167 warnings` across `2204` files (`0` new warnings; `docker/sam-mcp-gateway/` = `0 warnings, 0 errors`)                                                                                                            |
| **TypeScript Type Check**                 | `pnpm exec tsc --noEmit` (after `samExternalMcpGatewayPolicy.test.ts` narrowing fix)                                                                                                                                | **PASS** — exit `0` (`0` errors)                                                                                                                                                                                                            |
| **Production Build**                      | `NODE_OPTIONS="--max-old-space-size=4096" pnpm build` (`vite build` verified `34.67s`; `tsc --noEmit` verified exit `0` immediately after test-only narrowing fix)                                                  | **PASS**                                                                                                                                                                                                                                    |
| **Docker Gateway Image Build**            | `docker build -t open-seo-sam-mcp-gateway:phase1.1-test ./docker/sam-mcp-gateway`                                                                                                                                   | **PASS** — exit `0`                                                                                                                                                                                                                         |
| **Prettier Formatting Check**             | `prettier --check` across all Phase 1.1 files + reports                                                                                                                                                             | **PASS**                                                                                                                                                                                                                                    |
| **Docker Service Health**                 | `docker ps -a`                                                                                                                                                                                                      | `openseo-dev-app`, `openseo-sam-browser-bridge`, `openseo-sam-searxng` all `Up 6 hours (healthy)`; `openseo-wp-mcp-phase0-{site-a,site-b,db}` all `Exited (0)`                                                                              |

---

## 7. Delegation Note

- AlphaCode CLI (`v1.1.52`, sole configured provider `alphacloud`) was invoked for Phase 1.1 Tasks 1 and 2 via `relay.mjs` and returned HTTP `429 Too Many Requests` twice consecutively (`task-712` left partial gateway files with 7 defects that were fixed and reviewed; `task-768` modified 0 files in 46s).
- Per the Two-Strike Rule, remaining Phase 1.1 implementation, security verification, E2E testing, and closure reporting were executed directly in this session.

---

## 8. Remaining Items Before Production Enablement / Phase 2

- **Phase 2 (separate approval required):** Implement the minimal GPL-2.0-or-later OpenSEO WordPress Companion Plugin for true read-only abilities (`site/object identity`, content inventory, Rank Math/Yoast reads, Elementor ownership detection) and WordPress-specific onboarding UI.
- **Public HTTPS & Multisite staging:** Validate against a real public HTTPS WordPress endpoint and Multisite network before enabling `SAM_EXTERNAL_MCP_ENABLED=true` in production.
- **Production egress deployment:** Deploy `compose.mcp-gateway.yaml` with a rotated `SAM_MCP_GATEWAY_TOKEN` only when approved for self-hosted Docker rollout.

**Phase 1.1 Security Closure is COMPLETE. Stopping here — zero pushes, PRs, merges, deployments, production migrations, or Phase 2 work started.**
