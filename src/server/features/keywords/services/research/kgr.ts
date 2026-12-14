/* eslint-disable eslint/max-lines */
import {
  KGR_QUERY_SEMANTICS_VERSION,
  KGR_TRADITIONAL_VOLUME_MAX,
  buildAllintitleQuery,
  calculateKgr,
  locationCodeToCountryCode,
  type KgrConfidence,
  type KgrCountProvenance,
  type KgrStatus,
  type KgrVolumeProvenance,
  type KeywordKgrData,
} from "@/shared/kgr";
import {
  KgrObservationRepository,
  type KgrObservationRecord,
} from "@/server/features/keywords/repositories/KgrObservationRepository";
import { resolveEffectiveBrightDataConfig } from "@/server/features/settings/services/BrightDataSettingsService";
import {
  BrightDataKgrCountProvider,
  validateBrightDataRequestPayload,
} from "@/server/lib/brightdata/provider";
import {
  BrightDataQuotaError,
  buildBrightDataAccountHash,
  commitBrightDataReservation,
  computeBrightDataRequestHash,
  deduplicateBrightDataRequest,
  enforceBrightDataRateSpacing,
  evaluateBrightDataActivationGates,
  getBrightDataSpendAsync,
  issueBrightDataConfirmationToken,
  markBrightDataReservationUncertain,
  recordBrightDataCacheHitEvent,
  recordBrightDataValidationRejectedEvent,
  releaseBrightDataReservation,
  reserveBrightDataCredits,
  verifyAndConsumeBrightDataConfirmationToken,
} from "@/server/lib/brightdata/credits";
import {
  buildKgrCountCacheKey,
  getCachedOrStaleKgrCount,
  saveCachedKgrCount,
} from "@/server/lib/kgr/cache";
import {
  resolveCachedVolumeProvidersForKeywords,
  toKgrVolumeFreshness,
} from "@/server/lib/kgr/volume-provenance";
import { normalizeVolumeProviderSource } from "@/shared/kgr-volume-provenance";

export type KgrHydrationRowInput = {
  keyword: string;
  searchVolume: number | null;
  volumeSource?: string | null;
  volumeObservedAt?: string | null;
  volumeFreshness?: "fresh" | "aging" | "stale" | "missing";
};

function normalizeVolumeFreshness(
  observedAt: string | null | undefined,
  explicit?: "fresh" | "aging" | "stale" | "missing",
): "fresh" | "aging" | "stale" | "missing" {
  if (explicit) return explicit;
  if (!observedAt) return "aging"; // stored metric without timestamp treated conservatively, not stale
  const parsed = Date.parse(observedAt);
  if (!Number.isFinite(parsed)) return "aging";
  const ageDays = Math.floor((Date.now() - parsed) / 86_400_000);
  if (ageDays <= 30) return "fresh";
  if (ageDays <= 90) return "aging";
  return "stale";
}

function isObservationExpired(
  obs: KgrObservationRecord,
  nowMs = Date.now(),
): boolean {
  if (obs.isStale) return true;
  if (!obs.expiresAt) return false;
  const expMs = Date.parse(obs.expiresAt);
  return Number.isFinite(expMs) && expMs <= nowMs;
}

function buildNotCheckedKgr(
  row: KgrHydrationRowInput,
  locationCode: number,
  languageCode: string,
): KeywordKgrData {
  const countryCode = locationCodeToCountryCode(locationCode);
  return calculateKgr({
    allintitleCount: null,
    monthlySearchVolume: row.searchVolume,
    countStatus: "NOT_CHECKED",
    countReason: "NOT_CHECKED",
    expectedCountryCode: countryCode,
    expectedLocationCode: locationCode,
    expectedLanguageCode: languageCode,
    volumeProvenance: {
      source: row.volumeSource ?? null,
      keyword: row.keyword,
      countryCode,
      locationCode,
      languageCode,
      observedAt: row.volumeObservedAt ?? null,
      freshness: normalizeVolumeFreshness(
        row.volumeObservedAt,
        row.volumeFreshness,
      ),
    },
  });
}

