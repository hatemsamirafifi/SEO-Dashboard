/**
 * Phase 5C — Mathematical Scale Audit Across All Three Candidate KD Models.
 *
 * Audits theoretical infimum/supremum, practical provider-domain maxima,
 * log-normalization compression, domain-overhang ceiling effect (explaining why
 * `rank_aware_weak_adjusted_v1` has supremum `< 89` and `weighted_additive_v1`
 * `< 88`), weak-competitor threshold step jumps, coverage-gate discontinuities,
 * and Arabic title normalization sensitivity — without stretching scores or
 * fitting production weights.
 */
import { evaluatePhase5bCandidate } from "./phase-5b-candidates";
import { round2 } from "./phase-5b-math";
import type {
  Phase5bCandidateId,
  Phase5bSyntheticEvaluationInput,
} from "./phase-5b-types";

export type Phase5bScaleAuditReport = {
  auditedModels: Array<{
    candidateId: Phase5bCandidateId;
    advertisedRange: "[0, 100]";
    theoreticalSupremumUnlimitedInputs: number;
    practicalMaxAtProviderCap100IlrAnd10MRefs: number;
    observedMinAtAllZerosNoTitle: number;
    effectiveCompressionCeilingGapPoints: number;
    ceilingCauseExplanation: string;
  }>;
  discontinuities: {
    singleCompetitorWeakFlipDelta: Record<Phase5bCandidateId, number>;
    allCompetitorsWeakFlipDelta: Record<Phase5bCandidateId, number>;
    coverageThreshold79Vs80Behavior: {
      at70PctVerifiedPageCoverage: number | null;
      at80PctVerifiedPageCoverage: number | null;
    };
    arabicTitleNormalizationSensitivity: Record<
      Phase5bCandidateId,
      {
        zeroTitleOverlapKd: number | null;
        fullArabicVariantOverlapKd: number | null;
        deltaPoints: number;
      }
    >;
  };
  productionEngineC: {
    status: "inactive_blocked";
    activationAllowed: false;
    numericKd: null;
  };
};

function buildUniformSerp(params: {
  inlinkRank: number | null;
  domainInlinkRank: number;
  refDomains: number;
  keyword?: string;
  titleTemplate?: (rank: number) => string;
}): Phase5bSyntheticEvaluationInput {
  const kw = params.keyword ?? "شركات التسويق الرقمي";
  return {
    keyword: kw,
    locationCode: 2818,
    languageCode: "ar",
    device: "desktop",
    expectedLocationCode: 2818,
    expectedDevice: "desktop",
    queryIntent: "commercial",
    serpMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
    authorityMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
    evaluationNowUtc: "2026-12-07T16:00:00.000Z",
    items: Array.from({ length: 10 }, (_, idx) => ({
      rank: idx + 1,
      url: `https://audit-${idx + 1}.example/page-${idx + 1}`,
      domain: `audit-${idx + 1}.example`,
      title: params.titleTemplate
        ? params.titleTemplate(idx + 1)
        : `${kw} — ${idx + 1}`,
      contentType: "commercial",
      inlinkRank: params.inlinkRank,
      domainInlinkRank: params.domainInlinkRank,
      refDomains: params.refDomains,
      authorityScopeKind: "exact_specific_page_url" as const,
      metricMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
    })),
  };
}

