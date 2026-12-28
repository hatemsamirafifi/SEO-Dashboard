# OpenSEO — SAM-3B Capability Audit

- **Date:** 2026-12-28
- **Reference SAM-3A Candidate SHA:** `30ce79bb798f39691efb3c43cac9f1a91ef1c3a8`
- **Reference Candidate Tree SHA:** `b058cf000c8219406ad8f40dd3b25832c9894925`
- **Base Commit (`origin/main` parity):** `45ff7f6e52fb2ee97a27eddf22b7c31eec64531d` (`origin/main` = `424670b66e76974d365f0634746c53556b501e54`, 0 diff)
- **Branch:** `feat/keyword-intelligence-and-providers` (8 local SAM-3/3A commits preserved)
- **Concurrent Unrelated Dirty Files Preserved:** 45 (zero touched; `compose.dev.yaml`, `.env*`, SE Ranking, KGR, GSC, keywords, `seo-data`, `seranking`)
- **Database Migrations:** `85/85` applied (latest: `0084_kgr_brightdata.sql`; `OPENSEO_ALLOW_AUTO_MIGRATE=false`; optional migration `0085` NOT created)
- **Frozen Market-Level KD Artifacts:** `249/249` SHA-256 hashes match; Engine C remains `inactive_blocked` (`numericKd: null`)

---

## 1. Existing Infrastructure & Reuse Audit

| Component                   | Existing Implementation Reused                                                                                                     | SAM-3B Finding / Action                                                                                                                                                                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI Agent DO Runtime         | `SamChatAgent.ts` (`@cloudflare/think` `0.12.1`)                                                                                   | Reused. Fixed 3 real automatic-continuation bugs (see Section 3) without introducing parallel agent frameworks.                                                                                                                                                                                                 |
| Standalone Sessions         | `samStandaloneSessionStore.ts`, `samChatAuth.ts`, `src/routes/_app/sam.tsx`                                                        | Reused. KV-backed, `standalone_` prefix, org+user fail-closed auth, structurally excludes project/GSC/GA4/paid tools.                                                                                                                                                                                           |
| Execution Profiles & Guards | `samExecutionProfile.ts`, `samProgressGuard.ts`, `samTaskLifecycle.ts`, `samAutoContinuation.ts`                                   | Reused. Confirmed `unlimited` sets `totalTurnMs: undefined`, `maxSegments: null`, `autoContinue: true`; never passes `Infinity`. Fixed `hasPendingCursors` runaway loop on exploratory `crawl_website` batches.                                                                                                 |
| Open-Web Research & Crawl   | `samWebResearchTools.ts`, `samWebSearch.ts`, `samWebCrawl.ts`, `samCrawlCursor.ts`, `samSafeFetch.ts`, `samDuckDuckGoSearch.ts`    | Reused. Extracted & hardened `runAuthorizedWebSearch` into `src/server/features/sam/research/samWebSearch.ts` (re-exported from `samWebResearchTools.ts` to resolve `max-lines`) with EN/AR language forwarding, URL deduplication across engines, `unresponsiveEngines`, 22s timeout, and honest DDG fallback. |
| Headless JS Rendering       | `docker/sam-browser-bridge/*`, `compose.browser.yaml`, `samBrowserBridgeClient.ts`                                                 | Reused. Added clean JSDoc typing across all 6 `.mjs` files (**333 -> 11 warnings, 0 errors**, zero suppressions). Wired `.dev.vars` visibility for local `workerd`.                                                                                                                                             |
| Custom Skills System        | `samSkills.ts`, `samSkillParser.ts`, `samSkillRepository.ts`, `samSkillOrchestrator.ts`, `builtin/human-first-seo-writer/SKILL.md` | Reused as-is (`env.KV` durability verified; migration `0085` deferred).                                                                                                                                                                                                                                         |
| External MCP Adapter        | `samExternalMcpClient.ts`, `samExternalMcpStore.ts`, `SamExternalMcpPanel.tsx`                                                     | Reused as-is. Enforces `normalizeAndValidateStartUrl` SSRF, manual redirect rejection, AES-GCM credential encryption, allow/blocklists, write approval gates, tenant isolation, untrusted output framing, and audit logging.                                                                                    |
| GSC & Provider Governance   | `GscService.ts`, `outbound-governance.ts`, `data-router.ts`                                                                        | Reused as-is; zero live GSC queries or paid SEO provider calls executed in SAM-3B.                                                                                                                                                                                                                              |

