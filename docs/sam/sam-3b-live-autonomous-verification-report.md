# OpenSEO — SAM-3B Live Autonomous Verification Report

- **Date:** 2026-12-28
- **Environment:** Local Docker stack on healthy `/dev/sdb4` SSD (`http://127.0.0.1:3101`)
  - `openseo-dev-app`: healthy (`SEARXNG_BASE_URL=http://sam-searxng:8080`, `SAM_BROWSER_BRIDGE_URL=http://sam-browser-bridge:4310`)
  - `openseo-sam-searxng`: healthy (zero published host ports, `sam_search_ipc` + `sam_search_egress`, glibc TCP DNS `CurlOpt.RESOLVE` hook)
  - `openseo-sam-browser-bridge`: healthy (non-root `pwuser`, read-only rootfs, `cap_drop: ALL`, `no-new-privileges:true`, zero published host ports)
- **Model Provider / Model:** `ollama_cloud` / `glm-5.3`
- **Live Telemetry Archive (SSD, outside Git):** `/home/hatem/backups/openseo-d1-recovery-2026-12-27/live-acceptance-sam3b/`
- **Authorized Remaining Allocation (SAM-3B):** `27` requests · `448,686` input tokens · `105,136` output tokens · `$0` paid SEO spend · `0` live GSC queries

---

## 1. Bounded Live Inference Budget Ledger

| Workload                                                                          | Session ID                                        | Profile / Mode                   |      Requests |            Input Tokens |          Output Tokens |  Elapsed |     Paid SEO Delta | Terminal State                                                                                              |
| --------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------- | ------------: | ----------------------: | ---------------------: | -------: | -----------------: | ----------------------------------------------------------------------------------------------------------- |
| **Workload 1 — Standalone `human-first-seo-writer` + Multi-Segment Continuation** | `standalone_8291ffd3-0e59-4fdf-b718-735042f62fb2` | `unlimited` / `external_website` |          `13` |               `391,750` |               `20,029` | `205.5s` |     `$0` (0 delta) | `cancelled` (by 85% budget guard at `segmentIndex: 5` after all 13/13 deliverables + v2 revision persisted) |
| **Workload 4 — Compact Live SearXNG EN+AR + `web_browse` Smoke**                  | `standalone_655ae953-ce74-4d91-a493-155182e356a6` | `unlimited` / `external_website` |           `2` |                 `5,973` |                  `296` |  `57.6s` |     `$0` (0 delta) | `completed` (`segmentIndex: 0`)                                                                             |
| **Total SAM-3B Used**                                                             | —                                                 | —                                | **`15 / 27`** | **`397,723 / 448,686`** | **`20,325 / 105,136`** |        — | **`$0` (0 delta)** | **Stopped inside cap**                                                                                      |
| **Remaining Headroom**                                                            | —                                                 | —                                |      **`12`** |            **`50,963`** |           **`84,811`** |        — |           **`$0`** | —                                                                                                           |

> **Combined SAM-3A + SAM-3B Lifetime Live Inference:** `28 / 40` requests · `549,037 / 600,000` input tokens · `35,189 / 120,000` output tokens · `$0` paid SEO spend · `0` additional live GSC queries in SAM-3B.

---

## 2. Direct Free Web Search Verification (`openseo-sam-searxng`)

Executed from inside `openseo-dev-app` to `http://sam-searxng:8080/search?format=json`:

| Language | Query                           |  HTTP |   Latency | Results | `unresponsive_engines` | Sample Genuine Public URLs                                                                                                                                                                                                 |
| -------- | ------------------------------- | ----: | --------: | ------: | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `en`     | `hono web framework vs express` | `200` | `1,492ms` |    `20` | `[]`                   | `https://medium.com/.../hono-vs-express...`, `https://vercel.com/i/hono-vs-express`, `https://alexcloudstar.com/blog/honojs-vs-express-2026/`, `https://kanopylabs.com/blog/hono-vs-elysia-vs-express-for-bun`             |
| `ar`     | `تحسين محركات البحث للمبتدئين`  | `200` | `2,315ms` |    `20` | `[]`                   | `https://developers.google.com/search/docs/fundamentals/seo-starter-guide?hl=ar`, `https://abdallah-bakhit.com/blog/...`, `https://www.youtube.com/playlist?list=...`, `https://ryhanaagency.sa/seo-basics-for-beginners/` |

