/**
 * Phase 5B — Experimental Synthetic Keyword Difficulty Types & Boundaries.
 *
 * Strictly experimental, synthetic-only contracts. Production Engine C stays
 * unconditionally `inactive_blocked` (`activationAllowed: false`, `numericKd: null`).
 */
import { z } from "zod";
import {
  authorityScopeKindSchema,
  type AuthorityScopeKind,
} from "@/server/lib/seranking/synthetic-url-authority-cache-schema";
import type { Phase5bCandidateFeatureGroup } from "./phase-5b-scoring-spec";

export const PHASE_5B_EXPERIMENTAL_MODEL_SERIES =
  "phase-5b-synthetic-exp-v1" as const;

/**
 * Explicit Section 4 mathematical & conceptual definition of what this
 * experimental difficulty score measures — distinct from site-specific
 * ranking feasibility and statistical probability of ranking.
 */
export const PHASE_5B_DIFFICULTY_DEFINITION = {
  measures:
    "The relative organic competition pressure associated with entering Google's top 10 results for a particular keyword, market, language, device, and SERP observation.",
  distinctions: {
    generalSerpCompetitionPressure:
      "Site-agnostic top-10 organic competitive barrier summarized across verified page, domain, link, content, and relevance signals.",
    targetDomainSpecificFeasibility:
      "Separate future site-specific gap layer (target domain authority, topical footprint, and page readiness); NOT modeled in this general score.",
    rankingProbabilityWithinHorizon:
      "Prospective probability of ranking within 30/90/180 days; NOT estimated here (isProbabilityEstimate = false).",
  },
  isProbabilityEstimate: false as const,
  isTargetDomainPersonalized: false as const,
  calibrated: false as const,
} as const;

export const phase5bCandidateIdSchema = z.enum([
  "weighted_additive_v1",
  "quantile_pressure_v1",
  "rank_aware_weak_adjusted_v1",
]);

export type Phase5bCandidateId = z.infer<typeof phase5bCandidateIdSchema>;

export type Phase5bConfidenceTier = "high" | "moderate" | "low" | "abstain";

export type Phase5bAbstentionReasonCode =
  | "ABSTAIN_MISSING_REQUIRED_EVIDENCE"
  | "ABSTAIN_LOW_VERIFIED_PAGE_COVERAGE"
  | "ABSTAIN_STALE_AUTHORITY_EVIDENCE"
  | "ABSTAIN_STALE_SERP_OBSERVATION"
  | "ABSTAIN_TEMPORAL_SKEW_EXCEEDED"
  | "ABSTAIN_UNCERTAIN_ROOT_URL_SCOPE"
  | "ABSTAIN_SCOPE_INCOMPATIBLE"
  | "ABSTAIN_CONFLICTING_URL_IDENTITY"
  | "ABSTAIN_UNKNOWN_PROVIDER_METRIC_SEMANTICS";

export const phase5bQueryIntentSchema = z.enum([
  "informational",
  "commercial",
  "transactional",
  "navigational",
  "mixed",
]);

export type Phase5bQueryIntent = z.infer<typeof phase5bQueryIntentSchema>;

export const phase5bSerpCompetitorInputSchema = z.object({
  rank: z.number().int().min(1).max(20),
  url: z.string().nullable(),
  domain: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  contentType: z.string().nullable().optional(),
  inlinkRank: z.number().min(0).nullable(),
  domainInlinkRank: z.number().min(0).nullable(),
  refDomains: z.number().int().min(0).nullable(),
  authorityScopeKind: authorityScopeKindSchema.optional(),
  endpointSupportsHomepagePageScope: z.boolean().optional(),
  metricMeasuredAtUtc: z.string().min(1).nullable().optional(),
  providerMetricSemanticsKnown: z.boolean().optional(),
});

export type Phase5bSerpCompetitorInput = z.input<
  typeof phase5bSerpCompetitorInputSchema
>;

