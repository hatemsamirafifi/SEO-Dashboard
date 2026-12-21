/**
 * Phase 4C — Offline/Transient Authority Pilot Coverage, Integrity & Shared-URL Reuse Evaluator.
 *
 * Evaluates raw responses from `POST /v1/backlinks/authority` and
 * `POST /v1/backlinks/refdomains/count` against the coherent 20-scope Serper
 * manifest (`44` unique specific-page URLs).
 *
 * Non-negotiable invariants:
 * - Numeric `0` is a measured value (never missing and never proof of "easy to outrank").
 * - Missing page-level `inlink_rank` is NEVER inferred from `domain_inlink_rank`.
 * - SE Ranking `inlink_rank` is never equated with Moz PA/DA or Mangools LPS.
 * - Full raw API payloads are NEVER persisted; timestamp keys are inspected transiently.
 * - Acceptance thresholds are fixed constants (never loosened dynamically).
 * - Engine C stays `inactive_blocked`, `activationAllowed: false`, `numericKd: null`.
 */
import { SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET } from "../seranking/credits";
import {
  seRankingBacklinksAuthorityResponseSchema,
  seRankingBacklinksRefdomainsCountResponseSchema,
} from "../seranking/schemas";
import type {
  CoherentOfflinePilotManifest,
  PilotManifestScope,
} from "./independent-authority-pilot";
import {
  buildUrlInspectionRow,
  computeZeroDistributions,
  indexResponses,
  MS_PER_DAY,
  pct,
  PILOT_ACCEPTANCE_THRESHOLDS,
  resolveMeasurementTimestamp,
  summarizeScopeGroup,
  summarizeUrls,
  type CoverageCountSummary,
  type PilotMeasurementTimestamps,
  type PilotUrlInspectionRow,
} from "./pilot-coverage-report-helpers";

export {
  PILOT_ACCEPTANCE_THRESHOLDS,
  type CoverageCountSummary,
  type PilotUrlInspectionRow,
};

