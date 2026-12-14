import { beforeEach, describe, expect, it, vi } from "vitest";
import { calculateOnDemandKd, checkOnDemandKdStatus } from "./on-demand-kd";
import { AppError } from "@/server/lib/errors";
import {
  buildAccountHashFromKey,
  buildMangoolsCacheKey,
  getOrganizationMangoolsSpendAsync,
  resetMangoolsCreditGuardState,
} from "@/server/lib/mangools/credits";
import {
  VERIFIED_EGYPT_DESKTOP_FIXTURE,
  VERIFIED_MANGOOLS_LIMITS_FIXTURE,
} from "@/server/lib/mangools/fixtures/mangools-serp-fixture";

// In-memory cache simulation for tests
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

const mockEffectiveConfig = {
  provider: "mangools" as const,
  enabled: true,
  circuitBreakerEnabled: true,
  maxRetries: 0 as const,
  configured: true,
  apiKey: "test-mangools-api-key" as string | undefined,
  source: "organization" as const,
  priority: 2,
  featureFlags: {
    masterEnabled: true,
    kdCalculation: true,
    serpCompetitors: true,
    linkMinerBacklinks: true,
    siteProfilerDomainOverview: true,
    competitorKeywords: true,
    keywordGap: true,
  },
  creditSettings: {
    dailySpendLimit: 50,
    monthlySpendLimit: 500,
    serpDailyLimit: 25,
    serpMonthlyLimit: 250,
    keywordDailyLimit: 25,
    keywordMonthlyLimit: 250,
    siteDailyLimit: 25,
    siteMonthlyLimit: 250,
    backlinkRowsDailyLimit: 500,
    backlinkRowsMonthlyLimit: 5000,
    maxBacklinkRowsPerRequest: 50,
    maxCompetitorsKeywordGap: 5,
    cacheTtlSeconds: 86400,
  },
};

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => mockEffectiveConfig),
}));

const toFetchUrl = (input: unknown): string => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (
    input &&
    typeof input === "object" &&
    "url" in input &&
    typeof input.url === "string"
  ) {
    return input.url;
  }
  return "";
};

