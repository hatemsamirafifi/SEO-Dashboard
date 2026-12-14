import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/serverFunctions/keywords", () => ({
  checkMangoolsKdStatus: vi.fn(),
  calculateMangoolsKd: vi.fn(),
  hydrateCachedMangoolsKd: vi.fn(),
  getKeywordMarketMetrics: vi.fn(),
}));
vi.mock("@/serverFunctions/openPageRank", () => ({
  previewOpenPageRankCostFn: vi.fn(),
  enrichSerpOpenPageRankFn: vi.fn(),
  fetchDomainOpenPageRankFn: vi.fn(),
}));
// oxlint-disable-next-line import/first -- mocks must precede module under test
import { KeywordSeedOverview } from "./KeywordSeedOverview";
import { enrichSeedOverviewWithOnDemandKd } from "../hooks/useOnDemandKd";
import type { KeywordResearchControllerState } from "./types";
import type { KeywordResearchRow, SeedOverviewInfo } from "@/types/keywords";
import type { MangoolsKdCalculationResult } from "@/server/lib/mangools/types";

function buildCachedKd(
  keyword: string,
  keywordDifficulty: number | null,
): MangoolsKdCalculationResult {
  return {
    keyword,
    keywordDifficulty,
    source: "mangools",
    status: keywordDifficulty == null ? "unavailable" : "available",
    rankUpdatedAt: 1795470925,
    updatedAt: "2026-11-23T21:55:25.000Z",
    platform: "desktop",
    locationCode: 2818,
    languageCode: "ar",
    fromCache: true,
    stale: false,
    confidence: "observed",
    competitorMetrics: [],
  };
}

function buildSeedRow(
  overrides: Partial<KeywordResearchRow>,
): KeywordResearchRow {
  return {
    keyword: "إنشاء ملاعب صناعية",
    searchVolume: 1200,
    trend: [{ year: 2026, month: 9, searchVolume: 30 }],
    keywordDifficulty: null,
    cpc: 0.85,
    competition: 0.5,
    intent: "commercial",
    ...overrides,
  };
}

function buildSeedOverview(
  overrides: Partial<KeywordResearchRow>,
): SeedOverviewInfo {
  return {
    keyword: "إنشاء ملاعب صناعية",
    exactMatchFound: true,
    metricsStatus: "available",
    row: buildSeedRow(overrides),
    provider: "seranking",
    fromCache: true,
  };
}

function buildController(
  overview: SeedOverviewInfo | null,
): KeywordResearchControllerState {
  return {
    marketMetrics: {
      seedQuery: {
        data: overview,
        isFetching: false,
        isError: false,
        refetch: async () => ({}),
      },
    },
    seedOverview: overview,
    searchedKeyword: "إنشاء ملاعب صناعية",
    lastSearchLocationCode: 2818,
    analyzeSerp: () => {},
    onCalculateKd: () => {},
  } as unknown as KeywordResearchControllerState;
}

function keyOf(keyword: string): string {
  return keyword.trim().normalize("NFC").toLowerCase();
}

