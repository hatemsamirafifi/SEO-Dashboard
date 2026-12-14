/**
 * Phase 5B — Feature Group Extraction Helpers (Groups A–H).
 *
 * Splits the 8 candidate feature group summarizers cleanly from URL
 * deduplication and rank-aggregation profiling to keep complexity shallow.
 */
import { PHASE_5B_MAX_EVIDENCE_AGE_DAYS } from "./phase-5b-scoring-spec";
import {
  clamp01,
  equalMean,
  quantile,
  rankDecayWeightedMean,
  round2,
  round4,
  scaleLogPressure01,
  scoreTitleQueryAlignment,
  winsorizedRankWeightedMean,
} from "./phase-5b-math";
import type {
  Phase5bDeduplicatedCompetitor,
  Phase5bFeatureExtractionReport,
  Phase5bQueryIntent,
  Phase5bWeakOpportunity,
} from "./phase-5b-types";

const PAGE_SCALE_CAP = 100;
const DOMAIN_SCALE_CAP = 100;
const REFDOMAINS_SCALE_CAP = 10_000;
const HIGH_AUTHORITY_DOMAIN_THRESHOLD = 60;
const WEAK_PAGE_INLINK_MAX = 15;
const WEAK_DOMAIN_INLINK_MAX = 25;
const WEAK_REFDOMAINS_MAX = 3;
const MS_PER_DAY = 86_400_000;

function parseAgeDays(
  timestampUtc: string | null,
  nowMs: number,
): number | null {
  if (!timestampUtc) return null;
  const parsed = Date.parse(timestampUtc);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, round2((nowMs - parsed) / MS_PER_DAY));
}

export function summarizeLinkAndWeakGroups(
  competitors: readonly Phase5bDeduplicatedCompetitor[],
): Pick<
  Phase5bFeatureExtractionReport,
  | "pageLevelLinkStrength"
  | "domainLevelLinkStrength"
  | "referringDomainDistribution"
  | "weakCompetitorEvidence"