---

## 2. SearXNG Infrastructure & Network Audit

- **Pre-existing container inspected:** `searxng` (`127.0.0.1:8888->8080/tcp`, network `n8n_sandbox-net`, bind-mounting `/media/hatem/Driver E/n8n/searxng-settings.yml`).
  - Owned by unrelated `n8n` stack — **left completely untouched**.
  - Missing `general.contact_url` (preventing `wikipedia` and `wikidata` engine registration).
  - Used host stub DNS (`127.0.0.53`), producing `Temporary failure in name resolution` and engine timeouts (`0` results for both EN and AR queries).
- **Additive hardened service added:** `compose.searxng.yaml` + `docker/sam-searxng/settings.yml` + `docker/sam-searxng/sitecustomize.py` (reusing already-cached `ghcr.io/searxng/searxng:latest`, zero edits to `compose.dev.yaml`).
  - Zero published host ports (`sam_search_ipc` internal-only + `sam_search_egress` isolated bridge).
  - `cap_drop: [ALL]`, `no-new-privileges:true`, `cpus: "1.0"`, `mem_limit: "512m"`, `pids_limit: 128`, read-only config mounts, bounded `tmpfs`.
  - Root cause solved cleanly: `curl_cffi`'s bundled resolver ignores `/etc/resolv.conf` `options use-vc`, causing DNS timeouts under host UDP/53 packet loss. `sitecustomize.py` resolves hostnames via Python glibc `socket.getaddrinfo(..., AF_INET)` (honoring `use-vc`, 600s positive TTL cache, zero negative caching) and injects `CurlOpt.RESOLVE` + `CurlOpt.IPRESOLVE = 1`.
  - Upstream engines returning CAPTCHA/rate-limit/access-denied or low-relevance spam (`brave`, `duckduckgo`, `google`, `qwant`, `bing`, `startpage`, `yahoo`) are cleanly disabled rather than bypassed; `google cse`, `wikipedia`, and `wikidata` remain active.
  - Confirmed live EN (`HTTP 200`, `1,492ms`, `20` results, `unresponsive=[]`) and AR (`HTTP 200`, `2,315ms`, `20` results, `unresponsive=[]`).
- **Critical `workerd` Env Binding Discovery:**
  - When local gitignored `.dev.vars` exists, `@cloudflare/vite-plugin` loads Worker `env` bindings from `.dev.vars` instead of Docker Compose container `process.env`.
  - Resolved by mirroring `SEARXNG_BASE_URL`, `SAM_BROWSER_BRIDGE_URL`, and `SAM_BROWSER_BRIDGE_TOKEN` into gitignored `.dev.vars` (token redacted, zero tracked `.env*` files modified) and documenting this in `compose.browser.yaml` and `compose.searxng.yaml`.

---

## 3. Remaining Execution Limits & Automatic Continuation Audit

### Bugs Found & Fixed in `SamChatAgent.ts`, `samAutoContinuation.ts`, and `samTraceBroadcast.ts`

