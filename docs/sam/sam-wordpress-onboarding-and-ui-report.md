# SAM WordPress Onboarding & Management UI Report (Phase 2)

**Date:** 2027-01-02  
**Requirement:** `P2-T07` — Extend existing Project Settings & Standalone SAM MCP UI (no duplicate dashboard).

---

## 1. Reused & Extended Components

| Layer            | Files                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared contracts | `src/shared/samExternalMcp.ts`, `src/shared/samWordPressEndpoint.ts`, `src/shared/samWordPressInputs.ts`                                                 |
| Server functions | `src/serverFunctions/samCapabilities.ts` (`getWordPressSiteCapabilitiesFn`, `verifyWordPressSiteIdentityFn`, `inspectWordPressReadPreviewFn`)            |
| Handlers         | `src/server/features/sam/wordpress/samWordPressCapabilitiesHandler.ts`                                                                                   |
| UI components    | `src/client/features/sam/skills/SamExternalMcpPanel.tsx`, `SamExternalMcpConnectionCard.tsx`, `SamWordPressDetailsDrawer.tsx`, `SamWordPressPreview.tsx` |

---

## 2. Implemented Onboarding Flow

1. User selects Project Settings (`#external-mcp`) or Standalone `/sam` → `"Skills & MCP"`.
2. Selects **Connection type:** `WordPress (Companion Plugin)` (defaults authentication to `basic_app_password`).
3. Expands **WordPress setup checklist** (install Companion + MCP Adapter `0.7.4+`, create `openseo_seo_reader` user, generate Application Password, test/refresh/grant/verify).
4. Enters **WordPress site URL** (`dir="ltr"`, preserves subdirectory path) and chooses **Permalink mode** (`Pretty /wp-json/openseo-mcp/v1/mcp` or `Plain /?rest_route=/openseo-mcp/v1/mcp`). Endpoint URL computes deterministically and validates HTTPS-only with zero credentials/query/fragment smuggling.
5. Enters username and Application Password (encrypted at rest via versioned `:sam-mcp-credentials-v1`, **never** returned to the browser or rendered in DOM).
6. Saves connection (starts `disabled` / `analysis_only`).
7. Clicks **Test** and **Refresh catalog** (discovers all 9 `openseo-*` tools, all starting `ungranted`).
8. Opens **Tools** drawer and explicitly clicks **Allow read** per desired ability (default-deny).
9. Clicks **Enable** (re-probes health under pinned gateway).
10. Opens **WordPress details** → **Verify site identity** → persists and displays WordPress/PHP/Adapter/Companion/contract versions, locale, timezone, multisite/subdirectory badges, `last_verified_at`, detected SEO plugins & builders (with explicit Elementor ownership warning), eligible content types, and 9-ability status matrix (`Granted`, `Discovered · needs grant`, `Missing`, `Schema changed · needs review`, `Blocked`).
11. Runs **Read-only inspection preview** (`List posts`, `Read post`, `Inspect SEO metadata`, `Inspect internal links`, `Inspect builder`) with `dir="auto"` content, `dir="ltr"` URLs, and untrusted-data provenance notice.

---

## 3. Multi-Site, Isolation & RTL Guarantees

- Multiple WordPress websites supported per project; `site_identity_hash` binds canonical `(site_url, home_url, blog_id, is_multisite)` and verifies endpoint origin + subdirectory path match.
- Standalone `/sam` owner connections remain strictly isolated from project connections (verified in both Playwright E2E specs).
- Arabic RTL safe: URLs, tool slugs, versions, and numeric post IDs use `dir="ltr"`; content/titles/previews use `dir="auto"`; table captions, `aria-expanded`, `aria-controls`, `role="status"`, and `role="alert"` support accessible navigation.
- Disabled-by-default posture: when `SAM_EXTERNAL_MCP_ENABLED` is `false`, the panel displays the truthful warning banner and blocks live probes/tool calls.

---

## 4. Browser E2E Verification Evidence

- **`e2e/sam-wordpress-read.spec.ts` (real Chrome, `OPENSEO_E2E_WP_FIXTURE=1`):** **PASS (`1 passed, 1.2m`, test `27.2s`)** — verified onboarding, permalink builder switch, D1 save/reload, zero secret leakage, real pinned gateway + TLS, `Test` + `Refresh catalog`, explicit `Allow read` grants, `Enable`, `Verify site identity`, Yoast + Elementor warnings, EN + Arabic RTL previews, standalone `/sam` isolation, gateway outage fail-closed error, credential revocation, and disconnect.
- **`e2e/sam-external-mcp.spec.ts` (real Chrome, default disabled mode):** **PASS (`1 passed, 46.1s`)** — verified truthful disabled-egress banner, `"Read-only"` badge, encrypted save/reload, zero secret leakage, drawers, standalone isolation, and disconnect.
- **Real D1 Bug Caught by E2E & Fixed:** `samExternalMcpRepositoryQueries.ts` previously batched 6 rows via `UNION ALL`, triggering `D1_ERROR: too many terms in compound SELECT` in real Miniflare D1. Fixed to emit one guarded `SELECT ... WHERE EXISTS (...)` per row (zero `UNION ALL`, SQLite/D1/PG compatible).