export const phase5bSyntheticEvaluationInputSchema = z.object({
  keyword: z.string().min(1),
  locationCode: z.number().int().positive(),
  languageCode: z.string().min(2),
  device: z.enum(["desktop", "mobile"]),
  expectedLocationCode: z.number().int().positive().optional(),
  expectedDevice: z.enum(["desktop", "mobile"]).optional(),
  queryIntent: phase5bQueryIntentSchema.optional(),
  dominantContentTypes: z.array(z.string().min(1)).optional(),
  serpMeasuredAtUtc: z.string().min(1).nullable(),
  authorityMeasuredAtUtc: z.string().min(1).nullable(),
  evaluationNowUtc: z.string().min(1).optional(),
  maxEvidenceAgeDays: z.number().positive().optional(),
  maxSerpToAuthoritySkewHours: z.number().positive().optional(),
  providerMetricSemanticsKnown: z.boolean().optional(),
  items: z.array(phase5bSerpCompetitorInputSchema),
});

export type Phase5bSyntheticEvaluationInput = z.input<
  typeof phase5bSyntheticEvaluationInputSchema
>;

export type Phase5bDeduplicatedCompetitor = {
  canonicalUrl: string;
  exactReturnedUrl: string;
  rootDomain: string;
  hostname: string;
  urlKind: "specific_page_url" | "root_url";
  authorityScopeKind: AuthorityScopeKind;
  hasVerifiedPageScope: boolean;
  bestRank: number;
  observedRanks: number[];
  title: string | null;
  contentType: string | null;
  inlinkRank: number | null;
  domainInlinkRank: number | null;
  refDomains: number | null;
  metricMeasuredAtUtc: string | null;
  providerMetricSemanticsKnown: boolean;
  hasIdentityConflict: boolean;
};

export type Phase5bWeakOpportunity = {
  canonicalUrl: string;
  bestRank: number;
  inlinkRank: number;
  domainInlinkRank: number;
  refDomains: number;
  reason: string;
};

export type Phase5bFeatureExtractionReport = {
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  rawTop10PositionCount: number;
  validUrlPositionCount: number;
  invalidOrMissingUrlCount: number;
  duplicateUrlPositionCount: number;
  conflictingUrlIdentityCount: number;
  conflictingUrls: string[];
  competitors: Phase5bDeduplicatedCompetitor[];
  /** Group A: Verified page-level InLink Rank statistics (numeric 0 distinct from missing). */
  pageLevelLinkStrength: {
    verifiedCount: number;
    missingCount: number;
    numericZeroCount: number;
    median: number | null;
    q25: number | null;
    q75: number | null;
    strongest: number | null;
    weakest: number | null;
    rankWeightedMean: number | null;
    normalizedPressure01: number | null;
    rankWeightedPressure01: number | null;
  };
  /** Group B: Domain-level InLink Rank statistics (never substituted for missing page ILR). */
  domainLevelLinkStrength: {
    observedCount: number;
    missingCount: number;
    numericZeroCount: number;
    median: number | null;
    q25: number | null;
    q75: number | null;
    highAuthorityDomainShare: number | null;
    medianPageVsDomainGap: number | null;
    rankWeightedMean: number | null;
    normalizedPressure01: number | null;
  };
  /** Group C: Log-transformed referring domains distribution (numeric 0 distinct from unlinked proof). */
  referringDomainDistribution: {
    observedCount: number;
    missingCount: number;
    verifiedZeroCount: number;
    medianRaw: number | null;
    q75Raw: number | null;
    medianLog1p: number | null;
    iqrLog1p: number | null;
    rankWeightedWinsorizedPressure01: number | null;
    normalizedPressure01: number | null;
  };
  /** Group D: Weak competitor evidence (requires verified page + domain + refdomains, never missing). */
  weakCompetitorEvidence: {
    verifiedEvaluatedCount: number;
    weakCount: number;
    weakShare: number | null;
    top5WeakShare: number | null;
    opportunities: Phase5bWeakOpportunity[];
    normalizedRelief01: number | null;
  };
  /** Group E: Domain diversity (non-monotonic descriptive signal). */
  domainDiversity: {
    uniqueDomainCount: number;
    repeatedDomainCount: number;
    repeatedDomainShare: number | null;
    maxSingleDomainShare: number | null;
    urlDiversityRatio: number | null;
    directionalAssumption: "non_monotonic_descriptive";
    normalizedDescriptor01: number | null;
  };
  /** Group F: Search intent alignment (non-monotonic descriptive signal). */
  searchIntentAlignment: {
    queryIntent: Phase5bQueryIntent;
    evaluatedContentTypeCount: number;
    dominantContentTypeMatchShare: number | null;
    directionalAssumption: "non_monotonic_descriptive";
    normalizedDescriptor01: number | null;
  };
  /** Group G: Arabic-aware title relevance (exact matches alone do not prove authority). */
  titleRelevance: {
    evaluatedTitleCount: number;
    exactMatchCount: number;
    fullTokenCoverageCount: number;
    meanTokenOverlapRatio: number | null;
    semanticProxy01: number | null;
    exactMatchAloneInsufficient: true;
  };
  /** Group H: Evidence freshness, coverage, temporal skew, and scope compatibility. */
  evidenceFreshnessAndCoverage: {
    organicPositionCoveragePct: number;
    verifiedPageAuthorityCoveragePct: number;
    domainMetricCoveragePct: number;
    refdomainsMetricCoveragePct: number;
    missingMetricSlotsCount: number;
    serpAgeDays: number | null;
    oldestAuthorityAgeDays: number | null;
    serpToAuthoritySkewHours: number | null;
    uncertainRootUrlCount: number;
    domainLevelOnlyUrlCount: number;
    attestedHomepageUrlCount: number;
    marketCompatible: boolean;
    deviceCompatible: boolean;
    unknownSemanticsCount: number;
    reliabilityScore01: number;
  };
};

