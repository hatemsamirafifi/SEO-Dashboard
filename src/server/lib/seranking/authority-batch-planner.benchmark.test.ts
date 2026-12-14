import { describe, expect, it } from "vitest";
import { assertAuthorityBatchPlanExecutable } from "./authority-batch-planner";
import { SeRankingCreditExhaustedError } from "./errors";
import {
  buildSyntheticBenchmarkScopes,
  runSyntheticAuthorityBenchmark,
  SYNTHETIC_BENCHMARK_KEYWORD_SCOPES,
  SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE,
  SYNTHETIC_BENCHMARK_SCENARIOS,
} from "./synthetic-benchmark-runner";

describe("Phase 5A — 500-keyword synthetic authority benchmark (5,000 raw organic positions)", () => {
  it("generates deterministic fixtures across both markets, languages, devices, 5 clusters, and 4 projects", () => {
    const scopes = buildSyntheticBenchmarkScopes();
    expect(scopes).toHaveLength(SYNTHETIC_BENCHMARK_KEYWORD_SCOPES);
    expect(
      scopes.every(
        (scope) =>
          scope.positions.length === SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE,
      ),
    ).toBe(true);
    expect(new Set(scopes.map((scope) => scope.locationCode))).toEqual(
      new Set([2818, 2682]),
    );
    expect(new Set(scopes.map((scope) => scope.languageCode))).toEqual(
      new Set(["ar", "en"]),
    );
    expect(new Set(scopes.map((scope) => scope.device))).toEqual(
      new Set(["desktop", "mobile"]),
    );
    expect(new Set(scopes.map((scope) => scope.topicCluster)).size).toBe(5);
    expect(new Set(scopes.map((scope) => scope.projectId))).toEqual(
      new Set(["proj-alpha", "proj-beta", "proj-gamma", "proj-delta"]),
    );
    // Deterministic generator: two runs produce identical fixtures.
    expect(buildSyntheticBenchmarkScopes()).toEqual(scopes);
  });

  it("runs all 6 cache scenarios offline under the 528-credit protective block with exact cost math", async () => {
    const run = await runSyntheticAuthorityBenchmark();
    expect(run.syntheticFixturesOnly).toBe(true);
    expect(run.keywordScopesCount).toBe(500);
    expect(run.positionsPerScope).toBe(10);
    expect(run.scenarios.map((scenario) => scenario.scenario)).toEqual([
      ...SYNTHETIC_BENCHMARK_SCENARIOS,
    ]);

    const byScenario = new Map(
      run.scenarios.map((scenario) => [scenario.scenario, scenario]),
    );
    for (const scenario of run.scenarios) {
      expect(scenario.syntheticFixturesOnly).toBe(true);
      expect(scenario.keywordScopesCount).toBe(500);
      expect(scenario.rawOrganicPositions).toBe(5000);
      expect(scenario.uniqueUrls).toBeGreaterThanOrEqual(1500);
      expect(scenario.uniqueUrls).toBeLessThanOrEqual(2000);
      expect(scenario.uniqueUrls + scenario.repeatedUrls).toBe(
        scenario.rawOrganicPositions,
      );
      expect(scenario.executionTimeMs).toBeGreaterThanOrEqual(0);
      expect(typeof scenario.memoryUsageBytes.heapUsedDelta).toBe("number");
      expect(scenario.memoryUsageBytes.heapUsedAfter).toBeGreaterThan(0);
      expect(scenario.memoryUsageBytes.rssAfter).toBeGreaterThan(0);
      // Offline planning preview works, execution stays blocked by the 528-credit block.
      expect(scenario.plan.creditsConsumed).toBe(0);
      expect(scenario.plan.upstreamHttpRequests).toBe(0);
      expect(scenario.billingProtectiveBlockActive).toBe(true);
      expect(scenario.executionAllowed).toBe(false);
      expect(() => assertAuthorityBatchPlanExecutable(scenario.plan)).toThrow(
        SeRankingCreditExhaustedError,
      );
    }

    const noCache = byScenario.get("no_cache")!;
    expect(noCache.savingsPercent).toBe(0);
    expect(noCache.completeHits).toBe(0);
    expect(noCache.partialHits).toBe(0);
    expect(noCache.estimatedCredits).toBe(noCache.baselineCreditsWithoutCache);
    expect(noCache.avoidedCredits).toBe(0);
    expect(noCache.missingUrls).toBe(
      noCache.plan.uniqueUrlCoverage.totalEligibleUniqueUrls,
    );
    expect(noCache.plannedAuthorityRequests).toBe(
      noCache.plan.uniqueUrlCoverage.totalEligibleUniqueUrls,
    );
    expect(noCache.plannedRefdomainsRequests).toBe(
      noCache.plan.uniqueUrlCoverage.totalEligibleUniqueUrls,
    );
    expect(noCache.plannedAuthorityHttpBatches).toBe(
      Math.ceil(noCache.plannedAuthorityRequests / 100),
    );
    expect(noCache.plannedRefdomainsHttpBatches).toBe(
      Math.ceil(noCache.plannedRefdomainsRequests / 100),
    );

    const pct25 = byScenario.get("complete_25pct")!;
    expect(pct25.savingsPercent).toBeGreaterThan(24);
    expect(pct25.savingsPercent).toBeLessThan(26);
    expect(pct25.completeHits).toBeGreaterThan(0);
    expect(pct25.partialHits).toBe(0);
    expect(pct25.estimatedCredits).toBe(
      pct25.baselineCreditsWithoutCache - pct25.avoidedCredits,
    );

    const pct50 = byScenario.get("complete_50pct")!;
    expect(pct50.savingsPercent).toBeGreaterThan(49);
    expect(pct50.savingsPercent).toBeLessThan(51);

    const pct75 = byScenario.get("complete_75pct")!;
    expect(pct75.savingsPercent).toBeGreaterThan(74);
    expect(pct75.savingsPercent).toBeLessThan(76);

    const mixed = byScenario.get("mixed_partial")!;
    expect(mixed.savingsPercent).toBeGreaterThan(48);
    expect(mixed.savingsPercent).toBeLessThan(52);
    expect(mixed.completeHits).toBeGreaterThan(0);
    expect(mixed.partialHits).toBeGreaterThan(0);
    expect(mixed.missingUrls).toBeGreaterThan(0);
    expect(mixed.plan.uniqueUrlCoverage.authorityOnlyHitCount).toBeGreaterThan(
      0,
    );
    expect(mixed.plan.uniqueUrlCoverage.refdomainsOnlyHitCount).toBeGreaterThan(
      0,
    );

    const incompatible = byScenario.get("expired_and_incompatible")!;
    expect(incompatible.savingsPercent).toBe(0);
    expect(incompatible.avoidedCredits).toBe(0);
    expect(incompatible.plan.uniqueUrlCoverage.expiredCount).toBeGreaterThan(0);
    expect(incompatible.domainLevelUniqueUrlCount).toBeGreaterThan(0);
    expect(incompatible.uncertainScopeUniqueUrlCount).toBeGreaterThan(0);
    expect(incompatible.unauthorizedProjectUniqueUrlCount).toBeGreaterThan(0);
    // Domain-level / uncertain / unauthorized observations never enter the page-level pools.
    const queuedTargets = new Set([
      ...incompatible.plan.authorityTargets,
      ...incompatible.plan.refdomainsTargets,
    ]);
    const pageClassifiedUrls = new Set<string>();
    for (const scope of incompatible.plan.scopeRows) {
      for (const row of scope.positions) {
        if (
          row.canonicalUrl !== null &&
          (row.classification === "complete_hit" ||
            row.classification === "partial_hit" ||
            row.classification === "missing")
        ) {
          pageClassifiedUrls.add(row.canonicalUrl);
        }
      }
    }
    for (const scope of incompatible.plan.scopeRows) {
      for (const row of scope.positions) {
        if (
          row.canonicalUrl !== null &&
          (row.classification === "domain_level" ||
            row.classification === "uncertain_scope" ||
            row.classification === "unauthorized_project") &&
          !pageClassifiedUrls.has(row.canonicalUrl)
        ) {
          // A URL whose only observations are domain-level / uncertain / unauthorized
          // is kept unmerged and must never be queued for page-level fetching.
          expect(queuedTargets.has(row.canonicalUrl)).toBe(false);
        }
      }
    }
  }, 120_000);

  it("is deterministic across runs (identical credit estimates for a repeated scenario)", async () => {
    const first = await runSyntheticAuthorityBenchmark({
      scenarios: ["no_cache"],
    });
    const second = await runSyntheticAuthorityBenchmark({
      scenarios: ["no_cache"],
    });
    expect(second.scenarios[0].estimatedCredits).toBe(
      first.scenarios[0].estimatedCredits,
    );
    expect(second.scenarios[0].uniqueUrls).toBe(first.scenarios[0].uniqueUrls);
    expect(second.scenarios[0].repeatedUrls).toBe(
      first.scenarios[0].repeatedUrls,
    );
  }, 120_000);
});
