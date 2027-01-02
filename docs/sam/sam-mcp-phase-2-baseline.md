# SAM Universal MCP & WordPress Integration — Phase 2 Baseline

**Date:** 2027-01-01  
**Phase:** Phase 2 — WordPress Read Integration & OpenSEO WordPress Companion Plugin  
**Worktree:** `/home/hatem/projects/SEO-Dashboard-phase2-worktree`  
**Branch:** `feat/sam-mcp-phase-2` (branched from verified Phase 1.1 checkpoint `39381b3c50f53cacf075a4ba6df3e92f6c27cfc1`)  
**Default Feature Posture:** `SAM_EXTERNAL_MCP_ENABLED = false` (`mode: "disabled"`)

---

## 1. Verified Git Checkpoint & Worktree Isolation

| Ref                                           | Full SHA                                   | Status                                |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------- |
| Phase 0 baseline (`feat/sam-mcp-phase-0`)     | `95aeb14381f9e73b9a62f07c43863b978f9528be` | Verified ancestor, untouched worktree |
| Phase 1 checkpoint                            | `bf58427e485cc9bb0f8ae0243402baab2d849617` | Verified ancestor                     |
| Phase 1.1 `P1.1-T01`                          | `9ce659e10679d326eff46e60b0c22474292ee309` | Verified ancestor                     |
| Phase 1.1 `P1.1-T02..T03`                     | `697901de6dc8b36c875dff3996e977c13dba9e4b` | Verified ancestor                     |
| Phase 1.1 E2E + delegated auth + typing       | `d4b6d61d2a915234b2c8e547951239219f9a9f84` | Verified ancestor                     |
| Phase 1.1 policy test narrowing               | `3299ac46654fc058b3d9c2f2b8fb0ef21b7de5ac` | Verified ancestor                     |
| Phase 1.1 final HEAD (`feat/sam-mcp-phase-1`) | `39381b3c50f53cacf075a4ba6df3e92f6c27cfc1` | Verified ancestor, preserved          |
| Phase 2 worktree (`feat/sam-mcp-phase-2`)     | `39381b3c50f53cacf075a4ba6df3e92f6c27cfc1` | Isolated new worktree                 |

- Canonical repository `/home/hatem/projects/SEO-Dashboard`: untouched (`f08297c8`).
- Secondary repository `/media/hatem/Driver E/SEO-Dashboard`: untouched (`30ce79bb`).
- Phase 1 worktree `/home/hatem/projects/SEO-Dashboard-phase1-worktree`: preserved (note: had CRLF-only line-ending diff markers on `scripts/e2e-isolated-server.mjs` and `vite.config.ts` with empty `git diff --ignore-cr-at-eol`; left untouched).
- `pnpm install --frozen-lockfile --offline`: exit `0` (`979` cached packages reused in `43.9s`).

---

## 2. Mandatory Pre-Implementation Verification Results (on `39381b3c`)

| Check                                                      | Evidence                                                                                                                                                                                                                                                          | Result                                                                                                                                                                                                                |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Default egress policy**                                  | `resolveExternalMcpEgressPolicy({})`                                                                                                                                                                                                                              | `{ enabled: false, mode: "disabled" }` — **PASS**                                                                                                                                                                     |
| **Egress & 20-vector gateway suite**                       | `pnpm vitest run src/server/features/sam/mcp/samExternalMcpEgress.test.ts src/server/features/sam/mcp/samExternalMcpGateway.integration.test.ts`                                                                                                                  | `2/2` files, `16/16` tests (`2.93s`) — **PASS**                                                                                                                                                                       |
| **Live WordPress Sites A & B through real pinned gateway** | `createGatewayServer` (test-only loopback opt-in; production hardcodes `allowInsecureHttpForTests: false`) + `createPinnedGatewayFetch` + `@modelcontextprotocol/sdk` `StreamableHTTPClientTransport` against `http://127.0.0.1:18081` & `http://127.0.0.1:18082` | `gatewayForwardCount: 18`, `originsSeen: ["http://127.0.0.1:18081", "http://127.0.0.1:18082"]`; `webmastery-site-toolkit-for-mcp/list-posts` returned `isError: false` with distinct content on both sites — **PASS** |
| **Unauthorized ability denial via gateway**                | Site A `sam_seo_reader` calling `webmastery-site-toolkit-for-mcp/list-posts` through gateway                                                                                                                                                                      | `isError: true` (server-side denied) — **PASS**                                                                                                                                                                       |
| **Unexpected Elementor tool denial**                       | `isExternalMcpReadTool` on `elementor-enable-elementor-abilities`                                                                                                                                                                                                 | `false` (denied) — **PASS**                                                                                                                                                                                           |
| **Cross-origin mismatch rejection**                        | Site B target URL with `expectedOrigin` set to Site A origin                                                                                                                                                                                                      | HTTP `400`, `x-sam-mcp-gateway-error: INVALID_ENDPOINT` — **PASS**                                                                                                                                                    |
| **Zero direct-network fallback on gateway outage**         | Stopped `createGatewayServer`, invoked `createPinnedGatewayFetch`                                                                                                                                                                                                 | Failed closed with `EGRESS_BLOCKED` — **PASS**                                                                                                                                                                        |
| **Exact `39381b3c` build (`vite build && tsc --noEmit`)**  | `NODE_OPTIONS="--max-old-space-size=4096" pnpm build`                                                                                                                                                                                                             | **PASS** — exit `0` (`vite build` `2m 51s`, `tsc --noEmit` `0` errors)                                                                                                                                                |

### Existing Phase 1.1 Playwright Evidence & Limitations

- `e2e/sam-external-mcp.spec.ts` verified truthful disabled-egress banner, `basic_app_password` save & reload persistence, zero DOM secret leakage, `dir="ltr"` URLs, Tools/Activity/Rotate drawers, standalone `/sam` scope isolation, and disconnect.
- **Limitations addressed in Phase 2:** Did not exercise an enabled test-mode pinned gateway talking to WordPress, Companion Plugin ability discovery, site identity confirmation, SEO metadata inspection, Arabic RTL WordPress reads, or gateway outage recovery in the browser.

---

## 3. Reconciliation with `SAM-Universal-MCP-Platform-Master-Plan.md`

- Preserves universal MCP core (WordPress-specific logic lives exclusively in `wordpress/openseo-wordpress-companion/`, `src/server/features/sam/wordpress/`, normalized `sam_wordpress_*` tables, and WordPress onboarding UI extensions).
- Enforces `analysis_only` execution mode — zero writes, drafts, updates, publishing, scheduling, Elementor mutations, or autonomous execution.
- Keeps external tool responses framed as untrusted data and enforces authorization strictly server-side through the existing unified execution lifecycle (`SamExternalMcpExecutionService`).
- Preserves Arabic RTL & English LTR support, project/owner isolation, free-first/cache-first SEO research, and standalone SAM operation without WordPress/GSC/GA4 credentials.

---

## 4. Local Environment Tooling

- `codex-cli 0.180.0` (`/home/hatem/.local/bin/codex`, authenticated via ChatGPT)
- `php 8.3.6 (cli)` (`/usr/bin/php`)
- `zip`, `python3`, `openssl`, `docker` available
- Upstream cached verified artifacts reused read-only from `/home/hatem/projects/SEO-Dashboard-phase0-worktree/tests/fixtures/wordpress-mcp/artifacts/` (`mcp-adapter-0.7.4.zip`, `webmastery-3.2.2.zip`, `wordpress-seo.28.0.zip`, `elementor.4.4.6.zip`, `seo-by-rank-math.1.0.285.zip`).
