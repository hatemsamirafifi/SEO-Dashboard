import type * as PlannerAuthModule from "@/server/lib/google-ads-keyword-planner/auth";
import * as offlineSuiteMocks from "./offline-suite-mocks";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getGoogleAdsKeywordPlannerSettingsView } from "@/server/features/settings/services/GoogleAdsKeywordPlannerSettingsService";
import type { GoogleAdsKeywordPlannerConfig } from "@/server/lib/google-ads-keyword-planner/config";
import { normalizeHistoricalMetricsResponse } from "@/server/lib/google-ads-keyword-planner/historical-metrics";
import { saveKeywordPlannerObservations } from "@/server/lib/google-ads-keyword-planner/cache";
import { computeKeywordPlannerAccountHash } from "@/server/lib/google-ads-keyword-planner/types";
import { ensureUnifiedItem } from "../unified-discovery-sources";
import type { UnifiedKeywordItem } from "../unified-discovery";
import { mergeIndependentGoogleAdsPlannerMetricsIntoMap } from "./hydration";
import {
  historicalMetricsRow,
  startOfflineMiniflareR2,
} from "./offline-suite-shared";
import { getSerperCachedKeywordsTool } from "@/server/mcp/tools/get-serper-cached-keywords";
import {
  getCachedExchangeRateSnapshot,
  resetSeoCurrencyCacheForTests,
  storeExchangeRateSnapshot,
  type ExchangeRateSnapshot,
} from "@/server/lib/seo-currency";
import { keywordResearchExportRow } from "@/client/features/keywords/state/keywordControllerActions";
import { applyKeywordFiltersAndSort } from "@/client/features/keywords/hooks/useKeywordFiltering";
import { EMPTY_FILTERS } from "@/client/features/keywords/keywordResearchTypes";
import type { KeywordResearchRow } from "@/types/keywords";

/**
 * Offline INTEGRATION suite for the dynamic target-market currency engine
 * (Amendment Section 11 items 13–20). Everything is fixture-based: ZERO live
 * Google Ads calls and ZERO live FX requests (global fetch is stubbed and
 * must never be reached). Item 15 (CPC sorting) is asserted here plus in
 * targeted useKeywordFiltering.test.ts unit tests.
 */

const { envHolder, mocks, resetOfflineMockState } = offlineSuiteMocks;
vi.mock(
  "@/server/lib/google-ads-keyword-planner/auth",
  async (importOriginal) => {
    const actual = await importOriginal<typeof PlannerAuthModule>();
    // Grants list needs a D1 `account` table the offline Miniflare env does not
    // seed; the read-only settings view only uses it for its masked card data.
    return {
      ...actual,
      listAvailableGoogleAdsGrantsReadOnly: vi.fn(async () => []),
    };
  },
);
const SMS_PROJECT = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
const NOW = new Date("2026-11-29T00:00:00.000Z");
const DATE_RANGE = {
  start: { year: 2025, month: 11 },
  end: { year: 2026, month: 10 },
};
let accountSequence = 0;

async function storeConfig(
  organizationId: string,
  patch: Partial<GoogleAdsKeywordPlannerConfig> = {},
): Promise<string> {
  accountSequence += 1;
  const customerId = String(400000000 + accountSequence).padStart(10, "0");
  CUSTOMER_IDS[organizationId] = customerId;
  await offlineSuiteStores(organizationId, {
    ...patch,
    customerId,
    grantAccountId: `grant-${customerId}`,
  });
  return customerId;
}

async function offlineSuiteStores(
  organizationId: string,
  patch: Partial<GoogleAdsKeywordPlannerConfig>,
): Promise<void> {
  const { storeKeywordPlannerConfig } = await import("./offline-suite-shared");
  await storeKeywordPlannerConfig(mocks.settingsDb, organizationId, {
    enabled: true,
    grantUserId: "user_offline",
    billingCurrencyCode: "SAR",
    cloudApiReadyRecorded: true,
    accessLevelRecorded: "STANDARD",
    keywordPlanningPermissionRecorded: true,
    rateLimitSpacingMs: 0,
    ...patch,
  });
}

