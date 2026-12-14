/**
 * Phase 5D — Isolated Synthetic Sensitivity Experiment:
 * Continuous Smooth-Ramp Weak-Competitor Variant vs. `rank_aware_weak_adjusted_v1`.
 *
 * STRICTLY EXPERIMENTAL & SYNTHETIC ONLY:
 * - Never imported or invoked by production keyword routes or SAM tools.
 * - Retains `rank_aware_weak_adjusted_v1` completely unmodified as the
 *   primary validation candidate (`productionActivationAllowed: false`).
 */
import { evaluatePhase5bAbstention } from "./phase-5b-abstention";
import { evaluatePhase5bCandidate } from "./phase-5b-candidates";
import { extractPhase5bFeatures } from "./phase-5b-features";
import {
  clamp01,
  clamp0To100,
  rankDecayWeightedMean,
  round2,
  round4,
  scaleLogPressure01,
  scoreTitleQueryAlignment,
} from "./phase-5b-math";
import type {
  Phase5bFeatureExtractionReport,
  Phase5bSyntheticEvaluationInput,
} from "./phase-5b-types";

type Phase5bSyntheticSerpItem =
  Phase5bSyntheticEvaluationInput["items"][number];

function smoothStepDown(
  value: number,
  lowFullWeak: number,
  highZeroWeak: number,
): number {
  if (value <= lowFullWeak) return 1;
  if (value >= highZeroWeak) return 0;
  const t = (value - lowFullWeak) / (highZeroWeak - lowFullWeak);
  // Smooth C1 cubic Hermite fade: 1 - (3t^2 - 2t^3)
  return clamp01(1 - (3 * t * t - 2 * t * t * t));
}

export function scoreContinuousWeakness01(item: {
  inlinkRank: number | null;
  domainInlinkRank: number | null;
  refDomains: number | null;
}): number | null {
  if (
    item.inlinkRank === null ||
    item.domainInlinkRank === null ||
    item.refDomains === null
  ) {
    return null;
  }
  const pageWeak = smoothStepDown(item.inlinkRank, 10, 24);
  const domainWeak = smoothStepDown(item.domainInlinkRank, 18, 36);
  const refWeak = smoothStepDown(item.refDomains, 1, 8);
  return round4(Math.cbrt(pageWeak * domainWeak * refWeak));
}

export type ContinuousWeakEvaluationResult = {
  syntheticOnly: true;
  calibrated: false;
  experimentalKd: number | null;
  abstained: boolean;
  continuousWeakTop5Mean: number;
  continuousWeakAllMean: number;
  continuousWeightedWeakSignal: number;
  weakReliefPoints: number;
  explanationSummary: string;
};

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

