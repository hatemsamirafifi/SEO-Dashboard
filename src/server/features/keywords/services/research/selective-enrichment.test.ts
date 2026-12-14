import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const mockR2 = new Map<string, unknown>();
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  getStaleCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  setCached: vi.fn(async (key: string, data: unknown) => {
    mockR2.set(key, data);
  }),
}));

const mangoolsCfg = {
  provider: "mangools" as const,
  enabled: true,
  circuitBreakerEnabled: true,
  maxRetries: 0 as const,
  configured: true,
  apiKey: "test-mangools-key",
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
    dailySpendLimit: 3,
    monthlySpendLimit: 100,
    serpDailyLimit: 3,
    serpMonthlyLimit: 100,
    keywordDailyLimit: 25,
    keywordMonthlyLimit: 100,
    siteDailyLimit: 25,
    siteMonthlyLimit: 100,
    backlinkRowsDailyLimit: 500,
    backlinkRowsMonthlyLimit: 5000,
    maxBacklinkRowsPerRequest: 50,
    maxCompetitorsKeywordGap: 5,
    cacheTtlSeconds: 86400,
  },
};

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => mangoolsCfg),
}));

vi.mock("@/server/features/settings/services/SeRankingSettingsService", () => ({
  resolveEffectiveSeRankingConfig: vi.fn(async () => ({
    provider: "seranking" as const,
    configured: true,
    enabled: true,
    apiKey: "test-seranking-key",
    baseUrl: "https://api4.seranking.com",
    maxRetries: 0 as const,
  })),
}));

import { resetMangoolsCreditGuardState } from "@/server/lib/mangools/credits";
import { resetCreditGuardState } from "@/server/lib/seranking/credits";
import { resetSelectiveEnrichmentState } from "./selective-enrichment-store";
import {
  executeSelectiveMetricEnrichment,
  previewSelectiveMetricEnrichment,
} from "./selective-enrichment";

