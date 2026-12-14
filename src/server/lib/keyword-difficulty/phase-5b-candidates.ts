/**
 * Phase 5B — Three Experimental Synthetic Scoring Candidates.
 *
 * All three models share the 8-group feature extractor and fail-closed
 * abstention/confidence layer. Weights are synthetic experimental hypotheses
 * (calibrated: false, syntheticOnly: true); production Engine C remains
 * unconditionally `inactive_blocked` (`numericKd: null`).
 */
import { evaluatePhase5bAbstention } from "./phase-5b-abstention";
import {
  buildRankAggregationComparison,
  extractPhase5bFeatures,
} from "./phase-5b-features";
import {
  clamp01,
  clamp0To100,
  quantile,
  rankDecayWeightedMean,
  round2,
  round4,
  scaleLogPressure01,
  scoreTitleQueryAlignment,
} from "./phase-5b-math";
import {
  PHASE_5B_CANDIDATE_SPECIFICATIONS,
  type Phase5bCandidateSpecification,
} from "./phase-5b-candidate-specs";
import {
  PHASE_5B_DIFFICULTY_DEFINITION,
  type Phase5bAbstentionResult,
  type Phase5bCandidateId,
  type Phase5bDeduplicatedCompetitor,
  type Phase5bExperimentalScoreResult,
  type Phase5bFeatureContribution,
  type Phase5bFeatureExtractionReport,
  type Phase5bSyntheticEvaluationInput,
} from "./phase-5b-types";

export {
  PHASE_5B_CANDIDATE_SPECIFICATIONS,
  type Phase5bCandidateSpecification,
};

function classifyDifficultyLabel(
  kd: number | null,
): Phase5bExperimentalScoreResult["difficultyLabel"] {
  if (kd === null) return "abstained";
  if (kd < 20) return "very_easy";
  if (kd < 35) return "easy";
  if (kd < 55) return "moderate";
  if (kd < 75) return "hard";
  return "very_hard";
}

function summarizeStrongCompetitors(
  competitors: readonly Phase5bDeduplicatedCompetitor[],
): Phase5bExperimentalScoreResult["strongCompetitorObservations"] {
  return competitors
    .filter(
      (c) =>
        c.hasVerifiedPageScope &&
        c.inlinkRank !== null &&
        c.domainInlinkRank !== null,
    )
    .toSorted(
      (a, b) =>
        b.inlinkRank! +
        0.5 * b.domainInlinkRank! -
        (a.inlinkRank! + 0.5 * a.domainInlinkRank!),
    )
    .slice(0, 3)
    .map((c) => ({
      canonicalUrl: c.canonicalUrl,
      rank: c.bestRank,
      inlinkRank: c.inlinkRank!,
      domainInlinkRank: c.domainInlinkRank!,
      refDomains: c.refDomains,
    }));
}

function buildCommonDescriptiveContributions(
  features: Phase5bFeatureExtractionReport,
  abstention: Phase5bAbstentionResult,
): Phase5bFeatureContribution[] {
  return [
    {
      group: "domain_diversity",
      weightOrRole: "non_monotonic_descriptive",
      rawSummary: `${features.domainDiversity.uniqueDomainCount} unique domains (maxDomainShare=${features.domainDiversity.maxSingleDomainShare ?? "null"})`,
      normalizedSignal01: features.domainDiversity.normalizedDescriptor01,
      scoreContributionPoints: 0,
      directionNote:
        "Descriptive SERP structure signal only; no universal difficulty direction assumed.",
    },
    {
      group: "search_intent_alignment",
      weightOrRole: "non_monotonic_descriptive",
      rawSummary: `intent=${features.searchIntentAlignment.queryIntent}, contentTypeMatch=${features.searchIntentAlignment.dominantContentTypeMatchShare ?? "null"}`,
      normalizedSignal01: features.searchIntentAlignment.normalizedDescriptor01,
      scoreContributionPoints: 0,
      directionNote:
        "Descriptive intent context only; no universal difficulty direction assumed.",
    },
    {
      group: "evidence_freshness_and_coverage",
      weightOrRole: "reliability_and_abstention_gate",
      rawSummary: `verifiedPageCov=${features.evidenceFreshnessAndCoverage.verifiedPageAuthorityCoveragePct}%, skewHours=${features.evidenceFreshnessAndCoverage.serpToAuthoritySkewHours ?? "null"}`,
      normalizedSignal01:
        features.evidenceFreshnessAndCoverage.reliabilityScore01,
      scoreContributionPoints: 0,
      directionNote: `Controls confidence (${abstention.confidenceTier}) and abstention; never lowers KD.`,
    },
  ];
}