---

## 3. Live Workload 1 — Standalone `human-first-seo-writer` & Live Automatic Continuation (`segmentIndex: 0 → 5`)

- **Target public website:** `https://hono.dev` (zero OpenSEO project created — `projects` stayed `11`; zero GSC, GA4, saved keywords, or paid SEO providers)
- **Session / Task / Turn IDs:**
  - `sessionId`: `standalone_8291ffd3-0e59-4fdf-b718-735042f62fb2`
  - `taskId`: `task_02548def-897c-4d1f-9a09-a7b2f21d52aa`
  - `turnIds`: `turn_my6kwe3o_4vp2nv`, `turn_my6kxo9i_24r80t`, `turn_my6kxte1_jmkkdk`, `turn_my6kz9x1_ark1eq`, `turn_my6kzjpy_vs91sv`, `turn_my6kzp26_qmeza4`
- **Skill dynamically loaded from `env.KV`:** `[{"slug":"human-first-seo-writer","version":"1.0.0"}]` (activated via Skills & MCP UI `Run` button)
- **Live Automatic Continuation Proof (`workerd` Cloudflare DO alarms):**
  - Observed state progression: `planning (seg 0)` → `waiting_for_tool` → `researching (11 tools)` → **`checkpointed (seg 1)`** → **`resuming (seg 1)`** → `checkpointed (seg 2)` → `resuming (seg 2)` → `researching (16 tools, 40/69 crawled)` → `checkpointed (seg 3)` → `resuming (seg 3)` → `checkpointed (seg 4)` → `resuming (seg 4)` → `checkpointed (seg 5)` → **`cancelled (seg 5)`**.
  - **5 unique assistant messages** (`uniqueAssistantMessageIds: 5`, `40,568` chars persisted, zero duplicate message IDs).
  - **Mid-task browser reload test (`page.reload()` at `segmentIndex: 1`, `state: "resuming"`):** `taskBefore` and `taskAfter` matched 100% (`taskId`, `segmentIndex: 1`, `completedToolsCount: 11`, `datasetRetrieved: 15/69`, `activeSkills: ["human-first-seo-writer@1.0.0"]`).
  - **Live cancellation + alarm cleanup:** At `curIn = 391,750`, the harness's 85% budget guard called `POST .../task/cancel`, which cancelled the pending `runScheduledContinuation` alarm and transitioned cleanly to `state: "cancelled"` (`canResume: false`, `canCancel: false`).
- **Tools observed (`16` completed):** `inspect_robots`, `discover_sitemap`, `crawl_website` (`15` pages then `40/69` pages; 2 calls failed cleanly when LLM passed malformed/truncated cursor strings), `extract_keyword_ideas`, `web_fetch`, `analyze_content_gap`, plus `web_search` / `research_serp` / `discover_competitors` / `web_browse` (which ran before the `.dev.vars` fix and honestly reported unavailable instead of fabricating data).
- **13/13 `human-first-seo-writer` deliverables persisted (draft-only, zero fabricated metrics):**
  - `## 1) Research Findings` through `## 13) Data Limitations`
  - Expanded v2 article integrating the 40-page crawl + verified internal link table + ready-to-paste JSON-LD (draft only) + `Revision Changelog (v1 → v2)` + `Final Session Close-Out & Deliverable Index`.
- **Two real defects caught & remediated right after Workload 1:**
  1. `.dev.vars` did not mirror `SEARXNG_BASE_URL`, `SAM_BROWSER_BRIDGE_URL`, `SAM_BROWSER_BRIDGE_TOKEN` for `workerd` (fixed & verified live in Workload 4).
  2. `evaluateAutoContinuation` fired extra segments on exploratory `crawl_website` pending cursors even after `outcome.pauseReason === null` (fixed in `samAutoContinuation.ts` + 3 new unit tests passing in `samAdaptiveExecution.test.ts`).