export function evaluateAuthorityPilotCoverage(input: {
  manifest: CoherentOfflinePilotManifest;
  authorityRawResponse: unknown;
  refdomainsRawResponse: unknown;
  fetchedAt: string;
  /** Post-response completion of the authority batch call (or null). */
  authorityFetchedAtUtc?: string | null;
  /** Post-response completion of the refdomains batch call (or null). */
  refdomainsFetchedAtUtc?: string | null;
  organizationId: string;
}) {
  const authority = seRankingBacklinksAuthorityResponseSchema.parse(
    input.authorityRawResponse,
  );
  const refdomains = seRankingBacklinksRefdomainsCountResponseSchema.parse(
    input.refdomainsRawResponse,
  );

  const authorityFetchedAtUtc = input.authorityFetchedAtUtc ?? null;
  const refdomainsFetchedAtUtc = input.refdomainsFetchedAtUtc ?? null;
  const resolvedFetchedAt = resolveMeasurementTimestamp(
    input.fetchedAt,
    authorityFetchedAtUtc,
    refdomainsFetchedAtUtc,
  );
  const measurement: PilotMeasurementTimestamps = {
    localFetchedAt: resolvedFetchedAt,
    authorityFetchedAtUtc,
    refdomainsFetchedAtUtc,
  };

  const requestedUrls = [...input.manifest.batchTargetUrls];
  const requestedSet = new Set(requestedUrls);
  const authIdx = indexResponses(authority.pages, (p) => p.url, requestedSet);
  const refIdx = indexResponses(
    refdomains.metrics,
    (m) => m.target,
    requestedSet,
  );

  const urlRows: PilotUrlInspectionRow[] = [];
  const rowByUrl = new Map<string, PilotUrlInspectionRow>();
  for (const url of requestedUrls) {
    const row = buildUrlInspectionRow(
      url,
      authIdx.byUrl.get(url),
      refIdx.byUrl.get(url),
      measurement,
    );
    urlRows.push(row);
    rowByUrl.set(url, row);
  }

  const missingAuthorityTargets = requestedUrls.filter(
    (u) => !authIdx.byUrl.has(u),
  );
  const missingRefdomainsTargets = requestedUrls.filter(
    (u) => !refIdx.byUrl.has(u),
  );

  const specificPagePositionalOccurrences: string[] = [];
  let originalOrganicPositions = 0;
  for (const scope of input.manifest.scopes) {
    originalOrganicPositions += scope.entries.length;
    for (const entry of scope.entries) {
      if (entry.urlKind === "specific_page_url" && entry.canonicalUrl) {
        specificPagePositionalOccurrences.push(entry.canonicalUrl);
      }
    }
  }

  const uniqueUrlCoverage = summarizeUrls(requestedUrls, rowByUrl);
  const specificPositionCoverage = summarizeUrls(
    specificPagePositionalOccurrences,
    rowByUrl,
  );

  const matchedAuthorityCount = authIdx.byUrl.size;
  const matchedRefdomainsCount = refIdx.byUrl.size;
  const exactAuthMatches = urlRows.filter(
    (r) => r.exactAuthorityTargetMatch,
  ).length;
  const exactRefMatches = urlRows.filter(
    (r) => r.exactRefdomainsTargetMatch,
  ).length;
  const canonicalAcceptedTotal =
    (matchedAuthorityCount > 0 ? authIdx.byUrl.size : 0) +
    (matchedRefdomainsCount > 0 ? refIdx.byUrl.size : 0);
  const canonicalAcceptedMatches =
    urlRows.filter((r) => r.canonicalAuthorityTargetMatch).length +
    urlRows.filter((r) => r.canonicalRefdomainsTargetMatch).length;

  const targetMatching = {
    requestedUniqueUrlCount: requestedUrls.length,
    missingAuthorityTargets,
    missingRefdomainsTargets,
    unexpectedAuthorityTargets: authIdx.unexpectedTargets,
    unexpectedRefdomainsTargets: refIdx.unexpectedTargets,
    duplicateAuthorityResponseTargets: authIdx.duplicateTargets,
    duplicateRefdomainsResponseTargets: refIdx.duplicateTargets,
    exactStringMatchAuthorityPct: pct(exactAuthMatches, matchedAuthorityCount),
    exactStringMatchRefdomainsPct: pct(exactRefMatches, matchedRefdomainsCount),
    canonicalAcceptedMatchPct:
      canonicalAcceptedTotal > 0 &&
      authIdx.unexpectedTargets.length === 0 &&
      refIdx.unexpectedTargets.length === 0
        ? pct(canonicalAcceptedMatches, canonicalAcceptedTotal)
        : pct(
            canonicalAcceptedMatches,
            canonicalAcceptedTotal +
              authIdx.unexpectedTargets.length +
              refIdx.unexpectedTargets.length,
          ),
  };

  const egyptScopes = input.manifest.scopes.filter(
    (s) => s.locationCode === 2818,
  );
  const ksaScopes = input.manifest.scopes.filter(
    (s) => s.locationCode === 2682,
  );

  const projectMap = new Map<string, PilotManifestScope[]>();
  for (const scope of input.manifest.scopes) {
    const existing = projectMap.get(scope.projectId);
    if (existing) existing.push(scope);
    else projectMap.set(scope.projectId, [scope]);
  }
  const perProjectCoverage = [...projectMap.entries()].map(
    ([projectId, scopes]) => ({
      projectId,
      projectName: scopes[0]?.projectName ?? projectId,
      ...summarizeScopeGroup(scopes, rowByUrl),
    }),
  );

  const fetchedMs = Date.parse(resolvedFetchedAt);
  const perKeywordSerpCoverage = input.manifest.scopes.map((scope) => {
    const obsMs = Date.parse(scope.observedAt);
    const snapshotAgeDays =
      Number.isFinite(fetchedMs) && Number.isFinite(obsMs)
        ? Math.max(
            0,
            Math.round(((fetchedMs - obsMs) / MS_PER_DAY) * 100) / 100,
          )
        : null;
    const scopeGroup = summarizeScopeGroup([scope], rowByUrl);
    return {
      organizationId: scope.organizationId,
      projectId: scope.projectId,
      projectName: scope.projectName,
      keyword: scope.keyword,
      locationCode: scope.locationCode,
      languageCode: scope.languageCode,
      device: scope.device,
      runId: scope.runId,
      historicalObservedAt: scope.observedAt,
      snapshotAgeDays,
      ...scopeGroup,
    };
  });

  const reusablePositionalOccurrences = Math.max(
    0,
    specificPositionCoverage.completeEvidenceCount -
      uniqueUrlCoverage.completeEvidenceCount,
  );
  const sharedUrlReuse = {
    originalOrganicPositions,
    specificPagePositionalOccurrences: specificPagePositionalOccurrences.length,
    uniqueRequestedSpecificUrls: requestedUrls.length,
    actualCompleteUniqueUrls: uniqueUrlCoverage.completeEvidenceCount,
    actualCompleteSpecificPagePositions:
      specificPositionCoverage.completeEvidenceCount,
    reusablePositionalOccurrences,
    potentialAvoidedDuplicateUrlLookups: reusablePositionalOccurrences,
    potentialAvoidedDuplicateCreditsAt12PerUrl:
      reusablePositionalOccurrences *
      SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET,
    organizationId: input.organizationId,
    productionCachePopulated: false,
    note: "Production cross-keyword authority cache is NOT implemented or populated; reuse savings are theoretical feasibility measurements only.",
  };

  const acceptanceEvaluation = {
    thresholds: PILOT_ACCEPTANCE_THRESHOLDS,
    observed: {
      pageInlinkRankPct: uniqueUrlCoverage.pageAuthorityPct,
      domainInlinkRankPct: uniqueUrlCoverage.domainAuthorityPct,
      refDomainsPct: uniqueUrlCoverage.refDomainsPct,
      completeUrlEvidencePct: uniqueUrlCoverage.completeEvidencePct,
      canonicalAcceptedTargetMatchingPct:
        targetMatching.canonicalAcceptedMatchPct,
      exactStringMatchAuthorityPct: targetMatching.exactStringMatchAuthorityPct,
      exactStringMatchRefdomainsPct:
        targetMatching.exactStringMatchRefdomainsPct,
    },
    passed: {
      pageInlinkRank:
        uniqueUrlCoverage.pageAuthorityPct >=
        PILOT_ACCEPTANCE_THRESHOLDS.pageInlinkRankMinPct,
      domainInlinkRank:
        uniqueUrlCoverage.domainAuthorityPct >=
        PILOT_ACCEPTANCE_THRESHOLDS.domainInlinkRankMinPct,
      refDomains:
        uniqueUrlCoverage.refDomainsPct >=
        PILOT_ACCEPTANCE_THRESHOLDS.refDomainsMinPct,
      completeUrlEvidence:
        uniqueUrlCoverage.completeEvidencePct >=
        PILOT_ACCEPTANCE_THRESHOLDS.completeUrlEvidenceMinPct,
      exactAcceptedTargetMatching:
        targetMatching.canonicalAcceptedMatchPct ===
        PILOT_ACCEPTANCE_THRESHOLDS.exactAcceptedTargetMatchingPct,
    },
  };

  return {
    organizationId: input.organizationId,
    localFetchedAt: resolvedFetchedAt,
    measurementTimestamps: {
      providedFetchedAt: input.fetchedAt,
      authorityFetchedAtUtc,
      refdomainsFetchedAtUtc,
      resolvedFetchedAt,
      /** Upstream-omitted provider timestamps stay null — never fabricated. */
      providerTimestampFabricated: false,
      note: "resolvedFetchedAt is the latest valid post-response completion so localFetchedAt is never earlier than the upstream response completions.",
    },
    uniqueUrlCoverage,
    specificPositionWeightedCoverage: specificPositionCoverage,
    allPositionsCoverageNote: {
      totalOrganicPositions: originalOrganicPositions,
      specificPagePositions: specificPagePositionalOccurrences.length,
      rootOrNonSpecificPositions:
        originalOrganicPositions - specificPagePositionalOccurrences.length,
      completeOverAllOrganicPositionsPct: pct(
        specificPositionCoverage.completeEvidenceCount,
        originalOrganicPositions,
      ),
    },
    zeroValueDistributions: computeZeroDistributions(urlRows),
    targetMatching,
    egyptVsKsaCoverage: {
      egypt2818: summarizeScopeGroup(egyptScopes, rowByUrl),
      saudiArabia2682: summarizeScopeGroup(ksaScopes, rowByUrl),
    },
    perProjectCoverage,
    perKeywordSerpCoverage,
    sharedUrlReuse,
    acceptanceEvaluation,
    urlRows,
    provenance: {
      provider: "seranking" as const,
      authorityEndpoint: "/v1/backlinks/authority",
      refdomainsEndpoint: "/v1/backlinks/refdomains/count",
      metricSystem: "seranking_inlink_rank" as const,
      notEquivalentTo: ["moz_pa", "moz_da", "mangools_lps"] as const,
      domainAuthorityNotSubstitutedForPageAuthority: true,
      zeroDoesNotProveEasyToOutrank: true,
    },
    historicalSerpNotice: {
      oldestObservedAt: input.manifest.oldestObservedAt,
      newestObservedAt: input.manifest.newestObservedAt,
      minAgeDaysAtFetch: input.manifest.minAgeDays,
      maxAgeDaysAtFetch: input.manifest.maxAgeDays,
      localFetchedAt: resolvedFetchedAt,
      isHistoricalNonContemporaneous: true,
      serpsRefreshed: false,
      warning:
        "Historical Serper SERP snapshots (Oct 31–Nov 3, 2026) are separate from current backlink measurements; combined data does not represent contemporaneous SERPs or ranking causality.",
    },
    retention: {
      rawPayloadPersisted: false,
      productionCachePopulated: false,
      indefiniteRetentionAdded: false,
      externalAiTransmitted: false,
    },
    modelGuard: {
      engineA: "direct_provider_kd",
      engineB: "cache_only_competition",
      engineC: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
  };
}
