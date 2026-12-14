/**
 * Stage A Independent 4-Way Validation & Longitudinal Evaluation Harness.
 *
 * Compares Candidate A (Native SERP), Candidate B (OPR Enhanced, if authorized),
 * Simple Title-Relevance Baseline, and Simple Domain-Authority Baseline (if authorized)
 * against blinded human-review annotations from >= 2 independent human reviewers.
 *
 * Never fits weights to Mangools/SE Ranking KD, rejects AI-generated ground-truth
 * labels, keeps longitudinal GSC/Rank Tracking strictly separate, never claims
 * production accuracy from 20 keywords, and keeps Engine C `inactive_blocked`.
 */
import { z } from "zod";
import { round2, round4 } from "./phase-5b-math";
import {
  computeKendallTauB,
  computeKrippendorffAlphaOrdinal,
  computeSpearmanRho,
  computeWeightedCohensKappa,
} from "./phase-5c-human-review";
import type { StageAManifestRow } from "./stage-a-native-kd-manifest";
import {
  BASELINE_DOMAIN_AUTHORITY_VERSION,
  BASELINE_TITLE_RELEVANCE_VERSION,
  evaluateStageANativeKdCandidates,
  NATIVE_KD_CANDIDATE_A_VERSION,
  NATIVE_KD_CANDIDATE_B_VERSION,
  scoreArabicTitleAlignment,
} from "./stage-a-native-kd-models";

export const stageAHumanObservationSchema = z.object({
  keywordId: z.string().min(1),
  isAiGeneratedLabel: z.literal(false),
  raterOrdinals: z.array(z.number().int().min(1).max(5)).min(2),
  adjudicatedHumanOrdinal: z.number().int().min(1).max(5),
  adjudicatorBlinded: z.literal(true),
  candidateAScore: z.number().min(0).max(100).nullable(),
  candidateBScore: z.number().min(0).max(100).nullable(),
  titleBaselineScore: z.number().min(0).max(100).nullable(),
  domainBaselineScore: z.number().min(0).max(100).nullable(),
  oprMissingRate01: z.number().min(0).max(1),
  pageStructureMissingRate01: z.number().min(0).max(1),
});

export type StageAHumanObservation = z.infer<
  typeof stageAHumanObservationSchema
>;

export function createStageABlindedReviewPacket(
  manifest: readonly StageAManifestRow[],
  serpEvidenceByKeywordId: ReadonlyMap<
    string,
    Array<{ rank: number; url: string; domain: string; title: string }>
  >,
) {
  return {
    protocolVersion: "stage-a-blinded-human-review-v1" as const,
    aiGeneratedLabelsProhibited: true as const,
    minimumIndependentHumanRaters: 2 as const,
    ordinalScale: [1, 2, 3, 4, 5] as const,
    hiddenFieldsFromReviewers: [
      "candidateAScore",
      "candidateBScore",
      "titleBaselineScore",
      "domainBaselineScore",
      "mangoolsKd",
      "serankingKd",
      "peerReviewerRatings",
    ] as const,
    adjudicationTrigger: {
      ordinalDifferenceAtLeast: 2 as const,
      abstentionDisagreement: true as const,
      adjudicatorBlindedToAllModelAndProviderScores: true as const,
    },
    items: manifest.map((entry) => ({
      keywordId: entry.id,
      keyword: entry.keyword,
      countryCode: entry.countryCode,
      locationCode: entry.locationCode,
      languageCode: entry.hl,
      serperDeviceProvenance: entry.serperDeviceProvenance,
      declaredIntent: entry.intent,
      serpSnapshotRows: serpEvidenceByKeywordId.get(entry.id) ?? [],
      raterSubmissions: [] as Array<{
        reviewerId: string;
        ordinalDifficulty:
          | 1
          | 2
          | 3
          | 4
          | 5
          | "uncertain_insufficient_evidence";
        rationale: string;
      }>,
    })),
  };
}