/** Runs exact boundary fixtures to audit practical scale, saturation, and discontinuities. */
export function runPhase5bMathematicalScaleAudit(): Phase5bScaleAuditReport {
  const candidateIds: readonly Phase5bCandidateId[] = [
    "weighted_additive_v1",
    "quantile_pressure_v1",
    "rank_aware_weak_adjusted_v1",
  ];

  const allZeroInput = buildUniformSerp({
    inlinkRank: 0,
    domainInlinkRank: 0,
    refDomains: 0,
    titleTemplate: () => "Unmatched Miscellaneous Title",
  });
  // Make all 10 competitors weak vs non-weak at threshold boundary (`inlinkRank: 15 -> 16`):
  // NOTE: at 0/0/0, weakShare is 1.0 -> relief keeps clamped minimum at 0; use 16/26/4 for clean minimum vs zero.
  const practicalCapInput = buildUniformSerp({
    inlinkRank: 100,
    domainInlinkRank: 100,
    refDomains: 10_000_000,
  });

  const theoreticalSuprema: Record<
    Phase5bCandidateId,
    { sup: number; cause: string }
  > = {
    weighted_additive_v1: {
      sup: 88,
      cause:
        "Positive domain overhang weight 0.20 * (0.40 * domainP + 0.60 * max(0, domainP - pageP)) yields at most 0.20 * 0.40 = 8.0 pts when pageP == domainP -> 1.0; max limit = 45 + 8 + 25 + 10 = 88.0.",
    },
    quantile_pressure_v1: {
      sup: 100,
      cause:
        "Full direct quantile weights sum to 50 + 22 + 20 + 8 = 100.0; practical finite cap at ILR=100 / Dom=100 / Ref=10M reaches ~96.8 due to asymptotic tail (0.92 + 0.08 * log1p/log1p+logCap).",
    },
    rank_aware_weak_adjusted_v1: {
      sup: 89,
      cause:
        "Domain residual 0.45 * rankDomainP + 0.55 * max(0, rankDomainP - rankPageP) sacrifices 0.55 * 20 = 11.0 pts whenever pageP >= domainP; exact asymptotic supremum is 46 + 9 + 26 + 8 = 89.0 (practical <= ~86.6 at ILR=100, Dom=100, Ref=10M).",
    },
  };

  const auditedModels = candidateIds.map((candidateId) => {
    const minKd =
      evaluatePhase5bCandidate(allZeroInput, candidateId).experimentalKd ?? 0;
    const maxPracticalKd =
      evaluatePhase5bCandidate(practicalCapInput, candidateId).experimentalKd ??
      0;
    const meta = theoreticalSuprema[candidateId];
    return {
      candidateId,
      advertisedRange: "[0, 100]" as const,
      theoreticalSupremumUnlimitedInputs: meta.sup,
      practicalMaxAtProviderCap100IlrAnd10MRefs: maxPracticalKd,
      observedMinAtAllZerosNoTitle: minKd,
      effectiveCompressionCeilingGapPoints: round2(100 - maxPracticalKd),
      ceilingCauseExplanation: meta.cause,
    };
  });

  // Discontinuity check: single #1 competitor vs all 10 competitors flipping at ILR 15 -> 16.
  const baseAllWeak = buildUniformSerp({
    inlinkRank: 15,
    domainInlinkRank: 20,
    refDomains: 2,
  });
  const flipFirst = buildUniformSerp({
    inlinkRank: 15,
    domainInlinkRank: 20,
    refDomains: 2,
  });
  flipFirst.items[0] = { ...flipFirst.items[0], inlinkRank: 16 };
  const flipAll = buildUniformSerp({
    inlinkRank: 16,
    domainInlinkRank: 20,
    refDomains: 2,
  });

  const singleFlip: Record<Phase5bCandidateId, number> = {
    weighted_additive_v1: 0,
    quantile_pressure_v1: 0,
    rank_aware_weak_adjusted_v1: 0,
  };
  const allFlip: Record<Phase5bCandidateId, number> = {
    weighted_additive_v1: 0,
    quantile_pressure_v1: 0,
    rank_aware_weak_adjusted_v1: 0,
  };
  const arabicSensitivity: Phase5bScaleAuditReport["discontinuities"]["arabicTitleNormalizationSensitivity"] =
    {
      weighted_additive_v1: {
        zeroTitleOverlapKd: null,
        fullArabicVariantOverlapKd: null,
        deltaPoints: 0,
      },
      quantile_pressure_v1: {
        zeroTitleOverlapKd: null,
        fullArabicVariantOverlapKd: null,
        deltaPoints: 0,
      },
      rank_aware_weak_adjusted_v1: {
        zeroTitleOverlapKd: null,
        fullArabicVariantOverlapKd: null,
        deltaPoints: 0,
      },
    };

  const noTitleInput = buildUniformSerp({
    inlinkRank: 40,
    domainInlinkRank: 55,
    refDomains: 50,
    titleTemplate: () => "محتوى عام غير مطابق",
  });
  const arabicVariantInput = buildUniformSerp({
    inlinkRank: 40,
    domainInlinkRank: 55,
    refDomains: 50,
    // Inflected & hamza/taa-marbuta/ya variants matching "شركات التسويق الرقمي"
    titleTemplate: (r) => `شركه تسويق رقمى متقدمة ${r}`,
  });

  for (const cid of candidateIds) {
    const w0 = evaluatePhase5bCandidate(baseAllWeak, cid).experimentalKd ?? 0;
    const w1 = evaluatePhase5bCandidate(flipFirst, cid).experimentalKd ?? 0;
    const wAll = evaluatePhase5bCandidate(flipAll, cid).experimentalKd ?? 0;
    singleFlip[cid] = round2(w1 - w0);
    allFlip[cid] = round2(wAll - w0);

    const t0 = evaluatePhase5bCandidate(noTitleInput, cid).experimentalKd;
    const t1 = evaluatePhase5bCandidate(arabicVariantInput, cid).experimentalKd;
    arabicSensitivity[cid] = {
      zeroTitleOverlapKd: t0,
      fullArabicVariantOverlapKd: t1,
      deltaPoints: t0 !== null && t1 !== null ? round2(t1 - t0) : 0,
    };
  }

  // Missing-evidence boundary: 7/10 (70%) verified page ILR abstains -> 8/10 (80%) scores.
  const cov70 = buildUniformSerp({
    inlinkRank: 40,
    domainInlinkRank: 55,
    refDomains: 50,
  });
  cov70.items = cov70.items.map((item, idx) =>
    idx >= 7 ? { ...item, inlinkRank: null } : item,
  );
  const cov80 = buildUniformSerp({
    inlinkRank: 40,
    domainInlinkRank: 55,
    refDomains: 50,
  });
  cov80.items = cov80.items.map((item, idx) =>
    idx >= 8 ? { ...item, inlinkRank: null } : item,
  );

  return {
    auditedModels,
    discontinuities: {
      singleCompetitorWeakFlipDelta: singleFlip,
      allCompetitorsWeakFlipDelta: allFlip,
      coverageThreshold79Vs80Behavior: {
        at70PctVerifiedPageCoverage: evaluatePhase5bCandidate(
          cov70,
          "rank_aware_weak_adjusted_v1",
        ).experimentalKd,
        at80PctVerifiedPageCoverage: evaluatePhase5bCandidate(
          cov80,
          "rank_aware_weak_adjusted_v1",
        ).experimentalKd,
      },
      arabicTitleNormalizationSensitivity: arabicSensitivity,
    },
    productionEngineC: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
  };
}