> {
  const uniqueCount = competitors.length;

  // Group A: Page-level InLink Rank (strictly verified page scope; numeric 0 != null).
  const pageObs = competitors.filter(
    (c) => c.hasVerifiedPageScope && c.inlinkRank !== null,
  );
  const pageValues = pageObs.map((c) => c.inlinkRank!);
  const pageMed = quantile(pageValues, 0.5);
  const pageQ25 = quantile(pageValues, 0.25);
  const pageQ75 = quantile(pageValues, 0.75);
  const pageWeighted = rankDecayWeightedMean(
    pageObs.map((c) => ({ rank: c.bestRank, value: c.inlinkRank! })),
  );
  const pageWeightedPressure = rankDecayWeightedMean(
    pageObs.map((c) => ({
      rank: c.bestRank,
      value: scaleLogPressure01(c.inlinkRank!, PAGE_SCALE_CAP),
    })),
  );

  // Group B: Domain-level InLink Rank (never fills missing page ILR).
  const domainObs = competitors.filter((c) => c.domainInlinkRank !== null);
  const domainValues = domainObs.map((c) => c.domainInlinkRank!);
  const domainMed = quantile(domainValues, 0.5);
  const domainQ25 = quantile(domainValues, 0.25);
  const domainQ75 = quantile(domainValues, 0.75);
  const domainWeighted = rankDecayWeightedMean(
    domainObs.map((c) => ({ rank: c.bestRank, value: c.domainInlinkRank! })),
  );
  const domainGapValues = competitors
    .filter(
      (c) =>
        c.hasVerifiedPageScope &&
        c.inlinkRank !== null &&
        c.domainInlinkRank !== null,
    )
    .map((c) => c.domainInlinkRank! - c.inlinkRank!);
  const domainGapMed = quantile(domainGapValues, 0.5);
  const uniqueDomainBestStrength = new Map<string, number>();
  for (const comp of domainObs) {
    const prev = uniqueDomainBestStrength.get(comp.rootDomain);
    if (prev === undefined || comp.domainInlinkRank! > prev) {
      uniqueDomainBestStrength.set(comp.rootDomain, comp.domainInlinkRank!);
    }
  }
  const highAuthDomains = [...uniqueDomainBestStrength.values()].filter(
    (v) => v >= HIGH_AUTHORITY_DOMAIN_THRESHOLD,
  ).length;

  // Group C: Referring domains (verified page-level scope only; numeric 0 preserved separately).
  const refObs = competitors.filter(
    (c) => c.hasVerifiedPageScope && c.refDomains !== null,
  );
  const refValues = refObs.map((c) => c.refDomains!);
  const refLogs = refValues.map((v) => Math.log1p(v));
  const refQ25Log = quantile(refLogs, 0.25);
  const refQ75Log = quantile(refLogs, 0.75);
  const refMedLog = quantile(refLogs, 0.5);
  const refMed = quantile(refValues, 0.5);
  const refQ75 = quantile(refValues, 0.75);
  const refWinsorizedP = winsorizedRankWeightedMean(
    refObs.map((c) => ({ rank: c.bestRank, value: c.refDomains! })),
    150,
  );

  // Group D: Verified weak competitor opportunities (requires complete verified metrics).
  const weakEvaluated = competitors.filter(
    (c) =>
      c.hasVerifiedPageScope &&
      c.inlinkRank !== null &&
      c.domainInlinkRank !== null &&
      c.refDomains !== null,
  );
  const opportunities: Phase5bWeakOpportunity[] = [];
  for (const comp of weakEvaluated) {
    if (
      comp.inlinkRank! <= WEAK_PAGE_INLINK_MAX &&
      comp.domainInlinkRank! <= WEAK_DOMAIN_INLINK_MAX &&
      comp.refDomains! <= WEAK_REFDOMAINS_MAX
    ) {
      opportunities.push({
        canonicalUrl: comp.canonicalUrl,
        bestRank: comp.bestRank,
        inlinkRank: comp.inlinkRank!,
        domainInlinkRank: comp.domainInlinkRank!,
        refDomains: comp.refDomains!,
        reason: `Verified weak competitor at rank #${comp.bestRank} (ILR=${comp.inlinkRank}, DomainILR=${comp.domainInlinkRank}, RefDomains=${comp.refDomains})`,
      });
    }
  }
  const top5WeakEvalCount = weakEvaluated.filter((c) => c.bestRank <= 5).length;
  const top5WeakHits = opportunities.filter((opp) => opp.bestRank <= 5).length;

  return {
    pageLevelLinkStrength: {
      verifiedCount: pageObs.length,
      missingCount: competitors.filter(
        (c) => c.hasVerifiedPageScope && c.inlinkRank === null,
      ).length,
      numericZeroCount: pageValues.filter((v) => v === 0).length,
      median: pageMed !== null ? round2(pageMed) : null,
      q25: pageQ25 !== null ? round2(pageQ25) : null,
      q75: pageQ75 !== null ? round2(pageQ75) : null,
      strongest: pageValues.length > 0 ? Math.max(...pageValues) : null,
      weakest: pageValues.length > 0 ? Math.min(...pageValues) : null,
      rankWeightedMean: pageWeighted !== null ? round2(pageWeighted) : null,
      normalizedPressure01:
        pageMed !== null
          ? round4(scaleLogPressure01(pageMed, PAGE_SCALE_CAP))
          : null,
      rankWeightedPressure01:
        pageWeightedPressure !== null ? round4(pageWeightedPressure) : null,
    },
    domainLevelLinkStrength: {
      observedCount: domainObs.length,
      missingCount: uniqueCount - domainObs.length,
      numericZeroCount: domainValues.filter((v) => v === 0).length,
      median: domainMed !== null ? round2(domainMed) : null,
      q25: domainQ25 !== null ? round2(domainQ25) : null,
      q75: domainQ75 !== null ? round2(domainQ75) : null,
      highAuthorityDomainShare:
        uniqueDomainBestStrength.size > 0
          ? round4(highAuthDomains / uniqueDomainBestStrength.size)
          : null,
      medianPageVsDomainGap:
        domainGapMed !== null ? round2(domainGapMed) : null,
      rankWeightedMean: domainWeighted !== null ? round2(domainWeighted) : null,
      normalizedPressure01:
        domainMed !== null
          ? round4(scaleLogPressure01(domainMed, DOMAIN_SCALE_CAP))
          : null,
    },
    referringDomainDistribution: {
      observedCount: refObs.length,
      missingCount: competitors.filter(
        (c) => c.hasVerifiedPageScope && c.refDomains === null,
      ).length,
      verifiedZeroCount: refValues.filter((v) => v === 0).length,
      medianRaw: refMed !== null ? round2(refMed) : null,
      q75Raw: refQ75 !== null ? round2(refQ75) : null,
      medianLog1p: refMedLog !== null ? round4(refMedLog) : null,
      iqrLog1p:
        refQ75Log !== null && refQ25Log !== null
          ? round4(Math.max(0, refQ75Log - refQ25Log))
          : null,
      rankWeightedWinsorizedPressure01:
        refWinsorizedP !== null
          ? round4(scaleLogPressure01(refWinsorizedP, REFDOMAINS_SCALE_CAP))
          : null,
      normalizedPressure01:
        refMed !== null
          ? round4(scaleLogPressure01(refMed, REFDOMAINS_SCALE_CAP))
          : null,
    },
    weakCompetitorEvidence: {
      verifiedEvaluatedCount: weakEvaluated.length,
      weakCount: opportunities.length,
      weakShare:
        weakEvaluated.length > 0
          ? round4(opportunities.length / weakEvaluated.length)
          : null,
      top5WeakShare:
        top5WeakEvalCount > 0 ? round4(top5WeakHits / top5WeakEvalCount) : null,
      opportunities,
      normalizedRelief01:
        weakEvaluated.length > 0
          ? round4(opportunities.length / weakEvaluated.length)
          : null,
    },
  };
}