function buildKgrFromStoredObservation(input: {
  row: KgrHydrationRowInput;
  obs: KgrObservationRecord;
  locationCode: number;
  languageCode: string;
  cacheStatus: "hit" | "stored" | "stale";
}): KeywordKgrData {
  const { row, obs, locationCode, languageCode, cacheStatus } = input;
  const countryCode = locationCodeToCountryCode(locationCode);
  const expired = isObservationExpired(obs);

  const countProv: KgrCountProvenance = {
    provider: obs.provider,
    outboundQuery: obs.outboundQuery,
    countryCode: obs.countryCode,
    locationCode: obs.locationCode,
    languageCode: obs.languageCode,
    searchEngine: "google",
    device: "desktop",
    observedAt: obs.observedAt,
    confidence: (obs.confidence as KgrConfidence) || "unavailable",
    querySemanticsVersion: obs.querySemanticsVersion,
  };

  const volProv: KgrVolumeProvenance = {
    source: row.volumeSource ?? null,
    keyword: row.keyword,
    countryCode,
    locationCode,
    languageCode,
    observedAt: row.volumeObservedAt ?? null,
    freshness: normalizeVolumeFreshness(
      row.volumeObservedAt,
      row.volumeFreshness,
    ),
  };

  if (obs.allintitleCount !== null && obs.allintitleCount !== undefined) {
    return calculateKgr({
      allintitleCount: obs.allintitleCount,
      monthlySearchVolume: row.searchVolume,
      countStale: expired,
      volumeFreshness: volProv.freshness,
      expectedCountryCode: countryCode,
      expectedLocationCode: locationCode,
      expectedLanguageCode: languageCode,
      countProvenance: countProv,
      volumeProvenance: volProv,
      cacheStatus: expired ? "stale" : cacheStatus,
    });
  }

  return calculateKgr({
    allintitleCount: null,
    monthlySearchVolume: row.searchVolume,
    countStatus: (obs.validationStatus as KgrStatus) || "UNVERIFIED_COUNT",
    countReason: obs.lastErrorReason ?? obs.validationStatus,
    expectedCountryCode: countryCode,
    expectedLocationCode: locationCode,
    expectedLanguageCode: languageCode,
    countProvenance: countProv,
    volumeProvenance: volProv,
    cacheStatus: null,
  });
}

/**
 * 0-credit read-only KGR hydration from persisted `kgr_allintitle_observations`,
 * compatible local `keyword_metrics` fallback when row volume is missing, and
 * R2 cache. Recomputes KGR dynamically when search volume updates without
 * issuing any upstream requests.
 */
async function resolveEffectiveHydrationRows(input: {
  projectId: string;
  organizationId?: string;
  locationCode: number;
  languageCode: string;
  rows: KgrHydrationRowInput[];
}): Promise<KgrHydrationRowInput[]> {
  const missingVolumeKeywords = input.rows
    .filter((row) => row.searchVolume == null)
    .map((row) => row.keyword);

  const cachedVolumeByKey = new Map<
    string,
    { searchVolume: number | null; fetchedAt: string | null }
  >();
  if (missingVolumeKeywords.length > 0) {
    try {
      const { KeywordResearchRepository } =
        await import("@/server/features/keywords/repositories/KeywordResearchRepository");
      const cachedRows =
        await KeywordResearchRepository.getLatestCachedVolumesForKeywords({
          projectId: input.projectId,
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          keywords: missingVolumeKeywords,
        });
      for (const cached of cachedRows) {
        const key = cached.keyword.normalize("NFC").trim().toLowerCase();
        if (!cachedVolumeByKey.has(key) && cached.searchVolume != null) {
          cachedVolumeByKey.set(key, {
            searchVolume: cached.searchVolume,
            fetchedAt: cached.fetchedAt,
          });
        }
      }
    } catch {
      // Safe fallback in isolated unit tests where DB repository isn't wired.
    }
  }

  const enrichedRows = input.rows.map((row) => {
    if (row.searchVolume != null) return row;
    const key = row.keyword.normalize("NFC").trim().toLowerCase();
    const cached = cachedVolumeByKey.get(key);
    if (!cached) return row;
    return {
      ...row,
      searchVolume: cached.searchVolume,
      volumeObservedAt: row.volumeObservedAt ?? cached.fetchedAt,
    };
  });

  const rowsNeedingProvider = enrichedRows.filter((row) => {
    if (row.searchVolume == null) return false;
    const norm = normalizeVolumeProviderSource(row.volumeSource, {
      hasVolume: true,
    });
    return !norm || norm === "UNKNOWN";
  });

  if (rowsNeedingProvider.length === 0) {
    return enrichedRows.map((row) => ({
      ...row,
      volumeSource: normalizeVolumeProviderSource(row.volumeSource, {
        hasVolume: row.searchVolume != null,
      }),
    }));
  }

  const resolvedMap = await resolveCachedVolumeProvidersForKeywords({
    organizationId: input.organizationId ?? "",
    projectId: input.projectId,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    keywords: rowsNeedingProvider.map((r) => r.keyword),
    fallbackMetrics: rowsNeedingProvider.map((r) => ({
      keyword: r.keyword,
      searchVolume: r.searchVolume,
      fetchedAt: r.volumeObservedAt ?? null,
    })),
  });

  return enrichedRows.map((row) => {
    const key = row.keyword.normalize("NFC").trim().toLowerCase();
    const explicitNorm = normalizeVolumeProviderSource(row.volumeSource, {
      hasVolume: row.searchVolume != null,
    });
    if (explicitNorm && explicitNorm !== "UNKNOWN") {
      return { ...row, volumeSource: explicitNorm };
    }
    const resolved = resolvedMap.get(key);
    if (!resolved) {
      return { ...row, volumeSource: explicitNorm };
    }
    const freshness = toKgrVolumeFreshness(resolved.freshness);
    return {
      ...row,
      volumeSource:
        resolved.source ??
        (row.searchVolume != null ? "UNKNOWN" : explicitNorm),
      volumeObservedAt: row.volumeObservedAt ?? resolved.observedAt,
      volumeFreshness: row.volumeFreshness ?? freshness,
    };
  });
}

