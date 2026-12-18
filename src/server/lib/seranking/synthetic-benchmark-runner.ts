/**
 * Phase 5A Task 3 — Deterministic 500-keyword-scope synthetic benchmark runner.
 *
 * Generates 500 synthetic keyword scopes (10 organic positions each = 5,000
 * raw organic positions) deterministically across Egypt (2818) and Saudi
 * Arabia (2682), Arabic (ar) and English (en), desktop and mobile, 5 topic
 * clusters, and 4 authorized projects, with realistic synthetic URL overlap
 * (~1,700 unique URLs from a 1,800-URL pool — zero real provider data). Runs
 * all 6 cache scenarios against the authority batch planner, each under a
 * durable 528-credit billing protective block: planning previews stay
 * offline and execution stays blocked. Zero HTTP requests, zero credits.
 */
import { canonicalizeSerpPilotUrl } from "@/server/lib/keyword-difficulty/independent-authority-pilot";
import { planSyntheticUrlAuthorityBatches } from "./authority-batch-planner";
import type { AuthorityBatchPlan } from "./authority-batch-planner-types";
import { createInMemoryBillingReconciliationStorage } from "./billing-reconciliation";
import {
  benchmarkPolicy,
  buildSyntheticBenchmarkScopes,
  collectBenchmarkPageEligibleUrls,
  createBlockedBillingStorage,
  populateScenarioCache,
  SYNTHETIC_BENCHMARK_ACCT,
  SYNTHETIC_BENCHMARK_KEYWORD_SCOPES,
  SYNTHETIC_BENCHMARK_NOW,
  SYNTHETIC_BENCHMARK_ORG,
  SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE,
  SYNTHETIC_BENCHMARK_SCENARIOS,
  type SyntheticBenchmarkScenarioName,
} from "./synthetic-benchmark-fixtures";

export {
  buildSyntheticBenchmarkScopes,
  collectBenchmarkPageEligibleUrls,
  SYNTHETIC_BENCHMARK_KEYWORD_SCOPES,
  SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE,
  SYNTHETIC_BENCHMARK_SCENARIOS,
  type SyntheticBenchmarkScenarioName,
};

export type SyntheticBenchmarkMemoryUsage = {
  heapUsedDelta: number;
  heapUsedAfter: number;
  rssAfter: number;
};

export type SyntheticBenchmarkScenarioResult = {
  scenario: SyntheticBenchmarkScenarioName;
  syntheticFixturesOnly: true;
  keywordScopesCount: number;
  rawOrganicPositions: number;
  uniqueUrls: number;
  repeatedUrls: number;
  completeHits: number;
  partialHits: number;
  missingUrls: number;
  plannedAuthorityRequests: number;
  plannedRefdomainsRequests: number;
  plannedAuthorityHttpBatches: number;
  plannedRefdomainsHttpBatches: number;
  estimatedCredits: number;
  baselineCreditsWithoutCache: number;
  avoidedCredits: number;
  savingsPercent: number;
  executionTimeMs: number;
  memoryUsageBytes: SyntheticBenchmarkMemoryUsage;
  executionAllowed: boolean;
  billingProtectiveBlockActive: boolean;
  domainLevelUniqueUrlCount: number;
  uncertainScopeUniqueUrlCount: number;
  unauthorizedProjectUniqueUrlCount: number;
  /** The offline plan itself (for fail-closed execution-refusal assertions). */
  plan: AuthorityBatchPlan;
};

export type SyntheticBenchmarkRun = {
  syntheticFixturesOnly: true;
  keywordScopesCount: number;
  positionsPerScope: number;
  scenarios: SyntheticBenchmarkScenarioResult[];
};

