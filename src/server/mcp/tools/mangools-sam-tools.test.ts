import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeToolContext } from "./tool-test-support";

const mocks = vi.hoisted(() => ({
  getProjectForOrganization: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/r2-cache");
vi.mock("@/server/lib/mangools/cache");
vi.mock("@/server/lib/seo-data/competitor-snapshot-repository");
vi.mock("@/server/features/domain/services/DomainService");
vi.mock("@/server/features/backlinks/services/BacklinksService", () => ({
  BacklinksService: {
    profileBacklinksPage: vi.fn(),
    profileOverview: vi.fn(),
    profileReferringDomainsPage: vi.fn(),
  },
}));
vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => ({
    provider: "mangools",
    enabled: true,
    configured: true,
    apiKey: "test-mangools-key",
    source: "organization",
    priority: 2,
    maxRetries: 0,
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
  })),
}));
vi.mock("@/server/features/projects/services/ProjectService", () => ({
  ProjectService: {
    getProjectForOrganization: mocks.getProjectForOrganization,
  },
}));
vi.mock("@/server/lib/seo-data", () => ({
  getSeoDataRouter: vi.fn(() => ({
    route: vi.fn().mockResolvedValue({
      data: [
        {
          rank_group: 1,
          rank_absolute: 1,
          title: "شركات تجهيز ملاعب في مصر",
          url: "https://turf-egypt.com/courts",
          domain: "turf-egypt.com",
          description: "تجهيز ملاعب خماسية بالنجيل الصناعي.",
        },
      ],
    }),
  })),
}));

import { getKeywordGapTool } from "./get-keyword-gap";
import { getDomainOverviewTool } from "./get-domain-overview";
import { getSerpResultsTool } from "./get-serp-results";
import { getBacklinksProfileTool } from "./get-backlinks-profile";
import { getMangoolsCachedIntelligenceTool } from "./get-mangools-cached-intelligence";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { getProjectDomain } from "@/server/lib/seo-data/competitor-snapshot-repository";
import { DomainService } from "@/server/features/domain/services/DomainService";
import { BacklinksService } from "@/server/features/backlinks/services/BacklinksService";

