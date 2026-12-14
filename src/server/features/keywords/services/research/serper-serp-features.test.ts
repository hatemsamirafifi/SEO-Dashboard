import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cacheState = vi.hoisted(() => ({
  items: null as unknown[] | null,
}));

const flagState = vi.hoisted(() => ({
  relatedSearchesDiscovery: true,
  peopleAlsoAskDiscovery: true,
}));

vi.mock("@/server/lib/seo-data/cache-service", () => ({
  SeoCacheService: {
    get: vi.fn(async () =>
      cacheState.items === null
        ? null
        : { data: cacheState.items, key: "seo:serp:test" },
    ),
  },
}));

vi.mock(
  "@/server/features/settings/services/SerpProviderSettingsService",
  () => ({
    resolveEffectiveSerpProviderConfig: vi.fn(async () => ({
      provider: "serper",
      enabled: true,
      circuitBreakerEnabled: true,
      maxRetries: 0,
      configured: true,
      apiKey: "test-serper-key",
      source: "organization",
      priority: 2,
      featureFlags: {
        googleSearch: true,
        autocompleteDiscovery: false,
        relatedSearchesDiscovery: flagState.relatedSearchesDiscovery,
        peopleAlsoAskDiscovery: flagState.peopleAlsoAskDiscovery,
      },
      creditSettings: {
        dailyLimit: 50,
        monthlyLimit: 500,
        maxRequestsPerAction: 1,
        cacheTtlSeconds: 86400,
      },
    })),
  }),
);

import {
  extractCachedSerpFeaturesForSeed,
  normalizeSerperSearchFeaturesPayload,
} from "./serper-serp-features";

const baseInput = {
  organizationId: "org_test",
  projectId: "proj_test",
  keyword: "إنشاء ملاعب صناعية",
  locationCode: 2818,
  languageCode: "ar",
};

const fetchSpy = vi.fn();

