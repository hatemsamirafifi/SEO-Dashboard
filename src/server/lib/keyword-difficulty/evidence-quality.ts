/* eslint-disable eslint/max-lines -- deterministic evidence-quality gate with the five separated Phase 4A dimensions */
import { normalizeUrlEvidenceKey, type SerpUrlKind } from "./url-normalizer";

export type EvidenceCoverageCategory = "high" | "partial" | "insufficient";

/**
 * Authority scope of one organic SERP row's link metrics (Phase 2C Part 2).
 * `verified_url_level` requires a genuinely URL-specific returned location
 * (never the host root); host-root URLs are `domain_or_uncertain_scope`
 * because their PA/DA/LPS describe the domain (or unknown scope), not a
 * verified ranking product page.
 */
export type SerpUrlAuthorityScope =
  | "verified_url_level"
  | "domain_or_uncertain_scope"
  | "unavailable";

export type SerpUrlEvidenceRow = {
  /** Original organic rank — rows are never reordered or dropped for dedup visibility. */
  rank: number;
  exactReturnedUrl: string | null;
  canonicalUrl: string | null;
  domain: string | null;
  urlKind: SerpUrlKind;
  isDuplicateReturnedUrl: boolean;
  firstSeenRank: number | null;
  authorityScope: SerpUrlAuthorityScope;
  hasAuthorityMetrics: boolean;
  hasLps: boolean;
  hasRefDomains: boolean;
};

export type OrganicItemMetricTimestamps = {
  mozTs?: number | null;
  majesticTs?: number | null;
  rankTs?: number | null;
  fbTs?: number | null;
};

export type OrganicSerpObservationInput = {
  rank: number;
  resultType?: string | null;
  url?: string | null;
  domain?: string | null;
  title?: string | null;
  description?: string | null;
  da?: number | null;
  pa?: number | null;
  cf?: number | null;
  tf?: number | null;
  lps?: number | null;
  ev?: number | null;
  links?: number | null;
  refDomains?: number | null;
  /**
   * Independent per-item provider metric timestamps (Unix seconds or ms).
   * Evaluated SEPARATELY from `providerMeasuredAt` / `serpCreatedAt` so the
   * freshness of each metric source (Moz, Majestic, rank, Facebook) is never
   * conflated with the SERP snapshot creation date (Phase 4A).
   */
  metricTimestamps?: OrganicItemMetricTimestamps | null;
};

// ---------------------------------------------------------------------------
// Separated evidence dimensions (Phase 4A)
//
// Generic `coverageCategory` NEVER collapses these into one number again:
// SERP row completeness, authority-metric completeness, verified page-level
// authority coverage, per-source metric timestamp freshness, and independent
// KD model suitability are reported (and gated) explicitly apart so 40%
// verified page-level evidence can never masquerade as "high" coverage.
// ---------------------------------------------------------------------------

/** Separated dimension 1: raw SERP row completeness (no authority semantics). */
export type SerpCompletenessStatus = "complete" | "partial" | "insufficient";

export type SerpCompletenessDimension = {
  status: SerpCompletenessStatus;
  organicResultCount: number;
  validUrlCount: number;
  invalidOrMissingUrlCount: number;
  uniqueOrganicUrlCount: number;
  duplicateUrlCount: number;
};

/** Separated dimension 2: per-URL authority metric completeness. */
export type AuthorityMetricCompletenessDimension = {
  status: SerpCompletenessStatus;
  uniqueOrganicUrlCount: number;
  urlAuthorityCoverageCount: number;
  lpsCoverageCount: number;
  refDomainsCoverageCount: number;
};

/**
 * Separated dimension 3: VERIFIED specific-page authority coverage. Host-root
 * URLs (`rootUrlCount`) carry only domain-level / uncertain-scope metrics and
 * can never raise this beyond their share: 4 of 10 verified URLs (40%) is
 * `"partial"`, NEVER `"high"`.
 */
export type VerifiedPageAuthorityCoverageDimension = {
  status: "high" | "partial" | "insufficient";
  specificPageUrlCount: number;
  verifiedUrlLevelAuthorityCount: number;
  rootUrlCount: number;
  domainOrUncertainScopeAuthorityCount: number;
  verifiedUrlRatio: number | null;
  verifiedUrlPercent: number | null;
};

export type MetricFreshnessStatus = "fresh" | "mixed" | "stale" | "unknown";

/**
 * Freshness of one independent metric source (Moz / Majestic / rank / fb) on
 * the organic rows, evaluated against its own timestamps — independent of the
 * SERP snapshot dates. `observedCount + missingCount === organicResultCount`
 * for the organic rows; `0` observed → `"unknown"`.
 */