export async function hydrateCachedKgrForRows(input: {
  projectId: string;
  organizationId?: string;
  rows: KgrHydrationRowInput[];
  locationCode: number;
  languageCode: string;
}): Promise<Map<string, KeywordKgrData>> {
  const resultMap = new Map<string, KeywordKgrData>();
  if (input.rows.length === 0) return resultMap;

  const effectiveRows = await resolveEffectiveHydrationRows(input);
  const countryCode = locationCodeToCountryCode(input.locationCode);
  const obsList =
    await KgrObservationRepository.getObservationsForProjectKeywords({
      projectId: input.projectId,
      keywords: effectiveRows.map((r) => r.keyword),
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      provider: "brightdata",
    });

  const obsByQuery = new Map<string, KgrObservationRecord>();
  for (const obs of obsList) {
    obsByQuery.set(obs.outboundQuery, obs);
  }

  await Promise.all(
    effectiveRows.map(async (row) => {
      const outboundQuery = buildAllintitleQuery(row.keyword);
      const dbObs = obsByQuery.get(outboundQuery);

      if (
        dbObs &&
        !isObservationExpired(dbObs) &&
        dbObs.allintitleCount !== null
      ) {
        resultMap.set(
          row.keyword,
          buildKgrFromStoredObservation({
            row,
            obs: dbObs,
            locationCode: input.locationCode,
            languageCode: input.languageCode,
            cacheStatus: "stored",
          }),
        );
        return;
      }

      if (countryCode) {
        const r2 = await getCachedOrStaleKgrCount({
          provider: "brightdata",
          keyword: row.keyword,
          countryCode,
          locationCode: input.locationCode,
          languageCode: input.languageCode,
        });
        if (r2 && !r2.isStale) {
          const syntheticObs: KgrObservationRecord = {
            id: "r2-cache",
            projectId: input.projectId,
            keyword: r2.entry.keyword,
            outboundQuery: r2.entry.outboundQuery,
            countryCode: r2.entry.countryCode,
            locationCode: r2.entry.locationCode,
            languageCode: r2.entry.languageCode,
            searchEngine: "google",
            device: "desktop",
            allintitleCount: r2.entry.allintitleCount,
            provider: r2.entry.provider,
            observedAt: r2.entry.observedAt,
            expiresAt: null,
            confidence: r2.entry.confidence,
            validationStatus: "AVAILABLE",
            providerAccountHash: null,
            querySemanticsVersion: r2.entry.querySemanticsVersion,
            isStale: false,
            lastAttemptStatus: "AVAILABLE",
            lastAttemptAt: r2.entry.observedAt,
            lastErrorReason: null,
            createdAt: r2.entry.observedAt,
            updatedAt: r2.entry.observedAt,
          };
          resultMap.set(
            row.keyword,
            buildKgrFromStoredObservation({
              row,
              obs: syntheticObs,
              locationCode: input.locationCode,
              languageCode: input.languageCode,
              cacheStatus: "hit",
            }),
          );
          return;
        }
      }

      if (dbObs) {
        resultMap.set(
          row.keyword,
          buildKgrFromStoredObservation({
            row,
            obs: dbObs,
            locationCode: input.locationCode,
            languageCode: input.languageCode,
            cacheStatus: "stale",
          }),
        );
        return;
      }

      resultMap.set(
        row.keyword,
        buildNotCheckedKgr(row, input.locationCode, input.languageCode),
      );
    }),
  );

  return resultMap;
}

