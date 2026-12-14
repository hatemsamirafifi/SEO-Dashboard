/* eslint-disable eslint/max-lines */
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn(), env: {} }));
vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({
    isPending: false,
    mutate: () => undefined,
    mutateAsync: async () => undefined,
  }),
  useQuery: () => ({
    isPending: false,
    isError: false,
    data: [] as never,
  }),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));
vi.mock("@/serverFunctions/keywords", () => ({
  checkSerperDiscoveryStatusFn: vi.fn(),
  getUnifiedCachedKeywordsFn: vi.fn(),
  getKeywordSavedAndTrackedStatusFn: vi.fn(),
  runSerperAutocompleteDiscoveryFn: vi.fn(),
  saveKeywords: vi.fn(),
  checkOnDemandKeywordDifficulty: vi.fn(),
  calculateOnDemandKeywordDifficulty: vi.fn(),
}));
vi.mock("@/serverFunctions/keyword-enrichment", () => ({
  saveKeywordRelevanceOverrideFn: vi.fn(),
}));
vi.mock("@/serverFunctions/rank-tracking", () => ({
  getRankTrackingConfigs: vi.fn(),
  addTrackingKeywords: vi.fn(),
}));

import { renderToStaticMarkup } from "react-dom/server";
import type { UnifiedKeywordItem } from "@/server/features/keywords/services/research/unified-discovery";
import type { KeywordResearchRow } from "@/types/keywords";
import type {
  KeywordSavedStatus,
  KeywordTrackedStatus,
} from "@/client/features/keywords/hooks/useKeywordSavedTrackedStatus";
import { SerperKeywordsTable } from "./SerperKeywordsTable";
import {
  compareSerperRows,
  getNextSerperSort,
  KeywordStatusBadges,
  renderSerperMetricValue,
  sortSerperRows,
} from "./SerperRowAtoms";

function unifiedItem(
  keyword: string,
  overrides: Partial<UnifiedKeywordItem> = {},
): UnifiedKeywordItem {
  return {
    keyword,
    canonicalKey: keyword,
    locationCode: 2818,
    languageCode: "ar",
    searchVolume: null,
    trend: [],
    keywordDifficulty: null,
    cpc: null,
    competition: null,
    intent: null,
    attribution: [],
    discoveryModes: [],
    relevanceCategory: "directly_relevant",
    projectRelevanceCategory: "direct_commercial",
    relevanceExplanation: "seed signal",
    relevanceOverridden: false,
    relevanceScore: 0,
    relevanceTier: "low",
    isWeaklyRelated: true,
    matchedSignals: [],
    mismatchSignals: [],
    competitorBestPosition: null,
    projectPosition: null,
    metricSources: {
      searchVolume: null,
      keywordDifficulty: null,
      cpc: null,
    },
    googleAdsMetrics: null,
    ...overrides,
  };
}

const noop = () => undefined;

const ALL_ACTIONS = {
  onToggleKeyword: noop,
  onOverrideCategory: noop,
  onSaveKeyword: noop,
  onCalculateKd: noop,
  onAddToRankTracking: noop,
  onEnrichKeyword: noop,
};

const SELECT_ALL_PROPS = {
  allVisibleSelected: false,
  someVisibleSelected: false,
  onToggleSelectAll: noop,
};

