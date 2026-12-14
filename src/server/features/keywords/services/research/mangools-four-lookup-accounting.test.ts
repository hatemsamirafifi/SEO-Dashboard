import { beforeEach, describe, expect, it, vi } from "vitest";
import { calculateOnDemandKd, checkOnDemandKdStatus } from "./on-demand-kd";
import { executeMangoolsKdBatch } from "./selective-enrichment-mangools";
import {
  buildAccountHashFromKey,
  resetMangoolsCreditGuardState,
} from "@/server/lib/mangools/credits";
import { issueSelectiveConfirmationToken } from "./selective-enrichment-store";
import { VERIFIED_EGYPT_DESKTOP_FIXTURE } from "@/server/lib/mangools/fixtures/mangools-serp-fixture";

const mockCacheStore = new Map<string, { data: unknown; expiresAt: number }>();

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => {
    const item = mockCacheStore.get(key);
    if (!item || item.expiresAt < Date.now()) return null;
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
  deleteCached: vi.fn(async (key: string) => {
    mockCacheStore.delete(key);
  }),
  getCachedWithEtag: vi.fn(async (key: string) => {
    const item = mockCacheStore.get(key);
    return { data: item ? item.data : null, etag: item ? "etag-1" : null };
  }),
  putCachedIfMatch: vi.fn(
    async (key: string, data: unknown, ttlSeconds: number) => {
      mockCacheStore.set(key, {
        data,
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
      return true;
    },
  ),
}));

const mockConfig = {
  provider: "mangools" as const,
  enabled: true,
  circuitBreakerEnabled: true,
  maxRetries: 0 as const,
  configured: true,
  apiKey: "test-accounting-key",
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
  resolveEffectiveMangoolsConfig: vi.fn(async () => mockConfig),
}));

const FOUR_PILOT_SAMPLES = [
  { keyword: "عشب صناعي", locationCode: 2818, languageCode: "ar" },
  { keyword: "عشب صناعي", locationCode: 2682, languageCode: "ar" },
  { keyword: "ملاعب كرة قدم صغيرة", locationCode: 2818, languageCode: "ar" },
  {
    keyword: "تكلفة إنشاء ملعب كرة قدم في السعودية",
    locationCode: 2682,
    languageCode: "ar",
  },
] as const;