describe("SAM Mangools Tools Integration", () => {
  const toolExtra = makeToolContext({
    organizationId: "org_123",
    userId: "user_123",
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getProjectForOrganization.mockResolvedValue({
      id: "proj-123",
      organizationId: "org_123",
      locationCode: 2818,
      languageCode: "ar",
      domain: "example-sports-eg.com",
    });
    vi.mocked(getProjectDomain).mockResolvedValue("example-sports-eg.com");
  });

  describe("getKeywordGapTool", () => {
    it("reads cached Keyword Gap opportunities without paid calls and bounds output", async () => {
      vi.spyOn(MangoolsCacheService, "getKeywordGapResult").mockResolvedValue({
        data: {
          targetDomain: "example-sports-eg.com",
          competitorDomains: ["turf-egypt.com"],
          locationCode: 2818,
          languageCode: "ar",
          keywords: [
            {
              keyword: "أسعار النجيل الصناعي للملاعب في مصر",
              searchVolume: 2400,
              cpc: 0.6,
              competition: 45,
              keywordDifficulty: 28,
              targetPosition: null, // Gap!
              competitorPositions: { "turf-egypt.com": 1 },
              opportunityScore: 85,
            },
          ],
          fetchedAt: new Date().toISOString(),
          source: "mangools",
          fromCache: true,
        },
        isStale: false,
        creditsConsumedOnRead: 0,
      });

      const response = await getKeywordGapTool.handler(
        {
          projectId: "proj-123",
          competitorDomains: ["turf-egypt.com"],
          locationCode: 2818,
          languageCode: "ar",
        },
        toolExtra,
      );

      const content = response.content[0] as { type: "text"; text: string };
      expect(content.text).toContain("Keyword Gap Analysis");
      expect(content.text).toContain("أسعار النجيل الصناعي للملاعب في مصر");
      expect(content.text).toContain("Score: 85");
      expect(response.structuredContent?.cached).toBe(true);
      expect(response.structuredContent?.opportunities).toHaveLength(1);
    });

    it("explicitly states when cached Keyword Gap data is missing without fabricating numbers", async () => {
      vi.spyOn(MangoolsCacheService, "getKeywordGapResult").mockResolvedValue({
        data: null,
        isStale: false,
        creditsConsumedOnRead: 0,
      });

      const response = await getKeywordGapTool.handler(
        {
          projectId: "proj-123",
          competitorDomains: ["turf-egypt.com"],
          locationCode: 2818,
          languageCode: "ar",
        },
        toolExtra,
      );

      const content = response.content[0] as { type: "text"; text: string };
      expect(content.text).toContain("No cached Keyword Gap analysis found");
      expect(response.structuredContent?.cached).toBe(false);
      expect(response.structuredContent?.opportunities).toHaveLength(0);
    });
  });

  describe("getDomainOverviewTool with Mangools SiteProfiler cache", () => {
    it("surfaces cached SiteProfiler authority metrics in domain overview", async () => {
      vi.mocked(DomainService.getOverview).mockResolvedValue({
        domain: "example-sports-eg.com",
        organicTraffic: 1500,
        organicKeywords: 120,
        backlinks: 45,
        referringDomains: 18,
      } as any);

      vi.spyOn(MangoolsCacheService, "getSiteProfilerResult").mockResolvedValue(
        {
          data: {
            domain: "example-sports-eg.com",
            da: 32,
            pa: 24,
            citationFlow: 25,
            trustFlow: 20,
            alexaRank: 120000,
            backlinksCount: 42,
            referringDomainsCount: 18,
            referringIpsCount: 12,
            estimatedMonthlyVisits: 1400,
            topContent: [],
            competitors: [],
            fetchedAt: new Date().toISOString(),
            source: "mangools",
            fromCache: true,
          },
          isStale: false,
          envelope: null,
          creditsConsumedOnRead: 0,
        },
      );

      const response = await getDomainOverviewTool.handler(
        {
          projectId: "proj-123",
          domain: "example-sports-eg.com",
          includeSubdomains: false,
        },
        toolExtra,
      );

      const content = response.content[0] as { type: "text"; text: string };
      expect(content.text).toContain("Mangools SiteProfiler (Cached):");
      expect(content.text).toContain("Domain Authority (DA): 32");
      expect(content.text).toContain("Trust Flow: 20");
      expect(
        (response.structuredContent as any)?.mangoolsSiteProfiler?.da,
      ).toBe(32);
    });
  });

  describe("getSerpResultsTool with Mangools KD cache", () => {
    it("includes cached Mangools KD for query without triggering paid requests", async () => {
      vi.spyOn(MangoolsCacheService, "getKdResult").mockResolvedValue({
        data: {
          keyword: "إنشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          keywordDifficulty: 18,
          competitorMetrics: [],
          updatedAt: "2026-11-23T21:55:25.000Z",
          status: "available",
          rankUpdatedAt: 1795470925,
          confidence: "observed",
          source: "mangools",
          fromCache: true,
        },
        isStale: false,
        envelope: null,
        creditsConsumedOnRead: 0,
      });

      const response = await getSerpResultsTool.handler(
        {
          projectId: "proj-123",
          queries: [{ keyword: "إنشاء ملاعب صناعية" }],
        },
        toolExtra,
      );

      const content = response.content[0] as { type: "text"; text: string };
      expect(content.text).toContain("[Mangools KD: 18]");
      const resItem = (response.structuredContent as any)?.results[0];
      expect(resItem?.ok).toBe(true);
      expect(resItem?.mangoolsKd?.kd).toBe(18);
    });
  });

  describe("LinkMiner & cache-only Mangools SAM tools (DataForSEO disabled)", () => {
    it("get_backlinks_profile reads cached LinkMiner details when DataForSEO is disabled", async () => {
      vi.spyOn(BacklinksService, "profileBacklinksPage").mockRejectedValue(
        new Error("DataForSEO is disabled"),
      );
      vi.spyOn(MangoolsCacheService, "getLinkMinerResult").mockResolvedValue({
        data: {
          target: "example-sports-eg.com",
          scope: "domain",
          totalBacklinks: 42,
          referringDomains: 18,
          referringIps: 12,
          citationFlow: 25,
          trustFlow: 20,
          dofollowRatio: 88,
          links: [
            {
              urlFrom: "https://ref.eg/article",
              urlTo: "https://example-sports-eg.com/",
              anchor: "شركة ملاعب",
              nofollow: false,
              isNew: true,
              isLost: false,
              da: 38,
              pa: 29,
              cf: 24,
              tf: 21,
              elCount: 8,
              firstSeen: "2026-10-01",
              lastSeen: "2026-11-20",
            },
          ],
          fetchedAt: "2026-11-23T21:55:25.000Z",
          source: "mangools",
          fromCache: true,
        },
        isStale: false,
        creditsConsumedOnRead: 0,
      });

      const response = await getBacklinksProfileTool.handler(
        {
          projectId: "proj-123",
          target: "example-sports-eg.com",
          scope: "domain",
          page: 1,
          pageSize: 50,
          sortField: "rank",
          sortOrder: "desc",
          filters: {},
          mode: "one_per_domain",
        },
        toolExtra,
      );

      const content = response.content[0] as { type: "text"; text: string };
      expect(content.text).toContain("Mangools LinkMiner Cache");
      expect(content.text).toContain("https://ref.eg/article");
      expect(
        (response.structuredContent as any)?.mangoolsLinkMiner?.links,
      ).toHaveLength(1);
    });

    it("get_mangools_cached_intelligence inspects cached datasets with 0 credits and no billable calls", async () => {
      vi.spyOn(
        MangoolsCacheService,
        "getCompetitorKeywordsResult",
      ).mockResolvedValue({
        data: {
          domain: "turf-egypt.com",
          locationCode: 2818,
          languageCode: "ar",
          keywords: [
            {
              keyword: "تكلفة ملعب خماسي",
              searchVolume: 1200,
              cpc: 0.45,
              competition: 0.35,
              keywordDifficulty: 22,
              position: 2,
              url: "https://turf-egypt.com/5-a-side",
              etv: 310,
            },
          ],
          fetchedAt: "2026-11-23T21:55:25.000Z",
          source: "mangools",
          fromCache: true,
        },
        isStale: false,
        creditsConsumedOnRead: 0,
      });

      const response = await getMangoolsCachedIntelligenceTool.handler(
        {
          projectId: "proj-123",
          intelligenceType: "competitor_keywords",
          target: "turf-egypt.com",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          limit: 20,
        },
        toolExtra,
      );

      expect((response.structuredContent as any)?.cached).toBe(true);
      expect((response.structuredContent as any)?.creditsConsumed).toBe(0);
      expect((response.structuredContent as any)?.items).toHaveLength(1);
    });

    it("siteprofiler cached intelligence exposes bounded topContent, referring IPs, legacy Alexa, supplements, and fetched metadata", async () => {
      vi.spyOn(MangoolsCacheService, "getSiteProfilerResult").mockResolvedValue(
        {
          data: {
            domain: "turf-egم-صناعي.com",
            da: 21,
            pa: 27,
            citationFlow: 15,
            trustFlow: 12,
            alexaRank: 48213,
            backlinksCount: 1832,
            referringDomainsCount: 214,
            referringIpsCount: 173,
            estimatedMonthlyVisits: null,
            topContent: [
              {
                url: "https://turf-egم-صناعي.com/نجيل-صناعي",
                title: "النجيل الصناعي",
                fbShares: 42,
                referringDomains: 8,
              },
            ],
            competitors: [
              { domain: "turf-egypt.com", similarity: 0.51, intersection: 128 },
            ],
            supplements: [
              {
                key: "competitors",
                state: "skipped",
                fetchedAt: null,
                reason: "burst limit",
              },
            ],
            fetchedAt: "2026-11-23T21:55:25.000Z",
            source: "mangools",
            fromCache: true,
          },
          isStale: false,
          envelope: null,
          creditsConsumedOnRead: 0,
        },
      );

      const response = await getMangoolsCachedIntelligenceTool.handler(
        {
          projectId: "proj-123",
          intelligenceType: "siteprofiler",
          target: "turf-egم-صناعي.com",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          limit: 20,
        },
        toolExtra,
      );

      const structured = response.structuredContent as any;
      expect(structured.cached).toBe(true);
      expect(structured.creditsConsumed).toBe(0);
      const summary = structured.summary;
      expect(summary.referringIpsCount).toBe(173);
      expect(summary.referringDomainsCount).toBe(214);
      expect(summary.backlinksCount).toBe(1832);
      // Traffic was never collected by the provider: surfaced as null, never fabricated.
      expect(summary.estimatedMonthlyVisits).toBeNull();
      expect(summary.alexaRank).toBe(48213);
      expect(summary.alexaRankNote).toContain("legacy");
      expect(summary.fetchedAt).toBe("2026-11-23T21:55:25.000Z");
      expect(summary.source).toBe("mangools");
      expect(summary.supplements).toEqual([
        {
          key: "competitors",
          state: "skipped",
          fetchedAt: null,
          reason: "burst limit",
        },
      ]);
      expect(summary.competitorsExecuted).toBe(false);
      expect(summary.topContent).toHaveLength(1);
      expect(summary.topContent[0].fbShares).toBe(42);
      expect(summary.topContent[0].referringDomains).toBe(8);

      const text = (response.content[0] as { type: "text"; text: string }).text;
      expect(text).toContain("Referring IPs");
      expect(text).toContain("legacy/historical");
      expect(text).toContain("not collected (never estimated)");
      expect(text).toContain("competitors=skipped (burst limit)");
      expect(text).toContain("never fetch or follow");
    });

    it("bounds cached siteprofiler topContent to at most 10 URLs", async () => {
      vi.spyOn(MangoolsCacheService, "getSiteProfilerResult").mockResolvedValue(
        {
          data: {
            domain: "many-pages-eg.com",
            da: 5,
            pa: 6,
            citationFlow: null,
            trustFlow: null,
            alexaRank: null,
            backlinksCount: null,
            referringDomainsCount: null,
            referringIpsCount: null,
            estimatedMonthlyVisits: null,
            topContent: Array.from({ length: 14 }, (_, i) => ({
              url: `https://many-pages-eg.com/page-${i}`,
              title: `Page ${i}`,
              fbShares: i,
              referringDomains: i,
            })),
            competitors: [],
            fetchedAt: "2026-11-23T21:55:25.000Z",
            source: "mangools",
            fromCache: true,
          },
          isStale: false,
          envelope: null,
          creditsConsumedOnRead: 0,
        },
      );

      const response = await getMangoolsCachedIntelligenceTool.handler(
        {
          projectId: "proj-123",
          intelligenceType: "siteprofiler",
          target: "many-pages-eg.com",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          limit: 20,
        },
        toolExtra,
      );

      const summary = (response.structuredContent as any).summary;
      expect(summary.topContent).toHaveLength(10);
      expect(summary.topContent.every((t: any) => t.url)).toBe(true);
    });
  });
});
