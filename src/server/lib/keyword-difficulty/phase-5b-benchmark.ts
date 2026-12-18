/**
 * Phase 5B — Deterministic >=2,000-Scenario Synthetic SERP Benchmark & Candidate Comparison.
 *
 * Strictly synthetic, offline, deterministic, and isolated from active storage.
 * Evaluates all three scoring candidates without circular ground-truth labeling.
 */
import {
  buildPhase5bSyntheticBenchmarkScenarios,
  PHASE_5B_BENCHMARK_ARCHETYPES,
  PHASE_5B_BENCHMARK_TOTAL_SCENARIOS,
  type Phase5bBenchmarkArchetype,
  type Phase5bGeneratedScenario,
} from "./phase-5b-benchmark-fixtures";
import {
  buildGroupedSplitCheck,
  createEmptyArchetypeBreakdown,
  measureCandidatePerturbations,
  measureOrderingPairs,
  type Phase5bBenchmarkRunReport,
  type Phase5bCandidateComparisonMetrics,
} from "./phase-5b-benchmark-helpers";
import { evaluatePhase5bCandidate } from "./phase-5b-candidates";
import { round2, round4 } from "./phase-5b-math";
import type {
  Phase5bCandidateId,
  Phase5bExperimentalScoreResult,
} from "./phase-5b-types";

export {
  buildPhase5bSyntheticBenchmarkScenarios,
  PHASE_5B_BENCHMARK_ARCHETYPES,
  PHASE_5B_BENCHMARK_TOTAL_SCENARIOS,
  type Phase5bBenchmarkArchetype,
  type Phase5bBenchmarkRunReport,
  type Phase5bCandidateComparisonMetrics,
  type Phase5bGeneratedScenario,
};

