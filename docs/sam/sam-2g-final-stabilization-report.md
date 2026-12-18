# SAM-2G stabilization · 16 December 2026

**Release blocked.** D1 passed integrity, all 179 saved IDs reconciled and the exhaustive response persisted. Two of three focused attempts succeeded. Approval of a release would require resolving external authorization, repeatability, latency and the strict repository gate.

## Scope and storage

Branch feat/keyword-intelligence-and-providers at 3e4015735d4a4d01773fdaff97b8b8f52bc27f6d. The baseline manifest covers modified and untracked files. The LF work copy overlays them on HEAD in Docker with shared dependencies. The existing SAM, Stage A, KD, governance and Vite changes were retained.

The active workerd database under /app/.wrangler/state/v3/d1/miniflare-D1DatabaseObject was the 64-character 8776…1f34.sqlite (2,015,645,696 bytes). The directory also contained empty d1.sqlite, metadata and backups. The NTFS3 bind had 64 GiB free and Docker overlay had 9.2 GiB. WAL mode, zero WAL bytes and 32 KiB SHM at inspection. Docker Python SQLite opened mode=ro, requested PRAGMA mmap_size=3000000000 (effective 2147418112), then PRAGMA quick_check returned one row **ok** directly. SQLite managed the read snapshot and WAL. The migration guard confirmed all 85 expected migrations through 0084. The ledger has 90 entries.

Mapped reads completed where earlier scans timed out. NTFS overhead is plausible. A separate host read-only connection failed during startup with a read-only write error. The browser harness reused the verified SMS project ID instead. The observations do not isolate lock contention, sidecar access or Miniflare as the previous cause. Free space and corruption have no supporting evidence as causes.

## Focused live benchmark

Same Arabic historical prompt, SMS, Ollama Cloud GLM-5.3, medium gather and low synthesis policy. Browser timings include UI overhead. Tool times can overlap.

| Attempt | Server ms | Browser ms | Tool ms | Model ms | Input / output | Calls / steps / recoveries | Outcome                            |
| ------- | --------: | ---------: | ------: | -------: | -------------- | -------------------------- | ---------------------------------- |
| 1       |     40061 |      44475 |   24676 |    23233 | 28790 / 3447   | 3 / 2 / 0                  | Three opportunities, 50 saved rows |
| 2       |         — |      10121 |       — |        — | —              | —                          | Tool loading failed before answer  |
| 3       |     28016 |      29806 |   24807 |    20265 | 31684 / 3431   | 6 / 2 / 0                  | Three opportunities, 50 saved rows |

Completed-only min / median / max were 28016 / 34038.5 / 40061 ms. The median beats 64425 ms at comparable effort but exceeds 31477 ms. One success beat the strict reference. Both used fewer tokens than 81596 / 11514. The third called cached Mangools four times. Argument equality was unavailable, so deduplication could discard distinct evidence. The trace lacks first-token timestamps and provider queue times. Host contention and overlapping checks limit comparability. No additional live attempts or threshold changes.

## Exhaustive verification

The agent returned 50 + 50 + 50 + 29 rows, 179 unique IDs, zero omitted. The independent transaction in cluster.py checks exact set equality against D1. clusters.json assigns each row one deterministic topic by first matching rule, including 15 other rows for review. These are reproducible analyst assignments independent of the model summary. Commercial or transactional intent marks 63 candidates. There is no inferred intent override. Stored intent counts are 111 informational, 51 commercial, 12 transactional, 4 navigational and 1 unknown. Volume has 98 positive, 18 zero and 63 unknown values. KD has 43 measurements. None of the nine cached KGR observations matched a saved keyword and locale. The response reconciled those coverage figures. Competitor claims were not independently audited.

The terminal trace arrived 165410 ms after browser start with 1805 text frames and one done frame. Backend elapsed was 82914 ms. HTTP 200 returned one assistant message identical to streamed text on two reads. The 130 s deadline was missed even though the harness reported timedOut=false because it tests absence of terminalAt after waiting for the composer. The 82496 ms gap includes client scheduling, startup and transport. Memory pressure occurred during this run. The prior timeout cannot be uniquely assigned to provider, WebSocket or persistence. Preserve the deadline and measure arrival directly.

## Auth, usage and integration

OpenCode identified the session subscription and timed out before editing. The local correction selects a settled null session only for local_noauth in src/lib/auth-client.ts. The hosted and Access modes retain Better Auth. src/lib/auth-client.test.ts exercises the three modes. The prior session 404 disappeared from SAM and Settings. Server authorization is unchanged.

