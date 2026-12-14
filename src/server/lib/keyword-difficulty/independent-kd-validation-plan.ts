/**
 * Conceptual Independent KD validation plan (Phase 4F Task 5).
 *
 * Descriptive design contract only: encodes all 10 validation protocol
 * requirements WITHOUT implementing numeric scoring, fitting weights, inventing
 * accuracy numbers, using Mangools KD calibration labels, or enabling Engine C
 * or the shared SE Ranking URL authority cache.
 */
import { z } from "zod";
import {
  INDEPENDENT_KD_EVIDENCE_CATEGORIES,
  SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO,
} from "./independent-kd-contracts";

export const independentKdValidationPlanSchema = z.object({
  planVersion: z.literal("v1"),
  status: z.literal("inactive_blocked"),
  activationAllowed: z.literal(false),
  numericKd: z.null(),
  weightsFitted: z.literal(false),
  modelTrained: z.literal(false),
  inventedAccuracyResultsProhibited: z.literal(true),
  mangoolsCalibrationProhibited: z.literal(true),
  productionCacheEnabled: z.literal(false),
  licensingGate: z.object({
    status: z.literal("blocked_pending_written_confirmation"),
    writtenConfirmationReceived: z.literal(false),
  }),
  contemporaneousEvidence: z.object({
    requireSynchronizedSerpAndAuthorityWindow: z.literal(true),
    maxSerpToAuthoritySkewHours: z.number().int().positive(),
    rejectStaleSerpCombinedWithFreshAuthority: z.literal(true),
    requirePostResponseTimestamps: z.literal(true),
  }),
  marketAndLanguageDiversity: z.object({
    markets: z.tuple([
      z.object({
        locationCode: z.literal(2818),
        countryCode: z.literal("EG"),
        languageCode: z.literal("ar"),
      }),
      z.object({
        locationCode: z.literal(2682),
        countryCode: z.literal("SA"),
        languageCode: z.literal("ar"),
      }),
    ]),
    queryTiers: z.tuple([
      z.literal("head"),
      z.literal("mid"),
      z.literal("long_tail"),
    ]),
    intentBuckets: z.tuple([
      z.literal("informational"),
      z.literal("commercial"),
      z.literal("transactional"),
    ]),
  }),
  topicClusters: z.object({
    requireMultipleIndependentClusters: z.literal(true),
    minimumIndependentClusters: z.number().int().min(3),
    disallowSingleNicheOverfit: z.literal(true),
  }),
  rootUrlHandling: z.object({
    distinguishRootDomainUrlsFromSpecificPages: z.literal(true),
    disallowDomainAuthoritySubstitutionForMissingPageAuthority: z.literal(true),
    trackRootAndSpecificPositionsSeparately: z.literal(true),
  }),
  missingValueAbstention: z.object({
    missingDistinctFromNumericZero: z.literal(true),
    abstainWithNullKdBelowCoverageFloor: z.literal(true),
    minimumSpecificPageCoveragePctForFutureEval: z.number().min(50).max(100),
    numericZeroIsMeasuredNeverUnlinkedEasyProof: z.literal(true),
  }),
  providerIndexLimitations: z.object({
    documentIndexFreshnessLag: z.literal(true),
    trackArabicUrlNonIndexationRate: z.literal(true),
    nonEquivalenceDeclared: z.tuple([
      z.literal("moz_pa"),
      z.literal("moz_da"),
      z.literal("mangools_lps"),
    ]),
    refdomainsZeroDoesNotProveEasyToOutrank: z.literal(true),
  }),
  groupedValidationAntiLeakage: z.object({
    groupSplitKeys: z.tuple([
      z.literal("shared_ranking_url"),
      z.literal("ranking_domain"),
      z.literal("topic_cluster"),
    ]),
    preventSameKeywordVariantAcrossSplits: z.literal(true),
    preventSharedRankingUrlAcrossSplits: z.literal(true),
  }),
  independentHumanAssessments: z.object({
    blindedMultiRaterRubric: z.literal(true),
    minimumRatersPerKeyword: z.number().int().min(2),
    hideMangoolsKdFromRaters: z.literal(true),
    measureInterRaterAgreement: z.literal(true),
  }),
  longitudinalRankingOutcomes: z.object({
    trackProspectiveSerpAndGscRankings: z.literal(true),
    observationWindowsDays: z.tuple([
      z.literal(30),
      z.literal(90),
      z.literal(180),
    ]),
    separateCorrelationFromCausation: z.literal(true),
  }),
  explainabilityAndConfidence: z.object({
    requireAll8CategoryBreakdown: z.literal(true),
    categories: z.tuple([
      z.literal("page_level_link_strength"),
      z.literal("domain_level_link_strength"),
      z.literal("referring_domain_distribution"),
      z.literal("ranking_competitor_concentration"),
      z.literal("search_intent"),
      z.literal("title_relevance"),
      z.literal("evidence_freshness"),
      z.literal("evidence_coverage"),
    ]),
    requireExplicitConfidenceAndCoverageTier: z.literal(true),
    allowOpaqueSingleNumberScore: z.literal(false),
  }),
});