describe("On-Demand Keyword Difficulty Service", () => {
  const context = { organizationId: "org_on_demand_01" };
  const projectId = "project_on_demand_01";

  beforeEach(() => {
    resetMangoolsCreditGuardState();
    mockCacheStore.clear();
    mockEffectiveConfig.enabled = true;
    mockEffectiveConfig.configured = true;
    mockEffectiveConfig.apiKey = "test-mangools-api-key";
    mockEffectiveConfig.featureFlags.masterEnabled = true;
    mockEffectiveConfig.featureFlags.kdCalculation = true;
    mockEffectiveConfig.featureFlags.serpCompetitors = true;
  });

  it("checks status: returns not configured if organization has no API key", async () => {
    mockEffectiveConfig.configured = false;
    mockEffectiveConfig.apiKey = undefined;

    const status = await checkOnDemandKdStatus(
      {
        projectId,
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
      },
      context,
    );

    expect(status.canCalculate).toBe(false);
    expect(status.reason).toBe("NOT_CONFIGURED");
    expect(status.cost).toBe(1);
  });

  it("checks status: returns disabled if Mangools is disabled for organization", async () => {
    mockEffectiveConfig.enabled = false;

    const status = await checkOnDemandKdStatus(
      {
        projectId,
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
      },
      context,
    );

    expect(status.canCalculate).toBe(false);
    expect(status.reason).toBe("DISABLED");
  });

  it("requires user confirmation and server-issued token (prevents bypass)", async () => {
    // 1. When confirmedByUser is false
    await expect(
      calculateOnDemandKd(
        {
          projectId,
          keyword: "إنشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
          confirmedByUser: false,
        },
        context,
      ),
    ).rejects.toThrow(AppError);

    // 2. When confirmedByUser is true WITHOUT valid confirmationToken
    await expect(
      calculateOnDemandKd(
        {
          projectId,
          keyword: "إنشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
          confirmedByUser: true,
        },
        context,
      ),
    ).rejects.toThrow(AppError);
  });

  it("blocks KD calculation when kdCalculation feature toggle is disabled", async () => {
    mockEffectiveConfig.featureFlags.kdCalculation = false;
    const status = await checkOnDemandKdStatus(
      {
        projectId,
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
      },
      context,
    );
    expect(status.canCalculate).toBe(false);
    expect(status.reason).toBe("DISABLED");
  });

  it("executes single keyword lookup when confirmed and caches result for 24h", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = toFetchUrl(input);
        if (url.includes("/kwfinder/requests")) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/kwfinder/limits")) {
          return new Response(
            JSON.stringify(VERIFIED_MANGOOLS_LIMITS_FIXTURE),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
        if (url.includes("/kwfinder/serps")) {
          return new Response(JSON.stringify(VERIFIED_EGYPT_DESKTOP_FIXTURE), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("Not found", { status: 404 });
      });

    const preflight = await checkOnDemandKdStatus(
      {
        projectId,
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
      },
      context,
    );
    expect(preflight.canCalculate).toBe(true);
    expect(preflight.confirmationToken).toBeTruthy();

    const result = await calculateOnDemandKd(
      {
        projectId,
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        confirmedByUser: true,
        confirmationToken: preflight.confirmationToken!,
      },
      context,
    );

    expect(result.keyword).toBe("إنشاء ملاعب صناعية");
    expect(result.keywordDifficulty).toBe(18);
    expect(result.source).toBe("mangools");
    expect(result.rankUpdatedAt).toBe(1795470925);
    expect(result.updatedAt).toBe("2026-11-23T21:55:25.000Z");
    expect(result.fromCache).toBe(false);

    // Second call without confirmation must return cached result with zero cost!
    const cachedResult = await calculateOnDemandKd(
      {
        projectId,
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        confirmedByUser: false,
      },
      context,
    );

    expect(cachedResult.fromCache).toBe(true);
    expect(cachedResult.keywordDifficulty).toBe(18);

    // Replay of consumed confirmationToken for another uncached keyword must be rejected
    await expect(
      calculateOnDemandKd(
        {
          projectId,
          keyword: "كلمة جديدة غير مخزنة",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          confirmedByUser: true,
          confirmationToken: preflight.confirmationToken!,
        },
        context,
      ),
    ).rejects.toThrow(AppError);

    fetchSpy.mockRestore();
  });

  it("holds reservation as uncertain/reconciled instead of releasing on ambiguous timeout", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = toFetchUrl(input);
        if (url.includes("/kwfinder/requests")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.includes("/kwfinder/limits")) {
          return new Response(
            JSON.stringify(VERIFIED_MANGOOLS_LIMITS_FIXTURE),
            { status: 200 },
          );
        }
        if (url.includes("/kwfinder/serps")) {
          throw new Error("Network socket timeout");
        }
        return new Response("Not found", { status: 404 });
      });

    const preflight = await checkOnDemandKdStatus(
      { projectId, keyword: "اختبار المهلة", locationCode: 2818 },
      context,
    );

    // Now force reconciliation check itself to fail on follow-up limits check
    let serpsAttempted = false;
    fetchSpy.mockImplementation(async (input) => {
      const url = toFetchUrl(input);
      if (url.includes("/kwfinder/serps")) {
        serpsAttempted = true;
        throw new Error("Upstream timeout");
      }
      if (url.includes("/kwfinder/limits")) {
        // Return initial limits on reserve, then fail during reconciliation
        if (!serpsAttempted) {
          return new Response(
            JSON.stringify(VERIFIED_MANGOOLS_LIMITS_FIXTURE),
            { status: 200 },
          );
        }
        throw new Error("Reconciliation unreachable");
      }
      return new Response("Not found", { status: 404 });
    });

    await expect(
      calculateOnDemandKd(
        {
          projectId,
          keyword: "اختبار المهلة",
          locationCode: 2818,
          confirmedByUser: true,
          confirmationToken: preflight.confirmationToken!,
        },
        context,
      ),
    ).rejects.toThrow("Upstream timeout");

    const spend = await getOrganizationMangoolsSpendAsync(
      context.organizationId,
    );
    expect(spend.dailyUncertain).toBe(1);
    fetchSpy.mockRestore();
  });

  it("returns stale results with original timestamps and does not silently refresh them", async () => {
    const cacheKey = buildMangoolsCacheKey({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: context.organizationId,
      projectId,
      accountFingerprint: buildAccountHashFromKey("test-mangools-api-key"),
    });
    mockCacheStore.set(cacheKey, {
      data: {
        keyword: "إنشاء ملاعب صناعية",
        keywordDifficulty: 18,
        source: "mangools",
        status: "available",
        rankUpdatedAt: 1795470925,
        updatedAt: "2026-11-23T21:55:25.000Z",
        platform: "desktop",
        locationCode: 2818,
        languageCode: "ar",
        fromCache: true,
        confidence: "provider_estimate",
        competitorMetrics: [],
      },
      expiresAt: Date.now() - 10000, // Expired
    });

    const check = await checkOnDemandKdStatus(
      {
        projectId,
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
      },
      context,
    );

    expect(check.isCached).toBe(true);
    expect(check.stale).toBe(true);
    expect(check.cachedResult?.rankUpdatedAt).toBe(1795470925);
    expect(check.cachedResult?.updatedAt).toBe("2026-11-23T21:55:25.000Z");
  });
});
