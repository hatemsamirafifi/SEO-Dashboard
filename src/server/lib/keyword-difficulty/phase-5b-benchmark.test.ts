import { describe, expect, it } from "vitest";
import {
  buildPhase5bSyntheticBenchmarkScenarios,
  PHASE_5B_BENCHMARK_ARCHETYPES,
  PHASE_5B_BENCHMARK_TOTAL_SCENARIOS,
  runPhase5bSyntheticBenchmark,
} from "./phase-5b-benchmark";

describe("Phase 5B — deterministic 2,400-scenario synthetic SERP benchmark", () => {
  it("generates 2,400 deterministic scenarios across EG/SA, ar/en, desktop/mobile, 6 clusters, and 16 archetypes", () => {
    const scenarios = buildPhase5bSyntheticBenchmarkScenarios();
    expect(scenarios).toHaveLength(PHASE_5B_BENCHMARK_TOTAL_SCENARIOS);
    expect(scenarios.length).toBeGreaterThanOrEqual(2000);
    expect(new Set(scenarios.map((s) => s.input.locationCode))).toEqual(
      new Set([2818, 2682]),
    );
    expect(new Set(scenarios.map((s) => s.input.languageCode))).toEqual(
      new Set(["ar", "en"]),
    );
    expect(new Set(scenarios.map((s) => s.input.device))).toEqual(
      new Set(["desktop", "mobile"]),
    );
    expect(new Set(scenarios.map((s) => s.topicCluster)).size).toBe(6);
    expect(new Set(scenarios.map((s) => s.archetype))).toEqual(
      new Set(PHASE_5B_BENCHMARK_ARCHETYPES),
    );
    expect(buildPhase5bSyntheticBenchmarkScenarios(200)).toEqual(
      buildPhase5bSyntheticBenchmarkScenarios(200),
    );
  });

  it("evaluates all three candidate architectures with full comparison metrics and keeps Engine C blocked", () => {
    const report = runPhase5bSyntheticBenchmark();
    expect(report.syntheticOnly).toBe(true);
    expect(report.calibrated).toBe(false);
    expect(report.totalScenarios).toBe(2400);
    expect(report.candidates).toHaveLength(3);
    expect(report.productionEngineC).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });

    for (const candidate of report.candidates) {
      expect(candidate.totalEvaluated).toBe(2400);
      expect(candidate.monotonicityPassRate).toBe(1);
      expect(candidate.missingOrDegradedAbstentionAccuracy).toBe(1);
      expect(candidate.explanationConsistencyRate).toBe(1);
      expect(candidate.syntheticOrderingAgreementRate).toBeGreaterThan(0.9);
      expect(candidate.meanConfidenceScorable).not.toBeNull();
      expect(candidate.meanConfidenceAbstained).not.toBeNull();
      expect(candidate.meanConfidenceAbstained!).toBeLessThan(
        candidate.meanConfidenceScorable!,
      );
      expect(candidate.executionTimeMs).toBeGreaterThan(0);
    }

    expect(report.groupedSplitCheck.isolatedClustersFeasible).toBe(true);
    expect(report.groupedSplitCheck.sharedHubCollapseDetected).toBe(true);
    expect(
      report.groupedSplitCheck.sharedHubInfeasibilityReasons.length,
    ).toBeGreaterThan(0);
    expect(report.recommendedCandidateForValidation).toBe(
      "rank_aware_weak_adjusted_v1",
    );
  });
});