function evaluateSingleModel(
  modelVersion: string,
  rows: readonly { score: number | null; humanOrdinal: number }[],
) {
  const total = rows.length;
  const scorable = rows.filter(
    (r): r is { score: number; humanOrdinal: number } => r.score !== null,
  );
  const abstainedCount = total - scorable.length;
  const scores = scorable.map((r) => r.score);
  const ordinals = scorable.map((r) => r.humanOrdinal);

  let pairsTotal = 0;
  let pairsCorrect = 0;
  for (let i = 0; i < scorable.length; i += 1) {
    for (let j = i + 1; j < scorable.length; j += 1) {
      const hDiff = scorable[i].humanOrdinal - scorable[j].humanOrdinal;
      if (hDiff === 0) continue;
      pairsTotal += 1;
      if ((scorable[i].score - scorable[j].score) * hDiff > 0) {
        pairsCorrect += 1;
      }
    }
  }

  return {
    modelVersion,
    sampleCount: total,
    scorableCount: scorable.length,
    abstainedCount,
    abstentionRatePct: total > 0 ? round2((abstainedCount / total) * 100) : 0,
    spearmanRho:
      scorable.length >= 2 ? computeSpearmanRho(scores, ordinals) : 0,
    kendallTauB:
      scorable.length >= 2 ? computeKendallTauB(scores, ordinals) : 0,
    pairwiseOrderingAccuracy:
      pairsTotal > 0 ? round4(pairsCorrect / pairsTotal) : 0,
  };
}

export function evaluateStageAValidationComparison(input: {
  observations: readonly StageAHumanObservation[];
  oprDerivedUseAuthorized: boolean;
}) {
  const parsed = input.observations.map((o) =>
    stageAHumanObservationSchema.parse(o),
  );
  const rater1 = parsed.map((o) => o.raterOrdinals[0]);
  const rater2 = parsed.map((o) => o.raterOrdinals[1]);

  const meanOprMissingPct =
    parsed.length > 0
      ? round2(
          (parsed.reduce((s, o) => s + o.oprMissingRate01, 0) / parsed.length) *
            100,
        )
      : 0;
  const meanPageMissingPct =
    parsed.length > 0
      ? round2(
          (parsed.reduce((s, o) => s + o.pageStructureMissingRate01, 0) /
            parsed.length) *
            100,
        )
      : 0;

  const candidateAMetrics = evaluateSingleModel(
    NATIVE_KD_CANDIDATE_A_VERSION,
    parsed.map((o) => ({
      score: o.candidateAScore,
      humanOrdinal: o.adjudicatedHumanOrdinal,
    })),
  );
  const titleBaselineMetrics = evaluateSingleModel(
    BASELINE_TITLE_RELEVANCE_VERSION,
    parsed.map((o) => ({
      score: o.titleBaselineScore,
      humanOrdinal: o.adjudicatedHumanOrdinal,
    })),
  );

  const candidateBMetrics = input.oprDerivedUseAuthorized
    ? {
        excludedSyntheticOnly: false as const,
        ...evaluateSingleModel(
          NATIVE_KD_CANDIDATE_B_VERSION,
          parsed.map((o) => ({
            score: o.candidateBScore,
            humanOrdinal: o.adjudicatedHumanOrdinal,
          })),
        ),
      }
    : {
        excludedSyntheticOnly: true as const,
        modelVersion: NATIVE_KD_CANDIDATE_B_VERSION,
        reason:
          "OPR derived KD evaluation not authorized under current licensing sign-off; retained synthetic-only.",
      };

  const domainBaselineMetrics = input.oprDerivedUseAuthorized
    ? {
        excludedSyntheticOnly: false as const,
        ...evaluateSingleModel(
          BASELINE_DOMAIN_AUTHORITY_VERSION,
          parsed.map((o) => ({
            score: o.domainBaselineScore,
            humanOrdinal: o.adjudicatedHumanOrdinal,
          })),
        ),
      }
    : {
        excludedSyntheticOnly: true as const,
        modelVersion: BASELINE_DOMAIN_AUTHORITY_VERSION,
        reason:
          "OPR domain-authority baseline excluded pending derived-use authorization.",
      };

  return {
    feasibilityValidationOnly: true as const,
    productionAccuracyClaimed: false as const,
    sampleKeywordLimitNote:
      "20-keyword Stage A sample evaluates feasibility & ranking stability only; insufficient for production calibration or global accuracy claims.",
    engineCState: {
      status: "inactive_blocked" as const,
      activationAllowed: false as const,
      numericKd: null,
    },
    interRaterAgreement: {
      reviewerCountPerKeyword: 2,
      weightedCohensKappa:
        parsed.length > 0 ? computeWeightedCohensKappa(rater1, rater2) : 0,
      krippendorffAlphaOrdinal:
        parsed.length >= 2
          ? computeKrippendorffAlphaOrdinal(rater1, rater2)
          : 0,
    },
    missingness: {
      meanOprMissingnessPct: meanOprMissingPct,
      meanPageStructureMissingnessPct: meanPageMissingPct,
    },
    models: {
      candidateA: candidateAMetrics,
      candidateB: candidateBMetrics,
      titleRelevanceBaseline: titleBaselineMetrics,
      domainAuthorityBaseline: domainBaselineMetrics,
    },
  };
}

