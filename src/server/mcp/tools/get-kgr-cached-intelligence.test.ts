import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/mcp/project-auth", () => ({
  withMcpProjectAuth:
    (fn: (args: unknown, ctx: unknown) => Promise<unknown>) =>
    (args: unknown, ctx: unknown) =>
      fn(args, ctx),
}));

const mocks = vi.hoisted(() => ({
  listObservationsForProject: vi.fn(),
  metricRows: [] as Array<{
    keyword: string;
    searchVolume: number | null;
    keywordDifficulty: number | null;
    fetchedAt: string | null;
  }>,
}));

vi.mock(
  "@/server/features/keywords/repositories/KgrObservationRepository",
  () => ({
    KgrObservationRepository: {
      listObservationsForProject: mocks.listObservationsForProject,
    },
  }),
);

vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async () => mocks.metricRows,
      }),
    }),
  },
}));

import { getKgrCachedIntelligenceTool } from "./get-kgr-cached-intelligence";

type KgrToolStructured = {
  cached: boolean;
  creditsConsumed: number;
  locationCode: number;
  languageCode: string;
  countryCode: string | null;
  totalCachedObservations: number;
  returnedCount: number;
  items: Array<Record<string, unknown>>;
  goldenOpportunities: Array<Record<string, unknown>>;
  kgrVsKdComparison: Array<Record<string, unknown>>;
  staleOrUnverifiedFlags: Array<Record<string, unknown>>;
  heuristicNote: string;
  readOnlyNote: string;
};