export type KgrPreviewItem = {
  keyword: string;
  monthlySearchVolume: number | null;
  action:
    | "cache_hit"
    | "fetch_required"
    | "excluded_missing_volume"
    | "excluded_outside_range"
    | "excluded_unsupported_market";
  reason: string | null;
};

export type KgrEnrichmentPreview = {
  selectedCount: number;
  eligibleCount: number;
  cacheHits: number;
  missingVolumeExclusions: number;
  outsideRangeExclusions: number;
  estimatedUpstreamAttempts: number;
  maxPossibleCreditConsumption: number;
  availableDailyBudget: number;
  availableMonthlyBudget: number;
  canExecute: boolean;
  blockedStatus: KgrStatus | null;
  blockedReason: string | null;
  confirmationToken: string | null;
  items: KgrPreviewItem[];
};

export async function previewKgrEnrichment(
  input: {
    projectId: string;
    items: KgrHydrationRowInput[];
    locationCode: number;
    languageCode: string;
    forceRefresh?: boolean;
  },
  context: { organizationId: string },
): Promise<KgrEnrichmentPreview> {
  const uniqueItems = Array.from(
    new Map(
      input.items.map((item) => [item.keyword.normalize("NFC").trim(), item]),
    ).values(),
  );
  const countryCode = locationCodeToCountryCode(input.locationCode);

  const effective = await resolveEffectiveBrightDataConfig({
    organizationId: context.organizationId,
    projectId: input.projectId,
  });
  const accountHash = effective.apiKey
    ? buildBrightDataAccountHash(effective.apiKey)
    : "unconfigured";

  const spend = await getBrightDataSpendAsync({
    organizationId: context.organizationId,
    accountHash,
  });

  const hydrated = await hydrateCachedKgrForRows({
    projectId: input.projectId,
    rows: uniqueItems,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
  });

  const previewItems: KgrPreviewItem[] = [];
  let cacheHits = 0;
  let missingVolumeExclusions = 0;
  let outsideRangeExclusions = 0;
  let fetchRequiredCount = 0;

  for (const item of uniqueItems) {
    if (!countryCode) {
      previewItems.push({
        keyword: item.keyword,
        monthlySearchVolume: item.searchVolume,
        action: "excluded_unsupported_market",
        reason: `Unsupported location code ${input.locationCode}`,
      });
      continue;
    }

    if (
      item.searchVolume === null ||
      item.searchVolume === undefined ||
      item.searchVolume <= 0
    ) {
      missingVolumeExclusions += 1;
      previewItems.push({
        keyword: item.keyword,
        monthlySearchVolume: item.searchVolume,
        action: "excluded_missing_volume",
        reason: item.searchVolume === 0 ? "ZERO_VOLUME" : "MISSING_VOLUME",
      });
      continue;
    }

    if (item.searchVolume > KGR_TRADITIONAL_VOLUME_MAX) {
      outsideRangeExclusions += 1;
      previewItems.push({
        keyword: item.keyword,
        monthlySearchVolume: item.searchVolume,
        action: "excluded_outside_range",
        reason: "OUTSIDE_TRADITIONAL_RANGE",
      });
      continue;
    }

    const existing = hydrated.get(item.keyword);
    if (
      !input.forceRefresh &&
      existing &&
      existing.status === "AVAILABLE" &&
      !existing.isStale
    ) {
      cacheHits += 1;
      previewItems.push({
        keyword: item.keyword,
        monthlySearchVolume: item.searchVolume,
        action: "cache_hit",
        reason: "FRESH_CACHE_HIT",
      });
      continue;
    }

    fetchRequiredCount += 1;
    previewItems.push({
      keyword: item.keyword,
      monthlySearchVolume: item.searchVolume,
      action: "fetch_required",
      reason: input.forceRefresh ? "MANUAL_REFRESH" : "UNCACHED_OR_STALE",
    });
  }

  const eligibleCount = cacheHits + fetchRequiredCount;
  const maxBatchSize = effective.settings.maxBatchSize;
  const effectiveMonthlyLimit =
    effective.settings.verifiedFreeAllowance !== null
      ? Math.min(
          effective.settings.monthlyRequestLimit,
          effective.settings.verifiedFreeAllowance,
        )
      : effective.settings.monthlyRequestLimit;

  const availableDailyBudget = Math.max(
    0,
    effective.settings.dailyRequestLimit -
      (spend.account.dailySpent + spend.account.dailyReserved),
  );
  const availableMonthlyBudget = Math.max(
    0,
    effectiveMonthlyLimit -
      (spend.account.monthlySpent + spend.account.monthlyReserved),
  );

  let blockedStatus: KgrStatus | null = null;
  let blockedReason: string | null = null;

  if (fetchRequiredCount > maxBatchSize) {
    blockedStatus = "BUDGET_EXHAUSTED";
    blockedReason = `Batch size ${fetchRequiredCount} exceeds maximum batch size of ${maxBatchSize}.`;
  } else if (fetchRequiredCount > 0) {
    const gate = evaluateBrightDataActivationGates({
      apiKey: effective.apiKey,
      settings: effective.settings,
      spend,
      requiredUnits: fetchRequiredCount,
    });
    if (!gate.ok) {
      blockedStatus = gate.status;
      blockedReason = gate.reason;
    }
  }

  let confirmationToken: string | null = null;
  if (fetchRequiredCount > 0 && !blockedStatus) {
    const requestHash = computeBrightDataRequestHash({
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      forceRefresh: Boolean(input.forceRefresh),
      keywords: previewItems
        .filter((i) => i.action === "fetch_required")
        .map((i) => i.keyword)
        .toSorted(),
    });
    confirmationToken = await issueBrightDataConfirmationToken({
      organizationId: context.organizationId,
      projectId: input.projectId,
      accountHash,
      operationType: "kgr_allintitle_count",
      requestHash,
      estimatedCost: fetchRequiredCount,
    });
  }

  return {
    selectedCount: uniqueItems.length,
    eligibleCount,
    cacheHits,
    missingVolumeExclusions,
    outsideRangeExclusions,
    estimatedUpstreamAttempts: fetchRequiredCount,
    maxPossibleCreditConsumption: fetchRequiredCount,
    availableDailyBudget,
    availableMonthlyBudget,
    canExecute: !blockedStatus && (fetchRequiredCount > 0 || cacheHits > 0),
    blockedStatus,
    blockedReason,
    confirmationToken,
    items: previewItems,
  };
}

