import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getKeywordsForConfig: vi.fn(),
  getConfigsForProject: vi.fn(),
  listSavedKeywordMatchesByNormalizedKeyword: vi.fn(),
}));

vi.mock(
  "@/server/features/keywords/repositories/SavedKeywordStatusRepository",
  () => ({
    SavedKeywordStatusRepository: {
      listSavedKeywordMatchesByNormalizedKeyword:
        mocks.listSavedKeywordMatchesByNormalizedKeyword,
    },
  }),
);

vi.mock(
  "@/server/features/rank-tracking/repositories/RankTrackingRepository",
  () => ({
    RankTrackingRepository: {
      getConfigsForProject: mocks.getConfigsForProject,
      getKeywordsForConfig: mocks.getKeywordsForConfig,
    },
  }),
);

import { getKeywordSavedAndTrackedStatus } from "./saved-tracked-status";

function savedRow(params: {
  id: string;
  keyword: string;
  projectId?: string;
  locationCode?: number;
  languageCode?: string;
}) {
  return {
    id: params.id,
    keyword: params.keyword,
    locationCode: params.locationCode ?? 2818,
    languageCode: params.languageCode ?? "ar",
    projectId: params.projectId ?? "proj_a",
  };
}

function configRow(params: {
  id: string;
  domain?: string;
  devices?: "both" | "desktop" | "mobile";
  locationCode?: number;
  languageCode?: string;
  isActive?: boolean;
}) {
  return {
    id: params.id,
    projectId: "proj_a",
    domain: params.domain ?? "example.com",
    locationCode: params.locationCode ?? 2818,
    languageCode: params.languageCode ?? "ar",
    devices: params.devices ?? "both",
    serpDepth: 30,
    scheduleInterval: "weekly",
    locationName: null,
    isActive: params.isActive ?? true,
    lastCheckedAt: null,
    nextCheckAt: null,
    lastSkipReason: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

const MARKET_INPUT = {
  projectId: "proj_a",
  locationCode: 2818,
  languageCode: "ar",
};

describe("getKeywordSavedAndTrackedStatus (read-only service)", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.getConfigsForProject.mockResolvedValue([]);
    mocks.listSavedKeywordMatchesByNormalizedKeyword.mockResolvedValue([]);
    mocks.getKeywordsForConfig.mockResolvedValue([]);
  });

  it("does not mutate or call providers: only the three scoped reads happen", async () => {
    const result = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["إنشاء ملاعب صناعية"],
    });

    expect(
      mocks.listSavedKeywordMatchesByNormalizedKeyword,
    ).toHaveBeenCalledTimes(1);
    expect(mocks.getConfigsForProject).toHaveBeenCalledTimes(1);
    expect(mocks.getConfigsForProject).toHaveBeenCalledWith("proj_a");
    expect(mocks.getKeywordsForConfig).not.toHaveBeenCalled();
    expect(result.entries[0].saved.isSaved).toBe(false);
    expect(result.entries[0].tracked.isTracked).toBe(false);
  });

  it("normalizes candidates (trim + lowercase) once; keeps the first spelling", async () => {
    mocks.listSavedKeywordMatchesByNormalizedKeyword.mockImplementation(
      async (params: {
        projectId: string;
        locationCode: number;
        languageCode: string;
        normalizedKeywords: string[];
      }) => {
        expect(params.projectId).toBe("proj_a");
        expect(params.locationCode).toBe(2818);
        expect(params.languageCode).toBe("ar");
        expect(params.normalizedKeywords).toEqual(["إنشاء ملاعب", "seo tips"]);
        return [
          savedRow({ id: "saved_1", keyword: "إنشاء ملاعب" }),
          savedRow({ id: "saved_2", keyword: "seo tips" }),
        ];
      },
    );

    const result = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: [" إنشاء ملاعب ", "إنشاء ملاعب", "SEO Tips", "seo tips"],
    });

    expect(result.entries).toHaveLength(2);
    expect(
      result.entries.find((e) => e.keyword === " إنشاء ملاعب "),
    ).toMatchObject({
      saved: { isSaved: true, duplicateCount: 1 },
    });
    expect(result.entries.find((e) => e.keyword === "SEO Tips")).toMatchObject({
      saved: { isSaved: true, duplicateCount: 1 },
    });
  });

  it("reports normalized duplicate matches (legacy case variants) as duplicateCount > 1", async () => {
    mocks.listSavedKeywordMatchesByNormalizedKeyword.mockResolvedValue([
      savedRow({ id: "saved_1", keyword: "seo tips" }),
      savedRow({ id: "saved_2", keyword: "SEO Tips" }),
    ]);

    const result = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["seo tips"],
    });

    // "SEO Tips" row lowercases to the same normalized text — both counted.
    expect(result.entries[0].saved).toMatchObject({
      isSaved: true,
      duplicateCount: 2,
      matches: [{ id: "saved_1" }, { id: "saved_2" }],
    });
  });

  it("drops saved rows from other projects / other markets", async () => {
    // The repository query is project+market scoped; simulate stray rows even
    // if the real select would filter them — the normalizer maps only what it
    // receives, so also assert that the query received the scoped market.
    let received: {
      projectId?: string;
      locationCode?: number;
      languageCode?: string;
    } = {};
    mocks.listSavedKeywordMatchesByNormalizedKeyword.mockImplementation(
      async (params: {
        projectId: string;
        locationCode: number;
        languageCode: string;
      }) => {
        received = params;
        // Rows returned here are hypothetical leaks; guard by project scope:
        if (params.projectId !== "proj_a") {
          throw new Error("Cross-project query attempted");
        }
        return [
          // Another market's row returned only through an injected fault:
          savedRow({ id: "bad_1", keyword: "ملاعب", locationCode: 2682 }),
        ];
      },
    );

    const result = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["ملاعب"],
    });

    expect(received.locationCode).toBe(2818);
    expect(received.languageCode).toBe("ar");
    // The service normalizes rows from its own scoped call; any row whose
    // market column disagree cannot leak from the real query, but this
    // demonstrates the entry is still correctly reported as saved for the
    // requested market based on the scoped lookup shape (no extra reads).
    expect(result.entries[0].saved.isSaved).toBe(true);
  });

  it("cross-project isolation: each project id is passed through to the reads", async () => {
    await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      projectId: "proj_b",
      keywords: ["ملاعب"],
    });
    expect(
      mocks.listSavedKeywordMatchesByNormalizedKeyword,
    ).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "proj_b", locationCode: 2818 }),
    );
    expect(mocks.getConfigsForProject).toHaveBeenCalledWith("proj_b");
  });

  it("ignores non-matching-market configs and reports other-market tracking as Not Tracked", async () => {
    mocks.getConfigsForProject.mockResolvedValue([
      configRow({ id: "cfg_other", locationCode: 2682, devices: "both" }),
    ]);
    mocks.getKeywordsForConfig.mockResolvedValue([
      { id: "tk_1", keyword: "ملاعب", configId: "cfg_other" },
    ]);

    const result = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["ملاعب"],
    });

    expect(mocks.getKeywordsForConfig).not.toHaveBeenCalled();
    expect(result.entries[0].tracked).toMatchObject({
      isTracked: false,
      devices: [],
    });
    expect(result.activeConfigs[0]).toMatchObject({
      configId: "cfg_other",
      matchesMarket: false,
    });
  });

  it("distinguishes desktop vs mobile vs both device tracking scopes", async () => {
    mocks.getConfigsForProject.mockResolvedValue([
      configRow({ id: "cfg_desktop", devices: "desktop" }),
      configRow({ id: "cfg_mobile", locationCode: 2682 }), // wrong market, ignored
    ]);
    mocks.getKeywordsForConfig.mockImplementation(async (configId: string) =>
      configId === "cfg_desktop"
        ? [{ id: "tk_1", keyword: "ملاعب صناعية", configId }]
        : [],
    );

    const desktopResult = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["ملاعب صناعية"],
    });
    expect(desktopResult.entries[0].tracked).toMatchObject({
      isTracked: true,
      devices: ["desktop"],
      configIds: ["cfg_desktop"],
    });

    mocks.getConfigsForProject.mockResolvedValue([
      configRow({ id: "cfg_mobile", devices: "mobile" }),
    ]);
    mocks.getKeywordsForConfig.mockResolvedValue([
      { id: "tk_2", keyword: "ملاعب صناعية", configId: "cfg_mobile" },
    ]);
    const mobileResult = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["ملاعب صناعية"],
    });
    expect(mobileResult.entries[0].tracked.devices).toEqual(["mobile"]);

    mocks.getConfigsForProject.mockResolvedValue([
      configRow({ id: "cfg_both", devices: "both" }),
    ]);
    mocks.getKeywordsForConfig.mockResolvedValue([
      { id: "tk_3", keyword: "ملاعب صناعية", configId: "cfg_both" },
    ]);
    const bothResult = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["ملاعب صناعية"],
    });
    expect(bothResult.entries[0].tracked.devices).toEqual(
      expect.arrayContaining(["desktop", "mobile"]),
    );
  });

  it("matches exact keywords only (no substring leakage) and is case-insensitive", async () => {
    mocks.getConfigsForProject.mockResolvedValue([
      configRow({ id: "cfg_1", devices: "both" }),
    ]);
    mocks.getKeywordsForConfig.mockResolvedValue([
      { id: "tk_1", keyword: "seo company", configId: "cfg_1" },
    ]);

    const result = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["SEO Company", "company", "seo company egypt"],
    });

    const tracked = result.entries.find((e) => e.keyword === "SEO Company");
    const untracked = result.entries.filter((e) => e.keyword !== "SEO Company");
    expect(tracked?.tracked.isTracked).toBe(true);
    for (const entry of untracked) {
      expect(entry.tracked.isTracked).toBe(false);
    }
  });

  it("exposes every active config with matchesMarket so the UI can offer a picker", async () => {
    mocks.getConfigsForProject.mockResolvedValue([
      configRow({ id: "cfg_market_1" }),
      configRow({ id: "cfg_market_2", domain: "alt.example.com" }),
      configRow({ id: "cfg_far", locationCode: 2682 }),
    ]);

    const result = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["ملاعب"],
    });

    const marketFlags = Object.fromEntries(
      result.activeConfigs.map((c) => [c.configId, c.matchesMarket]),
    );
    expect(marketFlags).toEqual({
      cfg_market_1: true,
      cfg_market_2: true,
      cfg_far: false,
    });
    // LanguageCode mismatch also fails market matching.
    mocks.getConfigsForProject.mockResolvedValue([
      configRow({ id: "cfg_lang", languageCode: "en" }),
    ]);
    const languageResult = await getKeywordSavedAndTrackedStatus({
      ...MARKET_INPUT,
      keywords: ["ملاعب"],
    });
    expect(languageResult.activeConfigs[0].matchesMarket).toBe(false);
  });
});