export type IndependentKdValidationPlan = z.infer<
  typeof independentKdValidationPlanSchema
>;

/** Build and validate the disabled conceptual Independent KD validation plan. */
export function createIndependentKdValidationPlan(): IndependentKdValidationPlan {
  return independentKdValidationPlanSchema.parse({
    planVersion: "v1",
    status: "inactive_blocked",
    activationAllowed: false,
    numericKd: null,
    weightsFitted: false,
    modelTrained: false,
    inventedAccuracyResultsProhibited: true,
    mangoolsCalibrationProhibited: true,
    productionCacheEnabled: false,
    licensingGate: {
      status: "blocked_pending_written_confirmation",
      writtenConfirmationReceived: false,
    },
    contemporaneousEvidence: {
      requireSynchronizedSerpAndAuthorityWindow: true,
      maxSerpToAuthoritySkewHours: 24,
      rejectStaleSerpCombinedWithFreshAuthority: true,
      requirePostResponseTimestamps: true,
    },
    marketAndLanguageDiversity: {
      markets: [
        { locationCode: 2818, countryCode: "EG", languageCode: "ar" },
        { locationCode: 2682, countryCode: "SA", languageCode: "ar" },
      ],
      queryTiers: ["head", "mid", "long_tail"],
      intentBuckets: ["informational", "commercial", "transactional"],
    },
    topicClusters: {
      requireMultipleIndependentClusters: true,
      minimumIndependentClusters: 5,
      disallowSingleNicheOverfit: true,
    },
    rootUrlHandling: {
      distinguishRootDomainUrlsFromSpecificPages: true,
      disallowDomainAuthoritySubstitutionForMissingPageAuthority: true,
      trackRootAndSpecificPositionsSeparately: true,
    },
    missingValueAbstention: {
      missingDistinctFromNumericZero: true,
      abstainWithNullKdBelowCoverageFloor: true,
      minimumSpecificPageCoveragePctForFutureEval: 80,
      numericZeroIsMeasuredNeverUnlinkedEasyProof: true,
    },
    providerIndexLimitations: {
      documentIndexFreshnessLag: true,
      trackArabicUrlNonIndexationRate: true,
      nonEquivalenceDeclared: [...SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO],
      refdomainsZeroDoesNotProveEasyToOutrank: true,
    },
    groupedValidationAntiLeakage: {
      groupSplitKeys: ["shared_ranking_url", "ranking_domain", "topic_cluster"],
      preventSameKeywordVariantAcrossSplits: true,
      preventSharedRankingUrlAcrossSplits: true,
    },
    independentHumanAssessments: {
      blindedMultiRaterRubric: true,
      minimumRatersPerKeyword: 2,
      hideMangoolsKdFromRaters: true,
      measureInterRaterAgreement: true,
    },
    longitudinalRankingOutcomes: {
      trackProspectiveSerpAndGscRankings: true,
      observationWindowsDays: [30, 90, 180],
      separateCorrelationFromCausation: true,
    },
    explainabilityAndConfidence: {
      requireAll8CategoryBreakdown: true,
      categories: [...INDEPENDENT_KD_EVIDENCE_CATEGORIES],
      requireExplicitConfidenceAndCoverageTier: true,
      allowOpaqueSingleNumberScore: false,
    },
  });
}
