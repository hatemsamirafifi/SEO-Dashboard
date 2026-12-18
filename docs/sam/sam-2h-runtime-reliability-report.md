# SAM-2H Runtime Reliability & Final Release Gate Report

- **Date:** 17 December 2026
- **Branch / Base HEAD:** `feat/keyword-intelligence-and-providers` (branched from `3e4015735d4a4d01773fdaff97b8b8f52bc27f6d`)
- **Target Project:** SMS (`367587e1-0c77-4d58-a2f8-7d7a171adfcb`, `sports-ms.com`)
- **Acceptance Verdict:** `SAM2_CORE_RUNTIME_READY = TRUE` · `SAM2_MEDIUM_EFFORT_LATENCY_ACCEPTANCE_VERIFIED = TRUE` · `SAM2_LEGACY_STRICT_LATENCY_VERIFIED = FALSE` · `TD01_COMPLETED = TRUE` (`TD01_REMAINING_LINT_ERRORS = 0`) · `SAM2_GSC_AUTHENTICATED_VERIFIED = FALSE` · `SAM2_FULL_INTEGRATION_READY = FALSE` · `SAM2_FULLY_OPERATIONAL = FALSE` · `SAM2_RELEASE_READY = FALSE`

---

## 1. Executive Summary

Phase SAM-2H resolved the P0 runtime reliability defects identified in SAM-2G, completed the authorized TD-01 repository technical-debt remediation (`30 -> 0` lint errors), executed the authorized live benchmark budget (`5/5` consecutive focused runs + `1/1` exhaustive 179-keyword run with zero failures and zero paid SEO spend), verified Google Search Console authorization status (`BLOCKED_EXTERNAL_AUTH`), and validated one consistent final workspace state:

