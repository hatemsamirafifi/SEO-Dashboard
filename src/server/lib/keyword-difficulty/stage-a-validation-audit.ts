/**
 * Longitudinal evaluation protocol and mathematical audit harness for Stage A
 * Native KD (`stage-a-validation-harness.ts`).
 */
import { round2 } from "./phase-5b-math";
import {
  evaluateStageANativeKdCandidates,
  scoreArabicTitleAlignment,
} from "./stage-a-native-kd-models";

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
