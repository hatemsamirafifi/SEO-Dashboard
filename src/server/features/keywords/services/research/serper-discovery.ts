/* eslint-disable eslint/max-lines */
import { resolveEffectiveSerpProviderConfig } from "@/server/features/settings/services/SerpProviderSettingsService";
import { getProviderCircuitView } from "@/server/features/serp/circuitBreaker";
import {
  fetchSerperAutocomplete,
  normalizeSerperQuery,
  resolveSerperMarket,
  SerperAutocompleteError,
} from "@/server/lib/serper/autocomplete";
import {
  buildSerperAccountHash,
  buildSerperAutocompleteCacheKey,
  commitSerperReservation,
  computeSerperRequestHash,
  deduplicateSerperRequest,
  enforceSerperRateSpacing,
  getCachedOrStaleSerperAutocomplete,
  getCachedSerperAutocomplete,
  getSerperAccountAndOrgSpendAsync,
  hasVerifiedSerperNonChargeEvidence,
  issueSerperConfirmationToken,
  markSerperReservationUncertain,
  recordSerperCacheHitEvent,
  releaseSerperReservation,
  reserveSerperCredits,
  saveCachedSerperAutocomplete,
  verifyAndConsumeSerperConfirmationToken,
} from "@/server/lib/serper/credits";
import type { SerperAutocompleteResult } from "@/server/lib/serper/types";
import { getCached, setCached } from "@/server/lib/r2-cache";
import { AppError } from "@/server/lib/errors";
import { scoreKeywordRelevance } from "@/shared/keyword-relevance";
import type { KeywordResearchRow } from "@/types/keywords";

export type SerperDiscoveryStatusResult = {
  query: string;
  isCached: boolean;
  cachedResult: SerperAutocompleteResult | null;
  rows: KeywordResearchRow[];
  cost: number;
  configured: boolean;
  enabled: boolean;
  canFetch: boolean;
  confirmationToken: string | null;
  reason:
    | "CACHED"
    | "READY"
    | "NOT_CONFIGURED"
    | "DISABLED"
    | "UNSUPPORTED_MARKET"
    | "QUOTA_EXHAUSTED"
    | "CIRCUIT_OPEN";
  message: string;
};

export function mapSerperAutocompleteToRows(
  result: SerperAutocompleteResult,
): KeywordResearchRow[] {
  return result.suggestions.map((s) => {
    const rel = scoreKeywordRelevance(s.value, result.seedKeyword, result.hl);
    return {
      keyword: s.value,
      searchVolume: null,
      trend: [],
      keywordDifficulty: null,
      cpc: null,
      competition: null,
      intent: null,
      matchType: rel.matchType,
      relevanceScore: rel.relevanceScore,
      relevanceTier: rel.relevanceTier,
      isWeaklyRelated: rel.relevanceTier === "low",
      attribution: [
        {
          source: "serper",
          keyword: s.value,
          observedAt: result.fetchedAt,
          cacheStatus: result.fromCache ? "hit" : "miss",
          confidence: "observed",
        },
      ],
    };
  });
}

function indexCacheKey(organizationId: string, projectId: string): string {
  return `serper:autocomplete:index:org=${organizationId}:proj=${projectId}`;
}

export type SerperCachedIndexEntry = {
  cacheKey: string;
  seedKeyword: string;
  normalizedQuery: string;
  locationCode: number;
  gl: string;
  hl: string;
  fetchedAt: string;
  count: number;
};

async function recordSerperCacheIndex(
  organizationId: string,
  projectId: string,
  cacheKey: string,
  result: SerperAutocompleteResult,
): Promise<void> {
  try {
    const key = indexCacheKey(organizationId, projectId);
    const rawExisting = await getCached(key);
    const existing = Array.isArray(rawExisting)
      ? (rawExisting as SerperCachedIndexEntry[])
      : [];
    const entry: SerperCachedIndexEntry = {
      cacheKey,
      seedKeyword: result.seedKeyword,
      normalizedQuery: result.normalizedQuery,
      locationCode: result.locationCode,
      gl: result.gl,
      hl: result.hl,
      fetchedAt: result.fetchedAt,
      count: result.suggestions.length,
    };
    const next = [
      entry,
      ...existing.filter((e) => e.cacheKey !== cacheKey),
    ].slice(0, 50);
    await setCached(key, next, 30 * 86400);
  } catch {
    // best-effort index update
  }
}

export type CachedSerperAutocompleteSnapshot = SerperAutocompleteResult & {
  stale?: boolean;
};