export type MetricSourceFreshness = {
  observedCount: number;
  missingCount: number;
  /** Raw timestamp value as observed (seconds stay seconds, ms stay ms). */
  oldestTimestamp: number | null;
  newestTimestamp: number | null;
  oldestAgeDays: number | null;
  newestAgeDays: number | null;
  staleCount: number;
  status: MetricFreshnessStatus;
};

/** Separated dimension 4: per-source metric timestamp freshness. */
export type IndividualMetricFreshnessDimension = {
  status: MetricFreshnessStatus;
  maxFreshDays: number;
  /** Age of the SERP measurement (`providerMeasuredAt ?? fetchedAt`). */
  serpMeasurementAgeDays: number | null;
  sources: {
    moz: MetricSourceFreshness;
    majestic: MetricSourceFreshness;
    rank: MetricSourceFreshness;
    fb: MetricSourceFreshness;
  };
};

/**
 * Separated dimension 5: explicit KD model suitability label derived ONLY from
 * the four separated evidence dimensions. `suitableForNumericKd` is
 * unconditionally `false`: Engine C stays `inactive_blocked` with
 * `numericKd: null` until an independent authority source, licensing rights,
 * and independent validation exist — this label is an evidence-readiness
 * verdict, never an activation permission.
 */
export type IndependentKdModelSuitabilityDimension = {
  status: "suitable_candidate" | "limited_candidate" | "unsuitable";
  /** Unconditionally false — Engine C remains inactive_blocked. */
  suitableForNumericKd: false;
  reasons: string[];
};

