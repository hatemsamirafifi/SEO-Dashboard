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
import {
  getCachedKeywordPlannerObservation,
  listCachedKeywordPlannerObservationsForScope,
} from "@/server/lib/google-ads-keyword-planner/cache";
import {
  computeKeywordPlannerAccountHash,
  normalizeSubmittedKeyword,
} from "@/server/lib/google-ads-keyword-planner/types";
import { normalizeHistoricalMetricsResponse } from "@/server/lib/google-ads-keyword-planner/historical-metrics";
const { envHolder, mocks, resetOfflineMockState } = offlineSuiteMocks;
import { previewSelectiveMetricEnrichment } from "../selective-enrichment-preview";
import { executeSelectiveMetricEnrichment } from "../selective-enrichment-execute";
import { assembleUnifiedCachedKeywords } from "../unified-discovery";
import { ensureUnifiedItem } from "../unified-discovery-sources";
import type { UnifiedKeywordItem } from "../unified-discovery";
import {
  mergeIndependentGoogleAdsPlannerMetricsIntoMap,
  plannerMetricsFromObservation,
} from "./hydration";
import {
  historicalMetricsRow,
  makeFetchFunction,
  plannerDeps,
  seedPlannerCache,
  startOfflineMiniflareR2,
  storeKeywordPlannerConfig,
} from "./offline-suite-shared";

const SMS_PROJECT = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
const NOW = new Date("2026-11-29T00:00:00.000Z");
let accountSequence = 0;

async function storeConfig(
  organizationId: string,
): Promise<{ customerId: string; accountHash: string }> {
  accountSequence += 1;
  const customerId = String(300000000 + accountSequence).padStart(10, "0");
  await storeKeywordPlannerConfig(mocks.settingsDb, organizationId, {
    enabled: true,
    customerId,
    grantAccountId: `grant-${customerId}`,
    grantUserId: "user_offline",
    billingCurrencyCode: "AED",
    cloudApiReadyRecorded: true,
    accessLevelRecorded: "STANDARD",
    keywordPlanningPermissionRecorded: true,
    rateLimitSpacingMs: 0,
  });
  const accountHash = await computeKeywordPlannerAccountHash({
    customerId,
    loginCustomerId: null,
    grantAccountId: `grant-${customerId}`,
  });
  return { customerId, accountHash };
}

