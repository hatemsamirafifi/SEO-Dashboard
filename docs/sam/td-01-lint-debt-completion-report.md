# TD-01 — Repository Technical Debt Completion Report

**Date:** 17 December 2026
**Branch / HEAD:** `feat/keyword-intelligence-and-providers` at `3e4015735d4a4d01773fdaff97b8b8f52bc27f6d`
**Workstream Verdict:** `TD01_REMAINING_LINT_ERRORS = 0` · `TD01_NO_NEW_REGRESSIONS = TRUE` · `TD01_COMPLETED = TRUE`

---

## 1. Executive Summary

Workstream TD-01 resolved all **30** pre-existing `oxlint --type-aware` length violations (`27 max-lines`, `3 max-lines-per-function`) documented in `docs/sam/sam-2g-lint-debt.md` across **29** source modules by mechanically extracting **40** cohesive sibling modules (**69** TD-01 files total):

- Zero lint rules weakened, zero `max-lines` / `max-lines-per-function` limit increases, zero broad exclusions, zero `eslint-disable` / `oxlint-disable` / `@ts-ignore` / `@ts-expect-error` suppressions added.
- 100% of existing public exports preserved (every moved symbol is re-exported from its original entry module).
- Zero live SAM inference consumed during TD-01 remediation; D1 SEO provider counters remained byte-identical (`before-d1.json === td01-after-d1.json`).
- Repo-wide `oxlint . --type-aware` reached **`0` errors** (`163` pre-existing warnings), `pnpm types:check` exited **`0`**, `pnpm build` exited **`0`**, `pnpm format:check` exited **`0`** (after formatting trailing whitespace on `synthetic-url-authority-cache-ops.ts`), and **229 unique test files / 2,113 unique test assertions passed with `0` failures**.

---

## 2. Wave-by-Wave Lint Error Progression

| Wave | Scope                                             | Modified Targets | Sibling Files Created | Targeted Verification                         | Repo-Wide Errors After Wave |
| ---: | ------------------------------------------------- | ---------------: | --------------------: | --------------------------------------------- | --------------------------: |
|    — | Baseline (LF snapshot `/tmp/sam2h-lf`)            |                — |                     — | `types:check` exit `0`, SAM `50/50`           |                          30 |
|    1 | Settings UI Cards, OpenPageRank Service & Credits |                5 |                     5 | `21/21` passed (`5` files), `types:check` 0   |                          25 |
|   2A | SE Ranking Pilot Guard, Ledger & Reconciliation   |                5 |                     8 | `265/265` passed (`25` files)                 |                          19 |
|   2B | SE Ranking Resumption, Planner & Synthetic Cache  |                6 |                     6 | `265/265` passed (`25` files)                 |                          13 |
|   3A | Unified Discovery, Mangools Guard, KD v2 & Cohort |                6 |                    12 | `606/606` passed (`72` files)                 |                           7 |
|   3B | Stage A Models/Manifest/Harness, Coverage & Ph5B  |                7 |                     9 | Full Phase B gate (`229` unique files/`2113`) |                       **0** |

**Total:** `29` modified target modules + `40` extracted sibling modules = `69` TD-01 files (`30` → `0` lint errors).

---

## 3. Concurrent External & Minimal Compatibility Corrections (Classified Separately)

These workspace items arrived concurrently outside TD-01 and are kept strictly separate from TD-01 file counts:

- **Pre-Wave-1 Formatting Cleanup (Decision 4):** Before Wave 1, formatted 4 existing non-SAM files flagged on the LF snapshot (`src/client/features/audit/launch/LaunchFormCard.tsx`, `src/client/features/backlinks/BacklinksSearchCard.tsx`, `src/client/features/domain/components/DomainSearchCard.tsx`, and `src/server/lib/keyword-difficulty/stage-a-native-kd-models.ts`).
- **Concurrent `TS2550` (`market-level-cache-and-isolation.test.ts:1018`):** Already resolved externally by the concurrent Market-Level KD workstream prior to Phase 2 baseline (`Promise.withResolvers` replaced with `new Promise<Response>(...)`); no edit required.
- **Concurrent `TS2783` (`scripts/market-level-kd-study-protocol-validation.ts:114`):** Rechecked before touching under authorization A2; already resolved externally (`errors: markdown.errors` moved after `...markdown`) and formatted externally along with `market-level-kd-study-claim-checks.ts`, `market-level-kd-study-dataset-helpers.ts`, and `market-level-kd-study-shared.ts` (all 4 confirmed `(unchanged)` by Prettier and `0` oxlint errors). No manual edit was applied to `scripts/market-level-kd-study-protocol-validation.ts`.

