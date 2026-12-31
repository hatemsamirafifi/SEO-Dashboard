import { passthroughSchema } from "./cache-service";
import { SeoCacheService, isKeywordCacheDataType } from "./cache-service";
import { singleFlight } from "./single-flight";
import {
  assertDataforseoBudgetAvailable,
  recordCacheHit,
  recordCacheMiss,
  recordDataforseoCall,
  recordFreeProviderCall,
  logRequest,
} from "./cost-tracker";
import {
  BudgetExceededError,
  ProviderUnavailableError,
  ProviderUnsupportedError,
} from "./errors";
import { getProviderFeatureFlags } from "./config";
import { traceCacheDecision, traceProviderCall } from "./trace";
import { isTransientOutageError } from "./transient-outage";
import type {
  SEODataDiagnostics,
  SEODataProvider,
  SEODataRequest,
  SEODataResponse,
  SEODataType,
  SEOFirstPartyError,
} from "./types";
import type { ZodTypeAny } from "zod";

const providerDiagnosticsMap = new WeakMap<object, SEODataDiagnostics>();

/** Attach safe, non-sensitive diagnostics to a provider's returned payload
 *  without mutating the cached JSON shape. */
export function attachProviderDiagnostics(
  payload: unknown,
  diagnostics: SEODataDiagnostics,
): void {
  if (typeof payload === "object" && payload !== null) {
    providerDiagnosticsMap.set(payload, diagnostics);
  }
}

export function getProviderDiagnostics(
  payload: unknown,
): SEODataDiagnostics | undefined {
  if (typeof payload === "object" && payload !== null) {
    return providerDiagnosticsMap.get(payload);
  }
  return undefined;
}

/** The serving provider's fetch timestamp when the payload itself carries
 *  one (planner envelopes do; legacy DFS wraps it under `_meta`). */
function payloadFetchedAt(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  if ("fetchedAt" in data && typeof data.fetchedAt === "string") {
    return data.fetchedAt;
  }
  if (
    !("_meta" in data) ||
    typeof data._meta !== "object" ||
    data._meta === null ||
    !("fetchedAt" in data._meta) ||
    typeof data._meta.fetchedAt !== "string"
  ) {
    return undefined;
  }
  return data._meta.fetchedAt;
}

/** Structural guard for the sanitized first-party failure a provider
 *  attached to its own thrown error (drafted by the provider layer; the
 *  router never imports provider internals for this). */
function isSeoFirstPartyError(value: unknown): value is SEOFirstPartyError {
  return (
    typeof value === "object" &&
    value !== null &&
    "provider" in value &&
    typeof value.provider === "string" &&
    "errorClass" in value &&
    typeof value.errorClass === "string" &&
    "message" in value &&
    typeof value.message === "string" &&
    "retryable" in value &&
    typeof value.retryable === "boolean"
  );
}

/** Reads the sanitized first-party failure from a thrown error. Anything
 *  else returns null. */
function firstPartyMetaFromError(error: unknown): SEOFirstPartyError | null {
  if (
    typeof error !== "object" ||
    error === null ||
    !("firstPartyError" in error) ||
    !isSeoFirstPartyError(error.firstPartyError)
  ) {
    return null;
  }
  return error.firstPartyError;
}

/**
 * The priority order of providers for each data type. The first provider that
 * `supports()` the request and is enabled (feature flag) is tried first.
 *
 * TOOL-SPECIFIC EXCEPTION (get_domain_overview / DomainService.getOverview):
 * the order is DataForSEO → internal, the inverse of the free-first default.
 * Domain overview is a paid-intelligence product: when no fresh R2-cache entry
 * exists (the cache check above this walk still runs FIRST and avoids the
 * paid call on a hit), DataForSEO is the PRIMARY source and internal
 * snapshots serve only as the failure fallback. This is intentional and
 * scoped to this data type alone — every other type keeps the free-first
 * order below (do not "fix" this back to internal-first; see the
 * get_domain_overview tool description and its tests).
 *
 * This is the deterministic provider routing policy.
 */
