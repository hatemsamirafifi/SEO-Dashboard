import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const mockR2 = new Map<string, unknown>();
vi.mock("@/server/lib/r2-cache", () => ({
  buildCacheKey: vi.fn(
    async (prefix: string, params: Record<string, unknown>) =>
      `${prefix}:${JSON.stringify(Object.entries(params).toSorted(([a], [b]) => a.localeCompare(b)))}`,
  ),
  getCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  getStaleCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  setCached: vi.fn(async (key: string, data: unknown) => {
    mockR2.set(key, data);
  }),
}));

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => ({
    configured: true,
    enabled: true,
    apiKey: "test-mangools-key",
  })),
}));

// Cached SERP discovery features are flag-gated; enable them so the extraction
// path under test is exercised (production defaults remain disabled).
vi.mock(
  "@/server/features/settings/services/SerpProviderSettingsService",
  () => ({
    resolveEffectiveSerpProviderConfig: vi.fn(async () => ({
      provider: "serper",
      enabled: true,
      circuitBreakerEnabled: true,
      maxRetries: 0,
      configured: true,
      apiKey: "test-serper-key",
      source: "organization",
      priority: 2,
      featureFlags: {
        googleSearch: true,
        autocompleteDiscovery: false,
        relatedSearchesDiscovery: true,
        peopleAlsoAskDiscovery: true,
      },
      creditSettings: {
        dailyLimit: 50,
        monthlyLimit: 500,
        maxRequestsPerAction: 1,
        cacheTtlSeconds: 86400,
      },
    })),
  }),
);

import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { buildAccountHashFromKey } from "@/server/lib/mangools/credits";
import {
  buildSerperAccountHash,
  buildSerperAutocompleteCacheKey,
  saveCachedSerperAutocomplete,
} from "@/server/lib/serper/credits";
import { assembleUnifiedCachedKeywords } from "./unified-discovery";

