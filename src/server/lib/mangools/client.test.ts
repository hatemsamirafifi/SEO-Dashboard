import { describe, expect, it, vi } from "vitest";
import { MangoolsClient } from "./client";
import { mangoolsKdCalculationResultSchema } from "./schemas";
import {
  MangoolsAuthError,
  MangoolsQuotaError,
  MangoolsRateLimitError,
  MangoolsUnsupportedMarketError,
  sanitizeMangoolsLog,
} from "./errors";
import {
  NULL_KD_FIXTURE,
  PHASE2C_COMPLETE_AUTHORITY_METRICS_FIXTURE,
  PHASE2C_MISSING_AND_HOST_ROOT_URLS_FIXTURE,
  PHASE2C_MISSING_METADATA_FIXTURE,
  PHASE2C_NESTED_METADATA_FIXTURE,
  PHASE2C_NON_ORGANIC_ITEMS_FIXTURE,
  PHASE2C_NULL_METADATA_FIXTURE,
  PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
  PHASE2C_TOP_LEVEL_NULL_OVERRIDE_FIXTURE,
  PHASE2C_TOP_LEVEL_OVERRIDE_FIXTURE,
  PHASE2C_UNKNOWN_SHAPE_METADATA_FIXTURE,
  SAUDI_DESKTOP_FIXTURE,
  SAUDI_MOBILE_FIXTURE,
  UNAUTHENTICATED_MANGOOLS_LIMITS_FIXTURE,
  VERIFIED_EGYPT_DESKTOP_FIXTURE,
  VERIFIED_MANGOOLS_LIMITS_FIXTURE,
  ZERO_KD_FIXTURE,
} from "./fixtures/mangools-serp-fixture";