export type ExecuteKgrEnrichmentResult = {
  results: Array<{ keyword: string; kgr: KeywordKgrData }>;
  creditsConsumed: number;
  cacheHits: number;
  upstreamAttempts: number;
  blockedStatus: KgrStatus | null;
  blockedReason: string | null;
};

export async function executeKgrEnrichment(
  input: {
    projectId: string;
    items: KgrHydrationRowInput[];
    locationCode: number;
    languageCode: string;
    forceRefresh?: boolean;
    confirmedByUser: boolean;
    confirmationToken?: string | null;
    fetchImpl?: typeof fetch;
  },
  context: { organizationId: string },
): Promise<ExecuteKgrEnrichmentResult> {
  const uniqueItems = Array.from(
    new Map(
      input.items.map((item) => [item.keyword.normalize("NFC").trim(), item]),
    ).values(),
  );
  const countryCode = locationCodeToCountryCode(input.locationCode);

  const effective = await resolveEffectiveBrightDataConfig({
    organizationId: context.organizationId,
    projectId: input.projectId,
  });
  const accountHash = effective.apiKey
    ? buildBrightDataAccountHash(effective.apiKey)
    : "unconfigured";

  const hydrated = await hydrateCachedKgrForRows({
    projectId: input.projectId,
    rows: uniqueItems,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
  });

  const results: Array<{ keyword: string; kgr: KeywordKgrData }> = [];
  const toFetch: KgrHydrationRowInput[] = [];
  let cacheHits = 0;

  for (const item of uniqueItems) {
    const existing = hydrated.get(item.keyword);
    if (
      !countryCode ||
      item.searchVolume == null ||
      item.searchVolume <= 0 ||
      item.searchVolume > KGR_TRADITIONAL_VOLUME_MAX
    ) {
      results.push({
        keyword: item.keyword,
        kgr:
          existing ??
          buildNotCheckedKgr(item, input.locationCode, input.languageCode),
      });
      continue;
    }

    if (
      !input.forceRefresh &&
      existing &&
      existing.status === "AVAILABLE" &&
      !existing.isStale
    ) {
      cacheHits += 1;
      await recordBrightDataCacheHitEvent({
        organizationId: context.organizationId,
        accountHash,
        projectId: input.projectId,
        summary: `KGR cache hit for "${item.keyword}" (${input.locationCode}/${input.languageCode})`,
      });
      results.push({ keyword: item.keyword, kgr: existing });
      continue;
    }

    toFetch.push(item);
  }

  if (toFetch.length === 0) {
    return {
      results,
      creditsConsumed: 0,
      cacheHits,
      upstreamAttempts: 0,
      blockedStatus: null,
      blockedReason: null,
    };
  }

  if (!input.confirmedByUser || !input.confirmationToken) {
    return {
      results: [
        ...results,
        ...toFetch.map((item) => ({
          keyword: item.keyword,
          kgr:
            hydrated.get(item.keyword) ??
            buildNotCheckedKgr(item, input.locationCode, input.languageCode),
        })),
      ],
      creditsConsumed: 0,
      cacheHits,
      upstreamAttempts: 0,
      blockedStatus: "NOT_CHECKED",
      blockedReason:
        "Explicit user confirmation and token are required for live KGR checks.",
    };
  }

  if (toFetch.length > effective.settings.maxBatchSize) {
    return {
      results,
      creditsConsumed: 0,
      cacheHits,
      upstreamAttempts: 0,
      blockedStatus: "BUDGET_EXHAUSTED",
      blockedReason: `Requested ${toFetch.length} live lookups exceeds maxBatchSize (${effective.settings.maxBatchSize}).`,
    };
  }

  const requestHash = computeBrightDataRequestHash({
    projectId: input.projectId,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    forceRefresh: Boolean(input.forceRefresh),
    keywords: toFetch.map((i) => i.keyword).toSorted(),
  });

  const tokenOk = await verifyAndConsumeBrightDataConfirmationToken({
    token: input.confirmationToken,
    organizationId: context.organizationId,
    projectId: input.projectId,
    accountHash,
    operationType: "kgr_allintitle_count",
    requestHash,
  });

  if (!tokenOk) {
    return {
      results,
      creditsConsumed: 0,
      cacheHits,
      upstreamAttempts: 0,
      blockedStatus: "AUTH_REQUIRED",
      blockedReason:
        "Invalid, expired, or already-used KGR confirmation token.",
    };
  }

  const gate = evaluateBrightDataActivationGates({
    apiKey: effective.apiKey,
    settings: effective.settings,
  });
  if (!gate.ok || !effective.apiKey || !countryCode) {
    return {
      results: [
        ...results,
        ...toFetch.map((item) => ({
          keyword: item.keyword,
          kgr: calculateKgr({
            allintitleCount: null,
            monthlySearchVolume: item.searchVolume,
            countStatus: gate.ok ? "MARKET_MISMATCH" : gate.status,
            countReason: gate.ok ? "UNSUPPORTED_MARKET" : gate.reason,
          }),
        })),
      ],
      creditsConsumed: 0,
      cacheHits,
      upstreamAttempts: 0,
      blockedStatus: gate.ok ? "MARKET_MISMATCH" : gate.status,
      blockedReason: gate.ok ? "Unsupported market." : gate.reason,
    };
  }

  const provider = new BrightDataKgrCountProvider({
    apiKey: effective.apiKey,
    zone: effective.settings.zone,
    fetchImpl: input.fetchImpl,
  });

  let creditsConsumed = 0;
  let upstreamAttempts = 0;
  let haltedStatus: KgrStatus | null = null;
  let haltedReason: string | null = null;

  for (const item of toFetch) {
    if (haltedStatus) {
      results.push({
        keyword: item.keyword,
        kgr:
          hydrated.get(item.keyword) ??
          calculateKgr({
            allintitleCount: null,
            monthlySearchVolume: item.searchVolume,
            countStatus: haltedStatus,
            countReason: haltedReason,
          }),
      });
      continue;
    }

    const fetchResult = await fetchAndPersistSingleKgr({
      item,
      projectId: input.projectId,
      organizationId: context.organizationId,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      countryCode,
      accountHash,
      effective,
      confirmationToken: input.confirmationToken,
      provider,
      prior: hydrated.get(item.keyword),
    });
    results.push({ keyword: item.keyword, kgr: fetchResult.kgr });
    creditsConsumed += fetchResult.creditsDelta;
    upstreamAttempts += fetchResult.attemptsDelta;
    if (fetchResult.haltedStatus) {
      haltedStatus = fetchResult.haltedStatus;
      haltedReason = fetchResult.haltedReason;
    }
  }

  return {
    results,
    creditsConsumed,
    cacheHits,
    upstreamAttempts,
    blockedStatus: haltedStatus,
    blockedReason: haltedReason,
  };
}

