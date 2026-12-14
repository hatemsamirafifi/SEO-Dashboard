import type { KeywordPlannerCachedObservation } from "@/server/lib/google-ads-keyword-planner/cache";
import { listCachedKeywordPlannerObservationsForScope } from "@/server/lib/google-ads-keyword-planner/cache";
import {
  DEFAULT_KEYWORD_PLANNER_CONFIG,
  type GoogleAdsKeywordPlannerConfig,
} from "@/server/lib/google-ads-keyword-planner/config";
import { loadStoredKeywordPlannerConfig } from "@/server/features/settings/services/GoogleAdsKeywordPlannerConfigStore";
import { normalizeSubmittedKeyword } from "@/server/lib/google-ads-keyword-planner/types";
import {
  convertKeywordPlannerMetricsForDisplay,
  getCachedExchangeRateSnapshot,
  type CachedExchangeRateSnapshot,
  type KeywordPlannerCurrencyDisplay,
} from "@/server/lib/seo-currency";
import type {
  KeywordCurrencyConversion,
  KeywordGoogleAdsPlannerMetrics,
} from "@/types/keywords";
import type { UnifiedKeywordItem } from "../unified-discovery";
import { addKeywordAttribution } from "../unified-discovery-sources";

/**
 * STRICTLY CACHE-ONLY hydration of the SHARED `google_ads_keyword_planner`
 * provider's independent R2 observations into a unified keyword map:
 * 0 external API calls, 0 live FX requests, 0 OAuth calls and no
 * `google_ads_connections` lookup at any point. The independent SEO currency
 * engine reads one cached FX snapshot per DISTINCT source currency (never per
 * keyword/row/response) and derives DISPLAY-converted monetary values while
 * the stored observation keeps its original provider amounts + currency
 * immortal inside `googleAdsMetrics`. Organic values owned by Mangools /
 * SE Ranking / GSC are never overwritten, and advertising competition never
 * becomes organic KD.
 */

type PlannerDisplayContext = {
  config: GoogleAdsKeywordPlannerConfig;
  /** Cached FX read per distinct observation currency; `null` = unavailable. */
  snapshotsByCurrency: Map<string, CachedExchangeRateSnapshot | null>;
};

export async function mergeIndependentGoogleAdsPlannerMetricsIntoMap(
  map: Map<string, UnifiedKeywordItem>,
  input: {
    organizationId: string;
    locationCode: number;
    lang: string;
    limit?: number;
    now?: Date;
  },
): Promise<void> {
  if (map.size === 0) return;
  let observations: KeywordPlannerCachedObservation[];
  try {
    observations = await listCachedKeywordPlannerObservationsForScope({
      organizationId: input.organizationId,
      locationCode: input.locationCode,
      languageCode: input.lang,
      limit: input.limit ?? 100,
      now: input.now,
    });
  } catch {
    // Cache-only read: storage trouble must never break keyword research.
    return;
  }
  if (observations.length === 0) return;

  const byKeyword = new Map<string, KeywordPlannerCachedObservation>();
  for (const observation of observations) {
    const key = normalizeSubmittedKeyword(observation.submittedKeyword);
    if (!byKeyword.has(key)) byKeyword.set(key, observation);
  }
  const context = await loadPlannerDisplayContext({
    organizationId: input.organizationId,
    observations,
    now: input.now,
  });

  for (const item of map.values()) {
    const observation = byKeyword.get(normalizeSubmittedKeyword(item.keyword));
    if (!observation) continue;
    hydrateItemFromObservation({ item, observation, context });
  }
}

/** Read-only org config + one cached FX snapshot per distinct currency. */
async function loadPlannerDisplayContext(input: {
  organizationId: string;
  observations: KeywordPlannerCachedObservation[];
  now?: Date;
}): Promise<PlannerDisplayContext> {
  let config: GoogleAdsKeywordPlannerConfig;
  try {
    config = await loadStoredKeywordPlannerConfig(input.organizationId);
  } catch {
    config = { ...DEFAULT_KEYWORD_PLANNER_CONFIG };
  }
  const snapshotsByCurrency = new Map<
    string,
    CachedExchangeRateSnapshot | null
  >();
  for (const currency of new Set(
    input.observations.map((observation) => observation.currencyCode),
  )) {
    try {
      snapshotsByCurrency.set(
        currency,
        await getCachedExchangeRateSnapshot({
          providerId: config.exchangeRateProvider,
          baseCurrency: currency,
          ttlSeconds: config.exchangeRateCacheTtlSeconds,
          now: input.now,
        }),
      );
    } catch {
      snapshotsByCurrency.set(currency, null);
    }
  }
  return { config, snapshotsByCurrency };
}

function plannerDisplayForObservation(
  observation: KeywordPlannerCachedObservation,
  context: PlannerDisplayContext,
): KeywordPlannerCurrencyDisplay | null {
  try {
    return convertKeywordPlannerMetricsForDisplay({
      observation,
      mode: context.config.currencyMode,
      customDisplayCurrency: context.config.customDisplayCurrency,
      snapshot:
        context.snapshotsByCurrency.get(observation.currencyCode)?.snapshot ??
        null,
      snapshotIsStale:
        context.snapshotsByCurrency.get(observation.currencyCode)?.isStale ===
        true,
      rateSource: context.config.exchangeRateProvider,
    });
  } catch {
    // Failed display derivation must never break cache-only hydration.
    return null;
  }
}