describe("Unified Keyword Discovery & Field-Level Metric Hydration", () => {
  const organizationId = "org_unified";
  const projectId = "proj_unified";

  beforeEach(() => {
    mockR2.clear();
  });

  it("merges multi-source cached keywords, preserves Arabic variants & KD=0, never overwrites SE Ranking, and rejects wrong markets", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const mAcct = buildAccountHashFromKey("test-mangools-key");
      const sAcct = buildSerperAccountHash("test-serper-key");

      // Seed Serper Autocomplete cache index + payload (Egypt, ar)
      const acKey = buildSerperAutocompleteCacheKey({
        organizationId,
        accountHash: sAcct,
        gl: "eg",
        hl: "ar",
        normalizedQuery: "إنشاء ملاعب صناعية",
      });
      await saveCachedSerperAutocomplete(acKey, {
        seedKeyword: "إنشاء ملاعب صناعية",
        normalizedQuery: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        gl: "eg",
        hl: "ar",
        suggestions: [
          { value: "نجيل صناعي", type: "QUERY", relevance: 1200 },
          { value: "نجيلة صناعي", type: "QUERY", relevance: 900 },
          { value: "نجيلة صناعى", type: "QUERY", relevance: 850 },
        ],
        fetchedAt: "2026-11-26T00:00:00.000Z",
        source: "serper",
        fromCache: false,
      });
      mockR2.set(
        `serper:autocomplete:index:org=${organizationId}:proj=${projectId}`,
        [
          {
            cacheKey: acKey,
            seedKeyword: "إنشاء ملاعب صناعية",
            normalizedQuery: "إنشاء ملاعب صناعية",
            locationCode: 2818,
            gl: "eg",
            hl: "ar",
            fetchedAt: "2026-11-26T00:00:00.000Z",
            count: 3,
          },
        ],
      );

      // Seed Mangools Competitor Keywords (Egypt, ar)
      await MangoolsCacheService.saveCompetitorKeywordsResult(
        {
          domain: "egy-green.com",
          locationCode: 2818,
          languageCode: "ar",
          keywords: [
            {
              keyword: "نجيل صناعي",
              searchVolume: 1600,
              cpc: 0.25,
              competition: null,
              keywordDifficulty: 0, // numeric zero preserved!
              position: 5,
              url: "https://egy-green.com/turf",
              etv: 100,
            },
          ],
          fetchedAt: "2026-11-25T19:40:49.000Z",
          source: "mangools",
          fromCache: false,
        },
        {
          organizationId,
          projectId,
          accountFingerprint: mAcct,
          ttlSeconds: 86400,
        },
      );

      // Seed Mangools KD = 18 for exact seed
      await MangoolsCacheService.saveKdResult(
        {
          keyword: "إنشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          keywordDifficulty: 18,
          competitorMetrics: [],
          updatedAt: "2026-11-23T21:55:25.000Z",
          rankUpdatedAt: 1700000000,
          source: "mangools",
          status: "available",
          confidence: "provider_estimate",
          fromCache: false,
        },
        {
          organizationId,
          projectId,
          accountFingerprint: mAcct,
          ttlSeconds: 86400,
        },
      );

      const res = await assembleUnifiedCachedKeywords(
        {
          projectId,
          seedKeyword: "إنشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
          competitorDomains: ["egy-green.com"],
          seedRows: [
            {
              keyword: "نجيل صناعي",
              searchVolume: 1900, // SE Ranking valid metric must NOT be overwritten
              trend: [],
              keywordDifficulty: null, // missing in SE Ranking -> hydrated from Mangools (0)
              cpc: null,
              competition: null,
              intent: "commercial",
              attribution: [
                {
                  source: "seranking",
                  keyword: "نجيل صناعي",
                  observedAt: "2026-11-25T10:00:00.000Z",
                  cacheStatus: "hit",
                  confidence: "provider_estimate",
                },
              ],
            },
          ],
        },
        { organizationId },
      );

      expect(res.creditsConsumed).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Distinct Arabic variants preserved separately
      const keys = res.items.map((i) => i.keyword);
      expect(keys).toContain("نجيل صناعي");
      expect(keys).toContain("نجيلة صناعي");
      expect(keys).toContain("نجيلة صناعى");

      // Multi-source attribution + SE Ranking precedence + KD=0 preserved
      const turf = res.items.find((i) => i.keyword === "نجيل صناعي")!;
      expect(turf.searchVolume).toBe(1900);
      expect(turf.metricSources.searchVolume).toBe("seranking");
      expect(turf.keywordDifficulty).toBe(0);
      expect(turf.metricSources.keywordDifficulty).toBe(
        "mangools_competitor_keywords",
      );
      expect(turf.attribution?.map((a) => a.source)).toEqual(
        expect.arrayContaining(["seranking", "serper", "mangools"]),
      );

      // Standalone seed keyword hydrated cleanly with KD=18, no duplicate, no fabricated Vol/CPC
      const seedRowsInItems = res.items.filter(
        (i) => i.keyword === "إنشاء ملاعب صناعية",
      );
      expect(seedRowsInItems).toHaveLength(1);
      expect(seedRowsInItems[0]?.keywordDifficulty).toBe(18);
      expect(seedRowsInItems[0]?.searchVolume).toBeNull();
      expect(seedRowsInItems[0]?.cpc).toBeNull();
      expect(seedRowsInItems[0]?.metricSources.keywordDifficulty).toBe(
        "mangools_kd",
      );
      expect(seedRowsInItems[0]?.isSeedKeyword).toBe(true);
      expect(res.seedEvidence?.foundInCache).toBe(true);
      expect(res.seedEvidence?.keywordDifficulty).toBe(18);
      expect(res.seedEvidence?.searchVolume).toBeNull();
      expect(res.seedEvidence?.cpc).toBeNull();
      expect(res.relatedSearches).toHaveLength(0);
      expect(res.peopleAlsoAsk).toHaveLength(0);

      // Wrong market (Saudi 2682) rejects Egypt (2818) cached metrics
      const saudi = await assembleUnifiedCachedKeywords(
        {
          projectId,
          seedKeyword: "إنشاء ملاعب صناعية",
          locationCode: 2682,
          languageCode: "ar",
          competitorDomains: ["egy-green.com"],
        },
        { organizationId },
      );
      expect(saudi.items).toHaveLength(0);
      expect(saudi.seedEvidence?.foundInCache).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("extracts and deduplicates Related Searches & People Also Ask from cached SERP without extra network calls", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const { SeoCacheService } =
        await import("@/server/lib/seo-data/cache-service");
      const { normalizeSerperSearchFeaturesPayload } =
        await import("./serper-serp-features");
      const features = normalizeSerperSearchFeaturesPayload({
        raw: {
          relatedSearches: [
            { query: "شركة إنشاء ملاعب نجيل صناعي" },
            { query: "تكلفة انشاء ملعب كرة قدم" },
          ],
          peopleAlsoAsk: [
            {
              question: "كم تكلفة إنشاء ملعب كرة قدم خماسي؟",
              link: "https://example.com/cost",
            },
          ],
        },
        flags: { relatedSearchesDiscovery: true, peopleAlsoAskDiscovery: true },
        locationCode: 2818,
        languageCode: "ar",
        fetchedAt: "2026-11-26T12:00:00.000Z",
      });
      expect(features.relatedSearches).toHaveLength(2);
      expect(features.peopleAlsoAsk).toHaveLength(1);

      const cacheKey = await SeoCacheService.buildKey({
        dataType: "serp",
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        excludeDataforseo: false,
        billingCustomer: {
          organizationId,
          projectId,
          plan: "free",
          status: "active",
          keywordResearchCreditBalance: 0,
          serpCheckCreditBalance: 0,
        } as never,
      });
      mockR2.set(cacheKey, [
        {
          type: "related_searches",
          title: "شركة إنشاء ملاعب نجيل صناعي",
          _provider: "serper",
          _fetchedAt: "2026-11-26T12:00:00.000Z",
        },
        {
          type: "related_searches",
          title: "شركة إنشاء ملاعب نجيل صناعي", // duplicate within SERP
          _provider: "serper",
          _fetchedAt: "2026-11-26T12:00:00.000Z",
        },
        {
          type: "people_also_ask",
          title: "كم تكلفة إنشاء ملعب كرة قدم خماسي؟",
          url: "https://example.com/cost",
          _provider: "serper",
          _fetchedAt: "2026-11-26T12:00:00.000Z",
        },
      ]);

      const res = await assembleUnifiedCachedKeywords(
        {
          projectId,
          seedKeyword: "إنشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
        },
        { organizationId },
      );

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(res.serpFeaturesMeta.hasCachedSerp).toBe(true);
      expect(res.serpFeaturesMeta.relatedSearchesStatus).toBe("available");
      expect(res.serpFeaturesMeta.peopleAlsoAskStatus).toBe("available");
      expect(res.relatedSearches).toHaveLength(1);
      expect(res.peopleAlsoAsk).toHaveLength(1);
      expect(
        res.items.filter((i) => i.keyword === "شركة إنشاء ملاعب نجيل صناعي"),
      ).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