describe("KeywordSeedOverview cached KD hydration", () => {
  it("hydrates a missing SE Ranking KD (null) from the cached Mangools snapshot", () => {
    const overview = buildSeedOverview({});
    const map = new Map([
      [keyOf("إنشاء ملاعب صناعية"), buildCachedKd("إنشاء ملاعب صناعية", 18)],
    ]);
    const hydrated = enrichSeedOverviewWithOnDemandKd(overview, map);

    expect(hydrated?.row?.keywordDifficulty).toBe(18);
    expect(hydrated?.row?.mangoolsDifficulty?.difficulty).toBe(18);
    expect(hydrated?.row?.mangoolsDifficulty?.updatedAt).toBe(
      "2026-11-23T21:55:25.000Z",
    );
    expect(hydrated?.row?.difficultySources?.mangools?.isPrimary).toBe(true);
  });

  it("treats numeric 0 as a valid cached Mangools KD", () => {
    const overview = buildSeedOverview({});
    const map = new Map([
      [keyOf("إنشاء ملاعب صناعية"), buildCachedKd("إنشاء ملاعب صناعية", 0)],
    ]);
    const hydrated = enrichSeedOverviewWithOnDemandKd(overview, map);
    expect(hydrated?.row?.keywordDifficulty).toBe(0);

    const html = renderToStaticMarkup(
      <KeywordSeedOverview
        controller={buildController(hydrated ?? overview)}
      />,
    );
    expect(html).toContain("seed-mangools-kd-badge");
    expect(html).toContain(">0</span>");
    expect(html).not.toContain("Calculate KD on-demand");
  });

  it("never overwrites an existing non-null SE Ranking KD, only annotates", () => {
    const overview = buildSeedOverview({ keywordDifficulty: 35 });
    const map = new Map([
      [keyOf("إنشاء ملاعب صناعية"), buildCachedKd("إنشاء ملاعب صناعية", 18)],
    ]);
    const hydrated = enrichSeedOverviewWithOnDemandKd(overview, map);

    expect(hydrated?.row?.keywordDifficulty).toBe(35);
    expect(hydrated?.row?.mangoolsDifficulty?.difficulty).toBe(18);
    expect(hydrated?.row?.difficultySources?.seranking).toBeDefined();
    expect(hydrated?.row?.difficultySources?.mangools?.isPrimary).toBe(false);
  });

  it("marks a cached-but-unavailable KD (null score) and keeps the Calculate action", () => {
    const overview = buildSeedOverview({});
    const map = new Map([
      [keyOf("إنشاء ملاعب صناعية"), buildCachedKd("إنشاء ملاعب صناعية", null)],
    ]);
    const hydrated = enrichSeedOverviewWithOnDemandKd(overview, map);
    expect(hydrated?.row?.keywordDifficulty).toBeNull();
    expect(hydrated?.row?.mangoolsDifficulty?.status).toBe("unavailable");

    const html = renderToStaticMarkup(
      <KeywordSeedOverview
        controller={buildController(hydrated ?? overview)}
      />,
    );
    expect(html).toContain("no difficulty score cached");
    expect(html).toContain("Calculate KD");
  });

  it("renders the Mangools attribution badge and a formatted provider timestamp", () => {
    const overview = buildSeedOverview({});
    const map = new Map([
      [keyOf("إنشاء ملاعب صناعية"), buildCachedKd("إنشاء ملاعب صناعية", 18)],
    ]);
    const hydrated = enrichSeedOverviewWithOnDemandKd(overview, map);
    const html = renderToStaticMarkup(
      <KeywordSeedOverview
        controller={buildController(hydrated ?? overview)}
      />,
    );

    expect(html).toContain("seed-mangools-kd-badge");
    expect(html).toContain("seed-mangools-kd-attribution");
    expect(html).toContain("Mangools");
    expect(html).toContain("observed");
    expect(html).toContain("2026");
    expect(html).not.toContain("Invalid Date");
  });

  it("leaves the overview untouched when nothing is cached for the keyword", () => {
    const overview = buildSeedOverview({});
    const hydrated = enrichSeedOverviewWithOnDemandKd(
      overview,
      new Map([["كلمة-أخرى", buildCachedKd("كلمة أخرى", 42)]]),
    );
    expect(hydrated).toBe(overview);

    const html = renderToStaticMarkup(
      <KeywordSeedOverview controller={buildController(overview)} />,
    );
    expect(html).toContain("Calculate KD");
    expect(html).not.toContain("seed-mangools-kd-badge");
  });

  it("does not re-hydrate an already hydrated overview (idempotent)", () => {
    const map = new Map([
      [keyOf("إنشاء ملاعب صناعية"), buildCachedKd("إنشاء ملاعب صناعية", 18)],
    ]);
    const first = enrichSeedOverviewWithOnDemandKd(buildSeedOverview({}), map);
    const second = enrichSeedOverviewWithOnDemandKd(first, map);
    expect(second).toBe(first);
  });

  it("hydrates cached KGR in Exact Keyword Overview even without SE Ranking seed metrics", async () => {
    const { calculateKgr } = await import("@/shared/kgr");
    const cachedKgr = calculateKgr({
      allintitleCount: 75,
      monthlySearchVolume: 160,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: {
        provider: "brightdata",
        outboundQuery: "allintitle:لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        observedAt: "2026-12-07T15:12:00.000Z",
        confidence: "medium",
        querySemanticsVersion: "v1-unquoted-allintitle",
      },
      volumeProvenance: {
        source: "mangools",
        keyword: "لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        observedAt: "2026-11-28T23:55:16.027Z",
        freshness: "fresh",
      },
      cacheStatus: "stored",
    });

    const controllerWithoutSeed = {
      ...buildController(null),
      searchedKeyword: "لاندسكيب",
      rows: [],
      mergedKgrMap: new Map([[keyOf("لاندسكيب"), cachedKgr]]),
      openCheckKgr: () => {},
    } as unknown as KeywordResearchControllerState;

    const html = renderToStaticMarkup(
      <KeywordSeedOverview controller={controllerWithoutSeed} />,
    );
    expect(html).toContain("0.47");
    expect(html).toContain("Moderate");
    expect(html).toContain("75 allintitle");
    expect(html).toContain("160 monthly volume");
    expect(html).toContain("volume: mangools");
    expect(html).toContain("An uncached lookup uses 100 SE Ranking credits.");
  });
});