describe("MangoolsClient", () => {
  const apiKey = "test-mangools-token-12345";

  it("extracts KD = 18 for the verified Egypt keyword from serp.rank", async () => {
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(init?.headers).toEqual(
        expect.objectContaining({ "x-access-token": apiKey }),
      );
      expect(url).toContain(
        "kw=%D8%A5%D9%86%D8%B4%D8%A7%D8%A1+%D9%85%D9%84%D8%A7%D8%B9%D8%A8+%D8%B5%D9%86%D8%A7%D8%B9%D9%8A%D8%A9",
      );
      expect(url).toContain("location_id=2818");
      expect(url).toContain("language_id=1019");
      expect(url).toContain("platform_id=1");

      return new Response(JSON.stringify(VERIFIED_EGYPT_DESKTOP_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const result = await client.getSerpDifficulty({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
    });

    expect(result.keyword).toBe("إنشاء ملاعب صناعية");
    expect(result.keywordDifficulty).toBe(18); // Verified live result: 18/100
    expect(result.source).toBe("mangools");
    expect(result.status).toBe("available");
    expect(result.rankUpdatedAt).toBe(1795470925);
    expect(result.updatedAt).toBe(new Date(1795470925 * 1000).toISOString());
    expect(result.locationCode).toBe(2818);
    expect(result.platform).toBe("desktop");
    expect(result.competitorMetrics).toHaveLength(10);

    const firstCompetitor = result.competitorMetrics[0];
    expect(firstCompetitor.rank).toBe(1);
    expect(firstCompetitor.da).toBe(32);
    expect(firstCompetitor.pa).toBe(24);
    expect(firstCompetitor.lps).toBe(26);
    expect(firstCompetitor.ev).toBe(145);
  });

  it("preserves numeric zero as a valid KD score", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify(ZERO_KD_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const result = await client.getSerpDifficulty({
      keyword: "ملاعب نجيل سهلة المنافسة",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
    });

    // Explicit requirement: Preserve numeric zero as valid! (Not null or unavailable)
    expect(result.keywordDifficulty).toBe(0);
    expect(result.status).toBe("available");
  });

  it("preserves null when the provider has no score", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify(NULL_KD_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const result = await client.getSerpDifficulty({
      keyword: "كلمة بدون صعوبة",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
    });

    // Explicit requirement: Preserve null when provider has no score
    expect(result.keywordDifficulty).toBeNull();
    expect(result.status).toBe("unavailable");
  });

  it("supports Saudi Arabia with separate desktop and mobile isolation", async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes("platform_id=1")) {
        return new Response(JSON.stringify(SAUDI_DESKTOP_FIXTURE), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(SAUDI_MOBILE_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const desktopResult = await client.getSerpDifficulty({
      keyword: "إنشاء ملاعب بادل الرياض",
      locationCode: 2682,
      languageCode: "ar",
      platform: "desktop",
    });
    expect(desktopResult.keywordDifficulty).toBe(24);
    expect(desktopResult.platform).toBe("desktop");
    expect(desktopResult.locationCode).toBe(2682);

    const mobileResult = await client.getSerpDifficulty({
      keyword: "إنشاء ملاعب بادل الرياض",
      locationCode: 2682,
      languageCode: "ar",
      platform: "mobile",
    });
    expect(mobileResult.keywordDifficulty).toBe(28);
    expect(mobileResult.platform).toBe("mobile");
  });

  it("rejects unsupported locations and non-Arabic languages", async () => {
    const client = new MangoolsClient({ apiKey });

    await expect(
      client.getSerpDifficulty({
        keyword: "test",
        locationCode: 2840, // US
        languageCode: "en",
      }),
    ).rejects.toThrow(MangoolsUnsupportedMarketError);

    await expect(
      client.getSerpDifficulty({
        keyword: "test",
        locationCode: 2818,
        languageCode: "en", // Non-Arabic
      }),
    ).rejects.toThrow(MangoolsUnsupportedMarketError);
  });

  it("checks limits endpoint and detects remaining welcome quota", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify(VERIFIED_MANGOOLS_LIMITS_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const limits = await client.getLimits();

    expect(limits.authenticated).toBe(true);
    expect(limits.serpsRemaining).toBe(99); // Verified 99 lookups remaining
    expect(limits.serpsLimit).toBe(100);
  });

  it("does not assume HTTP 200 from limits endpoint proves authentication", async () => {
    // When API key is unauthenticated, Mangools returns HTTP 200 with all 0s
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify(UNAUTHENTICATED_MANGOOLS_LIMITS_FIXTURE),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });

    const client = new MangoolsClient({
      apiKey: "invalid-key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const limits = await client.getLimits();

    expect(limits.authenticated).toBe(false);
    expect(limits.serpsRemaining).toBe(0);
  });

  it("handles HTTP 429 without automatic retries", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ type: "RateLimit", message: "Too many requests" }),
        {
          status: 429,
          headers: { "Content-Type": "application/json", "retry-after": "15" },
        },
      );
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(
      client.getSerpDifficulty({
        keyword: "اختبار",
        locationCode: 2818,
      }),
    ).rejects.toThrow(MangoolsRateLimitError);

    // Explicit requirement: NO automatic retries! Called exactly once.
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("identifies HTTP 429 CreditLimit as quota error", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          type: "CreditLimit",
          message: "Lookups pool exhausted",
        }),
        { status: 429, headers: { "Content-Type": "application/json" } },
      );
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(
      client.getSerpDifficulty({
        keyword: "اختبار",
        locationCode: 2818,
      }),
    ).rejects.toThrow(MangoolsQuotaError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("identifies HTTP 401 as authentication error", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response("Unauthorized", { status: 401 });
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(
      client.getSerpDifficulty({
        keyword: "اختبار",
        locationCode: 2818,
      }),
    ).rejects.toThrow(MangoolsAuthError);
  });

  it("sanitizes logs and sensitive credentials", () => {
    const sample = "Error at x-access-token:secret12345 in apiKey=secret987";
    const sanitized = sanitizeMangoolsLog(sample);
    expect(sanitized).not.toContain("secret12345");
    expect(sanitized).not.toContain("secret987");
    expect(sanitized).toContain("[REDACTED]");
  });

  it("fetches and parses LinkMiner backlinks and referring domains", async () => {
    const { VERIFIED_LINKMINER_LINKS_FIXTURE } =
      await import("./fixtures/mangools-serp-fixture");
    const mockFetch = vi.fn(async (url: string) => {
      expect(url).toContain("/linkminer/links");
      expect(url).toContain("url=example-sports-eg.com");
      expect(url).toContain("page=0");
      return new Response(JSON.stringify(VERIFIED_LINKMINER_LINKS_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const result = await client.getLinkMinerLinks({
      target: "example-sports-eg.com",
      scope: "domain",
      limit: 50,
    });

    expect(result.target).toBe("example-sports-eg.com");
    expect(result.totalBacklinks).toBe(42);
    expect(result.referringDomains).toBe(18);
    expect(result.citationFlow).toBe(25);
    expect(result.trustFlow).toBe(20);
    expect(result.links).toHaveLength(3);
    expect(result.links[0].anchor).toBe("شركة إنشاء ملاعب رياضية");
    expect(result.links[0].nofollow).toBe(false);
  });

  it("fetches and parses SiteProfiler domain overview and top content", async () => {
    const { VERIFIED_SITEPROFILER_OVERVIEW_FIXTURE } =
      await import("./fixtures/mangools-serp-fixture");
    const mockFetch = vi.fn(async (url: string) => {
      expect(url).toContain("/siteprofiler/overview");
      expect(url).toContain("url=example-sports-eg.com");
      return new Response(
        JSON.stringify(VERIFIED_SITEPROFILER_OVERVIEW_FIXTURE),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const result = await client.getSiteProfilerOverview({
      domain: "example-sports-eg.com",
    });

    expect(result.domain).toBe("example-sports-eg.com");
    expect(result.da).toBe(32);
    expect(result.pa).toBe(24);
    expect(result.citationFlow).toBe(25);
    expect(result.trustFlow).toBe(20);
    expect(result.backlinksCount).toBe(42);
    expect(result.referringDomainsCount).toBe(18);
    expect(result.topContent).toHaveLength(2);
    expect(result.competitors).toHaveLength(2);
  });

  it("fetches and parses Competitor Keywords", async () => {
    const { VERIFIED_COMPETITOR_KEYWORDS_FIXTURE } =
      await import("./fixtures/mangools-serp-fixture");
    const mockFetch = vi.fn(async (url: string) => {
      expect(url).toContain("/kwfinder/competitor-keywords");
      expect(url).toContain("url=turf-egypt.com");
      expect(url).toContain("location_id=2818");
      return new Response(
        JSON.stringify(VERIFIED_COMPETITOR_KEYWORDS_FIXTURE),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const result = await client.getCompetitorKeywords({
      domain: "turf-egypt.com",
      locationCode: 2818,
      languageCode: "ar",
    });

    expect(result.domain).toBe("turf-egypt.com");
    expect(result.keywords).toHaveLength(3);
    expect(result.keywords[0].keyword).toBe(
      "تكلفة إنشاء ملعب خماسي نجيل صناعي",
    );
    expect(result.keywords[0].searchVolume).toBe(1200);
    expect(result.keywords[0].keywordDifficulty).toBe(22);
    expect(result.keywords[0].position).toBe(2);
  });

  it("executes and parses Keyword Gap analysis", async () => {
    const { VERIFIED_KEYWORD_GAP_FIXTURE } =
      await import("./fixtures/mangools-serp-fixture");
    const mockFetch = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toContain("/kwfinder/gap-analysis");
      expect(init?.method).toBe("POST");
      const body = JSON.parse(init?.body as string);
      expect(body.domain).toBe("example-sports-eg.com");
      expect(body.competitors).toEqual([
        "turf-egypt.com",
        "sports-flooring.eg",
      ]);
      return new Response(JSON.stringify(VERIFIED_KEYWORD_GAP_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey,
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    const result = await client.getGapAnalysis({
      targetDomain: "example-sports-eg.com",
      competitorDomains: ["turf-egypt.com", "sports-flooring.eg"],
      locationCode: 2818,
      languageCode: "ar",
    });

    expect(result.targetDomain).toBe("example-sports-eg.com");
    expect(result.competitorDomains).toHaveLength(2);
    expect(result.keywords).toHaveLength(3);
    expect(result.keywords[0].targetPosition).toBeNull(); // Gap opportunity!
    expect(result.keywords[0].opportunityScore).toBe(85);
  });

  it("verifies authentication via GET /kwfinder/requests and parses official OpenAPI limits/SERP/LinkMiner/SiteProfiler/Gap contracts", async () => {
    const {
      OPENAPI_LIMITS_FREE_FIXTURE,
      OPENAPI_SERP_FIXTURE,
      OPENAPI_LINKMINER_FIXTURE,
      OPENAPI_SITEPROFILER_OVERVIEW_FIXTURE,
      OPENAPI_COMPETITOR_KEYWORDS_FIXTURE,
      OPENAPI_GAP_ANALYSIS_FIXTURE,
    } = await import("./fixtures/mangools-serp-fixture");
    const { getMangoolsDifficultyLabel } = await import("./difficulty");

    // 1. Auth check rejects HTTP 401 even if limits endpoint returns 200
    const badClient = new MangoolsClient({
      apiKey: "bad-key",
      fetchFn: vi.fn(async (url: string) => {
        if (url.includes("/kwfinder/requests")) {
          return new Response("Unauthorized", { status: 401 });
        }
        return new Response(JSON.stringify(OPENAPI_LIMITS_FREE_FIXTURE), {
          status: 200,
        });
      }) as unknown as typeof fetch,
    });
    await expect(badClient.verifyAuthAndGetLimits()).rejects.toThrow(
      MangoolsAuthError,
    );

    // 2. Official OpenAPI limits + separate welcome vs daily pools
    const goodClient = new MangoolsClient({
      apiKey,
      fetchFn: vi.fn(async (url: string) => {
        if (url.includes("/kwfinder/requests"))
          return new Response(JSON.stringify([]), { status: 200 });
        if (url.includes("/kwfinder/limits"))
          return new Response(JSON.stringify(OPENAPI_LIMITS_FREE_FIXTURE), {
            status: 200,
          });
        if (url.includes("/kwfinder/serps"))
          return new Response(JSON.stringify(OPENAPI_SERP_FIXTURE), {
            status: 200,
          });
        if (url.includes("/linkminer/links"))
          return new Response(JSON.stringify(OPENAPI_LINKMINER_FIXTURE), {
            status: 200,
          });
        if (url.includes("/siteprofiler/overview"))
          return new Response(
            JSON.stringify(OPENAPI_SITEPROFILER_OVERVIEW_FIXTURE),
            { status: 200 },
          );
        if (url.includes("/kwfinder/competitor-keywords"))
          return new Response(
            JSON.stringify(OPENAPI_COMPETITOR_KEYWORDS_FIXTURE),
            { status: 200 },
          );
        if (url.includes("/kwfinder/gap-analysis"))
          return new Response(JSON.stringify(OPENAPI_GAP_ANALYSIS_FIXTURE), {
            status: 200,
          });
        return new Response(JSON.stringify({}), { status: 200 });
      }) as unknown as typeof fetch,
    });

    const limits = await goodClient.verifyAuthAndGetLimits();
    expect(limits.pools.serps.welcomeRemaining).toBe(99);
    expect(limits.pools.serps.dailyRemaining).toBe(5);
    expect(limits.pools.serps.remaining).toBe(104);
    expect(limits.pools.links.remaining).toBe(2000);
    expect(limits.pools.sites.remaining).toBe(5);

    const serp = await goodClient.getSerpDifficulty({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
    });
    expect(serp.keywordDifficulty).toBe(18);
    expect(serp.difficultyLabel).toBe("Still Easy");
    expect(serp.updatedAt).toBe("2026-11-23T21:55:25.000Z");
    expect(serp.competitorMetrics[0].da).toBe(32);
    expect(serp.competitorMetrics[0].lps).toBe(26);

    expect(getMangoolsDifficultyLabel(0)).toBe("Easy");
    expect(getMangoolsDifficultyLabel(14)).toBe("Easy");
    expect(getMangoolsDifficultyLabel(15)).toBe("Still Easy");
    expect(getMangoolsDifficultyLabel(45)).toBe("Possible");
    expect(getMangoolsDifficultyLabel(65)).toBe("Hard");
    expect(getMangoolsDifficultyLabel(80)).toBe("Very Hard");
    expect(getMangoolsDifficultyLabel(95)).toBe("Don't do it");

    const lm = await goodClient.getLinkMinerLinks({
      target: "example-sports-eg.com",
      limit: 10,
    });
    expect(lm.totalBacklinks).toBe(804);
    expect(lm.rawReturnedRows).toBe(1);
    expect(lm.links[0].cf).toBe(34);

    const sp = await goodClient.getSiteProfilerOverview({
      domain: "example-sports-eg.com",
    });
    expect(sp.da).toBe(32);
    expect(sp.estimatedMonthlyVisits).toBe(3400);

    const ck = await goodClient.getCompetitorKeywords({
      domain: "turf-egypt.com",
      locationCode: 2818,
    });
    expect(ck.keywords[0].keywordDifficulty).toBe(22);

    const gap = await goodClient.getGapAnalysis({
      targetDomain: "example-sports-eg.com",
      competitorDomains: ["turf-egypt.com"],
      locationCode: 2818,
    });
    expect(gap.keywords[0].competitorPositions["turf-egypt.com"]).toBe(1);
  });
});

describe("MangoolsClient SERP metadata resolution (Phase 2C synthetic fixtures)", () => {
  const client = new MangoolsClient({ apiKey: "test-phase2c-token" });

  it("parses Stage A top-level metadata (rkID, features, intent, content types, kwOpps, totalResults=0)", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
      "التسوق الإلكتروني العربي",
      2818,
      "ar",
      "desktop",
    );

    expect(parsed.rkId).toBe("rk_phase2c_toplevel_01");
    // Valid numeric zero totalResults must survive as 0 (present), never null.
    expect(parsed.totalResults).toBe(0);
    expect(parsed.serpFeatures).toEqual([
      "featured_snippet",
      "people_also_ask",
    ]);
    expect(parsed.serpFeaturesImpact).toBe(12.5);
    expect(parsed.searchIntent).toBe("commercial investigation");
    expect(parsed.contentTypes).toEqual(["blog_post", "product_page"]);
    expect(parsed.kwOpps).toEqual([
      { keyword: "أفضل متجر إلكتروني عربي", volume: 120 },
      { keyword: "متجر إلكتروني متكامل", volume: 80 },
    ]);
    expect(parsed.serpMetadataStatus).toEqual({
      searchIntent: "present",
      serpFeatures: "present",
      serpFeaturesImpact: "present",
      contentTypes: "present",
      kwOpps: "present",
      totalResults: "present",
    });
    expect(parsed.keywordDifficulty).toBe(34);

    // Normalized result (incl. rkId + serpMetadataStatus) satisfies the shared schema.
    expect(() => mangoolsKdCalculationResultSchema.parse(parsed)).not.toThrow();
  });

  it("parses legacy nested serp.* metadata and lets nested totalResults beat the numeric results count", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_NESTED_METADATA_FIXTURE,
      "شراء عشب صناعي",
      2818,
      "ar",
      "desktop",
    );

    // Nested `serp.totalResults` (precedence level 3) wins over numeric `serp.results` (level 4).
    expect(parsed.totalResults).toBe(250000);
    expect(parsed.serpFeatures).toEqual(["images"]);
    expect(parsed.serpFeaturesImpact).toEqual({ images: 8.5 });
    expect(parsed.searchIntent).toBe("transactional");
    expect(parsed.contentTypes).toEqual(["category_page", "product_page"]);
    expect(parsed.kwOpps).toEqual([
      { keyword: "عشب صناعي للملعب", volume: 55 },
    ]);
    expect(parsed.rkId).toBeUndefined(); // rkID absent entirely
    expect(parsed.serpMetadataStatus?.totalResults).toBe("present");
    expect(parsed.serpMetadataStatus?.serpFeatures).toBe("present");
  });

  it("resolves conflicting metadata deterministically: top-level camelCase beats snake twins and nested values", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_TOP_LEVEL_OVERRIDE_FIXTURE,
      "أدوات البستنة المنزلية",
      2818,
      "ar",
      "desktop",
    );

    // Top-level camelCase values win everywhere.
    expect(parsed.searchIntent).toBe("informational");
    expect(parsed.serpFeatures).toEqual(["local_pack"]);
    expect(parsed.serpFeaturesImpact).toEqual({ local_pack: 5 });
    expect(parsed.contentTypes).toEqual(["video"]);
    expect(parsed.kwOpps).toEqual([
      { keyword: "top-level opportunity", volume: 10 },
    ]);
    expect(parsed.totalResults).toBe(777000);
    expect(parsed.rkId).toBe("rk_phase2c_conflict_03");

    // Snake twins and nested values must all lose.
    expect(parsed.searchIntent).not.toBe("navigational");
    expect(parsed.searchIntent).not.toBe("transactional");
    expect(parsed.totalResults).not.toBe(888000);
    expect(parsed.totalResults).not.toBe(999000);
    expect(parsed.serpFeatures).not.toContain("discussions");
    expect(parsed.serpMetadataStatus).toEqual({
      searchIntent: "present",
      serpFeatures: "present",
      serpFeaturesImpact: "present",
      contentTypes: "present",
      kwOpps: "present",
      totalResults: "present",
    });
  });

  it("honors top-level explicit null as the winner over nested non-null metadata", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_TOP_LEVEL_NULL_OVERRIDE_FIXTURE,
      "متاجر السجاد العربي",
      2818,
      "ar",
      "desktop",
    );

    expect(parsed.searchIntent).toBeNull();
    expect(parsed.serpFeatures).toBeNull();
    expect(parsed.serpFeaturesImpact).toBeNull();
    expect(parsed.contentTypes).toBeNull();
    expect(parsed.kwOpps).toBeNull();
    expect(parsed.totalResults).toBeNull(); // NOT the nested 640000
    expect(parsed.rkId).toBe("rk_phase2c_conflict_04");
    expect(parsed.serpMetadataStatus).toEqual({
      searchIntent: "null",
      serpFeatures: "null",
      serpFeaturesImpact: "null",
      contentTypes: "null",
      kwOpps: "null",
      totalResults: "null",
    });
  });

  it("keeps explicitly null top-level metadata null (no nested counterpart) and rkId(null) null", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_NULL_METADATA_FIXTURE,
      "مقارنة أدوات البستنة",
      2818,
      "ar",
      "desktop",
    );

    expect(parsed.searchIntent).toBeNull();
    expect(parsed.serpFeatures).toBeNull();
    expect(parsed.serpFeaturesImpact).toBeNull();
    expect(parsed.contentTypes).toBeNull();
    expect(parsed.kwOpps).toBeNull();
    expect(parsed.totalResults).toBeNull();
    // Explicit `rkID: null` decodes to rkId null (distinct from absent).
    expect(parsed.rkId).toBeNull();
    expect(parsed.serpMetadataStatus).toEqual({
      searchIntent: "null",
      serpFeatures: "null",
      serpFeaturesImpact: "null",
      contentTypes: "null",
      kwOpps: "null",
      totalResults: "null",
    });
  });

  it("keeps fully absent metadata undefined + 'missing' while totalResults falls back to numeric serp.results", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_MISSING_METADATA_FIXTURE,
      "مجارف حديقة يدوية",
      2818,
      "ar",
      "desktop",
    );

    // Absent keys are undefined (missing), NOT invented nulls/empties.
    expect(parsed.serpFeatures).toBeUndefined();
    expect(parsed.serpFeaturesImpact).toBeUndefined();
    expect(parsed.searchIntent).toBeUndefined();
    expect(parsed.contentTypes).toBeUndefined();
    expect(parsed.kwOpps).toBeUndefined();
    expect(parsed.rkId).toBeUndefined();
    // Legacy numeric `serp.results` count is the documented fallback.
    expect(parsed.totalResults).toBe(42000);

    expect(parsed.serpMetadataStatus).toEqual({
      searchIntent: "missing",
      serpFeatures: "missing",
      serpFeaturesImpact: "missing",
      contentTypes: "missing",
      kwOpps: "missing",
      totalResults: "present",
    });
  });

  it("collapses unknown-shape metadata to null + 'unknown_shape' without coercion", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_UNKNOWN_SHAPE_METADATA_FIXTURE,
      "عقارات تجارية في الرياض",
      2682,
      "ar",
      "desktop",
    );

    expect(parsed.serpFeatures).toBeNull(); // serpFeatures: 42
    expect(parsed.serpFeaturesImpact).toBeNull(); // serpFeaturesImpact: true
    expect(parsed.searchIntent).toBeNull(); // searchIntent: true
    expect(parsed.contentTypes).toBeNull(); // contentTypes: "article"
    expect(parsed.kwOpps).toBeNull(); // kwOpps: 99
    expect(parsed.totalResults).toBeNull(); // totalResults: "many"
    expect(parsed.rkId).toBe("rk_phase2c_unknown_shape_07");
    expect(parsed.serpMetadataStatus).toEqual({
      searchIntent: "unknown_shape",
      serpFeatures: "unknown_shape",
      serpFeaturesImpact: "unknown_shape",
      contentTypes: "unknown_shape",
      kwOpps: "unknown_shape",
      totalResults: "unknown_shape",
    });
  });

  it("separates LOCAL_PACK / PEOPLE_ALSO_ASK / IMAGES blocks from organic rows", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_NON_ORGANIC_ITEMS_FIXTURE,
      "كورفات رياضية",
      2818,
      "ar",
      "desktop",
    );

    // Exactly one organic row keeps its provider position.
    expect(parsed.competitorMetrics).toHaveLength(1);
    expect(parsed.competitorMetrics[0]?.rank).toBe(3);
    expect(parsed.competitorMetrics[0]?.resultType).toBe("ORGANIC");
    expect(parsed.competitorMetrics[0]?.url).toBe(
      "https://shop-alpha.example/running-shoes",
    );

    // All three non-organic blocks land in nonOrganicItems, order preserved.
    expect(parsed.nonOrganicItems).toEqual([
      { rank: 1, type: "LOCAL_PACK", title: "متاجر رياضية بالقاهرة الجديدة" },
      {
        rank: 2,
        type: "PEOPLE_ALSO_ASK",
        title: "ما هي أشهر ماركات الكورفات؟",
      },
      { rank: 4, type: "IMAGES", title: "صور كورفات رياضية" },
    ]);
  });

  it("maps complete Moz + Majestic authority metrics, LPS, CTR and per-metric timestamps", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_COMPLETE_AUTHORITY_METRICS_FIXTURE,
      "تصميم ملاعب تنس",
      2818,
      "ar",
      "desktop",
    );

    expect(parsed.competitorMetrics).toHaveLength(2);

    const first = parsed.competitorMetrics[0];
    expect(first.rank).toBe(1);
    expect(first.da).toBe(42);
    expect(first.pa).toBe(33);
    expect(first.cf).toBe(31);
    expect(first.tf).toBe(27);
    // m.rank.v.r is LPS, strictly distinct from SERP position rank.
    expect(first.lps).toBe(37);
    expect(first.links).toBe(260); // Majestic ExtBackLinks
    expect(first.refDomains).toBe(84); // Majestic RefDomains
    expect(first.refIps).toBe(78); // Majestic RefIPs
    expect(first.fbShares).toBe(23);
    expect(first.ctr).toBe(0.198);
    expect(first.topRank).toBe(1);
    expect(first.metricTimestamps).toEqual({
      mozTs: 1795472000,
      majesticTs: 1795472100,
      rankTs: 1795472200,
      fbTs: 1795472300,
    });

    const second = parsed.competitorMetrics[1];
    expect(second.da).toBe(29);
    expect(second.pa).toBe(22);
    expect(second.cf).toBe(18);
    expect(second.tf).toBe(12);
    expect(second.lps).toBe(30);
    expect(second.links).toBe(97);
    expect(second.refDomains).toBe(31);
    expect(second.refIps).toBe(29);
    expect(second.fbShares).toBe(5);
    expect(second.metricTimestamps).toEqual({
      mozTs: 1795472010,
      majesticTs: 1795472110,
      rankTs: 1795472210,
      fbTs: 1795472310,
    });
  });

  it("degrades gracefully on missing URLs and repeated host-root URLs", () => {
    const parsed = client.parseSerpResponse(
      PHASE2C_MISSING_AND_HOST_ROOT_URLS_FIXTURE,
      "مستلزمات البستنة",
      2818,
      "ar",
      "desktop",
    );

    expect(parsed.competitorMetrics).toHaveLength(4);

    // Repeated host-root URLs are both retained verbatim.
    const first = parsed.competitorMetrics[0];
    const second = parsed.competitorMetrics[1];
    expect(first.url).toBe("https://shop-alpha.example/");
    expect(second.url).toBe("https://shop-alpha.example/");
    expect(first.rank).toBe(1);
    expect(second.rank).toBe(2);

    // Missing URL collapses to "" while preserving title & provider domain.
    const third = parsed.competitorMetrics[2];
    expect(third.url).toBe("");
    expect(third.domain).toBe("market-beta.example");
    expect(third.title).toBe("دليل البستنة المنزلية بدون رابط");

    // Non-root URL remains intact for contrast.
    const fourth = parsed.competitorMetrics[3];
    expect(fourth.url).toBe("https://market-beta.example/gardening-guide");
    expect(fourth.domain).toBe("market-beta.example");
  });
});
