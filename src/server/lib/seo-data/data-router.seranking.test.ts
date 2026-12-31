/* eslint-disable typescript-eslint/unbound-method */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@/db", () => ({ db: {} }));

const mocks = vi.hoisted(() => ({
  r2Get: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
  r2GetStale: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => null),
  r2Put: vi.fn(async () => {}),
  recordFreeProviderCall: vi.fn(),
  recordCacheHit: vi.fn(),
  recordCacheMiss: vi.fn(),
}));

vi.mock("@/server/lib/r2-cache", () => ({
  buildCacheKey: vi.fn(
    async (prefix: string, params: Record<string, unknown>) =>
      `${prefix}:${JSON.stringify(params)}`,
  ),
  getCached: (...args: unknown[]) => mocks.r2Get(...(args as [])),
  getStaleCached: (...args: unknown[]) => mocks.r2GetStale(...(args as [])),
  setCached: (...args: unknown[]) => mocks.r2Put(...(args as [])),
  CACHE_TTL: { researchResult: 86400 },
}));

vi.mock("./cost-tracker", () => ({
  assertDataforseoBudgetAvailable: vi.fn(async () => {}),
  recordCacheHit: mocks.recordCacheHit,
  recordCacheMiss: mocks.recordCacheMiss,
  recordDataforseoCall: vi.fn(),
  recordFreeProviderCall: mocks.recordFreeProviderCall,
  logRequest: vi.fn(),
}));

import { DataRouter } from "./data-router";
import { AuthenticationError, RateLimitError } from "./errors";
import type { SEODataProvider, SEODataRequest } from "./types";
import { resetProviderConfigCache } from "./config";
import { KEYWORD_CACHE_VERSION } from "./cache-service";
import {
  SeRankingCreditExhaustedError,
  SeRankingLocalBudgetError,
  SeRankingValidationError,
} from "@/server/lib/seranking/errors";