1. **Admitted-turn deadlock on continuation:** `onChatResponse` previously called `void this.continueLastTurn(...)` directly inside Think's `admittedTurnContext` `AsyncLocalStorage`, which throws `_assertNotInsideAdmittedTurn`. Fixed by scheduling an idempotent Cloudflare DO alarm (`this.schedule(new Date(Date.now() + 250), "runScheduledContinuation", payload)`), verified with Zod (`samScheduledContinuationPayloadSchema`), gated on `state === "checkpointed"` and `!isTaskCancelled(taskId)`, and cleared on `POST .../task/cancel`.
2. **Dropped continuation prompt:** `cont.continuationPrompt` was previously discarded instead of passed to `continueLastTurn` and injected in `beforeTurn`. Fixed via `samContinuationPrompt` extraction (`extractContinuationPromptFromBody`, max 4,000 chars).
3. **Missing segment-pause markers & reconnect replay:** `beforeStep` did not call `this.generation.markSegmentPause("tool_budget" | "step_budget")` when `samStepToolChoice` triggered synthesis; `onChatError` could emit premature error notes on planned pauses; `samTraceBroadcast.ts` omitted `task` snapshot on HTTP GET `/trace`, `sam_trace_request`, and WS `onConnect`. All three fixed.
4. **Runaway continuation on exploratory crawl cursors (caught live in Workload 1):** `evaluateAutoContinuation` previously forced continuation on ANY pending `datasetCursors` entry even when `outcome.pauseReason === null` and the model had already completed its deliverable. Fixed so `pauseReason === null` forces continuation only for explicit `process_complete_dataset*` exhaustive dataset cursors, while exploratory `crawl_website` cursors remain preserved whenever a real segment pause occurs.

### Remaining Execution Limit Inventory

| Limit / Parameter                                                                                         | Value / Scope                        | Classification            | Behavior                                                                                                                    |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `totalTurnMs` (`unlimited` / `deep_research`)                                                             | `undefined` (omitted)                | Removed                   | No fixed total logical-task duration ceiling; never passes `Infinity`.                                                      |
| `totalTurnMs` (`balanced`)                                                                                | `240,000 ms`                         | Intentional profile cap   | Everyday fast turns only; configurable via `AI_AGENT_MAX_TURN_MS`.                                                          |
| `maxSegments` (`unlimited`)                                                                               | `null`                               | Removed                   | No fixed total segment ceiling unless user sets `maxLogicalSegments`.                                                       |
| `maxSegments` (`deep_research`)                                                                           | `8`                                  | Configurable profile cap  | Env-tunable via `AI_AGENT_DEEP_MAX_SEGMENTS`.                                                                               |
| `segmentSteps` / `segmentToolCalls`                                                                       | `48` / `32` per segment              | Physical segment bound    | Triggers checkpoint + automatic continuation via DO alarm.                                                                  |
| `stepTimeoutMs` / `chunkTimeoutMs`                                                                        | `180,000` / `90,000 ms`              | Stall safeguard           | Detects genuine hung provider/stream without capping multi-segment task duration.                                           |
| `maxBudgetUsd` / no-progress / repeated-tool guard                                                        | User-set / 2 stagnant / 3 identical  | Safety safeguard          | Halts infinite loops and runaway spend cleanly.                                                                             |
| `crawl_website` `batchSize`                                                                               | Default `15`, max `40` per call      | Per-call segment bound    | Unlimited continuation across batches via opaque cursor; explicit user `maxTotalPages` respected; honest coverage metadata. |
| `SAM_GSC_AGENT_ROW_LIMIT` / `SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT` / `SAM_KEYWORD_RESEARCH_AGENT_ROW_LIMIT` | `50` / `150` (48KB) / `25` per seed  | Per-call transcript bound | Full dataset coverage via `process_complete_dataset` auto-pagination + cursor reconciliation.                               |
| `SEARXNG_TIMEOUT_MS`                                                                                      | `22,000 ms`                          | Per-request stall bound   | Falls back cleanly to DDG HTML; honest unavailable on block/failure.                                                        |
| `web_browse` timeout                                                                                      | Default `15,000 ms`, max `30,000 ms` | Per-page render bound     | Ephemeral Chromium context cleaned up on abort/timeout.                                                                     |

---

## 4. Lint Warning Reconciliation (Pre-SAM-3B vs SAM-3B)

From `candidate-oxlint.json` (`30ce79bb`, `oxlint . --type-aware`):

