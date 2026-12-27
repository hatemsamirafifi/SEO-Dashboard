# OpenSEO — SAM-3 Final Acceptance Report

- **Date:** 2026-12-27
- **Branch:** `feat/keyword-intelligence-and-providers`
- **Base HEAD SHA:** `45ff7f6e52fb2ee97a27eddf22b7c31eec64531d` (uncommitted SAM-3 working tree; no `git push`, `merge`, `reset`, `stash`, or deploy performed)
- **Database Schema / Migrations:** No new D1 or Postgres migrations created (`OPENSEO_ALLOW_AUTO_MIGRATE=false`; 85/85 local D1 migrations applied through `0084_kgr_brightdata.sql`). Optional relational `0085` migration is deferred for explicit owner approval.
- **Live Paid Inference / Paid SEO Calls:** None executed (all tests use deterministic mocks and Playwright route/WebSocket mocks).
- **Concurrent Dirty User Work Preserved:** All pre-existing uncommitted files outside SAM-3 scope were left untouched (`.env.docker.example`, `.env.example`, `compose.dev.yaml`, `src/client/features/keywords/hooks/useKeywordResearchData.ts`, `src/client/features/keywords/page/KeywordResearchSources.test.tsx`, `src/server/features/keywords/**`, `src/server/lib/errors.ts`, `src/server/lib/gscClient.*`, `src/server/lib/kgr/historical-import.test.ts`, `src/server/lib/seo-data/**`, `src/server/lib/seranking/**`, `src/shared/keyword-research-sources.ts`, `src/types/keywords.ts`).
- **Frozen Research Artifacts:** Untouched (`git status --short docs/native-kd reports/native-kd src/server/lib/keyword-difficulty` returned empty). Market-Level KD Engine C remains `inactive_blocked` (`numericKd: null`).

---

## 1. Confirmed Timeout Root Cause

The reported Arabic timeout message:

> `"انتهت مهلة رد سام. اطلب منه المتابعة من النتائج المتاحة."`

was traced to the local Durable Object SQLite database:

- **DO DB:** `.wrangler/state/v3/do/open-seo-SamChatAgent/2df472aa1cd78610329415576a90be85f7eaecfe5f7c85290ca6f5422c05883c.sqlite`
- **Session / Project:** `0e1a9ca1-071c-4a2c-ad7b-7b0ae63ee220` / `08012b42-1c82-49c0-ba9d-26c3d04f17c4` (`flierheat.com`)
- **User message:** `d2cczOPL0f0sVKQs` (`2026-12-24 22:04:10`): `"عايز كلمات مفتاحية طويلة الذيل اششتغل عليها لمقالات جديدة"`
- **Assistant message:** `8e5cfa35-39fe-49a8-a54d-1b96293e0d93` (`2026-12-24 22:08:33`, **263s elapsed**), truncated mid-table at `"| دليل سخانات الم"` after `list_saved_keywords` returned 0 rows and `research_keywords` returned 0 rows for 4 seeds (SE Ranking credit/budget exhaustion, Google Ads skipped, GSC permission error/unavailable).
- **Persisted terminal marker:** `_cf_KV["cf:chat:last-terminal"]` matched the exact Arabic `SAM_GENERATION_TIMEOUT` string.
- **Mechanism:** `AI_AGENT_MAX_TURN_MS` was unset in container env, defaulting to `240_000` in `src/server/features/sam/samGenerationPolicy.ts:47` and passed as plain number `timeout: 240_000` in `SamChatAgent.ts:575`. The AI SDK `streamText` interprets a plain numeric timeout as `{ totalMs: 240_000 }`, aborting the entire turn and mapping to `SAM_GENERATION_TIMEOUT` in `samStreamCompletion.ts`.

### Additional Confirmed Defects Fixed

1. **GSC Pagination Cursor Skip (`src/server/features/sam/samGscBounding.ts`):** Previously forwarded upstream `nextStartRow: 1000` while slicing output to 50 rows, silently omitting rows `50..999`. Fixed to advance cursor by `startRow + bounded.length` and return `datasetCoverage`.
2. **GSC Tool-Path Discrepancy (`src/server/features/gsc/services/GscService.ts`):** `get_search_console_performance` omitted `organizationId` while `research_keywords` passed it, causing `GscService.ts:251` (`if (input.organizationId && !connection.gscAccountId) throw FORBIDDEN`) to falsely reject valid legacy connections. Fixed while strictly preserving `connection.organizationId !== input.organizationId` tenant isolation.