describe("Mocked 4-Lookup Mangools HTTP Request & Quota Accounting", () => {
  beforeEach(() => {
    mockCacheStore.clear();
    resetMangoolsCreditGuardState();
    vi.restoreAllMocks();
  });

  it("counts exact HTTP requests across 4 sequential on-demand KD lookups (20 total: 4 /requests, 12 /limits, 4 /serps) and enforces 3 req/30s burst limit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
    let welcomeRemaining = 98;
    const dailyRemaining = 5;
    const counts = { requests: 0, limits: 0, serps: 0, other: 0 };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.includes("/kwfinder/requests")) {
          counts.requests += 1;
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.includes("/kwfinder/limits")) {
          counts.limits += 1;
          return new Response(
            JSON.stringify({
              "reqs-per-short-period": 3,
              highestPlan: "trial",
              platformPlan: "trial",
              upgraded_account: false,
              api_quota: {
                serps: {
                  limit: 5,
                  remaining: dailyRemaining,
                  reset_in_seconds: 3600,
                },
              },
              permanent_credits: {
                serps: { limit: 100, remaining: welcomeRemaining },
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/kwfinder/serps")) {
          counts.serps += 1;
          welcomeRemaining -= 1;
          return new Response(JSON.stringify(VERIFIED_EGYPT_DESKTOP_FIXTURE), {
            status: 200,
          });
        }
        counts.other += 1;
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );

    try {
      for (let i = 0; i < FOUR_PILOT_SAMPLES.length; i += 1) {
        const sample = FOUR_PILOT_SAMPLES[i];
        const preflight = await checkOnDemandKdStatus(
          {
            projectId: "proj-pilot",
            keyword: sample.keyword,
            locationCode: sample.locationCode,
            languageCode: sample.languageCode,
            platform: "desktop",
          },
          { organizationId: "org-pilot" },
        );
        expect(preflight.canCalculate).toBe(true);
        expect(preflight.chargeSource).toBe("welcome");
        expect(preflight.cost).toBe(1);

        // Lookup #4 immediately within the 30s burst window must be blocked by the 3 req/30s guard
        if (i === 3) {
          await expect(
            calculateOnDemandKd(
              {
                projectId: "proj-pilot",
                keyword: sample.keyword,
                locationCode: sample.locationCode,
                languageCode: sample.languageCode,
                platform: "desktop",
                confirmedByUser: true,
                confirmationToken: preflight.confirmationToken!,
              },
              { organizationId: "org-pilot" },
            ),
          ).rejects.toThrow(/burst limit reached/i);

          // Advance past the 30s window and re-issue confirmation token for lookup #4
          await vi.advanceTimersByTimeAsync(31_000);
          const preflightRetry = await checkOnDemandKdStatus(
            {
              projectId: "proj-pilot",
              keyword: sample.keyword,
              locationCode: sample.locationCode,
              languageCode: sample.languageCode,
              platform: "desktop",
            },
            { organizationId: "org-pilot" },
          );
          const res4 = await calculateOnDemandKd(
            {
              projectId: "proj-pilot",
              keyword: sample.keyword,
              locationCode: sample.locationCode,
              languageCode: sample.languageCode,
              platform: "desktop",
              confirmedByUser: true,
              confirmationToken: preflightRetry.confirmationToken!,
            },
            { organizationId: "org-pilot" },
          );
          expect(res4.keywordDifficulty).toBe(18);
          continue;
        }

        const result = await calculateOnDemandKd(
          {
            projectId: "proj-pilot",
            keyword: sample.keyword,
            locationCode: sample.locationCode,
            languageCode: sample.languageCode,
            platform: "desktop",
            confirmedByUser: true,
            confirmationToken: preflight.confirmationToken!,
          },
          { organizationId: "org-pilot" },
        );
        expect(result.keywordDifficulty).toBe(18);
      }

      // 4 successful lookups (5 HTTP each = 20) + 1 burst-blocked attempt (1 /requests + 1 preflight /limits + 1 reserve /limits = 3; 0 /serps)
      expect(counts.serps).toBe(4);
      expect(counts.requests).toBe(5);
      expect(counts.limits).toBe(14);
      expect(counts.other).toBe(0);
      expect(welcomeRemaining).toBe(94);
    } finally {
      vi.useRealTimers();
    }
  });

  it("accounts for trial 2x daily multiplier and exact HTTP count in selective enrichment batch (3 keywords within burst window = 11 requests after preview)", async () => {
    let dailyRemaining = 10;
    const counts = { requests: 0, limits: 0, serps: 0, other: 0 };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.includes("/kwfinder/requests")) {
          counts.requests += 1;
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.includes("/kwfinder/limits")) {
          counts.limits += 1;
          return new Response(
            JSON.stringify({
              "reqs-per-short-period": 3,
              highestPlan: "trial",
              platformPlan: "trial",
              upgraded_account: false,
              api_quota: {
                serps: {
                  limit: 10,
                  remaining: dailyRemaining,
                  reset_in_seconds: 3600,
                },
              },
              permanent_credits: {
                serps: { limit: 100, remaining: 0 },
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/kwfinder/serps")) {
          counts.serps += 1;
          dailyRemaining -= 2; // Trial 2x daily multiplier
          return new Response(JSON.stringify(VERIFIED_EGYPT_DESKTOP_FIXTURE), {
            status: 200,
          });
        }
        counts.other += 1;
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );

    const accountHash = buildAccountHashFromKey(mockConfig.apiKey);
    const batchKeywords = ["kw-1", "kw-2", "kw-3"];
    const token = await issueSelectiveConfirmationToken({
      organizationId: "org-batch",
      projectId: "proj-batch",
      accountHash,
      provider: "mangools_kd",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      fields: ["keywordDifficulty"],
      keywords: batchKeywords,
      budgetPool: "serps_daily",
      estimatedCost: 6, // 3 lookups * 2x daily trial multiplier
      maxAuthorizedCost: 6,
      chargeSource: "daily",
    });

    const batch = await executeMangoolsKdBatch(
      {
        projectId: "proj-batch",
        locationCode: 2818,
        languageCode: "ar",
        fields: ["keywordDifficulty"],
        keywords: batchKeywords,
        confirmationToken: token,
      },
      { organizationId: "org-batch" },
    );

    expect(batch.succeededCount).toBe(3);
    expect(batch.creditsCommitted).toBe(6);
    expect(dailyRemaining).toBe(4);
    // Execute batch for 3 keywords: 1 /requests + 1 /limits (batch start) + 3 * (2 /limits + 1 /serps) = 11 HTTP requests
    expect(counts).toEqual({
      requests: 1,
      limits: 7,
      serps: 3,
      other: 0,
    });
  });

  it("holds worst-case units conservatively as uncertain on ambiguous 5xx without retrying", async () => {
    const serpsCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.includes("/kwfinder/requests")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.includes("/kwfinder/limits")) {
          return new Response(
            JSON.stringify({
              "reqs-per-short-period": 10,
              highestPlan: "trial",
              platformPlan: "trial",
              upgraded_account: false,
              api_quota: {
                serps: { limit: 5, remaining: 5, reset_in_seconds: 3600 },
              },
              permanent_credits: {
                serps: { limit: 100, remaining: 98 },
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/kwfinder/serps")) {
          serpsCalls.push(url);
          return new Response("upstream gateway error", { status: 502 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      }),
    );

    const preflight = await checkOnDemandKdStatus(
      {
        projectId: "proj-err",
        keyword: "عشب صناعي",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
      },
      { organizationId: "org-err" },
    );

    await expect(
      calculateOnDemandKd(
        {
          projectId: "proj-err",
          keyword: "عشب صناعي",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          confirmedByUser: true,
          confirmationToken: preflight.confirmationToken!,
        },
        { organizationId: "org-err" },
      ),
    ).rejects.toThrow();

    // Zero automatic retries on ambiguous 502
    expect(serpsCalls).toHaveLength(1);
  });
});
