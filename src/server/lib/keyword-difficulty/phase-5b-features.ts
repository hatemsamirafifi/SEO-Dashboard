/**
 * Phase 5B — Eight-Group Evidence Feature Extraction & Rank-Aggregation Profiler.
 *
 * Reuses `normalizeUrlEvidenceKey`, `extractConservativeRootDomain`, and Arabic-aware
 * normalization while strictly preserving deduplication, position provenance,
 * numeric 0 vs null, and non-substitution of domain strength for missing page ILR.
 */
import type { AuthorityScopeKind } from "@/server/lib/seranking/synthetic-url-authority-cache-schema";
import {
  summarizeDiversityIntentAndReliability,
  summarizeLinkAndWeakGroups,
} from "./phase-5b-feature-groups";
import {
  equalMean,
  quantile,
  rankDecayWeightedMean,
  round4,
  scaleLogPressure01,
} from "./phase-5b-math";
import { PHASE_5B_MIN_COVERAGE_PCT } from "./phase-5b-scoring-spec";
import {
  phase5bSyntheticEvaluationInputSchema,
  type Phase5bDeduplicatedCompetitor,
  type Phase5bFeatureExtractionReport,
  type Phase5bRankAggregationProfileRow,
  type Phase5bSerpCompetitorInput,
  type Phase5bSyntheticEvaluationInput,
} from "./phase-5b-types";
import {
  extractConservativeRootDomain,
  normalizeUrlEvidenceKey,
} from "./url-normalizer";

const PAGE_SCALE_CAP = 100;

function resolveCompetitorScopeKind(
  item: Phase5bSerpCompetitorInput,
  urlKind: "specific_page_url" | "root_url",
): AuthorityScopeKind {
  const declared = item.authorityScopeKind;
  if (urlKind === "root_url") {
    if (
      declared === "domain_level_only" ||
      declared === "uncertain_or_mismatched_scope"
    ) {
      return declared;
    }
    return declared === "exact_verified_homepage_url" &&
      item.endpointSupportsHomepagePageScope === true
      ? "exact_verified_homepage_url"
      : "uncertain_or_mismatched_scope";
  }
  if (declared === undefined || declared === "exact_specific_page_url") {
    return "exact_specific_page_url";
  }
  if (
    declared === "domain_level_only" ||
    declared === "uncertain_or_mismatched_scope"
  ) {
    return declared;
  }
  return "uncertain_or_mismatched_scope";
}

function hasScopeVerifiedPageAccess(scopeKind: AuthorityScopeKind): boolean {
  return (
    scopeKind === "exact_specific_page_url" ||
    scopeKind === "exact_verified_homepage_url"
  );
}

function metricsConflict(
  existing: Phase5bDeduplicatedCompetitor,
  incoming: Phase5bSerpCompetitorInput,
  incomingScope: AuthorityScopeKind,
): boolean {
  if (existing.authorityScopeKind !== incomingScope) return true;
  if (
    existing.inlinkRank !== null &&
    incoming.inlinkRank !== null &&
    existing.inlinkRank !== incoming.inlinkRank
  ) {
    return true;
  }
  if (
    existing.domainInlinkRank !== null &&
    incoming.domainInlinkRank !== null &&
    existing.domainInlinkRank !== incoming.domainInlinkRank
  ) {
    return true;
  }
  if (
    existing.refDomains !== null &&
    incoming.refDomains !== null &&
    existing.refDomains !== incoming.refDomains
  ) {
    return true;
  }
  return false;
}

function computeSliceProfile(
  competitors: readonly Phase5bDeduplicatedCompetitor[],
  slice: "top3" | "top5" | "top10",
): Phase5bRankAggregationProfileRow {
  const maxRank = slice === "top3" ? 3 : slice === "top5" ? 5 : 10;
  const entries = competitors
    .filter(
      (c) =>
        c.bestRank <= maxRank &&
        c.hasVerifiedPageScope &&
        c.inlinkRank !== null,
    )
    .map((c) => ({
      rank: c.bestRank,
      value: scaleLogPressure01(c.inlinkRank!, PAGE_SCALE_CAP),
    }));
  if (entries.length === 0) {
    return {
      slice,
      equalMeanPressure01: null,
      rankDecayPressure01: null,
      robustPercentilePressure01: null,
      singleOutlierAmplificationDelta: null,
    };
  }
  const equalVal = equalMean(entries.map((e) => e.value)) ?? 0;
  const decayVal = rankDecayWeightedMean(entries) ?? 0;
  const vals = entries.map((e) => e.value);
  const med = quantile(vals, 0.5) ?? equalVal;
  const q75 = quantile(vals, 0.75) ?? med;
  const q25 = quantile(vals, 0.25) ?? med;
  const robustVal = 0.2 * q25 + 0.5 * med + 0.3 * q75;

  const spikeEntries = entries.map((entry, idx) =>
    idx === 0 ? { rank: entry.rank, value: 1 } : entry,
  );
  const spikeEqual = equalMean(spikeEntries.map((e) => e.value)) ?? equalVal;
  const spikeRobust =
    0.2 *
      (quantile(
        spikeEntries.map((e) => e.value),
        0.25,
      ) ?? med) +
    0.5 *
      (quantile(
        spikeEntries.map((e) => e.value),
        0.5,
      ) ?? med) +
    0.3 *
      (quantile(
        spikeEntries.map((e) => e.value),
        0.75,
      ) ?? med);
  return {
    slice,
    equalMeanPressure01: round4(equalVal),
    rankDecayPressure01: round4(decayVal),
    robustPercentilePressure01: round4(robustVal),
    singleOutlierAmplificationDelta: round4(
      Math.abs(spikeEqual - equalVal) - Math.abs(spikeRobust - robustVal),
    ),
  };
}