**BLOCKED_EXTERNAL_AUTH.** A stored connection still displayed Connected after the prior Google denial. The first picker request timed out. On retry the picker and reconnect control appeared, alongside a React state-update-before-mount warning. A separate SAM and Settings request listener recorded zero session requests and zero console errors. The local console flag is scoped to the auth-session noise. To restore access open [SMS settings](http://localhost:3101/p/367587e1-0c77-4d58-a2f8-7d7a171adfcb/settings#search-console), choose Change property, select Reconnect with Google or Connect another Google account with an account that has sports-ms.com access, grant read access and select the matching property. One authenticated read awaits consent.

Before and after JSON matched including reservations. KGR 9, Bright Data 2 upstream / 1 billable, Mangools 280 units, Serper 28 units / 26 credits, rank runs 195, GSC syncs 57. Rank dispatch totals stayed 8026 DataForSEO, 35 SE Ranking, 4678 Serper and 55 Zenserp. These are local recorded counters. AI inference occurred separately. OpenCode reported $0.404402 and the SAM provider invoice is unknown.

## Gates and decision

Docker pnpm types:check produced no diagnostics. Production build including tsc exited 0. Playwright passed 3/3. The first regression run passed 1265 of 1269 under load. Three cases exceeded 15 seconds and a fourth saw an unexpected mock call after a timeout. Both affected files passed 13/13 in isolation without timeout changes. The complete rerun passed 1269 tests across 152 files including SAM, streaming, Native KD, Stage A, MCP and outbound governance. The separate authorization run passed 107 tests across 13 files. Docker was healthy. These checks cover local behavior and recorded usage, without independent network capture. Further live inference requires a budget decision.

Both LF copies passed pnpm format:check. CRLF archive formatting failed and .gitattributes only pins shell files. Consider explicit LF for TS, JS, JSON and Markdown in a separate reviewed normalization change. Scoped formatting and lint passed on 18 files. Type-aware lint failed with exactly the same 27 file and 3 function length errors on both LF copies. No diagnostic errors intersect changed files. See [debt plan](sam-2g-lint-debt.md). Git diff --check passed. The tracked diff totals 24 files, +1954 / −758, of which this phase contributes +6 / −1 in auth-client.ts. New files are its test, this report and the debt plan. SHA-256 checks verified the baseline changes.

Readiness is conservative because a focused turn failed and terminal delivery exceeded the prior deadline. Existing live flags retain SAM-2F evidence including cancellation, provenance and graceful failure. The exhaustive completion flag describes actual eventual completion. No release, lint waiver or threshold adjustment is assumed.

| Flag                                            | Result    |
| ----------------------------------------------- | --------- |
| `SAM2_OLLAMA_CONNECTED`                         | TRUE      |
| `SAM2_LIVE_KGR_VERIFIED`                        | TRUE      |
| `SAM2_LIVE_MULTI_SOURCE_VERIFIED`               | TRUE      |
| `SAM2_FULL_DATASET_COVERAGE_VERIFIED`           | TRUE      |
| `SAM2_LIVE_STOP_RESUME_VERIFIED`                | TRUE      |
| `SAM2_LIVE_TOKEN_EFFICIENCY_VERIFIED`           | TRUE      |
| `SAM2_FOCUSED_LATENCY_ACCEPTANCE_VERIFIED`      | FALSE     |
| `SAM2_TELEMETRY_VERIFIED`                       | TRUE      |
| `SAM2_PROVENANCE_VERIFIED`                      | TRUE      |
| `SAM2_GSC_GRACEFUL_FAILURE_VERIFIED`            | TRUE      |
| `SAM2_GSC_AUTHENTICATED_VERIFIED`               | FALSE     |
| `SAM2_ZERO_SEO_CREDIT_CONSUMPTION`              | TRUE      |
| `SAM2_D1_INTEGRITY_VERIFIED`                    | TRUE      |
| `SAM2_OUTBOUND_GOVERNANCE_VERIFIED`             | TRUE      |
| `SAM2_DOCKER_HEALTHY`                           | TRUE      |
| `SAM2_WORKSPACE_TYPES_AND_ALL_GATES`            | FALSE     |
| `SAM2_FULLY_OPERATIONAL`                        | **FALSE** |
| `SAM2_CORE_RUNTIME_READY`                       | FALSE     |
| `SAM2_EXHAUSTIVE_TERMINAL_COMPLETION_VERIFIED`  | TRUE      |
| `SAM2_KEYWORD_CLUSTER_ASSIGNMENTS_VERIFIED`     | TRUE      |
| `SAM2_FOCUSED_BENCHMARK_REPEATABILITY_VERIFIED` | FALSE     |
| `SAM2_NO_NEW_LINT_ERRORS`                       | TRUE      |
| `SAM2_REPOSITORY_LINT_CLEAN`                    | FALSE     |
| `SAM2_FORMATTING_VERIFIED`                      | TRUE      |
| `SAM2_LOCAL_NOAUTH_CONSOLE_CLEAN`               | TRUE      |
| `SAM2_FULL_INTEGRATION_READY`                   | FALSE     |
| `SAM2_RELEASE_READY`                            | FALSE     |

## Local evidence

- [baseline.sha256](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/baseline.sha256)
- [clusters.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/clusters.json)
- [cluster.py](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/cluster.py)
- [browser-focus1.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/browser-focus1.json)
- [browser-focus2.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/browser-focus2.json)
- [browser-focus3.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/browser-focus3.json)
- [browser-acceptance-all.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/browser-acceptance-all.json)
- [browser-persisted-acceptance-all.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/browser-persisted-acceptance-all.json)
- [lint.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/lint.json)
- [before.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/before.json)
- [final.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/final.json)
- [gsc-recheck.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/gsc-recheck.json)
- [session-check.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/session-check.json)
- [types](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/types)
- [build](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/build)
- [headfmt](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/headfmt)
- [fmt](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/fmt)
- [scopedlint](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/scopedlint)
- [scopedfmt](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/scopedfmt)
- [tests](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/tests)
- [isolated](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/isolated)
- [recheck](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/recheck)
- [authorization](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/authorization)
- [rtl.log](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/rtl.log)
- [delegate/result.json](/home/hatem/.codex/visualizations/2026/12/14/01a27676-761d-7402-bf7c-8c9dd8fbffd0/sam-2g/delegate/result.json)