export function evaluateContinuousWeakRankAwareExperiment(
  input: Phase5bSyntheticEvaluationInput,
): ContinuousWeakEvaluationResult {
  const features: Phase5bFeatureExtractionReport =
    extractPhase5bFeatures(input);
  const abstention = evaluatePhase5bAbstention(features, {
    maxEvidenceAgeDays: input.maxEvidenceAgeDays,
    maxSerpToAuthoritySkewHours: input.maxSerpToAuthoritySkewHours,
  });

  if (abstention.abstain) {
    return {
      syntheticOnly: true,
      calibrated: false,
      experimentalKd: null,
      abstained: true,
      continuousWeakTop5Mean: 0,
      continuousWeakAllMean: 0,
      continuousWeightedWeakSignal: 0,
      weakReliefPoints: 0,
      explanationSummary: `Abstained (${abstention.triggeredReasons.join(", ")}).`,
    };
  }

  const rankPage = features.pageLevelLinkStrength.rankWeightedPressure01 ?? 0;
  const rankDomain =
    rankDecayWeightedMean(
      features.competitors
        .filter((c) => c.domainInlinkRank !== null)
        .map((c) => ({
          rank: c.bestRank,
          value: scaleLogPressure01(c.domainInlinkRank!, 100),
        })),
    ) ?? 0;
  const domainResidual =
    0.45 * rankDomain + 0.55 * Math.max(0, rankDomain - rankPage);
  const rankWinsorRef =
    features.referringDomainDistribution.rankWeightedWinsorizedPressure01 ?? 0;
  const rankTitle =
    rankDecayWeightedMean(
      features.competitors
        .filter((c) => Boolean(c.title))
        .map((c) => ({
          rank: c.bestRank,
          value: scoreTitleQueryAlignment(input.keyword, c.title)
            .tokenOverlapRatio,
        })),
    ) ??
    features.titleRelevance.meanTokenOverlapRatio ??
    0;

  const scoredAll = features.competitors
    .map((c) => ({
      rank: c.bestRank,
      weakness: scoreContinuousWeakness01(c),
    }))
    .filter(
      (x): x is { rank: number; weakness: number } => x.weakness !== null,
    );
  const top5Scores = scoredAll
    .filter((x) => x.rank <= 5)
    .map((x) => x.weakness);
  const allScores = scoredAll.map((x) => x.weakness);

  const weakTop5Mean = round4(mean(top5Scores));
  const weakAllMean = round4(mean(allScores));
  const weightedWeak = round4(
    clamp01(0.65 * weakTop5Mean + 0.35 * weakAllMean),
  );

  const cPage = 46 * rankPage;
  const cDom = 20 * domainResidual;
  const cRef = 26 * rankWinsorRef;
  const cTitle = 8 * rankTitle;
  const cWeak = round2(-18 * weightedWeak);
  const rawScore = clamp0To100(cPage + cDom + cRef + cTitle + cWeak);

  return {
    syntheticOnly: true,
    calibrated: false,
    experimentalKd: round2(rawScore),
    abstained: false,
    continuousWeakTop5Mean: weakTop5Mean,
    continuousWeakAllMean: weakAllMean,
    continuousWeightedWeakSignal: weightedWeak,
    weakReliefPoints: cWeak,
    explanationSummary: `Continuous weak relief=${cWeak} pts (top5Mean=${weakTop5Mean}, allMean=${weakAllMean}).`,
  };
}

export type WeakSensitivityExperimentReport = {
  syntheticOnly: true;
  retainedPrimaryCandidate: "rank_aware_weak_adjusted_v1";
  boundaryDiscontinuity: {
    allCompetitorsBoundaryJump: {
      hardThresholdDeltaPoints: number;
      continuousRampDeltaPoints: number;
    };
    singleStepIlr15To16MaxDelta: {
      hardThreshold: number;
      continuousRamp: number;
    };
  };
  monotonicity: {
    ilrSweepSteps: number;
    hardThresholdViolations: number;
    continuousRampViolations: number;
  };
  outlierResistance: {
    rank1SpikeDeltaHardThreshold: number;
    rank1SpikeDeltaContinuousRamp: number;
  };
  rankSensitivity: {
    strongToRank1MinusRank9DeltaHardThreshold: number;
    strongToRank1MinusRank9DeltaContinuousRamp: number;
  };
  explanationConsistency: {
    partialWeakBoundaryCreditPresent: boolean;
    hardThresholdBinaryDropAt16: boolean;
  };
  scoreCompression: {
    hardThresholdMin: number;
    hardThresholdMax: number;
    continuousRampMin: number;
    continuousRampMax: number;
  };
  recommendation: string;
};

function makeSyntheticItems(
  spec: (
    rank: number,
  ) => Pick<
    Phase5bSyntheticSerpItem,
    "inlinkRank" | "domainInlinkRank" | "refDomains"
  >,
): Phase5bSyntheticSerpItem[] {
  return Array.from({ length: 10 }, (_, idx) => {
    const rank = idx + 1;
    const metrics = spec(rank);
    return {
      rank,
      url: `https://exp-${rank}.example/article-${rank}`,
      domain: `exp-${rank}.example`,
      title: "تجربة حساسية صعوبة الكلمة",
      contentType: "informational",
      authorityScopeKind: "exact_specific_page_url",
      metricMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
      ...metrics,
    };
  });
}

