import type { KeywordPlannerCachedObservation } from "@/server/lib/google-ads-keyword-planner/cache";
import {
  resolveTargetDisplayCurrency,
  type CurrencyDisplayMode,
  type MonetaryConversionProvenance,
} from "./currency-provenance";
import {
  getCurrencyMinorUnitDigits,
  resolveMarketCurrencyByLocationCode,
  isSupportedCurrencyCode,
} from "./market-currency-registry";
import type { ExchangeRateSnapshot } from "./exchange-rate-provider";

/**
 * Pure, side-effect-free currency conversion for the independent SEO
 * Keyword Planner workflow. Exact formula:
 *   convertedAmount = originalAmount × verifiedExchangeRate
 * rounded to the target currency's ISO minor-unit digits.
 *
 * Guarantees: `null` amounts stay `null` (never 0), genuine `0` stays `0`
 * (never `-0`), identity (source === target) uses exchangeRate 1 without a
 * snapshot, an unsupported currency or missing/invalid rate NEVER assumes a
 * rate of 1 — the original amount and currency are retained with an explicit
 * warning, and stale last-known snapshots convert with
 * `conversionStatus: "converted_stale"` plus `isExchangeRateStale: true`.
 * Only the three monetary planner fields are ever converted; search
 * volumes, difficulty, competition and trend data are never touched.
 */

export type MonetaryConversionResult = {
  /** Rounded value in the target display currency (null when unavailable). */
  convertedAmount: number | null;
  /** `convertedAmount ?? originalAmount` — what the UI should show. */
  displayAmount: number | null;
  /** Currency of `displayAmount` (source currency on any failure). */
  displayCurrency: string | null;
  provenance: MonetaryConversionProvenance;
};

export type { CurrencyDisplayMode, MonetaryConversionProvenance };

export type CurrencyConversionAttribution = {
  label?: string | null;
  url?: string | null;
};

export type ConvertMonetaryAmountInput = {
  originalAmount: number | null;
  originalAmountMicros?: number | null;
  sourceCurrency: string;
  resolution: ReturnType<typeof resolveTargetDisplayCurrency>;
  snapshot?: ExchangeRateSnapshot | null;
  snapshotIsStale?: boolean;
  rateSource?: string | null;
  attribution?: CurrencyConversionAttribution;
  measurementTimestamp?: string | null;
  now?: Date;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/** Rounds to the target currency's minor-unit precision, half away from zero
 *  guarded against binary float drift. */
function roundToCurrencyPrecision(value: number, currencyCode: string): number {
  const digits = getCurrencyMinorUnitDigits(currencyCode);
  const factor = 10 ** digits;
  const scaled = Math.sign(value) * (Math.abs(value) * factor + Number.EPSILON);
  return normalizeZero(Math.round(scaled) / factor);
}

function baseProvenance(
  input: ConvertMonetaryAmountInput,
  now: Date,
): MonetaryConversionProvenance {
  return {
    originalAmount:
      input.originalAmount === null
        ? null
        : normalizeZero(input.originalAmount),
    originalAmountMicros: input.originalAmountMicros ?? null,
    originalCurrency: input.sourceCurrency.trim().toUpperCase(),
    convertedAmount: null,
    convertedCurrency: null,
    exchangeRate: null,
    exchangeRateSource: null,
    exchangeRateTimestamp: null,
    conversionTimestamp: now.toISOString(),
    conversionStatus: "unavailable",
    isExchangeRateStale: false,
    targetMarket: input.resolution.targetMarket ?? null,
    measurementTimestamp: input.measurementTimestamp ?? null,
    attributionLabel: input.attribution?.label ?? null,
    attributionUrl: input.attribution?.url ?? null,
    warning: null,
  };
}

function retainOriginal(
  provenance: MonetaryConversionProvenance,
  originalAmount: number | null,
  warning: string | null,
): MonetaryConversionResult {
  return {
    convertedAmount: null,
    displayAmount: originalAmount === null ? null : originalAmount,
    displayCurrency: provenance.originalCurrency,
    provenance: {
      ...provenance,
      conversionStatus: provenance.conversionStatus,
      warning,
    },
  };
}

function identityResult(
  provenance: MonetaryConversionProvenance,
  originalAmount: number | null,
): MonetaryConversionResult {
  const amount = originalAmount === null ? null : normalizeZero(originalAmount);
  return {
    convertedAmount: amount,
    displayAmount: amount,
    displayCurrency: provenance.originalCurrency,
    provenance: {
      ...provenance,
      convertedAmount: amount,
      convertedCurrency: provenance.originalCurrency,
      exchangeRate: 1,
      conversionStatus: "identity",
      isExchangeRateStale: false,
      warning: null,
    },
  };
}

function unavailableMessages(
  resolution: ConvertMonetaryAmountInput["resolution"],
): string {
  const reason = resolution.warning ?? "";
  if (resolution.targetCurrency === null) {
    return `Monetary conversion unavailable; original provider currency is retained. ${reason}`.trim();
  }
  return (
    `Monetary conversion unavailable for ${resolution.targetCurrency}: no verified exchange ` +
    `rate was found in the cached snapshot (a rate of 1 is never assumed); original provider ` +
    `currency is retained.`
  );
}

function convertedResult(
  input: ConvertMonetaryAmountInput & {
    provenance: MonetaryConversionProvenance;
    rate: number;
    targetCurrency: string;
    snapshot: ExchangeRateSnapshot;
  },
): MonetaryConversionResult {
  const originalAmount = input.originalAmount;
  const snapshotIsStale = input.snapshotIsStale === true;
  const convertedAmount =
    originalAmount === null
      ? null
      : roundToCurrencyPrecision(
          originalAmount * input.rate,
          input.targetCurrency,
        );
  const status: MonetaryConversionProvenance["conversionStatus"] =
    snapshotIsStale ? "converted_stale" : "converted";
  return {
    convertedAmount,
    displayAmount: convertedAmount,
    displayCurrency: input.targetCurrency,
    provenance: {
      ...input.provenance,
      convertedAmount,
      convertedCurrency: input.targetCurrency,
      exchangeRate: input.rate,
      exchangeRateSource: input.rateSource ?? input.snapshot.provider,
      exchangeRateTimestamp: input.snapshot.rateTimestamp,
      conversionStatus: status,
      isExchangeRateStale: snapshotIsStale,
      warning: null,
    },
  };
}

export function convertMonetaryAmount(
  input: ConvertMonetaryAmountInput,
): MonetaryConversionResult {
  const now = input.now ?? new Date();
  const sourceCurrency = input.sourceCurrency.trim().toUpperCase();
  const provenance = baseProvenance(input, now);
  if (!isSupportedCurrencyCode(sourceCurrency)) {
    return retainOriginal(
      { ...provenance, conversionStatus: "unsupported_currency" },
      input.originalAmount,
      `Source currency ${sourceCurrency} is not supported; conversion unavailable.`,
    );
  }
  if (input.resolution.status === "identity")
    return identityResult(provenance, input.originalAmount);
  if (
    input.resolution.status === "unresolved" ||
    input.resolution.targetCurrency === null
  ) {
    return retainOriginal(
      { ...provenance, conversionStatus: "unavailable" },
      input.originalAmount,
      unavailableMessages(input.resolution),
    );
  }
  const targetCurrency = input.resolution.targetCurrency;
  if (!isSupportedCurrencyCode(targetCurrency)) {
    return retainOriginal(
      { ...provenance, conversionStatus: "unsupported_currency" },
      input.originalAmount,
      `Target currency ${targetCurrency} is not supported; conversion unavailable.`,
    );
  }
  const snapshot = input.snapshot;
  if (!snapshot || snapshot.baseCurrency.toUpperCase() !== sourceCurrency) {
    return retainOriginal(
      provenance,
      input.originalAmount,
      unavailableMessages(input.resolution),
    );
  }
  const rate = snapshot.rates[targetCurrency];
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
    return retainOriginal(
      provenance,
      input.originalAmount,
      unavailableMessages(input.resolution),
    );
  }
  return convertedResult({
    ...input,
    sourceCurrency,
    provenance,
    rate,
    targetCurrency,
    snapshot,
  });
}