export function summarizeDiversityIntentAndReliability(params: {
  competitors: readonly Phase5bDeduplicatedCompetitor[];
  rawTop10Length: number;
  validUrlPositionCount: number;
  conflictingUrlCount: number;
  domainObservedCount: number;
  refObservedCount: number;
  keyword: string;
  queryIntent: Phase5bQueryIntent;
  dominantContentTypes: readonly string[];
  serpMeasuredAtUtc: string | null;
  authorityMeasuredAtUtc: string | null;
  evaluationNowUtc?: string;
  maxEvidenceAgeDays?: number;
  maxSerpToAuthoritySkewHours?: number;
  marketCompatible: boolean;
  deviceCompatible: boolean;
}): Pick<
  Phase5bFeatureExtractionReport,
  | "domainDiversity"
  | "searchIntentAlignment"
  | "titleRelevance"
  | "evidenceFreshnessAndCoverage"
> {
  const { competitors } = params;
  const uniqueCount = competitors.length;

  // Group E: Domain diversity (strictly non-monotonic descriptive).
  const domainRankOccurrences = new Map<string, number>();
  for (const comp of competitors) {
    domainRankOccurrences.set(
      comp.rootDomain,
      (domainRankOccurrences.get(comp.rootDomain) ?? 0) +
        comp.observedRanks.length,
    );
  }
  const domainCounts = [...domainRankOccurrences.values()];
  const repeatedDomains = domainCounts.filter((cnt) => cnt > 1).length;
  const maxSingleDomainOccurrences =
    domainCounts.length > 0 ? Math.max(...domainCounts) : 0;

  // Group F: Search intent alignment (strictly non-monotonic descriptive).
  const contentTyped = competitors.filter((c) => Boolean(c.contentType));
  const dominantSet = new Set(
    params.dominantContentTypes.map((s) => s.trim().toLowerCase()),
  );
  const alignedContentCount =
    dominantSet.size > 0
      ? contentTyped.filter((c) =>
          dominantSet.has(c.contentType!.trim().toLowerCase()),
        ).length
      : contentTyped.filter((c) =>
          c.contentType!.trim().toLowerCase().includes(params.queryIntent),
        ).length;

  // Group G: Arabic-aware title relevance.
  const titled = competitors.filter((c) =>
    Boolean(c.title && c.title.trim().length > 0),
  );
  const titleScores = titled.map((c) =>
    scoreTitleQueryAlignment(params.keyword, c.title),
  );
  const meanOverlap = equalMean(titleScores.map((s) => s.tokenOverlapRatio));

  // Group H: Freshness, coverage, skew, root scope & compatibility.
  const nowMs = params.evaluationNowUtc
    ? Date.parse(params.evaluationNowUtc)
    : Date.now();
  const serpAgeDays = parseAgeDays(params.serpMeasuredAtUtc, nowMs);
  const authorityAges = competitors
    .map((c) => parseAgeDays(c.metricMeasuredAtUtc, nowMs))
    .filter((v): v is number => v !== null);
  const fallbackAuthorityAge = parseAgeDays(
    params.authorityMeasuredAtUtc,
    nowMs,
  );
  const allAuthorityAges =
    fallbackAuthorityAge !== null
      ? [...authorityAges, fallbackAuthorityAge]
      : authorityAges;
  const oldestAuthorityAgeDays =
    allAuthorityAges.length > 0 ? Math.max(...allAuthorityAges) : null;
  const skewHours =
    serpAgeDays !== null && oldestAuthorityAgeDays !== null
      ? round2(Math.abs(oldestAuthorityAgeDays - serpAgeDays) * 24)
      : null;

  const verifiedPageUrls = competitors.filter(
    (c) =>
      c.hasVerifiedPageScope && c.inlinkRank !== null && c.refDomains !== null,
  ).length;
  const attestedHomepageUrlCount = competitors.filter(
    (c) => c.authorityScopeKind === "exact_verified_homepage_url",
  ).length;
  const domainLevelOnlyUrlCount = competitors.filter(
    (c) => c.authorityScopeKind === "domain_level_only",
  ).length;
  const uncertainRootUrlCount = competitors.filter(
    (c) =>
      c.urlKind === "root_url" &&
      c.authorityScopeKind === "uncertain_or_mismatched_scope",
  ).length;

  const verifiedPageAuthorityCoveragePct =
    uniqueCount > 0 ? round2((verifiedPageUrls / uniqueCount) * 100) : 0;
  const missingMetricSlotsCount = competitors.reduce(
    (sum, comp) =>
      sum +
      (comp.inlinkRank === null ? 1 : 0) +
      (comp.domainInlinkRank === null ? 1 : 0) +
      (comp.refDomains === null ? 1 : 0),
    0,
  );
  const unknownSemanticsCount = competitors.filter(
    (c) => !c.providerMetricSemanticsKnown,
  ).length;

  const maxAgeDays =
    params.maxEvidenceAgeDays ?? PHASE_5B_MAX_EVIDENCE_AGE_DAYS;
  const freshnessFactor =
    oldestAuthorityAgeDays === null || serpAgeDays === null
      ? 0
      : clamp01(
          1 -
            Math.max(
              0,
              Math.max(oldestAuthorityAgeDays, serpAgeDays) / (maxAgeDays * 2),
            ),
        );
  const coverageFactor = clamp01(verifiedPageAuthorityCoveragePct / 100);
  const skewFactor =
    skewHours === null
      ? 0
      : skewHours <= (params.maxSerpToAuthoritySkewHours ?? 24)
        ? 1
        : clamp01(1 - (skewHours - 24) / 168);
  const integrityPenalty =
    uncertainRootUrlCount === 0 &&
    params.conflictingUrlCount === 0 &&
    params.marketCompatible &&
    params.deviceCompatible &&
    unknownSemanticsCount === 0
      ? 1
      : 0.25;

  return {
    domainDiversity: {
      uniqueDomainCount: domainRankOccurrences.size,
      repeatedDomainCount: repeatedDomains,
      repeatedDomainShare:
        domainRankOccurrences.size > 0
          ? round4(repeatedDomains / domainRankOccurrences.size)
          : null,
      maxSingleDomainShare:
        params.validUrlPositionCount > 0
          ? round4(maxSingleDomainOccurrences / params.validUrlPositionCount)
          : null,
      urlDiversityRatio:
        params.rawTop10Length > 0
          ? round4(uniqueCount / params.rawTop10Length)
          : null,
      directionalAssumption: "non_monotonic_descriptive",
      normalizedDescriptor01:
        params.rawTop10Length > 0
          ? round4(domainRankOccurrences.size / params.rawTop10Length)
          : null,
    },
    searchIntentAlignment: {
      queryIntent: params.queryIntent,
      evaluatedContentTypeCount: contentTyped.length,
      dominantContentTypeMatchShare:
        contentTyped.length > 0
          ? round4(alignedContentCount / contentTyped.length)
          : null,
      directionalAssumption: "non_monotonic_descriptive",
      normalizedDescriptor01:
        contentTyped.length > 0
          ? round4(alignedContentCount / contentTyped.length)
          : null,
    },
    titleRelevance: {
      evaluatedTitleCount: titled.length,
      exactMatchCount: titleScores.filter((s) => s.exactMatch).length,
      fullTokenCoverageCount: titleScores.filter((s) => s.fullTokenCoverage)
        .length,
      meanTokenOverlapRatio: meanOverlap !== null ? round4(meanOverlap) : null,
      semanticProxy01: meanOverlap !== null ? round4(meanOverlap) : null,
      exactMatchAloneInsufficient: true,
    },
    evidenceFreshnessAndCoverage: {
      organicPositionCoveragePct: round2(
        (params.validUrlPositionCount / 10) * 100,
      ),
      verifiedPageAuthorityCoveragePct,
      domainMetricCoveragePct:
        uniqueCount > 0
          ? round2((params.domainObservedCount / uniqueCount) * 100)
          : 0,
      refdomainsMetricCoveragePct:
        uniqueCount > 0
          ? round2((params.refObservedCount / uniqueCount) * 100)
          : 0,
      missingMetricSlotsCount,
      serpAgeDays,
      oldestAuthorityAgeDays,
      serpToAuthoritySkewHours: skewHours,
      uncertainRootUrlCount,
      domainLevelOnlyUrlCount,
      attestedHomepageUrlCount,
      marketCompatible: params.marketCompatible,
      deviceCompatible: params.deviceCompatible,
      unknownSemanticsCount,
      reliabilityScore01: round4(
        clamp01(
          (0.45 * coverageFactor + 0.35 * freshnessFactor + 0.2 * skewFactor) *
            integrityPenalty,
        ),
      ),
    },
  };
}
