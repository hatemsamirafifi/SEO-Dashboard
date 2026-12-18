/**
 * Phase 5B — Feature Group Extraction Helpers (Groups A–H).
 *
 * Splits the 8 candidate feature group summarizers cleanly from URL
 * deduplication and rank-aggregation profiling to keep complexity shallow.
 */
import { summarizeLinkAndWeakGroups } from "./phase-5b-link-groups";
import {
  clamp01,
  equalMean,
  round2,
  round4,
  scoreTitleQueryAlignment,
} from "./phase-5b-math";
import { PHASE_5B_MAX_EVIDENCE_AGE_DAYS } from "./phase-5b-scoring-spec";
import type {
  Phase5bDeduplicatedCompetitor,
  Phase5bFeatureExtractionReport,
  Phase5bQueryIntent,
} from "./phase-5b-types";

export { summarizeLinkAndWeakGroups };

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