const PROVIDER_PRIORITY: Record<SEODataType, string[]> = {
  keyword_ideas: ["google_ads", "seranking", "internal", "dataforseo"],
  keyword_metrics: ["google_ads", "seranking", "internal", "dataforseo"],
  serp: ["internal", "serp_resolver", "dataforseo"],
  domain_keywords: ["seranking", "internal", "dataforseo"],
  domain_overview: ["seranking", "dataforseo", "internal"],
  domain_pages: ["seranking", "internal", "dataforseo"],
  competitors: ["seranking", "internal", "dataforseo"],
  backlinks: ["seranking", "internal", "dataforseo"],
  // Competitive enrichment targets are external competitor domains — never
  // internal data. SE Ranking and DataForSEO are the sources (spec 007); the internal
  // provider's own-domain snapshots must never answer for a competitor.
  competitive_metrics: ["seranking", "dataforseo"],
  site_audit: ["local_crawler", "dataforseo"],
  search_console: ["gsc"],
  bing_search_performance: ["bing_webmaster"],
};

/**
 * The central data router. Every SEO data request goes through this layer.
 *
 * Flow:
 * 1. Check cache → return on hit
 * 2. Try free/internal providers in priority order
 * 3. Fall back to DataForSEO (paid) if no free provider succeeds
 * 4. Cache the result
 * 5. Log structured request entry
 *
 * Provider selection logic lives here and nowhere else.
 */
export class DataRouter {
  private providers: Map<string, SEODataProvider> = new Map();

  /** Register a provider by its `name`. */
  register(provider: SEODataProvider): void {
    this.providers.set(provider.name, provider);
  }

  /**
   * Route a data request through cache → free providers → DataForSEO fallback.
   * Returns a structured response with provider/cache metadata.
   */
  async route<T = unknown>(
    request: SEODataRequest,
    schema: ZodTypeAny = passthroughSchema,
  ): Promise<SEODataResponse<T>> {
    const startTime = Date.now();
    const requestId = crypto.randomUUID();
    const flags = await getProviderFeatureFlags();

    // If the router is disabled, call the primary enabled provider directly
    if (!flags.routerEnabled && !request.onlyProvider) {
      const primary = flags.serankingEnabled
        ? this.providers.get("seranking")
        : flags.dataforseoEnabled && !request.excludeDataforseo
          ? this.providers.get("dataforseo")
          : undefined;
      if (primary && primary.supports(request)) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- provider returns unknown; caller types it
        const data = (await primary.get(request)) as T;
        const diagnostics = getProviderDiagnostics(data);
        return {
          dataType: request.dataType,
          provider: primary.name,
          data,
          fromCache: false,
          durationMs: Date.now() - startTime,
          attemptedProviders: [primary.name],
          ...(diagnostics !== undefined ? { diagnostics } : {}),
        };
      }
    }

    if (
      request.onlyProvider &&
      !isProviderEnabled(request.onlyProvider, flags)
    ) {
      throw new ProviderUnavailableError(
        request.onlyProvider,
        "Provider is disabled.",
      );
    }

    // 1. Cache check
    const isKeywordFlow = isKeywordCacheDataType(request.dataType);
    // Keyword flows keep provenance for their callers: the provider that
    // actually produced the fresh payload, and a sanitized first-party
    // failure to surface when the walk fell back after a first-party miss.
    // Boxed so control-flow analysis cannot narrow these to their
    // initializers — the fetcher closure below writes them invisibly to it.
    const serving: {
      provider: string | null;
      fetchedAt: string | undefined;
      firstPartyFailure: SEOFirstPartyError | null;
      attemptedProviders: string[];
      diagnostics: SEODataDiagnostics | undefined;
    } = {
      provider: null,
      fetchedAt: undefined,
      firstPartyFailure: null,
      attemptedProviders: [],
      diagnostics: undefined,
    };