export type KeywordPlannerCurrencyDisplay = {
  sourceCurrency: string;
  marketCurrency: string | null;
  displayCurrency: string | null;
  targetMarket: string | null;
  averageCpc: MonetaryConversionResult;
  lowTopOfPageBid: MonetaryConversionResult;
  highTopOfPageBid: MonetaryConversionResult;
};

export type ConvertKeywordPlannerMetricsInput = {
  observation: KeywordPlannerCachedObservation;
  mode?: CurrencyDisplayMode;
  customDisplayCurrency?: string | null;
  snapshot?: ExchangeRateSnapshot | null;
  snapshotIsStale?: boolean;
  rateSource?: string | null;
  now?: Date;
};

/** Converts ONLY the three monetary planner metrics for display. The stored
 *  observation is read immutably; search volume, difficulty, competition and
 *  monthly volumes are never touched. */
export function convertKeywordPlannerMetricsForDisplay(
  input: ConvertKeywordPlannerMetricsInput,
): KeywordPlannerCurrencyDisplay {
  const observation = input.observation;
  const sourceCurrency = observation.currencyCode.trim().toUpperCase();
  const market = resolveMarketCurrencyByLocationCode(
    observation.identity.locationCode,
  );
  const marketCurrency = market?.defaultCurrency ?? null;
  const targetMarket = market?.regionName ?? null;
  const resolution = resolveTargetDisplayCurrency({
    sourceCurrency,
    marketCurrency,
    mode: input.mode,
    customDisplayCurrency: input.customDisplayCurrency,
  });
  const converted = (
    amount: number | null,
    micros: number | null,
  ): MonetaryConversionResult =>
    convertMonetaryAmount({
      originalAmount: amount,
      originalAmountMicros: micros,
      sourceCurrency,
      resolution: { ...resolution, warning: resolution.warning },
      snapshot: input.snapshot,
      snapshotIsStale: input.snapshotIsStale,
      rateSource: input.rateSource ?? null,
      measurementTimestamp: observation.fetchedAt,
      now: input.now,
    });
  const displayCurrency =
    resolution.status === "identity"
      ? sourceCurrency
      : resolution.targetCurrency;
  return {
    sourceCurrency,
    marketCurrency,
    displayCurrency,
    targetMarket,
    averageCpc: converted(
      observation.metrics.averageCpc,
      observation.metrics.averageCpcMicros,
    ),
    lowTopOfPageBid: converted(
      observation.metrics.lowTopOfPageBid,
      observation.metrics.lowTopOfPageBidMicros,
    ),
    highTopOfPageBid: converted(
      observation.metrics.highTopOfPageBid,
      observation.metrics.highTopOfPageBidMicros,
    ),
  };
}