export async function listCachedSerperAutocompleteForProject(input: {
  organizationId: string;
  projectId: string;
}): Promise<CachedSerperAutocompleteSnapshot[]> {
  try {
    const rawEntries = await getCached(
      indexCacheKey(input.organizationId, input.projectId),
    );
    const entries = Array.isArray(rawEntries)
      ? (rawEntries as SerperCachedIndexEntry[])
      : [];
    const results = await Promise.all(
      entries.slice(0, 20).map(async (e) => {
        const hit = await getCachedOrStaleSerperAutocomplete(e.cacheKey);
        if (hit) {
          return { ...hit.result, stale: hit.isStale };
        }
        const fallback = await getCachedSerperAutocomplete(e.cacheKey);
        return fallback ? { ...fallback, stale: false } : null;
      }),
    );
    return results.filter((r): r is NonNullable<typeof r> => r !== null);
  } catch {
    return [];
  }
}

export async function checkSerperDiscoveryStatus(
  input: {
    projectId: string;
    query: string;
    locationCode: number;
    languageCode: string;
  },
  context: { organizationId: string },
): Promise<SerperDiscoveryStatusResult> {
  const normalizedQuery = normalizeSerperQuery(input.query);
  const market = resolveSerperMarket(input.locationCode, input.languageCode);
  if (!market) {
    return {
      query: normalizedQuery,
      isCached: false,
      cachedResult: null,
      rows: [],
      cost: 0,
      configured: false,
      enabled: false,
      canFetch: false,
      confirmationToken: null,
      reason: "UNSUPPORTED_MARKET",
      message: `Serper Autocomplete does not support locationCode=${input.locationCode}.`,
    };
  }

  const config = await resolveEffectiveSerpProviderConfig({
    provider: "serper",
    organizationId: context.organizationId,
    projectId: input.projectId,
  });
  const accountHash = config.apiKey
    ? buildSerperAccountHash(config.apiKey)
    : "unconfigured";

  const cacheKey = buildSerperAutocompleteCacheKey({
    organizationId: context.organizationId,
    accountHash,
    gl: market.gl,
    hl: market.hl,
    normalizedQuery,
  });

  const cached = await getCachedSerperAutocomplete(cacheKey);
  if (cached) {
    return {
      query: normalizedQuery,
      isCached: true,
      cachedResult: cached,
      rows: mapSerperAutocompleteToRows(cached),
      cost: 0,
      configured: config.configured,
      enabled: config.enabled && config.featureFlags.autocompleteDiscovery,
      canFetch: true,
      confirmationToken: null,
      reason: "CACHED",
      message: "Cached Serper Autocomplete suggestions available (0 credits).",
    };
  }

  if (!config.configured || !config.apiKey) {
    return {
      query: normalizedQuery,
      isCached: false,
      cachedResult: null,
      rows: [],
      cost: 1,
      configured: false,
      enabled: false,
      canFetch: false,
      confirmationToken: null,
      reason: "NOT_CONFIGURED",
      message: "Serper API key is not configured.",
    };
  }

  if (!config.enabled || !config.featureFlags.autocompleteDiscovery) {
    return {
      query: normalizedQuery,
      isCached: false,
      cachedResult: null,
      rows: [],
      cost: 1,
      configured: true,
      enabled: false,
      canFetch: false,
      confirmationToken: null,
      reason: "DISABLED",
      message: !config.enabled
        ? "Serper.dev is disabled in Organization Settings."
        : "Serper Autocomplete Discovery is disabled by default. Enable it in Organization Settings.",
    };
  }

  const circuit = getProviderCircuitView({
    provider: "serper",
    organizationId: context.organizationId,
    projectId: config.source === "project" ? input.projectId : null,
    credentialFingerprint: accountHash,
  });
  if (circuit.state === "open") {
    return {
      query: normalizedQuery,
      isCached: false,
      cachedResult: null,
      rows: [],
      cost: 1,
      configured: true,
      enabled: true,
      canFetch: false,
      confirmationToken: null,
      reason: "CIRCUIT_OPEN",
      message: `Serper circuit breaker is open (${circuit.reason ?? "unavailable"}).`,
    };
  }

  const spend = await getSerperAccountAndOrgSpendAsync({
    organizationId: context.organizationId,
    accountHash,
  });
  const acctDailyInUse =
    spend.account.dailySpent +
    spend.account.dailyReserved +
    spend.account.dailyUncertain;
  const acctMonthlyInUse =
    spend.account.monthlySpent +
    spend.account.monthlyReserved +
    spend.account.monthlyUncertain;
  if (
    acctDailyInUse + 1 > config.creditSettings.dailyLimit ||
    acctMonthlyInUse + 1 > config.creditSettings.monthlyLimit
  ) {
    return {
      query: normalizedQuery,
      isCached: false,
      cachedResult: null,
      rows: [],
      cost: 1,
      configured: true,
      enabled: true,
      canFetch: false,
      confirmationToken: null,
      reason: "QUOTA_EXHAUSTED",
      message: "Serper daily or monthly budget cap reached.",
    };
  }

  const requestHash = computeSerperRequestHash({
    gl: market.gl,
    hl: market.hl,
    normalizedQuery,
  });
  const confirmationToken = await issueSerperConfirmationToken({
    organizationId: context.organizationId,
    projectId: input.projectId,
    accountHash,
    operationType: "autocomplete_lookup",
    requestHash,
    estimatedCost: 1,
  });

  return {
    query: normalizedQuery,
    isCached: false,
    cachedResult: null,
    rows: [],
    cost: 1,
    configured: true,
    enabled: true,
    canFetch: true,
    confirmationToken,
    reason: "READY",
    message: "Ready to fetch 1 Serper Autocomplete request (1 query credit).",
  };
}