export function plannerMetricsFromObservation(
  observation: KeywordPlannerCachedObservation,
): KeywordGoogleAdsPlannerMetrics {
  return {
    avgMonthlySearches: observation.metrics.avgMonthlySearches,
    competition: observation.metrics.competition,
    competitionIndex: observation.metrics.competitionIndex,
    lowTopOfPageBid: observation.metrics.lowTopOfPageBid,
    highTopOfPageBid: observation.metrics.highTopOfPageBid,
    observedAt: observation.fetchedAt,
    sharedEstimate:
      observation.canonicalKeyword !== observation.submittedKeyword ||
      observation.closeVariants.length > 0,
    canonicalConcept: observation.canonicalKeyword,
    currencyCode: observation.currencyCode,
    averageCpc: observation.metrics.averageCpc,
    monthlySearchVolumes: observation.metrics.monthlySearchVolumes,
    closeVariants: [...observation.closeVariants],
    sharedMeasurementId: observation.sharedMeasurementId,
    source: "google_ads_keyword_planner",
  };
}

function currencyConversionFromDisplay(
  display: KeywordPlannerCurrencyDisplay,
): KeywordCurrencyConversion {
  return {
    sourceCurrencyCode: display.sourceCurrency,
    marketCurrencyCode: display.marketCurrency,
    displayCurrencyCode: display.displayCurrency,
    targetMarket: display.targetMarket,
    metrics: {
      averageCpc: display.averageCpc.provenance,
      lowTopOfPageBid: display.lowTopOfPageBid.provenance,
      highTopOfPageBid: display.highTopOfPageBid.provenance,
    },
    warning: firstConversionWarning(display),
  };
}

function firstConversionWarning(
  display: KeywordPlannerCurrencyDisplay,
): string | null {
  const candidates = [
    display.averageCpc.provenance.warning,
    display.lowTopOfPageBid.provenance.warning,
    display.highTopOfPageBid.provenance.warning,
  ].filter(
    (warning): warning is string =>
      typeof warning === "string" && warning.length > 0,
  );
  return candidates[0] ?? null;
}

function plannerCurrencyAnnotations(
  display: KeywordPlannerCurrencyDisplay | null,
  observation: KeywordPlannerCachedObservation,
): Partial<KeywordGoogleAdsPlannerMetrics> | null {
  if (!display) return null;
  const conversion = currencyConversionFromDisplay(display);
  return {
    sourceCurrencyCode: display.sourceCurrency,
    marketCurrencyCode: display.marketCurrency,
    displayCurrencyCode: display.displayCurrency,
    averageCpcOriginal: observation.metrics.averageCpc,
    lowTopOfPageBidOriginal: observation.metrics.lowTopOfPageBid,
    highTopOfPageBidOriginal: observation.metrics.highTopOfPageBid,
    currencyConversion: conversion,
  };
}

function hydrateItemFromObservation(input: {
  item: UnifiedKeywordItem;
  observation: KeywordPlannerCachedObservation;
  context: PlannerDisplayContext;
}): void {
  const { item, observation } = input;
  const display = plannerDisplayForObservation(observation, input.context);
  // Never overwrite a legacy first-party planner annotation.
  if (item.googleAdsMetrics === null) {
    item.googleAdsMetrics = plannerMetricsFromObservation(observation);
    const annotations = plannerCurrencyAnnotations(display, observation);
    if (annotations) Object.assign(item.googleAdsMetrics, annotations);
  }
  // Preserve genuine 0: only null search volumes are ever backfilled.
  if (
    item.searchVolume === null &&
    observation.metrics.avgMonthlySearches !== null
  ) {
    item.searchVolume = observation.metrics.avgMonthlySearches;
    item.metricSources.searchVolume = "google_ads_keyword_planner";
  }
  if (item.cpc === null && observation.metrics.averageCpc !== null) {
    applyPlannerPrimaryCpc({ item, observation, display });
  }
  // Advertising competition is NOT organic keyword difficulty.
  if (item.trend.length === 0) {
    item.trend = observation.metrics.monthlySearchVolumes.flatMap((volume) =>
      volume.searches === null
        ? []
        : [
            {
              year: volume.year,
              month: volume.month,
              searchVolume: volume.searches,
            },
          ],
    );
  }
  addKeywordAttribution(
    item,
    {
      source: "google_ads_keyword_planner",
      keyword: item.keyword,
      observedAt: observation.fetchedAt,
      cacheStatus: "stored",
      confidence: "provider_estimate",
    },
    "planner",
  );
}

/** Primary CPC: display-converted when verified cached data exists, original
 *  provider value + currency retained (with an explicit provenance warning)
 *  when the conversion is unavailable. Original amounts are never lost. */
function applyPlannerPrimaryCpc(input: {
  item: UnifiedKeywordItem;
  observation: KeywordPlannerCachedObservation;
  display: KeywordPlannerCurrencyDisplay | null;
}): void {
  const { item, observation, display } = input;
  const cpcResult = display?.averageCpc ?? null;
  const convertedAmount = cpcResult?.convertedAmount ?? null;
  const convertedCurrency = cpcResult?.displayCurrency ?? null;
  const converted = convertedAmount !== null && convertedCurrency !== null;
  item.cpc = converted ? convertedAmount : observation.metrics.averageCpc;
  item.cpcCurrencyCode = converted
    ? convertedCurrency
    : observation.currencyCode;
  item.metricSources.cpc = "google_ads_keyword_planner";
  if (!display) return;
  item.sourceCurrencyCode = display.sourceCurrency;
  item.marketCurrencyCode = display.marketCurrency;
  item.displayCurrencyCode = display.displayCurrency;
  item.averageCpcOriginal = observation.metrics.averageCpc;
  item.lowTopOfPageBidOriginal = observation.metrics.lowTopOfPageBid;
  item.highTopOfPageBidOriginal = observation.metrics.highTopOfPageBid;
  item.currencyConversion = currencyConversionFromDisplay(display);
}
