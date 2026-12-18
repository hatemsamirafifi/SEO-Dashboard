/**
 * Thresholds, types, indexing, summary, and row-inspection helpers for
 * `pilot-coverage-report.ts`.
 */
import {
  canonicalizeSerpPilotUrl,
  type PilotManifestScope,
} from "./independent-authority-pilot";

export const PILOT_ACCEPTANCE_THRESHOLDS = {
  pageInlinkRankMinPct: 90,
  domainInlinkRankMinPct: 90,
  refDomainsMinPct: 90,
  completeUrlEvidenceMinPct: 85,
  exactAcceptedTargetMatchingPct: 100,
} as const;

export type PilotUrlInspectionRow = {
  requestedUrl: string;
  returnedAuthorityUrl: string | null;
  returnedRefdomainsTarget: string | null;
  exactAuthorityTargetMatch: boolean;
  canonicalAuthorityTargetMatch: boolean;
  exactRefdomainsTargetMatch: boolean;
  canonicalRefdomainsTargetMatch: boolean;
  pageInlinkRank: number | null;
  domainInlinkRank: number | null;
  refDomains: number | null;
  metricAvailability: "complete" | "partial" | "missing";
  numericZeroFlags: {
    pageInlinkRank: boolean;
    domainInlinkRank: boolean;
    refDomains: boolean;
  };
  missingMetrics: string[];
  responseMismatch: boolean;
  providerTimestamp: string | number | null;
  localFetchedAt: string;
  /** Post-response completion of the authority/refdomains batch calls (never fabricated). */
  authorityFetchedAtUtc: string | null;
  refdomainsFetchedAtUtc: string | null;
  evidenceScope: "url_specific_page";
};

export type CoverageCountSummary = {
  denominator: number;
  pageAuthorityCount: number;
  pageAuthorityPct: number;
  domainAuthorityCount: number;
  domainAuthorityPct: number;
  refDomainsCount: number;
  refDomainsPct: number;
  completeEvidenceCount: number;
  completeEvidencePct: number;
};

type IndexedMetric<T> = {
  byUrl: Map<string, T>;
  unexpectedTargets: string[];
  duplicateTargets: string[];
};

export const MS_PER_DAY = 86_400_000;
const TIMESTAMP_KEYS = [
  "updated_at",
  "timestamp",
  "date",
  "last_updated",
  "checked_at",
] as const;

export type PilotMeasurementTimestamps = {
  localFetchedAt: string;
  authorityFetchedAtUtc: string | null;
  refdomainsFetchedAtUtc: string | null;
};

/**
 * Effective measurement timestamp: the LATEST valid timestamp among the
 * post-response completions (`authorityFetchedAtUtc`, `refdomainsFetchedAtUtc`)
 * and the provided `fetchedAt`, so `localFetchedAt` is never earlier than the
 * actual upstream response completions. Never fabricates a timestamp: when no
 * candidate parses, the provided `fetchedAt` is kept verbatim.
 */
export function resolveMeasurementTimestamp(
  fetchedAt: string,
  authorityFetchedAtUtc: string | null,
  refdomainsFetchedAtUtc: string | null,
): string {
  const candidates = [fetchedAt, authorityFetchedAtUtc, refdomainsFetchedAtUtc]
    .map((value) =>
      typeof value === "string" ? Date.parse(value) : Number.NaN,
    )
    .filter((ms) => Number.isFinite(ms));
  return candidates.length === 0
    ? fetchedAt
    : new Date(Math.max(...candidates)).toISOString();
}

export function pct(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((count / total) * 10_000) / 100;
}

function extractProviderTimestamp(
  record: Record<string, unknown>,
): string | number | null {
  for (const key of TIMESTAMP_KEYS) {
    const val = record[key];
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
    if (typeof val === "number" && Number.isFinite(val)) return val;
  }
  return null;
}

export function indexResponses<T extends Record<string, unknown>>(
  entries: T[],
  getRawTarget: (item: T) => string,
  requestedSet: Set<string>,
): IndexedMetric<T> {
  const byUrl = new Map<string, T>();
  const unexpectedTargets: string[] = [];
  const duplicateTargets: string[] = [];

  for (const item of entries) {
    const rawTarget = getRawTarget(item);
    const norm = canonicalizeSerpPilotUrl(rawTarget);
    const key =
      norm.valid && norm.canonicalUrl ? norm.canonicalUrl : rawTarget.trim();
    if (!key) continue;
    if (!requestedSet.has(key)) {
      unexpectedTargets.push(rawTarget.trim());
      continue;
    }
    if (byUrl.has(key)) {
      duplicateTargets.push(rawTarget.trim());
      continue;
    }
    byUrl.set(key, item);
  }
  return { byUrl, unexpectedTargets, duplicateTargets };
}

export function summarizeUrls(
  urls: readonly string[],
  rowByUrl: Map<string, PilotUrlInspectionRow>,
): CoverageCountSummary {
  let pageAuthorityCount = 0;
  let domainAuthorityCount = 0;
  let refDomainsCount = 0;
  let completeEvidenceCount = 0;

  for (const url of urls) {
    const row = rowByUrl.get(url);
    if (!row) continue;
    if (row.pageInlinkRank !== null) pageAuthorityCount += 1;
    if (row.domainInlinkRank !== null) domainAuthorityCount += 1;
    if (row.refDomains !== null) refDomainsCount += 1;
    if (row.metricAvailability === "complete") completeEvidenceCount += 1;
  }

  const d = urls.length;
  return {
    denominator: d,
    pageAuthorityCount,
    pageAuthorityPct: pct(pageAuthorityCount, d),
    domainAuthorityCount,
    domainAuthorityPct: pct(domainAuthorityCount, d),
    refDomainsCount,
    refDomainsPct: pct(refDomainsCount, d),
    completeEvidenceCount,
    completeEvidencePct: pct(completeEvidenceCount, d),
  };
}