export type Phase5bFeatureContribution = {
  group: Phase5bCandidateFeatureGroup;
  weightOrRole: string;
  rawSummary: string;
  normalizedSignal01: number | null;
  scoreContributionPoints: number;
  directionNote: string;
};

export type Phase5bRankAggregationProfileRow = {
  slice: "top3" | "top5" | "top10";
  equalMeanPressure01: number | null;
  rankDecayPressure01: number | null;
  robustPercentilePressure01: number | null;
  singleOutlierAmplificationDelta: number | null;
};

export type Phase5bAbstentionResult = {
  abstain: boolean;
  triggeredReasons: Phase5bAbstentionReasonCode[];
  primaryAbstentionReason: Phase5bAbstentionReasonCode | null;
  missingEvidenceReasons: string[];
  evidenceConfidence: number;
  confidenceTier: Phase5bConfidenceTier;
  confidenceNote: string;
};

export type Phase5bExperimentalScoreResult = {
  candidateId: Phase5bCandidateId;
  scoringModelVersion: string;
  syntheticOnly: true;
  calibrated: false;
  isProbabilityEstimate: false;
  definitionSummary: string;
  experimentalKd: number | null;
  difficultyLabel:
    | "very_easy"
    | "easy"
    | "moderate"
    | "hard"
    | "very_hard"
    | "abstained";
  evidenceConfidence: number;
  confidenceTier: Phase5bConfidenceTier;
  featureContributions: Phase5bFeatureContribution[];
  evidenceCoverage: {
    organicPositionCoveragePct: number;
    verifiedPageAuthorityCoveragePct: number;
    uniqueCompetitorUrls: number;
    verifiedPageUrls: number;
    domainLevelOnlyUrls: number;
    uncertainRootUrls: number;
    attestedHomepageUrls: number;
    serpAgeDays: number | null;
    oldestAuthorityAgeDays: number | null;
    serpToAuthoritySkewHours: number | null;
  };
  missingEvidenceReasons: string[];
  abstentionReason: Phase5bAbstentionReasonCode | null;
  triggeredAbstentionReasons: Phase5bAbstentionReasonCode[];
  rankAggregationComparison: Phase5bRankAggregationProfileRow[];
  strongCompetitorObservations: Array<{
    canonicalUrl: string;
    rank: number;
    inlinkRank: number;
    domainInlinkRank: number;
    refDomains: number | null;
  }>;
  weakCompetitorOpportunities: Phase5bWeakOpportunity[];
  features: Phase5bFeatureExtractionReport;
  productionEngineCStatus: {
    status: "inactive_blocked";
    activationAllowed: false;
    numericKd: null;
  };
};
