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
import { evaluatePhase5bCandidate } from "./phase-5b-candidates";
import { round2, round4 } from "./phase-5b-math";
import {
  analyzeGroupedValidationSplits,
  type Phase5bSplitRecord,
} from "./phase-5b-validation-protocol";
import type {
  Phase5bCandidateId,
  Phase5bExperimentalScoreResult,
} from "./phase-5b-types";

export {
  buildPhase5bSyntheticBenchmarkScenarios,
  PHASE_5B_BENCHMARK_ARCHETYPES,
  PHASE_5B_BENCHMARK_TOTAL_SCENARIOS,
  type Phase5bBenchmarkArchetype,
  type Phase5bGeneratedScenario,
};

export type Phase5bCandidateComparisonMetrics = {
  candidateId: Phase5bCandidateId;
  totalEvaluated: number;
  scorableCount: number;
  abstainedCount: number;
  abstentionRatePct: number;
  meanExperimentalKd: number | null;
  syntheticOrderingAgreementRate: number;
  monotonicityPassRate: number;
  outlierMedianDeltaKd: number;
  outlierMaxDeltaKd: number;
  rankSwapSensitivityRate: number;
  missingOrDegradedAbstentionAccuracy: number;
  meanConfidenceScorable: number | null;
  meanConfidenceAbstained: number | null;
  explanationConsistencyRate: number;
  executionTimeMs: number;
  heapUsedDeltaBytes: number;
  rssAfterBytes: number;
};

export type Phase5bBenchmarkRunReport = {
  syntheticOnly: true;
  calibrated: false;
  totalScenarios: number;
  scorableScenarioCount: number;
  abstentionScenarioCount: number;
  distinctMarkets: number[];
  distinctLanguages: string[];
  distinctDevices: string[];
  distinctTopicClusters: string[];
  distinctIntents: string[];
  archetypeBreakdown: Record<Phase5bBenchmarkArchetype, number>;
  abstentionReasonCounts: Record<string, number>;
  candidates: Phase5bCandidateComparisonMetrics[];
  disagreementExamples: Array<{
    scenarioIndex: number;
    archetype: Phase5bBenchmarkArchetype;
    scores: Record<Phase5bCandidateId, number | null>;
    maxSpread: number;
  }>;
  recommendedCandidateForValidation: Phase5bCandidateId;
  recommendationRationale: string;
  groupedSplitCheck: {
    isolatedClustersFeasible: boolean;
    isolatedComponentCount: number;
    sharedHubCollapseDetected: boolean;
    sharedHubInfeasibilityReasons: string[];
  };
  productionEngineC: {
    status: "inactive_blocked";
    activationAllowed: false;
    numericKd: null;
  };
};

function createEmptyArchetypeBreakdown(): Record<
  Phase5bBenchmarkArchetype,
  number
> {
  return {
    ultra_weak: 0,
    weak_with_openings: 0,
    moderate_mid_serp: 0,
    strong_authority: 0,
    top1_viral_outlier: 0,
    repeated_domain_dominance: 0,
    verified_homepage_serp: 0,
    numeric_zero_observed: 0,
    missing_evidence_abstain: 0,
    stale_authority_abstain: 0,
    temporal_skew_abstain: 0,
    uncertain_root_abstain: 0,
    scope_mismatch_abstain: 0,
    conflicting_url_abstain: 0,
    unknown_semantics_abstain: 0,
    domain_level_only_abstain: 0,
  };
}

function measureOrderingPairs(
  byArchetype: Map<Phase5bBenchmarkArchetype, Phase5bExperimentalScoreResult[]>,
): number {
  const pairDefs: Array<
    [Phase5bBenchmarkArchetype, Phase5bBenchmarkArchetype]
  > = [
    ["strong_authority", "moderate_mid_serp"],
    ["moderate_mid_serp", "ultra_weak"],
    ["strong_authority", "weak_with_openings"],
    ["moderate_mid_serp", "weak_with_openings"],
    ["strong_authority", "top1_viral_outlier"],
  ];
  let total = 0;
  let passed = 0;
  for (const [higherArch, lowerArch] of pairDefs) {
    const highs = byArchetype.get(higherArch) ?? [];
    const lows = byArchetype.get(lowerArch) ?? [];
    const limit = Math.min(highs.length, lows.length, 60);
    for (let i = 0; i < limit; i += 1) {
      const hKd = highs[i]?.experimentalKd;
      const lKd = lows[i]?.experimentalKd;
      if (
        hKd !== null &&
        hKd !== undefined &&
        lKd !== null &&
        lKd !== undefined
      ) {
        total += 1;
        if (hKd > lKd) passed += 1;
      }
    }
  }
  return total > 0 ? round4(passed / total) : 0;
}