    // Keyword flows honor the caller's maxAgeSeconds against the cached
    // envelope's fetch timestamp (0 = always fresh; undefined falls back to
    // the data-type TTL). Non-keyword flows pass undefined and keep the
    // configured TTL behavior.
    let cacheResult;
    try {
      cacheResult = await SeoCacheService.getOrFetch<T>(
        request,
        schema,
        async (cacheKey) => {
          const priority = request.onlyProvider
            ? [request.onlyProvider]
            : PROVIDER_PRIORITY[request.dataType];
          let lastError: unknown = null;
          // The FIRST provider's real failure (402/429/5xx/network) must survive
          // the walk: when a later fallback provider merely has no data
          // (ProviderUnsupportedError), that "no data" signal must not mask
          // the primary's error — otherwise a DataForSEO 402 with an empty
          // internal snapshot would surface as a generic unavailable error
          // and break the recovery policy (no-retry on credits).
          let primaryError: unknown = null;

          for (const providerName of priority) {
            if (request.excludeDataforseo && providerName === "dataforseo")
              continue;
            // Skip disabled providers
            if (!isProviderEnabled(providerName, flags)) continue;

            const provider = this.providers.get(providerName);
            if (!provider) continue;
            if (!provider.supports(request)) continue;

            try {
              const data = await singleFlight(cacheKey, async () => {
                serving.attemptedProviders.push(providerName);
                const payload = await traceProviderCall(providerName, () =>
                  provider.get(request),
                );
                if (
                  providerName !== "dataforseo" &&
                  providerName !== "seranking"
                ) {
                  recordFreeProviderCall(providerName);
                }
                await SeoCacheService.set(request, cacheKey, payload, {
                  provider: providerName,
                  fetchedAt:
                    payloadFetchedAt(payload) ?? new Date().toISOString(),
                  diagnostics: getProviderDiagnostics(payload),
                });
                return payload;
              });

              serving.provider = providerName;
              serving.fetchedAt =
                payloadFetchedAt(data) ?? new Date().toISOString();
              serving.diagnostics = getProviderDiagnostics(data);

              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- provider returns unknown; caller types it
              return data as T;
            } catch (error) {
              if (isKeywordFlow) {
                const meta = firstPartyMetaFromError(error);
                if (meta) serving.firstPartyFailure = meta;
              }
              if (error instanceof ProviderUnsupportedError) {
                // Expected — try the next provider
                if (primaryError === null) lastError = error;
                continue;
              }
              if (error instanceof ProviderUnavailableError) {
                // Expected — try the next provider, record reason
                if (primaryError === null) lastError = error;
                continue;
              }
              if (error instanceof BudgetExceededError) {
                // Budget exceeded — do NOT try DataForSEO, return structured error
                logRequest({
                  requestId,
                  dataType: request.dataType,
                  provider: providerName,
                  cacheStatus: "miss",
                  fallback: false,
                  fallbackReason: "budget_exceeded",
                  durationMs: Date.now() - startTime,
                  success: false,
                });
                throw error;
              }
              // A real provider failure (billing, rate limit, upstream). Record
              // it as the primary error the walk should surface if no fallback
              // succeeds; later "no data" misses never overwrite it.
              if (primaryError === null) {
                primaryError = error;
                lastError = error;
              }
              continue;
            }
          }

          // No provider succeeded
          if (lastError) {
            throw lastError;
          }
          throw new ProviderUnavailableError(
            "router",
            `No provider available for ${request.dataType}`,
          );
        },
        // The planner flows declare their own freshness; an envelope older
        // than the caller's max age reads as a cache miss on the envelope
        // layer and the walk below picks a provider instead.
        isKeywordFlow ? request.maxAgeSeconds : undefined,
      );
    } catch (error) {
      if (
        isKeywordFlow &&
        request.maxAgeSeconds !== 0 &&
        isTransientOutageError(error)
      ) {
        const stale = await SeoCacheService.getStaleKeywordEnvelope<T>(
          request,
          schema,
        );
        if (stale) {
          recordCacheHit();
          traceCacheDecision(true);
          const response: SEODataResponse<T> = {
            dataType: request.dataType,
            provider: stale.cacheProvider,
            data: stale.data,
            fromCache: true,
            isStale: true,
            fallbackReason: "stale_cache_on_outage",
            durationMs: Date.now() - startTime,
            attemptedProviders: serving.attemptedProviders,
            diagnostics: stale.diagnostics,
            fetchedAt: stale.fetchedAt,
          };
          logRequest({
            requestId,
            dataType: request.dataType,
            provider: stale.cacheProvider,
            cacheStatus: "hit",
            fallback: true,
            fallbackReason: "stale_cache_on_outage",
            durationMs: response.durationMs,
            success: true,
          });
          return response;
        }
      }
      throw error;
    }