function computeCandidateRawScore(
  candidateId: Phase5bCandidateId,
  features: Phase5bFeatureExtractionReport,
  keyword: string,
): {
  rawScore: number;
  scoringContributions: Phase5bFeatureContribution[];
} {
  const pageVals = features.competitors
    .filter((c) => c.hasVerifiedPageScope && c.inlinkRank !== null)
    .map((c) => scaleLogPressure01(c.inlinkRank!, 100));
  const domainVals = features.competitors
    .filter((c) => c.domainInlinkRank !== null)
    .map((c) => scaleLogPressure01(c.domainInlinkRank!, 100));
  const refVals = features.competitors
    .filter((c) => c.hasVerifiedPageScope && c.refDomains !== null)
    .map((c) => scaleLogPressure01(c.refDomains!, 10_000));

  const titleOverlap = features.titleRelevance.meanTokenOverlapRatio ?? 0;
  const weakAll = features.weakCompetitorEvidence.weakShare ?? 0;
  const weakTop5 = features.weakCompetitorEvidence.top5WeakShare ?? weakAll;

  if (candidateId === "weighted_additive_v1") {
    const pageP = features.pageLevelLinkStrength.rankWeightedPressure01 ?? 0;
    const domainP = features.domainLevelLinkStrength.normalizedPressure01 ?? 0;
    const domainComponent = 0.4 * domainP + 0.6 * Math.max(0, domainP - pageP);
    const refP = features.referringDomainDistribution.normalizedPressure01 ?? 0;

    const cPage = 45 * pageP;
    const cDom = 20 * domainComponent;
    const cRef = 25 * refP;
    const cTitle = 10 * titleOverlap;
    const cWeak = -15 * weakAll;
    return {
      rawScore: clamp0To100(cPage + cDom + cRef + cTitle + cWeak),
      scoringContributions: [
        {
          group: "page_level_link_strength",
          weightOrRole: "weight=0.45 (rank-weighted)",
          rawSummary: `rankWeightedILR=${features.pageLevelLinkStrength.rankWeightedMean ?? "null"}`,
          normalizedSignal01: round4(pageP),
          scoreContributionPoints: round2(cPage),
          directionNote: "Primary verified page authority barrier.",
        },
        {
          group: "domain_level_link_strength",
          weightOrRole: "weight=0.20 (marginal overhang)",
          rawSummary: `medianDomainILR=${features.domainLevelLinkStrength.median ?? "null"}`,
          normalizedSignal01: round4(domainComponent),
          scoreContributionPoints: round2(cDom),
          directionNote:
            "Captures incremental domain overhang beyond page strength without double counting.",
        },
        {
          group: "referring_domain_distribution",
          weightOrRole: "weight=0.25 (median log1p)",
          rawSummary: `medianRefDomains=${features.referringDomainDistribution.medianRaw ?? "null"}`,
          normalizedSignal01: round4(refP),
          scoreContributionPoints: round2(cRef),
          directionNote: "Outlier-compressed median referring domain breadth.",
        },
        {
          group: "title_relevance",
          weightOrRole: "weight=0.10 (token overlap)",
          rawSummary: `meanTokenOverlap=${features.titleRelevance.meanTokenOverlapRatio ?? "null"}`,
          normalizedSignal01: round4(titleOverlap),
          scoreContributionPoints: round2(cTitle),
          directionNote:
            "Arabic-aware SERP targeting alignment (exact titles alone insufficient).",
        },
        {
          group: "weak_competitor_evidence",
          weightOrRole: "weight=-0.15 (relief)",
          rawSummary: `verifiedWeak=${features.weakCompetitorEvidence.weakCount}/${features.weakCompetitorEvidence.verifiedEvaluatedCount}`,
          normalizedSignal01: round4(weakAll),
          scoreContributionPoints: round2(cWeak),
          directionNote:
            "Bounded downward adjustment for verified multi-metric weak competitors.",
        },
      ],
    };
  }

  if (candidateId === "quantile_pressure_v1") {
    const q25Page = quantile(pageVals, 0.25) ?? 0;
    const medPage = quantile(pageVals, 0.5) ?? 0;
    const pageQ = 0.45 * q25Page + 0.55 * medPage;
    const medDom = quantile(domainVals, 0.5) ?? 0;
    const q75Dom = quantile(domainVals, 0.75) ?? medDom;
    const domQ = 0.6 * medDom + 0.4 * q75Dom;
    const medRef = quantile(refVals, 0.5) ?? 0;
    const q75Ref = quantile(refVals, 0.75) ?? medRef;
    const refQ = 0.65 * medRef + 0.35 * q75Ref;

    const cPage = 50 * pageQ;
    const cDom = 22 * domQ;
    const cRef = 20 * refQ;
    const cTitle = 8 * titleOverlap;
    const cWeak = -14 * weakAll;
    return {
      rawScore: clamp0To100(cPage + cDom + cRef + cTitle + cWeak),
      scoringContributions: [
        {
          group: "page_level_link_strength",
          weightOrRole: "weight=0.50 (Q25/Q50 barrier)",
          rawSummary: `Q25=${features.pageLevelLinkStrength.q25 ?? "null"}, med=${features.pageLevelLinkStrength.median ?? "null"}`,
          normalizedSignal01: round4(pageQ),
          scoreContributionPoints: round2(cPage),
          directionNote:
            "Weakest-quartile & median page threshold resists #1 spike dominance.",
        },
        {
          group: "domain_level_link_strength",
          weightOrRole: "weight=0.22 (Q50/Q75 environment)",
          rawSummary: `medDomain=${features.domainLevelLinkStrength.median ?? "null"}, Q75=${features.domainLevelLinkStrength.q75 ?? "null"}`,
          normalizedSignal01: round4(domQ),
          scoreContributionPoints: round2(cDom),
          directionNote:
            "Domain authority entrenchment across top half of SERP.",
        },
        {
          group: "referring_domain_distribution",
          weightOrRole: "weight=0.20 (Q50/Q75 log1p)",
          rawSummary: `medRef=${features.referringDomainDistribution.medianRaw ?? "null"}, Q75=${features.referringDomainDistribution.q75Raw ?? "null"}`,
          normalizedSignal01: round4(refQ),
          scoreContributionPoints: round2(cRef),
          directionNote:
            "Quantile link distribution caps extreme upper anomalies cleanly.",
        },
        {
          group: "title_relevance",
          weightOrRole: "weight=0.08",
          rawSummary: `meanTokenOverlap=${features.titleRelevance.meanTokenOverlapRatio ?? "null"}`,
          normalizedSignal01: round4(titleOverlap),
          scoreContributionPoints: round2(cTitle),
          directionNote: "Supporting Arabic-aware query alignment.",
        },
        {
          group: "weak_competitor_evidence",
          weightOrRole: "weight=-0.14 (relief)",
          rawSummary: `weakShare=${features.weakCompetitorEvidence.weakShare ?? "null"}`,
          normalizedSignal01: round4(weakAll),
          scoreContributionPoints: round2(cWeak),
          directionNote:
            "Quantile barrier reduction when verified weak competitors hold spots.",
        },
      ],
    };
  }

  // rank_aware_weak_adjusted_v1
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
          value: scoreTitleQueryAlignment(keyword, c.title).tokenOverlapRatio,
        })),
    ) ?? titleOverlap;
  const weightedWeak = clamp01(0.65 * weakTop5 + 0.35 * weakAll);

  const cPage = 46 * rankPage;
  const cDom = 20 * domainResidual;
  const cRef = 26 * rankWinsorRef;
  const cTitle = 8 * rankTitle;
  const cWeak = -18 * weightedWeak;
  return {
    rawScore: clamp0To100(cPage + cDom + cRef + cTitle + cWeak),
    scoringContributions: [
      {
        group: "page_level_link_strength",
        weightOrRole: "weight=0.46 (inverse-log2 rank decay)",
        rawSummary: `rankWeightedILR=${features.pageLevelLinkStrength.rankWeightedMean ?? "null"}`,
        normalizedSignal01: round4(rankPage),
        scoreContributionPoints: round2(cPage),
        directionNote:
          "Weights top #1-#5 ranking positions higher than #6-#10.",
      },
      {
        group: "domain_level_link_strength",
        weightOrRole: "weight=0.20 (rank-decay non-redundant)",
        rawSummary: `rankWeightedDomain=${features.domainLevelLinkStrength.rankWeightedMean ?? "null"}`,
        normalizedSignal01: round4(domainResidual),
        scoreContributionPoints: round2(cDom),
        directionNote:
          "Rank-weighted domain support avoiding full correlation double count.",
      },
      {
        group: "referring_domain_distribution",
        weightOrRole: "weight=0.26 (Winsorized rank decay)",
        rawSummary: `medianRef=${features.referringDomainDistribution.medianRaw ?? "null"}`,
        normalizedSignal01: round4(rankWinsorRef),
        scoreContributionPoints: round2(cRef),
        directionNote:
          "IQR-Winsorized before rank-decay aggregation so #1 spikes cannot hijack the SERP score.",
      },
      {
        group: "title_relevance",
        weightOrRole: "weight=0.08 (rank-weighted)",
        rawSummary: `rankTitleOverlap=${round4(rankTitle)}`,
        normalizedSignal01: round4(rankTitle),
        scoreContributionPoints: round2(cTitle),
        directionNote: "Top-rank intent/topic focus weighted by position.",
      },
      {
        group: "weak_competitor_evidence",
        weightOrRole: "weight=-0.18 (top-5 emphasis)",
        rawSummary: `top5Weak=${weakTop5}, allWeak=${weakAll}`,
        normalizedSignal01: round4(weightedWeak),
        scoreContributionPoints: round2(cWeak),
        directionNote: "Prioritizes verified weak openings inside ranks #1-#5.",
      },
    ],
  };
}