export function buildLongitudinalEvaluationProtocol(input?: {
  observedGscRows?: number;
  observedGscConnections?: number;
  observedRankTrackingKeywords?: number;
}) {
  return {
    separateFromBlindedHumanReview: true as const,
    dataSources: {
      gscSearchPerformance: {
        table: "gsc_search_performance",
        observedConnections: input?.observedGscConnections ?? 4,
        observedRows: input?.observedGscRows ?? 1_016_280,
      },
      rankTrackingKeywords: {
        table: "rank_tracking_keywords",
        observedRows: input?.observedRankTrackingKeywords ?? 1_903,
      },
    },
    evaluationWindowDays: 28,
    minimumPostPublishObservationDays: 28,
    outcomeMetrics: [
      "realized_top10_entry_rate_by_difficulty_tertile",
      "best_rank_attained_vs_candidate_score_spearman",
      "impression_and_click_ramp_rate_controlled_for_onpage_readiness",
    ] as const,
    mangoolsExcludedFromEvaluation: true as const,
    kgrKeptSeparate: true as const,
  };
}

function makeAuditItem(opts: {
  rank: number;
  domain: string;
  title: string;
  opr: number | null;
  path?: string;
  words?: number | null;
}) {
  const words = opts.words === undefined ? 800 : opts.words;
  return {
    rank: opts.rank,
    url: `https://${opts.domain}${opts.path ?? "/page"}`,
    title: opts.title,
    inferredResultIntent: "commercial" as const,
    pageStructure:
      words !== null
        ? {
            wordCount: words,
            h1Text: opts.title,
            h1Count: 1,
            h2Count: 4,
            hasCanonical: true,
            hasStructuredData: true,
            internalLinkCount: 20,
            externalLinkCount: 4,
          }
        : undefined,
    opr: {
      found: opts.opr !== null,
      openPageRank: opts.opr,
      globalRank:
        opts.opr !== null
          ? Math.max(1000, Math.round(1e9 / Math.pow(10, opts.opr)))
          : null,
      authorityWeightedReferringDomains:
        opts.opr !== null ? Math.round(opts.opr * 10) : null,
      authorityScope: "registered_domain" as const,
    },
  };
}