- **P0 #1 — Intermittent tool loading (`VERIFIED`):** Container log inspection proved SAM-2G focused run 2 failed at `SamChatAgent.ts:510:9` (`phase: "tool-import"`, `code: "UNKNOWN"`) during an unprotected per-turn dynamic `import("@/server/features/sam/samChatTools")`. Remediated via `src/server/features/sam/samToolLoader.ts` (single-flight isolate cache/barrier, 15s bounded attempt timeout, max-1 retry on transient/timeout errors, abort propagation, schema/registry validation, explicit `SamToolLoadErrorClass` classification) and `SamChatAgent.ts`. Covered by 23 deterministic tests (`samToolLoader.test.ts` 23/23) and confirmed live across 6 consecutive browser turns (`focus-1` cold load `2,335 ms`, `1` attempt; `focus-2..5` & `exhaustive-1` warm cache hits `0–3 ms`, `0` tool-import errors).
- **P0 #2 — Generation lifecycle & terminal delivery (`VERIFIED`):** Reconstructed SAM-2G's `165,410 ms` exhaustive run (`82,914 ms` backend + `82,496 ms` post-backend client/transport overhead) and added shared-`generationId` 15-milestone instrumentation (`src/server/features/sam/samGenerationLifecycle.ts`), authoritative persistence verification, single-flight WebSocket disconnect/reconnect reconciliation, and idempotent browser terminal settlement (`samBrowserLifecycle.ts`, `useSamReconciliation.ts`, `SamConversation.tsx`). Live `exhaustive-1` completed and rendered cleanly in **`33,889 ms`** (`33,183 ms` backend, `128 ms` WebSocket transport, `0 ms` persistence, `0 ms` frontend render settle, **`179/179`** unique keywords, clean reload).
- **Focused repeatability & approved medium-effort policy (`5/5` passed, `0` failures):** Within the authorized budget (`<= 5` focused runs on `Ollama Cloud / glm-5.3`, medium gather / low synthesis), all 5 consecutive turns succeeded (`24.16 s – 44.70 s` browser; `23.67 s – 44.11 s` backend; median `29,061 ms` browser / `28,423 ms` backend; `55.88%` median backend improvement vs SAM-2R's `64,425 ms`). Historical pre-SAM-2 strict per-run latency remains preserved as `SAM2_LEGACY_STRICT_LATENCY_VERIFIED = FALSE` (`focus-3`: `31,517 ms`, `focus-4`: `44,110 ms` exceeded `31,477 ms`). Under the user's explicit post-observation acceptance-policy revision for this workload, all 12 medium-effort criteria pass (`SAM2_MEDIUM_EFFORT_LATENCY_ACCEPTANCE_VERIFIED = TRUE`; see Section 5).
- **TD-01 & concurrent compatibility blockers (`0` lint errors, `0` TS errors, `0` format errors):** Resolved all **30** pre-existing `oxlint --type-aware` length violations across Waves 1–3 (`69` TD-01 files total; `TD01_COMPLETED = TRUE`, `TD01_REMAINING_LINT_ERRORS = 0`; 163 pre-existing warnings preserved as non-blocking debt; see [TD-01 Completion Report](td-01-lint-debt-completion-report.md)). Concurrent `TS2550` (`market-level-cache-and-isolation.test.ts:1018`) and `TS2783` (`market-level-kd-study-protocol-validation.ts:114`) were already resolved externally by the concurrent Market-Level KD workstream without manual TS edits; the 4 concurrent source files failing Prettier on LF snapshots were formatted via Docker Prettier.
- **Local Git commits & external GSC blocker (`BLOCKED_EXTERNAL_AUTH`):** Authored separated local-only commits (no push/merge/deploy/reset/stash) covering the `local_noauth` fix (`be516ed6`), SAM runtime reliability (`5c8da3fa`), TD-01 (`0bb25afe`, cleanly excluding the 10-line concurrent `stage-a-market-level-serp` hunk), and this documentation update (Section 10). Non-invasive live inspection of SMS Search Console settings confirmed OAuth credentials for `hatem.samir.afifi@gmail.com` queried Google's live property list cleanly (`HTTP 200`, `0` console errors, `0` syncs), but returned **`sc-domain:sports-ms.com (no access)`** without `https://sports-ms.com/` as an authorized verified property. `SAM2_GSC_AUTHENTICATED_VERIFIED`, `SAM2_FULL_INTEGRATION_READY`, `SAM2_FULLY_OPERATIONAL`, and `SAM2_RELEASE_READY` therefore remain `FALSE`.

---

## 2. Exact Failure Root Causes (SAM-2G Forensics)

### 2.1 Intermittent Tool Loading (`browser-focus2.json` & Container Logs)

- **Observed evidence:**
  - `browser-focus2.json`: prompt sent at `2026-12-15T23:43:35.176Z`, `textFrames: 0`, `doneFrames: 1`, `elapsedMs: 10121`, `trace.events: []`, rendered `"تعذّر تحميل أدوات سام. أعد المحاولة بعد لحظة."` twice.
  - `docker logs openseo-dev-app`: at `2026-12-15T23:43:44.759981533Z` (+9.58s), `sam-turn-error` at `SamChatAgent.ts:510:9` (`phase: "tool-import"`, `code: "UNKNOWN"`, `provider: "ollama_cloud"`, `model: "glm-5.3"`).
- **Root causes:**
  1. `SamChatAgent.ts:510` ran an uncached `await import("@/server/features/sam/samChatTools")` across Vite/workerd module-runner RPC on every turn without a single-flight barrier or isolate module cache.
  2. Transient module-runner RPC failures had zero bounded retry, zero per-attempt timeout, zero abort handling, and zero export/registry validation.
  3. `onChatError` failed to emit `generation_terminal` (`trace.events` stayed `[]`) and persisted an `addMessages` note whose broadcast collided with the stream error, duplicating the UI banner.

### 2.2 165.4-Second Exhaustive Delivery Delay (`browser-acceptance-all.json` & Container Logs)

- **Historical timeline vs SAM-2H remediation:**
  - In SAM-2G, backend execution + persistence finished in `82,914 ms` (`model_execution_ms: 57,549`, `tool_execution_ms: 22,394`), leaving `82,496 ms` in post-backend browser processing/delivery across 1,805 streamed WebSocket text frames without milestone separation or reconnect reconciliation.
  - In SAM-2H, 15-milestone instrumentation separated backend phases (`contextInit`, `toolLoad`, `providerFirstResponse`, `ttft`, `toolExecution`, `modelExecution`, `persistence`) from `wsTransportMs` and `frontendRenderMs`. Live `exhaustive-1` completed end-to-end in `33,889 ms` (`33,183 ms` backend + `128 ms` WebSocket transport + `0 ms` frontend render settle).

---

## 3. Generation Lifecycle Timing Breakdown (15 Milestones)

All backend and frontend milestones share one `generationId` (`turnId` from `traceBus.startTurn()`):

| #   | Milestone                              | Where Captured                                                |
| --- | -------------------------------------- | ------------------------------------------------------------- |
| 1   | User request accepted                  | `createSamGenerationLifecycle(turnId)` (`beforeTurn`)         |
| 2   | Project context ready                  | `lifecycle.markProjectContextReady()` (`SamChatAgent`)        |
| 3   | Tool registry ready                    | `lifecycle.markToolRegistryReady()` (`SamChatAgent`)          |
| 4   | First model request dispatched         | `onTiming("model_dispatch")` (`samGenerationModel`)           |
| 5   | First provider response received       | `onTiming("provider_response")` (`samGenerationModel`)        |
| 6   | First text token received              | `onTiming("first_text")` (`samGenerationModel`)               |
| 7   | Each tool invocation started           | `lifecycle.startToolInvocation(name)` (`SamChatAgent`)        |
| 8   | Each tool invocation completed         | `lifecycle.completeToolInvocation(idx)` (`SamChatAgent`)      |
| 9   | Synthesis started                      | `onTiming("synthesis_start")` (`samGenerationModel`)          |
| 10  | Last provider text delta received      | `onTiming("last_text")` (`samGenerationModel`)                |
| 11  | Backend generation completed           | `lifecycle.markBackendGenerationCompleted()`                  |
| 12  | Assistant message persistence verified | `verifyAssistantPersistence()` + `markPersistenceCompleted()` |
| 13  | Terminal event emitted                 | `lifecycle.finalize(...)` → `generation_terminal`             |
| 14  | Terminal event received by browser     | `samBrowserLifecycle.accept()` (`terminalReceivedAt`)         |
| 15  | Frontend loading state cleared         | `samBrowserLifecycle.loading(false)` (`loadingClearedAt`)     |

---

## 4. Tool-Loading, Terminal-Delivery & Provider Recovery Verification

- **Tool loader (`src/server/features/sam/samToolLoader.ts`):** `samToolLoader.test.ts` (**23/23 passed**) verifies isolate cache reuse, single-flight concurrent barrier, exact SAM-2G transient RPC recovery on retry, bounded exhaustion (`maxAttempts = 2`), bounded per-attempt timeout (`15,000 ms`), non-retryable invalid/permanent failure classification, abort propagation (`TOOL_LOAD_ABORTED`), and `validateSamToolRegistry`.
- **Terminal delivery & reconnection:** Covered deterministically by `samGenerationLifecycle.test.ts` (**8/8**), `samBrowserLifecycle.test.ts` (**11/11**), and `samTurnTelemetry.test.ts` (**2/2**) across all 12 Section 5 scenarios (normal completion, delayed terminal frame, duplicate terminal frame + message deduplication, disconnect before completion, reconnect after backend completion via bounded `/get-messages`, persistence failure forcing `"failed"`, cancel during tool loading/execution/synthesis, follow-up after cancellation, late stale frames, and browser reload during generation).
- **Provider failure & recovery matrix (`samProviderRecoveryMatrix.test.ts` — 8/8 passed alongside `samGenerationModel.test.ts` 21/21, `samStreamCompletion.test.ts` 11/11, `samToolRecovery.test.ts` 37/37):** Covers HTTP 429, 500, 503, `TimeoutError`, interrupted streaming with preserved partial output and zero duplicate requests, output-budget exhaustion (`max 1` bounded recovery), malformed tool responses, temporary tool unavailability without re-running succeeded calls, omitted usage metrics (`null`), and `AbortSignal` cancellation without model/provider swapping.

---

## 5. Focused Benchmark Results (`5/5` Consecutive Live Runs)

Executed sequentially against `http://localhost:3101/p/367587e1-0c77-4d58-a2f8-7d7a171adfcb/sam` (`openseo-dev-app`) on `Ollama Cloud / glm-5.3` using the historical Arabic focused comparison prompt, medium gather effort, and low synthesis effort (`focus-2` also executed an intermediate `analyze:medium` pass). Zero attempts were excluded or retried beyond the 5-run cap.

| Run       | Session / Turn ID                       | Status / Persist  | Tool Load (ms) | Tool Calls | Recov |      In / Out Tokens |   Backend (ms) |      Model / Tool (ms) |      TTFT (ms) | WS / Render (ms) | Browser Total (ms) | Errors / Dup |
| --------- | --------------------------------------- | ----------------- | -------------: | ---------: | ----: | -------------------: | -------------: | ---------------------: | -------------: | ---------------: | -----------------: | ------------ |
| `focus-1` | `5170ded4` / `turn_mxs4o5gs_k5gx8i`     | `completed` / yes |   2,337 (cold) |          3 |     0 |       28,790 / 3,748 |         27,861 |         24,279 / 7,153 |         17,728 |          178 / 0 |             29,061 | 0 / no       |
| `focus-2` | `cefd718e` / `turn_mxs4pip1_6af2g0`     | `completed` / yes |      1 (cache) |          6 |     0 |       54,760 / 4,873 |         28,423 |         28,226 / 7,170 |         22,553 |           86 / 0 |             29,030 | 0 / no       |
| `focus-3` | `4e04ce18` / `turn_mxs4qxbe_klccmm`     | `completed` / yes |      1 (cache) |          6 |     0 |       33,712 / 5,798 |         31,517 |         31,334 / 7,893 |         27,404 |           50 / 0 |             32,142 | 0 / no       |
| `focus-4` | `007abd57` / `turn_mxs4s15w_wm4ebl`     | `completed` / yes |      1 (cache) |          7 |     0 |       51,359 / 6,803 |         44,110 |        43,928 / 23,314 |         37,531 |           68 / 0 |             44,698 | 0 / no       |
| `focus-5` | `065915fa` / `turn_mxs4tagi_fakaal`     | `completed` / yes |      3 (cache) |          4 |     0 |       29,987 / 3,977 |         23,674 |         23,394 / 5,754 |         18,125 |           88 / 0 |             24,156 | 0 / no       |
| **Stats** | **5 / 5 completed (100% success rate)** | **5 / 5 clean**   |    **0–2,337** |  **3 – 7** | **0** | **198,608 / 25,199** | **Med 28,423** | **Med 28,226 / 7,170** | **Med 22,553** |   **50–178 / 0** |     **Med 29,061** | **0 / 0**    |

- **Focused distribution (`n = 5`):**
  - `totalBackendMs`: min **`23,674 ms`**, median **`28,423 ms`**, max **`44,110 ms`** (all 5 had `persistenceMs` `0–1 ms`, `composerStillBusy = false`, `assistantCount = 1`, `hasDuplicateIds = false`).
  - `harnessObservationMs`: min **`24,156 ms`**, median **`29,061 ms`**, max **`44,698 ms`**.
  - **Evidence completeness:** All 5 runs returned Arabic recommendations covering synthetic turf pricing/cluster, padel courts, and landscape / pergolas using cached zero-credit saved-keyword, KGR, and Mangools evidence while explicitly reporting stored-metric gaps and stale dates (`focus-4` fetched all 179 rows across two pages, explaining its `44.7 s` outlier).
- **Separate reference comparisons & statistical caveat:**
  - **Original strict low-effort comparison (`SAM2_LEGACY_STRICT_LATENCY_VERIFIED = FALSE`, `SAM2_FOCUSED_LATENCY_ACCEPTANCE_VERIFIED = FALSE`):** The historical pre-SAM-2 low-effort result (`31,477 ms`) remains documented unchanged. `focus-1`, `focus-2`, and `focus-5` finished under `31,477 ms`, whereas `focus-3` (`31,517 ms` backend / `32,142 ms` browser) and `focus-4` (`44,110 ms` / `44,698 ms`) exceeded it, so the original per-run strict criterion stays `FALSE` and is never retroactively marked passed.
  - **Explicitly approved medium-effort acceptance policy (`SAM2_MEDIUM_EFFORT_LATENCY_ACCEPTANCE_VERIFIED = TRUE`):** After reviewing the five completed runs above, the user approved a workload-specific medium-effort acceptance policy superseding the legacy low-effort per-run threshold as the release criterion for this focused workload (with zero additional live inference executed). Evaluated against all 12 policy criteria:

| Policy Criterion                                              | Threshold / Requirement   | Observed Result (`focus-1..5`)                                | Verdict |
| ------------------------------------------------------------- | ------------------------- | ------------------------------------------------------------- | ------- |
| Authorized focused attempts completed                         | 5 / 5                     | **5 / 5** completed (`100%`)                                  | PASS    |
| Median backend latency                                        | `<= 35,000 ms`            | **`28,423 ms`**                                               | PASS    |
| Maximum observed backend latency                              | `<= 50,000 ms`            | **`44,110 ms`**                                               | PASS    |
| Median backend improvement vs SAM-2R comparable (`64,425 ms`) | `>= 40%`                  | **`55.88%`** (`-36,002 ms`)                                   | PASS    |
| Median browser completion                                     | `<= 40,000 ms`            | **`29,061 ms`**                                               | PASS    |
| Maximum observed browser completion                           | `<= 55,000 ms`            | **`44,698 ms`**                                               | PASS    |
| Observed WebSocket transport latency                          | `<= 1,000 ms`             | **`50–178 ms`** (median `86 ms`)                              | PASS    |
| Duplicate assistant messages                                  | `0`                       | **`0`** (`assistantCount: 1`, `hasDup: false`)                | PASS    |
| Stuck loading states                                          | `0`                       | **`0`** (`composerStillBusy: false` on 5/5)                   | PASS    |
| Unauthorized paid SEO provider expenditure                    | `0`                       | **`0`** (`before === after` in D1)                            | PASS    |
| Evidence completeness, provenance & answer quality            | Preserved                 | Preserved across all 5 Arabic responses                       | PASS    |
| Reasoning effort configuration                                | Medium gather / low synth | Verified in trace events (`gather:medium` / `synthesize:low`) | PASS    |

- **Scope & statistical caveat:** This policy approval is explicitly recorded as a post-observation acceptance-policy revision evaluated on the five already completed authorized runs. Five observations do **not** constitute a prospective benchmark, statistically reliable P95 measurement, or production SLA.

---

## 6. Exhaustive 179-Keyword Workload Verification & 15-Milestone Comparison

Run `exhaustive-1` (`session bf762d82-0343-496d-8df2-c718f5fbe137`, `turn_mxs4u6f5_rax025`, `Ollama Cloud / glm-5.3`, stages `gather:high → analyze:high → analyze:high`, `0` recovery attempts, `0` console/React/HTTP/WS errors):

- **Complete dataset & deduplication verification:**
  - Retrieved **179/179 unique keyword IDs** across 4 saved-keyword pages (`50 + 50 + 50 + 29`), plus `get_kgr_cached_intelligence` (`5` total tool calls). Every page reported `agentTruncated: false` and `omittedInPage: 0`, distinguishing measured KD (`43`), missing volume (`63`), zero volume (`18`), stored intent (`178`), and unmeasured KGR (`0`), with `monthlyTrendOmitted: true` disclosed honestly.
  - Authoritative DO state via `/agents/sam-chat/.../get-messages`: `totalCount = 2` (`1` user + `1` assistant), `hasDuplicateIds = false`, `textLength = 5,066`, `composerStillBusy = false`, `afterReload.copyButtons = 2` cleanly restored after `page.reload()`.
- **15-Milestone comparison against historical SAM-2G `165,410 ms` run:**

| Phase / Latency Component                   | SAM-2G (`browser-acceptance-all`) | SAM-2H (`exhaustive-1`) | Notes                                                          |
| ------------------------------------------- | --------------------------------: | ----------------------: | -------------------------------------------------------------- |
| Context init (`01 → 02`)                    |                  Not instrumented |                  185 ms | `01_requestAcceptedAt` → `02_projectContextReadyAt`            |
| Tool registry readiness (`02 → 03`)         |                  Not instrumented |                    3 ms | Warm isolate barrier hit (`fromCache: true`)                   |
| First provider response (`04 → 05`)         |                  Not instrumented |                1,121 ms | `04_firstModelDispatchAt` → `05_firstProviderResponseAt`       |
| Time to first text token (`04 → 06`)        |                  Not instrumented |               26,090 ms | After tool gathering across all 4 pages                        |
| Tool execution (`07 → 08`, 5 calls)         |                         22,394 ms |               15,484 ms | Overlapping parallel pages `2001, 507, 5051, 5170, 2755`       |
| Model execution (`04 → 11`)                 |                         57,549 ms |               32,962 ms | `63,305` input / `5,035` output tokens                         |
| Assistant persistence verify (`11 → 12`)    |                  Not instrumented |                    0 ms | Authoritative `persistenceStatus: "persisted"`                 |
| Total backend (`01 → 13`)                   |                         82,914 ms |           **33,183 ms** | Includes all backend milestones & terminal emission            |
| WebSocket terminal transport (`13 → 14`)    |                        +82,496 ms |              **128 ms** | Server `terminal_emitted_at` → browser `sam:terminal-received` |
| Frontend render & loading clear (`14 → 15`) |    (combined in +82,496 ms above) |                **0 ms** | Browser `sam:loading-cleared` (`-34 ms` clock delta clamped)   |
| Total browser observation (`harness`)       |                        165,410 ms |           **33,889 ms** | `33,781 ms` submit-to-terminal; ~4.88x faster                  |

---

## 7. Google Search Console Authorization (Decision 2)

- **Status:** **`BLOCKED_EXTERNAL_AUTH`** (`SAM2_GSC_AUTHENTICATED_VERIFIED = FALSE`, `SAM2_GSC_GRACEFUL_FAILURE_VERIFIED = TRUE`).
- **Observed check (`check-gsc-picker.cjs` on `http://localhost:3101/p/367587e1-0c77-4d58-a2f8-7d7a171adfcb/settings#search-console`):**
  - The Settings page rendered `HTTP 200` with `0` console/HTTP errors, showing `Connected / https://sports-ms.com/ / Connected by hatem.samir.afifi@gmail.com`.
  - Clicking **Change property** executed read-only `listGscSites` live against Google (`gsc_synchronization` stayed unchanged at `57 / 1,823,352`): the account's OAuth token is active and returned 30+ properties, including `https://sports-ms-eg.com/`, **but explicitly listed `sc-domain:sports-ms.com (no access)`** and omitted `https://sports-ms.com/` from verified selectable properties.
  - Per Decision 2, no property switch was performed, no failing `searchAnalytics.query` or sync was fired, and no encrypted credentials were inspected.
- **Exact unblock instructions for user:**
  1. In Google Search Console for account `hatem.samir.afifi@gmail.com`, verify/grant read access to the target property `sports-ms.com`, **OR** open [SMS Search Console Settings](http://localhost:3101/p/367587e1-0c77-4d58-a2f8-7d7a171adfcb/settings#search-console), click **Change property → Connect another Google account**, and authenticate with a Google account that holds verified Search Console permission on `sports-ms.com`.
  2. Notify the assistant to execute the single bounded read-only `get_search_console_performance` verification request (7 days, query dimension, up to 3 rows, zero syncs).

---

## 8. TD-01 Technical Debt & Concurrent Compatibility Fixes

- **TD-01 (`TD01_COMPLETED = TRUE`, `TD01_REMAINING_LINT_ERRORS = 0`):** Accepted as completed based on consistent-state verification. Waves 1–3 refactored 29 target modules and extracted 40 sibling modules (69 files total), reducing repo-wide `oxlint . --type-aware` from `30 errors` to **`0 errors`**. All public APIs, schemas, Native KD, Stage A, authorization, and billing invariants were preserved via re-exports. The **163 pre-existing warnings** are preserved as documented non-blocking technical debt without expanding TD-01. See full per-wave log in [TD-01 Completion Report](td-01-lint-debt-completion-report.md).
- **Decision 4 (`TS2550` / `TS2783` & concurrent Prettier):**
  - `src/server/lib/keyword-difficulty/market-level-cache-and-isolation.test.ts:1018` (`TS2550`) and `scripts/market-level-kd-study-protocol-validation.ts:114` (`TS2783`) were already fixed externally by the concurrent Market-Level KD workstream prior to TD-01 with zero manual TypeScript edits or compiler relaxations.
  - The 4 tracked concurrent source files flagged by `prettier --check` (`LaunchFormCard.tsx`, `BacklinksSearchCard.tsx`, `DomainSearchCard.tsx`, `stage-a-native-kd-models.ts`) were formatted cleanly via Docker Prettier (`staged/untracked` `.opencode/opencode.jsonc` and `badseo/wrangler.jsonc` remain gitignored/untracked outside git working tree checks).

---

## 9. Security & D1 SEO Billing Reconciliation

Read-only D1 counter snapshots matched byte-identically across all phases (`before-d1.json` → `td01-after-d1.json` → `live-before-d1.json` → `live-after-d1.json` → `gsc-after-d1.json` → `final-d1.json`, all deltas `= 0`):

| Counter                                                                | Pre-Work Baseline     | Post-Live / GSC / Final | Delta |
| ---------------------------------------------------------------------- | --------------------- | ----------------------- | ----: |
| Saved keywords (SMS)                                                   | 179                   | 179                     |     0 |
| KGR observations (`brightdata`)                                        | 9                     | 9                       |     0 |
| Bright Data usage (`records/upstream/billable/units/uncertain`)        | 3 / 2 / 1 / 1 / 1     | 3 / 2 / 1 / 1 / 1       |     0 |
| Mangools usage (`records / units`)                                     | 15 / 280              | 15 / 280                |     0 |
| Serper usage (`records / units / credits`)                             | 28 / 28 / 26          | 28 / 28 / 26            |     0 |
| Rank provider calls (`dataforseo/seranking/serper/zenserp` dispatched) | 8026 / 35 / 4678 / 55 | 8026 / 35 / 4678 / 55   |     0 |
| Rank check runs                                                        | 195                   | 195                     |     0 |
| GSC sync runs / fetched rows                                           | 57 / 1,823,352        | 57 / 1,823,352          |     0 |
| Quota reservations (`brightdata / mangools / serper`)                  | Identical             | Identical               |     0 |

- **AI inference vs SEO usage separation:** Live verification consumed **6 authorized AI turns** on `Ollama Cloud / glm-5.3` (`198,608` input / `25,199` output tokens across `focus-1..5` + `63,305` input / `5,035` output tokens on `exhaustive-1`), plus earlier SAM-2H TD-01 Wave 1–2A OpenCode free-tier sessions (`cost: $0`). Recorded paid SEO provider consumption across all workstreams remained strictly **0**.
- **Security & outbound governance:** Container logs during live runs verified active `[outbound-ai-governance]` prompt and tool-output redactions (`open_page_rank`, `native_kd_experimental`), 107/107 authorization tests passing, tenant-isolated SMS queries, and zero credential exposure.

---

## 10. Separated Local Git Commits, Change Classification & Committed-Tree Verification

**No `git push`, `merge`, `deploy`, destructive `reset`, or `stash` has been executed.** Approved SAM, auth compatibility, TD-01, and documentation changes were committed locally in four logically separated commits without staging any concurrent external edits (`git add .` / `git add -A` were never used):

1. **Commit 1 — Local-noauth auth client compatibility (`be516ed6618993170876208cb370539ed9dd39fb`, `2` files):**
   - Message: `fix(auth): avoid session 404 requests in local_noauth mode`
   - Files: `src/lib/auth-client.ts`, `src/lib/auth-client.test.ts`
2. **Commit 2 — SAM-2F / SAM-2G / SAM-2H runtime reliability, lifecycle & dataset coverage (`5c8da3fab4bbf93c87529d541fcc8019ad897193`, `27` files):**
   - Message: `fix(sam): harden tool loading, lifecycle telemetry, terminal delivery, and dataset coverage`
   - SAM-2H (12): `src/server/features/sam/samToolLoader.ts`, `samToolLoader.test.ts`, `samGenerationLifecycle.ts`, `samGenerationLifecycle.test.ts`, `samProviderRecoveryMatrix.test.ts`, `samTurnTelemetry.ts`, `SamChatAgent.ts`; `src/client/features/sam/samBrowserLifecycle.ts`, `samBrowserLifecycle.test.ts`, `useSamReconciliation.ts`, `SamConversationParts.tsx`, `SamConversation.tsx`.
   - SAM-2F / SAM-2G baseline (15): `e2e/sam-rtl.spec.ts`, `src/server/mcp/tools/list-saved-keywords.ts`, `saved-keywords-tools.test.ts`, `src/server/features/sam/samChatTools.ts`, `samGenerationModel.ts`, `samGenerationModel.test.ts`, `samGenerationPolicy.ts`, `samGenerationPolicy.test.ts`, `samSavedKeywordsBounding.ts`, `samSavedKeywordsBounding.test.ts`, `samSystemPrompt.ts`, `samSystemPrompt.test.ts`, `samToolSelection.ts`, `samToolSelection.test.ts`, `analyst/seoEvidenceCollector.test.ts`.
3. **Commit 3 — TD-01 repository lint-debt remediation (`0bb25afe1dae11d7f1b4676c0a0538f79b52d662`, `68` files):**
   - Message: `refactor(lint): resolve TD-01 file and function length violations`
   - Files: 29 refactored target modules + 39 newly created TD-01 sibling modules itemized in [TD-01 Completion Report](td-01-lint-debt-completion-report.md).
   - **Clean concurrent separation on `stage-a-native-kd-models.ts`:** Only the Stage A TD-01 split (`stage-a-native-kd-schemas.ts`, `stage-a-candidate-scoring.ts`, `stage-a-native-kd-models.ts` without the 10-line concurrent `stage-a-market-level-serp` import/re-export hunk) was committed; `src/server/lib/keyword-difficulty/stage-a-market-level-serp.ts` and the 10-line hunk in `stage-a-native-kd-models.ts` remain uncommitted in the working tree.
4. **Commit 4 — Documentation (`5` files in `docs/sam/`):**
   - Message: `docs(sam): record SAM-2F/2G/2H reliability reports, latency policy, and TD-01 completion`
   - Files: `docs/sam/sam-2f-final-acceptance-report.md`, `docs/sam/sam-2g-final-stabilization-report.md`, `docs/sam/sam-2g-lint-debt.md`, `docs/sam/sam-2h-runtime-reliability-report.md`, `docs/sam/td-01-lint-debt-completion-report.md`.
   - Exact Commit 4 SHA is recorded in the final post-commit delivery note alongside `git log -n 5 --oneline`.
5. **Remaining uncommitted concurrent external work & scratch artifacts (preserved untouched):**
   - **58 uncommitted working-tree entries preserved (`22` modified tracked + `36` untracked):** Stage A / Market-Level KD scripts & modules (`stage-a-native-kd-models.ts` 10-line concurrent hunk, `stage-a-market-level-serp.ts`, `evaluate-stage-a-human-submissions.ts`, `stage-a-human-evaluation-*.ts`, 11 `scripts/market-level-kd-study-*.ts`, `src/server/lib/keyword-difficulty/index.ts`, `stage-a-native-kd.test.ts`, `stage-a-human-evaluation.test.ts`, 19 `market-level-*` modules/tests, `NativeKdEvidenceRepository.ts`, `native-kd-calculation.ts`, `native-kd-market-context.ts`), concurrent SE Ranking test clock fixes (`aggregate-balance-baseline.test.ts`, `delayed-metering-closure.test.ts`), `e2eIsolationGuard.test.ts`, `historical-import.test.ts`, `multiKeywordPilotExpansionOffline.test.ts`, `vite-plugin-agents-chat-fix.ts`, `DefaultCatchBoundary.tsx`, `LaunchFormCard.tsx`, `BacklinksSearchCard.tsx`, `DomainKeywordsPagination.tsx`, `DomainSearchCard.tsx`, `KeywordResearchSearchBar.tsx`, auth routes (`_auth.sign-in.tsx`, `_auth.sign-up.tsx`, `forgot-password.tsx`, `reset-password.tsx`), and `.dev-server.pid`.
   - **Out-of-repo scratch artifacts (`/home/hatem/.gemini/antigravity/brain/e2c9b669-c793-4bd8-8e0d-8816a34166da/scratch/sam-2h/phase2/`):** D1 snapshots, live benchmark JSONs/PNGs, GSC picker capture, Vitest JSON outputs.

### Isolated Verification of Committed Tree (`0bb25afe` via `git archive HEAD`)

- `npx oxlint . --type-aware --format json`: **`0` errors**, `167` warnings (`exit 0`) — confirms all 30/30 TD-01 length errors are eliminated on committed `HEAD`.
- `pnpm format:check`: **Passed** (`exit 0`).
- `pnpm types:check`: **0 errors across all 97 committed/refactored files** (`SAM`, `auth`, `TD-01`); exited `2` solely from pre-existing `3e401573` `vite-plugin-agents-chat-fix.ts` (`TS2307` on `esbuild` / `TS7006`), whose fix remains intentionally uncommitted in concurrent external edits (`vite-plugin-agents-chat-fix.ts` passes `tsc --noEmit` in the full working tree).
- Targeted Vitest (`102` files / `1,035` tests): **`100` files / `1,033` tests passed** (100% of SAM, auth, OpenPageRank, Mangools, Settings, Keyword Difficulty, and 23/25 SE Ranking suites passed). Two pre-existing (`7c5365df`) SE Ranking test files failed on isolated `HEAD` only because wall-clock `2026-12-18` exceeded their un-mocked `expiration_date: "2026-12-17"` fixture (`aggregate-balance-baseline.test.ts:703`, `delayed-metering-closure.test.ts:348`), whose `vi.useFakeTimers` fixes are intentionally preserved in uncommitted concurrent SE Ranking edits and pass in the working tree.

---

## 11. Final Regression Results (Consistent Final Workspace State)

| Check                               | Scope / Command                                                                                                 | Exit | Result / Counts                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---: | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm types:check`                  | Docker `/tmp/sam2h-final-lf`: `tsc --noEmit`                                                                    |    0 | `0` errors                                                                                                             |
| `pnpm lint` (`oxlint --type-aware`) | Docker `/tmp/sam2h-final-lf`: `npx oxlint . --type-aware --format json`                                         |    0 | **`0` errors**, `163` pre-existing warnings                                                                            |
| `pnpm format:check`                 | Docker `/tmp/sam2h-final-lf`: `prettier --check .`                                                              |    0 | Passed (`All matched files use Prettier code style!`)                                                                  |
| `pnpm build`                        | Docker `/tmp/sam2h-final-lf`: `vite build && tsc --noEmit`                                                      |    0 | Passed (`vite build` in `36.81 s` + `tsc --noEmit`)                                                                    |
| Vitest Deduplicated Regression      | Docker `/tmp/sam2h-final-lf`: Runs 1–4 (`DATAFORSEO_ENABLED=true RUN_LIVE_DATAFORSEO_TESTS=false` on Run 1 & 4) |    0 | **`229` unique test files / `2,113` unique assertions passed (`0` failed)** (`161/1471`, `13/107`, `25/265`, `31/273`) |
| Vitest Authorization Suite          | Docker `/tmp/sam2h-final-lf`: `authorization.test.ts`                                                           |    0 | **`13` files / `107` tests passed (`0` failed)**                                                                       |
| Playwright Browser E2E              | `PLAYWRIGHT_BASE_URL=http://localhost:3101` (`e2e/sam-rtl.spec.ts`, video off)                                  |    0 | **`3/3` passed in `23.2 s`**                                                                                           |
| `pnpm db:migrate:status`            | Docker `/app`: `node scripts/local-d1-migration-guard.mjs --check`                                              |    0 | **`85/85` migrations applied** (`0084_kgr_brightdata.sql`)                                                             |
| D1 `PRAGMA quick_check`             | Docker Python SQLite (`?mode=ro`, `mmap_size=3000000000`)                                                       |    0 | `[('ok',)]`                                                                                                            |
| D1 Counter Reconciliation           | `before-d1.json` vs `final-d1.json`                                                                             |    0 | Byte-identical (`FINAL_D1_EXACT_MATCH: True`, `0` paid SEO deltas)                                                     |
| `git diff --check`                  | Host checkout                                                                                                   |    0 | Passed                                                                                                                 |

---

## 12. Complete Acceptance Flag Matrix (27 SAM-2G + 13 SAM-2H + Policy & TD-01 Flags)

| Flag                                             | Value   | Evidence / Basis                                                                                                        |
| ------------------------------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------- |
| `SAM2_OLLAMA_CONNECTED`                          | `TRUE`  | Configured `ollama_cloud / glm-5.3`; `6/6` live browser turns completed                                                 |
| `SAM2_LIVE_KGR_VERIFIED`                         | `TRUE`  | Preserved + observed live in `focus-1..5` and `exhaustive-1` (`get_kgr_cached_intelligence` `ok`)                       |
| `SAM2_LIVE_MULTI_SOURCE_VERIFIED`                | `TRUE`  | Preserved + `list_saved_keywords` + KGR + Mangools verified in live turns                                               |
| `SAM2_FULL_DATASET_COVERAGE_VERIFIED`            | `TRUE`  | `exhaustive-1` retrieved `179/179` unique IDs (`50+50+50+29`, `0` omitted/truncated)                                    |
| `SAM2_LIVE_STOP_RESUME_VERIFIED`                 | `TRUE`  | Preserved from SAM-2F/2G + 12-scenario deterministic suite                                                              |
| `SAM2_LIVE_TOKEN_EFFICIENCY_VERIFIED`            | `TRUE`  | Comparable-effort `198,608 / 25,199` across 5 focused runs (`focus-1`: `28,790 / 3,748`)                                |
| `SAM2_LEGACY_STRICT_LATENCY_VERIFIED`            | `FALSE` | Preserved original result: `focus-3` (`31,517 ms`) & `focus-4` (`44,110 ms`) exceeded `31,477 ms` low-effort reference  |
| `SAM2_FOCUSED_LATENCY_ACCEPTANCE_VERIFIED`       | `FALSE` | Original legacy strict label preserved `FALSE` (superseded by approved medium-effort policy below)                      |
| `SAM2_MEDIUM_EFFORT_LATENCY_ACCEPTANCE_VERIFIED` | `TRUE`  | **Post-observation approved policy (12/12 PASS):** 5/5 ok, med `28,423 ms` (`-55.88%`), max `44,110 ms`, WS `50–178 ms` |
| `SAM2_TELEMETRY_VERIFIED`                        | `TRUE`  | All 15 lifecycle timestamps & separated latencies verified live and in tests                                            |
| `SAM2_PROVENANCE_VERIFIED`                       | `TRUE`  | Explicit measured/missing/stale provenance in live replies + recovery matrix                                            |
| `SAM2_GSC_GRACEFUL_FAILURE_VERIFIED`             | `TRUE`  | Preserved from SAM-2F/2G; zero fabricated metrics or unexpected syncs                                                   |
| `SAM2_GSC_AUTHENTICATED_VERIFIED`                | `FALSE` | `BLOCKED_EXTERNAL_AUTH` (`sc-domain:sports-ms.com (no access)` returned by live property picker)                        |
| `SAM2_ZERO_SEO_CREDIT_CONSUMPTION`               | `TRUE`  | `before-d1.json === final-d1.json` (zero paid SEO deltas)                                                               |
| `SAM2_D1_INTEGRITY_VERIFIED`                     | `TRUE`  | `PRAGMA quick_check = [('ok',)]` and `85/85` migrations applied                                                         |
| `SAM2_OUTBOUND_GOVERNANCE_VERIFIED`              | `TRUE`  | Active container redaction logs + passing regression suite                                                              |
| `SAM2_DOCKER_HEALTHY`                            | `TRUE`  | `openseo-dev-app` healthy (`http://localhost:3101` HTTP 200)                                                            |
| `SAM2_WORKSPACE_TYPES_AND_ALL_GATES`             | `TRUE`  | `types:check`, `oxlint` (`0` errors), `format:check`, `build`, suites, E2E all pass on full working-tree LF state       |
| `SAM2_TOOL_LOADING_RELIABILITY_VERIFIED`         | `TRUE`  | `samToolLoader.ts` + 23/23 tests + `6/6` live runs with 0 `tool-import` failures                                        |
| `SAM2_GENERATION_LIFECYCLE_VERIFIED`             | `TRUE`  | Shared `generationId` + 15 milestones observed live on `focus-1..5` & `exhaustive-1`                                    |
| `SAM2_TERMINAL_DELIVERY_VERIFIED`                | `TRUE`  | `6/6` live authoritative persistence + terminal delivery (`wsTransportMs` `50–178 ms`)                                  |
| `SAM2_WEBSOCKET_RECONNECTION_VERIFIED`           | `TRUE`  | `samBrowserLifecycle.test.ts` (11/11) + `useSamReconciliation.ts` + `afterReload` live check                            |
| `SAM2_PROVIDER_RECOVERY_VERIFIED`                | `TRUE`  | `samProviderRecoveryMatrix.test.ts` (8/8) + existing recovery/completion suites                                         |
| `SAM2_NO_DUPLICATE_PROVIDER_CALLS`               | `TRUE`  | Tool-cache tests + `0` duplicate recovery calls + unchanged D1 provider counters                                        |
| `SAM2_FOCUSED_BENCHMARK_REPEATABILITY_VERIFIED`  | `TRUE`  | `5/5` consecutive focused runs completed (`0` failures, `0` errors, `0` duplicate messages)                             |
| `SAM2_EXHAUSTIVE_TERMINAL_COMPLETION_VERIFIED`   | `TRUE`  | Live `exhaustive-1` completed in `33.89 s` (`33.18 s` backend), persisted + reloaded cleanly                            |
| `SAM2_KEYWORD_CLUSTER_ASSIGNMENTS_VERIFIED`      | `TRUE`  | Preserved `179/179` SMS cluster assignments                                                                             |
| `SAM2_NO_NEW_LINT_ERRORS`                        | `TRUE`  | Zero new lint errors; all 30 pre-existing lint errors resolved                                                          |
| `SAM2_REPOSITORY_LINT_CLEAN`                     | `TRUE`  | Repo-wide `npx oxlint . --type-aware` returned **0 errors** on both committed `HEAD` (`0bb25afe`) and working tree      |
| `TD01_COMPLETED`                                 | `TRUE`  | Waves 1–3 accepted as complete (`29` targets + `40` siblings; 163 pre-existing warnings preserved)                      |
| `TD01_REMAINING_LINT_ERRORS`                     | `0`     | Zero lint errors remaining on committed `0bb25afe` (`TD01_REMAINING_LINT_ERRORS = 0`)                                   |
| `SAM2_FORMATTING_VERIFIED`                       | `TRUE`  | Repo-wide LF snapshot `prettier --check .` exited `0` on both committed `HEAD` (`0bb25afe`) and working tree            |
| `SAM2_LOCAL_NOAUTH_CONSOLE_CLEAN`                | `TRUE`  | Zero console/404/React errors across `6/6` live turns & GSC picker check                                                |
| `SAM2_CORE_RUNTIME_READY`                        | `TRUE`  | Deterministic suites + `5/5` focused + `1/1` exhaustive + clean D1/security gates                                       |
| `SAM2_FULL_INTEGRATION_READY`                    | `FALSE` | Blocked by external GSC `sports-ms.com` property permission (`BLOCKED_EXTERNAL_AUTH`)                                   |
| `SAM2_FULLY_OPERATIONAL`                         | `FALSE` | Held `FALSE` until `SAM2_GSC_AUTHENTICATED_VERIFIED = TRUE`                                                             |
| `SAM2_RELEASE_READY`                             | `FALSE` | Held `FALSE` until GSC authenticated verification passes and push/release approval is given                             |

---

## 13. Remaining Blockers & Explicit Authorization Boundaries

1. **Google Search Console property permission (`BLOCKED_EXTERNAL_AUTH`):** Awaiting user confirmation that the connected Google account (`hatem.samir.afifi@gmail.com` or a reconnected account via [SMS Search Console Settings](http://localhost:3101/p/367587e1-0c77-4d58-a2f8-7d7a171adfcb/settings#search-console)) has verified access to `sports-ms.com`, after which one bounded read-only `get_search_console_performance` verification request is authorized.
2. **Git push / release & SAM-3 boundaries:** Local commits only (zero push/merge/deploy/reset/stash executed). No further SAM implementation phase, no additional Ollama inference, and no SAM-3 work is started without separate authorization.
