/**
 * Bounded credit budget computation and upstream response parsing/merging for
 * `independent-authority-pilot.ts`.
 */
import {
  SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET,
  SERANKING_BACKLINKS_BATCH_MAX_TARGETS,
  SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET,
  SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET,
} from "../seranking/credits";
import {
  seRankingBacklinksAuthorityResponseSchema,
  seRankingBacklinksRefdomainsCountResponseSchema,
} from "../seranking/schemas";
import {
  canonicalizeSerpPilotUrl,
  compareDeterministic,
  type PilotManifestScope,
} from "./independent-authority-pilot-types";

export type IndependentAuthorityPilotBudget = {
  uniqueUrlCount: number;
  maxUniqueUrls: 100;
  authorityBatches: 1;
  refdomainsBatches: 1;
  entitlementPreflights: 1;
  maxHttpRequests: 3;
  authorityCredits: number;
  refdomainsCredits: number;
  combinedCreditsPerUrl: number;
  estimatedTotalDataApiCredits: number;
  maxDataApiCredits: 1200;
  serperCredits: 0;
  mangoolsCredits: 0;
  retries: 0;
  subjectToProtectedWorkflowVerification: true;
};

/**
 * Computes the bounded budget for the pilot batch. Throws when the unique
 * URL count exceeds the 100-target batch cap or the estimated total SE
 * Ranking Data API credits exceed 1200.
 */
export function buildIndependentAuthorityPilotBudget(input: {
  uniqueUrlCount: number;
}): IndependentAuthorityPilotBudget {
  const uniqueUrlCount = Math.floor(input.uniqueUrlCount);
  if (!Number.isSafeInteger(uniqueUrlCount) || uniqueUrlCount < 0) {
    throw new Error(
      `Invalid uniqueUrlCount for pilot budget: ${String(input.uniqueUrlCount)}`,
    );
  }
  if (uniqueUrlCount > SERANKING_BACKLINKS_BATCH_MAX_TARGETS) {
    throw new Error(
      `Pilot budget rejected: uniqueUrlCount ${uniqueUrlCount} exceeds the ${SERANKING_BACKLINKS_BATCH_MAX_TARGETS}-target batch cap.`,
    );
  }
  const authorityCredits =
    uniqueUrlCount * SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET;
  const refdomainsCredits =
    uniqueUrlCount * SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET;
  const estimatedTotalDataApiCredits =
    uniqueUrlCount * SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET;
  if (estimatedTotalDataApiCredits > 1200) {
    throw new Error(
      `Pilot budget rejected: estimatedTotalDataApiCredits ${estimatedTotalDataApiCredits} exceeds the 1200-credit cap.`,
    );
  }

  return {
    uniqueUrlCount,
    maxUniqueUrls: 100,
    authorityBatches: 1,
    refdomainsBatches: 1,
    entitlementPreflights: 1,
    // 1 subscription preflight + 1 authority batch + 1 refdomains count batch.
    maxHttpRequests: 3,
    authorityCredits,
    refdomainsCredits,
    combinedCreditsPerUrl:
      SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET,
    estimatedTotalDataApiCredits,
    maxDataApiCredits: 1200,
    serperCredits: 0,
    mangoolsCredits: 0,
    retries: 0,
    subjectToProtectedWorkflowVerification: true,
  };
}

export type PilotUrlAuthorityRecord = {
  canonicalUrl: string;
  inlinkRank: number | null;
  domainInlinkRank: number | null;
  refDomains: number | null;
  completeness:
    | "complete"
    | "partial_authority_only"
    | "partial_refdomains_only"
    | "missing";
};

export type PilotBatchProvenance = {
  provider: "seranking";
  authorityEndpoint: "/v1/backlinks/authority";
  refdomainsEndpoint: "/v1/backlinks/refdomains/count";
  metricSystem: "seranking_inlink_rank";
  notEquivalentTo: ["moz_pa", "moz_da", "mangools_lps"];
};

export type PilotBatchMergeResult = {
  organizationId: string;
  fetchedAt: string;
  includedScopeCount: number;
  skippedWrongOrgCount: number;
  /** Total SERP rows across included manifest scopes (before dedup). */
  rawPositionCount: number;
  /** Unique specific-page URLs actually requested in the batch. */
  uniqueRequestedUrlCount: number;
  authorityPageCount: number;
  refdomainsItemCount: number;
  matchedAuthorityUrlCount: number;
  matchedRefdomainsUrlCount: number;
  unexpectedAuthorityTargets: string[];
  unexpectedRefdomainsTargets: string[];
  missingAuthorityUrls: string[];
  missingRefdomainsUrls: string[];
  records: PilotUrlAuthorityRecord[];
  provenance: PilotBatchProvenance;
  engineCStatus: "inactive_blocked";
  numericKd: null;
  activationAllowed: false;
};

export type ParseAndMergePilotBatchInput = {
  organizationId: string;
  manifestEntries: PilotManifestScope[];
  authorityRawResponse: unknown;
  refdomainsRawResponse: unknown;
  fetchedAt: Date | string;
};

type CollectionOutcome<T> = { byUrl: Map<string, T>; unexpected: string[] };