/** Runs the deterministic synthetic benchmark for the requested scenarios. */
export async function runSyntheticAuthorityBenchmark(options?: {
  scenarios?: readonly SyntheticBenchmarkScenarioName[];
}): Promise<SyntheticBenchmarkRun> {
  const scenarioNames = options?.scenarios ?? SYNTHETIC_BENCHMARK_SCENARIOS;
  const scopes = buildSyntheticBenchmarkScopes();
  const eligibleUrls = collectBenchmarkPageEligibleUrls(scopes);
  const results: SyntheticBenchmarkScenarioResult[] = [];

  for (const scenario of scenarioNames) {
    const storage = createInMemoryBillingReconciliationStorage();
    await populateScenarioCache(scenario, storage, eligibleUrls);
    const billingStorage = await createBlockedBillingStorage(scenario);

    const heapBefore = process.memoryUsage().heapUsed;
    const startedMs = performance.now();
    const plan = await planSyntheticUrlAuthorityBatches({
      storage,
      billingStorage,
      organizationId: SYNTHETIC_BENCHMARK_ORG,
      accountKey: SYNTHETIC_BENCHMARK_ACCT,
      policy: benchmarkPolicy(),
      scopes,
      now: SYNTHETIC_BENCHMARK_NOW,
    });
    const executionTimeMs = performance.now() - startedMs;
    const memory = process.memoryUsage();

    const missingUrls = new Set([
      ...plan.authorityTargets,
      ...plan.refdomainsTargets,
    ]).size;
    const validPositions =
      plan.positionWeightedCoverage.totalRawPositions -
      plan.positionWeightedCoverage.invalidUrlPositions;
    results.push({
      scenario,
      syntheticFixturesOnly: true,
      keywordScopesCount: SYNTHETIC_BENCHMARK_KEYWORD_SCOPES,
      rawOrganicPositions: plan.positionWeightedCoverage.totalRawPositions,
      uniqueUrls: Math.max(
        0,
        validPositions - plan.positionWeightedCoverage.repeatedPositions,
      ),
      repeatedUrls: plan.positionWeightedCoverage.repeatedPositions,
      completeHits: plan.uniqueUrlCoverage.completeHitCount,
      partialHits: plan.uniqueUrlCoverage.partialHitCount,
      missingUrls,
      plannedAuthorityRequests: plan.plannedAuthorityRequests,
      plannedRefdomainsRequests: plan.plannedRefdomainsRequests,
      plannedAuthorityHttpBatches: plan.plannedAuthorityHttpBatches,
      plannedRefdomainsHttpBatches: plan.plannedRefdomainsHttpBatches,
      estimatedCredits: plan.estimatedCredits,
      baselineCreditsWithoutCache: plan.baselineCreditsWithoutCache,
      avoidedCredits: plan.avoidedCredits,
      savingsPercent: plan.savingsPercent,
      executionTimeMs,
      memoryUsageBytes: {
        heapUsedDelta: memory.heapUsed - heapBefore,
        heapUsedAfter: memory.heapUsed,
        rssAfter: memory.rss,
      },
      executionAllowed: plan.executionAllowed,
      billingProtectiveBlockActive:
        plan.billingProtection.protectiveBlockActive,
      domainLevelUniqueUrlCount:
        plan.separateObservations.domainLevelUniqueUrlCount,
      uncertainScopeUniqueUrlCount:
        plan.separateObservations.uncertainScopeUniqueUrlCount,
      unauthorizedProjectUniqueUrlCount:
        plan.separateObservations.unauthorizedProjectUniqueUrlCount,
      plan,
    });
  }

  return {
    syntheticFixturesOnly: true,
    keywordScopesCount: SYNTHETIC_BENCHMARK_KEYWORD_SCOPES,
    positionsPerScope: SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE,
    scenarios: results,
  };
}

/** Canonicalize helper re-exported for tests asserting fixture determinism. */
export function canonicalizeBenchmarkUrl(url: string): string | null {
  const norm = canonicalizeSerpPilotUrl(url);
  return norm.valid ? norm.canonicalUrl : null;
}