describe("sortSerperRows & compareSerperRows", () => {
  const zero = unifiedItem("zero volume", { searchVolume: 0 });
  const ten = unifiedItem("ten volume", { searchVolume: 10 });
  const missing = unifiedItem("missing volume", { searchVolume: null });
  const zeroKd = unifiedItem("zero kd", { keywordDifficulty: 0 });
  const missingKd = unifiedItem("missing kd", { keywordDifficulty: null });
  const zeroCpc = unifiedItem("zero cpc", { cpc: 0 });

  it("searchVolume asc: 0 first, null always last", () => {
    const sorted = sortSerperRows(
      [missing, ten, zero, zeroCpc],
      "searchVolume",
      "asc",
    );
    expect(sorted.map((r) => r.keyword)).toEqual([
      "zero volume",
      "ten volume",
      "missing volume",
      "zero cpc",
    ]);
  });

  it("searchVolume desc: unavailable still last, 0 above null", () => {
    const sorted = sortSerperRows([missing, zero, ten], "searchVolume", "desc");
    expect(sorted.map((r) => r.keyword)).toEqual([
      "ten volume",
      "zero volume",
      "missing volume",
    ]);
  });

  it("keywordDifficulty and cpc treat 0 as available and null as last in both directions", () => {
    expect(
      sortSerperRows([missingKd, zeroKd], "keywordDifficulty", "asc").map(
        (r) => r.keyword,
      ),
    ).toEqual(["zero kd", "missing kd"]);
    expect(
      sortSerperRows([missingKd, zeroKd], "keywordDifficulty", "desc").map(
        (r) => r.keyword,
      ),
    ).toEqual(["zero kd", "missing kd"]);
    expect(
      sortSerperRows([missing, zeroCpc], "cpc", "asc").map((r) => r.keyword),
    ).toEqual(["zero cpc", "missing volume"]);
  });

  it("relevance desc sorts by score; unavailable last in both dirs", () => {
    const high = unifiedItem("high", { relevanceScore: 90 });
    const zeroScore = unifiedItem("zero", { relevanceScore: 0 });
    // Plain rows (no relevance metadata, like raw autocomplete rows) carry
    // undefined relevanceScore and must fall behind all scored rows.
    const plainMissing: KeywordResearchRow = {
      keyword: "no score",
      searchVolume: 1,
      trend: [],
      keywordDifficulty: null,
      cpc: null,
      competition: null,
      intent: null,
    };
    expect(
      sortSerperRows([plainMissing, zeroScore, high], "relevance", "desc").map(
        (r) => r.keyword,
      ),
    ).toEqual(["high", "zero", "no score"]);
    expect(
      sortSerperRows([plainMissing, zeroScore, high], "relevance", "asc").map(
        (r) => r.keyword,
      ),
    ).toEqual(["zero", "high", "no score"]);
  });

  it("sorts by keyword and keeps distinct Arabic spelling variants as separate rows", () => {
    const hamzaVariant = "إنشاء ملاعب صناعية"; // إ (U+0625)
    const plainVariant = "انشاء ملاعب صناعية"; // ا (U+0627)
    const rows = [
      unifiedItem(plainVariant),
      unifiedItem(hamzaVariant),
      unifiedItem("alpha"),
    ];
    const sorted = sortSerperRows(rows, "keyword", "asc");
    expect(sorted.map((r) => r.keyword)).toEqual([
      "alpha",
      hamzaVariant,
      plainVariant,
    ]);
    // The comparator never merges variants into one row:
    expect(new Set(sorted.map((r) => r.keyword)).size).toBe(3);
    expect(
      compareSerperRows(
        unifiedItem(hamzaVariant, { searchVolume: 1 }),
        unifiedItem(plainVariant, { searchVolume: 1 }),
        "searchVolume",
        "asc",
      ),
    ).toBeLessThanOrEqual(0);
  });

  it("getNextSerperSort: fresh column starts desc, same column flips", () => {
    expect(getNextSerperSort("relevance", "desc", "searchVolume")).toEqual({
      field: "searchVolume",
      dir: "desc",
    });
    expect(getNextSerperSort("relevance", "desc", "relevance")).toEqual({
      field: "relevance",
      dir: "asc",
    });
    expect(getNextSerperSort("relevance", "asc", "relevance")).toEqual({
      field: "relevance",
      dir: "desc",
    });
  });
});

describe("renderSerperMetricValue (0 vs Unavailable)", () => {
  it("renders 0 as a real value and null/undefined as Unavailable", () => {
    expect(renderToStaticMarkup(renderSerperMetricValue(0))).toContain(
      ">0</span>",
    );
    expect(renderToStaticMarkup(renderSerperMetricValue(null))).toContain(
      "Unavailable",
    );
    expect(renderToStaticMarkup(renderSerperMetricValue(undefined))).toContain(
      "Unavailable",
    );
  });
});

describe("KeywordStatusBadges (saved & tracked indicators)", () => {
  const saved: KeywordSavedStatus = {
    isSaved: true,
    duplicateCount: 2,
    matches: [{ id: "1", keyword: "k" }],
  };
  const notSaved: KeywordSavedStatus = {
    isSaved: false,
    duplicateCount: 0,
    matches: [],
  };
  const trackedBoth: KeywordTrackedStatus = {
    isTracked: true,
    devices: ["desktop", "mobile"],
    configIds: ["c1"],
  };
  const trackedDesktop: KeywordTrackedStatus = {
    isTracked: true,
    devices: ["desktop"],
    configIds: ["c1"],
  };
  const trackedMobile: KeywordTrackedStatus = {
    isTracked: true,
    devices: ["mobile"],
    configIds: ["c2"],
  };
  const notTracked: KeywordTrackedStatus = {
    isTracked: false,
    devices: [],
    configIds: [],
  };

  it("renders 'Already Saved' + device-scoped 'Already Tracked'", () => {
    const html = renderToStaticMarkup(
      <KeywordStatusBadges
        keyword="test"
        savedStatus={saved}
        trackedStatus={trackedBoth}
      />,
    );
    expect(html).toContain("Already Saved");
    expect(html).toContain("Already Tracked · Desktop + Mobile");
  });

  it("distinguishes Desktop vs Mobile tracking scopes", () => {
    expect(
      renderToStaticMarkup(
        <KeywordStatusBadges
          keyword="t"
          savedStatus={notSaved}
          trackedStatus={trackedDesktop}
        />,
      ),
    ).toContain("Already Tracked · Desktop</span>");
    expect(
      renderToStaticMarkup(
        <KeywordStatusBadges
          keyword="t"
          savedStatus={notSaved}
          trackedStatus={trackedMobile}
        />,
      ),
    ).toContain("Already Tracked · Mobile</span>");
  });

  it("renders 'Not Saved' / 'Not Tracked' when unchecked, nothing when unknown", () => {
    const html = renderToStaticMarkup(
      <KeywordStatusBadges
        keyword="t"
        savedStatus={notSaved}
        trackedStatus={notTracked}
      />,
    );
    expect(html).toContain("Not Saved");
    expect(html).toContain("Not Tracked");
    expect(
      renderToStaticMarkup(
        <KeywordStatusBadges
          keyword="t"
          savedStatus={undefined}
          trackedStatus={undefined}
        />,
      ),
    ).toBe("");
  });
});