describe("Selective Metric Enrichment & Batch Credit Safety", () => {
  const organizationId = "org_sel";
  const projectId = "proj_sel";

  beforeEach(() => {
    mockR2.clear();
    resetMangoolsCreditGuardState();
    resetCreditGuardState();
    resetSelectiveEnrichmentState();
  });

  function makeMockMangoolsClient(remaining = 10) {
    let cur = remaining;
    const buildLimits = () => ({
      authenticated: true,
      highestPlan: "basic",
      platformPlan: "basic",
      upgradedAccount: true,
      verifiedReducedDailyBilling: true,
      planClass: "paid" as const,
      pools: {
        serps: {
          remaining: cur,
          welcomeRemaining: cur,
          dailyRemaining: 0,
          dailyTotal: 0,
          chargeSource: "welcome" as const,
          resetSeconds: 3600,
        },
        keywords: {
          remaining: 10,
          welcomeRemaining: 10,
          dailyRemaining: 0,
          dailyTotal: 0,
          chargeSource: "welcome" as const,
          resetSeconds: 3600,
        },
        sites: {
          remaining: 10,
          welcomeRemaining: 10,
          dailyRemaining: 0,
          dailyTotal: 0,
          chargeSource: "welcome" as const,
          resetSeconds: 3600,
        },
        links: {
          remaining: 500,
          welcomeRemaining: 500,
          dailyRemaining: 0,
          dailyTotal: 0,
          chargeSource: "welcome" as const,
          resetSeconds: 3600,
        },
      },
    });
    return {
      getAccountHash: () => "acct_test",
      verifyAuthAndGetLimits: vi.fn(async () => buildLimits()),
      getLimits: vi.fn(async () => buildLimits()),
      getSerpDifficulty: vi.fn(async ({ keyword }: { keyword: string }) => {
        if (keyword.includes("فاشل")) {
          throw new Error("Upstream 502 Bad Gateway");
        }
        cur = Math.max(0, cur - 1);
        return {
          keyword,
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop" as const,
          keywordDifficulty: 22,
          competitorMetrics: [],
          updatedAt: "2026-11-27T12:00:00.000Z",
          rankUpdatedAt: 1700000000,
          source: "mangools" as const,
          status: "available" as const,
          confidence: "provider_estimate" as const,
          fromCache: false,
        };
      }),
    };
  }

  it("previews missing metrics at 0 credits, excludes low_relevance by default, and flags Egypt Arabic limits", async () => {
    const client = makeMockMangoolsClient(10);
    const preview = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب صناعية",
        keywords: ["شركة انشاء ملاعب صناعية", "صنع مجسم ملعب كرة القدم"],
        fields: ["searchVolume", "keywordDifficulty"],
        provider: "auto",
      },
      { organizationId },
      {
        mangoolsClient: client as never,
        customSeRankingMonthlyCap: 500,
        customSeRankingRequestCap: 200,
      },
    );

    expect(preview.creditsConsumed).toBe(0);
    expect(client.getSerpDifficulty).not.toHaveBeenCalled();
    expect(
      preview.excludedKeywords.some(
        (e) =>
          e.keyword === "صنع مجسم ملعب كرة القدم" &&
          e.reason === "low_relevance",
      ),
    ).toBe(true);
    expect(preview.eligibleKeywords).toEqual(["شركة انشاء ملاعب صناعية"]);
    expect(
      preview.providerAssessments.seranking_export.egyptArabicWarning,
    ).toContain("no_coverage");
    expect(preview.providerAssessments.mangools_kd.unsupportedFields).toContain(
      "searchVolume",
    );
    expect(preview.confirmationToken).toBeTruthy();
  });

  it("enforces single-use confirmation token replay protection and handles partial failures without retries", async () => {
    const client = makeMockMangoolsClient(10);
    const preview = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب صناعية",
        keywords: ["شركة انشاء ملاعب صناعية", "ملعب فاشل"],
        fields: ["keywordDifficulty"],
        provider: "mangools_kd",
      },
      { organizationId },
      { mangoolsClient: client as never },
    );

    expect(preview.canExecute).toBe(true);
    expect(preview.estimatedCost).toBe(2);

    const token = preview.confirmationToken!;
    const execRes = await executeSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        provider: "mangools_kd",
        fields: ["keywordDifficulty"],
        keywords: preview.eligibleKeywords,
        confirmedByUser: true,
        confirmationToken: token,
      },
      { organizationId },
      { mangoolsClient: client as never },
    );

    expect(execRes.succeededCount).toBe(1);
    expect(execRes.failedCount).toBe(1);
    expect(execRes.uncertainCount).toBe(1);
    // Zero automatic retries: each keyword called at most once!
    expect(client.getSerpDifficulty).toHaveBeenCalledTimes(2);

    // Single-use token replay must be rejected cleanly
    await expect(
      executeSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          provider: "mangools_kd",
          fields: ["keywordDifficulty"],
          keywords: preview.eligibleKeywords,
          confirmedByUser: true,
          confirmationToken: token,
        },
        { organizationId },
        { mangoolsClient: client as never },
      ),
    ).rejects.toThrow("already been used");
  });

  it("rejects concurrent overlapping batches that would exceed remaining Mangools daily budget", async () => {
    const slowClient = makeMockMangoolsClient(10);
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    slowClient.getSerpDifficulty = vi.fn(
      async ({ keyword }: { keyword: string }) => {
        await gate;
        return {
          keyword,
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop" as const,
          keywordDifficulty: 19,
          competitorMetrics: [],
          updatedAt: "2026-11-27T12:00:00.000Z",
          rankUpdatedAt: 1700000000,
          source: "mangools" as const,
          status: "available" as const,
          confidence: "provider_estimate" as const,
          fromCache: false,
        };
      },
    );

    // Daily limit in mock config is 3! Issue 2 previews costing 2 units each (2 + 2 > 3)
    const p1 = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "ملاعب",
        keywords: ["ملاعب نجيل 1", "ملاعب نجيل 2"],
        fields: ["keywordDifficulty"],
        provider: "mangools_kd",
      },
      { organizationId },
      { mangoolsClient: slowClient as never },
    );
    const p2 = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "ملاعب",
        keywords: ["ملاعب ترتان 1", "ملاعب ترتان 2"],
        fields: ["keywordDifficulty"],
        provider: "mangools_kd",
      },
      { organizationId },
      { mangoolsClient: slowClient as never },
    );

    const firstExec = executeSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        provider: "mangools_kd",
        fields: ["keywordDifficulty"],
        keywords: p1.eligibleKeywords,
        confirmedByUser: true,
        confirmationToken: p1.confirmationToken!,
      },
      { organizationId },
      { mangoolsClient: slowClient as never },
    );

    await new Promise((r) => setTimeout(r, 10));

    await expect(
      executeSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          provider: "mangools_kd",
          fields: ["keywordDifficulty"],
          keywords: p2.eligibleKeywords,
          confirmedByUser: true,
          confirmationToken: p2.confirmationToken!,
        },
        { organizationId },
        { mangoolsClient: slowClient as never },
      ),
    ).rejects.toThrow("Concurrent Mangools enrichment batch would exceed");

    releaseFirst();
    await firstExec;
  });

  it("handles SE Ranking bulk export numeric 0 vs no_provider_data honestly with 0 retries", async () => {
    const seClient = {
      getSubscription: vi.fn(async () => ({
        status: "active",
        units_limit: 10000,
        units_left: 5000,
      })),
      request: vi.fn(async () => [
        {
          keyword: "نجيل صناعي",
          is_data_found: true,
          volume: 0, // numeric 0 preserved!
          cpc: 0.15,
          difficulty: 0, // numeric 0 preserved!
        },
        {
          keyword: "إنشاء ملاعب صناعية بالمنوفية",
          is_data_found: false, // absent / no coverage -> null + no_provider_data
        },
      ]),
    };

    const preview = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب",
        keywords: ["نجيل صناعي", "إنشاء ملاعب صناعية بالمنوفية"],
        fields: ["searchVolume", "cpc", "keywordDifficulty"],
        provider: "seranking_export",
      },
      { organizationId },
      {
        seRankingClient: seClient as never,
        customSeRankingMonthlyCap: 500,
        customSeRankingRequestCap: 200,
      },
    );

    expect(preview.canExecute).toBe(true);
    expect(preview.estimatedCost).toBe(100);

    const execRes = await executeSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        provider: "seranking_export",
        fields: ["searchVolume", "cpc", "keywordDifficulty"],
        keywords: preview.eligibleKeywords,
        confirmedByUser: true,
        confirmationToken: preview.confirmationToken!,
      },
      { organizationId },
      {
        seRankingClient: seClient as never,
        customSeRankingMonthlyCap: 500,
        customSeRankingRequestCap: 200,
      },
    );

    expect(seClient.request).toHaveBeenCalledTimes(1);
    expect(execRes.succeededCount).toBe(1);
    expect(execRes.noDataCount).toBe(1);

    const turf = execRes.items.find((i) => i.keyword === "نجيل صناعي")!;
    expect(turf.status).toBe("available");
    expect(turf.searchVolume).toBe(0);
    expect(turf.keywordDifficulty).toBe(0);

    const missing = execRes.items.find(
      (i) => i.keyword === "إنشاء ملاعب صناعية بالمنوفية",
    )!;
    expect(missing.status).toBe("no_provider_data");
    expect(missing.searchVolume).toBeNull();
    expect(missing.cpc).toBeNull();
  });
});