const CUSTOMER_IDS: Record<string, string> = {};
function customerIdOf(organizationId: string): string {
  return CUSTOMER_IDS[organizationId] ?? "400000000";
}

async function accountHashOf(organizationId: string): Promise<string> {
  return computeKeywordPlannerAccountHash({
    customerId: customerIdOf(organizationId),
    loginCustomerId: null,
    grantAccountId: `grant-${customerIdOf(organizationId)}`,
  });
}

const SAR_FX: ExchangeRateSnapshot = {
  provider: "fawazahmed0_exchange_api",
  baseCurrency: "SAR",
  rates: {
    SAR: 1,
    EGP: 13.1,
    USD: 0.266,
    AED: 0.978,
    EUR: 0.245,
    JPY: 39.9,
    KWD: 0.0819,
  },
  rateTimestamp: "2026-11-28T00:00:00.000Z",
  // Fresh fetch time (real clock) so the 24h freshness window holds; the
  // upstream rateTimestamp stays fixed for provenance assertions.
  fetchedAt: new Date().toISOString(),
};

async function seedSarFx(): Promise<void> {
  await storeExchangeRateSnapshot({
    providerId: "fawazahmed0_exchange_api",
    baseCurrency: "SAR",
    snapshot: SAR_FX,
    ttlSeconds: 86_400,
  });
}

/** Seeds one planner observation (original SAR amounts) at a market scope. */
async function seedSarObservation(input: {
  organizationId: string;
  keyword: string;
  locationCode: number;
}): Promise<void> {
  const accountHash = await accountHashOf(input.organizationId);
  const normalized = await normalizeHistoricalMetricsResponse(
    { results: [historicalMetricsRow({ text: input.keyword })] },
    {
      submittedKeywords: [input.keyword],
      accountHash,
      network: "GOOGLE_SEARCH",
      locationCode: input.locationCode,
      languageCode: "ar",
      dateRange: DATE_RANGE,
      currencyCode: "SAR",
      marketCurrencyCode: "EGP",
      providerTimestamp: NOW.toISOString(),
      fetchedAt: NOW.toISOString(),
    },
  );
  await saveKeywordPlannerObservations({
    organizationId: input.organizationId,
    accountHash,
    result: normalized,
    ttlSeconds: 7 * 86_400,
    now: NOW,
  });
}

function serperSnapshotFor(keyword: string, locationCode = 2818): unknown {
  return {
    seedKeyword: keyword,
    normalizedQuery: keyword,
    locationCode,
    gl: locationCode === 2682 ? "sa" : "eg",
    hl: "ar",
    suggestions: [{ value: keyword, type: "QUERY", relevance: 950 }],
    fetchedAt: "2026-11-26T00:00:00.000Z",
    source: "serper",
    fromCache: true,
  };
}

function stubFetchForbidden(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error(
        "ZERO live Google Ads/FX/OAuth network requests allowed (fixtures only).",
      );
    }),
  );
}

type SamResult = {
  structuredContent: {
    items: Array<Record<string, unknown>>;
    googleAdsKeywordPlannerCache: Record<string, unknown>;
    creditsConsumed: number;
  };
};

async function runSam(input: {
  organizationId: string;
  locationCode?: number;
}): Promise<SamResult> {
  return (await getSerperCachedKeywordsTool.handler(
    {
      projectId: SMS_PROJECT,
      locationCode: input.locationCode ?? 2818,
      languageCode: "ar",
      limit: 50,
    },
    {
      auth: { organizationId: input.organizationId, userId: "user_sam" },
      baseUrl: "http://localhost:3101",
    } as never,
  )) as unknown as SamResult;
}

