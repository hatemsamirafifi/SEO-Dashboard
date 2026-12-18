# Repository length violations

Baseline at 3e401573. Resolve in separately reviewed changes. Start with the three functions, extracting cohesive branches behind characterization tests. Then split the 27 files by responsibility or test fixture, one feature per review. Recheck shared files after each change to avoid unnecessary splits. Keep public exports, runtime behavior and lint limits intact.

Require affected suites, types and full type-aware lint after each batch. Compare diagnostics against lint.json and close only at zero errors.

## eslint(max-lines-per-function)

- `src/client/features/settings/KeywordDifficultySettingsCard.tsx:18` The function `KeywordDifficultySettingsPanel` has too many lines (323). Maximum allowed is 320.
- `src/client/features/settings/OpenPageRankSettingsCard.tsx:25` The function `OpenPageRankSettingsCard` has too many lines (375). Maximum allowed is 320.
- `src/server/lib/seranking/pilot-guard.ts:213` The function `createSeRankingAuthorityPilotGuardFetch` has too many lines (325). Maximum allowed is 320.

## eslint(max-lines)

- `src/client/features/settings/GoogleAdsKeywordPlannerSettingsForm.tsx:483` File has too many lines (463).
- `src/server/features/keywords/services/research/unified-discovery-sources.ts:467` File has too many lines (452).
- `src/server/features/settings/services/OpenPageRankSettingsService.ts:486` File has too many lines (455).
- `src/server/lib/keyword-difficulty/independent-authority-pilot.ts:645` File has too many lines (510).
- `src/server/lib/keyword-difficulty/native-kd-v2-arabic.ts:536` File has too many lines (473).
- `src/server/lib/keyword-difficulty/native-kd-v2-models.ts:675` File has too many lines (656).
- `src/server/lib/keyword-difficulty/native-kd-validation-cohort.ts:1001` File has too many lines (961).
- `src/server/lib/keyword-difficulty/phase-5b-benchmark.ts:462` File has too many lines (424).
- `src/server/lib/keyword-difficulty/phase-5b-candidates.ts:451` File has too many lines (420).
- `src/server/lib/keyword-difficulty/phase-5b-feature-groups.ts:446` File has too many lines (415).
- `src/server/lib/keyword-difficulty/pilot-coverage-report.ts:598` File has too many lines (534).
- `src/server/lib/keyword-difficulty/stage-a-native-kd-manifest.ts:480` File has too many lines (456).
- `src/server/lib/keyword-difficulty/stage-a-native-kd-models.ts:641` File has too many lines (602).
- `src/server/lib/keyword-difficulty/stage-a-validation-harness.ts:512` File has too many lines (483).
- `src/server/lib/mangools/smoke-guard.ts:693` File has too many lines (616).
- `src/server/lib/openpagerank/credits.ts:537` File has too many lines (501).
- `src/server/lib/seranking/aggregate-balance-baseline-resumption.ts:474` File has too many lines (443).
- `src/server/lib/seranking/authority-batch-planner.ts:556` File has too many lines (504).
- `src/server/lib/seranking/billing-reconciliation.ts:581` File has too many lines (499).
- `src/server/lib/seranking/controlled-live-resumption.ts:427` File has too many lines (401).
- `src/server/lib/seranking/credits.ts:489` File has too many lines (440).
- `src/server/lib/seranking/delayed-metering-closure.ts:455` File has too many lines (434).
- `src/server/lib/seranking/durable-credit-ledger-schema.ts:440` File has too many lines (402).
- `src/server/lib/seranking/durable-credit-ledger.ts:554` File has too many lines (480).
- `src/server/lib/seranking/pilot-guard.ts:544` File has too many lines (497).
- `src/server/lib/seranking/synthetic-benchmark-runner.ts:486` File has too many lines (444).
- `src/server/lib/seranking/synthetic-url-authority-cache.ts:455` File has too many lines (408).
