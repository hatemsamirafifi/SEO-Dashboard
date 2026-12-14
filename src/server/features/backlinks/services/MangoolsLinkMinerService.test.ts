import { beforeEach, describe, expect, it, vi } from "vitest";
import { MangoolsLinkMinerService } from "./MangoolsLinkMinerService";
import { VERIFIED_LINKMINER_LINKS_FIXTURE } from "@/server/lib/mangools/fixtures/mangools-serp-fixture";
import {
  MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
  MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
  buildAccountHashFromKey,
  resetMangoolsCreditGuardState,
} from "@/server/lib/mangools/credits";
import { listMangoolsUsageEvents } from "@/server/lib/mangools/quotaRepository";
import {
  getProviderCircuitView,
  resetProviderCircuitsForTests,
} from "@/server/features/serp/circuitBreaker";
import {
  resolveEffectiveMangoolsConfig,
  type EffectiveMangoolsConfig,
} from "@/server/features/settings/services/MangoolsSettingsService";
import { AppError } from "@/server/lib/errors";

const mockCache = new Map<string, any>();

const BASE_MANGOOLS_CONFIG: EffectiveMangoolsConfig = {
  provider: "mangools",
  enabled: true,
  circuitBreakerEnabled: true,
  maxRetries: 0,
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
    dailySpendLimit: 500,
    monthlySpendLimit: 5000,
    serpDailyLimit: 500,
    serpMonthlyLimit: 5000,
    keywordDailyLimit: 500,
    keywordMonthlyLimit: 5000,
    siteDailyLimit: 500,
    siteMonthlyLimit: 5000,
    // Independent backlink-row budget (row units): sized for a full account
    // page under the 2x account row multiplier (500 rows * 2 = 1000 units —
    // mirrors the live trial account links pool limit of 2000 units).
    backlinkRowsDailyLimit: 2000,
    backlinkRowsMonthlyLimit: 20000,
    maxBacklinkRowsPerRequest: 50,
    maxCompetitorsKeywordGap: 5,
    cacheTtlSeconds: 86400,
  },
};

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockCache.get(key) ?? null),
  getStaleCached: vi.fn(async (key: string) => mockCache.get(key) ?? null),
  setCached: vi.fn(async (key: string, val: any) => mockCache.set(key, val)),
}));

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(),
}));