function rowFixture(
  keyword: string,
  fields: { cpc: number | null; currency: string },
): KeywordResearchRow {
  return {
    keyword,
    searchVolume: 100,
    trend: [],
    keywordDifficulty: 10,
    cpc: fields.cpc,
    competition: 0.5,
    intent: "unknown",
    cpcCurrencyCode: fields.currency,
    sourceCurrencyCode: fields.cpc === null ? fields.currency : "SAR",
    displayCurrencyCode: fields.currency,
    averageCpcOriginal: fields.cpc === null ? null : 1.5,
    lowTopOfPageBidOriginal: fields.cpc === null ? null : 0.9,
    highTopOfPageBidOriginal: fields.cpc === null ? null : 2.1,
    currencyConversion: {
      sourceCurrencyCode: "SAR",
      marketCurrencyCode: "EGP",
      displayCurrencyCode: fields.currency,
      targetMarket: "Egypt",
      metrics: {
        averageCpc:
          fields.cpc === null
            ? null
            : {
                originalAmount: 1.5,
                originalAmountMicros: 1_500_000,
                originalCurrency: "SAR",
                convertedAmount: 19.65,
                convertedCurrency: fields.currency,
                exchangeRate: 13.1,
                exchangeRateSource: "fawazahmed0_exchange_api",
                exchangeRateTimestamp: "2026-11-28T00:00:00.000Z",
                conversionTimestamp: "2026-11-29T00:00:00.000Z",
                conversionStatus: "converted",
                isExchangeRateStale: false,
                targetMarket: "Egypt",
                measurementTimestamp: "2026-11-29T00:00:00.000Z",
              },
        lowTopOfPageBid: null,
        highTopOfPageBid: null,
      },
      warning: null,
    },
  };
}

