/**
 * Phase 3B Part 1 — Independent URL-authority offline pilot preparation.
 *
 * Pure, offline functions shared by the pilot preparation script and tests:
 *
 * - `canonicalizeSerpPilotUrl`: strips ephemeral tracking query params
 *   (`srsltid`, `gclid`, `fbclid`, `utm_*`) while preserving scheme, host,
 *   path, and functional query params, then delegates to
 *   `normalizeUrlEvidenceKey`.
 * - `selectCoherentOfflinePilotManifest`: selects a coherent 20-scope cohort
 *   (18 Egypt + 2 Saudi Arabia) whose union of unique specific-page URLs
 *   stays within the batch cap, never truncating a keyword's SERP URL list.
 * - `buildIndependentAuthorityPilotBudget`: bounded credit budget
 *   (<= 100 unique URLs, <= 1200 SE Ranking credits, 3 HTTP requests).
 * - `parseAndMergeIndependentAuthorityPilotBatch`: parses raw upstream
 *   payloads with the corrected backlinks schemas and merges them into
 *   per-URL authority records with strict provenance and Engine C blocked.
 *
 * Engine C (`engine_c_independent_openseo_kd`) stays `inactive_blocked` with
 * `numericKd: null`: this module only prepares pilot evidence, it never
 * produces numeric keyword difficulty.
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
import type { SerpUrlKind } from "./url-normalizer";
import {
  normalizeUrlEvidenceKey,
  type NormalizedUrlEvidence,
} from "./url-normalizer";

// ---------------------------------------------------------------------------
// URL canonicalization
// ---------------------------------------------------------------------------

const EPHEMERAL_TRACKING_PARAMS = new Set(["srsltid", "gclid", "fbclid"]);

function isEphemeralTrackingParam(key: string): boolean {
  return (
    EPHEMERAL_TRACKING_PARAMS.has(key.toLowerCase()) ||
    key.toLowerCase().startsWith("utm_")
  );
}

/** Strips only ephemeral tracking query params, leaving all else untouched. */
function stripEphemeralTrackingParams(raw: string): string {
  const questionIndex = raw.indexOf("?");
  if (questionIndex === -1) return raw;
  const afterQuestion = raw.slice(questionIndex + 1);
  const hashIndex = afterQuestion.indexOf("#");
  const query =
    hashIndex === -1 ? afterQuestion : afterQuestion.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? "" : afterQuestion.slice(hashIndex);
  let parsedQuery: URLSearchParams;
  try {
    parsedQuery = new URLSearchParams(query);
  } catch {
    return raw;
  }
  if (!Array.from(parsedQuery.keys()).some(isEphemeralTrackingParam))
    return raw;
  for (const key of Array.from(parsedQuery.keys())) {
    if (isEphemeralTrackingParam(key)) parsedQuery.delete(key);
  }
  return `${raw.slice(0, questionIndex + 1)}${parsedQuery.toString()}${fragment}`;
}

/**
 * Canonicalizes a cached SERP pilot URL: ephemeral tracking params
 * (`srsltid`, `gclid`, `fbclid`, `utm_*`) are stripped before delegating to
 * `normalizeUrlEvidenceKey`, so SERP snapshots of the same target that differ
 * only by tracking dust collapse onto one canonical URL. Functional query
 * params (e.g. `?page=2`) and `www.` host labels are preserved; the result
 * carries the `urlKind` classification — only
 * `urlKind === "specific_page_url"` is eligible for authority batching.
 */
export function canonicalizeSerpPilotUrl(
  rawUrl: string | null | undefined,
): NormalizedUrlEvidence {
  const raw = typeof rawUrl === "string" ? rawUrl.trim() : "";
  return normalizeUrlEvidenceKey(stripEphemeralTrackingParams(raw));
}

// ---------------------------------------------------------------------------
// Coherent offline pilot manifest selection
// ---------------------------------------------------------------------------

export type SerpPilotScopeInput = {
  organizationId: string;
  projectId: string;
  projectName: string;
  keyword: string;
  locationCode: number;
  languageCode: string;
  device: string;
  runId: string;
  observedAt: string;
  rows: Array<{ position: number; url: string }>;
};

/** One manifest row per SERP position (urlKind from `./url-normalizer`). */
export type PilotManifestEntry = {
  position: number;
  rawUrl: string;
  canonicalUrl: string | null;
  urlKind: SerpUrlKind;
};

export type PilotManifestScope = SerpPilotScopeInput & {
  entries: PilotManifestEntry[];
  specificPageUrls: string[];
};

/** Whole-scope manifest for the coherent offline pilot cohort. */
export type CoherentOfflinePilotManifest = {
  generatedAt: string;
  egyptLocationCode: 2818;
  ksaLocationCode: 2682;
  inputScopeCount: number;
  scopes: PilotManifestScope[];
  /** All SERP rows across selected scopes (never truncated mid-SERP). */
  rawPositionCount: number;
  /** Raw rows whose canonical URL qualified as a specific-page batch target. */
  rawSpecificPageRowCount: number;
  /** Deduplicated specific-page URLs feeding the pilot batch (<= 100). */
  batchTargetUrls: string[];
  uniqueSpecificUrlCount: number;
  skippedRootUrlCount: number;
  skippedInvalidUrlCount: number;
  oldestObservedAt: string | null;
  newestObservedAt: string | null;
  minAgeDays: number | null;
  maxAgeDays: number | null;
  isHistoricalNonContemporaneous: true;
  selectionComplete: boolean;
  warnings: string[];
};

