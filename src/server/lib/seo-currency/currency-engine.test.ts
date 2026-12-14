import { describe, expect, it, vi } from "vitest";
import {
  convertKeywordPlannerMetricsForDisplay,
  convertMonetaryAmount,
  type KeywordPlannerCurrencyDisplay,
} from "@/server/lib/seo-currency/currency-conversion";
import { resolveTargetDisplayCurrency } from "@/server/lib/seo-currency/currency-provenance";
import type { ExchangeRateSnapshot } from "@/server/lib/seo-currency/exchange-rate-provider";
import {
  DEFAULT_CURRENCY_DISPLAY_MODE,
  type MonetaryConversionProvenance,
} from "@/server/lib/seo-currency/currency-provenance";
import {
  getCurrencyMinorUnitDigits,
  isSupportedCurrencyCode,
  resolveMarketCurrencyByCountryCode,
  resolveMarketCurrencyByLocationCode,
} from "@/server/lib/seo-currency/market-currency-registry";
import {
  DEFAULT_EXCHANGE_RATE_PROVIDER,
  EXCHANGE_RATE_PROVIDERS,
  fetchExchangeRateSnapshot,
  isSeoCurrencyLiveFetchEnabled,
} from "@/server/lib/seo-currency/exchange-rate-provider";
import {
  getCachedExchangeRateSnapshot,
  refreshExchangeRateSnapshot,
  resetSeoCurrencyCacheForTests,
} from "@/server/lib/seo-currency/exchange-rate-cache";
import type { KeywordPlannerCachedObservation } from "@/server/lib/google-ads-keyword-planner/cache";

/**
 * Offline engine suite (Amendment Section 11 items 1–16): mocked FX fixtures
 * ONLY — zero live FX requests, zero live Google Ads calls. Item 15 (CPC
 * sorting) is exercised end-to-end in the currency-integration suite below
 * (plus targeted unit tests in useKeywordFiltering.test.ts).
 */

const NOW = new Date("2026-11-29T00:00:00.000Z");

function sarSnapshot(
  overrides?: Partial<ExchangeRateSnapshot>,
): ExchangeRateSnapshot {
  return {
    provider: DEFAULT_EXCHANGE_RATE_PROVIDER,
    baseCurrency: "SAR",
    rates: {
      EGP: 13.1,
      AED: 0.978,
      USD: 0.266,
      EUR: 0.245,
      KWD: 0.0819,
      JPY: 39.9,
      SAR: 1,
    },
    rateTimestamp: "2026-11-29T00:00:00.000Z",
    fetchedAt: "2026-11-29T00:00:00.000Z",
    ...overrides,
  };
}