function baseEnvelope(
  items: Phase5bSyntheticSerpItem[],
): Phase5bSyntheticEvaluationInput {
  return {
    keyword: "تجربة حساسية صعوبة الكلمة",
    locationCode: 2818,
    languageCode: "ar",
    device: "desktop",
    expectedLocationCode: 2818,
    expectedDevice: "desktop",
    queryIntent: "informational",
    dominantContentTypes: ["informational"],
    serpMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
    authorityMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
    evaluationNowUtc: "2026-12-07T16:00:00.000Z",
    items,
  };
}

function countMonotonicityViolations(vals: number[]): number {
  return vals.slice(1).filter((v, i) => v + 1e-6 < (vals[i] ?? 0)).length;
}

export function runContinuousWeakSensitivityExperiment(): WeakSensitivityExperimentReport {
  const belowAllWeak = baseEnvelope(
    makeSyntheticItems(() => ({
      inlinkRank: 15,
      domainInlinkRank: 25,
      refDomains: 3,
    })),
  );
  const aboveAllJustOutside = baseEnvelope(
    makeSyntheticItems(() => ({
      inlinkRank: 16,
      domainInlinkRank: 26,
      refDomains: 4,
    })),
  );

  const hard15 =
    evaluatePhase5bCandidate(belowAllWeak, "rank_aware_weak_adjusted_v1")
      .experimentalKd ?? 0;
  const hard16 =
    evaluatePhase5bCandidate(aboveAllJustOutside, "rank_aware_weak_adjusted_v1")
      .experimentalKd ?? 0;
  const cont15 =
    evaluateContinuousWeakRankAwareExperiment(belowAllWeak).experimentalKd ?? 0;
  const cont16 =
    evaluateContinuousWeakRankAwareExperiment(aboveAllJustOutside)
      .experimentalKd ?? 0;

  // Sweep ILR 10 -> 26 while holding dom=22, ref=2 to check monotonicity & max step jump
  const hardSweep: number[] = [];
  const contSweep: number[] = [];
  for (let ilr = 10; ilr <= 26; ilr += 1) {
    const input = baseEnvelope(
      makeSyntheticItems(() => ({
        inlinkRank: ilr,
        domainInlinkRank: 22,
        refDomains: 2,
      })),
    );
    hardSweep.push(
      evaluatePhase5bCandidate(input, "rank_aware_weak_adjusted_v1")
        .experimentalKd ?? 0,
    );
    contSweep.push(
      evaluateContinuousWeakRankAwareExperiment(input).experimentalKd ?? 0,
    );
  }
  const ilr15To16Idx = 15 - 10;
  const maxStepHard = round2(
    (hardSweep[ilr15To16Idx + 1] ?? 0) - (hardSweep[ilr15To16Idx] ?? 0),
  );
  const maxStepCont = round2(
    (contSweep[ilr15To16Idx + 1] ?? 0) - (contSweep[ilr15To16Idx] ?? 0),
  );

  // Outlier resistance: spike slot #10 refDomains=100000 while keeping #1-#9 moderate
  const moderate = baseEnvelope(
    makeSyntheticItems(() => ({
      inlinkRank: 30,
      domainInlinkRank: 45,
      refDomains: 25,
    })),
  );
  const withSpike = baseEnvelope(
    makeSyntheticItems((rank) =>
      rank === 1
        ? { inlinkRank: 92, domainInlinkRank: 98, refDomains: 100_000 }
        : { inlinkRank: 30, domainInlinkRank: 45, refDomains: 25 },
    ),
  );
  const hardMod =
    evaluatePhase5bCandidate(moderate, "rank_aware_weak_adjusted_v1")
      .experimentalKd ?? 0;
  const hardSpike =
    evaluatePhase5bCandidate(withSpike, "rank_aware_weak_adjusted_v1")
      .experimentalKd ?? 0;
  const contMod =
    evaluateContinuousWeakRankAwareExperiment(moderate).experimentalKd ?? 0;
  const contSpike =
    evaluateContinuousWeakRankAwareExperiment(withSpike).experimentalKd ?? 0;

  // Rank sensitivity: strong page at #1 vs same strong page at #9
  const strongAt1 = baseEnvelope(
    makeSyntheticItems((rank) =>
      rank === 1
        ? { inlinkRank: 80, domainInlinkRank: 92, refDomains: 1200 }
        : { inlinkRank: 18, domainInlinkRank: 28, refDomains: 5 },
    ),
  );
  const strongAt9 = baseEnvelope(
    makeSyntheticItems((rank) =>
      rank === 9
        ? { inlinkRank: 80, domainInlinkRank: 92, refDomains: 1200 }
        : { inlinkRank: 18, domainInlinkRank: 28, refDomains: 5 },
    ),
  );
  const rankDeltaHard = round2(
    (evaluatePhase5bCandidate(strongAt1, "rank_aware_weak_adjusted_v1")
      .experimentalKd ?? 0) -
      (evaluatePhase5bCandidate(strongAt9, "rank_aware_weak_adjusted_v1")
        .experimentalKd ?? 0),
  );
  const rankDeltaCont = round2(
    (evaluateContinuousWeakRankAwareExperiment(strongAt1).experimentalKd ?? 0) -
      (evaluateContinuousWeakRankAwareExperiment(strongAt9).experimentalKd ??
        0),
  );

  // Score compression: near-zero SERP vs saturated extreme SERP
  const floorInput = baseEnvelope(
    makeSyntheticItems(() => ({
      inlinkRank: 0,
      domainInlinkRank: 0,
      refDomains: 0,
    })),
  );
  const ceilingInput = baseEnvelope(
    makeSyntheticItems(() => ({
      inlinkRank: 100,
      domainInlinkRank: 100,
      refDomains: 50_000,
    })),
  );

  const hardMin =
    evaluatePhase5bCandidate(floorInput, "rank_aware_weak_adjusted_v1")
      .experimentalKd ?? 0;
  const hardMax =
    evaluatePhase5bCandidate(ceilingInput, "rank_aware_weak_adjusted_v1")
      .experimentalKd ?? 0;
  const contMin =
    evaluateContinuousWeakRankAwareExperiment(floorInput).experimentalKd ?? 0;
  const contMax =
    evaluateContinuousWeakRankAwareExperiment(ceilingInput).experimentalKd ?? 0;

  const cont16Eval =
    evaluateContinuousWeakRankAwareExperiment(aboveAllJustOutside);
  const hard16Eval = evaluatePhase5bCandidate(
    aboveAllJustOutside,
    "rank_aware_weak_adjusted_v1",
  );
  const hard16WeakPts =
    hard16Eval.featureContributions.find(
      (c) => c.group === "weak_competitor_evidence",
    )?.scoreContributionPoints ?? 0;

  return {
    syntheticOnly: true,
    retainedPrimaryCandidate: "rank_aware_weak_adjusted_v1",
    boundaryDiscontinuity: {
      allCompetitorsBoundaryJump: {
        hardThresholdDeltaPoints: round2(hard16 - hard15),
        continuousRampDeltaPoints: round2(cont16 - cont15),
      },
      singleStepIlr15To16MaxDelta: {
        hardThreshold: maxStepHard,
        continuousRamp: maxStepCont,
      },
    },
    monotonicity: {
      ilrSweepSteps: hardSweep.length,
      hardThresholdViolations: countMonotonicityViolations(hardSweep),
      continuousRampViolations: countMonotonicityViolations(contSweep),
    },
    outlierResistance: {
      rank1SpikeDeltaHardThreshold: round2(hardSpike - hardMod),
      rank1SpikeDeltaContinuousRamp: round2(contSpike - contMod),
    },
    rankSensitivity: {
      strongToRank1MinusRank9DeltaHardThreshold: rankDeltaHard,
      strongToRank1MinusRank9DeltaContinuousRamp: rankDeltaCont,
    },
    explanationConsistency: {
      partialWeakBoundaryCreditPresent: cont16Eval.weakReliefPoints < 0,
      hardThresholdBinaryDropAt16: hard16WeakPts === 0,
    },
    scoreCompression: {
      hardThresholdMin: hardMin,
      hardThresholdMax: hardMax,
      continuousRampMin: contMin,
      continuousRampMax: contMax,
    },
    recommendation:
      "Retain rank_aware_weak_adjusted_v1 unchanged for Stage A/Stage B real-world validation continuity; track smooth-ramp weak adjustment as a candidate refinement if Stage A Spearman residuals show boundary overfitting around ILR 15->16.",
  };
}
