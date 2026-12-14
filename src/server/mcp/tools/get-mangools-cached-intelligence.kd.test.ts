import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeToolContext } from "./tool-test-support";

const mocks = vi.hoisted(() => ({
  getProjectForOrganization: vi.fn(),
  seoCacheGet: vi.fn(),
  fetchSpy: vi.fn(async () => {
    throw new Error("External network call forbidden in cache-only test");
  }),
}));

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async () => null),
  getStaleCached: vi.fn(async () => null),
  setCached: vi.fn(async () => {}),
}));
vi.mock("@/server/lib/seo-data/cache-service", () => ({
  SeoCacheService: {
    get: mocks.seoCacheGet,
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

import { getMangoolsCachedIntelligenceTool } from "./get-mangools-cached-intelligence";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { MangoolsClient } from "@/server/lib/mangools/client";
import { VERIFIED_EGYPT_DESKTOP_FIXTURE } from "@/server/lib/mangools/fixtures/mangools-serp-fixture";

describe("get_mangools_cached_intelligence kd_serp Mode A + Mode C", () => {
  const toolExtra = makeToolContext({
    organizationId: "org_sam_1",
    userId: "user_sam_1",
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", mocks.fetchSpy);
    mocks.getProjectForOrganization.mockResolvedValue({
      id: "proj_sam_1",
      organizationId: "org_sam_1",
      locationCode: 2818,
      languageCode: "ar",
      domain: "example-sports-eg.com",
    });
    mocks.seoCacheGet.mockResolvedValue(null);
  });

  it("returns Mode A direct provider KD when Mangools SERP cache hits without external network requests", async () => {
    const client = new MangoolsClient({ apiKey: "test" });
    const cachedKd = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );
    cachedKd.competitorMetrics[0].refDomains = 9;

    vi.spyOn(MangoolsCacheService, "getKdResult").mockResolvedValue({
      data: { ...cachedKd, fromCache: true },
      isStale: false,
      envelope: null,
      creditsConsumedOnRead: 0,
    });

    const response = await getMangoolsCachedIntelligenceTool.handler(
      {
        projectId: "proj_sam_1",
        intelligenceType: "kd_serp",
        target: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        limit: 10,
      },
      toolExtra,
    );

    expect(mocks.fetchSpy).not.toHaveBeenCalled();
    const structured = response.structuredContent as Record<string, unknown>;
    expect(structured.cached).toBe(true);
    expect(structured.creditsConsumed).toBe(0);
    expect(structured.kdMode).toBe("direct_provider");
    expect(structured.kdSource).toBe("mangools");
    expect(structured.calibrationStatus).toBe("calibration_blocked");
    expect(structured.scopeCompatible).toBe(true);
    expect(structured.availableLinkEvidenceCount).toBe(10);
    expect(
      (structured.summary as Record<string, unknown>).keywordDifficulty,
    ).toBe(18);
    // The provider's direct KD is surfaced in summary; OpenSEO's own estimated
    // KD is never produced and activation stays blocked.
    expect(structured.estimatedKd).toBeNull();
    expect(structured.productionIndependentKd).toBeNull();
    expect(structured.engineCStatus).toBe("inactive_blocked");
    expect(structured.activationAllowed).toBe(false);
    expect(
      (structured.samEvidenceContract as Record<string, unknown>)
        .externalAiProprietaryTransmissionAllowed,
    ).toBe(false);
    expect(
      (structured.validationResultContract as Record<string, unknown>)
        .productionIndependentKd,
    ).toBeNull();
    expect(
      (structured.summary as Record<string, unknown>).searchIntent,
    ).toBeNull();
  });

  it("separates observed metrics from inferred opportunities and keeps weaker-page labeling neutral", async () => {
    const client = new MangoolsClient({ apiKey: "test" });
    const cachedKd = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );
    cachedKd.serpFeatures = ["people_also_ask"];
    cachedKd.searchIntent = "commercial";
    cachedKd.competitorMetrics[0].refDomains = 9;

    vi.spyOn(MangoolsCacheService, "getKdResult").mockResolvedValue({
      data: { ...cachedKd, fromCache: true },
      isStale: false,
      envelope: null,
      creditsConsumedOnRead: 0,
    });

    const response = await getMangoolsCachedIntelligenceTool.handler(
      {
        projectId: "proj_sam_1",
        intelligenceType: "kd_serp",
        target: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        limit: 10,
      },
      toolExtra,
    );

    expect(mocks.fetchSpy).not.toHaveBeenCalled();
    const structured = response.structuredContent as Record<string, unknown>;
    expect(structured.estimatedKd).toBeNull();
    expect(structured.activationAllowed).toBe(false);
    expect(structured.calibrationStatus).toBe("calibration_blocked");

    const observed = structured.observedMetrics as Record<string, unknown>;
    expect(observed.organicResultCount).toBe(10);
    expect(observed.verifiedUrlLevelAuthorityCount).toBeGreaterThan(0);
    expect(observed.serpFeatures).toEqual(["people_also_ask"]);
    expect(observed.searchIntent).toBe("commercial");
    expect(Array.isArray(observed.authorityRows)).toBe(true);

    const inferred = structured.inferredOpportunities as Record<
      string,
      unknown
    >;
    expect(Array.isArray(inferred.weakerPages)).toBe(true);
    // Neutral framing: never claim easy outranking from low authority.
    expect(String(inferred.note)).toContain(
      "do not by themselves prove a page is easy to outrank",
    );
    const responseText = String(
      (response.content?.[0] as { text?: string } | undefined)?.text ?? "",
    );
    expect(responseText).toContain(
      "low authority metrics never prove a page is easy to outrank",
    );
    // Weak-page evidence stays backward-compatible at the top level too.
    expect(Array.isArray(structured.weakerPages)).toBe(true);
  });

  it("falls back to Mode C serp_competition_only from cached Serper SERP with 0 fabricated KD", async () => {
    vi.spyOn(MangoolsCacheService, "getKdResult").mockResolvedValue({
      data: null,
      isStale: false,
      envelope: null,
      creditsConsumedOnRead: 0,
    });

    mocks.seoCacheGet.mockResolvedValueOnce({
      data: [
        {
          rank_group: 1,
          rank_absolute: 1,
          title: "شركة عشب صناعي في السعودية",
          url: "https://grass-sa.example.com/",
          domain: "grass-sa.example.com",
          description: "أفضل عشب صناعي",
        },
        {
          rank_group: 2,
          rank_absolute: 2,
          title: "ملاعب نجيل صناعي",
          url: "https://turf-sa.example.com/courts",
          domain: "turf-sa.example.com",
          description: "تركيب ملاعب",
        },
      ],
      fetchedAt: "2026-11-26T00:00:00Z",
    });

    const response = await getMangoolsCachedIntelligenceTool.handler(
      {
        projectId: "proj_sam_1",
        intelligenceType: "kd_serp",
        target: "عشب صناعي",
        locationCode: 2682,
        languageCode: "ar",
        platform: "desktop",
        limit: 10,
      },
      toolExtra,
    );

    expect(mocks.fetchSpy).not.toHaveBeenCalled();
    const structured = response.structuredContent as Record<string, unknown>;
    expect(structured.cached).toBe(true);
    expect(structured.creditsConsumed).toBe(0);
    expect(structured.kdMode).toBe("serp_competition_only");
    expect(structured.kdSource).toBeNull();
    expect(structured.calibrationStatus).toBe("calibration_blocked");
    expect(
      (structured.competitionAssessment as Record<string, unknown>)
        ?.numericKdGenerated,
    ).toBe(false);
    expect(structured.weakerPages).toEqual([]);
    expect(structured.estimatedKd).toBeNull();
    expect(structured.activationAllowed).toBe(false);
    // Root URL on rank 1 surfaces in observed metrics; search intent and
    // serpFeatures are unavailable in this cache and stay null (never built).
    const observedModeC = structured.observedMetrics as Record<string, unknown>;
    expect(observedModeC.rootUrlCount).toBeGreaterThan(0);
    expect(observedModeC.serpFeatures).toBeNull();
    expect(observedModeC.searchIntent).toBeNull();
  });

  it("surfaces root URL, missing URL counts, and neutral weak-page scope labels for a Stage A-analog cached SERP", async () => {
    vi.spyOn(MangoolsCacheService, "getKdResult").mockResolvedValue({
      data: null,
      isStale: false,
      envelope: null,
      creditsConsumedOnRead: 0,
    });

    mocks.seoCacheGet.mockResolvedValueOnce({
      data: [
        {
          rank_group: 1,
          rank_absolute: 1,
          title: "Marketplace root",
          url: "https://www.amazon.eg/",
          domain: "www.amazon.eg",
          description: "Marketplace entry",
        },
        {
          rank_group: 2,
          rank_absolute: 2,
          title: "Marketplace root repeated",
          url: "https://www.amazon.eg/",
          domain: "www.amazon.eg",
          description: "Marketplace entry repeated",
        },
        {
          rank_group: 3,
          rank_absolute: 3,
          title: "Rank 3 with no URL",
          url: "",
          domain: "instagram.com",
          description: "Missing URL row",
        },
        {
          rank_group: 4,
          rank_absolute: 4,
          title: "Specific product page",
          url: "https://www.niche-shop.eg/organic-turf-20mm",
          domain: "www.niche-shop.eg",
          description: "Specific page entry",
          backlinks_info: { backlinks: 12, referring_domains: 4 },
        },
      ],
      fetchedAt: "2026-11-26T00:00:00Z",
    });

    const response = await getMangoolsCachedIntelligenceTool.handler(
      {
        projectId: "proj_sam_1",
        intelligenceType: "kd_serp",
        target: "عشب صناعي",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        limit: 10,
      },
      toolExtra,
    );

    expect(mocks.fetchSpy).not.toHaveBeenCalled();
    const structured = response.structuredContent as Record<string, unknown>;
    expect(structured.kdMode).toBe("serp_competition_only");
    const observed = structured.observedMetrics as Record<string, unknown>;
    expect(observed.rootUrlCount).toBe(1);
    expect(observed.missingUrlCount).toBe(1);
    expect(observed.specificPageUrlCount).toBe(1);
    // Only the specific page (with observed RefDomains) is verified URL-level;
    // the authority-metric-less marketplace root is uncertain-scope, not
    // verified page authority.
    expect(observed.verifiedUrlLevelAuthorityCount).toBe(1);
    expect(observed.domainOrUncertainScopeAuthorityCount).toBe(0);
    // Missing/invalid URL evidence is surfaced in the response text.
    const responseText = String(
      (response.content?.[0] as { text?: string } | undefined)?.text ?? "",
    );
    expect(responseText).toContain("URL evidence scope");
    expect(responseText).toContain("never prove a page is easy to outrank");
    expect(structured.estimatedKd).toBeNull();
    expect(structured.activationAllowed).toBe(false);
  });
});