describe("get_kgr_cached_intelligence MCP / SAM tool", () => {
  const ctx = {
    auth: {
      organizationId: "org_1",
      userId: "user_1",
      scopes: ["mcp:read"],
    },
    baseUrl: "http://localhost:5173",
    project: {
      id: "proj_1",
      locationCode: 2818,
      languageCode: "ar",
    },
  };

  const FIXED_NOW = new Date("2026-12-10T00:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXED_NOW);
    mocks.metricRows = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("declares strictly read-only metadata", () => {
    expect(getKgrCachedIntelligenceTool.config.annotations).toEqual({
      readOnlyHint: true,
      openWorldHint: false,
      destructiveHint: false,
    });
  });

  it("joins cached KGR observations with compatible metrics, identifies Golden Opportunities, and flags unverified/missing entries at 0 credits", async () => {
    mocks.listObservationsForProject.mockResolvedValue([
      {
        id: "obs_1",
        projectId: "proj_1",
        keyword: "ملعب خماسي جاهز",
        outboundQuery: "allintitle:ملعب خماسي جاهز",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 18,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      {
        id: "obs_2",
        projectId: "proj_1",
        keyword: "لاندسكيب",
        outboundQuery: "allintitle:لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 75,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      {
        id: "obs_3",
        projectId: "proj_1",
        keyword: "شركات لاند سكيب",
        outboundQuery: "allintitle:شركات لاند سكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 291,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      {
        id: "obs_4",
        projectId: "proj_1",
        keyword: "نجيل صناعي للحوائط",
        outboundQuery: "allintitle:نجيل صناعي للحوائط",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: null,
        provider: "brightdata",
        observedAt: null,
        expiresAt: null,
        confidence: "unavailable",
        validationStatus: "UNVERIFIED_COUNT",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: true,
        lastAttemptStatus: "UNVERIFIED_COUNT",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: "EMPTY_HTTP_200_BODY",
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
    ]);

    mocks.metricRows = [
      {
        keyword: "ملعب خماسي جاهز",
        searchVolume: 120,
        keywordDifficulty: 14,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
      {
        keyword: "لاندسكيب",
        searchVolume: 160,
        keywordDifficulty: 30,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
      {
        keyword: "شركات لاند سكيب",
        searchVolume: 90,
        keywordDifficulty: 12,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
      {
        keyword: "نجيل صناعي للحوائط",
        searchVolume: 170,
        keywordDifficulty: 18,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
    ];

    const res = (await getKgrCachedIntelligenceTool.handler(
      { projectId: "proj_1", goldenOnly: false, limit: 50 },
      ctx as never,
    )) as unknown as { structuredContent: KgrToolStructured };

    const sc = res.structuredContent;
    expect(sc.creditsConsumed).toBe(0);
    expect(sc.cached).toBe(true);
    expect(sc.totalCachedObservations).toBe(4);

    // Golden Opportunity: 18 / 120 = 0.15 <= 0.25, KD 14 <= 25, vol 120 in [20, 250]
    expect(sc.goldenOpportunities).toHaveLength(1);
    expect(sc.goldenOpportunities[0]?.keyword).toBe("ملعب خماسي جاهز");
    expect(sc.goldenOpportunities[0]?.kgr).toBeCloseTo(0.15);

    // Unrounded KGR check for لاندسكيب
    const landscape = sc.items.find((i) => i.keyword === "لاندسكيب");
    expect(landscape?.kgr).toBeCloseTo(75 / 160);
    expect(landscape?.classification).toBe("MODERATE");

    // Truthful volume provenance: countProvider is the upstream count source,
    // while volumeProvider is UNKNOWN (a stored keyword_metrics volume with no
    // verified upstream evidence in this isolated test environment) — the
    // storage table name itself is NEVER reported.
    expect(landscape?.countProvider).toBe("brightdata");
    expect(landscape?.volumeProvider).toBe("UNKNOWN");
    expect(landscape?.volumeObservedAt).toBe("2026-12-05T00:00:00.000Z");
    expect(landscape?.volumeFreshness).toBe("fresh");
    const golden = sc.goldenOpportunities[0];
    expect(golden.countProvider).toBe("brightdata");
    expect(golden.volumeProvider).toBe("UNKNOWN");
    expect(golden.volumeObservedAt).toBe("2026-12-05T00:00:00.000Z");
    expect(JSON.stringify(sc)).not.toContain("keyword_metrics");

    // KGR vs KD divergence: low KD (12) yet high allintitle competition (3.23)
    const divergence = sc.kgrVsKdComparison.find(
      (i) => i.keyword === "شركات لاند سكيب",
    );
    expect(divergence?.comparisonSignal).toBe(
      "low_kd_but_high_allintitle_competition",
    );

    // Unverified empty HTTP 200 flagged honestly, never coerced to 0
    const unverified = sc.items.find((i) => i.keyword === "نجيل صناعي للحوائط");
    expect(unverified?.kgr).toBeNull();
    expect(unverified?.allintitleCount).toBeNull();
    expect(unverified?.status).toBe("UNVERIFIED_COUNT");
    expect(unverified?.countProvider).toBe("brightdata");
    expect(unverified?.volumeProvider).toBe("UNKNOWN");
    expect(unverified?.volumeObservedAt).toBe("2026-12-05T00:00:00.000Z");
    expect(
      sc.staleOrUnverifiedFlags.some((f) => f.keyword === "نجيل صناعي للحوائط"),
    ).toBe(true);
    expect(sc.heuristicNote).toContain("NOT a Google ranking factor");
  });

  it("supports goldenOnly filter without triggering live lookups", async () => {
    mocks.listObservationsForProject.mockResolvedValue([
      {
        id: "obs_1",
        projectId: "proj_1",
        keyword: "ملعب خماسي جاهز",
        outboundQuery: "allintitle:ملعب خماسي جاهز",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 18,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      {
        id: "obs_2",
        projectId: "proj_1",
        keyword: "لاندسكيب",
        outboundQuery: "allintitle:لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 75,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
    ]);
    mocks.metricRows = [
      {
        keyword: "ملعب خماسي جاهز",
        searchVolume: 120,
        keywordDifficulty: 14,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
      {
        keyword: "لاندسكيب",
        searchVolume: 160,
        keywordDifficulty: 18,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
    ];

    const res = (await getKgrCachedIntelligenceTool.handler(
      { projectId: "proj_1", goldenOnly: true, limit: 50 },
      ctx as never,
    )) as unknown as { structuredContent: KgrToolStructured };

    expect(res.structuredContent.returnedCount).toBe(1);
    expect(res.structuredContent.items[0]?.keyword).toBe("ملعب خماسي جاهز");
    expect(res.structuredContent.items[0]?.countProvider).toBe("brightdata");
    expect(res.structuredContent.items[0]?.volumeProvider).toBe("UNKNOWN");
    expect(res.structuredContent.creditsConsumed).toBe(0);
    expect(JSON.stringify(res.structuredContent)).not.toContain(
      "keyword_metrics",
    );
  });

  it("matches collapsed whitespace queries: 'لاندسكيب' matches 'لاندسكيب', 'شركات لاند سكيب', and 'لاند سكيب حدائق' but excludes unrelated keywords", async () => {
    mocks.listObservationsForProject.mockResolvedValue([
      {
        id: "obs_1",
        projectId: "proj_1",
        keyword: "لاندسكيب",
        outboundQuery: "allintitle:لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 75,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      {
        id: "obs_2",
        projectId: "proj_1",
        keyword: "شركات لاند سكيب",
        outboundQuery: "allintitle:شركات لاند سكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 291,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      {
        id: "obs_3",
        projectId: "proj_1",
        keyword: "لاند سكيب حدائق",
        outboundQuery: "allintitle:لاند سكيب حدائق",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 345,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      {
        id: "obs_4",
        projectId: "proj_1",
        keyword: "ملعب خماسي جاهز",
        outboundQuery: "allintitle:ملعب خماسي جاهز",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        searchEngine: "google",
        device: "desktop",
        allintitleCount: 18,
        provider: "brightdata",
        observedAt: "2026-12-06T00:00:00.000Z",
        expiresAt: "2027-01-05T00:00:00.000Z",
        confidence: "medium",
        validationStatus: "AVAILABLE",
        providerAccountHash: "acc_hash",
        querySemanticsVersion: "v1-unquoted-allintitle",
        isStale: false,
        lastAttemptStatus: "AVAILABLE",
        lastAttemptAt: "2026-12-06T00:00:00.000Z",
        lastErrorReason: null,
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
    ]);

    mocks.metricRows = [
      {
        keyword: "لاندسكيب",
        searchVolume: 160,
        keywordDifficulty: 30,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
      {
        keyword: "شركات لاند سكيب",
        searchVolume: 90,
        keywordDifficulty: 12,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
      {
        keyword: "لاند سكيب حدائق",
        searchVolume: 70,
        keywordDifficulty: 14,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
      {
        keyword: "ملعب خماسي جاهز",
        searchVolume: 120,
        keywordDifficulty: 14,
        fetchedAt: "2026-12-05T00:00:00.000Z",
      },
    ];

    // Query with collapsed whitespace "لاندسكيب" (no space)
    const res = (await getKgrCachedIntelligenceTool.handler(
      { projectId: "proj_1", query: "لاندسكيب", goldenOnly: false, limit: 50 },
      ctx as never,
    )) as unknown as { structuredContent: KgrToolStructured };

    const sc = res.structuredContent;
    expect(sc.creditsConsumed).toBe(0);
    expect(sc.totalCachedObservations).toBe(3); // Should match 3 keywords, not 4

    const keywords = sc.items
      .map((i) => String(i.keyword))
      .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(keywords).toEqual([
      "شركات لاند سكيب",
      "لاند سكيب حدائق",
      "لاندسكيب",
    ]);

    // Verify the KGR for "لاند سكيب حدائق" (345/70 = 4.92857...)
    const gardenLandscape = sc.items.find(
      (i) => i.keyword === "لاند سكيب حدائق",
    );
    expect(gardenLandscape?.kgr).toBeCloseTo(345 / 70);
    expect(gardenLandscape?.roundedKgr).toBe("4.93");
  });

  it("classifies volume freshness boundaries deterministically without altering production thresholds", async () => {
    const baseObservation = {
      id: "obs_freshness",
      projectId: "proj_1",
      keyword: "لاندسكيب",
      outboundQuery: "allintitle:لاندسكيب",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
      searchEngine: "google",
      device: "desktop",
      allintitleCount: 75,
      provider: "brightdata",
      observedAt: "2026-12-06T00:00:00.000Z",
      expiresAt: "2027-03-01T00:00:00.000Z",
      confidence: "medium",
      validationStatus: "AVAILABLE",
      providerAccountHash: "acc_hash",
      querySemanticsVersion: "v1-unquoted-allintitle",
      isStale: false,
      lastAttemptStatus: "AVAILABLE",
      lastAttemptAt: "2026-12-06T00:00:00.000Z",
      lastErrorReason: null,
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
    };

    const cases: Array<{
      nowIso: string;
      fetchedAt: string | null;
      expected: "fresh" | "aging" | "stale" | "unknown";
    }> = [
      // Exact 14-day fresh boundary
      {
        nowIso: "2026-12-19T00:00:00.000Z",
        fetchedAt: "2026-12-05T00:00:00.000Z",
        expected: "fresh",
      },
      // Just past 14-day boundary -> aging
      {
        nowIso: "2026-12-19T00:00:00.001Z",
        fetchedAt: "2026-12-05T00:00:00.000Z",
        expected: "aging",
      },
      // Exact 45-day aging boundary
      {
        nowIso: "2027-01-19T00:00:00.000Z",
        fetchedAt: "2026-12-05T00:00:00.000Z",
        expected: "aging",
      },
      // Just past 45-day boundary -> stale
      {
        nowIso: "2027-01-19T00:00:00.001Z",
        fetchedAt: "2026-12-05T00:00:00.000Z",
        expected: "stale",
      },
      // Missing timestamp -> "unknown" on top-level item.volumeFreshness
      {
        nowIso: "2026-12-10T00:00:00.000Z",
        fetchedAt: null,
        expected: "unknown",
      },
    ];

    for (const tc of cases) {
      vi.setSystemTime(new Date(tc.nowIso));
      mocks.listObservationsForProject.mockResolvedValue([baseObservation]);
      mocks.metricRows = [
        {
          keyword: "لاندسكيب",
          searchVolume: 160,
          keywordDifficulty: 30,
          fetchedAt: tc.fetchedAt,
        },
      ];
      const res = (await getKgrCachedIntelligenceTool.handler(
        { projectId: "proj_1", goldenOnly: false, limit: 50 },
        ctx as never,
      )) as unknown as { structuredContent: KgrToolStructured };
      expect(res.structuredContent.items[0]?.volumeFreshness).toBe(tc.expected);
    }
  });
});

it("restores real timers after KGR cached intelligence clock tests", () => {
  expect(vi.isFakeTimers()).toBe(false);
});