---

## 4. Extracted Files & Preserved Public Contracts

- **Wave 1 (`10` files):**
  - `src/client/features/settings/KeywordDifficultySettingsCard.tsx` ← `KeywordDifficultySettingsParts.tsx` (`KeywordDifficultySettingsPanel`, `KeywordDifficultySettingsCard` preserved)
  - `src/client/features/settings/OpenPageRankSettingsCard.tsx` ← `OpenPageRankSettingsParts.tsx` (`OpenPageRankSettingsCard` preserved)
  - `src/client/features/settings/GoogleAdsKeywordPlannerSettingsForm.tsx` ← `GoogleAdsKeywordPlannerFormControls.tsx` (`PlannerIdentityFields`, `PlannerAttestationSection`, `ACCESS_LEVEL_OPTIONS`, `PlannerBudgetControls`, `PlannerCurrencyControls` re-exported)
  - `src/server/features/settings/services/OpenPageRankSettingsService.ts` ← `OpenPageRankConfigResolver.ts` (all 12 exports preserved)
  - `src/server/lib/openpagerank/credits.ts` ← `credits-ledger.ts` (all 10 ledger/CAS/cooldown exports preserved)
- **Wave 2A (`13` files):**
  - `src/server/lib/seranking/pilot-guard.ts` ← `pilot-guard-types.ts`, `pilot-guard-validation.ts`, `pilot-guard-trace.ts`
  - `src/server/lib/seranking/durable-credit-ledger-schema.ts` ← `durable-credit-ledger-record.ts`, `durable-credit-ledger-storage.ts`
  - `src/server/lib/seranking/durable-credit-ledger.ts` ← `durable-credit-ledger-mutations.ts`
  - `src/server/lib/seranking/billing-reconciliation.ts` ← `billing-reconciliation-store.ts`
  - `src/server/lib/seranking/credits.ts` ← `credits-state.ts`
- **Wave 2B (`12` files):**
  - `src/server/lib/seranking/aggregate-balance-baseline-resumption.ts` ← `aggregate-balance-baseline-resumption-apply.ts`
  - `src/server/lib/seranking/delayed-metering-closure.ts` ← `delayed-metering-closure-apply.ts`
  - `src/server/lib/seranking/controlled-live-resumption.ts` ← `controlled-live-resumption-helpers.ts`
  - `src/server/lib/seranking/authority-batch-planner.ts` ← `authority-batch-planner-helpers.ts`
  - `src/server/lib/seranking/synthetic-url-authority-cache.ts` ← `synthetic-url-authority-cache-ops.ts`
  - `src/server/lib/seranking/synthetic-benchmark-runner.ts` ← `synthetic-benchmark-fixtures.ts`
- **Wave 3A (`18` files):**
  - `src/server/features/keywords/services/research/unified-discovery-sources.ts` ← `unified-discovery-hydration.ts`
  - `src/server/lib/mangools/smoke-guard.ts` ← `smoke-guard-types.ts`, `smoke-guard-analysis.ts`
  - `src/server/lib/keyword-difficulty/native-kd-v2-arabic.ts` ← `native-kd-v2-arabic-lexicon.ts`
  - `src/server/lib/keyword-difficulty/native-kd-v2-models.ts` ← `native-kd-v2-schemas.ts`, `native-kd-v2-scoring.ts`
  - `src/server/lib/keyword-difficulty/independent-authority-pilot.ts` ← `independent-authority-pilot-types.ts`, `independent-authority-pilot-batch.ts`
  - `src/server/lib/keyword-difficulty/native-kd-validation-cohort.ts` ← `native-kd-validation-cohort-types.ts`, `native-kd-validation-cohort-part1.ts`, `native-kd-validation-cohort-part2.ts`, `native-kd-validation-cohort-part3.ts` (`NATIVE_KD_VALIDATION_COHORT_60` composed in exact `val-01`..`val-60` order)