export type SelectPilotManifestInput = {
  scopes: SerpPilotScopeInput[];
  egyptScopeCount?: number;
  ksaScopeCount?: number;
  maxUniqueSpecificUrls?: number;
  evaluatedAt?: Date;
};

const MS_PER_DAY = 86_400_000;
const EGYPT_LOCATION_CODE = 2818 as const;
const KSA_LOCATION_CODE = 2682 as const;

const NON_CONTEMPORANEOUS_EVIDENCE_WARNING =
  "HISTORICAL / NON-CONTEMPORANEOUS EVIDENCE: cached Serper SERP snapshots are combined with current backlink measurements in this pilot. Historical SERP positions measured against backlink data collected NOW are NOT contemporaneous evidence and cannot be used to validate ranking causality.";

function compareDeterministic(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareScopes(a: SerpPilotScopeInput, b: SerpPilotScopeInput): number {
  for (const key of ["keyword", "projectId", "runId"] as const) {
    if (a[key] !== b[key]) return compareDeterministic(a[key], b[key]);
  }
  return 0;
}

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

function buildManifestScope(scope: SerpPilotScopeInput): PilotManifestScope {
  const seen = new Set<string>();
  const entries: PilotManifestEntry[] = scope.rows.map((row) => {
    const normalized = canonicalizeSerpPilotUrl(row.url);
    return {
      position: row.position,
      rawUrl: row.url,
      canonicalUrl: normalized.valid ? normalized.canonicalUrl : null,
      urlKind: normalized.urlKind,
    };
  });
  const specificPageUrls: string[] = [];
  for (const entry of entries) {
    if (entry.urlKind !== "specific_page_url") continue;
    if (!entry.canonicalUrl || seen.has(entry.canonicalUrl)) continue;
    seen.add(entry.canonicalUrl);
    specificPageUrls.push(entry.canonicalUrl);
  }
  return { ...scope, entries, specificPageUrls };
}

type CohortGrowthContext = {
  selectedScopes: PilotManifestScope[];
  union: Set<string>;
  projectScopeCount: Map<string, number>;
};

type CohortBestScope = {
  scope: PilotManifestScope;
  gain: number;
  projectCount: number;
};

/**
 * Greedy tightest-cohort growth: repeatedly picks the untouched Egypt scope
 * with the smallest marginal specific-page-URL gain (deterministic
 * tie-breaks: weaker-represented projects first, then keyword/project/run
 * order), never exceeding the URL cap. Returns false when the planned
 * cohort could not be fully filled within the cap.
 */
function growTightestCohort(
  egyptCandidates: SerpPilotScopeInput[],
  context: CohortGrowthContext,
  plannedScopeCount: number,
  maxUniqueSpecificUrls: number,
): { selectionComplete: boolean } {
  while (context.selectedScopes.length < plannedScopeCount) {
    let best: CohortBestScope | null = null;
    for (const candidate of egyptCandidates) {
      const manifest = buildManifestScope(candidate);
      const gain = manifest.specificPageUrls.filter(
        (u) => !context.union.has(u),
      ).length;
      if (context.union.size + gain > maxUniqueSpecificUrls) continue;
      const projectCount =
        context.projectScopeCount.get(candidate.projectId) ?? 0;
      if (
        best === null ||
        gain < best.gain ||
        (gain === best.gain && projectCount < best.projectCount) ||
        (gain === best.gain &&
          projectCount === best.projectCount &&
          compareScopes(candidate, best.scope) < 0)
      ) {
        best = { scope: manifest, gain, projectCount };
      }
    }
    if (best === null) return { selectionComplete: false };
    context.selectedScopes.push(best.scope);
    for (const url of best.scope.specificPageUrls) context.union.add(url);
    const projectId = best.scope.projectId;
    context.projectScopeCount.set(
      projectId,
      (context.projectScopeCount.get(projectId) ?? 0) + 1,
    );
    const bestIndex = egyptCandidates.findIndex(
      (s) => compareScopes(s, best.scope) === 0,
    );
    if (bestIndex >= 0) egyptCandidates.splice(bestIndex, 1);
  }
  return { selectionComplete: true };
}

/**
 * Selects a coherent offline pilot manifest from cached Serper keyword
 * scopes: all available KSA (2682) scopes up to `ksaScopeCount` plus
 * `egyptScopeCount` Egypt (2818) scopes whose union of unique specific-page
 * URLs stays within `maxUniqueSpecificUrls`. A keyword's SERP URL list is
 * NEVER truncated — a scope is selected whole or not at all.
 */
export function selectCoherentOfflinePilotManifest(
  input: SelectPilotManifestInput,
): CoherentOfflinePilotManifest {
  const egyptScopeCount = input.egyptScopeCount ?? 18;
  const ksaScopeCount = input.ksaScopeCount ?? 2;
  const maxUniqueSpecificUrls = input.maxUniqueSpecificUrls ?? 100;
  const evaluatedAt = input.evaluatedAt ?? new Date();

  // Deduplicate identical scope inputs so repeated runs never double-count.
  const scopeByIdentity = new Map<string, SerpPilotScopeInput>();
  for (const scope of input.scopes) {
    const identity = `${scope.organizationId}|${scope.locationCode}|${scope.languageCode}|${scope.device}|${scope.keyword}|${scope.runId}`;
    if (!scopeByIdentity.has(identity)) scopeByIdentity.set(identity, scope);
  }

  const ksaScopes = [...scopeByIdentity.values()]
    .filter((scope) => scope.locationCode === KSA_LOCATION_CODE)
    .toSorted(compareScopes)
    .slice(0, ksaScopeCount);
  const ksaIdentities = new Set(
    ksaScopes.map((s) => `${s.locationCode}|${s.keyword}|${s.device}`),
  );
  const egyptCandidates = [...scopeByIdentity.values()]
    .filter(
      (scope) =>
        scope.locationCode === EGYPT_LOCATION_CODE &&
        !ksaIdentities.has(
          `${scope.locationCode}|${scope.keyword}|${scope.device}`,
        ),
    )
    .toSorted(compareScopes);

  const selectedScopes = ksaScopes.map(buildManifestScope);
  const union = new Set<string>(
    selectedScopes.flatMap((s) => s.specificPageUrls),
  );
  const projectScopeCount = new Map<string, number>();
  for (const scope of selectedScopes) {
    projectScopeCount.set(
      scope.projectId,
      (projectScopeCount.get(scope.projectId) ?? 0) + 1,
    );
  }
  const growth = growTightestCohort(
    egyptCandidates,
    { selectedScopes, union, projectScopeCount },
    ksaScopeCount + egyptScopeCount,
    maxUniqueSpecificUrls,
  );

  let rawPositionCount = 0;
  let rawSpecificPageRowCount = 0;
  let skippedRootUrlCount = 0;
  let skippedInvalidUrlCount = 0;
  for (const scope of selectedScopes) {
    rawPositionCount += scope.entries.length;
    rawSpecificPageRowCount += scope.specificPageUrls.length;
    for (const entry of scope.entries) {
      if (entry.urlKind === "root_url") skippedRootUrlCount += 1;
      else if (entry.urlKind === "missing_or_invalid")
        skippedInvalidUrlCount += 1;
    }
  }

  const batchTargetUrls = [...union].toSorted(compareDeterministic);
  if (batchTargetUrls.length > maxUniqueSpecificUrls) {
    // Defensive: growTightestCohort already guarantees this, but fail closed.
    throw new Error(
      `Pilot manifest selection produced ${batchTargetUrls.length} unique specific-page URLs, exceeding the ${maxUniqueSpecificUrls} URL budget.`,
    );
  }

  const observedAtValues = selectedScopes
    .map((scope) => scope.observedAt)
    .filter((value) => Number.isFinite(Date.parse(value)))
    .toSorted(compareDeterministic);
  const ageDays = observedAtValues.map((observed) =>
    Math.max(
      0,
      Math.round((evaluatedAt.getTime() - Date.parse(observed)) / MS_PER_DAY),
    ),
  );

  const warnings = [NON_CONTEMPORANEOUS_EVIDENCE_WARNING];
  if (!growth.selectionComplete) {
    warnings.push(
      `URL budget of ${maxUniqueSpecificUrls} unique specific-page URLs limited the coherent cohort to ${selectedScopes.length} of ${ksaScopeCount + egyptScopeCount} planned scopes; no scope was truncated.`,
    );
  }

  return {
    generatedAt: evaluatedAt.toISOString(),
    egyptLocationCode: EGYPT_LOCATION_CODE,
    ksaLocationCode: KSA_LOCATION_CODE,
    inputScopeCount: input.scopes.length,
    scopes: selectedScopes,
    rawPositionCount,
    rawSpecificPageRowCount,
    batchTargetUrls,
    uniqueSpecificUrlCount: batchTargetUrls.length,
    skippedRootUrlCount,
    skippedInvalidUrlCount,
    oldestObservedAt: observedAtValues[0] ?? null,
    newestObservedAt: observedAtValues[observedAtValues.length - 1] ?? null,
    minAgeDays: ageDays.length > 0 ? Math.min(...ageDays) : null,
    maxAgeDays: ageDays.length > 0 ? Math.max(...ageDays) : null,
    isHistoricalNonContemporaneous: true,
    selectionComplete: growth.selectionComplete,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Budget plan
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Batch parse & merge
// ---------------------------------------------------------------------------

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
  const unexpectedAuthorityTargets = authorityMatch.unexpected;
  const unexpectedRefdomainsTargets = refdomainsMatch.unexpected;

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
      unexpectedAuthorityTargets.toSorted(compareDeterministic),
    unexpectedRefdomainsTargets:
      unexpectedRefdomainsTargets.toSorted(compareDeterministic),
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