export function summarizeScopeGroup(
  scopes: readonly PilotManifestScope[],
  rowByUrl: Map<string, PilotUrlInspectionRow>,
) {
  const uniqueUrls = new Set<string>();
  const specificPositions: string[] = [];
  let totalOrganicPositions = 0;

  for (const scope of scopes) {
    totalOrganicPositions += scope.entries.length;
    for (const entry of scope.entries) {
      if (entry.urlKind === "specific_page_url" && entry.canonicalUrl) {
        specificPositions.push(entry.canonicalUrl);
      }
    }
    for (const url of scope.specificPageUrls) uniqueUrls.add(url);
  }

  return {
    scopeCount: scopes.length,
    uniqueSpecificUrls: summarizeUrls([...uniqueUrls], rowByUrl),
    specificPagePositions: summarizeUrls(specificPositions, rowByUrl),
    totalOrganicPositionsCount: totalOrganicPositions,
    nonSpecificPositionsCount: Math.max(
      0,
      totalOrganicPositions - specificPositions.length,
    ),
  };
}

export function computeZeroDistributions(
  rows: readonly PilotUrlInspectionRow[],
) {
  const total = rows.length;
  let pageZero = 0;
  let domainZero = 0;
  let refDomainsZero = 0;
  for (const row of rows) {
    if (row.pageInlinkRank === 0) pageZero += 1;
    if (row.domainInlinkRank === 0) domainZero += 1;
    if (row.refDomains === 0) refDomainsZero += 1;
  }
  return {
    totalUrls: total,
    pageInlinkRankZeroCount: pageZero,
    pageInlinkRankZeroPct: pct(pageZero, total),
    domainInlinkRankZeroCount: domainZero,
    domainInlinkRankZeroPct: pct(domainZero, total),
    refDomainsZeroCount: refDomainsZero,
    refDomainsZeroPct: pct(refDomainsZero, total),
    note: "Numeric 0 is a measured value and does NOT prove a ranking page is easy to outrank.",
  };
}

export function buildUrlInspectionRow(
  requestedUrl: string,
  authPage:
    | (Record<string, unknown> & {
        url: string;
        inlink_rank: number | null;
        domain_inlink_rank: number | null;
      })
    | undefined,
  refItem:
    | (Record<string, unknown> & { target: string; refdomains: number | null })
    | undefined,
  measurement: PilotMeasurementTimestamps,
): PilotUrlInspectionRow {
  const returnedAuthorityUrl = authPage?.url ?? null;
  const returnedRefdomainsTarget = refItem?.target ?? null;
  const pageInlinkRank = authPage?.inlink_rank ?? null;
  const domainInlinkRank = authPage?.domain_inlink_rank ?? null;
  const refDomains = refItem?.refdomains ?? null;

  const missingMetrics: string[] = [];
  if (pageInlinkRank === null) missingMetrics.push("inlink_rank");
  if (domainInlinkRank === null) missingMetrics.push("domain_inlink_rank");
  if (refDomains === null) missingMetrics.push("refdomains");

  const metricAvailability: PilotUrlInspectionRow["metricAvailability"] =
    missingMetrics.length === 0
      ? "complete"
      : missingMetrics.length === 3
        ? "missing"
        : "partial";

  const exactAuthorityTargetMatch = returnedAuthorityUrl === requestedUrl;
  const exactRefdomainsTargetMatch = returnedRefdomainsTarget === requestedUrl;
  const canonicalAuthorityTargetMatch = authPage !== undefined;
  const canonicalRefdomainsTargetMatch = refItem !== undefined;

  return {
    requestedUrl,
    returnedAuthorityUrl,
    returnedRefdomainsTarget,
    exactAuthorityTargetMatch,
    canonicalAuthorityTargetMatch,
    exactRefdomainsTargetMatch,
    canonicalRefdomainsTargetMatch,
    pageInlinkRank,
    domainInlinkRank,
    refDomains,
    metricAvailability,
    numericZeroFlags: {
      pageInlinkRank: pageInlinkRank === 0,
      domainInlinkRank: domainInlinkRank === 0,
      refDomains: refDomains === 0,
    },
    missingMetrics,
    responseMismatch:
      (returnedAuthorityUrl !== null && !exactAuthorityTargetMatch) ||
      (returnedRefdomainsTarget !== null && !exactRefdomainsTargetMatch),
    providerTimestamp:
      (authPage ? extractProviderTimestamp(authPage) : null) ??
      (refItem ? extractProviderTimestamp(refItem) : null),
    localFetchedAt: measurement.localFetchedAt,
    authorityFetchedAtUtc: measurement.authorityFetchedAtUtc,
    refdomainsFetchedAtUtc: measurement.refdomainsFetchedAtUtc,
    evidenceScope: "url_specific_page",
  };
}
