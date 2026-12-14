import { beforeEach, describe, expect, it, vi } from "vitest";
import { MangoolsCompetitorResearchService } from "./MangoolsCompetitorResearchService";
import { VERIFIED_KEYWORD_GAP_FIXTURE } from "@/server/lib/mangools/fixtures/mangools-serp-fixture";
import { resetMangoolsCreditGuardState } from "@/server/lib/mangools/credits";

const mockCache = new Map<string, any>();

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockCache.get(key) ?? null),
  getStaleCached: vi.fn(async (key: string) => mockCache.get(key) ?? null),
  setCached: vi.fn(async (key: string, val: any) => mockCache.set(key, val)),
}));

vi.mock("@/server/lib/seo-data/competitor-snapshot-repository", () => ({
  getProjectDomain: vi.fn(async () => "example-sports-eg.com"),
}));

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => ({
    provider: "mangools",
    enabled: true,
    configured: true,
    apiKey: "test-mangools-token",
    source: "organization",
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
      dailySpendLimit: 100,
      monthlySpendLimit: 1000,
      maxBacklinkRowsPerRequest: 50,
      maxCompetitorsKeywordGap: 5,
    },
  })),
}));

vi.mock("@/db", () => ({
  db: {
    select: vi.fn().mockReturnValue({
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockResolvedValue([]),
      }),
    }),
  },
}));

describe("MangoolsCompetitorResearchService", () => {
  const context = {
    organizationId: "org_gap_test",
    projectId: "proj_gap_test",
    userId: "user_test",
    userEmail: "test@example.com",
    project: { id: "proj_gap_test", domain: "example-sports-eg.com" } as any,
  };

  beforeEach(() => {
    mockCache.clear();
    resetMangoolsCreditGuardState();
    vi.clearAllMocks();
  });

  it("requires explicit user confirmation before spending keyword lookup credits on gap analysis", async () => {
    const result = await MangoolsCompetitorResearchService.fetchGapAnalysis(
      {
        projectId: "proj_gap_test",
        targetDomain: "example-sports-eg.com",
        competitorDomains: ["turf-egypt.com", "sports-flooring.eg"],
        confirmedByUser: false,
      },
      context,
    );

    expect(result.ok).toBe(false);
    expect(result.confirmationRequired).toBe(true);
    expect(result.estimatedCredits).toBe(2);
  });

  it("fetches, reserves N credits, enriches with project status, and caches when confirmed", async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes("/kwfinder/requests")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/kwfinder/limits")) {
        return new Response(
          JSON.stringify({
            "reqs-per-short-period": 3,
            highestPlan: "free",
            platformPlan: "free",
            upgraded_account: false,
            api_quota: { limit: 100, remaining: 100 },
            resources: { "related-keywords": { limit: 100, remaining: 50 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(VERIFIED_KEYWORD_GAP_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    vi.stubGlobal("fetch", mockFetch);

    // Rejects confirmedByUser=true without confirmationToken
    const bypassAttempt =
      await MangoolsCompetitorResearchService.fetchGapAnalysis(
        {
          projectId: "proj_gap_test",
          targetDomain: "example-sports-eg.com",
          competitorDomains: ["turf-egypt.com", "sports-flooring.eg"],
          confirmedByUser: true,
        },
        context,
      );
    expect(bypassAttempt.ok).toBe(false);

    const preflight = await MangoolsCompetitorResearchService.checkStatus(
      {
        projectId: "proj_gap_test",
        targetDomain: "example-sports-eg.com",
        competitorDomains: ["turf-egypt.com", "sports-flooring.eg"],
      },
      context,
    );
    expect(preflight.hasSufficientCredits).toBe(true);
    expect(preflight.confirmationToken).toBeTruthy();

    const result = await MangoolsCompetitorResearchService.fetchGapAnalysis(
      {
        projectId: "proj_gap_test",
        targetDomain: "example-sports-eg.com",
        competitorDomains: ["turf-egypt.com", "sports-flooring.eg"],
        confirmedByUser: true,
        confirmationToken: preflight.confirmationToken!,
      },
      context,
    );

    expect(result.ok).toBe(true);
    expect(result.isFromCache).toBe(false);
    expect(result.data?.targetDomain).toBe("example-sports-eg.com");
    expect(result.data?.keywords).toHaveLength(3);

    // Opportunity with bestCompPos <= 10, no target position, and high volume should be high priority
    const opportunityKw = result.data?.keywords.find(
      (k) => k.keyword === "أسعار النجيل الصناعي للملاعب في مصر",
    );
    expect(opportunityKw).toBeDefined();
    expect(opportunityKw?.priority).toBe("high");
    expect(opportunityKw?.targetPosition).toBeNull();

    // Check pre-flight status now detects cache hit with 0 cost
    mockFetch.mockClear();
    const status = await MangoolsCompetitorResearchService.checkStatus(
      {
        projectId: "proj_gap_test",
        targetDomain: "example-sports-eg.com",
        competitorDomains: ["turf-egypt.com", "sports-flooring.eg"],
      },
      context,
    );
    expect(status.cachedAvailable).toBe(true);
    expect(status.estimatedCredits).toBe(0);
    expect(mockFetch).not.toHaveBeenCalled();

    // Competitor Keywords preflight + fetch + cache flow
    const { VERIFIED_COMPETITOR_KEYWORDS_FIXTURE } =
      await import("@/server/lib/mangools/fixtures/mangools-serp-fixture");
    mockFetch.mockImplementation(async (url: string) => {
      if (url.includes("/kwfinder/requests")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/kwfinder/limits")) {
        return new Response(
          JSON.stringify({
            "reqs-per-short-period": 3,
            highestPlan: "free",
            platformPlan: "free",
            upgraded_account: false,
            resources: { "related-keywords": { limit: 100, remaining: 48 } },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify(VERIFIED_COMPETITOR_KEYWORDS_FIXTURE),
        { status: 200 },
      );
    });

    const ckPreflight =
      await MangoolsCompetitorResearchService.checkCompetitorKeywordsStatus(
        { projectId: "proj_gap_test", domain: "turf-egypt.com" },
        context,
      );
    expect(ckPreflight.confirmationToken).toBeTruthy();

    const ckResult =
      await MangoolsCompetitorResearchService.fetchCompetitorKeywords(
        {
          projectId: "proj_gap_test",
          domain: "turf-egypt.com",
          confirmedByUser: true,
          confirmationToken: ckPreflight.confirmationToken!,
        },
        context,
      );
    expect(ckResult.ok).toBe(true);
    expect(ckResult.data?.keywords).toHaveLength(3);

    vi.unstubAllGlobals();
  });
});