| Bucket                                                                                              | SAM-3A (`30ce79bb`) | SAM-3B Root Cause / Remediation                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------- | ------------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Errors                                                                                              |                 `0` | Maintained at **`0`**.                                                                                                                                                                                                                                                                                                                             |
| `docker/sam-browser-bridge/*.mjs`                                                                   |               `333` | Untyped Node ESM scanned by root `oxlint --type-aware`. Added clean JSDoc types referencing `@playwright/test` (**zero suppressions**) -> dropped to **`11`** (all 11 strictly on `import { chromium } from "playwright-core"` in `server.mjs`, since `playwright-core` is installed inside the bridge container rather than root `node_modules`). |
| Pre-existing SAM-2 (`SeoActionService.ts`: 1, `samChatTools.ts`: 2)                                 |                 `3` | Pre-existing prior to SAM-3; left untouched.                                                                                                                                                                                                                                                                                                       |
| SAM-3 / SAM-3A / SAM-3B `.ts` / `.tsx` files                                                        |                 `0` | **`0`** warnings.                                                                                                                                                                                                                                                                                                                                  |
| Pre-existing non-SAM files (`seranking/`, `mangools/`, `brightdata/`, `serper/`, `keywords/`, etc.) |               `160` | Outside SAM scope; preserved untouched.                                                                                                                                                                                                                                                                                                            |
| **Total warnings**                                                                                  |           **`496`** | Reduced by **322 warnings** to **`174`** (confirmed by overlay-free repo-wide `oxlint . --type-aware` Gate 3: `rc: 0`, `errors: 0`).                                                                                                                                                                                                               |

---

## 5. External MCP Security Audit & Status

- **Implementation:** `src/server/features/sam/mcp/samExternalMcpClient.ts`, `samExternalMcpStore.ts`, `src/client/features/sam/SamExternalMcpPanel.tsx`.
- **Verified controls (deterministic suite):** `normalizeAndValidateStartUrl` SSRF rejection, manual redirect blocking, AES-GCM credential encryption at rest, public redaction (`credentialCiphertext` never exposed), org tenant isolation, tool allowlist/blocklist, write/paid approval gates, untrusted remote description/output sanitization, outbound AI governance, and secret-free audit logs.
- **Live Endpoint Availability:** No explicitly authorized controlled public read-only MCP endpoint exists in this environment.
- **Live Status:** **`BLOCKED_EXTERNAL_DEPENDENCY`** (never weakened SSRF or pointed at unauthorized third-party servers).

---

## 6. Storage & Hardware Safety Audit

- **Active Wrangler state:** `/home/hatem/openseo-wrangler-state/` on `/dev/sdb4` (`ext4`, **48 GiB free**), bind-mounted to `/app/.wrangler` via additive `/home/hatem/openseo-wrangler-state/compose.ssd-override.yaml`.
- **Verified backups on SSD:**
  - `/home/hatem/backups/openseo-d1-recovery-2026-12-27/recovery-candidate/recovered-final.sqlite` (`2,018,078,720` bytes, Option 3B zero-loss recovery, `1,056,838 / 1,056,838` GSC rows)
  - `/home/hatem/backups/openseo-d1-recovery-2026-12-27/recovery-candidate/option-3b-provenance.json`
  - `/home/hatem/backups/openseo-repo-backup-2026-12-28/SEO-Dashboard/` (`repo-backup-sha256.txt`, `chmod 700` parent, `git fsck --no-dangling` clean)
- **Original failing HDD (`/dev/sda2`, `ntfs3`, 93% full):** Repository working tree still resides on `/dev/sda2`; original HDD D1 database and offline backups remain untouched. Safe relocation plan documented in `docs/sam/sam-3b-final-release-acceptance-report.md` (requires explicit owner approval before cutover).
- **Pre-live D1 integrity:** `PRAGMA quick_check = ok` (`56.2s`, `mmap_size=0`), `85/85` migrations applied.
- **Test data independence:** All SAM-3B live verification targeted generic public websites (`https://hono.dev`) with zero dependency on SMS or any customer project domain; zero historical GSC data, project memory, or rank tracking altered.