export async function runSerperAutocompleteDiscovery(
  input: {
    projectId: string;
    query: string;
    locationCode: number;
    languageCode: string;
    confirmedByUser?: boolean;
    confirmationToken?: string;
    fetchFn?: typeof fetch;
  },
  context: { organizationId: string },
): Promise<{
  result: SerperAutocompleteResult;
  rows: KeywordResearchRow[];
  creditsConsumed: number;
}> {
  const normalizedQuery = normalizeSerperQuery(input.query);
  const market = resolveSerperMarket(input.locationCode, input.languageCode);
  if (!market) {
    throw new AppError(
      "VALIDATION_ERROR",
      `Unsupported Serper market locationCode=${input.locationCode}.`,
    );
  }

  const config = await resolveEffectiveSerpProviderConfig({
    provider: "serper",
    organizationId: context.organizationId,
    projectId: input.projectId,
  });
  const accountHash = config.apiKey
    ? buildSerperAccountHash(config.apiKey)
    : "unconfigured";

  const cacheKey = buildSerperAutocompleteCacheKey({
    organizationId: context.organizationId,
    accountHash,
    gl: market.gl,
    hl: market.hl,
    normalizedQuery,
  });

  const cached = await getCachedSerperAutocomplete(cacheKey);
  if (cached) {
    await recordSerperCacheHitEvent({
      organizationId: context.organizationId,
      accountHash,
      projectId: input.projectId,
      operationType: "autocomplete_lookup",
      summary: `Cache hit for Serper Autocomplete "${normalizedQuery}" (${market.gl}/${market.hl})`,
    });
    return {
      result: cached,
      rows: mapSerperAutocompleteToRows(cached),
      creditsConsumed: 0,
    };
  }

  if (!config.configured || !config.apiKey) {
    throw new AppError("FORBIDDEN", "Serper API key is not configured.");
  }
  if (!config.enabled || !config.featureFlags.autocompleteDiscovery) {
    throw new AppError(
      "FORBIDDEN",
      "Serper Autocomplete Discovery is disabled in Organization Settings.",
    );
  }
  if (!input.confirmedByUser) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Explicit user confirmation is required before running an uncached Serper Autocomplete request.",
    );
  }

  const requestHash = computeSerperRequestHash({
    gl: market.gl,
    hl: market.hl,
    normalizedQuery,
  });
  try {
    await verifyAndConsumeSerperConfirmationToken({
      token: input.confirmationToken,
      organizationId: context.organizationId,
      projectId: input.projectId,
      accountHash,
      operationType: "autocomplete_lookup",
      requestHash,
    });
  } catch (err) {
    throw new AppError(
      "VALIDATION_ERROR",
      err instanceof Error ? err.message : "Confirmation verification failed.",
    );
  }

  const apiKey = config.apiKey;
  return deduplicateSerperRequest(cacheKey, async () => {
    const reservation = await reserveSerperCredits({
      organizationId: context.organizationId,
      accountHash,
      projectId: input.projectId,
      operationType: "autocomplete_lookup",
      units: 1,
      requestFingerprint: cacheKey,
      confirmationToken: input.confirmationToken ?? null,
      cacheKey,
      creditSettings: config.creditSettings,
    });

    try {
      await enforceSerperRateSpacing(accountHash, "autocomplete");
      const result = await fetchSerperAutocomplete(
        {
          query: normalizedQuery,
          locationCode: market.locationCode,
          languageCode: market.hl,
        },
        { apiKey, fetchFn: input.fetchFn },
      );

      await commitSerperReservation({
        reservation,
        summary: `Serper Autocomplete "${normalizedQuery}" (${market.gl}/${market.hl}): ${result.suggestions.length} suggestions`,
      });
      await saveCachedSerperAutocomplete(
        cacheKey,
        result,
        config.creditSettings.cacheTtlSeconds,
      );
      await recordSerperCacheIndex(
        context.organizationId,
        input.projectId,
        cacheKey,
        result,
      );

      return {
        result,
        rows: mapSerperAutocompleteToRows(result),
        creditsConsumed: 1,
      };
    } catch (err) {
      const isVerifiedNonCharge =
        err instanceof SerperAutocompleteError &&
        hasVerifiedSerperNonChargeEvidence({
          status: err.status,
          body: err.responseBody ?? "",
          code: err.code,
        });
      if (isVerifiedNonCharge) {
        await releaseSerperReservation(reservation.id, err.message);
      } else {
        await markSerperReservationUncertain({
          reservation,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
      throw err;
    }
  });
}