export function runNativeKdMathematicalAudit() {
  const baseItems = Array.from({ length: 10 }, (_, idx) =>
    makeAuditItem({
      rank: idx + 1,
      domain: `site${idx}.eg`,
      title: "تجهيز ملاعب",
      opr: 1.2,
    }),
  );
  const minItems = Array.from({ length: 10 }, (_, idx) =>
    makeAuditItem({
      rank: idx + 1,
      domain: `weak${idx}.eg`,
      title: "مقال عام",
      opr: 0,
      path: `/p/${idx}`,
      words: 0,
    }),
  ).map((i) => ({
    ...i,
    inferredResultIntent: "informational" as const,
    pageStructure: {
      wordCount: 0,
      h1Text: "مقال عام",
      h1Count: 0,
      h2Count: 0,
      hasCanonical: false,
      hasStructuredData: false,
      internalLinkCount: 0,
      externalLinkCount: 0,
    },
  }));
  const maxItems = Array.from({ length: 10 }, (_, idx) =>
    makeAuditItem({
      rank: idx + 1,
      domain: "dominant.com",
      title: "إنشاء ملاعب صناعية",
      opr: 10,
      path: "/",
      words: 3500,
    }),
  );
  const noFeatures = {
    hasAds: false,
    hasLocalPack: false,
    hasShopping: false,
    hasAiOverview: false,
    hasKnowledgeGraph: false,
    hasFeaturedSnippet: false,
  };
  const baseReq = {
    keyword: "إنشاء ملاعب صناعية",
    locationCode: 2818 as const,
    languageCode: "ar" as const,
    declaredIntent: "commercial" as const,
    serpObservedAt: "2026-12-08T19:00:00Z",
    oprAsOf: "2026-11-01",
    oprDerivedUseAuthorized: false,
  };

  const baseEval = evaluateStageANativeKdCandidates({
    ...baseReq,
    serperDeviceProvenance: "default_unverified_no_device_param",
    serpFeatures: noFeatures,
    items: baseItems,
  });
  const lowRange = evaluateStageANativeKdCandidates({
    ...baseReq,
    serperDeviceProvenance: "verified_desktop",
    serpFeatures: noFeatures,
    items: minItems,
  });
  const highRange = evaluateStageANativeKdCandidates({
    ...baseReq,
    serperDeviceProvenance: "verified_desktop",
    serpFeatures: {
      hasAds: true,
      hasLocalPack: true,
      hasShopping: true,
      hasAiOverview: true,
      hasKnowledgeGraph: true,
      hasFeaturedSnippet: true,
    },
    items: maxItems,
  });
  const lowOpr09 = evaluateStageANativeKdCandidates({
    ...baseReq,
    serperDeviceProvenance: "verified_desktop",
    serpFeatures: noFeatures,
    items: Array.from({ length: 10 }, (_, idx) =>
      makeAuditItem({
        rank: idx + 1,
        domain: `l${idx}.eg`,
        title: "تجهيز ملاعب",
        opr: 0.09,
      }),
    ),
  });
  const rankTopStrong = evaluateStageANativeKdCandidates({
    ...baseReq,
    serperDeviceProvenance: "verified_desktop",
    serpFeatures: noFeatures,
    items: [
      makeAuditItem({
        rank: 1,
        domain: "s0.eg",
        title: "إنشاء ملاعب صناعية",
        opr: 5.0,
      }),
      ...baseItems.slice(1),
    ],
  });
  const rankBottomStrong = evaluateStageANativeKdCandidates({
    ...baseReq,
    serperDeviceProvenance: "verified_desktop",
    serpFeatures: noFeatures,
    items: [
      ...baseItems.slice(0, 9),
      makeAuditItem({
        rank: 10,
        domain: "s9.eg",
        title: "إنشاء ملاعب صناعية",
        opr: 5.0,
      }),
    ],
  });
  const missingHalf = evaluateStageANativeKdCandidates({
    ...baseReq,
    serperDeviceProvenance: "verified_desktop",
    serpFeatures: noFeatures,
    items: baseItems.map((it, idx) =>
      idx < 7
        ? {
            ...it,
            opr: {
              ...it.opr,
              found: false,
              openPageRank: null,
              globalRank: null,
              authorityWeightedReferringDomains: null,
            },
          }
        : it,
    ),
  });

  const sumA = round2(
    baseEval.candidateA.contributions.reduce((s, c) => s + c.weightedPoints, 0),
  );
  const sumB = round2(
    baseEval.candidateB.contributions.reduce((s, c) => s + c.weightedPoints, 0),
  );

  return {
    attainableRanges: {
      candidateA: {
        min: lowRange.candidateA.score,
        max: highRange.candidateA.score,
        artificiallyStretched: false,
      },
      candidateB: {
        min: lowRange.candidateB.score,
        max: highRange.candidateB.score,
        artificiallyStretched: false,
      },
    },
    checks: {
      monotonicityHighExceedsLow:
        (highRange.candidateA.score ?? 0) > (lowRange.candidateA.score ?? 0) &&
        (highRange.candidateB.score ?? 0) > (lowRange.candidateB.score ?? 0),
      rankPositionSensitivity:
        (rankTopStrong.candidateB.score ?? 0) >
          (rankBottomStrong.candidateB.score ?? 0) &&
        (rankTopStrong.candidateA.score ?? 0) >
          (rankBottomStrong.candidateA.score ?? 0),
      lowAuthorityFloorDifferentiation:
        (baseEval.candidateB.score ?? 0) > (lowOpr09.candidateB.score ?? 0),
      missingOprAbstainsCleanly:
        missingHalf.candidateB.abstained &&
        missingHalf.candidateB.score === null &&
        !missingHalf.candidateA.abstained,
      arabicMorphologyMatchWorks:
        scoreArabicTitleAlignment(
          "إنشاء ملاعب صناعية",
          "شركة متخصصة في انشاء الملاعب الصناعيه بالرياض",
        ).alignment01 > 0.7,
      confidenceSeparatedFromDifficulty:
        baseEval.candidateA.evidenceConfidence01 <
        lowRange.candidateA.evidenceConfidence01,
      explainableAdditivity:
        Math.abs((baseEval.candidateA.score ?? 0) - sumA) <= 0.05 &&
        Math.abs((baseEval.candidateB.score ?? 0) - sumB) <= 0.05,
    },
  };
}