describe("SerperKeywordsTable (static markup)", () => {
  function renderTable(
    overrides: Partial<Parameters<typeof SerperKeywordsTable>[0]> = {},
  ) {
    const props: Parameters<typeof SerperKeywordsTable>[0] = {
      rows: [
        unifiedItem("إنشاء ملاعب", {
          isSeedKeyword: true,
          searchVolume: 0,
          keywordDifficulty: 3,
          cpc: 0.5,
          metricSources: {
            searchVolume: "seranking",
            keywordDifficulty: "mangools",
            cpc: "mangools",
          },
          discoveryModes: ["autocomplete", "competitor"],
          competitorBestPosition: 4,
          projectPosition: 7,
          attribution: [
            {
              source: "serper",
              keyword: "إنشاء ملاعب",
              observedAt: "2026-11-20T00:00:00.000Z",
              cacheStatus: "hit",
              confidence: "observed",
            },
          ],
        }),
      ],
      selectedKeywords: new Set(),
      fromCache: true,
      fetchedAt: "2026-11-20T00:00:00.000Z",
      isOverriding: false,
      isSaving: false,
      sortField: "relevance",
      sortDir: "desc",
      onToggleSort: noop,
      ...ALL_ACTIONS,
      ...SELECT_ALL_PROPS,
      ...overrides,
    };
    return renderToStaticMarkup(<SerperKeywordsTable {...props} />);
  }

  it("renders desktop table + mobile cards (responsive swap) without page overflow helpers", () => {
    const html = renderTable();
    expect(html).toContain("hidden sm:block");
    expect(html).toContain("sm:hidden");
    expect(html).toContain('data-testid="serper-select-all"');
    expect(html).toContain("Select all visible keywords");
  });

  it("exposes accessible action labels for save, KD, tracking, enrich and provenance", () => {
    const html = renderTable();
    expect(html).toContain("Save إنشاء ملاعب to saved keywords");
    expect(html).toContain("Calculate KD for إنشاء ملاعب");
    expect(html).toContain("Add إنشاء ملاعب to rank tracking");
    expect(html).toContain("Enrich metrics for إنشاء ملاعب");
    expect(html).toContain("Metric provenance for إنشاء ملاعب");
    expect(html).toContain("focus-visible:outline");
  });

  it("shows provenance data: metric sources, attributions, discovery modes and positions", () => {
    const html = renderTable();
    expect(html).toContain("Metric sources");
    expect(html).toContain(">seranking<");
    expect(html).toContain(">mangools<");
    expect(html).toContain("Attribution");
    expect(html).toContain("serper · hit · observed");
    expect(html).toContain("Discovery modes:");
    expect(html).toContain("autocomplete");
    expect(html).toContain("Competitor best:");
    expect(html).toContain("Project position:");
    expect(html).toContain("Cached ·");
  });

  it("uses logical (RTL/LTR-safe) spacing utilities and dir=auto", () => {
    const html = renderTable();
    expect(html).toContain("ms-1.5");
    expect(html).toContain('dir="auto"');
    expect(html).toContain("text-start");
    expect(html).not.toContain(" ml-1.5 ");
    expect(html).not.toContain(" mr-1.5 ");
  });

  it("marks rows as Already Saved (duplicate-aware) and Not Tracked via status maps", () => {
    const html = renderTable({
      savedStatusByKeyword: new Map([
        [
          "إنشاء ملاعب",
          {
            isSaved: true,
            duplicateCount: 2,
            matches: [{ id: "1", keyword: "إنشاء ملاعب" }],
          },
        ],
      ]),
      trackedStatusByKeyword: new Map([
        [
          "إنشاء ملاعب",
          { isTracked: true, devices: ["mobile"], configIds: ["c1"] },
        ],
      ]),
    });
    expect(html).toContain("Already Saved");
    expect(html).toContain("Already Tracked · Mobile");
    // Already-saved rows render the disabled badge instead of a Save button:
    expect(html).toContain('data-testid="serper-already-saved-إنشاء ملاعب"');
    expect(html).not.toContain(
      'aria-label="Save إنشاء ملاعب to saved keywords"',
    );
  });

  it("preserves relevance override select with accessible label", () => {
    const html = renderTable();
    expect(html).toContain("Override relevance for إنشاء ملاعب");
    expect(html).toContain("Relevance / Override");
  });

  it("mobile card view keeps keyword, metrics, badges and actions", () => {
    const html = renderTable();
    expect(html).toContain('data-testid="serper-card-إنشاء ملاعب"');
    expect(html).toContain("Volume:");
    expect(html).toContain("KD:");
    expect(html).toContain("CPC:");
  });
});