    if (cacheResult.fromCache) {
      recordCacheHit();
      traceCacheDecision(true);
    } else {
      recordCacheMiss();
      traceCacheDecision(false);
    }

    // Keyword flows declare the REAL serving provider (the planner that won
    // the walk, the cached provenance on a hit, or DataForSEO on fallback);
    // every other flow keeps the stable "provider" / "cache" literals their
    // consumers already depend on.
    const providerLabel = isKeywordFlow
      ? cacheResult.fromCache
        ? (cacheResult.cacheProvider ?? "cache")
        : (serving.provider ?? "provider")
      : cacheResult.fromCache
        ? "cache"
        : "provider";
    const fetchedAt = isKeywordFlow
      ? cacheResult.fromCache
        ? cacheResult.fetchedAt
        : serving.fetchedAt
      : undefined;
    const firstPartyError =
      !cacheResult.fromCache &&
      isKeywordFlow &&
      serving.firstPartyFailure !== null &&
      serving.provider !== null &&
      serving.provider !== serving.firstPartyFailure.provider
        ? serving.firstPartyFailure
        : undefined;

    const response: SEODataResponse<T> = {
      dataType: request.dataType,
      provider: providerLabel,
      data: cacheResult.data,
      fromCache: cacheResult.fromCache,
      durationMs: Date.now() - startTime,
      attemptedProviders: cacheResult.fromCache
        ? []
        : serving.attemptedProviders,
      diagnostics: cacheResult.diagnostics ?? serving.diagnostics,
      ...(fetchedAt !== undefined ? { fetchedAt } : {}),
      ...(firstPartyError !== undefined ? { firstPartyError } : {}),
    };

    logRequest({
      requestId,
      dataType: request.dataType,
      provider: providerLabel,
      cacheStatus: cacheResult.fromCache ? "hit" : "miss",
      fallback: !cacheResult.fromCache,
      durationMs: response.durationMs,
      success: true,
    });

    return response;
  }
}

function isProviderEnabled(
  name: string,
  flags: Awaited<ReturnType<typeof getProviderFeatureFlags>>,
): boolean {
  switch (name) {
    case "seranking":
      return flags.serankingEnabled;
    case "dataforseo":
      return flags.dataforseoEnabled;
    case "gsc":
      return flags.gscEnabled;
    case "google_ads":
      return flags.googleAdsEnabled;
    case "bing_webmaster":
      return flags.bingWebmasterEnabled;
    case "local_crawler":
      return flags.localCrawlerEnabled;
    case "internal":
      return true; // internal DB reads are always enabled
    default:
      return true;
  }
}

/**
 * Budget-guarded DataForSEO call wrapper. Used by the DataForSEO provider
 * implementation to enforce daily/monthly budget limits before making a call.
 */
export async function withBudgetGuard<T>(fn: () => Promise<T>): Promise<T> {
  await assertDataforseoBudgetAvailable();
  return fn();
}

export { recordDataforseoCall };