export type SerpEvidenceQualityReport = {
  organicResultCount: number;
  nonOrganicFilteredCount: number;
  validUrlCount: number;
  invalidOrMissingUrlCount: number;
  uniqueOrganicUrlCount: number;
  duplicateUrlCount: number;
  uniqueDomainCount: number;
  urlAuthorityCoverageCount: number;
  lpsCoverageCount: number;
  refDomainsCoverageCount: number;
  metricFreshness: "fresh" | "stale" | "unknown";
  providerMeasurementAgeDays: number | null;
  scopeCompatible: boolean;
  /**
   * Count of unique valid host-root URLs among the organic rows. Always
   * populated by `assessSerpEvidenceQuality`; optional in the type so static
   * hand-built snapshots (e.g. e2e fixtures) stay valid.
   */
  rootUrlCount?: number;
  /** Count of unique valid specific-page URLs among the organic rows. */
  specificPageUrlCount?: number;
  /** Unique specific-page URLs carrying verified URL-level authority metrics. */
  verifiedUrlLevelAuthorityCount?: number;
  /** Unique host-root URLs whose observed metrics are domain-level / uncertain scope. */
  domainOrUncertainScopeAuthorityCount?: number;
  /** Every organic row preserved in original order with its original rank. */
  urlEvidenceRows?: SerpUrlEvidenceRow[];
  /** Separated dimension 1: raw SERP row completeness. */
  serpCompleteness?: SerpCompletenessDimension;
  /** Separated dimension 2: authority-metric completeness per unique URL. */
  authorityMetricCompleteness?: AuthorityMetricCompletenessDimension;
  /** Separated dimension 3: verified specific-page authority coverage. */
  verifiedPageAuthorityCoverage?: VerifiedPageAuthorityCoverageDimension;
  /** Separated dimension 4: per-source metric timestamp freshness. */
  individualMetricFreshness?: IndividualMetricFreshnessDimension;
  /** Separated dimension 5: KD model suitability verdict (never an activation permission). */
  independentKdModelSuitability?: IndependentKdModelSuitabilityDimension;
  missingMetricReasons: string[];
  coverageCategory: EvidenceCoverageCategory;
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function splitOrganicItems(
  items: OrganicSerpObservationInput[],
  initialNonOrganicCount: number,
) {
  let nonOrganicFilteredCount = initialNonOrganicCount;
  const organicItems: OrganicSerpObservationInput[] = [];
  for (const item of items) {
    if (item.resultType && item.resultType.toUpperCase() !== "ORGANIC") {
      nonOrganicFilteredCount += 1;
    } else {
      organicItems.push(item);
    }
  }
  return { organicItems, nonOrganicFilteredCount };
}

function collectUrlCoverageStats(organicItems: OrganicSerpObservationInput[]) {
  const seenCanonicalUrls = new Set<string>();
  const uniqueDomains = new Set<string>();
  const urlEvidenceRows: SerpUrlEvidenceRow[] = [];
  const canonicalFirstSeenRank = new Map<string, number>();
  let validUrlCount = 0;
  let invalidOrMissingUrlCount = 0;
  let duplicateUrlCount = 0;

  // Deduplicate authority counts by canonical URL so duplicate root URLs
  // (e.g. grassegypt.com appearing twice on the SERP) are not double-counted.
  const urlMetricsByCanonical = new Map<
    string,
    {
      hasAuthority: boolean;
      hasLps: boolean;
      hasRefDomains: boolean;
      hasAnySignal: boolean;
      urlKind: SerpUrlKind;
    }
  >();

  for (const item of organicItems) {
    const norm = normalizeUrlEvidenceKey(item.url);
    const effectiveDomain =
      norm.rootDomain || item.domain?.trim().toLowerCase() || "";
    if (effectiveDomain) uniqueDomains.add(effectiveDomain);

    const hasAuthorityMetrics =
      isFiniteNumber(item.pa) && isFiniteNumber(item.da);
    const hasLps = isFiniteNumber(item.lps);
    const hasRefDomains = isFiniteNumber(item.refDomains);

    if (!norm.valid || !norm.canonicalUrl) {
      invalidOrMissingUrlCount += 1;
      urlEvidenceRows.push({
        rank: item.rank,
        exactReturnedUrl: norm.exactReturnedUrl,
        canonicalUrl: null,
        domain: effectiveDomain || null,
        urlKind: "missing_or_invalid",
        isDuplicateReturnedUrl: false,
        firstSeenRank: null,
        authorityScope: "unavailable",
        hasAuthorityMetrics,
        hasLps,
        hasRefDomains,
      });
      continue;
    }

    validUrlCount += 1;
    const firstSeenRank = canonicalFirstSeenRank.get(norm.canonicalUrl) ?? null;
    const isDuplicateReturnedUrl = firstSeenRank !== null;
    if (!isDuplicateReturnedUrl) {
      canonicalFirstSeenRank.set(norm.canonicalUrl, item.rank);
      seenCanonicalUrls.add(norm.canonicalUrl);
    } else {
      duplicateUrlCount += 1;
    }

    urlEvidenceRows.push({
      rank: item.rank,
      exactReturnedUrl: norm.exactReturnedUrl,
      canonicalUrl: norm.canonicalUrl,
      domain: effectiveDomain || null,
      urlKind: norm.urlKind,
      isDuplicateReturnedUrl,
      firstSeenRank,
      authorityScope: "unavailable",
      hasAuthorityMetrics,
      hasLps,
      hasRefDomains,
    });

    const prev = urlMetricsByCanonical.get(norm.canonicalUrl);
    urlMetricsByCanonical.set(norm.canonicalUrl, {
      hasAuthority: Boolean(prev?.hasAuthority || hasAuthorityMetrics),
      hasLps: Boolean(prev?.hasLps || hasLps),
      hasRefDomains: Boolean(prev?.hasRefDomains || hasRefDomains),
      hasAnySignal: Boolean(
        prev?.hasAnySignal || hasAuthorityMetrics || hasLps || hasRefDomains,
      ),
      // Classification is fixed per canonical URL; duplicates share it.
      urlKind: norm.urlKind,
    });
  }

  let urlAuthorityCoverageCount = 0;
  let lpsCoverageCount = 0;
  let refDomainsCoverageCount = 0;
  let rootUrlCount = 0;
  let specificPageUrlCount = 0;
  let verifiedUrlLevelAuthorityCount = 0;
  let domainOrUncertainScopeAuthorityCount = 0;
  for (const metrics of urlMetricsByCanonical.values()) {
    if (metrics.hasAuthority) urlAuthorityCoverageCount += 1;
    if (metrics.hasLps) lpsCoverageCount += 1;
    if (metrics.hasRefDomains) refDomainsCoverageCount += 1;
    if (metrics.urlKind === "root_url") {
      rootUrlCount += 1;
      if (metrics.hasAnySignal) {
        // Host-root URL authority is NEVER verified URL-level authority:
        // it describes the domain or an uncertain scope at best.
        domainOrUncertainScopeAuthorityCount += 1;
      }
    } else {
      specificPageUrlCount += 1;
      if (metrics.hasAnySignal) verifiedUrlLevelAuthorityCount += 1;
    }
  }

  // Fill authorityScope for the valid rows (invalid rows above stay "unavailable").
  for (const row of urlEvidenceRows) {
    if (!row.canonicalUrl) continue;
    const metrics = urlMetricsByCanonical.get(row.canonicalUrl);
    if (!metrics || !metrics.hasAnySignal) continue;
    row.authorityScope =
      metrics.urlKind === "root_url"
        ? "domain_or_uncertain_scope"
        : "verified_url_level";
  }

  return {
    uniqueOrganicUrlCount: seenCanonicalUrls.size,
    uniqueDomainCount: uniqueDomains.size,
    validUrlCount,
    invalidOrMissingUrlCount,
    duplicateUrlCount,
    urlAuthorityCoverageCount,
    lpsCoverageCount,
    refDomainsCoverageCount,
    rootUrlCount,
    specificPageUrlCount,
    verifiedUrlLevelAuthorityCount,
    domainOrUncertainScopeAuthorityCount,
    urlEvidenceRows,
  };
}

function measureEvidenceFreshness(
  timestampStr: string | null,
  isStale: boolean | undefined,
  nowMs: number,
  maxFreshDays: number,
): {
  metricFreshness: "fresh" | "stale" | "unknown";
  providerMeasurementAgeDays: number | null;
} {
  let providerMeasurementAgeDays: number | null = null;
  if (timestampStr) {
    const parsedMs = Date.parse(timestampStr);
    if (!Number.isNaN(parsedMs)) {
      providerMeasurementAgeDays = Math.max(
        0,
        Math.round(((nowMs - parsedMs) / 86_400_000) * 100) / 100,
      );
    }
  }
  if (isStale === true)
    return { metricFreshness: "stale", providerMeasurementAgeDays };
  if (providerMeasurementAgeDays !== null) {
    return {
      metricFreshness:
        providerMeasurementAgeDays <= maxFreshDays ? "fresh" : "stale",
      providerMeasurementAgeDays,
    };
  }
  return {
    metricFreshness: isStale === false ? "fresh" : "unknown",
    providerMeasurementAgeDays,
  };
}

const MS_PER_DAY = 86_400_000;

/**
 * Accepts either Unix seconds or Unix milliseconds: values below 1e12 are
 * unambiguously seconds (1e12 s would be year 33 658; 1e12 ms is Mar 2001),
 * larger values stay milliseconds. Metric freshness must behave identically
 * for both provider timestamp conventions.
 */
function normalizeTimestampToMs(timestamp: number): number {
  return Math.abs(timestamp) < 1e12 ? timestamp * 1000 : timestamp;
}

function collectSourceFreshness(
  sourceKey: MetricSourceKey,
  organicItems: OrganicSerpObservationInput[],
  nowMs: number,
  maxFreshDays: number,
): MetricSourceFreshness {
  const observed: Array<{ raw: number; ageMs: number }> = [];
  for (const item of organicItems) {
    const ts = item.metricTimestamps?.[sourceKey];
    if (!isFiniteNumber(ts)) continue;
    observed.push({ raw: ts, ageMs: nowMs - normalizeTimestampToMs(ts) });
  }
  const missingCount = organicItems.length - observed.length;
  if (observed.length === 0) {
    return {
      observedCount: 0,
      missingCount,
      oldestTimestamp: null,
      newestTimestamp: null,
      oldestAgeDays: null,
      newestAgeDays: null,
      staleCount: 0,
      status: "unknown",
    };
  }
  let oldest = observed[0];
  let newest = observed[0];
  let staleCount = 0;
  const maxFreshMs = maxFreshDays * MS_PER_DAY;
  for (const entry of observed) {
    if (entry.ageMs > oldest.ageMs) oldest = entry;
    if (entry.ageMs < newest.ageMs) newest = entry;
    if (entry.ageMs > maxFreshMs) staleCount += 1;
  }
  const ageDays = (ms: number) =>
    Math.max(0, Math.round((ms / MS_PER_DAY) * 100) / 100);
  const status: MetricFreshnessStatus =
    staleCount === observed.length
      ? "stale"
      : staleCount === 0
        ? "fresh"
        : "mixed";
  return {
    observedCount: observed.length,
    missingCount,
    oldestTimestamp: oldest.raw,
    newestTimestamp: newest.raw,
    oldestAgeDays: ageDays(oldest.ageMs),
    newestAgeDays: ageDays(newest.ageMs),
    staleCount,
    status,
  };
}

type MetricSourceKey = keyof OrganicItemMetricTimestamps;

function buildIndividualMetricFreshness(
  organicItems: OrganicSerpObservationInput[],
  nowMs: number,
  maxFreshDays: number,
  serpMeasurementAgeDays: number | null,
): IndividualMetricFreshnessDimension {
  const sources = {
    moz: collectSourceFreshness("mozTs", organicItems, nowMs, maxFreshDays),
    majestic: collectSourceFreshness(
      "majesticTs",
      organicItems,
      nowMs,
      maxFreshDays,
    ),
    rank: collectSourceFreshness("rankTs", organicItems, nowMs, maxFreshDays),
    fb: collectSourceFreshness("fbTs", organicItems, nowMs, maxFreshDays),
  };
  const statuses: MetricFreshnessStatus[] = [
    sources.moz.status,
    sources.majestic.status,
    sources.rank.status,
    sources.fb.status,
  ];
  // Rollup: unknown only when every source lacks timestamps; fresh only when
  // every source is independently fresh; stale only when every source is
  // stale; any other combination (including "some sources absent") is mixed
  // so absent metric sources can never be read as fresh evidence.
  const status: MetricFreshnessStatus = statuses.every((s) => s === "unknown")
    ? "unknown"
    : statuses.every((s) => s === "fresh")
      ? "fresh"
      : statuses.every((s) => s === "stale")
        ? "stale"
        : "mixed";
  return { status, maxFreshDays, serpMeasurementAgeDays, sources };
}

function buildSerpCompleteness(dimension: {
  scopeCompatible: boolean;
  organicResultCount: number;
  validUrlCount: number;
  invalidOrMissingUrlCount: number;
  uniqueOrganicUrlCount: number;
  duplicateUrlCount: number;
}): SerpCompletenessDimension {
  const {
    scopeCompatible,
    organicResultCount,
    validUrlCount,
    invalidOrMissingUrlCount,
    uniqueOrganicUrlCount,
    duplicateUrlCount,
  } = dimension;
  const status: SerpCompletenessStatus =
    scopeCompatible &&
    organicResultCount >= 8 &&
    invalidOrMissingUrlCount === 0 &&
    validUrlCount === organicResultCount
      ? "complete"
      : scopeCompatible && organicResultCount >= 5 && validUrlCount >= 5
        ? "partial"
        : "insufficient";
  return {
    status,
    organicResultCount,
    validUrlCount,
    invalidOrMissingUrlCount,
    uniqueOrganicUrlCount,
    duplicateUrlCount,
  };
}

function buildAuthorityMetricCompleteness(dimension: {
  uniqueOrganicUrlCount: number;
  urlAuthorityCoverageCount: number;
  lpsCoverageCount: number;
  refDomainsCoverageCount: number;
}): AuthorityMetricCompletenessDimension {
  const {
    uniqueOrganicUrlCount: u,
    urlAuthorityCoverageCount: a,
    lpsCoverageCount: l,
    refDomainsCoverageCount: r,
  } = dimension;
  // Numeric 0 is a populated measurement; null is missing. "Complete" only
  // when every unique URL carries all three metric families; "insufficient"
  // when all three cover zero URLs; anything else is "partial".
  const status: SerpCompletenessStatus =
    u > 0 && a === u && l === u && r === u
      ? "complete"
      : a === 0 && l === 0 && r === 0
        ? "insufficient"
        : "partial";
  return {
    status,
    uniqueOrganicUrlCount: u,
    urlAuthorityCoverageCount: a,
    lpsCoverageCount: l,
    refDomainsCoverageCount: r,
  };
}

function buildVerifiedPageAuthorityCoverage(dimension: {
  uniqueOrganicUrlCount: number;
  specificPageUrlCount: number;
  verifiedUrlLevelAuthorityCount: number;
  rootUrlCount: number;
  domainOrUncertainScopeAuthorityCount: number;
}): VerifiedPageAuthorityCoverageDimension {
  const u = dimension.uniqueOrganicUrlCount;
  const verified = dimension.verifiedUrlLevelAuthorityCount;
  const verifiedUrlRatio =
    u > 0 ? Math.round((verified / u) * 1000) / 1000 : null;
  const verifiedUrlPercent =
    u > 0 ? Math.round((verified / u) * 1000) / 10 : null;
  const status: "high" | "partial" | "insufficient" =
    u >= 8 &&
    verified >= 8 &&
    verifiedUrlRatio !== null &&
    verifiedUrlRatio >= 0.8
      ? "high"
      : verified >= 1 && verifiedUrlRatio !== null && verifiedUrlRatio >= 0.4
        ? "partial"
        : "insufficient";
  return {
    status,
    specificPageUrlCount: dimension.specificPageUrlCount,
    verifiedUrlLevelAuthorityCount: verified,
    rootUrlCount: dimension.rootUrlCount,
    domainOrUncertainScopeAuthorityCount:
      dimension.domainOrUncertainScopeAuthorityCount,
    verifiedUrlRatio,
    verifiedUrlPercent,
  };
}

function buildIndependentKdModelSuitability(dimension: {
  scopeCompatible: boolean;
  serpCompleteness: SerpCompletenessDimension;
  authorityMetricCompleteness: AuthorityMetricCompletenessDimension;
  verifiedPageAuthorityCoverage: VerifiedPageAuthorityCoverageDimension;
  individualMetricFreshness: IndividualMetricFreshnessDimension;
  metricFreshness: "fresh" | "stale" | "unknown";
}): IndependentKdModelSuitabilityDimension {
  const {
    serpCompleteness,
    authorityMetricCompleteness,
    verifiedPageAuthorityCoverage,
    individualMetricFreshness,
  } = dimension;
  const serpComplete = serpCompleteness.status === "complete";
  const authorityComplete = authorityMetricCompleteness.status === "complete";
  const verifiedHigh = verifiedPageAuthorityCoverage.status === "high";

  // suitable_candidate: every separated dimension complete/high AND both
  // freshness gates pass. This is an evidence-readiness label ONLY — it never
  // activates Engine C.
  if (
    dimension.scopeCompatible &&
    serpComplete &&
    authorityComplete &&
    verifiedHigh &&
    individualMetricFreshness.status !== "stale" &&
    dimension.metricFreshness === "fresh"
  ) {
    return {
      status: "suitable_candidate",
      suitableForNumericKd: false,
      reasons: [
        "All separated evidence dimensions pass: SERP completeness, authority-metric completeness, >=80% verified page-level authority coverage, and metric freshness (candidate label only — Engine C remains inactive_blocked).",
      ],
    };
  }

  // limited_candidate: usable SERP + authority evidence with at least partial
  // verified page-level coverage (e.g. KSA 10/10 SERP where only 4/10 URLs
  // are verified specific pages with root URLs carrying domain-level metrics).
  if (
    dimension.scopeCompatible &&
    serpCompleteness.status !== "insufficient" &&
    authorityMetricCompleteness.status !== "insufficient" &&
    verifiedPageAuthorityCoverage.status === "partial"
  ) {
    const reasons = [
      `Verified page-level authority coverage is partial: ${verifiedPageAuthorityCoverage.verifiedUrlLevelAuthorityCount}/${serpCompleteness.uniqueOrganicUrlCount} unique URL(s) (${verifiedPageAuthorityCoverage.verifiedUrlPercent ?? 0}%); suitable_candidate requires >=80% verified specific-page authority`,
    ];
    if (!serpComplete)
      reasons.push(
        `SERP completeness is ${serpCompleteness.status}, not complete`,
      );
    if (!authorityComplete)
      reasons.push(
        `Authority metric completeness is ${authorityMetricCompleteness.status}, not complete`,
      );
    if (individualMetricFreshness.status !== "fresh") {
      reasons.push(
        `Independent metric freshness is ${individualMetricFreshness.status}`,
      );
    }
    if (dimension.metricFreshness !== "fresh") {
      reasons.push(
        `SERP measurement freshness is ${dimension.metricFreshness}`,
      );
    }
    return {
      status: "limited_candidate",
      suitableForNumericKd: false,
      reasons,
    };
  }

  // unsuitable: enumerate every failing dimension in deterministic order.
  const reasons: string[] = [];
  if (!dimension.scopeCompatible)
    reasons.push("Market, language, or device scope mismatch");
  if (!serpComplete)
    reasons.push(
      `SERP completeness is ${serpCompleteness.status}, not complete`,
    );
  if (!authorityComplete)
    reasons.push(
      `Authority metric completeness is ${authorityMetricCompleteness.status}, not complete`,
    );
  if (!verifiedHigh) {
    reasons.push(
      verifiedPageAuthorityCoverage.status === "insufficient" &&
        verifiedPageAuthorityCoverage.verifiedUrlLevelAuthorityCount === 0
        ? "No verified specific-page authority evidence available"
        : `Verified page-level authority coverage is ${verifiedPageAuthorityCoverage.status}: ${verifiedPageAuthorityCoverage.verifiedUrlLevelAuthorityCount}/${serpCompleteness.uniqueOrganicUrlCount} unique URL(s) (${verifiedPageAuthorityCoverage.verifiedUrlPercent ?? 0}%)`,
    );
  }
  if (individualMetricFreshness.status !== "fresh") {
    reasons.push(
      `Independent metric freshness is ${individualMetricFreshness.status}`,
    );
  }
  if (dimension.metricFreshness !== "fresh") {
    reasons.push(`SERP measurement freshness is ${dimension.metricFreshness}`);
  }
  reasons.push(
    "Engine C remains inactive_blocked: no numeric KD is emitted from this evidence.",
  );
  return { status: "unsuitable", suitableForNumericKd: false, reasons };
}

function buildMissingEvidenceReasons(params: {
  scopeCompatible: boolean;
  organicResultCount: number;
  invalidOrMissingUrlCount: number;
  duplicateUrlCount: number;
  uniqueOrganicUrlCount: number;
  urlAuthorityCoverageCount: number;
  lpsCoverageCount: number;
  refDomainsCoverageCount: number;
  domainOrUncertainScopeAuthorityCount: number;
  metricFreshness: "fresh" | "stale" | "unknown";
  verifiedPageAuthorityCoverage: VerifiedPageAuthorityCoverageDimension;
  individualMetricFreshness: IndividualMetricFreshnessDimension;
}): string[] {
  const reasons: string[] = [];
  if (!params.scopeCompatible)
    reasons.push("Market, language, or device scope mismatch");
  if (params.organicResultCount === 0)
    reasons.push("No organic SERP results present");
  else if (params.organicResultCount < 8)
    reasons.push(
      `Only ${params.organicResultCount} organic results (fewer than 8)`,
    );
  if (params.invalidOrMissingUrlCount > 0)
    reasons.push(
      `${params.invalidOrMissingUrlCount} organic result(s) have missing or invalid URLs`,
    );
  if (params.duplicateUrlCount > 0)
    reasons.push(
      `${params.duplicateUrlCount} duplicate canonical URL(s) deduplicated`,
    );
  if (params.domainOrUncertainScopeAuthorityCount > 0) {
    reasons.push(
      `${params.domainOrUncertainScopeAuthorityCount} host-root URL(s) carry only domain-level or uncertain-scope authority, not verified specific-page authority`,
    );
  }

  const u = params.uniqueOrganicUrlCount;
  if (u > 0 && params.urlAuthorityCoverageCount < u)
    reasons.push(
      `URL authority (PA/DA) covers ${params.urlAuthorityCoverageCount}/${u} unique URLs`,
    );
  if (u > 0 && params.lpsCoverageCount < u)
    reasons.push(`URL LPS covers ${params.lpsCoverageCount}/${u} unique URLs`);
  if (u > 0 && params.refDomainsCoverageCount === 0)
    reasons.push("Referring Domains (RefDomains) unavailable for all URLs");
  else if (u > 0 && params.refDomainsCoverageCount < u)
    reasons.push(
      `Referring Domains cover ${params.refDomainsCoverageCount}/${u} unique URLs`,
    );

  // Phase 4A: explicit verified page-level coverage note. Whenever verified
  // specific-page authority falls short of "high", the generic coverage
  // category is capped below "high" and this note makes that explicit.
  const vpa = params.verifiedPageAuthorityCoverage;
  if (u > 0 && vpa.status !== "high") {
    reasons.push(
      `Verified page-level authority covers only ${vpa.verifiedUrlLevelAuthorityCount}/${u} unique URL(s) (${vpa.verifiedUrlPercent ?? 0}%): verified specific-page coverage is ${vpa.status}, so generic coverage is capped below "high"`,
    );
  }

  // Phase 4A: per-source staleness from item-level metric timestamps —
  // evaluated independently of `providerMeasuredAt` / `serpCreatedAt`.
  const freshness = params.individualMetricFreshness;
  const maxFreshDays = freshness.maxFreshDays;
  const sourceEntries: Array<[string, MetricSourceFreshness]> = [
    ["Moz", freshness.sources.moz],
    ["Majestic", freshness.sources.majestic],
    ["Rank", freshness.sources.rank],
    ["Facebook", freshness.sources.fb],
  ];
  for (const [label, source] of sourceEntries) {
    if (source.staleCount > 0) {
      reasons.push(
        `${label} metric timestamps are stale for ${source.staleCount}/${source.observedCount} observed URL(s) (older than ${maxFreshDays} days)`,
      );
    }
  }
  // Independent metric-source lag versus the SERP snapshot measurement: a
  // source may lag the SERP by many days even when both are individually
  // "fresh" by age. Recorded without conflating it with the SERP creation
  // date (staleCount is not required here).
  const serpAge = freshness.serpMeasurementAgeDays;
  if (serpAge !== null) {
    for (const [label, source] of sourceEntries) {
      if (source.oldestAgeDays !== null && source.oldestAgeDays - serpAge > 7) {
        reasons.push(
          `${label} metrics are independently ${Math.round((source.oldestAgeDays - serpAge) * 100) / 100} days older than the SERP snapshot (oldest ${source.oldestAgeDays}d vs SERP measurement ${serpAge}d)`,
        );
      }
    }
  }

  if (params.metricFreshness === "stale")
    reasons.push("Underlying SERP/link evidence is stale");
  else if (params.metricFreshness === "unknown")
    reasons.push("Measurement timestamp unknown");
  return reasons;
}

/**
 * Deterministic evidence quality gate (Section 11).
 * Coverage describes completeness of underlying evidence — never statistical model accuracy.
 */
export function assessSerpEvidenceQuality(input: {
  items: OrganicSerpObservationInput[];
  nonOrganicCount?: number;
  providerMeasuredAt?: string | null;
  fetchedAt?: string | null;
  isStale?: boolean;
  scopeCompatible?: boolean;
  now?: Date;
  maxFreshDays?: number;
}): SerpEvidenceQualityReport {
  const scopeCompatible = input.scopeCompatible ?? true;
  const { organicItems, nonOrganicFilteredCount } = splitOrganicItems(
    input.items,
    input.nonOrganicCount ?? 0,
  );
  const stats = collectUrlCoverageStats(organicItems);
  const { metricFreshness, providerMeasurementAgeDays } =
    measureEvidenceFreshness(
      input.providerMeasuredAt ?? input.fetchedAt ?? null,
      input.isStale,
      (input.now ?? new Date()).getTime(),
      input.maxFreshDays ?? 30,
    );

  const organicResultCount = organicItems.length;
  const serpCompleteness = buildSerpCompleteness({
    scopeCompatible,
    organicResultCount,
    validUrlCount: stats.validUrlCount,
    invalidOrMissingUrlCount: stats.invalidOrMissingUrlCount,
    uniqueOrganicUrlCount: stats.uniqueOrganicUrlCount,
    duplicateUrlCount: stats.duplicateUrlCount,
  });
  const authorityMetricCompleteness = buildAuthorityMetricCompleteness({
    uniqueOrganicUrlCount: stats.uniqueOrganicUrlCount,
    urlAuthorityCoverageCount: stats.urlAuthorityCoverageCount,
    lpsCoverageCount: stats.lpsCoverageCount,
    refDomainsCoverageCount: stats.refDomainsCoverageCount,
  });
  const verifiedPageAuthorityCoverage = buildVerifiedPageAuthorityCoverage({
    uniqueOrganicUrlCount: stats.uniqueOrganicUrlCount,
    specificPageUrlCount: stats.specificPageUrlCount,
    verifiedUrlLevelAuthorityCount: stats.verifiedUrlLevelAuthorityCount,
    rootUrlCount: stats.rootUrlCount,
    domainOrUncertainScopeAuthorityCount:
      stats.domainOrUncertainScopeAuthorityCount,
  });
  const individualMetricFreshness = buildIndividualMetricFreshness(
    organicItems,
    (input.now ?? new Date()).getTime(),
    input.maxFreshDays ?? 30,
    providerMeasurementAgeDays,
  );
  const missingMetricReasons = buildMissingEvidenceReasons({
    scopeCompatible,
    organicResultCount,
    invalidOrMissingUrlCount: stats.invalidOrMissingUrlCount,
    duplicateUrlCount: stats.duplicateUrlCount,
    uniqueOrganicUrlCount: stats.uniqueOrganicUrlCount,
    urlAuthorityCoverageCount: stats.urlAuthorityCoverageCount,
    lpsCoverageCount: stats.lpsCoverageCount,
    refDomainsCoverageCount: stats.refDomainsCoverageCount,
    domainOrUncertainScopeAuthorityCount:
      stats.domainOrUncertainScopeAuthorityCount,
    metricFreshness,
    verifiedPageAuthorityCoverage,
    individualMetricFreshness,
  });

  // A SERP with missing/invalid URLs (e.g. 10 items, 9 valid URLs) NEVER achieves "high" coverage.
  let coverageCategory: EvidenceCoverageCategory = "insufficient";
  // Phase 4A: "complete" is now an intersection of the separated dimensions
  // rather than one opaque aggregate, so partial verified page-level evidence
  // (e.g. 4/10 = 40% specific-page authority) can never yield "high".
  const allUrlsComplete =
    scopeCompatible &&
    serpCompleteness.status === "complete" &&
    authorityMetricCompleteness.status === "complete" &&
    metricFreshness === "fresh";

  if (
    allUrlsComplete &&
    verifiedPageAuthorityCoverage.status === "high" &&
    individualMetricFreshness.status !== "stale"
  ) {
    coverageCategory = "high";
  } else if (
    scopeCompatible &&
    organicResultCount >= 5 &&
    stats.validUrlCount >= 5 &&
    (stats.urlAuthorityCoverageCount >= 5 ||
      stats.lpsCoverageCount >= 5 ||
      stats.validUrlCount >= 7)
  ) {
    coverageCategory = "partial";
  }

  const independentKdModelSuitability = buildIndependentKdModelSuitability({
    scopeCompatible,
    serpCompleteness,
    authorityMetricCompleteness,
    verifiedPageAuthorityCoverage,
    individualMetricFreshness,
    metricFreshness,
  });

  return {
    organicResultCount,
    nonOrganicFilteredCount,
    validUrlCount: stats.validUrlCount,
    invalidOrMissingUrlCount: stats.invalidOrMissingUrlCount,
    uniqueOrganicUrlCount: stats.uniqueOrganicUrlCount,
    duplicateUrlCount: stats.duplicateUrlCount,
    uniqueDomainCount: stats.uniqueDomainCount,
    urlAuthorityCoverageCount: stats.urlAuthorityCoverageCount,
    lpsCoverageCount: stats.lpsCoverageCount,
    refDomainsCoverageCount: stats.refDomainsCoverageCount,
    metricFreshness,
    providerMeasurementAgeDays,
    scopeCompatible,
    rootUrlCount: stats.rootUrlCount,
    specificPageUrlCount: stats.specificPageUrlCount,
    verifiedUrlLevelAuthorityCount: stats.verifiedUrlLevelAuthorityCount,
    domainOrUncertainScopeAuthorityCount:
      stats.domainOrUncertainScopeAuthorityCount,
    urlEvidenceRows: stats.urlEvidenceRows,
    serpCompleteness,
    authorityMetricCompleteness,
    verifiedPageAuthorityCoverage,
    individualMetricFreshness,
    independentKdModelSuitability,
    missingMetricReasons,
    coverageCategory,
  };
}