beforeEach(() => {
  cacheState.items = null;
  flagState.relatedSearchesDiscovery = true;
  flagState.peopleAlsoAskDiscovery = true;
  fetchSpy.mockClear();
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extractCachedSerpFeaturesForSeed", () => {
  it("extracts Related Searches and People Also Ask together at 0 credits", async () => {
    cacheState.items = [
      {
        type: "related_searches",
        title: "شركة إنشاء ملاعب نجيل صناعي",
        _provider: "serper",
        _fetchedAt: "2026-11-26T12:00:00.000Z",
      },
      {
        type: "people_also_ask",
        title: "كم تكلفة إنشاء ملعب كرة قدم؟",
        url: "https://example.com/cost",
        _provider: "serper",
        _fetchedAt: "2026-11-26T12:00:00.000Z",
      },
    ];

    const result = await extractCachedSerpFeaturesForSeed(baseInput);

    expect(result.hasCachedSerp).toBe(true);
    expect(result.relatedSearchesStatus).toBe("available");
    expect(result.peopleAlsoAskStatus).toBe("available");
    expect(result.relatedSearches.map((item) => item.keyword)).toEqual([
      "شركة إنشاء ملاعب نجيل صناعي",
    ]);
    expect(result.peopleAlsoAsk).toHaveLength(1);
    expect(result.peopleAlsoAsk[0]?.question).toBe(
      "كم تكلفة إنشاء ملعب كرة قدم؟",
    );
    expect(result.peopleAlsoAsk[0]?.url).toBe("https://example.com/cost");
    expect(result.sourceProvider).toBe("serper");
    expect(result.observedAt).toBe("2026-11-26T12:00:00.000Z");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("extracts Related Searches only and reports an empty cached PAA list", async () => {
    cacheState.items = [
      { type: "related_searches", title: "artificial grass installation" },
      { type: "organic", title: "A regular organic result" },
    ];

    const result = await extractCachedSerpFeaturesForSeed(baseInput);

    expect(result.relatedSearchesStatus).toBe("available");
    expect(result.peopleAlsoAskStatus).toBe("empty_in_cached_serp");
    expect(result.relatedSearches.map((item) => item.keyword)).toEqual([
      "artificial grass installation",
    ]);
    expect(result.peopleAlsoAsk).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("extracts People Also Ask only and reports an empty cached related-searches list", async () => {
    cacheState.items = [
      {
        type: "people_also_ask",
        title: "ما أفضل نوع نجيل صناعي؟",
        url: "https://example.com/best",
      },
    ];

    const result = await extractCachedSerpFeaturesForSeed(baseInput);

    expect(result.relatedSearchesStatus).toBe("empty_in_cached_serp");
    expect(result.peopleAlsoAskStatus).toBe("available");
    expect(result.relatedSearches).toEqual([]);
    expect(result.peopleAlsoAsk).toHaveLength(1);
    expect(result.peopleAlsoAsk[0]?.url).toBe("https://example.com/best");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reports empty_in_cached_serp when the cached SERP has no discovery features", async () => {
    cacheState.items = [
      { type: "organic", title: "A regular organic result" },
      { type: "knowledge_graph", title: "Something else" },
    ];

    const result = await extractCachedSerpFeaturesForSeed(baseInput);

    expect(result.hasCachedSerp).toBe(true);
    expect(result.relatedSearchesStatus).toBe("empty_in_cached_serp");
    expect(result.peopleAlsoAskStatus).toBe("empty_in_cached_serp");
    expect(result.relatedSearches).toEqual([]);
    expect(result.peopleAlsoAsk).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("skips entries with missing feature fields without fabricating content", async () => {
    cacheState.items = [
      { type: "related_searches" },
      { type: "people_also_ask" },
      { type: "people_also_ask", url: "https://example.com/no-question" },
    ];

    const result = await extractCachedSerpFeaturesForSeed(baseInput);

    expect(result.hasCachedSerp).toBe(true);
    expect(result.relatedSearchesStatus).toBe("empty_in_cached_serp");
    expect(result.peopleAlsoAskStatus).toBe("empty_in_cached_serp");
    expect(result.relatedSearches).toEqual([]);
    expect(result.peopleAlsoAsk).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("tolerates malformed entries and keeps the valid ones", async () => {
    cacheState.items = [
      null,
      "not-an-object",
      42,
      { type: "related_searches", title: 42 },
      { type: "people_also_ask", title: { nested: true } },
      { type: "related_searches", title: "   " },
      { type: "related_searches", title: "valid keyword" },
      {
        type: "people_also_ask",
        title: "valid question?",
        url: 123,
      },
    ];

    const result = await extractCachedSerpFeaturesForSeed(baseInput);

    expect(result.hasCachedSerp).toBe(true);
    expect(result.relatedSearchesStatus).toBe("available");
    expect(result.peopleAlsoAskStatus).toBe("available");
    expect(result.relatedSearches.map((item) => item.keyword)).toEqual([
      "valid keyword",
    ]);
    expect(result.peopleAlsoAsk.map((item) => item.question)).toEqual([
      "valid question?",
    ]);
    expect(result.peopleAlsoAsk[0]?.url).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("deduplicates suggestions within each feature, including Arabic and English", async () => {
    cacheState.items = [
      { type: "related_searches", title: "نجيل صناعي" },
      { type: "related_searches", title: "نجيل صناعي" },
      { type: "related_searches", title: "Artificial Grass" },
      { type: "related_searches", title: "artificial grass" },
      { type: "people_also_ask", title: "كم سعر النجيل الصناعي؟" },
      { type: "people_also_ask", title: "كم سعر النجيل الصناعي؟" },
      { type: "people_also_ask", title: "How much does turf cost?" },
      { type: "people_also_ask", title: "how much does turf cost?" },
    ];

    const result = await extractCachedSerpFeaturesForSeed(baseInput);

    expect(result.relatedSearches.map((item) => item.keyword)).toEqual([
      "نجيل صناعي",
      "Artificial Grass",
    ]);
    expect(result.peopleAlsoAsk.map((item) => item.question)).toEqual([
      "كم سعر النجيل الصناعي؟",
      "How much does turf cost?",
    ]);
    expect(result.relatedSearchesStatus).toBe("available");
    expect(result.peopleAlsoAskStatus).toBe("available");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("preserves Arabic content verbatim while normalizing whitespace", async () => {
    cacheState.items = [
      {
        type: "related_searches",
        title: "  تركيب   نجيل صناعي  ",
      },
      {
        type: "people_also_ask",
        title: "  هل النجيل الصناعي   آمن للأطفال؟  ",
      },
    ];

    const result = await extractCachedSerpFeaturesForSeed(baseInput);

    expect(result.relatedSearches[0]?.keyword).toBe("تركيب نجيل صناعي");
    expect(result.peopleAlsoAsk[0]?.question).toBe(
      "هل النجيل الصناعي آمن للأطفال؟",
    );
    expect(result.relatedSearches[0]?.languageCode).toBe("ar");
    expect(result.relatedSearches[0]?.locationCode).toBe(2818);
    expect(result.relatedSearches[0]?.cacheStatus).toBe("hit");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("distinguishes feature_disabled, no_cached_serp, empty_in_cached_serp and available at 0 credits", async () => {
    // feature_disabled: a cached SERP exists, but the flags are off.
    flagState.relatedSearchesDiscovery = false;
    flagState.peopleAlsoAskDiscovery = false;
    cacheState.items = [
      { type: "related_searches", title: "should not leak" },
      { type: "people_also_ask", title: "should not leak either?" },
    ];

    const disabled = await extractCachedSerpFeaturesForSeed(baseInput);
    expect(disabled.hasCachedSerp).toBe(true);
    expect(disabled.relatedSearchesStatus).toBe("feature_disabled");
    expect(disabled.peopleAlsoAskStatus).toBe("feature_disabled");
    expect(disabled.relatedSearches).toEqual([]);
    expect(disabled.peopleAlsoAsk).toEqual([]);

    // no_cached_serp: flags are on, but there is no cached SERP.
    flagState.relatedSearchesDiscovery = true;
    flagState.peopleAlsoAskDiscovery = true;
    cacheState.items = null;

    const missing = await extractCachedSerpFeaturesForSeed(baseInput);
    expect(missing.hasCachedSerp).toBe(false);
    expect(missing.relatedSearchesStatus).toBe("no_cached_serp");
    expect(missing.peopleAlsoAskStatus).toBe("no_cached_serp");
    expect(missing.relatedSearches).toEqual([]);
    expect(missing.peopleAlsoAsk).toEqual([]);

    // empty_in_cached_serp: cached SERP present, no feature entries.
    cacheState.items = [{ type: "organic", title: "organic only" }];

    const empty = await extractCachedSerpFeaturesForSeed(baseInput);
    expect(empty.hasCachedSerp).toBe(true);
    expect(empty.relatedSearchesStatus).toBe("empty_in_cached_serp");
    expect(empty.peopleAlsoAskStatus).toBe("empty_in_cached_serp");

    // available: cached SERP present with feature entries.
    cacheState.items = [
      { type: "related_searches", title: "related keyword" },
      { type: "people_also_ask", title: "what is it?" },
    ];

    const available = await extractCachedSerpFeaturesForSeed(baseInput);
    expect(available.hasCachedSerp).toBe(true);
    expect(available.relatedSearchesStatus).toBe("available");
    expect(available.peopleAlsoAskStatus).toBe("available");

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("honors disabled flags when normalizing a live Serper payload", () => {
    const result = normalizeSerperSearchFeaturesPayload({
      raw: {
        relatedSearches: [{ query: "related" }],
        peopleAlsoAsk: [{ question: "question?", link: "https://example.com" }],
      },
      flags: {
        relatedSearchesDiscovery: false,
        peopleAlsoAskDiscovery: false,
      },
      locationCode: 2818,
      languageCode: "ar",
    });

    expect(result.relatedSearches).toEqual([]);
    expect(result.peopleAlsoAsk).toEqual([]);
  });
});