/** Deterministic rank-aggregation comparison across top3, top5, and top10 slices. */
export function buildRankAggregationComparison(
  competitors: readonly Phase5bDeduplicatedCompetitor[],
): Phase5bRankAggregationProfileRow[] {
  return [
    computeSliceProfile(competitors, "top3"),
    computeSliceProfile(competitors, "top5"),
    computeSliceProfile(competitors, "top10"),
  ];
}

/** Extracts all 8 normalized feature groups cleanly without double-counting duplicate URLs. */
export function extractPhase5bFeatures(
  rawInput: Phase5bSyntheticEvaluationInput,
): Phase5bFeatureExtractionReport {
  const input = phase5bSyntheticEvaluationInputSchema.parse(rawInput);
  const top10Sorted = [...input.items]
    .filter((item) => item.rank >= 1 && item.rank <= 10)
    .toSorted((a, b) => a.rank - b.rank);

  const byCanonical = new Map<string, Phase5bDeduplicatedCompetitor>();
  const conflictingSet = new Set<string>();
  let validUrlPositionCount = 0;
  let invalidOrMissingUrlCount = 0;
  let duplicateUrlPositionCount = 0;

  for (const item of top10Sorted) {
    const norm = normalizeUrlEvidenceKey(item.url);
    if (
      !norm.valid ||
      !norm.canonicalUrl ||
      norm.urlKind === "missing_or_invalid"
    ) {
      invalidOrMissingUrlCount += 1;
      continue;
    }
    validUrlPositionCount += 1;
    const scopeKind = resolveCompetitorScopeKind(item, norm.urlKind);
    const semanticsKnown =
      item.providerMetricSemanticsKnown ??
      input.providerMetricSemanticsKnown ??
      true;
    const existing = byCanonical.get(norm.canonicalUrl);
    if (existing) {
      duplicateUrlPositionCount += 1;
      existing.observedRanks.push(item.rank);
      if (metricsConflict(existing, item, scopeKind)) {
        existing.hasIdentityConflict = true;
        conflictingSet.add(norm.canonicalUrl);
      }
      continue;
    }
    const domain =
      norm.rootDomain ||
      (item.domain
        ? extractConservativeRootDomain(item.domain)
        : (norm.hostname ?? ""));
    byCanonical.set(norm.canonicalUrl, {
      canonicalUrl: norm.canonicalUrl,
      exactReturnedUrl: norm.exactReturnedUrl ?? norm.canonicalUrl,
      rootDomain: domain,
      hostname: norm.hostname ?? domain,
      urlKind: norm.urlKind,
      authorityScopeKind: scopeKind,
      hasVerifiedPageScope: hasScopeVerifiedPageAccess(scopeKind),
      bestRank: item.rank,
      observedRanks: [item.rank],
      title: item.title ?? null,
      contentType: item.contentType ?? null,
      inlinkRank: item.inlinkRank,
      domainInlinkRank: item.domainInlinkRank,
      refDomains: item.refDomains,
      metricMeasuredAtUtc:
        item.metricMeasuredAtUtc ?? input.authorityMeasuredAtUtc ?? null,
      providerMetricSemanticsKnown: semanticsKnown,
      hasIdentityConflict: false,
    });
  }

  const competitors = [...byCanonical.values()].toSorted(
    (a, b) => a.bestRank - b.bestRank,
  );
  const linkAndWeak = summarizeLinkAndWeakGroups(competitors);
  const diversityAndRel = summarizeDiversityIntentAndReliability({
    competitors,
    rawTop10Length: top10Sorted.length,
    validUrlPositionCount,
    conflictingUrlCount: conflictingSet.size,
    domainObservedCount: linkAndWeak.domainLevelLinkStrength.observedCount,
    refObservedCount: linkAndWeak.referringDomainDistribution.observedCount,
    keyword: input.keyword,
    queryIntent: input.queryIntent ?? "commercial",
    dominantContentTypes: input.dominantContentTypes ?? [],
    serpMeasuredAtUtc: input.serpMeasuredAtUtc,
    authorityMeasuredAtUtc: input.authorityMeasuredAtUtc,
    evaluationNowUtc: input.evaluationNowUtc,
    maxEvidenceAgeDays: input.maxEvidenceAgeDays,
    maxSerpToAuthoritySkewHours: input.maxSerpToAuthoritySkewHours,
    marketCompatible:
      input.expectedLocationCode === undefined ||
      input.expectedLocationCode === input.locationCode,
    deviceCompatible:
      input.expectedDevice === undefined ||
      input.expectedDevice === input.device,
  });

  return {
    keyword: input.keyword,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    device: input.device,
    rawTop10PositionCount: top10Sorted.length,
    validUrlPositionCount,
    invalidOrMissingUrlCount,
    duplicateUrlPositionCount,
    conflictingUrlIdentityCount: conflictingSet.size,
    conflictingUrls: [...conflictingSet],
    competitors,
    ...linkAndWeak,
    ...diversityAndRel,
  };
}

export { PHASE_5B_MIN_COVERAGE_PCT };
