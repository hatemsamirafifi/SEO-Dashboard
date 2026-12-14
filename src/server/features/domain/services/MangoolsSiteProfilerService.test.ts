import { beforeEach, describe, expect, it, vi } from "vitest";
import { MangoolsSiteProfilerService } from "./MangoolsSiteProfilerService";
import { VERIFIED_SITEPROFILER_OVERVIEW_FIXTURE } from "@/server/lib/mangools/fixtures/mangools-serp-fixture";
import { resetMangoolsCreditGuardState } from "@/server/lib/mangools/credits";
import { AppError } from "@/server/lib/errors";

const mockCache = new Map<string, any>();

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockCache.get(key) ?? null),
  getStaleCached: vi.fn(async (key: string) => mockCache.get(key) ?? null),
  setCached: vi.fn(async (key: string, val: any) => mockCache.set(key, val)),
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

describe("MangoolsSiteProfilerService", () => {
  const organizationId = "org_siteprofiler_test";
  const projectId = "proj_siteprofiler_test";
  const domain = "example-sports-eg.com";

  beforeEach(() => {
    mockCache.clear();
    resetMangoolsCreditGuardState();
    vi.clearAllMocks();
  });

  it("requires explicit user confirmation and token before spending site lookup credit", async () => {
    await expect(
      MangoolsSiteProfilerService.fetchDomainOverview(
        {
          projectId,
          domain,
          confirmedByUser: false,
        },
        { organizationId },
      ),
    ).rejects.toThrow(AppError);

    await expect(
      MangoolsSiteProfilerService.fetchDomainOverview(
        {
          projectId,
          domain,
          confirmedByUser: true,
        },
        { organizationId },
      ),
    ).rejects.toThrow(AppError);
  });

  it("fetches, reserves 1 credit, and caches SiteProfiler overview when confirmed", async () => {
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
            resources: { "sp-overview": { limit: 100, remaining: 50 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify(VERIFIED_SITEPROFILER_OVERVIEW_FIXTURE),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    vi.stubGlobal("fetch", mockFetch);

    const preflight = await MangoolsSiteProfilerService.checkStatus(
      { projectId, domain },
      { organizationId },
    );
    expect(preflight.canFetch).toBe(true);
    expect(preflight.confirmationToken).toBeTruthy();

    const result = await MangoolsSiteProfilerService.fetchDomainOverview(
      {
        projectId,
        domain,
        confirmedByUser: true,
        confirmationToken: preflight.confirmationToken!,
      },
      { organizationId },
    );

    expect(result.domain).toBe(domain);
    expect(result.da).toBe(32);
    expect(result.pa).toBe(24);
    expect(result.citationFlow).toBe(25);
    expect(result.trustFlow).toBe(20);
    expect(result.backlinksCount).toBe(42);
    expect(result.referringDomainsCount).toBe(18);
    expect(result.topContent).toHaveLength(2);
    expect(result.competitors).toHaveLength(2);
    expect(result.source).toBe("mangools");
    expect(result.payloadShape).toBe("legacy");

    // Legacy payloads embed collections directly: free supplements are skipped,
    // NOT re-fetched into billable fallbacks.
    expect(result.supplements).toHaveLength(4);
    for (const status of result.supplements!) {
      expect(status.state).toBe("skipped");
      expect(status.reason).toBe("LEGACY_PAYLOAD_EMBEDDED");
    }
    // Only the overview SiteProfiler call happened (legacy payload) — zero
    // supplement bursts and zero billable fallbacks.
    const siteprofilerCalls = mockFetch.mock.calls.filter((c) =>
      String(c[0]).includes("/siteprofiler/"),
    );
    expect(siteprofilerCalls).toHaveLength(1);

    // Pre-flight check should now hit local cache with 0 cost
    mockFetch.mockClear();
    const status = await MangoolsSiteProfilerService.checkStatus(
      { projectId, domain },
      { organizationId },
    );
    expect(status.isCached).toBe(true);
    expect(status.cost).toBe(0);
    expect(mockFetch).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it("runs free supplements sequentially, rate-limited within 3 req/30s, and caches them independently", async () => {
    const officialOverviewFixture = {
      domain: "example-sports-eg.com",
      moz: { pda: 32, upa: 24 },
      majestic: {
        Status: "Found",
        CitationFlow: 25,
        TrustFlow: 20,
        RefIPs: 14,
      },
      topRank: 1450000,
      rankDist: [
        {
          lid: 2818,
          visibility: {
            "2026-11": { organic: { sum: 1200, traffic: 3400, index: 450 } },
          },
        },
      ],
    };

    const supplementCalls: string[] = [];
    const mockFetch = vi.fn(async (url: string) => {
      const callPath = url.replace("http://localhost:3000", "");
      if (callPath.includes("/kwfinder/requests")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (callPath.includes("/kwfinder/limits")) {
        return new Response(
          JSON.stringify({
            "reqs-per-short-period": 3,
            highestPlan: "free",
            platformPlan: "free",
            upgraded_account: false,
            resources: { "sp-overview": { limit: 100, remaining: 50 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (callPath.includes("/siteprofiler/overview")) {
        return new Response(JSON.stringify(officialOverviewFixture), {
          status: 200,
        });
      }
      if (callPath.includes("/siteprofiler/top-content")) {
        supplementCalls.push("top-content");
        return new Response(
          JSON.stringify({
            topContent: [
              {
                url: "https://example-sports-eg.com/courts",
                fb: { total: 45 },
                refDomains: 8,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (callPath.includes("/siteprofiler/competitors")) {
        supplementCalls.push("competitors");
        return new Response(
          JSON.stringify({
            competitors: [
              { domain: "turf-egypt.com", score: 0.78, refIps: 24 },
            ],
          }),
          { status: 200 },
        );
      }
      if (callPath.includes("/siteprofiler/backlink-profile")) {
        supplementCalls.push("backlink-profile");
        return new Response(
          JSON.stringify({ majestic: { ExtBackLinks: 810, RefDomains: 21 } }),
          { status: 200 },
        );
      }
      if (callPath.includes("/siteprofiler/audience")) {
        supplementCalls.push("audience");
        return new Response(
          JSON.stringify({ domain: "example-sports-eg.com" }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    vi.stubGlobal("fetch", mockFetch);

    try {
      const preflight = await MangoolsSiteProfilerService.checkStatus(
        { projectId, domain },
        { organizationId },
      );
      expect(preflight.canFetch).toBe(true);
      // Free trial account: SiteProfiler overview reserves 2 daily site units.
      expect(preflight.cost).toBe(2);

      const result = await MangoolsSiteProfilerService.fetchDomainOverview(
        {
          projectId,
          domain,
          confirmedByUser: true,
          confirmationToken: preflight.confirmationToken!,
        },
        { organizationId },
      );

      const stateByKey = (key: string) =>
        result.supplements?.find((s) => s.key === key);
      // The overview itself occupies the account's 3-requests/30s window, so
      // exactly two of the four supplements execute before the burst guard
      // blocks the rest: compliant, sequential, and never a hidden fallback.
      expect(stateByKey("top-content")?.state).toBe("executed");
      expect(stateByKey("competitors")?.state).toBe("executed");
      expect(result.topContent).toHaveLength(1);
      expect(result.competitors).toHaveLength(1);
      // backlink-profile/audience never executed: overview fields stay untouched (null).
      expect(result.backlinksCount).toBeNull();
      expect(result.referringDomainsCount).toBeNull();
      expect(result.audience).toBeNull();

      // Remaining sequential supplements hit the 3-requests/30s burst guard:
      // reported as failed with NO hidden fallback and NO extra retry.
      expect(stateByKey("backlink-profile")?.state).toBe("failed");
      expect(stateByKey("backlink-profile")?.reason).toBe(
        "rate_limited_burst_window",
      );
      expect(stateByKey("audience")?.state).toBe("failed");
      expect(["rate_limited_burst_window", "slot_cooldown"]).toContain(
        stateByKey("audience")?.reason,
      );
      expect(supplementCalls).not.toContain("backlink-profile");
      expect(supplementCalls).not.toContain("audience");

      // Sequencing: overview first, then each supplement strictly one at a time.
      const callOrder = mockFetch.mock.calls.map(
        (c) => String(c[0]).match(/siteprofiler\/[a-z-]+/)?.[0] ?? "other",
      );
      const siteprofilerCalls = callOrder.filter((c) =>
        c.startsWith("siteprofiler"),
      );
      expect(siteprofilerCalls).toEqual([
        "siteprofiler/overview",
        "siteprofiler/top-content",
        "siteprofiler/competitors",
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects fail-closed when the account plan cannot be verified (BILLING_UNVERIFIED)", async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes("/kwfinder/requests")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/kwfinder/limits")) {
        return new Response(
          JSON.stringify({
            // Valid quota, but NO highestPlan/platformPlan/upgraded_account.
            api_quota: { limit: 100, remaining: 100 },
            resources: { "sp-overview": { limit: 100, remaining: 50 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    vi.stubGlobal("fetch", mockFetch);

    try {
      const preflight = await MangoolsSiteProfilerService.checkStatus(
        { projectId, domain },
        { organizationId },
      );
      expect(preflight.canFetch).toBe(false);
      expect(preflight.reason).toBe("BILLING_UNVERIFIED");
      expect(preflight.confirmationToken).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