---

## 2. Phase Deliverables & Companion Audit Documents

- [sam-3-capability-audit.md](file:///media/hatem/Driver%20E/SEO-Dashboard/docs/sam/sam-3-capability-audit.md) — Existing capability matrix, tool inventory, dependency graph, and reuse decisions.
- [sam-3-execution-limits-audit.md](file:///media/hatem/Driver%20E/SEO-Dashboard/docs/sam/sam-3-execution-limits-audit.md) — Full execution-limit audit (provider physical limits vs artificial application caps).
- [sam-3-architecture-and-implementation-plan.md](file:///media/hatem/Driver%20E/SEO-Dashboard/docs/sam/sam-3-architecture-and-implementation-plan.md) — Target vs existing architecture, phased plan, and security/cost-governance design.

---

## 3. Reused vs Newly Implemented Capabilities

| Capability Domain                                                 | Action                 | Details                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SAM-2 Durable Object runtime, streaming, trace, cancellation, RTL | **REUSE + EXTEND**     | Reused `SamChatAgent`, `samTraceBroadcast`, `samGenerationLifecycle`, `useSamReconciliation`, and SAM-2 RTL rendering. Extended with persistent task state, execution profiles, and HTTP endpoints (`GET /task`, `POST /task/cancel`, `POST /task/resume`).                                                                                                                                                                                                                      |
| Adaptive execution & timeout removal                              | **EXTEND**             | Added `src/shared/samExecutionProfile.ts` (default `unlimited`), removed `totalMs` cap in `deep_research`/`unlimited`, pass `{ stepMs, chunkMs }` only (never `Infinity`), and added `samProgressGuard.ts` (`no_progress_loop`, `repeated_tool_loop`, `budget_exhausted`, `max_segments_reached`).                                                                                                                                                                               |
| Persistent task lifecycle & auto-continuation                     | **IMPLEMENT**          | Added `samTaskState.ts`, `samTaskLifecycle.ts` (DO `ctx.storage` checkpoints + persistent cancel markers), `samAutoContinuation.ts`, and `samTurnBootstrap.ts`.                                                                                                                                                                                                                                                                                                                  |
| Unified capability registry & external MCP                        | **IMPLEMENT**          | Added `samExternalMcp.ts`, `samCapabilityRegistry.ts`, `samExternalMcpStore.ts` (tenant-isolated encrypted credentials via `credentialCrypto`, SSRF check), `samExternalMcpClient.ts` (allowlist/blocklist, write/paid approval gates, safe read retries, untrusted output sanitization, audit logs), and `src/serverFunctions/samCapabilities.ts`. Wired into `SamChatAgent.beforeTurn`.                                                                                        |
| Autonomous open-web research                                      | **REUSE + IMPLEMENT**  | Reused existing HTML analyzer / SSRF URL validation (`normalizeAndValidateStartUrl`). Added `samSafeFetch.ts` (SSRF + manual redirect hop validation max 3 + `robots.txt` compliance), `samWebResearchHelpers.ts`, `samWebCrawl.ts` (sitemap discovery + crawl up to 40 pages), and `samWebResearchTools.ts` (`web_fetch`, `analyze_page`, `inspect_robots`, `discover_sitemap`, `crawl_website`, `web_search`, `research_serp`, `discover_competitors`, `analyze_content_gap`). |
| Complete dataset processing & long-tail keywords                  | **EXTEND + IMPLEMENT** | Fixed `samGscBounding.ts` cursor skip + `GscService.ts` legacy connection check. Added `samDatasetPaginator.ts`, `samCompleteDatasetTool.ts` (`process_complete_dataset`), and `samKeywordIntelligence.ts` (`extract_keyword_ideas` with strictly `null` unmeasured metrics and explicit provenance).                                                                                                                                                                            |
| Custom Skills System                                              | **IMPLEMENT**          | Added `samSkills.ts`, `samSkillParser.ts` (pure runtime-agnostic frontmatter parser + Prettier multi-line indented JSON support + security/tool-escalation validation), `samSkillRepository.ts`, `samSkillOrchestrator.ts`, `builtinSkills.ts`, and `src/serverFunctions/samSkills.ts`.                                                                                                                                                                                          |
| `human-first-seo-writer` Reference Skill                          | **IMPLEMENT**          | Implemented purely as a reusable `SKILL.md` (`src/server/features/sam/skills/builtin/human-first-seo-writer/SKILL.md`), never hardcoded into `SamChatAgent`, covering stages A–H, 13 deliverables, AR+EN editorial guidance, `free_first`, and no auto-publishing.                                                                                                                                                                                                               |
| UI (Execution Profiles, Progress, Skills & MCP)                   | **EXTEND + IMPLEMENT** | Added `SamExecutionSettings.tsx`, `SamResearchProgress.tsx`, `SamSkillsTab.tsx`, `SamSkillCard.tsx`, `SamExternalMcpPanel.tsx`. Extended `SamChat.tsx`, `SamConversation.tsx`, `useSamReconciliation.ts`, and `src/routes/_project/p/$projectId/sam.tsx` (`"skills"` tab).                                                                                                                                                                                                       |

---

## 4. Exact SAM-3 Files Changed & Created

### Modified (SAM-3 Scope Only)

- `src/client/features/sam/SamChat.tsx`
- `src/client/features/sam/SamConversation.tsx`
- `src/client/features/sam/useSamReconciliation.ts`
- `src/routes/_project/p/$projectId/sam.tsx`
- `src/server/features/gsc/services/GscService.ts`
- `src/server/features/sam/SamChatAgent.ts`
- `src/server/features/sam/samChatTools.ts`
- `src/server/features/sam/samGenerationModel.ts`
- `src/server/features/sam/samGenerationPolicy.ts`
- `src/server/features/sam/samGscBounding.test.ts`
- `src/server/features/sam/samGscBounding.ts`
- `src/server/features/sam/samStreamCompletion.ts`
- `src/server/features/sam/samSystemPrompt.ts`
- `src/server/features/sam/samToolSelection.ts`
- `src/server/features/sam/samTraceBroadcast.ts`
- `src/shared/samToolTraceTypes.ts`

### Created

- `docs/sam/sam-3-capability-audit.md`
- `docs/sam/sam-3-execution-limits-audit.md`
- `docs/sam/sam-3-architecture-and-implementation-plan.md`
- `docs/sam/sam-3-final-acceptance-report.md`
- `e2e/sam-3-autonomous.spec.ts`
- `src/client/features/sam/SamExecutionSettings.tsx`
- `src/client/features/sam/SamResearchProgress.tsx`
- `src/client/features/sam/skills/SamExternalMcpPanel.tsx`
- `src/client/features/sam/skills/SamSkillCard.tsx`
- `src/client/features/sam/skills/SamSkillsTab.tsx`
- `src/server/features/gsc/gscServiceConsistency.test.ts`
- `src/server/features/sam/capabilities/samCapabilityRegistry.ts`
- `src/server/features/sam/mcp/samExternalMcpClient.ts`
- `src/server/features/sam/mcp/samExternalMcpStore.ts`
- `src/server/features/sam/research/samKeywordIntelligence.ts`
- `src/server/features/sam/research/samSafeFetch.ts`
- `src/server/features/sam/research/samWebCrawl.ts`
- `src/server/features/sam/research/samWebResearchHelpers.ts`
- `src/server/features/sam/research/samWebResearchTools.ts`
- `src/server/features/sam/samAdaptiveExecution.test.ts`
- `src/server/features/sam/samAutoContinuation.ts`
- `src/server/features/sam/samCapabilitiesAndResearch.test.ts`
- `src/server/features/sam/samCompleteDatasetTool.ts`
- `src/server/features/sam/samDatasetPaginator.ts`
- `src/server/features/sam/samGenerationStreamHelpers.ts`
- `src/server/features/sam/samProgressGuard.ts`
- `src/server/features/sam/samTaskLifecycle.ts`
- `src/server/features/sam/samTurnBootstrap.ts`
- `src/server/features/sam/skills/builtin/human-first-seo-writer/SKILL.md`
- `src/server/features/sam/skills/builtinSkills.ts`
- `src/server/features/sam/skills/humanFirstSeoWriter.test.ts`
- `src/server/features/sam/skills/samSkillOrchestrator.ts`
- `src/server/features/sam/skills/samSkillParser.ts`
- `src/server/features/sam/skills/samSkillRepository.ts`
- `src/server/features/sam/skills/samSkills.test.ts`
- `src/serverFunctions/samCapabilities.ts`
- `src/serverFunctions/samSkills.ts`
- `src/shared/samExecutionProfile.ts`
- `src/shared/samExternalMcp.ts`
- `src/shared/samSkills.ts`
- `src/shared/samTaskState.ts`

---

## 5. Verification Evidence

| Check                                          | Command / Scope                                                                                                                                                                                                                                    | Result                                                            | Notes                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TypeScript (`types:check`)                     | `docker exec openseo-dev-app pnpm types:check` (`tsc --noEmit`)                                                                                                                                                                                    | **PASS** (exit 0, 2m56s)                                          | 0 errors across repo.                                                                                                                                                                                                                                                                                                                                                                |
| Production build (`pnpm build`)                | `docker exec openseo-dev-app pnpm build` (`vite build && tsc --noEmit`)                                                                                                                                                                            | **PASS** (exit 0, 4m16s)                                          | Client + server bundles built cleanly (`✓ built in 1m 15s`, including `sam`, `samCapabilities`, `samSkills`, `samChatTools`), followed by `tsc --noEmit` with 0 errors (`BUILD_EXIT=0`). Note: an earlier run (`task-454`) succeeded in `vite build` (`3,908` modules, `1m 7s`) before the chained `tsc --noEmit` hit OOM (`EXIT_CODE=137`); the clean solo rerun passed end-to-end. |
| Repo-wide lint (`oxlint --type-aware`)         | `docker exec openseo-dev-app npx oxlint . --type-aware --format json`                                                                                                                                                                              | **PASS** (exit 0, 26s)                                            | `REPO_OXLINT_ERRORS: 0`, `WARNINGS: 173` repo-wide (`SAM_ERROR_COUNT: 0`, `SAM_WARNINGS: 12` — all `no-unsafe-type-assertion` warnings; 9 in new SAM-3 files).                                                                                                                                                                                                                       |
| Prettier formatting                            | `npx prettier --write` / `--check` on SAM-3 files & `e2e/sam-3-autonomous.spec.ts`                                                                                                                                                                 | **PASS** (exit 0)                                                 | All SAM-3 modified/new files formatted.                                                                                                                                                                                                                                                                                                                                              |
| SAM + MCP + AI + GSC + Audit + SEO-data Vitest | `DATAFORSEO_ENABLED=true RUN_LIVE_DATAFORSEO_TESTS=false npx vitest run src/server/features/sam src/client/features/sam src/server/mcp src/server/features/ai src/server/features/gsc src/server/lib/audit src/server/lib/seo-data --reporter=dot` | **PASS** (exit 0, 49.15s)                                         | **148/148 test files, 1,445/1,445 tests passed.**                                                                                                                                                                                                                                                                                                                                    |
| App authorization Vitest                       | `docker exec openseo-dev-app npx vitest run src/serverFunctions/*.authorization.test.ts --reporter=dot`                                                                                                                                            | **PASS** (exit 0, 6.68s)                                          | **12/12 test files, 104/104 tests passed.**                                                                                                                                                                                                                                                                                                                                          |
| Concurrent dirty SE Ranking auth test          | `src/server/lib/seranking/scoped-live-authorization.test.ts:327`                                                                                                                                                                                   | **OUT OF SCOPE / FAILED** (prior run: 12/13 files, 106/107 tests) | Belongs to concurrent uncommitted SE Ranking workstream; not modified by SAM-3.                                                                                                                                                                                                                                                                                                      |
| Playwright E2E — SAM-2 RTL regression          | `PLAYWRIGHT_BASE_URL=http://localhost:3101 npx playwright test e2e/sam-rtl.spec.ts e2e/sam-3-autonomous.spec.ts --reporter=list`                                                                                                                   | **PASS** (`3/3` tests: 5.1s, 7.5s, 7.6s; exit 0)                  | Ran against `http://localhost:3101` using unmodified default `playwright.config.ts` (video/trace defaults active after installing `ffmpeg-linux`).                                                                                                                                                                                                                                   |
| Playwright E2E — SAM-3 autonomous UI           | `PLAYWRIGHT_BASE_URL=http://localhost:3101 npx playwright test e2e/sam-rtl.spec.ts e2e/sam-3-autonomous.spec.ts --reporter=list`                                                                                                                   | **PASS** (`1/1` test: 5.8s; combined `4 passed (27.5s)`, exit 0)  | Verified default `unlimited` profile, `external_website` standalone target URL, progress bar (`50/282 rows`, `Segment 2`), Cancel POST call, and Skills & MCP tab showing `human-first-seo-writer` & `External MCP Servers`.                                                                                                                                                         |
| D1 migrations status                           | `docker exec openseo-dev-app pnpm db:migrate:status`                                                                                                                                                                                               | **PASS** (exit 0)                                                 | `All 85 local D1 migrations are already applied (latest: 0084_kgr_brightdata.sql).`                                                                                                                                                                                                                                                                                                  |
| D1 SQLite read check (no mmap)                 | Python `sqlite3` read-only metadata check (without `mmap_size=3000000000`)                                                                                                                                                                         | **PASS** (exit 0)                                                 | 116 tables, 11 projects (`2,114,695,168` bytes). Note: earlier attempt using `PRAGMA mmap_size=3000000000` threw `Bus error` (exit 135) and left a stray `core` dump which was deleted; non-mmap read check succeeded. Full non-mmap `PRAGMA quick_check` not re-run.                                                                                                                |
| Git diff check & frozen KD artifacts           | `git diff --check` + `git status --short docs/native-kd reports/native-kd src/server/lib/keyword-difficulty`                                                                                                                                       | **PASS** (exit 0)                                                 | No whitespace/conflict errors (`DIFF_CHECK_OK`, LF/CRLF warnings only). Zero edits to frozen KD artifacts.                                                                                                                                                                                                                                                                           |

---

## 6. Security & Cost-Governance Assessment

- **Tenant & project isolation:** Preserved in `GscService.ts`, `samExternalMcpStore.ts`, `samSkillRepository.ts`, and `src/serverFunctions/*.authorization.test.ts` (12/12, 104/104 pass).
- **SSRF & outbound safety:** `samSafeFetch.ts` validates starting URL and every manual redirect hop (max 3) via `normalizeAndValidateStartUrl`, rejects private/internal networks, and respects `robots.txt`.
- **Untrusted content & skill security:** External MCP outputs and webpage extracts are sanitized and treated strictly as data; `samSkillParser.ts` validates schemas and blocks tool/security escalation attempts. Restricted outbound governance field names (`rawHtml`, `pageStructure`, `competitorBreakdown`, `rawResponse`, `rawProviderPayload`, `openPageRank`, `referringDomains`, `experimentalScore`, `nativeKdScore`) are avoided across SAM-3 tools.
- **Credential isolation:** External MCP credentials are encrypted via `credentialCrypto`.
- **Free-first & spending controls:** Default routing stays `free_first`; paid external MCP tools and write operations require explicit approval gates; no unapproved paid inference or SEO API calls were introduced.
- **No auto-publishing:** `human-first-seo-writer` explicitly produces deliverables without publishing to external sites.
- **No fabricated metrics:** Unmeasured keyword metrics strictly return `null` with explicit provenance labels (`measured`, `cached`, `public_observation`, `first_party`, `ai_inferred`, `unknown`).

---

## 7. Remaining Limitations & Items Requiring Owner Approval

1. **Live paid AI inference & multi-segment benchmark:** Not run (requires explicit owner authorization and budget).
2. **External headless browser JS rendering (`web_browse`):** HTTP fetching + HTML extraction + sitemap/robots crawl are implemented; live JS-rendered browsing for SPA-only sites requires an external authorized browser renderer integration.
3. **Optional relational DB migration (`0085`):** Skills and external MCP server registrations currently persist in tenant-isolated KV/DO-compatible storage (`samSkillRepository.ts` / `samExternalMcpStore.ts`) with zero schema migrations. Promoting them to normalized SQLite/Postgres tables requires explicit owner approval for `0085`.
4. **Live GSC OAuth property permission on SMS / user projects:** Code-side `GscService.ts` discrepancy is fixed; verifying actual live Google Search Console API access depends on the account's granted OAuth permissions on Google's side.
5. **Concurrent dirty SE Ranking auth test:** `src/server/lib/seranking/scoped-live-authorization.test.ts:327` failed in the earlier authorization sweep and belongs to concurrent uncommitted user work outside SAM-3.
6. **9 `no-unsafe-type-assertion` warnings in new SAM-3 files:** Zero lint errors; tightening these type assertions is optional cleanup.
7. **Release actions:** No `git commit`, `git push`, `merge`, or production deployment has been performed.

---

## 8. Final Acceptance Flags (31 Required)

| Flag                                            | Status    | Basis                                                                                                                                                                                                                                                      |
| ----------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SAM3_EXISTING_CAPABILITY_AUDIT_COMPLETE`       | **TRUE**  | Completed in `docs/sam/sam-3-capability-audit.md` and `sam-3-execution-limits-audit.md`.                                                                                                                                                                   |
| `SAM3_EXISTING_CAPABILITIES_REUSED`             | **TRUE**  | Reused SAM-2 DO runtime, trace, reconciliation, RTL, HTML analyzer, URL SSRF validator, and `credentialCrypto`.                                                                                                                                            |
| `SAM3_FIXED_TASK_TIMEOUT_REMOVED`               | **TRUE**  | `totalMs` timeout removed in `deep_research`/`unlimited`; verified in `samAdaptiveExecution.test.ts`.                                                                                                                                                      |
| `SAM3_ADAPTIVE_EXECUTION_VERIFIED`              | **TRUE**  | Verified via `samAdaptiveExecution.test.ts` (tasks >4 min, >48 steps, >24 tools, loop/budget/stall guards).                                                                                                                                                |
| `SAM3_UNLIMITED_LOGICAL_TASK_MODE_VERIFIED`     | **TRUE**  | Default `unlimited` profile verified in unit tests + `e2e/sam-3-autonomous.spec.ts` (deterministic mocks).                                                                                                                                                 |
| `SAM3_AUTOMATIC_CONTINUATION_VERIFIED`          | **TRUE**  | Verified via `samAdaptiveExecution.test.ts` (`samAutoContinuation.ts`, no duplicate tool calls/messages).                                                                                                                                                  |
| `SAM3_TASK_PERSISTENCE_VERIFIED`                | **TRUE**  | DO `ctx.storage` checkpoint/resume/cancel lifecycle verified in `samAdaptiveExecution.test.ts`; browser reload persistence for SAM-2 history verified in `sam-rtl.spec.ts`.                                                                                |
| `SAM3_COMPLETE_DATASET_PROCESSING_VERIFIED`     | **TRUE**  | Fixed `samGscBounding.ts` cursor skip + `samDatasetPaginator.ts` / `samCompleteDatasetTool.ts` verified in `samGscBounding.test.ts` and `samCapabilitiesAndResearch.test.ts`.                                                                              |
| `SAM3_DYNAMIC_TOOL_DISCOVERY_VERIFIED`          | **TRUE**  | `samCapabilityRegistry.ts` + `samToolSelection.ts` + `samTurnBootstrap.ts` verified in `samCapabilitiesAndResearch.test.ts`.                                                                                                                               |
| `SAM3_AUTONOMOUS_WEB_RESEARCH_VERIFIED`         | **TRUE**  | HTTP/HTML/robots/sitemap/crawl tools verified with deterministic mocks in `samCapabilitiesAndResearch.test.ts` (`web_browse` JS rendering not bundled — see Limitations).                                                                                  |
| `SAM3_RESEARCH_WITHOUT_GSC_VERIFIED`            | **TRUE**  | Verified in `samCapabilitiesAndResearch.test.ts` and `humanFirstSeoWriter.test.ts`.                                                                                                                                                                        |
| `SAM3_RESEARCH_WITHOUT_GA4_VERIFIED`            | **TRUE**  | Verified in `samCapabilitiesAndResearch.test.ts` and `humanFirstSeoWriter.test.ts`.                                                                                                                                                                        |
| `SAM3_PROJECT_INDEPENDENT_RESEARCH_VERIFIED`    | **TRUE**  | Standalone `external_website` mode verified in `samCapabilitiesAndResearch.test.ts` and `e2e/sam-3-autonomous.spec.ts`.                                                                                                                                    |
| `SAM3_RESEARCH_WITHOUT_PAID_PROVIDERS_VERIFIED` | **TRUE**  | Verified in `samCapabilitiesAndResearch.test.ts` (`free_first` + public/cached/AI-inferred fallback).                                                                                                                                                      |
| `SAM3_LONG_TAIL_KEYWORD_RESEARCH_VERIFIED`      | **TRUE**  | `extract_keyword_ideas` verified in `samCapabilitiesAndResearch.test.ts` (null unmeasured metrics + provenance).                                                                                                                                           |
| `SAM3_COMPETITOR_RESEARCH_VERIFIED`             | **TRUE**  | `discover_competitors` / `analyze_content_gap` verified in `samCapabilitiesAndResearch.test.ts`.                                                                                                                                                           |
| `SAM3_EXTERNAL_MCP_EXTENSIBILITY_VERIFIED`      | **TRUE**  | `samExternalMcpStore.ts`, `samExternalMcpClient.ts`, `samCapabilities.ts`, and `SamExternalMcpPanel.tsx` verified in `samCapabilitiesAndResearch.test.ts` + UI E2E (no live external MCP server tested).                                                   |
| `SAM3_CUSTOM_SKILLS_VERIFIED`                   | **TRUE**  | Verified in `samSkills.test.ts` (CRUD, versioning, enable/disable, progressive loading).                                                                                                                                                                   |
| `SAM3_SKILL_IMPORT_EXPORT_VERIFIED`             | **TRUE**  | `SKILL.md` import/export & Prettier multi-line JSON parsing verified in `samSkills.test.ts`.                                                                                                                                                               |
| `SAM3_SKILL_SECURITY_VERIFIED`                  | **TRUE**  | Tool escalation rejection & untrusted instruction guards verified in `samSkills.test.ts`.                                                                                                                                                                  |
| `SAM3_SKILL_ORCHESTRATION_VERIFIED`             | **TRUE**  | Multi-step / multi-skill orchestration & checkpointing verified in `samSkills.test.ts`.                                                                                                                                                                    |
| `SAM3_HUMAN_FIRST_SEO_WRITER_VERIFIED`          | **TRUE**  | Verified in `humanFirstSeoWriter.test.ts` (AR+EN, stages A–H, 13 deliverables, no auto-publish) + visible in `e2e/sam-3-autonomous.spec.ts`.                                                                                                               |
| `SAM3_COMPLETE_CONTENT_WORKFLOW_VERIFIED`       | **TRUE**  | End-to-end mocked workflow (research → brief → article → SEO optimization → editorial QA → deliverables) verified in `humanFirstSeoWriter.test.ts`.                                                                                                        |
| `SAM3_USER_CANCELLATION_VERIFIED`               | **TRUE**  | Persistent cancel marker blocks continuation (unit tests) + Cancel button POST verified in `e2e/sam-3-autonomous.spec.ts`.                                                                                                                                 |
| `SAM3_EVIDENCE_PROVENANCE_VERIFIED`             | **TRUE**  | Explicit provenance tags verified in `samCapabilitiesAndResearch.test.ts` and `humanFirstSeoWriter.test.ts`.                                                                                                                                               |
| `SAM3_NO_FABRICATED_METRICS_VERIFIED`           | **TRUE**  | Unmeasured volume/KD/CPC/traffic strictly `null` verified in `samCapabilitiesAndResearch.test.ts`.                                                                                                                                                         |
| `SAM3_COST_GOVERNANCE_PRESERVED`                | **TRUE**  | Free-first routing, paid approval gates, and `budget_exhausted` pause verified in SAM-3 tests (no live paid API calls performed).                                                                                                                          |
| `SAM3_SECURITY_GOVERNANCE_PRESERVED`            | **TRUE**  | SSRF/redirect checks, tenant isolation, restricted governance keys, credential encryption, and `12/12` (`104/104`) app authorization tests pass.                                                                                                           |
| `SAM2_NO_REGRESSION`                            | **TRUE**  | `148/148` Vitest files (`1,445/1,445` tests) + `3/3` `e2e/sam-rtl.spec.ts` browser tests + `types:check` + `pnpm build` + repo `oxlint` (0 errors) all pass.                                                                                               |
| `SAM3_FULLY_OPERATIONAL`                        | **FALSE** | Deterministic architecture, tests, and UI are verified; live paid inference benchmark, live external GSC/MCP end-to-end runs, and JS-rendered `web_browse` are not yet verified in production conditions.                                                  |
| `SAM3_RELEASE_READY`                            | **FALSE** | Blocked pending owner review/approval, live inference benchmark, resolution of concurrent dirty `src/server/lib/seranking/scoped-live-authorization.test.ts`, optional `0085` migration decision, and separating SAM-3 commits from concurrent dirty work. |
