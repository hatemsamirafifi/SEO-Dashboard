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
  PHASE_5B_CANDIDATE_SPECIFICATIONS,
  type Phase5bCandidateSpecification,
} from "./phase-5b-candidate-specs";
import { computeCandidateRawScore } from "./phase-5b-candidate-scoring";
import {
  buildRankAggregationComparison,
  extractPhase5bFeatures,
} from "./phase-5b-features";
import { round2 } from "./phase-5b-math";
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
