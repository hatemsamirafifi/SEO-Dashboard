import {
  resolveMarketCurrencyByCountryCode,
  resolveMarketCurrencyByLocationCode,
  isSupportedCurrencyCode,
} from "./market-currency-registry";

/**
 * Provenance contracts for the independent SEO currency engine. Three
 * independent currency dimensions describe every monetary metric:
 *   `sourceCurrency`  — the provider's original (billing) currency, e.g. SAR
 *   `marketCurrency`  — the research target market's default currency, e.g. EGP
 *   `displayCurrency` — the currency the metric is displayed in after conversion
 *
 * Conversion is display-only and never mutates stored provider data: the
 * original amounts keep their `sourceCurrency` permanently.
 */

export type CurrencyDisplayMode =
  | "auto_market"
  | "original_provider"
  | "custom";

export const CURRENCY_DISPLAY_MODES: readonly CurrencyDisplayMode[] = [
  "auto_market",
  "original_provider",
  "custom",
];

export const DEFAULT_CURRENCY_DISPLAY_MODE: CurrencyDisplayMode = "auto_market";

export type ConversionStatus =
  | "identity"
  | "converted"
  | "converted_stale"
  | "unavailable"
  | "unsupported_currency";

/** Full provenance record for one monetary metric conversion (all 13
 *  required fields plus optional attribution/warning detail). */
export type MonetaryConversionProvenance = {
  originalAmount: number | null;
  originalAmountMicros: number | null;
  originalCurrency: string;
  convertedAmount: number | null;
  convertedCurrency: string | null;
  exchangeRate: number | null;
  exchangeRateSource: string | null;
  exchangeRateTimestamp: string | null;
  conversionTimestamp: string;
  conversionStatus: ConversionStatus;
  isExchangeRateStale: boolean;
  targetMarket: string | null;
  measurementTimestamp: string | null;
  attributionLabel?: string | null;
  attributionUrl?: string | null;
  warning?: string | null;
};

/** Where `resolveTargetDisplayCurrency` decided to land. `unresolved` means
 *  no trustworthy target currency exists — callers keep the original values. */
export type TargetDisplayCurrencyResolution = {
  status: "identity" | "converted" | "unresolved";
  targetCurrency: string | null;
  marketCurrency: string | null;
  targetMarket: string | null;
  warning: string | null;
};

export type ResolveTargetDisplayCurrencyInput = {
  sourceCurrency: string;
  marketCurrency: string | null;
  mode?: CurrencyDisplayMode;
  customDisplayCurrency?: string | null;
};

function unsupportedCustomWarning(
  customDisplayCurrency: string | null,
): string {
  return customDisplayCurrency === null
    ? "Custom display mode selected but no custom display currency is configured; the original provider currency is retained."
    : `Custom display currency ${customDisplayCurrency.toUpperCase()} is not a supported ISO currency; the original provider currency is retained.`;
}

/**
 * Pure resolution of the display currency. Fails closed: any unknown
 * market (auto mode) or misconfigured custom currency keeps the ORIGINAL
 * provider currency and carries an explanatory warning. It never invents a
 * target currency and never reads the research language.
 */
export function resolveTargetDisplayCurrency(
  input: ResolveTargetDisplayCurrencyInput,
): TargetDisplayCurrencyResolution {
  const mode = input.mode ?? DEFAULT_CURRENCY_DISPLAY_MODE;
  const marketCurrency = input.marketCurrency ?? null;
  if (mode === "custom") {
    const custom = (input.customDisplayCurrency ?? "").trim().toUpperCase();
    if (custom.length !== 3 || !isSupportedCurrencyCode(custom)) {
      return {
        status: "unresolved",
        targetCurrency: null,
        marketCurrency,
        targetMarket: null,
        warning: unsupportedCustomWarning(custom === "" ? null : custom),
      };
    }
    return finalizeTarget(input.sourceCurrency, custom, marketCurrency);
  }
  if (mode === "original_provider") {
    return finalizeTarget(
      input.sourceCurrency,
      input.sourceCurrency,
      marketCurrency,
    );
  }
  if (marketCurrency === null || !isSupportedCurrencyCode(marketCurrency)) {
    return {
      status: "unresolved",
      targetCurrency: null,
      marketCurrency,
      targetMarket: null,
      warning:
        "The research target market is outside the currency registry; the original provider currency is retained.",
    };
  }
  return finalizeTarget(input.sourceCurrency, marketCurrency, marketCurrency);
}

function finalizeTarget(
  sourceCurrency: string,
  targetCurrency: string,
  marketCurrency: string | null,
): TargetDisplayCurrencyResolution {
  return {
    status:
      sourceCurrency.trim().toUpperCase() === targetCurrency
        ? "identity"
        : "converted",
    targetCurrency: targetCurrency ? targetCurrency.toUpperCase() : null,
    marketCurrency,
    targetMarket: null,
    warning: null,
  };
}

/** Market currency + label helpers (fail closed, language-blind). */
export function resolveMarketCurrencyForLocation(
  locationCode: number,
): TargetMarketCurrency | null {
  const market = resolveMarketCurrencyByLocationCode(locationCode);
  if (!market) return null;
  return {
    currencyCode: market.defaultCurrency,
    regionName: market.regionName,
  };
}

export function resolveTargetMarketLabel(
  marketCurrency: TargetMarketCurrency,
): string {
  return marketCurrency.regionName;
}

export function resolveMarketCurrencyForCountry(
  countryCode: string,
): TargetMarketCurrency | null {
  const market = resolveMarketCurrencyByCountryCode(countryCode);
  if (!market) return null;
  return {
    currencyCode: market.defaultCurrency,
    regionName: market.regionName,
  };
}

export type TargetMarketCurrency = { currencyCode: string; regionName: string };