describe("Dynamic target-market currency engine — offline integration (items 13–20)", () => {
  let disposeProxy: (() => Promise<void>) | null = null;
  beforeAll(async () => {
    const started = await startOfflineMiniflareR2();
    envHolder.env = started.env as never;
    disposeProxy = started.dispose;
  }, 180_000);
  afterAll(async () => {
    envHolder.env = {};
    await disposeProxy?.();
  });
  beforeEach(() => {
    resetOfflineMockState();
    resetSeoCurrencyCacheForTests();
    for (const key of Object.keys(CUSTOMER_IDS)) delete CUSTOMER_IDS[key];
  });

  it("13. shares the FX cache across authorized projects with zero extra network calls", async () => {
    const org = "org_fx_cache_share";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await storeConfig(org);
    const keyword = "أسعار ملاعب صناعية بالقاهرة";
    await seedSarObservation({
      organizationId: org,
      keyword,
      locationCode: 2818,
    });
    await seedSarFx();
    stubFetchForbidden();
    try {
      const mapA = new Map<string, UnifiedKeywordItem>();
      ensureUnifiedItem(mapA, keyword, 2818, "ar");
      await mergeIndependentGoogleAdsPlannerMetricsIntoMap(mapA, {
        organizationId: org,
        locationCode: 2818,
        lang: "ar",
        now: NOW,
      });
      const mapB = new Map<string, UnifiedKeywordItem>();
      ensureUnifiedItem(mapB, keyword, 2818, "ar");
      await mergeIndependentGoogleAdsPlannerMetricsIntoMap(mapB, {
        organizationId: org,
        locationCode: 2818,
        lang: "ar",
        now: NOW,
      });
      // Two project lookups, ONE cached snapshot: 0 live network calls.
      expect(globalThis.fetch).not.toHaveBeenCalled();
      const rowA = mapA.get(keyword) as UnifiedKeywordItem;
      const rowB = mapB.get(keyword) as UnifiedKeywordItem;
      expect(rowA.currencyConversion?.displayCurrencyCode).toBe("EGP");
      expect(rowB.currencyConversion?.displayCurrencyCode).toBe("EGP");
      const cached = await getCachedExchangeRateSnapshot({
        providerId: "fawazahmed0_exchange_api",
        baseCurrency: "SAR",
        ttlSeconds: 86_400,
        now: NOW,
      });
      expect(cached.status).toBe("fresh");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("14. hydration converts display CPC but the stored observation stays original SAR", async () => {
    const org = "org_original_preserved";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await storeConfig(org);
    const keyword = "تكلفة تركيب أرضيات صناعية";
    await seedSarObservation({
      organizationId: org,
      keyword,
      locationCode: 2818,
    });
    await seedSarFx();
    const map = new Map<string, UnifiedKeywordItem>();
    ensureUnifiedItem(map, keyword, 2818, "ar");
    await mergeIndependentGoogleAdsPlannerMetricsIntoMap(map, {
      organizationId: org,
      locationCode: 2818,
      lang: "ar",
      now: NOW,
    });
    const row = map.get(keyword) as UnifiedKeywordItem;
    // Primary display row values: converted to the Egypt market currency.
    expect(row.cpc).toBeCloseTo(1.5 * 13.1, 6);
    expect(row.cpcCurrencyCode).toBe("EGP");
    expect(row.displayCurrencyCode).toBe("EGP");
    expect(row.sourceCurrencyCode).toBe("SAR");
    expect(row.marketCurrencyCode).toBe("EGP");
    // Original provider values remain immutable inside googleAdsMetrics.
    expect(row.googleAdsMetrics?.averageCpc).toBe(1.5);
    expect(row.googleAdsMetrics?.currencyCode).toBe("SAR");
    expect(row.googleAdsMetrics?.displayCurrencyCode).toBe("EGP");
    expect(row.googleAdsMetrics?.averageCpcOriginal).toBe(1.5);
    expect(row.averageCpcOriginal).toBe(1.5);
    expect(row.lowTopOfPageBidOriginal).toBe(0.9);
    expect(row.highTopOfPageBidOriginal).toBe(2.1);
    const cpcProvenance = row.currencyConversion?.metrics.averageCpc;
    expect(cpcProvenance?.originalCurrency).toBe("SAR");
    expect(cpcProvenance?.convertedCurrency).toBe("EGP");
    expect(cpcProvenance?.convertedAmount).toBeCloseTo(19.65, 6);
    // Non-monetary fields untouched.
    expect(row.searchVolume).toBe(12300);
    expect(row.keywordDifficulty).toBeNull();
  });

  it("15. CPC sorting keeps compatible currencies ranked; incompatible rows pinned after; filters safe", () => {
    const egpRowA = rowFixture("egp a", { cpc: 20, currency: "EGP" });
    const egpRowB = rowFixture("egp b", { cpc: 5, currency: "EGP" });
    const sarUnconverted = rowFixture("sar row", { cpc: 1, currency: "SAR" });
    const nullRow = rowFixture("null row", { cpc: null, currency: "EGP" });
    const args = {
      rows: [nullRow, sarUnconverted, egpRowA, egpRowB],
      filters: EMPTY_FILTERS,
    };
    expect(
      applyKeywordFiltersAndSort({ ...args, sortField: "cpc", sortDir: "asc" }),
    ).toEqual([egpRowB, egpRowA, sarUnconverted, nullRow]);
    expect(
      applyKeywordFiltersAndSort({
        ...args,
        sortField: "cpc",
        sortDir: "desc",
      }),
    ).toEqual([egpRowA, egpRowB, sarUnconverted, nullRow]);
    // Explicit primary currency wins over dataset mode.
    expect(
      applyKeywordFiltersAndSort({
        ...args,
        sortField: "cpc",
        sortDir: "asc",
        displayCurrency: "SAR",
      }),
    ).toEqual([sarUnconverted, egpRowA, egpRowB, nullRow]);
    // min/max CPC never mixes incompatible currencies: the dominant display
    // currency (EGP) defines the range; the SAR row is excluded, EGP rows pass.
    expect(
      applyKeywordFiltersAndSort({
        rows: [egpRowA, egpRowB, sarUnconverted],
        filters: { ...EMPTY_FILTERS, minCpc: "6" },
        sortField: "keyword",
        sortDir: "asc",
      }).map((r) => r.keyword),
    ).toEqual(["egp a"]);
    // CSV export carries the full provenance columns (legacy columns intact + 10 appended KGR columns).
    expect(keywordResearchExportRow(egpRowA)).toEqual([
      "egp a",
      100,
      20,
      0.5,
      10,
      "unknown",
      "",
      "EGP",
      1.5,
      "SAR",
      "EGP",
      13.1,
      "fawazahmed0_exchange_api",
      "converted",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
    ]);
  });

  it("17. SAM exposes converted EGP vs Saudi SAR identity with full provenance, 0 ops, 0 FX", async () => {
    // Deterministic wall clock: planner observations are seeded at the fixed
    // NOW with a 7-day TTL, but the SAM read path resolves them against the
    // real clock. Pin only `Date` (async/Promise/microtask APIs stay real)
    // so the fixture window stays valid regardless of when the suite runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      const orgEgypt = "org_sam_egp";
      const orgSaudi = "org_sam_sar";
      process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
      const customerId = await storeConfig(orgEgypt);
      await storeConfig(orgSaudi);
      const keyword = "شركات ملاعب صناعية بالقاهرة";
      // Serper fixtures for both the Egypt (2818) and Saudi (2682) markets so
      // each organization's runSam call can resolve its own market snapshot.
      mocks.serperSnapshots = [
        serperSnapshotFor(keyword, 2818),
        serperSnapshotFor(keyword, 2682),
      ];
      await seedSarObservation({
        organizationId: orgEgypt,
        keyword,
        locationCode: 2818,
      });
      await seedSarObservation({
        organizationId: orgSaudi,
        keyword,
        locationCode: 2682,
      });
      await seedSarFx();
      stubFetchForbidden();

      const resultEgypt = await runSam({
        organizationId: orgEgypt,
        locationCode: 2818,
      });
      const item = resultEgypt.structuredContent.items.find(
        (row) => row.keyword === keyword,
      );
      const metrics = item?.googleAdsMetrics as
        | Record<string, unknown>
        | undefined;
      expect(metrics?.source).toBe("google_ads_keyword_planner");
      const conversion = metrics?.currencyConversion as
        | Record<string, unknown>
        | undefined;
      expect(conversion?.sourceCurrencyCode).toBe("SAR");
      expect(conversion?.marketCurrencyCode).toBe("EGP");
      expect(conversion?.displayCurrencyCode).toBe("EGP");
      expect(conversion?.targetMarket).toBe("Egypt");
      const cpcProvenance = (conversion?.metrics as Record<string, unknown>)
        ?.averageCpc as Record<string, unknown>;
      expect(cpcProvenance.conversionStatus).toBe("converted");
      expect(cpcProvenance.originalCurrency).toBe("SAR");
      expect(cpcProvenance.originalAmount).toBe(1.5);
      expect(cpcProvenance.convertedAmount).toBeCloseTo(19.65, 6);
      expect(cpcProvenance.convertedCurrency).toBe("EGP");
      expect(cpcProvenance.exchangeRate).toBe(13.1);
      expect(cpcProvenance.exchangeRateSource).toBe("fawazahmed0_exchange_api");
      expect(cpcProvenance.exchangeRateTimestamp).toBe(
        "2026-11-28T00:00:00.000Z",
      );
      expect(cpcProvenance.measurementTimestamp).toBe(
        "2026-11-29T00:00:00.000Z",
      );
      expect(cpcProvenance.isExchangeRateStale).toBe(false);
      expect(item?.cpc).toBeCloseTo(19.65, 6);
      expect(item?.cpcCurrencyCode).toBe("EGP");
      expect(item?.displayCurrencyCode).toBe("EGP");
      const summary =
        resultEgypt.structuredContent.googleAdsKeywordPlannerCache;
      expect(summary.apiOperationsConsumed).toBe(0);
      expect(summary.fxRequestsConsumed).toBe(0);
      expect(summary.requiresProjectAdvertisingConnection).toBe(false);
      expect(summary.sourceCurrencies).toEqual(["SAR"]);
      expect(summary.currencies).toEqual(["SAR"]);
      expect(summary.displayCurrencies).toEqual(["EGP"]);
      expect(summary.conversionStatuses).toContain("converted");
      expect(summary.metricDistinctionNote).toBeTruthy();
      expect(String(summary.metricDistinctionNote)).toContain(
        "never invents exchange rates",
      );
      expect(resultEgypt.structuredContent.creditsConsumed).toBe(0);
      expect(JSON.stringify(resultEgypt)).not.toContain(customerId);

      // Saudi Arabia project on the SAME SAR source: identity conversion.
      const resultSaudi = await runSam({
        organizationId: orgSaudi,
        locationCode: 2682,
      });
      const saudiItem = resultSaudi.structuredContent.items.find(
        (row) => row.keyword === keyword,
      );
      const saudiConversion = (saudiItem?.currencyConversion ?? {}) as Record<
        string,
        unknown
      >;
      expect(saudiConversion.sourceCurrencyCode).toBe("SAR");
      expect(saudiConversion.marketCurrencyCode).toBe("SAR");
      expect(saudiConversion.displayCurrencyCode).toBe("SAR");
      expect(saudiConversion.targetMarket).toBe("Saudi Arabia");
      const saudiCpc = ((saudiConversion.metrics as Record<string, unknown>)
        ?.averageCpc ?? {}) as Record<string, unknown>;
      expect(saudiCpc.conversionStatus).toBe("identity");
      expect(saudiCpc.exchangeRate).toBe(1);
      expect(saudiCpc.isExchangeRateStale).toBe(false);
      expect(saudiCpc.originalAmount).toBe(1.5);
      expect(saudiCpc.convertedAmount).toBe(1.5);
      const saudiSummary =
        resultSaudi.structuredContent.googleAdsKeywordPlannerCache;
      expect(saudiSummary.apiOperationsConsumed).toBe(0);
      expect(saudiSummary.fxRequestsConsumed).toBe(0);
      expect(saudiSummary.displayCurrencies).toEqual(["SAR"]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("18. currency switching triggers ZERO additional Google Ads requests", async () => {
    const org = "org_switch_no_ops";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await storeConfig(org);
    const keyword = "أملعب كرة قدم صناعي بمصر";
    for (const locationCode of [2818, 2682, 2784, 2276]) {
      await seedSarObservation({ organizationId: org, keyword, locationCode });
    }
    await seedSarFx();
    stubFetchForbidden();
    try {
      const expected: Record<number, { display: string; status: string }> = {
        2818: { display: "EGP", status: "converted" },
        2682: { display: "SAR", status: "identity" },
        2784: { display: "AED", status: "converted" },
        2276: { display: "EUR", status: "converted" },
      };
      for (const locationCode of [2818, 2682, 2784, 2276]) {
        const map = new Map<string, UnifiedKeywordItem>();
        ensureUnifiedItem(map, keyword, locationCode, "ar");
        await mergeIndependentGoogleAdsPlannerMetricsIntoMap(map, {
          organizationId: org,
          locationCode,
          lang: "ar",
          now: NOW,
        });
        const row = map.get(keyword) as UnifiedKeywordItem;
        expect(row.cpcCurrencyCode).toBe(expected[locationCode]?.display);
        expect(row.currencyConversion?.marketCurrencyCode).toBe(
          expected[locationCode]?.display,
        );
        expect(
          row.currencyConversion?.metrics.averageCpc?.conversionStatus,
        ).toBe(expected[locationCode]?.status);
      }
      expect(globalThis.fetch).not.toHaveBeenCalled();
      // Egypt → Saudi → UAE → Germany all used ONE cached snapshot.
      const stored = await getCachedExchangeRateSnapshot({
        providerId: "fawazahmed0_exchange_api",
        baseCurrency: "SAR",
        ttlSeconds: 86_400,
        now: NOW,
      });
      expect(stored.status).toBe("fresh");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("19. stays independent from legacy GOOGLE_ADS_ENABLED (never read, never altered)", async () => {
    const org = "org_fx_legacy_isolated";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    process.env.GOOGLE_ADS_ENABLED = "false";
    await storeConfig(org);
    const keyword = "ملاعب صناعية مصر اسعار";
    await seedSarObservation({
      organizationId: org,
      keyword,
      locationCode: 2818,
    });
    await seedSarFx();
    stubFetchForbidden();
    try {
      // Independent hydration NEVER consults a project advertising connection.
      const map = new Map<string, UnifiedKeywordItem>();
      ensureUnifiedItem(map, keyword, 2818, "ar");
      await mergeIndependentGoogleAdsPlannerMetricsIntoMap(map, {
        organizationId: org,
        locationCode: 2818,
        lang: "ar",
        now: NOW,
      });
      const row = map.get(keyword) as UnifiedKeywordItem;
      expect(row.currencyConversion).not.toBeNull();
      expect(row.currencyConversion?.displayCurrencyCode).toBe("EGP");
      // The strictly read-only settings view also issues zero legacy lookups.
      const view = await getGoogleAdsKeywordPlannerSettingsView({
        organizationId: org,
        userId: "user_offline",
      });
      // The seeded cached snapshot is actually read: fresh inside the fresh
      // TTL window, durable last-known ("stale") once it expires — never
      // "unavailable" and never a live FX/Google call.
      expect(["fresh", "stale"]).toContain(view.exchangeRateStatus.status);
      // SAM stays a cache-only inspector: 0 API ops, 0 FX requests, and no
      // project advertising connection involved in its summary.
      const sam = await runSam({ organizationId: org });
      const summary = sam.structuredContent.googleAdsKeywordPlannerCache;
      expect(summary.requiresProjectAdvertisingConnection).toBe(false);
      expect(summary.apiOperationsConsumed).toBe(0);
      expect(summary.fxRequestsConsumed).toBe(0);
      // The currency engine never touches legacy Ads state — GOOGLE_ADS_ENABLED
      // remains exactly as the operator set it, and no ads connection lookup
      // ran through the independent engine (unlike the legacy unified merge,
      // which may harmlessly read its own connection row and see null).
      expect(process.env.GOOGLE_ADS_ENABLED).toBe("false");
      expect(globalThis.fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("20. org A custom display currency never leaks into org B; FX cache shared cleanly", async () => {
    // Same deterministic `Date` pin as item 17: the SAM planner-observation
    // reads use the real clock while fixtures expire at NOW + 7 days.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
      const orgA = "org_custom_usd";
      const orgB = "org_custom_kwd";
      await storeConfig(orgA, {
        currencyMode: "custom",
        customDisplayCurrency: "USD",
      });
      await storeConfig(orgB, {
        currencyMode: "custom",
        customDisplayCurrency: "KWD",
      });
      const keyword = "مواصفات ملاعب صناعية خارجية";
      mocks.serperSnapshots = [serperSnapshotFor(keyword)];
      await seedSarObservation({
        organizationId: orgA,
        keyword,
        locationCode: 2818,
      });
      await seedSarObservation({
        organizationId: orgB,
        keyword,
        locationCode: 2818,
      });
      await seedSarFx();
      stubFetchForbidden();

      const samA = await runSam({ organizationId: orgA });
      const samB = await runSam({ organizationId: orgB });
      const rowA =
        samA.structuredContent.items.find((r) => r.keyword === keyword) ?? {};
      const rowB =
        samB.structuredContent.items.find((r) => r.keyword === keyword) ?? {};
      expect(rowA.displayCurrencyCode).toBe("USD");
      expect(rowB.displayCurrencyCode).toBe("KWD");
      const conversionA = (rowA.currencyConversion ?? {}) as Record<
        string,
        unknown
      >;
      const conversionB = (rowB.currencyConversion ?? {}) as Record<
        string,
        unknown
      >;
      expect(conversionA.displayCurrencyCode).toBe("USD");
      expect(conversionB.displayCurrencyCode).toBe("KWD");
      // Source currency never leaks between organizations; the shared FX
      // cache row is reused with ZERO fetches.
      expect(conversionA.sourceCurrencyCode).toBe("SAR");
      expect(conversionB.sourceCurrencyCode).toBe("SAR");
      expect(globalThis.fetch).not.toHaveBeenCalled();
      const cached = await getCachedExchangeRateSnapshot({
        providerId: "fawazahmed0_exchange_api",
        baseCurrency: "SAR",
        ttlSeconds: 86_400,
        now: NOW,
      });
      expect(cached.status).toBe("fresh");
      expect(cached.snapshot?.rates["USD"]).toBe(0.266);
      expect(cached.snapshot?.rates["KWD"]).toBe(0.0819);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
