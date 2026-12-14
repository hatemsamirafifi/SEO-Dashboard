import {
  EXCHANGE_RATE_PROVIDERS,
  getCachedExchangeRateSnapshot,
  type ExchangeRateProviderId,
} from "@/server/lib/seo-currency";
import { resolveTargetDisplayCurrency } from "@/server/lib/seo-currency";
import type { GoogleAdsKeywordPlannerConfig } from "@/server/lib/google-ads-keyword-planner/config";
import { resolveMarketCurrencyByLocationCode } from "@/server/lib/seo-currency/market-currency-registry";

/**
 * Read-only currency settings + FX cache status for the shared Keyword
 * Planner settings view. STRICTLY cache-first: ZERO live FX calls, ZERO
 * Google/OAuth calls. The provider's original billing currency is preserved
 * permanently; only display monetary metrics may convert.
 */

export type KeywordPlannerCurrencySettingsView = {
  currencyMode: GoogleAdsKeywordPlannerConfig["currencyMode"];
  customDisplayCurrency: string | null;
  exchangeRateProvider: ExchangeRateProviderId;
  exchangeRateCacheTtlSeconds: number;
  /** Operator-facing one-liner: which currency `auto_market` resolves to. */
  displayCurrencyPreview: string;
  /** The provider's original billing currency is preserved permanently. */
  sourceCurrencyNote: string;
};

export type KeywordPlannerExchangeRateStatusView = {
  status: "fresh" | "stale" | "unavailable" | "not_configured";
  lastRateUpdate: string | null;
  provider: ExchangeRateProviderId | null;
  cacheTtlSeconds: number;
  attributionLabel: string | null;
  attributionUrl: string | null;
  provenanceSummary: string;
};

export async function readExchangeRateStatus(input: {
  config: GoogleAdsKeywordPlannerConfig;
}): Promise<KeywordPlannerExchangeRateStatusView> {
  const providerId = input.config.exchangeRateProvider;
  const metadata = EXCHANGE_RATE_PROVIDERS[providerId];
  const ttlSeconds = input.config.exchangeRateCacheTtlSeconds;
  if (!input.config.billingCurrencyCode) {
    return {
      status: "not_configured",
      lastRateUpdate: null,
      provider: providerId,
      cacheTtlSeconds: ttlSeconds,
      attributionLabel: metadata.attributionLabel,
      attributionUrl: metadata.attributionUrl,
      provenanceSummary:
        "No research billing currency is configured; no cached FX snapshot is read and monetary metrics are never converted without one.",
    };
  }
  const baseCurrency = input.config.billingCurrencyCode;
  const cached = await getCachedExchangeRateSnapshot({
    providerId,
    baseCurrency,
    ttlSeconds,
  });
  if (cached.status === "unavailable" || !cached.snapshot) {
    return {
      status: "unavailable",
      lastRateUpdate: null,
      provider: providerId,
      cacheTtlSeconds: ttlSeconds,
      attributionLabel: metadata.attributionLabel,
      attributionUrl: metadata.attributionUrl,
      provenanceSummary: `No verified cached FX snapshot for base ${baseCurrency} yet; display conversion stays unavailable and metrics keep ${baseCurrency}. Rates are only fetched through the explicit engine refresh path (single attempt, kill-switched).`,
    };
  }
  const fetchedAt = cached.snapshot.fetchedAt;
  const staleNote = cached.isStale
    ? " The fresh TTL expired, so the durable last-known snapshot is served and every converted value is marked stale (isExchangeRateStale)."
    : " Within the configured freshness window.";
  return {
    status: cached.status,
    lastRateUpdate: cached.snapshot.rateTimestamp,
    provider: providerId,
    cacheTtlSeconds: ttlSeconds,
    attributionLabel: metadata.attributionLabel,
    attributionUrl: metadata.attributionUrl,
    provenanceSummary: `Cached verified rates for base ${baseCurrency} (provider ${providerId}) — snapshot fetched ${fetchedAt}.${staleNote} Original amounts and currencies are preserved; only display values convert, always with full provenance.`,
  };
}

export function currencySettingsView(
  config: GoogleAdsKeywordPlannerConfig,
): KeywordPlannerCurrencySettingsView {
  const previewMarket = resolveMarketCurrencyByLocationCode(2818);
  const resolution = resolveTargetDisplayCurrency({
    sourceCurrency: config.billingCurrencyCode ?? "XXX",
    marketCurrency: previewMarket?.defaultCurrency ?? null,
    mode: config.currencyMode,
    customDisplayCurrency: config.customDisplayCurrency,
  });
  const displayCurrencyPreview =
    config.currencyMode === "auto_market"
      ? `Resolved per research target market, e.g. Egypt (${previewMarket?.defaultCurrency ?? "—"})`
      : (resolution.targetCurrency ?? "original provider currency");
  return {
    currencyMode: config.currencyMode,
    customDisplayCurrency: config.customDisplayCurrency,
    exchangeRateProvider: config.exchangeRateProvider,
    exchangeRateCacheTtlSeconds: config.exchangeRateCacheTtlSeconds,
    displayCurrencyPreview,
    sourceCurrencyNote: `The provider's original billing currency (${config.billingCurrencyCode ?? "unset"}) is preserved permanently; only display monetary metrics may convert.`,
  };
}
