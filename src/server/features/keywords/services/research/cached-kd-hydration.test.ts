import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const mockCacheStore = new Map<string, { data: unknown; expiresAt: number }>();
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => {
    const item = mockCacheStore.get(key);
    if (!item) return null;
    if (item.expiresAt < Date.now()) return null;
    return item.data;
  }),
  getStaleCached: vi.fn(async (key: string) => {
    const item = mockCacheStore.get(key);
    return item ? item.data : null;
  }),
  setCached: vi.fn(async (key: string, data: unknown, ttlSeconds: number) => {
    mockCacheStore.set(key, {
      data,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }),
}));

const effectiveConfig = {
  configured: true,
  enabled: true,
  apiKey: "test-mangools-api-key" as string | undefined,
  source: "organization" as const,
  priority: 2,
  maxRetries: 0 as const,
  circuitBreakerEnabled: true,
  featureFlags: {
    masterEnabled: true,
    kdCalculation: true,
    serpCompetitors: true,
    linkMinerBacklinks: true,
    siteProfilerDomainOverview: true,
    competitorKeywords: true,
    keywordGap: true,
  },
  creditSettings: {},
};

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => effectiveConfig),
}));

import {
  buildAccountHashFromKey,
  buildMangoolsCacheKey,
} from "@/server/lib/mangools/credits";
import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import { getCachedKeywordKdBatch } from "./cached-kd-hydration";