describe("DataRouter with SE Ranking", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SERANKING_ENABLED = "true";
    process.env.DATAFORSEO_ENABLED = "true";
    resetProviderConfigCache();
  });

  it.each([
    "keyword_ideas",
    "keyword_metrics",
    "serp",
    "competitive_metrics",
  ] as const)(
    "never dispatches DataForSEO for an excluded %s request, including without the router",
    async (dataType) => {
      const provider = {
        name: "dataforseo",
        supports: () => true,
        get: vi.fn(async () => []),
      };
      const router = new DataRouter();
      router.register(provider);
      const request: SEODataRequest = {
        dataType,
        keyword: "ملاعب",
        locationCode: 2818,
        languageCode: "ar",
        excludeDataforseo: true,
        billingCustomer: {
          organizationId: "org-1",
          userId: "u-1",
          userEmail: "u@example.com",
        },
      };
      try {
        for (const enabled of ["true", "false"]) {
          vi.stubEnv("SEO_PROVIDER_ROUTER_ENABLED", enabled);
          vi.stubEnv("SERANKING_ENABLED", "false");
          resetProviderConfigCache();
          await expect(router.route(request)).rejects.toThrow(
            "No provider available",
          );
        }
        expect(provider.get).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
        resetProviderConfigCache();
      }
    },
  );

  it("tries SE Ranking before DataForSEO for domain_overview and does NOT record SE Ranking as free provider", async () => {
    const router = new DataRouter();

    const serankingProvider: SEODataProvider = {
      name: "seranking",
      supports: () => true,
      get: vi.fn(async () => [
        { metrics: { organic: { etv: 1000, count: 500 } } },
      ]),
    };

    const dfsProvider: SEODataProvider = {
      name: "dataforseo",
      supports: () => true,
      get: vi.fn(async () => [
        { metrics: { organic: { etv: 2000, count: 800 } } },
      ]),
    };

    router.register(serankingProvider);
    router.register(dfsProvider);

    const request: SEODataRequest = {
      dataType: "domain_overview",
      domain: "example.com",
      billingCustomer: {
        organizationId: "org-1",
        userId: "u-1",
        userEmail: "u@example.com",
      },
    };

    const response = await router.route(request);

    expect(response.provider).toBe("provider");
    expect(serankingProvider.get).toHaveBeenCalledTimes(1);
    expect(dfsProvider.get).not.toHaveBeenCalled();
    // CRITICAL: SE Ranking must NOT be recorded as a free provider
    expect(mocks.recordFreeProviderCall).not.toHaveBeenCalledWith("seranking");
  });

  it("works when DataForSEO is completely disabled (DATAFORSEO_ENABLED=false)", async () => {
    process.env.DATAFORSEO_ENABLED = "false";
    resetProviderConfigCache();
    const router = new DataRouter();

    const serankingProvider: SEODataProvider = {
      name: "seranking",
      supports: () => true,
      get: vi.fn(async () => [
        {
          keyword: "test",
          searchVolume: 100,
          cpc: 1.0,
          competition: 0.5,
          competitionLevel: "MEDIUM",
          keywordDifficulty: 40,
          intent: "informational",
          monthlySearches: [],
        },
      ]),
    };

    const dfsProvider: SEODataProvider = {
      name: "dataforseo",
      supports: () => true,
      get: vi.fn(async () => []),
    };

    router.register(serankingProvider);
    router.register(dfsProvider);

    const request: SEODataRequest = {
      dataType: "keyword_metrics",
      keywords: ["test"],
      billingCustomer: {
        organizationId: "org-1",
        userId: "u-1",
        userEmail: "u@example.com",
      },
    };

    const response = await router.route(request);

    expect(serankingProvider.get).toHaveBeenCalledTimes(1);
    expect(dfsProvider.get).not.toHaveBeenCalled();
    expect(response.data).toEqual([
      expect.objectContaining({
        keyword: "test",
        searchVolume: 100,
      }),
    ]);
  });

  it("reports only actually attempted providers (skips unsupported google_ads) and reports empty attemptedProviders on cache hit", async () => {
    process.env.DATAFORSEO_ENABLED = "false";
    process.env.GOOGLE_ADS_ENABLED = "true";
    resetProviderConfigCache();
    const router = new DataRouter();

    const googleAdsProvider: SEODataProvider = {
      name: "google_ads",
      supports: () => false, // does not support suggestions/related
      get: vi.fn(async () => []),
    };

    const serankingProvider: SEODataProvider = {
      name: "seranking",
      supports: () => true,
      get: vi.fn(async () => []),
    };

    router.register(googleAdsProvider);
    router.register(serankingProvider);

    const request: SEODataRequest = {
      dataType: "keyword_ideas",
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      constraints: { source: "suggestions", limit: 10 },
      billingCustomer: {
        organizationId: "org-1",
        userId: "u-1",
        userEmail: "u@example.com",
      },
    };

    const missResponse = await router.route(request);
    expect(missResponse.fromCache).toBe(false);
    expect(missResponse.provider).toBe("seranking");
    expect(missResponse.attemptedProviders).toEqual(["seranking"]);
    expect(googleAdsProvider.get).not.toHaveBeenCalled();

    // Subsequent cache hit should report no attempted providers
    mocks.r2Get.mockResolvedValueOnce({
      seoCacheVersion: KEYWORD_CACHE_VERSION,
      provider: "seranking",
      fetchedAt: new Date().toISOString(),
      data: [],
    });
    const hitResponse = await router.route(request);
    expect(hitResponse.fromCache).toBe(true);
    expect(hitResponse.provider).toBe("seranking");
    expect(hitResponse.attemptedProviders).toEqual([]);
  });

  it("does not cache transient 429 failures or malformed validation errors as empty results", async () => {
    process.env.DATAFORSEO_ENABLED = "false";
    resetProviderConfigCache();
    const router = new DataRouter();

    const rateLimitedProvider: SEODataProvider = {
      name: "seranking",
      supports: () => true,
      get: vi.fn(async () => {
        throw new RateLimitError("seranking", "HTTP 429");
      }),
    };
    router.register(rateLimitedProvider);

    const request: SEODataRequest = {
      dataType: "keyword_ideas",
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      constraints: { source: "suggestions", limit: 10 },
      billingCustomer: {
        organizationId: "org-1",
        userId: "u-1",
        userEmail: "u@example.com",
      },
    };

    await expect(router.route(request)).rejects.toThrow(/HTTP 429/);
    expect(mocks.r2Put).not.toHaveBeenCalled();

    const malformedProvider: SEODataProvider = {
      name: "seranking",
      supports: () => true,
      get: vi.fn(async () => {
        throw new SeRankingValidationError(
          "Unexpected response shape",
          undefined,
          200,
          0,
        );
      }),
    };
    router.register(malformedProvider);

    await expect(router.route(request)).rejects.toBeInstanceOf(
      SeRankingValidationError,
    );
    expect(mocks.r2Put).not.toHaveBeenCalled();
  });

  it("serves expired non-empty SE Ranking keyword cache as stale on transient DNS outage, with provenance", async () => {
    process.env.DATAFORSEO_ENABLED = "false";
    resetProviderConfigCache();
    const router = new DataRouter();
    const staleFetchedAt = new Date(Date.now() - 8 * 86_400_000).toISOString();
    const dnsFailure = new TypeError("fetch failed", {
      cause: new Error(
        "DNS lookup failed.; Temporary failure in name resolution",
      ),
    });

    mocks.r2Get.mockResolvedValue(null);
    mocks.r2GetStale.mockResolvedValue({
      seoCacheVersion: KEYWORD_CACHE_VERSION,
      provider: "seranking",
      fetchedAt: staleFetchedAt,
      data: [{ keyword: "تدفئة مركزية" }],
      diagnostics: { endpoint: "/v1/keywords/similar", rawItemCount: 1 },
    });

    const serankingProvider: SEODataProvider = {
      name: "seranking",
      supports: () => true,
      get: vi.fn(async () => {
        throw dnsFailure;
      }),
    };
    router.register(serankingProvider);

    const request: SEODataRequest = {
      dataType: "keyword_ideas",
      keyword: "أنظمة التدفئة",
      locationCode: 2818,
      languageCode: "ar",
      onlyProvider: "seranking",
      constraints: { source: "suggestions", limit: 50 },
      billingCustomer: {
        organizationId: "org-1",
        projectId: "proj-1",
        userId: "u-1",
        userEmail: "u@example.com",
      },
    };

    const res = await router.route(request);
    expect(res.fromCache).toBe(true);
    expect(res.isStale).toBe(true);
    expect(res.fallbackReason).toBe("stale_cache_on_outage");
    expect(res.provider).toBe("seranking");
    expect(res.fetchedAt).toBe(staleFetchedAt);
    expect(res.data).toEqual([{ keyword: "تدفئة مركزية" }]);

    // Fresh cache hit serves without calling the provider at all.
    mocks.r2Get.mockResolvedValueOnce({
      seoCacheVersion: KEYWORD_CACHE_VERSION,
      provider: "seranking",
      fetchedAt: new Date().toISOString(),
      data: [{ keyword: "تدفئة أرضية" }],
    });
    vi.mocked(serankingProvider.get).mockClear();
    const freshHit = await router.route(request);
    expect(freshHit.fromCache).toBe(true);
    expect(freshHit.isStale).toBeUndefined();
    expect(freshHit.attemptedProviders).toEqual([]);
    expect(serankingProvider.get).not.toHaveBeenCalled();

    // maxAgeSeconds: 0 never falls back to stale cache.
    await expect(
      router.route({ ...request, maxAgeSeconds: 0 }),
    ).rejects.toThrow("fetch failed");

    // Expired EMPTY negative cache MUST NOT disguise an outage as zero coverage.
    mocks.r2GetStale.mockResolvedValueOnce({
      seoCacheVersion: KEYWORD_CACHE_VERSION,
      provider: "seranking",
      fetchedAt: staleFetchedAt,
      data: [],
    });
    await expect(router.route(request)).rejects.toThrow("fetch failed");

    // Provider isolation: stale entry from a different provider is never returned.
    mocks.r2GetStale.mockResolvedValueOnce({
      seoCacheVersion: KEYWORD_CACHE_VERSION,
      provider: "dataforseo",
      fetchedAt: staleFetchedAt,
      data: [{ keyword: "wrong provider" }],
    });
    await expect(router.route(request)).rejects.toThrow("fetch failed");

    // Non-outage errors (auth / credit / local budget) NEVER fall back to stale cache.
    mocks.r2GetStale.mockResolvedValue({
      seoCacheVersion: KEYWORD_CACHE_VERSION,
      provider: "seranking",
      fetchedAt: staleFetchedAt,
      data: [{ keyword: "should not leak" }],
    });
    for (const err of [
      new AuthenticationError("seranking", "Invalid API key"),
      new SeRankingCreditExhaustedError("No credits left"),
      new SeRankingLocalBudgetError("Local cap reached"),
    ]) {
      vi.mocked(serankingProvider.get).mockRejectedValueOnce(err);
      await expect(router.route(request)).rejects.toBe(err);
    }
  });
});