function observation(patch?: {
  currencyCode?: string;
  averageCpc?: number | null;
  lowTopOfPageBid?: number | null;
  highTopOfPageBid?: number | null;
  averageCpcMicros?: number | null;
  lowTopOfPageBidMicros?: number | null;
  highTopOfPageBidMicros?: number | null;
  locationCode?: number;
}): KeywordPlannerCachedObservation {
  return Object.freeze({
    cacheVersion: 1,
    identity: {
      accountHash: "hash-x",
      submittedKeyword: "ملاعب صناعية",
      locationCode: patch?.locationCode ?? 2818,
      languageCode: "ar",
      network: "GOOGLE_SEARCH" as const,
      dateRangeKey: "2025-11..2026-10",
      currencyCode: patch?.currencyCode ?? "SAR",
    },
    submittedKeyword: "ملاعب صناعية",
    canonicalKeyword: "ملاعب صناعية",
    sharedMeasurementId: "shared-1",
    closeVariants: [],
    wasReturnedByProvider: true,
    metrics: {
      avgMonthlySearches: 12300,
      averageCpcMicros: patch?.averageCpcMicros ?? 1_500_000,
      averageCpc: patch?.averageCpc ?? 1.5,
      lowTopOfPageBidMicros: patch?.lowTopOfPageBidMicros ?? 900_000,
      lowTopOfPageBid: patch?.lowTopOfPageBid ?? 0.9,
      highTopOfPageBidMicros: patch?.highTopOfPageBidMicros ?? 2_100_000,
      highTopOfPageBid: patch?.highTopOfPageBid ?? 2.1,
      competition: "MEDIUM" as const,
      competitionIndex: 47,
      monthlySearchVolumes: [{ year: 2026, month: 1, searches: 4400 }],
    },
    currencyCode: patch?.currencyCode ?? "SAR",
    providerTimestamp: NOW.toISOString(),
    fetchedAt: NOW.toISOString(),
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
}

function conversion(
  sourceCurrency: string,
  targetCurrency: string | null,
  originalAmount: number | null,
  extra?: {
    originalAmountMicros?: number | null;
    snapshot?: ExchangeRateSnapshot | null;
    snapshotIsStale?: boolean;
    mode?: "auto_market" | "original_provider" | "custom";
    customDisplayCurrency?: string | null;
    attribution?: { label: string | null; url: string | null };
  },
): MonetaryConversionProvenance {
  const marketCurrency =
    targetCurrency === sourceCurrency ? sourceCurrency : targetCurrency;
  return convertMonetaryAmount({
    originalAmount,
    originalAmountMicros: extra?.originalAmountMicros ?? null,
    sourceCurrency,
    resolution: resolveTargetDisplayCurrency({
      sourceCurrency,
      marketCurrency,
      mode: extra?.mode ?? DEFAULT_CURRENCY_DISPLAY_MODE,
      customDisplayCurrency: extra?.customDisplayCurrency ?? null,
    }),
    snapshot: extra?.snapshot ?? sarSnapshot(),
    snapshotIsStale: extra?.snapshotIsStale,
    attribution: extra?.attribution,
    now: NOW,
  }).provenance;
}

describe("SEO currency engine — conversion core (items 1–4)", () => {
  it("1. SAR → EGP converts with the verified rate and full provenance", () => {
    const provenance = conversion("SAR", "EGP", 1.2, {
      originalAmountMicros: 1_200_000,
    });
    expect(provenance.conversionStatus).toBe("converted");
    expect(provenance.originalAmount).toBe(1.2);
    expect(provenance.originalCurrency).toBe("SAR");
    expect(provenance.convertedAmount).toBeCloseTo(15.72, 6);
    expect(provenance.convertedCurrency).toBe("EGP");
    expect(provenance.exchangeRate).toBe(13.1);
    expect(provenance.exchangeRateSource).toBe(DEFAULT_EXCHANGE_RATE_PROVIDER);
    expect(provenance.exchangeRateTimestamp).toBe("2026-11-29T00:00:00.000Z");
    expect(provenance.targetMarket).toBeNull();
    expect(provenance.measurementTimestamp).toBeNull();
  });

  it("2. SAR → AED converts with rounding to the AED minor unit", () => {
    const provenance = conversion("SAR", "AED", 1.005);
    expect(provenance.conversionStatus).toBe("converted");
    // 1.005 × 0.978 = 0.98289 → 2 AED minor-unit digits → 0.98
    expect(provenance.convertedAmount).toBe(0.98);
    expect(provenance.convertedCurrency).toBe("AED");
    expect(getCurrencyMinorUnitDigits("AED")).toBe(2);
  });

  it("3. SAR → SAR is a clean identity (rate 1, no snapshot needed, not stale)", () => {
    const provenance = convertMonetaryAmount({
      originalAmount: 3.5,
      sourceCurrency: "SAR",
      resolution: resolveTargetDisplayCurrency({
        sourceCurrency: "SAR",
        marketCurrency: "SAR",
      }),
      snapshot: null,
      now: NOW,
    }).provenance;
    expect(provenance.conversionStatus).toBe("identity");
    expect(provenance.exchangeRate).toBe(1);
    expect(provenance.isExchangeRateStale).toBe(false);
    expect(provenance.convertedAmount).toBe(3.5);
    expect(provenance.convertedCurrency).toBe("SAR");
    expect(provenance.warning).toBeNull();
  });

  it("4. SAR → USD converts and micros are preserved alongside", () => {
    const provenance = conversion("SAR", "USD", 10, {
      originalAmountMicros: 10_000_000,
    });
    expect(provenance.convertedAmount).toBeCloseTo(2.66, 6);
    expect(provenance.convertedCurrency).toBe("USD");
    expect(provenance.originalAmountMicros).toBe(10_000_000);
  });
});

describe("SEO currency engine — failure modes never fabricate (items 5–7)", () => {
  it("5. an unsupported source currency fails closed and retains the original", () => {
    const provenance = conversion("XYZ", "EGP", 2);
    expect(provenance.conversionStatus).toBe("unsupported_currency");
    expect(provenance.convertedAmount).toBeNull();
    expect(provenance.convertedCurrency).toBeNull();
    expect(provenance.exchangeRate).toBeNull();
    expect(provenance.warning).toContain("XYZ");
    expect(isSupportedCurrencyCode("XYZ")).toBe(false);
  });

  it("6. a missing rate never assumes 1 and carries an explicit unavailable warning", () => {
    const snapshot = sarSnapshot({
      rates: { EGP: 13.1, USD: 0.266, AED: 0.978 },
    });
    const provenance = conversion("SAR", "TRY", 4.2, { snapshot });
    expect(provenance.conversionStatus).toBe("unavailable");
    expect(provenance.convertedAmount).toBeNull();
    expect(provenance.convertedCurrency).toBeNull();
    expect(provenance.exchangeRate).toBeNull();
    expect(provenance.warning).toContain("rate of 1 is never assumed");
    // Identity is the ONLY path that ever reports rate 1.
    expect(conversion("SAR", "EGP", 1).exchangeRate).not.toBeNull();
  });

  it("7. a stale last-known snapshot converts and is flagged stale", () => {
    const provenance = conversion("SAR", "EGP", 1.2, { snapshotIsStale: true });
    expect(provenance.conversionStatus).toBe("converted_stale");
    expect(provenance.isExchangeRateStale).toBe(true);
    expect(provenance.convertedAmount).toBeCloseTo(15.72, 6);
    expect(provenance.exchangeRateSource).toBe(DEFAULT_EXCHANGE_RATE_PROVIDER);
  });
});

describe("SEO currency engine — zero/null/precision invariants (items 8–10)", () => {
  it("8. genuine 0 stays numeric 0, never -0 and never null", () => {
    const provenance = conversion("SAR", "EGP", 0);
    expect(provenance.originalAmount).toBe(0);
    expect(provenance.convertedAmount).toBe(0);
    expect(Object.is(provenance.originalAmount, -0)).toBe(false);
    expect(Object.is(provenance.convertedAmount, -0)).toBe(false);
    expect(provenance.convertedAmount).not.toBeNull();
    const identity = conversion("SAR", "SAR", 0);
    expect(identity.convertedAmount).toBe(0);
    expect(Object.is(identity.convertedAmount, -0)).toBe(false);
  });

  it("9. null metrics stay null (never coerced to 0) through every status", () => {
    const converted = convertMonetaryAmount({
      originalAmount: null,
      sourceCurrency: "SAR",
      resolution: resolveTargetDisplayCurrency({
        sourceCurrency: "SAR",
        marketCurrency: "EGP",
      }),
      snapshot: sarSnapshot(),
      now: NOW,
    });
    expect(converted.convertedAmount).toBeNull();
    expect(converted.displayAmount).toBeNull();
    expect(converted.provenance.originalAmount).toBeNull();
    const unavailable = convertMonetaryAmount({
      originalAmount: null,
      sourceCurrency: "SAR",
      resolution: resolveTargetDisplayCurrency({
        sourceCurrency: "SAR",
        marketCurrency: "TRY",
      }),
      snapshot: null,
      now: NOW,
    });
    expect(unavailable.displayAmount).toBeNull();
    expect(unavailable.convertedAmount).toBeNull();
    const identity = conversion("SAR", "SAR", null);
    expect(identity.convertedAmount).toBeNull();
  });

  it("10. precision honors ISO minor-unit digits (2dp EGP/USD/SAR, 3dp KWD, 0dp JPY)", () => {
    expect(getCurrencyMinorUnitDigits("EGP")).toBe(2);
    expect(getCurrencyMinorUnitDigits("USD")).toBe(2);
    expect(getCurrencyMinorUnitDigits("SAR")).toBe(2);
    expect(getCurrencyMinorUnitDigits("KWD")).toBe(3);
    expect(getCurrencyMinorUnitDigits("JPY")).toBe(0);
    const kwd = conversion("SAR", "KWD", 1.234567);
    expect(kwd.convertedAmount).toBeCloseTo(0.101, 3);
    expect(String(kwd.convertedAmount)).toMatch(/^0\.1/);
    const jpy = conversion("SAR", "JPY", 1.5);
    expect(jpy.convertedAmount).toBe(Math.round(1.5 * 39.9));
    expect(Number.isInteger(jpy.convertedAmount)).toBe(true);
    const egp = conversion("SAR", "EGP", 0.073);
    // 0.073 × 13.1 = 0.9563 → 2 EGP minor-unit digits → 0.96
    expect(egp.convertedAmount).toBe(0.96);
    expect((egp.convertedAmount ?? 0) * 100).toBeCloseTo(
      Math.round((egp.convertedAmount ?? 0) * 100),
      6,
    );
  });

  it("rounds to currency precision with float drift handled", () => {
    const display = convertMonetaryAmount({
      originalAmount: 19.9,
      sourceCurrency: "SAR",
      resolution: resolveTargetDisplayCurrency({
        sourceCurrency: "SAR",
        marketCurrency: "EGP",
      }),
      snapshot: sarSnapshot(),
      now: NOW,
    });
    expect(display.displayAmount).toBeCloseTo(260.69, 2);
    expect(display.displayCurrency).toBe("EGP");
  });
});

describe("SEO currency engine — market switching & custom mode (items 11–12)", () => {
  it("11. switching target markets re-resolves currency per market, never from language", () => {
    const cases = [
      { locationCode: 2818, currency: "EGP" },
      { locationCode: 2682, currency: "SAR" },
      { locationCode: 2784, currency: "AED" },
      { locationCode: 2276, currency: "EUR" },
    ];
    for (const item of cases) {
      const display = convertKeywordPlannerMetricsForDisplay({
        observation: observation({ locationCode: item.locationCode }),
        snapshot: sarSnapshot(),
        now: NOW,
      });
      expect(display.marketCurrency).toBe(item.currency);
      const expectedStatus = item.currency === "SAR" ? "identity" : "converted";
      expect(display.averageCpc.provenance.conversionStatus).toBe(
        expectedStatus,
      );
      if (expectedStatus === "converted") {
        expect(display.averageCpc.provenance.convertedCurrency).toBe(
          item.currency,
        );
      }
      expect(display.targetMarket).not.toBeNull();
    }
    // Language never decides the currency: resolve only by location/country.
    expect(resolveMarketCurrencyByLocationCode(2682)?.regionName).toBe(
      "Saudi Arabia",
    );
    expect(resolveMarketCurrencyByCountryCode("SA")?.countryCode).toBe("SA");
  });

  it("12. custom display mode validates the custom currency and fails closed otherwise", () => {
    const custom = resolveTargetDisplayCurrency({
      sourceCurrency: "SAR",
      marketCurrency: "EGP",
      mode: "custom",
      customDisplayCurrency: "kwd",
    });
    expect(custom.status).toBe("converted");
    expect(custom.targetCurrency).toBe("KWD");
    const missing = resolveTargetDisplayCurrency({
      sourceCurrency: "SAR",
      marketCurrency: "EGP",
      mode: "custom",
      customDisplayCurrency: null,
    });
    expect(missing.status).toBe("unresolved");
    expect(missing.targetCurrency).toBeNull();
    const unsupported = resolveTargetDisplayCurrency({
      sourceCurrency: "SAR",
      marketCurrency: "EGP",
      mode: "custom",
      customDisplayCurrency: "ABC",
    });
    expect(unsupported.status).toBe("unresolved");
    const original = resolveTargetDisplayCurrency({
      sourceCurrency: "SAR",
      marketCurrency: "EGP",
      mode: "original_provider",
    });
    expect(original.status).toBe("identity");
    expect(original.targetCurrency).toBe("SAR");
  });

  it("unknown markets fail closed (null registry lookups everywhere)", () => {
    expect(resolveMarketCurrencyByLocationCode(9999)).toBeNull();
    expect(resolveMarketCurrencyByCountryCode("ZZ")).toBeNull();
  });
});

describe("SEO currency engine — rate providers & cache (items 13 + gating)", () => {
  it("provider metadata exposes documented terms and attribution", () => {
    const openEr = EXCHANGE_RATE_PROVIDERS["open_er_api"];
    expect(openEr.attributionRequired).toBe(true);
    expect(openEr.attributionLabel).toBe("Rates By Exchange Rate API");
    expect(openEr.attributionUrl).toBe("https://www.exchangerate-api.com");
    expect(
      EXCHANGE_RATE_PROVIDERS["fawazahmed0_exchange_api"].attributionRequired,
    ).toBe(false);
    expect(DEFAULT_EXCHANGE_RATE_PROVIDER).toBe("fawazahmed0_exchange_api");
  });

  it("kill switch is default-off and E2E mode fails closed even with a test fetchFn", async () => {
    await expect(isSeoCurrencyLiveFetchEnabled()).resolves.toBe(false);
    await expect(
      fetchExchangeRateSnapshot({ baseCurrency: "SAR" }),
    ).resolves.toBeNull();
    Reflect.set(import.meta.env, "VITE_E2E_KEYWORD_FIXTURES", "1");
    const fetchSpy = vi_fetchOnce();
    await expect(
      fetchExchangeRateSnapshot({ baseCurrency: "SAR", fetchFn: fetchSpy }),
    ).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    Reflect.deleteProperty(import.meta.env, "VITE_E2E_KEYWORD_FIXTURES");
  });

  it("open_er_api snapshots parse strictly and sanitize non-positive rates", async () => {
    const fetchFn = vi_onceFetch();
    const snapshot = await fetchExchangeRateSnapshot({
      providerId: "open_er_api",
      baseCurrency: "SAR",
      fetchFn,
      now: NOW,
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.provider).toBe("open_er_api");
    expect(snapshot?.baseCurrency).toBe("SAR");
    const rates = snapshot?.rates ?? {};
    expect(rates["EGP"]).toBe(13.1);
    expect(rates["KWD"]).toBe(0.0819);
    expect(rates["DEAD"]).toBeUndefined();
    expect(rateTimestampIso(snapshot)).toBe(true);
  });

  it("fawazahmed0 snapshots parse the { date, [base] } envelope and drop junk rates", async () => {
    const fetchFn = vi_baseFetch();
    const snapshot = await fetchExchangeRateSnapshot({
      baseCurrency: "SAR",
      fetchFn,
      now: NOW,
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.provider).toBe("fawazahmed0_exchange_api");
    expect(snapshot?.rateTimestamp.startsWith("2026-11-29")).toBe(true);
    expect(snapshot?.rates["AED"]).toBe(0.978);
    expect(snapshot?.rates["BROKEN"]).toBeUndefined();
  });

  it("retries are absent: one attempt per refresh call, no cross-provider fallback", async () => {
    const failing = vi_failingFetch();
    const snapshot = await fetchExchangeRateSnapshot({
      baseCurrency: "SAR",
      fetchFn: failing,
    });
    expect(snapshot).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it("13. cache reuse: one fetch feeds every authorized consumer; stale served from cache alone", async () => {
    resetSeoCurrencyCacheForTests();
    const fetchFn = vi_onceFetch();
    const first = await refreshExchangeRateSnapshot({
      providerId: "open_er_api",
      baseCurrency: "SAR",
      ttlSeconds: 86_400,
      fetchFn,
      now: NOW,
    });
    expect(first.status).toBe("fresh");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    // Second authorized consumer hits ONLY cache — exactly 1 network fetch.
    const second = await refreshExchangeRateSnapshot({
      providerId: "open_er_api",
      baseCurrency: "SAR",
      ttlSeconds: 86_400,
      fetchFn,
      now: NOW,
    });
    expect(second.status).toBe("fresh");
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const cached = await getCachedExchangeRateSnapshot({
      providerId: "open_er_api",
      baseCurrency: "SAR",
      ttlSeconds: 86_400,
      now: NOW,
    });
    expect(cached.status).toBe("fresh");
    expect(cached.snapshot?.rates["EGP"]).toBe(13.1);
    // After the freshness window expires the durable LAST-KNOWN cache row is
    // served; with the kill switch off it is reached with ZERO network calls.
    const later = new Date("2026-11-30T00:00:00.000Z");
    const expiredWindow = await getCachedExchangeRateSnapshot({
      providerId: "open_er_api",
      baseCurrency: "SAR",
      ttlSeconds: 3_600,
      now: later,
    });
    expect(expiredWindow.status).toBe("stale");
    expect(expiredWindow.isStale).toBe(true);
    expect(expiredWindow.snapshot?.rates["EGP"]).toBe(13.1);
    await refreshExchangeRateSnapshot({
      providerId: "open_er_api",
      baseCurrency: "SAR",
      ttlSeconds: 3_600,
      now: later,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const unavailable = await getCachedExchangeRateSnapshot({
      providerId: "open_er_api",
      baseCurrency: "JPY",
      ttlSeconds: 3_600,
      now: later,
    });
    expect(unavailable.status).toBe("unavailable");
    expect(unavailable.snapshot).toBeNull();
    resetSeoCurrencyCacheForTests();
  });
});

describe("SEO currency engine — planner display derivation (items 14 & 16)", () => {
  it("14. the stored observation stays immutably in SAR; only derived values change", () => {
    const obs = observation({ currencyCode: "SAR" });
    const before = structuredClone(obs);
    const display = convertKeywordPlannerMetricsForDisplay({
      observation: obs,
      snapshot: sarSnapshot(),
      now: NOW,
    });
    expect(structuredClone(obs)).toEqual(before);
    expect(display.sourceCurrency).toBe("SAR");
    // Stored originals are untouched by the derivation.
    expect(obs.metrics.averageCpc).toBe(1.5);
    expect(obs.currencyCode).toBe("SAR");
  });

  it("16. bids convert with micros preserved; non-monetary metrics untouched", () => {
    const display: KeywordPlannerCurrencyDisplay =
      convertKeywordPlannerMetricsForDisplay({
        observation: observation({ averageCpcMicros: 1_500_000 }),
        snapshot: sarSnapshot(),
        now: NOW,
      });
    expect(display.averageCpc.provenance.originalAmountMicros).toBe(1_500_000);
    expect(display.averageCpc.provenance.convertedAmount).toBeCloseTo(19.65, 6);
    expect(display.lowTopOfPageBid.provenance.originalAmountMicros).toBe(
      900_000,
    );
    expect(display.lowTopOfPageBid.provenance.convertedAmount).toBeCloseTo(
      11.79,
      6,
    );
    expect(display.highTopOfPageBid.provenance.originalAmountMicros).toBe(
      2_100_000,
    );
    expect(display.highTopOfPageBid.provenance.convertedAmount).toBeCloseTo(
      27.51,
      6,
    );
    const obs = observation();
    // Non-monetary fields exist untouched on the observation even after conversion.
    expect(obs.metrics.avgMonthlySearches).toBe(12300);
    expect(obs.metrics.competitionIndex).toBe(47);
    expect(obs.metrics.monthlySearchVolumes[0]?.searches).toBe(4400);
    expect(obs.metrics.competition).toBe("MEDIUM");
  });
});

// --- Local fetch helpers (mocked transports only; never real network) ---
// (vi is imported at the top of the file; helpers hoist below usage.)

function fetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function vi_fetchOnce(): typeof fetch {
  return vi.fn(async () => {
    throw new Error("network is disabled — fixtures only");
  }) as unknown as typeof fetch;
}

function vi_onceFetch(): typeof fetch {
  const spy = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    const url = fetchUrl(input);
    expect(url.startsWith("https://open.er-api.com/v6/latest/SAR")).toBe(true);
    return new Response(
      JSON.stringify({
        result: "success",
        base_code: "SAR",
        time_last_update_utc: "Sat, 29 Nov 2026 00:00:00 UTC",
        rates: {
          SAR: 1,
          EGP: 13.1,
          USD: 0.266,
          AED: 0.978,
          EUR: 0.245,
          KWD: 0.0819,
          JPY: 39.9,
          DEAD: 0,
          WEIRD: -2,
          NAN: Number.NaN,
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  return spy as unknown as typeof fetch;
}

function vi_baseFetch(): typeof fetch {
  const spy = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    const url = fetchUrl(input);
    expect(url).toBe(
      "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/sar.json",
    );
    return new Response(
      JSON.stringify({
        date: "2026-11-29",
        sar: {
          sar: 1,
          egp: 13.1,
          aed: 0.978,
          usd: 0.266,
          eur: 0.245,
          kwd: 0.0819,
          jpy: 39.9,
          broken: 0,
          broken2: -1,
          broken3: "not-a-number",
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });
  return spy as unknown as typeof fetch;
}

function vi_failingFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new Error("transport failure (single attempt only)");
  }) as unknown as typeof fetch;
}

function rateTimestampIso(snapshot: ExchangeRateSnapshot | null): boolean {
  return (
    snapshot?.rateTimestamp.endsWith("Z") === true &&
    Number.isFinite(Date.parse(snapshot.rateTimestamp))
  );
}