describe("Independent Google Ads Keyword Planner — Brief 2 offline suite (Part B1: currency & hydration)", () => {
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
  });

  it("scenario 8: Egypt target with AED billing keeps AED, never fabricates EGP, and warns on mismatch", async () => {
    const org = "org_currency_iso";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const { customerId } = await storeConfig(org);
    const keyword = "أسعار أرضيات ملاعب صناعية";
    const wire = makeFetchFunction([
      {
        status: 200,
        body: { results: [historicalMetricsRow({ text: keyword })] },
      },
    ]);
    const attempt = await previewSelectiveMetricEnrichment(
      {
        projectId: SMS_PROJECT,
        locationCode: 2818,
        languageCode: "ar",
        keywords: [keyword],
        fields: ["searchVolume", "cpc"],
        provider: "google_ads_keyword_planner",
      },
      { organizationId: org },
      plannerDeps(wire.fetchFn),
    );
    expect(attempt.warnings.join("\n")).toContain(
      "differs from research customer billing currency (AED).",
    );
    const result = await executeSelectiveMetricEnrichment(
      {
        projectId: SMS_PROJECT,
        locationCode: 2818,
        languageCode: "ar",
        provider: "google_ads_keyword_planner",
        fields: ["searchVolume", "cpc"],
        keywords: attempt.eligibleKeywords,
        confirmedByUser: true,
        confirmationToken: attempt.confirmationToken ?? "",
      },
      { organizationId: org },
      plannerDeps(wire.fetchFn),
    );
    expect(result.billingCurrencyCode).toBe("AED");
    expect(JSON.stringify(result.items)).not.toContain("EGP");
    expect(result.warnings.join("\n")).toContain(
      "are returned in AED; display conversion applies through the SEO currency engine.",
    );
    const accountHash = await computeKeywordPlannerAccountHash({
      customerId,
      loginCustomerId: null,
      grantAccountId: `grant-${customerId}`,
    });
    const cached = await getCachedKeywordPlannerObservation({
      organizationId: org,
      accountHash,
      submittedKeyword: keyword,
      locationCode: 2818,
      languageCode: "ar",
      network: "GOOGLE_SEARCH",
      dateRangeKey: "2025-11..2026-10",
      currencyCode: "AED",
      now: NOW,
    });
    expect(cached?.currencyCode).toBe("AED");
    expect(wire.urls).toHaveLength(1);
  });

  it("scenario 9: GOOGLE_SEARCH vs GOOGLE_SEARCH_AND_PARTNERS keep distinct cache identities", async () => {
    const org = "org_network_iso";
    const { accountHash } = await storeConfig(org);
    const keyword = "أرضيات بولي يوريثان للجيم";
    await seedPlannerCache({
      organizationId: org,
      accountHash,
      keywords: [keyword],
      currencyCode: "AED",
      rows: [historicalMetricsRow({ text: keyword })],
    });
    const shared = {
      organizationId: org,
      accountHash,
      submittedKeyword: keyword,
      locationCode: 2818,
      languageCode: "ar",
      dateRangeKey: "2025-11..2026-10",
      currencyCode: "AED",
      now: NOW,
    };
    const search = await getCachedKeywordPlannerObservation({
      ...shared,
      network: "GOOGLE_SEARCH",
    });
    const partners = await getCachedKeywordPlannerObservation({
      ...shared,
      network: "GOOGLE_SEARCH_AND_PARTNERS",
    });
    expect(search?.metrics.avgMonthlySearches).toBe(12300);
    expect(partners).toBeNull();
  });

  it("scenario 11: Arabic spelling variants (إنشاء vs انشاء) share one measurement id without double counting", async () => {
    const org = "org_close_variants";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const { customerId } = await storeConfig(org);
    const canonical = "إنشاء ملاعب صناعية";
    const variant = "انشاء ملاعب صناعية";
    const wire = makeFetchFunction([
      {
        status: 200,
        body: {
          results: [
            historicalMetricsRow({ text: canonical, closeVariants: [variant] }),
          ],
        },
      },
    ]);
    const attempt = await previewSelectiveMetricEnrichment(
      {
        projectId: SMS_PROJECT,
        locationCode: 2818,
        languageCode: "ar",
        keywords: [canonical, variant],
        fields: ["searchVolume", "cpc"],
        provider: "google_ads_keyword_planner",
      },
      { organizationId: org },
      plannerDeps(wire.fetchFn),
    );
    const result = await executeSelectiveMetricEnrichment(
      {
        projectId: SMS_PROJECT,
        locationCode: 2818,
        languageCode: "ar",
        provider: "google_ads_keyword_planner",
        fields: ["searchVolume", "cpc"],
        keywords: attempt.eligibleKeywords,
        confirmedByUser: true,
        confirmationToken: attempt.confirmationToken ?? "",
      },
      { organizationId: org },
      plannerDeps(wire.fetchFn),
    );
    expect(result.items.map((item) => item.searchVolume)).toEqual([
      12300, 12300,
    ]);
    const list = await listCachedKeywordPlannerObservationsForScope({
      organizationId: org,
      locationCode: 2818,
      languageCode: "ar",
      limit: 100,
      now: NOW,
    });
    expect(list).toHaveLength(2);
    expect(
      new Set(list.map((observation) => observation.sharedMeasurementId)).size,
    ).toBe(1);
    const variantObs = list.find(
      (observation) => observation.submittedKeyword === variant,
    );
    expect(variantObs?.canonicalKeyword).toBe(canonical);
    expect(
      variantObs &&
        normalizeSubmittedKeyword(variantObs.submittedKeyword) !==
          normalizeSubmittedKeyword(canonical),
    ).toBe(true);
    void customerId;
  });

  it("scenario 12: genuine 0 stays 0; absent values stay null through the independent cache round-trip", async () => {
    const org = "org_zero_vs_null";
    const { customerId } = await storeConfig(org);
    void customerId;
    const keyword = "تكلفة متر ملعب صناعي";
    const normalized = await normalizeHistoricalMetricsResponse(
      {
        results: [
          historicalMetricsRow({
            text: keyword,
            avgMonthlySearches: "0",
            averageCpcMicros: "0",
            competitionIndex: "0",
            monthlySearchVolumes: [{ year: "2026", month: "JANUARY" }],
          }),
        ],
      },
      {
        submittedKeywords: [keyword],
        accountHash: "hash-zero",
        network: "GOOGLE_SEARCH",
        locationCode: 2818,
        languageCode: "ar",
        dateRange: {
          start: { year: 2025, month: 11 },
          end: { year: 2026, month: 10 },
        },
        currencyCode: "AED",
        marketCurrencyCode: "EGP",
      },
    );
    expect(normalized.keywords[0]?.avgMonthlySearches).toBe(0);
    expect(normalized.keywords[0]?.averageCpc).toBe(0);
    expect(
      normalized.keywords[0]?.monthlySearchVolumes[0]?.searches,
    ).toBeNull();
    const { saveKeywordPlannerObservations } =
      await import("@/server/lib/google-ads-keyword-planner/cache");
    await saveKeywordPlannerObservations({
      organizationId: `${org}:zero`,
      accountHash: "hash-zero",
      result: normalized,
      ttlSeconds: 7 * 86400,
      now: NOW,
    });
    const read = await getCachedKeywordPlannerObservation({
      organizationId: `${org}:zero`,
      accountHash: "hash-zero",
      submittedKeyword: keyword,
      locationCode: 2818,
      languageCode: "ar",
      network: "GOOGLE_SEARCH",
      dateRangeKey: "2025-11..2026-10",
      currencyCode: "AED",
      now: NOW,
    });
    expect(read?.metrics.avgMonthlySearches).toBe(0);
    expect(read?.metrics.averageCpc).toBe(0);
    expect(read?.metrics.competitionIndex).toBe(0);
    expect(read?.metrics.lowTopOfPageBidMicros).not.toBeNull();
    expect(read?.metrics.monthlySearchVolumes[0]?.searches).toBeNull();
  });

  it("scenario 15: hydration merges cached planner metrics, never overwrites organic values, never fills KD", async () => {
    const org = "org_hydration";
    const { accountHash } = await storeConfig(org);
    const plannerKeyword = "سطوح ملاعب صناعية جدة";
    await seedPlannerCache({
      organizationId: org,
      accountHash,
      keywords: [plannerKeyword],
      currencyCode: "AED",
      rows: [
        historicalMetricsRow({
          text: plannerKeyword,
          monthlySearchVolumes: [
            { year: "2025", month: "NOVEMBER", monthlySearches: "1000" },
            { year: "2025", month: "DECEMBER", monthlySearches: "1100" },
          ],
        }),
      ],
    });
    const map = new Map<string, UnifiedKeywordItem>();
    const organic = ensureUnifiedItem(map, "organic keyword", 2818, "ar");
    organic.searchVolume = 500;
    organic.cpc = 3.5;
    organic.keywordDifficulty = 55;
    organic.trend = [{ year: 2025, month: 1, searchVolume: 9 }];
    const alreadyAnnotated = ensureUnifiedItem(
      map,
      "annotated keyword",
      2818,
      "ar",
    );
    alreadyAnnotated.googleAdsMetrics = plannerMetricsFromObservation({
      cacheVersion: 1,
      identity: {
        accountHash,
        submittedKeyword: "annotated keyword",
        locationCode: 2818,
        languageCode: "ar",
        network: "GOOGLE_SEARCH",
        dateRangeKey: "k",
        currencyCode: "AED",
      },
      submittedKeyword: "annotated keyword",
      canonicalKeyword: "annotated keyword",
      sharedMeasurementId: "legacy-shared-id",
      closeVariants: [],
      wasReturnedByProvider: true,
      metrics: {
        avgMonthlySearches: 1,
        averageCpcMicros: 1,
        averageCpc: 0.000001,
        lowTopOfPageBidMicros: 1,
        lowTopOfPageBid: 0.000001,
        highTopOfPageBidMicros: 1,
        highTopOfPageBid: 0.000001,
        competition: "HIGH",
        competitionIndex: 90,
        monthlySearchVolumes: [],
      },
      currencyCode: "AED",
      providerTimestamp: NOW.toISOString(),
      fetchedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: NOW.toISOString(),
    });
    ensureUnifiedItem(map, plannerKeyword, 2818, "ar");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await mergeIndependentGoogleAdsPlannerMetricsIntoMap(map, {
        organizationId: org,
        locationCode: 2818,
        lang: "ar",
        now: NOW,
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(mocks.legacyConnectionsCalled).toBe(0);
      const organicItem = ensureUnifiedItem(map, "organic keyword", 2818, "ar");
      expect(organicItem.searchVolume).toBe(500);
      expect(organicItem.cpc).toBe(3.5);
      expect(organicItem.keywordDifficulty).toBe(55);
      expect(organicItem.metricSources.searchVolume).toBeNull();
      const plannerItem = ensureUnifiedItem(map, plannerKeyword, 2818, "ar");
      expect(plannerItem.searchVolume).toBe(12300);
      expect(plannerItem.cpc).toBe(1.5);
      expect(plannerItem.keywordDifficulty).toBeNull();
      expect(plannerItem.metricSources.searchVolume).toBe(
        "google_ads_keyword_planner",
      );
      expect(plannerItem.metricSources.cpc).toBe("google_ads_keyword_planner");
      expect(plannerItem.googleAdsMetrics?.source).toBe(
        "google_ads_keyword_planner",
      );
      expect(plannerItem.googleAdsMetrics?.competitionIndex).toBe(47);
      expect(plannerItem.cpcCurrencyCode).toBe("AED");
      expect(plannerItem.trend.map((month) => month.searchVolume)).toEqual([
        1000, 1100,
      ]);
      const annotatedItem = ensureUnifiedItem(
        map,
        "annotated keyword",
        2818,
        "ar",
      );
      expect(annotatedItem.googleAdsMetrics?.observedAt).toBe(
        "2026-01-01T00:00:00.000Z",
      );
      expect(annotatedItem.googleAdsMetrics?.sharedMeasurementId).toBe(
        "legacy-shared-id",
      );
      const unified = await assembleUnifiedCachedKeywords(
        {
          projectId: SMS_PROJECT,
          locationCode: 2818,
          languageCode: "ar",
          seedRows: [
            {
              keyword: plannerKeyword,
              searchVolume: null,
              trend: [],
              keywordDifficulty: null,
              cpc: null,
              competition: null,
              intent: null,
            },
          ],
        },
        { organizationId: org },
      );
      const hydrated = unified.items.find(
        (item) => item.keyword === plannerKeyword,
      );
      expect(hydrated?.searchVolume).toBe(12300);
      expect(hydrated?.keywordDifficulty).toBeNull();
      expect(hydrated?.googleAdsMetrics?.source).toBe(
        "google_ads_keyword_planner",
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
