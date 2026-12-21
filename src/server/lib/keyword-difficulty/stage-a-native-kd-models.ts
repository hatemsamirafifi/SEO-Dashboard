/**
 * Stage A Native KD Candidate Models (Candidate A + Candidate B + Baselines).
 *
 * Strictly independent experimental scoring contracts:
 * - Zero SE Ranking authority metrics, zero Mangools training weights, zero KGR conflation.
 * - Keeps Engine C pinned `inactive_blocked` (`activationAllowed: false`, `numericKd: null`).
 * - Separates confidence (evidence reliability) from competition difficulty.
 * - Treats root/homepage vs deep-page format symmetrically (never assumes homepage > inner page).
 * - Never substitutes OPR domain authority for page-level authority, Global Rank for traffic rank,
 *   or weighted referring domains for literal backlink counts.
 */
import { round2 } from "./phase-5b-math";
import {
  scoreCandidateAComponents,
  scoreCandidateBComponents,
} from "./stage-a-candidate-scoring";
import {
  evaluateMarketLevelNativeSerpV1,
  marketLevelSerpV1InputSchema,
  marketLevelSerpV1ItemSchema,
  type MarketLevelSerpV1Input,
} from "./stage-a-market-level-serp";
import {
  BASELINE_DOMAIN_AUTHORITY_VERSION,
  BASELINE_TITLE_RELEVANCE_VERSION,
  ENGINE_C_PIN,
  NATIVE_KD_CANDIDATE_A_VERSION,
  NATIVE_KD_CANDIDATE_B_VERSION,
  normalizeArabicMorphologyTokens,
  scoreArabicTitleAlignment,
  stageAItemSchema,
  stageANativeKdInputSchema,
  type FeatureContribution,
  type StageANativeKdInput,
} from "./stage-a-native-kd-schemas";

export {
  BASELINE_DOMAIN_AUTHORITY_VERSION,
  BASELINE_TITLE_RELEVANCE_VERSION,
  evaluateMarketLevelNativeSerpV1,
  marketLevelSerpV1InputSchema,
  marketLevelSerpV1ItemSchema,
  NATIVE_KD_CANDIDATE_A_VERSION,
  NATIVE_KD_CANDIDATE_B_VERSION,
  normalizeArabicMorphologyTokens,
  scoreArabicTitleAlignment,
  stageAItemSchema,
  stageANativeKdInputSchema,
  type FeatureContribution,
  type MarketLevelSerpV1Input,
  type StageANativeKdInput,
};

export function evaluateStageANativeKdCandidates(
  rawInput: StageANativeKdInput,
) {
  const input = stageANativeKdInputSchema.parse(rawInput);
  const validRows = input.items.filter(
    (i) => typeof i.url === "string" && i.url.trim().length > 0,
  );
  const a = scoreCandidateAComponents(input, validRows);
  const b = scoreCandidateBComponents(input, validRows, a);

  return {
    keyword: input.keyword,
    serperDeviceProvenance: input.serperDeviceProvenance,
    engineCState: ENGINE_C_PIN,
    candidateA: {
      version: NATIVE_KD_CANDIDATE_A_VERSION,
      score: a.score,
      abstained: !a.canScoreA,
      abstentionReason: a.canScoreA
        ? null
        : ("ABSTAIN_INSUFFICIENT_SERP_POSITIONS" as const),
      evidenceConfidence01: a.confidence01,
      pageStructureCoveragePct: round2(a.pageCov * 100),
      rootUrlShare01: a.rootUrlShare01,
      deepPageShare01: a.deepPageShare01,
      contributions: a.contributions,
    },
    candidateB: {
      version: NATIVE_KD_CANDIDATE_B_VERSION,
      score: b.score,
      abstained: !b.canScoreB,
      abstentionReason: !a.canScoreA
        ? ("ABSTAIN_INSUFFICIENT_SERP_POSITIONS" as const)
        : !b.canScoreB
          ? ("ABSTAIN_LOW_OPR_COVERAGE" as const)
          : null,
      executionEligibility: b.eligibility,
      evidenceConfidence01: b.confidence01,
      oprCoveragePct: b.oprCoveragePct,
      oprMissingCount: b.oprMissingCount,
      hostLevelUsedCount: b.hostLevelUsedCount,
      oprAsOf: input.oprAsOf,
      domainOprNeverSubstitutedForPageAuthority: true as const,
      globalRankIsNotTrafficRank: true as const,
      weightedRefDomainsIsNotLiteralBacklinkCount: true as const,
      contributions: b.contributions,
    },
    baselines: {
      titleRelevance: {
        version: BASELINE_TITLE_RELEVANCE_VERSION,
        score:
          a.canScoreA && a.titleRelevance01 !== null
            ? round2(100 * a.titleRelevance01)
            : null,
      },
      oprDomainAuthority: {
        version: BASELINE_DOMAIN_AUTHORITY_VERSION,
        score:
          b.canScoreB && b.oprDomainStrength01 !== null
            ? round2(100 * b.oprDomainStrength01)
            : null,
        executionEligibility: b.eligibility,
      },
    },
  };
}