/**
 * Canonicalizes upstream response keys the same way manifest targets were
 * canonicalized, keeps only requested URLs (first occurrence wins), and
 * reports unrequested response targets instead of silently merging them.
 */
function collectRequestedMetrics<T>(
  entries: T[],
  rawUrl: (item: T) => string,
  requestedUrls: Set<string>,
): CollectionOutcome<T> {
  const byUrl = new Map<string, T>();
  const unexpected: string[] = [];
  for (const item of entries) {
    const rawKey = rawUrl(item);
    const normalized = canonicalizeSerpPilotUrl(rawKey);
    const canonical = normalized.valid
      ? normalized.canonicalUrl
      : rawKey.trim();
    if (!canonical) continue;
    if (!requestedUrls.has(canonical)) {
      unexpected.push(canonical);
      continue;
    }
    if (!byUrl.has(canonical)) byUrl.set(canonical, item);
  }
  return { byUrl, unexpected };
}

/**
 * Parses raw `POST /v1/backlinks/authority` and
 * `POST /v1/backlinks/refdomains/count` payloads with the corrected schemas
 * and merges them per canonical URL, enforcing organization isolation, batch
 * deduplication, exact canonical URL matching, and explicit provenance.
 * Measured `0` stays numeric `0`; missing measurements stay `null`. Engine C
 * stays `inactive_blocked` with `numericKd: null` regardless of evidence.
 */
export function parseAndMergeIndependentAuthorityPilotBatch(
  input: ParseAndMergePilotBatchInput,
): PilotBatchMergeResult {
  const authority = seRankingBacklinksAuthorityResponseSchema.parse(
    input.authorityRawResponse,
  );
  const refdomains = seRankingBacklinksRefdomainsCountResponseSchema.parse(
    input.refdomainsRawResponse,
  );
  const includedScopes = input.manifestEntries.filter(
    (scope) => scope.organizationId === input.organizationId,
  );
  const skippedWrongOrgCount =
    input.manifestEntries.length - includedScopes.length;

  const requestedUrls = new Set<string>();
  let rawPositionCount = 0;
  for (const scope of includedScopes) {
    rawPositionCount += scope.entries.length;
    for (const url of scope.specificPageUrls) requestedUrls.add(url);
  }

  // Exact canonical matching: response URLs are canonicalized the same way as
  // manifest targets, so tracking dust cannot split one URL into two records.
  const authorityMatch = collectRequestedMetrics(
    authority.pages,
    (page) => page.url,
    requestedUrls,
  );
  const refdomainsMatch = collectRequestedMetrics(
    refdomains.metrics,
    (item) => item.target,
    requestedUrls,
  );

  const missingAuthorityUrls: string[] = [];
  const missingRefdomainsUrls: string[] = [];
  const records: PilotUrlAuthorityRecord[] = [];
  for (const canonicalUrl of [...requestedUrls].toSorted(
    compareDeterministic,
  )) {
    const page = authorityMatch.byUrl.get(canonicalUrl);
    const metric = refdomainsMatch.byUrl.get(canonicalUrl);
    if (page === undefined) missingAuthorityUrls.push(canonicalUrl);
    if (metric === undefined) missingRefdomainsUrls.push(canonicalUrl);
    const completeness: PilotUrlAuthorityRecord["completeness"] =
      page !== undefined
        ? metric !== undefined
          ? "complete"
          : "partial_authority_only"
        : metric !== undefined
          ? "partial_refdomains_only"
          : "missing";
    // `?? null` keeps measured `0` and only maps absent lookups to null.
    records.push({
      canonicalUrl,
      inlinkRank: page?.inlink_rank ?? null,
      domainInlinkRank: page?.domain_inlink_rank ?? null,
      refDomains: metric?.refdomains ?? null,
      completeness,
    });
  }

  const fetchedAtMs = Date.parse(
    input.fetchedAt instanceof Date
      ? input.fetchedAt.toISOString()
      : String(input.fetchedAt),
  );

  return {
    organizationId: input.organizationId,
    fetchedAt: Number.isFinite(fetchedAtMs)
      ? new Date(fetchedAtMs).toISOString()
      : new Date(0).toISOString(),
    includedScopeCount: includedScopes.length,
    skippedWrongOrgCount,
    rawPositionCount,
    uniqueRequestedUrlCount: requestedUrls.size,
    authorityPageCount: authority.pages.length,
    refdomainsItemCount: refdomains.metrics.length,
    matchedAuthorityUrlCount: authorityMatch.byUrl.size,
    matchedRefdomainsUrlCount: refdomainsMatch.byUrl.size,
    unexpectedAuthorityTargets:
      authorityMatch.unexpected.toSorted(compareDeterministic),
    unexpectedRefdomainsTargets:
      refdomainsMatch.unexpected.toSorted(compareDeterministic),
    missingAuthorityUrls,
    missingRefdomainsUrls,
    records,
    provenance: {
      provider: "seranking",
      authorityEndpoint: "/v1/backlinks/authority",
      refdomainsEndpoint: "/v1/backlinks/refdomains/count",
      metricSystem: "seranking_inlink_rank",
      notEquivalentTo: ["moz_pa", "moz_da", "mangools_lps"],
    },
    engineCStatus: "inactive_blocked",
    numericKd: null,
    activationAllowed: false,
  };
}