/**
 * Evaluates a single candidate scoring architecture on synthetic evidence.
 * Fail-closed abstention sets `experimentalKd: null` whenever reliability gates fail.
 */
export function evaluatePhase5bCandidate(
  input: Phase5bSyntheticEvaluationInput,
  candidateId: Phase5bCandidateId,
): Phase5bExperimentalScoreResult {
  const features = extractPhase5bFeatures(input);
  const abstention = evaluatePhase5bAbstention(features, {
    maxEvidenceAgeDays: input.maxEvidenceAgeDays,
    maxSerpToAuthoritySkewHours: input.maxSerpToAuthoritySkewHours,
  });
  const rankAggregationComparison = buildRankAggregationComparison(
    features.competitors,
  );
  const spec = PHASE_5B_CANDIDATE_SPECIFICATIONS[candidateId];
  const commonDescriptives = buildCommonDescriptiveContributions(
    features,
    abstention,
  );

  const computed = computeCandidateRawScore(
    candidateId,
    features,
    input.keyword,
  );
  const experimentalKd = abstention.abstain ? null : round2(computed.rawScore);

  const adjustedContributions = abstention.abstain
    ? [...computed.scoringContributions, ...commonDescriptives].map(
        (entry) => ({
          ...entry,
          scoreContributionPoints: 0,
        }),
      )
    : [...computed.scoringContributions, ...commonDescriptives];

  return {
    candidateId,
    scoringModelVersion: spec.modelVersion,
    syntheticOnly: true,
    calibrated: false,
    isProbabilityEstimate: false,
    definitionSummary: PHASE_5B_DIFFICULTY_DEFINITION.measures,
    experimentalKd,
    difficultyLabel: classifyDifficultyLabel(experimentalKd),
    evidenceConfidence: abstention.evidenceConfidence,
    confidenceTier: abstention.confidenceTier,
    featureContributions: adjustedContributions,
    evidenceCoverage: {
      organicPositionCoveragePct:
        features.evidenceFreshnessAndCoverage.organicPositionCoveragePct,
      verifiedPageAuthorityCoveragePct:
        features.evidenceFreshnessAndCoverage.verifiedPageAuthorityCoveragePct,
      uniqueCompetitorUrls: features.competitors.length,
      verifiedPageUrls: features.pageLevelLinkStrength.verifiedCount,
      domainLevelOnlyUrls:
        features.evidenceFreshnessAndCoverage.domainLevelOnlyUrlCount,
      uncertainRootUrls:
        features.evidenceFreshnessAndCoverage.uncertainRootUrlCount,
      attestedHomepageUrls:
        features.evidenceFreshnessAndCoverage.attestedHomepageUrlCount,
      serpAgeDays: features.evidenceFreshnessAndCoverage.serpAgeDays,
      oldestAuthorityAgeDays:
        features.evidenceFreshnessAndCoverage.oldestAuthorityAgeDays,
      serpToAuthoritySkewHours:
        features.evidenceFreshnessAndCoverage.serpToAuthoritySkewHours,
    },
    missingEvidenceReasons: abstention.missingEvidenceReasons,
    abstentionReason: abstention.primaryAbstentionReason,
    triggeredAbstentionReasons: abstention.triggeredReasons,
    rankAggregationComparison,
    strongCompetitorObservations: summarizeStrongCompetitors(
      features.competitors,
    ),
    weakCompetitorOpportunities: features.weakCompetitorEvidence.opportunities,
    features,
    productionEngineCStatus: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
  };
}

/** Runs all three Phase 5B scoring candidates over the exact same extracted evidence. */
export function evaluateAllPhase5bCandidates(
  input: Phase5bSyntheticEvaluationInput,
): Record<Phase5bCandidateId, Phase5bExperimentalScoreResult> {
  return {
    weighted_additive_v1: evaluatePhase5bCandidate(
      input,
      "weighted_additive_v1",
    ),
    quantile_pressure_v1: evaluatePhase5bCandidate(
      input,
      "quantile_pressure_v1",
    ),
    rank_aware_weak_adjusted_v1: evaluatePhase5bCandidate(
      input,
      "rank_aware_weak_adjusted_v1",
    ),
  };
}