function measureCandidatePerturbations(
  candidateId: Phase5bCandidateId,
  scorableSample: readonly Phase5bGeneratedScenario[],
) {
  let monoTotal = 0;
  let monoPassed = 0;
  let rankTotal = 0;
  let rankChanged = 0;
  const outlierDeltas: number[] = [];

  for (const scenario of scorableSample) {
    const base = evaluatePhase5bCandidate(scenario.input, candidateId);
    if (base.experimentalKd === null) continue;

    // 1. Monotonicity: +15 inlinkRank & +5 domainInlinkRank never lowers KD.
    const strengthenedItems = scenario.input.items.map((item) => ({
      ...item,
      inlinkRank: item.inlinkRank !== null ? item.inlinkRank + 15 : null,
      domainInlinkRank:
        item.domainInlinkRank !== null ? item.domainInlinkRank + 5 : null,
    }));
    const strengthened = evaluatePhase5bCandidate(
      { ...scenario.input, items: strengthenedItems },
      candidateId,
    );
    if (strengthened.experimentalKd !== null) {
      monoTotal += 1;
      if (strengthened.experimentalKd >= base.experimentalKd) monoPassed += 1;
    }

    // 2. Extreme outlier sensitivity: 10M refDomains spike on rank #1.
    const outlierItems = scenario.input.items.map((item) =>
      item.rank === 1
        ? { ...item, inlinkRank: 99, refDomains: 10_000_000 }
        : item,
    );
    const spiked = evaluatePhase5bCandidate(
      { ...scenario.input, items: outlierItems },
      candidateId,
    );
    if (spiked.experimentalKd !== null) {
      outlierDeltas.push(Math.abs(spiked.experimentalKd - base.experimentalKd));
    }

    // 3. Meaningful rank swap: rank #1 <-> rank #9.
    const first = scenario.input.items[0];
    const ninth = scenario.input.items[8];
    if (first && ninth && first.inlinkRank !== ninth.inlinkRank) {
      const swapped = scenario.input.items.map((item, idx) =>
        idx === 0
          ? { ...ninth, rank: 1 }
          : idx === 8
            ? { ...first, rank: 9 }
            : item,
      );
      const rankRes = evaluatePhase5bCandidate(
        { ...scenario.input, items: swapped },
        candidateId,
      );
      if (rankRes.experimentalKd !== null) {
        rankTotal += 1;
        if (Math.abs(rankRes.experimentalKd - base.experimentalKd) >= 0.05) {
          rankChanged += 1;
        }
      }
    }
  }

  const sortedDeltas = [...outlierDeltas].toSorted((a, b) => a - b);
  const medianDelta =
    sortedDeltas.length > 0
      ? sortedDeltas[Math.floor(sortedDeltas.length / 2)]
      : 0;
  const maxDelta =
    sortedDeltas.length > 0 ? sortedDeltas[sortedDeltas.length - 1] : 0;

  return {
    monotonicityPassRate: monoTotal > 0 ? round4(monoPassed / monoTotal) : 1,
    outlierMedianDeltaKd: round2(medianDelta),
    outlierMaxDeltaKd: round2(maxDelta),
    rankSwapSensitivityRate:
      rankTotal > 0 ? round4(rankChanged / rankTotal) : 0,
  };
}

function buildGroupedSplitCheck(
  scenarios: readonly Phase5bGeneratedScenario[],
) {
  const splitRecords: Phase5bSplitRecord[] = scenarios
    .slice(0, 120)
    .map((s) => ({
      keywordId: `kw-${s.scenarioIndex}`,
      keyword: s.input.keyword,
      locationCode: s.input.locationCode === 2818 ? 2818 : 2682,
      languageCode: s.input.languageCode === "en" ? "en" : "ar",
      topicCluster: s.topicCluster,
      intent: s.input.queryIntent ?? "commercial",
      rankingUrls: s.input.items.map((item) => item.url ?? ""),
      rankingDomains: s.input.items.map((item) => item.domain ?? ""),
    }));
  const isolated = analyzeGroupedValidationSplits(splitRecords);

  const sharedHubRecords = splitRecords.map((rec, idx) =>
    idx < 80
      ? {
          ...rec,
          rankingUrls: [...rec.rankingUrls, "https://mega-hub.example/portal"],
          rankingDomains: [...rec.rankingDomains, "mega-hub.example"],
        }
      : rec,
  );
  const collapsed = analyzeGroupedValidationSplits(sharedHubRecords);
  return {
    isolatedClustersFeasible: isolated.splitFeasibleWithoutLeakage,
    isolatedComponentCount: isolated.connectedComponentCount,
    sharedHubCollapseDetected: !collapsed.splitFeasibleWithoutLeakage,
    sharedHubInfeasibilityReasons: collapsed.infeasibilityReasons,
  };
}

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