async function fetchAndPersistSingleKgr(params: {
  item: KgrHydrationRowInput;
  projectId: string;
  organizationId: string;
  locationCode: number;
  languageCode: string;
  countryCode: string;
  accountHash: string;
  effective: Awaited<ReturnType<typeof resolveEffectiveBrightDataConfig>>;
  confirmationToken: string;
  provider: BrightDataKgrCountProvider;
  prior: KeywordKgrData | undefined;
}): Promise<{
  kgr: KeywordKgrData;
  creditsDelta: number;
  attemptsDelta: number;
  haltedStatus: KgrStatus | null;
  haltedReason: string | null;
}> {
  const {
    item,
    projectId,
    organizationId,
    locationCode,
    languageCode,
    countryCode,
    accountHash,
    effective,
    confirmationToken,
    provider,
    prior,
  } = params;

  const validation = validateBrightDataRequestPayload({
    apiKey: effective.apiKey ?? "",
    zone: effective.settings.zone,
    keyword: item.keyword,
    countryCode,
    languageCode,
  });
  if (!validation.ok) {
    await recordBrightDataValidationRejectedEvent({
      organizationId,
      accountHash,
      projectId,
      summary: `Local validation failed for "${item.keyword}": ${validation.reason}`,
    });
    return {
      kgr: calculateKgr({
        allintitleCount: null,
        monthlySearchVolume: item.searchVolume,
        countStatus: "PROVIDER_ERROR",
        countReason: validation.reason,
      }),
      creditsDelta: 0,
      attemptsDelta: 0,
      haltedStatus: null,
      haltedReason: null,
    };
  }

  const cacheKey = await buildKgrCountCacheKey({
    provider: "brightdata",
    keyword: item.keyword,
    countryCode,
    locationCode,
    languageCode,
  });

  const dedupKey = `${accountHash}:${cacheKey}`;
  try {
    const reservation = await reserveBrightDataCredits({
      organizationId,
      projectId,
      accountHash,
      apiKey: effective.apiKey ?? "",
      settings: effective.settings,
      requestFingerprint: dedupKey,
      confirmationToken,
      cacheKey,
      units: 1,
    });

    await enforceBrightDataRateSpacing(accountHash, "request", 1000);
    const fetchRes = await deduplicateBrightDataRequest(dedupKey, () =>
      provider.fetchAllintitleCount({
        keyword: item.keyword,
        countryCode,
        locationCode,
        languageCode,
      }),
    );

    if (
      fetchRes.status === "AVAILABLE" &&
      fetchRes.allintitleCount !== null &&
      fetchRes.provenance
    ) {
      await commitBrightDataReservation({
        reservation,
        summary: `Bright Data KGR count=${fetchRes.allintitleCount} for "${item.keyword}" (${countryCode}/${languageCode})`,
      });

      const observedAt =
        fetchRes.provenance.observedAt ?? new Date().toISOString();
      const expiresAt = new Date(
        Date.parse(observedAt) + effective.settings.cacheTtlSeconds * 1000,
      ).toISOString();

      await saveCachedKgrCount(
        {
          provider: "brightdata",
          keyword: item.keyword.normalize("NFC").trim(),
          outboundQuery: validation.outboundQuery,
          countryCode,
          locationCode,
          languageCode,
          searchEngine: "google",
          device: "desktop",
          allintitleCount: fetchRes.allintitleCount,
          observedAt,
          confidence:
            fetchRes.confidence === "unavailable"
              ? "medium"
              : fetchRes.confidence,
        },
        effective.settings.cacheTtlSeconds,
      );

      await KgrObservationRepository.upsertValidObservation({
        projectId,
        keyword: item.keyword,
        outboundQuery: validation.outboundQuery,
        countryCode,
        locationCode,
        languageCode,
        allintitleCount: fetchRes.allintitleCount,
        provider: "brightdata",
        observedAt,
        expiresAt,
        confidence: fetchRes.confidence,
        providerAccountHash: accountHash,
        querySemanticsVersion: KGR_QUERY_SEMANTICS_VERSION,
      });

      return {
        kgr: calculateKgr({
          allintitleCount: fetchRes.allintitleCount,
          monthlySearchVolume: item.searchVolume,
          volumeFreshness: normalizeVolumeFreshness(
            item.volumeObservedAt,
            item.volumeFreshness,
          ),
          expectedCountryCode: countryCode,
          expectedLocationCode: locationCode,
          expectedLanguageCode: languageCode,
          countProvenance: fetchRes.provenance,
          volumeProvenance: {
            source: item.volumeSource ?? null,
            keyword: item.keyword,
            countryCode,
            locationCode,
            languageCode,
            observedAt: item.volumeObservedAt ?? null,
            freshness: normalizeVolumeFreshness(
              item.volumeObservedAt,
              item.volumeFreshness,
            ),
          },
          cacheStatus: "miss",
        }),
        creditsDelta: 1,
        attemptsDelta: 1,
        haltedStatus: null,
        haltedReason: null,
      };
    }

    if (fetchRes.nonChargeEvidence) {
      await releaseBrightDataReservation({
        reservation,
        reason: `Non-charge provider failure: ${fetchRes.status} (${fetchRes.reason ?? "none"})`,
      });
    } else {
      await markBrightDataReservationUncertain({
        reservation,
        errorMessage: fetchRes.reason ?? fetchRes.status,
        summary: `Uncertain charge on "${item.keyword}": ${fetchRes.status} (${fetchRes.reason ?? "unknown"})`,
      });
    }

    await KgrObservationRepository.recordFailedAttemptPreservingLastValid({
      projectId,
      keyword: item.keyword,
      outboundQuery: validation.outboundQuery,
      countryCode,
      locationCode,
      languageCode,
      provider: "brightdata",
      providerAccountHash: accountHash,
      querySemanticsVersion: KGR_QUERY_SEMANTICS_VERSION,
      attemptStatus: fetchRes.status,
      errorReason: fetchRes.reason,
    });

    const shouldHalt =
      fetchRes.status === "AUTH_REQUIRED" ||
      fetchRes.status === "RATE_LIMITED" ||
      !fetchRes.nonChargeEvidence;
    const haltedStatus: KgrStatus | null = shouldHalt
      ? !fetchRes.nonChargeEvidence
        ? "BILLING_UNCERTAIN"
        : fetchRes.status
      : null;

    const kgr: KeywordKgrData =
      prior && prior.allintitleCount !== null
        ? {
            ...prior,
            status: "STALE",
            isStale: true,
            cacheStatus: "stale",
            reason: fetchRes.reason ?? fetchRes.status,
          }
        : calculateKgr({
            allintitleCount: null,
            monthlySearchVolume: item.searchVolume,
            countStatus: fetchRes.status,
            countReason: fetchRes.reason,
          });

    return {
      kgr,
      creditsDelta: 0,
      attemptsDelta: 1,
      haltedStatus,
      haltedReason: shouldHalt ? fetchRes.reason : null,
    };
  } catch (err) {
    if (err instanceof BrightDataQuotaError) {
      return {
        kgr: calculateKgr({
          allintitleCount: null,
          monthlySearchVolume: item.searchVolume,
          countStatus: err.code,
          countReason: err.message,
        }),
        creditsDelta: 0,
        attemptsDelta: 0,
        haltedStatus: err.code,
        haltedReason: err.message,
      };
    }
    throw err;
  }
}