- **Wave 3B (`16` files):**
  - `src/server/lib/keyword-difficulty/stage-a-native-kd-models.ts` ← `stage-a-native-kd-schemas.ts`, `stage-a-candidate-scoring.ts`, `stage-a-market-level-serp.ts` (all concurrent Stage A + `marketLevelSerpV1*` contracts preserved and re-exported)
  - `src/server/lib/keyword-difficulty/stage-a-native-kd-manifest.ts` ← `stage-a-native-kd-manifest-data.ts`
  - `src/server/lib/keyword-difficulty/stage-a-validation-harness.ts` ← `stage-a-validation-audit.ts`
  - `src/server/lib/keyword-difficulty/pilot-coverage-report.ts` ← `pilot-coverage-report-helpers.ts`
  - `src/server/lib/keyword-difficulty/phase-5b-candidates.ts` ← `phase-5b-candidate-scoring.ts`
  - `src/server/lib/keyword-difficulty/phase-5b-feature-groups.ts` ← `phase-5b-link-groups.ts`
  - `src/server/lib/keyword-difficulty/phase-5b-benchmark.ts` ← `phase-5b-benchmark-helpers.ts`

---

## 5. Consistent-State Verification & Reconciled Test Counts

All deterministic checks executed inside `openseo-dev-app` on clean Linux LF snapshot `/tmp/sam2h-lf` (no double-counting across overlapping Vitest runs):

| Gate                              | Command / Scope                                                                                                                                    | Exit | Outcome                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---: | --------------------------------------------------------------------------- |
| TypeScript                        | `pnpm types:check`                                                                                                                                 |    0 | `0` errors                                                                  |
| Production Build                  | `pnpm build`                                                                                                                                       |    0 | Passed                                                                      |
| Repo-wide Lint                    | `npx oxlint . --type-aware --format json`                                                                                                          |    0 | **`0` errors**, `163` warnings                                              |
| Repo-wide Format                  | `pnpm format:check` (`prettier --check .`, post-ops format fix)                                                                                    |    0 | Passed (`All matched files use Prettier code style!`)                       |
| Run 1 (SAM & Core)                | `sam`, `keywords`, `keyword-difficulty`, `mcp`, `ai`, `gsc`, `kgr`, `auth`, `outbound` (`DATAFORSEO_ENABLED=true RUN_LIVE_DATAFORSEO_TESTS=false`) |    0 | `161` files / `1,471` passed (`0` failed)                                   |
| Run 2 (Authz)                     | `authorization.test.ts`                                                                                                                            |    0 | `13` files / `107` passed (`0` failed)                                      |
| Run 3 (SE Ranking)                | `src/server/lib/seranking`                                                                                                                         |    0 | `25` files / `265` passed (`0` failed)                                      |
| Run 4 (Settings/OPR/Mangools/WF)  | `openpagerank`, `mangools`, `settings`, `multiKeywordPilotExpansionOffline.test.ts` (`DATAFORSEO_ENABLED=true RUN_LIVE_DATAFORSEO_TESTS=false`)    |    0 | `31` files / `273` passed (`0` failed)                                      |
| **Deduplicated Total (Runs 1–4)** | JSON-deduplicated union across `run1..run4.json`                                                                                                   |    0 | **`229` unique test files / `2,113` unique assertions passed (`0` failed)** |
| Playwright Browser E2E            | `PLAYWRIGHT_BASE_URL=http://localhost:3101 npx playwright test --config .../playwright.novideo.config.mjs sam-rtl.spec.ts`                         |    0 | `3/3` passed (`1.3m`, video disabled)                                       |
| D1 Migrations                     | `pnpm db:migrate:status`                                                                                                                           |    0 | `85/85` applied (`0084_kgr_brightdata.sql`)                                 |
| D1 Integrity                      | Python SQLite `?mode=ro` `PRAGMA quick_check`                                                                                                      |    0 | `[('ok',)]`                                                                 |
| D1 SEO Counters                   | `before-d1.json` vs `td01-after-d1.json`                                                                                                           |    0 | Byte-identical (`delta = 0`)                                                |
| Git Diff Hygiene                  | `git diff --check`                                                                                                                                 |    0 | Passed                                                                      |

---

## 6. TD-01 Acceptance Flags

- `TD01_REMAINING_LINT_ERRORS = 0`
- `TD01_NO_NEW_REGRESSIONS = TRUE`
- `TD01_COMPLETED = TRUE`