describe("MangoolsLinkMinerService", () => {
  const organizationId = "org_linkminer_test";
  const projectId = "proj_linkminer_test";
  const target = "example-sports-eg.com";

  beforeEach(() => {
    mockCache.clear();
    resetMangoolsCreditGuardState();
    resetProviderCircuitsForTests();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(resolveEffectiveMangoolsConfig).mockResolvedValue(
      BASE_MANGOOLS_CONFIG,
    );
  });

  it("requires explicit user confirmation and server token before fetching uncached backlinks", async () => {
    await expect(
      MangoolsLinkMinerService.fetchBacklinks(
        {
          projectId,
          target,
          confirmedByUser: false,
        },
        { organizationId },
      ),
    ).rejects.toThrow(AppError);

    await expect(
      MangoolsLinkMinerService.fetchBacklinks(
        {
          projectId,
          target,
          confirmedByUser: true,
        },
        { organizationId },
      ),
    ).rejects.toThrow(AppError);
  });

  it("enforces worst-case 2x account-adjusted quota validation and caches LinkMiner backlinks when confirmed", async () => {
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
            // Live trial/free account scale: 2000 links units fresh.
            resources: { links: { limit: 2000, remaining: 2000 } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify(VERIFIED_LINKMINER_LINKS_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    vi.stubGlobal("fetch", mockFetch);
    try {
      const preflight = await MangoolsLinkMinerService.checkStatus(
        { projectId, target, limit: 50 },
        { organizationId },
      );
      expect(preflight.canFetch).toBe(true);
      // Account-aware worst case for a 2x free account:
      // 500 rows * 2x multiplier = 1000 units (never the displayRowsLimit
      // slice of 50 and never the unmultiplied 500).
      expect(preflight.cost).toBe(
        MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST *
          MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
      );
      expect(preflight.displayRowsLimit).toBe(50);
      expect(preflight.confirmationToken).toBeTruthy();

      const result = await MangoolsLinkMinerService.fetchBacklinks(
        {
          projectId,
          target,
          limit: 50,
          confirmedByUser: true,
          confirmationToken: preflight.confirmationToken!,
        },
        { organizationId },
      );

      expect(result.target).toBe(target);
      expect(result.totalBacklinks).toBe(42);
      expect(result.referringDomains).toBe(18);
      expect(result.links).toHaveLength(3);
      expect(result.source).toBe("mangools");

      // Re-check status: should now be CACHED without making any provider calls
      mockFetch.mockClear();
      const status = await MangoolsLinkMinerService.checkStatus(
        { projectId, target },
        { organizationId },
      );
      expect(status.isCached).toBe(true);
      expect(status.cost).toBe(0);
      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reserves the 2x account-adjusted worst case (1000 units) for checkStatus/fetchBacklinks even when maxBacklinkRowsPerRequest is 10, reconciles cleanly to rawReturnedRows, and never trips the circuit breaker", async () => {
    vi.mocked(resolveEffectiveMangoolsConfig).mockResolvedValue({
      ...BASE_MANGOOLS_CONFIG,
      creditSettings: {
        ...BASE_MANGOOLS_CONFIG.creditSettings,
        maxBacklinkRowsPerRequest: 10,
      },
    });

    // GET /v3/linkminer/links cannot limit rows server-side: simulate the
    // provider deducting quota for every RAW row returned (3 in the fixture;
    // billed at the 2x account multiplier) while the UI only ever
    // requested/sliced 1 display row.
    let linksRemaining = 2000;
    let linkminerCalls = 0;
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
            resources: { links: { limit: 2000, remaining: linksRemaining } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/linkminer/links")) {
        linkminerCalls += 1;
        linksRemaining -= VERIFIED_LINKMINER_LINKS_FIXTURE.data.links.length;
        return new Response(JSON.stringify(VERIFIED_LINKMINER_LINKS_FIXTURE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(VERIFIED_LINKMINER_LINKS_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    vi.stubGlobal("fetch", mockFetch);
    try {
      const preflight = await MangoolsLinkMinerService.checkStatus(
        { projectId, target, limit: 1 },
        { organizationId },
      );
      expect(preflight.canFetch).toBe(true);
      // Cost is the 2x account-adjusted worst case (500 rows * 2 = 1000 units),
      // NOT the 1-row display limit and NOT the unmultiplied 500.
      expect(preflight.cost).toBe(
        MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST *
          MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
      );
      expect(preflight.displayRowsLimit).toBe(1);
      expect(preflight.confirmationToken).toBeTruthy();

      const result = await MangoolsLinkMinerService.fetchBacklinks(
        {
          projectId,
          target,
          limit: 1,
          confirmedByUser: true,
          confirmationToken: preflight.confirmationToken!,
        },
        { organizationId },
      );

      // Display slice: at most displayRowsLimit rows returned to the UI...
      expect(result.links.length).toBeLessThanOrEqual(1);
      expect(result.links).toHaveLength(1);
      // ...while rawReturnedRows is preserved beyond the slice.
      expect(result.rawReturnedRows).toBe(3);
      expect(linkminerCalls).toBe(1);

      // exactly ONE billable upstream request; account-aware reservation
      // worst-case = 500 rows * 2x multiplier = 1000 units, reconciled
      // cleanly from the limitsBefore -> limitsAfter delta
      // (2000 -> 1997 = the 3 raw rows actually returned).
      const events = await listMangoolsUsageEvents(organizationId, 25);
      const billable = events.find(
        (e) =>
          e.operationType === "backlink_rows" &&
          e.poolName === "links" &&
          e.status === "success" &&
          !e.cacheHit,
      );
      expect(billable).toBeDefined();
      expect(billable?.reservationId).toBeTruthy();
      expect(billable?.summary).toContain("reserved=1000");
      expect(billable?.unitsConsumed).toBe(3);

      // Clean reconciliation must never trip the circuit breaker.
      const circuit = getProviderCircuitView({
        provider: "mangools",
        organizationId,
        credentialFingerprint: buildAccountHashFromKey("test-mangools-token"),
      });
      expect(circuit.state).toBe("closed");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("normalizes missing referringDomains/referringIps to null and reuses cached SiteProfiler fallback without live calls", async () => {
    const fallbackTarget = "sports-ms-cache-fallback.example";
    const { MangoolsCacheService } =
      await import("@/server/lib/mangools/cache");
    const accountFingerprint = buildAccountHashFromKey("test-mangools-token");

    await MangoolsCacheService.saveLinkMinerResult(
      {
        target: fallbackTarget,
        scope: "domain",
        totalBacklinks: 136,
        referringDomains: 0, // legacy cached 0 when omitted
        referringIps: 0,
        citationFlow: 15,
        trustFlow: 0,
        dofollowRatio: 90,
        rawReturnedRows: 136,
        links: [
          {
            urlFrom: "https://a.example.org/post-1",
            urlTo: `https://${fallbackTarget}/`,
            anchor: "test",
            nofollow: false,
            isNew: false,
            isLost: false,
            da: null,
            pa: null,
            cf: 15,
            tf: 0,
            elCount: 10,
            firstSeen: null,
            lastSeen: null,
          },
          {
            urlFrom: "https://www.a.example.org/post-2",
            urlTo: `https://${fallbackTarget}/`,
            anchor: "test2",
            nofollow: false,
            isNew: false,
            isLost: false,
            da: null,
            pa: null,
            cf: 15,
            tf: 0,
            elCount: 10,
            firstSeen: null,
            lastSeen: null,
          },
          {
            urlFrom: "https://b.example.net/page",
            urlTo: `https://${fallbackTarget}/`,
            anchor: "test3",
            nofollow: false,
            isNew: false,
            isLost: false,
            da: null,
            pa: null,
            cf: 12,
            tf: 0,
            elCount: 5,
            firstSeen: null,
            lastSeen: null,
          },
        ],
        fetchedAt: "2026-11-25T19:43:20.000Z",
        source: "mangools",
        fromCache: false,
      },
      { organizationId, projectId, accountFingerprint, ttlSeconds: 86400 },
    );

    await MangoolsCacheService.saveSiteProfilerResult(
      {
        domain: fallbackTarget,
        da: 14,
        pa: 33,
        citationFlow: 16,
        trustFlow: 0,
        alexaRank: 992735,
        backlinksCount: 127,
        referringDomainsCount: 34,
        referringIpsCount: 34,
        estimatedMonthlyVisits: null,
        topContent: [],
        competitors: [],
        fetchedAt: "2026-11-25T00:55:49.000Z",
        source: "mangools",
        fromCache: false,
      },
      { organizationId, projectId, accountFingerprint, ttlSeconds: 86400 },
    );

    const status = await MangoolsLinkMinerService.checkStatus(
      { projectId, target: fallbackTarget },
      { organizationId },
    );
    expect(status.isCached).toBe(true);
    expect(status.cost).toBe(0);
    expect(status.cachedResult?.referringDomains).toBeNull();
    expect(status.cachedResult?.referringIps).toBeNull();
    expect(status.cachedResult?.returnedPageDistinctDomains).toBe(2);
    expect(status.cachedResult?.siteProfilerFallback).toEqual({
      referringDomains: 34,
      referringIps: 34,
      source: "siteprofiler_cache",
      fetchedAt: "2026-11-25T00:55:49.000Z",
    });
  });
});