describe("cache-only Mangools KD hydration", () => {
  const context = { organizationId: "org_hydration_01" };
  const projectId = "proj_hydration_01";
  const keyword = "إنشاء ملاعب صناعية";

  beforeEach(() => {
    mockCacheStore.clear();
    effectiveConfig.apiKey = "test-mangools-api-key";
    effectiveConfig.featureFlags.serpCompetitors = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Network access is forbidden during cache hydration");
      }),
    );
    return () => vi.unstubAllGlobals();
  });

  function seedScopeCache(overrides?: Partial<Record<string, unknown>>) {
    const envelope = {
      provider: "mangools",
      intelligenceType: "kd_serp",
      entityKey: keyword,
      organizationId: context.organizationId,
      projectId,
      accountFingerprint: buildAccountHashFromKey("test-mangools-api-key"),
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      metricValues: { kd: 18, competitorsCount: 1 },
      snapshot: {
        keyword,
        keywordDifficulty: 18,
        source: "mangools",
        status: "available",
        rankUpdatedAt: 1795470925,
        updatedAt: "2026-11-23T21:55:25.000Z",
        platform: "desktop",
        locationCode: 2818,
        languageCode: "ar",
        fromCache: true,
        confidence: "observed",
        competitorMetrics: [
          {
            rank: 1,
            url: "https://turf-egypt.com",
            title: "Turf",
            domain: "turf-egypt.com",
            description: "",
            da: 10,
            pa: null,
            cf: null,
            tf: null,
            lps: null,
            ev: null,
            links: null,
            fbShares: null,
          },
        ],
      },
      fetchedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      isStale: false,
      creditsConsumed: 1,
      lastReadConsumption: 0,
      ...overrides,
    };
    mockCacheStore.set(
      buildMangoolsCacheKey({
        keyword,
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        organizationId: context.organizationId,
        projectId,
        accountFingerprint: buildAccountHashFromKey("test-mangools-api-key"),
      }),
      { data: envelope, expiresAt: Date.now() + 60_000 },
    );
  }

  it("hydrates cached KD for the exact scope with zero network access", async () => {
    seedScopeCache();
    const fetchSpy = vi.mocked(globalThis.fetch);

    const result = await getCachedKeywordKdBatch(
      {
        projectId,
        keywords: [keyword],
        locationCode: 2818,
        languageCode: "ar",
      },
      context,
    );

    expect(result.entries).toHaveLength(1);
    const entry = result.entries[0];
    expect(entry.cachedResult).not.toBeNull();
    expect(entry.cachedResult?.keywordDifficulty).toBe(18);
    expect(entry.cachedResult?.updatedAt).toBe("2026-11-23T21:55:25.000Z");
    expect(entry.cachedResult?.fromCache).toBe(true);
    expect(entry.cachedResult?.competitorMetrics).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns scoped cache key results independently and honors the competitor gate", async () => {
    seedScopeCache();
    effectiveConfig.featureFlags.serpCompetitors = false;

    const result = await getCachedKeywordKdBatch(
      { projectId, keywords: [keyword], locationCode: 2818 },
      context,
    );
    expect(result.entries[0]?.cachedResult?.competitorMetrics).toHaveLength(0);

    // Different platform scope stays a miss.
    const mobile = await getCachedKeywordKdBatch(
      {
        projectId,
        keywords: [keyword],
        locationCode: 2818,
        languageCode: "ar",
        platform: "mobile",
      },
      context,
    );
    expect(mobile.entries[0]?.cachedResult).toBeNull();
  });

  it("skips config resolution entirely for unsupported markets and never errors", async () => {
    const result = await getCachedKeywordKdBatch(
      { projectId, keywords: [keyword], locationCode: 2840 },
      context,
    );
    expect(resolveEffectiveMangoolsConfig).not.toHaveBeenCalled();
    expect(result.entries[0]?.cachedResult).toBeNull();
  });

  it("degrades to nulls when nothing is cached (still zero provider traffic)", async () => {
    const result = await getCachedKeywordKdBatch(
      { projectId, keywords: [keyword, "كلمة ثانية"], locationCode: 2818 },
      context,
    );
    expect(result.entries).toHaveLength(2);
    for (const entry of result.entries) {
      expect(entry.cachedResult).toBeNull();
      expect(entry.stale).toBe(false);
    }
    expect(vi.mocked(globalThis.fetch)).not.toHaveBeenCalled();
  });

  it("reuses cached Competitor Keywords metrics with exact keyword/market scope and preserves null vs 0", async () => {
    const { getCachedCompetitorKeywordMetricsBatch } =
      await import("./cached-kd-hydration");
    const { MangoolsCacheService } =
      await import("@/server/lib/mangools/cache");
    const accountFingerprint = buildAccountHashFromKey("test-mangools-api-key");

    await MangoolsCacheService.saveCompetitorKeywordsResult(
      {
        domain: "egy-green.com",
        locationCode: 2818,
        languageCode: "ar",
        keywords: [
          {
            keyword: "ما هو لاند سكيب",
            searchVolume: 210,
            cpc: null,
            competition: null,
            keywordDifficulty: 0,
            position: 84,
            url: "",
            etv: null,
          },
        ],
        fetchedAt: "2026-11-25T19:40:49.000Z",
        source: "mangools",
        fromCache: false,
      },
      {
        organizationId: context.organizationId,
        projectId,
        accountFingerprint,
        ttlSeconds: 86400,
      },
    );

    const matched = await getCachedCompetitorKeywordMetricsBatch(
      {
        projectId,
        competitorDomain: "egy-green.com",
        keywords: ["ما هو لاند سكيب", "unmatched keyword"],
        locationCode: 2818,
        languageCode: "ar",
      },
      context,
    );

    expect(matched.size).toBe(1);
    const entry = matched.get("ما هو لاند سكيب");
    expect(entry).toEqual({
      keyword: "ما هو لاند سكيب",
      searchVolume: 210,
      cpc: null,
      keywordDifficulty: 0, // 0 preserved, not coerced to null
      position: 84,
      etv: null, // null preserved, not coerced to 0
      url: "",
      locationCode: 2818,
      languageCode: "ar",
      provider: "mangools_competitor_keywords",
      fetchedAt: "2026-11-25T19:40:49.000Z",
      isStale: false,
    });

    // Different market scope stays empty
    const wrongMarket = await getCachedCompetitorKeywordMetricsBatch(
      {
        projectId,
        competitorDomain: "egy-green.com",
        keywords: ["ما هو لاند سكيب"],
        locationCode: 2682,
        languageCode: "ar",
      },
      context,
    );
    expect(wrongMarket.size).toBe(0);
    expect(vi.mocked(globalThis.fetch)).not.toHaveBeenCalled();
  });
});