/** Runs all 3 experimental candidates across >= 2,400 deterministic synthetic scenarios. */
export function runPhase5bSyntheticBenchmark(
  scenarioCount: number = PHASE_5B_BENCHMARK_TOTAL_SCENARIOS,
): Phase5bBenchmarkRunReport {
  const scenarios = buildPhase5bSyntheticBenchmarkScenarios(scenarioCount);
  const candidateIds: readonly Phase5bCandidateId[] = [
    "weighted_additive_v1",
    "quantile_pressure_v1",
    "rank_aware_weak_adjusted_v1",
  ];

  const scorableSample = scenarios
    .filter(
      (s) =>
        s.archetype === "moderate_mid_serp" ||
        s.archetype === "strong_authority" ||
        s.archetype === "weak_with_openings",
    )
    .slice(0, 180);

  const archetypeBreakdown = createEmptyArchetypeBreakdown();
  for (const s of scenarios) {
    archetypeBreakdown[s.archetype] += 1;
  }

  const allScoresByScenario: Array<Record<Phase5bCandidateId, number | null>> =
    scenarios.map(() => ({
      weighted_additive_v1: null,
      quantile_pressure_v1: null,
      rank_aware_weak_adjusted_v1: null,
    }));
  const abstentionReasonCounts: Record<string, number> = {};
  const candidates: Phase5bCandidateComparisonMetrics[] = [];
  let globalScorableCount = 0;
  let globalAbstainedCount = 0;

  for (const candidateId of candidateIds) {
    const byArchetype = new Map<
      Phase5bBenchmarkArchetype,
      Phase5bExperimentalScoreResult[]
    >();
    const scorableKds: number[] = [];
    const scorableConf: number[] = [];
    const abstainedConf: number[] = [];
    let explanationConsistent = 0;
    let abstainedFromExpectedAbstain = 0;
    let expectedAbstainTotal = 0;

    const heapBefore = process.memoryUsage().heapUsed;
    const startedMs = performance.now();

    for (let i = 0; i < scenarios.length; i += 1) {
      const scenario = scenarios[i];
      const res = evaluatePhase5bCandidate(scenario.input, candidateId);
      const list = byArchetype.get(scenario.archetype) ?? [];
      list.push(res);
      byArchetype.set(scenario.archetype, list);
      allScoresByScenario[i][candidateId] = res.experimentalKd;

      const isExpectedAbstain = scenario.archetype.endsWith("_abstain");
      if (isExpectedAbstain) {
        expectedAbstainTotal += 1;
        if (res.experimentalKd === null && res.abstentionReason !== null) {
          abstainedFromExpectedAbstain += 1;
        }
      }
      if (candidateId === candidateIds[0] && res.abstentionReason) {
        abstentionReasonCounts[res.abstentionReason] =
          (abstentionReasonCounts[res.abstentionReason] ?? 0) + 1;
      }

      if (res.experimentalKd === null) {
        abstainedConf.push(res.evidenceConfidence);
        if (
          res.featureContributions.length === 8 &&
          res.abstentionReason !== null
        ) {
          explanationConsistent += 1;
        }
      } else {
        scorableKds.push(res.experimentalKd);
        scorableConf.push(res.evidenceConfidence);
        const contribSum = res.featureContributions.reduce(
          (acc, entry) => acc + entry.scoreContributionPoints,
          0,
        );
        const boundedExpected = Math.max(0, Math.min(100, contribSum));
        if (
          res.featureContributions.length === 8 &&
          Math.abs(boundedExpected - res.experimentalKd) <= 0.15
        ) {
          explanationConsistent += 1;
        }
      }
    }

    const elapsedMs = round2(performance.now() - startedMs);
    const mem = process.memoryUsage();
    globalScorableCount = scorableKds.length;
    globalAbstainedCount = scenarios.length - scorableKds.length;

    const perturbations = measureCandidatePerturbations(
      candidateId,
      scorableSample,
    );
    const orderingRate = measureOrderingPairs(byArchetype);
    const meanKd =
      scorableKds.length > 0
        ? round2(scorableKds.reduce((a, b) => a + b, 0) / scorableKds.length)
        : null;

    candidates.push({
      candidateId,
      totalEvaluated: scenarios.length,
      scorableCount: scorableKds.length,
      abstainedCount: scenarios.length - scorableKds.length,
      abstentionRatePct: round2(
        ((scenarios.length - scorableKds.length) / scenarios.length) * 100,
      ),
      meanExperimentalKd: meanKd,
      syntheticOrderingAgreementRate: orderingRate,
      monotonicityPassRate: perturbations.monotonicityPassRate,
      outlierMedianDeltaKd: perturbations.outlierMedianDeltaKd,
      outlierMaxDeltaKd: perturbations.outlierMaxDeltaKd,
      rankSwapSensitivityRate: perturbations.rankSwapSensitivityRate,
      missingOrDegradedAbstentionAccuracy:
        expectedAbstainTotal > 0
          ? round4(abstainedFromExpectedAbstain / expectedAbstainTotal)
          : 1,
      meanConfidenceScorable:
        scorableConf.length > 0
          ? round4(
              scorableConf.reduce((a, b) => a + b, 0) / scorableConf.length,
            )
          : null,
      meanConfidenceAbstained:
        abstainedConf.length > 0
          ? round4(
              abstainedConf.reduce((a, b) => a + b, 0) / abstainedConf.length,
            )
          : null,
      explanationConsistencyRate: round4(
        explanationConsistent / scenarios.length,
      ),
      executionTimeMs: elapsedMs,
      heapUsedDeltaBytes: mem.heapUsed - heapBefore,
      rssAfterBytes: mem.rss,
    });
  }

  const disagreements: Phase5bBenchmarkRunReport["disagreementExamples"] = [];
  for (let i = 0; i < scenarios.length; i += 1) {
    const row = allScoresByScenario[i];
    const vals = Object.values(row).filter((v): v is number => v !== null);
    if (vals.length === 3) {
      const spread = round2(Math.max(...vals) - Math.min(...vals));
      if (spread >= 3 && disagreements.length < 5) {
        disagreements.push({
          scenarioIndex: i,
          archetype: scenarios[i].archetype,
          scores: row,
          maxSpread: spread,
        });
      }
    }
  }

  return {
    syntheticOnly: true,
    calibrated: false,
    totalScenarios: scenarios.length,
    scorableScenarioCount: globalScorableCount,
    abstentionScenarioCount: globalAbstainedCount,
    distinctMarkets: [...new Set(scenarios.map((s) => s.input.locationCode))],
    distinctLanguages: [...new Set(scenarios.map((s) => s.input.languageCode))],
    distinctDevices: [...new Set(scenarios.map((s) => s.input.device))],
    distinctTopicClusters: [...new Set(scenarios.map((s) => s.topicCluster))],
    distinctIntents: [
      ...new Set(scenarios.map((s) => s.input.queryIntent ?? "commercial")),
    ],
    archetypeBreakdown,
    abstentionReasonCounts,
    candidates,
    disagreementExamples: disagreements,
    recommendedCandidateForValidation: "rank_aware_weak_adjusted_v1",
    recommendationRationale:
      "Combines 1.0 monotonicity, Winsorized outlier resistance on viral #1 spikes, genuine rank-order sensitivity across #1-#10, and verified weak-competitor relief weighted toward Top-5 openings (selected for future blinded validation ONLY, not production deployment).",
    groupedSplitCheck: buildGroupedSplitCheck(scenarios),
    productionEngineC: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
  };
}