---

## 4. Live Workload 4 — Compact SearXNG EN + AR + Browser Bridge Smoke (Post-`.dev.vars` Fix)

- **Session / Task / Turn IDs:** `standalone_655ae953-ce74-4d91-a493-155182e356a6` / `task_680d8bc0-dbb7-415f-a0fa-b583dcf30e34` / `turn_my6l8dyw_lbnfje`
- **Elapsed / Usage / Status:** `57.6s` · `2` requests · `5,973` input tokens · `296` output tokens · **`completed`** (`segmentIndex: 0`, `1` assistant message)
- **Live tool results directly inside `workerd` SAM:**
  1. `web_search` (`query: "hono web framework"`, `language: "en"`): **`available: true`**, `source: "searxng"`, `resultCount: 3`, **`provenance: "public_search_observation"`** (`https://hono.dev/`, `https://hono.dev/docs/`, `https://github.com/honojs/hono`).
  2. `web_search` (`query: "تحسين محركات البحث"`, `language: "ar"`): **`available: true`**, `source: "searxng"`, `resultCount: 3`, **`provenance: "public_search_observation"`** (`https://developers.google.com/search/docs/fundamentals/seo-starter-guide?hl=ar`, `https://www.for9a.com/learn/...`, `https://socialgovernments.com/courses/search-engine-optimization-seo/`).
  3. `web_browse` (`https://hono.dev/`): Reached `openseo-sam-browser-bridge` live from `workerd` (no longer `browser_bridge_not_configured`); returned honest `browser timeout after 20s` on cold Chromium start with zero fabricated title/H1.
- **Zero-LLM warm direct bridge check from `openseo-dev-app` (`POST http://sam-browser-bridge:4310/v1/browse`):**
  - `BRIDGE_FROM_APP`: `200 {"ok":true,"status":"healthy","activeContexts":0,"maxConcurrency":2,"browserRunning":true}`
  - `LIVE_BRIDGE_BROWSE`: **`200` in `2,441ms`**, `{"ok":true,"finalUrl":"https://hono.dev/","statusCode":200,"renderedWithJs":true,"provenance":"public_rendered_web_observation","title":"Hono - Web framework built on Web Standards","h1":["HonoWeb application framework"],"wordCount":150}`.

---

## 5. External MCP Live Verification — `BLOCKED_EXTERNAL_DEPENDENCY`

- No explicitly authorized controlled public read-only MCP endpoint exists in this environment.
- SSRF protections and network rules were NOT weakened to force a local/private connection.
- Deterministic external MCP unit/security suite remains verified in `samCapabilitiesAndResearch.test.ts` (tenant isolation, allow/blocklists, write/paid approvals, AES-GCM encryption, redaction, untrusted output framing).

---

## 6. Post-Live D1 Integrity, Paid Provider Reconciliation & Frozen KD Hashes

- **`PRAGMA quick_check` (`mmap_size=0`, read-only):** **`[{"quick_check":"ok"}]` in `52.4s`**
- **`pnpm db:migrate:status`:** `85/85` applied (latest: `0084_kgr_brightdata.sql`)
- **Frozen KD artifacts:** `249/249` SHA-256 hashes match (`Engine C` remains `inactive_blocked`)

| Table                               | Pre-Live Baseline | Post-Live Final | Delta |
| ----------------------------------- | ----------------: | --------------: | ----: |
| `kgr_brightdata_quota_reservations` |                 2 |               2 | **0** |
| `kgr_brightdata_usage_events`       |                 3 |               3 | **0** |
| `mangools_quota_reservations`       |                11 |              11 | **0** |
| `mangools_usage_events`             |                15 |              15 | **0** |
| `serper_quota_reservations`         |                29 |              29 | **0** |
| `serper_usage_events`               |                28 |              28 | **0** |
| `gsc_connections`                   |                 8 |               8 | **0** |
| `projects`                          |                11 |              11 | **0** |
| `saved_keywords`                    |               219 |             219 | **0** |
| `gsc_search_performance`            |         1,056,838 |       1,056,838 | **0** |
