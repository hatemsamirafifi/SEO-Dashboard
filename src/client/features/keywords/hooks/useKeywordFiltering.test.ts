import { describe, expect, it } from "vitest";
import type { KeywordIntent, KeywordResearchRow } from "@/types/keywords";
import {
  EMPTY_FILTERS,
  parseIntentFilter,
  toggleIntentFilter,
  type KeywordFilterValues,
} from "@/client/features/keywords/keywordResearchTypes";
import { applyKeywordFiltersAndSort } from "./useKeywordFiltering";

function makeRow(keyword: string, intent: KeywordIntent): KeywordResearchRow {
  return {
    keyword,
    searchVolume: 100,
    trend: [],
    keywordDifficulty: 10,
    cpc: 1,
    competition: 0.5,
    intent,
  };
}

function filter(
  rows: KeywordResearchRow[],
  overrides: Partial<KeywordFilterValues>,
): KeywordResearchRow[] {
  return applyKeywordFiltersAndSort({
    rows,
    filters: { ...EMPTY_FILTERS, ...overrides },
    sortField: "keyword",
    sortDir: "asc",
  });
}

const rows: KeywordResearchRow[] = [
  makeRow("buy running shoes", "transactional"),
  makeRow("best running shoes", "commercial"),
  makeRow("how to run", "informational"),
  makeRow("nike store", "navigational"),
  makeRow("mystery term", "unknown"),
];

describe("parseIntentFilter", () => {
  it("returns an empty list for an empty string", () => {
    expect(parseIntentFilter("")).toEqual([]);
  });

  it("parses a comma-separated string in canonical order", () => {
    expect(parseIntentFilter("transactional,informational")).toEqual([
      "informational",
      "transactional",
    ]);
  });

  it("drops unknown tokens and de-duplicates", () => {
    expect(parseIntentFilter("commercial,bogus,commercial")).toEqual([
      "commercial",
    ]);
  });
});

describe("toggleIntentFilter", () => {
  it("adds an intent when absent and keeps canonical order", () => {
    expect(toggleIntentFilter("transactional", "informational")).toBe(
      "informational,transactional",
    );
  });

  it("removes an intent when already present", () => {
    expect(
      toggleIntentFilter("informational,transactional", "informational"),
    ).toBe("transactional");
  });
});

describe("applyKeywordFiltersAndSort — intent filtering", () => {
  it("returns every row when no intent is selected", () => {
    expect(filter(rows, { intents: "" })).toHaveLength(rows.length);
  });

  it("keeps only rows matching a single selected intent", () => {
    const result = filter(rows, { intents: "transactional" });
    expect(result.map((r) => r.keyword)).toEqual(["buy running shoes"]);
  });

  it("keeps rows matching any of multiple selected intents", () => {
    const result = filter(rows, { intents: "transactional,commercial" });
    expect(result.map((r) => r.keyword).toSorted()).toEqual([
      "best running shoes",
      "buy running shoes",
    ]);
  });

  it("combines the intent filter with other filters (AND)", () => {
    // "running" narrows to the two shoe rows; intent narrows to the commercial one.
    const result = filter(rows, {
      include: "running",
      intents: "commercial",
    });
    expect(result.map((r) => r.keyword)).toEqual(["best running shoes"]);
  });

  it("ignores invalid intent tokens (treated as no intent match constraint)", () => {
    const result = filter(rows, { intents: "bogus" });
    expect(result).toHaveLength(rows.length);
  });
});

it("places an observed zero above unmeasured ideas in both sort directions", () => {
  const unmeasured: KeywordResearchRow = {
    keyword: "ملاعب مدارس",
    searchVolume: null,
    cpc: null,
    competition: null,
    keywordDifficulty: null,
    intent: null,
    trend: [],
    relevanceScore: 100,
  };
  const zero = {
    ...unmeasured,
    keyword: "ملاعب صناعية",
    searchVolume: 0,
    relevanceScore: 20,
  };
  const args = {
    rows: [unmeasured, zero],
    filters: EMPTY_FILTERS,
    sortField: "searchVolume" as const,
    preferMarketMetrics: true,
  };
  expect(applyKeywordFiltersAndSort({ ...args, sortDir: "asc" })).toEqual([
    zero,
    unmeasured,
  ]);
  expect(
    applyKeywordFiltersAndSort({
      ...args,
      sortDir: "desc",
      measuredOnly: true,
    }),
  ).toEqual([zero]);
});

function metricRow(
  keyword: string,
  overrides: Partial<KeywordResearchRow>,
): KeywordResearchRow {
  return {
    keyword,
    searchVolume: null,
    cpc: null,
    competition: null,
    keywordDifficulty: null,
    intent: null,
    trend: [],
    ...overrides,
  };
}

describe("applyKeywordFiltersAndSort — unavailable metrics always sort last", () => {
  const zeroVol = metricRow("zero volume", { searchVolume: 0 });
  const tenVol = metricRow("ten volume", { searchVolume: 10 });
  const nullVol = metricRow("null volume", { searchVolume: null });

  describe.each(["asc", "desc"] as const)("searchVolume %s", (sortDir) => {
    const args = {
      filters: EMPTY_FILTERS,
      sortField: "searchVolume" as const,
      sortDir,
    };

    it("keeps numeric 0 above unavailable (null) in both directions", () => {
      expect(
        applyKeywordFiltersAndSort({ ...args, rows: [nullVol, zeroVol] }),
      ).toEqual([zeroVol, nullVol]);
      expect(
        applyKeywordFiltersAndSort({
          ...args,
          rows: [tenVol, nullVol, zeroVol],
        }),
      ).toEqual(
        sortDir === "asc"
          ? [zeroVol, tenVol, nullVol]
          : [tenVol, zeroVol, nullVol],
      );
    });

    it("treats undefined like null (always last) while preserving 0", () => {
      const undefinedVol: KeywordResearchRow = {
        ...zeroVol,
        keyword: "undefined volume",
      };
      // Runtime rows can carry undefined metrics even though the static type
      // is number | null; the sorting contract must still hold.
      (undefinedVol as { searchVolume?: number | null }).searchVolume =
        undefined;
      const mixedRows = [undefinedVol, zeroVol];
      const result = applyKeywordFiltersAndSort({ ...args, rows: mixedRows });
      expect(result[0]).toBe(zeroVol);
      expect(result[result.length - 1]).toBe(undefinedVol);
    });
  });

  it("cpc, competition and keywordDifficulty keep null last in asc and desc", () => {
    const zeroRow = metricRow("zeros", {
      searchVolume: 15,
      cpc: 0,
      competition: 0,
      keywordDifficulty: 0,
    });
    const valuedRow = metricRow("valued", {
      searchVolume: 15,
      cpc: 2,
      competition: 0.4,
      keywordDifficulty: 12,
    });
    const nullRow = metricRow("nulls", {
      searchVolume: 15,
      cpc: null,
      competition: null,
      keywordDifficulty: null,
    });
    const metricRows = [nullRow, zeroRow, valuedRow];

    for (const field of ["cpc", "competition", "keywordDifficulty"] as const) {
      for (const sortDir of ["asc", "desc"] as const) {
        const ascFirst = sortDir === "asc" ? zeroRow : valuedRow;
        const ascSecond = sortDir === "asc" ? valuedRow : zeroRow;
        expect(
          applyKeywordFiltersAndSort({
            rows: metricRows,
            filters: EMPTY_FILTERS,
            sortField: field,
            sortDir,
          }),
        ).toEqual([ascFirst, ascSecond, nullRow]);
      }
    }
  });

  it("relevance sorting keeps null/undefined last while preserving low scores", () => {
    const high = metricRow("high", { relevanceScore: 90 });
    const zero = metricRow("zero", { relevanceScore: 0 });
    const missing = metricRow("missing", {});
    const relevanceRows = [missing, zero, high];

    expect(
      applyKeywordFiltersAndSort({
        rows: relevanceRows,
        filters: EMPTY_FILTERS,
        sortField: "relevance",
        sortDir: "asc",
      }),
    ).toEqual([zero, high, missing]);

    expect(
      applyKeywordFiltersAndSort({
        rows: relevanceRows,
        filters: EMPTY_FILTERS,
        sortField: "relevance",
        sortDir: "desc",
      }),
    ).toEqual([high, zero, missing]);
  });
});

it("sorts keywords and keeps distinct Arabic spelling variants as separate rows", () => {
  const hamza = "إنشاء ملاعب صناعية"; // begins with U+0625 (إ)
  const plain = "انشاء ملاعب صناعية"; // begins with U+0627 (ا)
  const variantRows: KeywordResearchRow[] = [
    {
      keyword: plain,
      searchVolume: 5,
      trend: [],
      keywordDifficulty: null,
      cpc: null,
      competition: null,
      intent: null,
    },
    {
      keyword: hamza,
      searchVolume: 5,
      trend: [],
      keywordDifficulty: null,
      cpc: null,
      competition: null,
      intent: null,
    },
    {
      keyword: "alpha",
      searchVolume: 5,
      trend: [],
      keywordDifficulty: null,
      cpc: null,
      competition: null,
      intent: null,
    },
  ];

  const sorted = applyKeywordFiltersAndSort({
    rows: variantRows,
    filters: EMPTY_FILTERS,
    sortField: "keyword",
    sortDir: "asc",
  });

  expect(sorted.map((r) => r.keyword)).toEqual(["alpha", hamza, plain]);
  // Distinct variants stay separate rows (no normalized collapsing):
  expect(new Set(sorted.map((r) => r.keyword)).size).toBe(3);
});

function makeEgpCpcRow(cpc: number): KeywordResearchRow {
  return {
    keyword: `egp-${cpc}`,
    searchVolume: 15,
    trend: [],
    keywordDifficulty: null,
    cpc,
    competition: null,
    intent: null,
    cpcCurrencyCode: "EGP",
  };
}

describe("applyKeywordFiltersAndSort — currency-aware CPC ordering (Amendment item 15)", () => {
  const sarRow: KeywordResearchRow = {
    keyword: "sar-1",
    searchVolume: 15,
    trend: [],
    keywordDifficulty: null,
    cpc: 1,
    competition: null,
    intent: null,
    cpcCurrencyCode: "SAR",
  };
  const nullRow: KeywordResearchRow = {
    keyword: "cpc-null",
    searchVolume: 15,
    trend: [],
    keywordDifficulty: null,
    cpc: null,
    competition: null,
    intent: null,
    cpcCurrencyCode: "EGP",
  };
  const cpcOrderingRows = [
    makeEgpCpcRow(20),
    sarRow,
    nullRow,
    makeEgpCpcRow(5),
  ];
  const args = {
    rows: cpcOrderingRows,
    filters: EMPTY_FILTERS,
    sortField: "cpc" as const,
  };

  it("ranks compatible EGP rows numerically and pins incompatible SAR after (null last)", () => {
    expect(applyKeywordFiltersAndSort({ ...args, sortDir: "asc" })).toEqual([
      makeEgpCpcRow(5),
      makeEgpCpcRow(20),
      sarRow,
      nullRow,
    ]);
    expect(applyKeywordFiltersAndSort({ ...args, sortDir: "desc" })).toEqual([
      makeEgpCpcRow(20),
      makeEgpCpcRow(5),
      sarRow,
      nullRow,
    ]);
  });

  it("accepts an explicit primary display currency override", () => {
    // Non-comparable EGP rows pin after SAR and tie-break alphabetically on
    // the keyword ("egp-20" < "egp-5"), null CPC stays last.
    expect(
      applyKeywordFiltersAndSort({
        ...args,
        sortDir: "asc",
        displayCurrency: "SAR",
      }),
    ).toEqual([sarRow, makeEgpCpcRow(20), makeEgpCpcRow(5), nullRow]);
  });

  it("rows without currency info stay comparable with the primary (legacy behavior)", () => {
    const legacy = {
      ...makeEgpCpcRow(99),
      cpcCurrencyCode: undefined,
      displayCurrencyCode: undefined,
    };
    const legacyPrimary = { ...makeEgpCpcRow(2) };
    expect(
      applyKeywordFiltersAndSort({
        rows: [legacy, makeEgpCpcRow(20), legacyPrimary],
        filters: EMPTY_FILTERS,
        sortField: "cpc",
        sortDir: "asc",
      }),
    ).toEqual([legacyPrimary, makeEgpCpcRow(20), legacy]);
  });

  it("min/max CPC filters never compare incompatible currencies", () => {
    const filtered = applyKeywordFiltersAndSort({
      rows: [makeEgpCpcRow(20), makeEgpCpcRow(5), sarRow],
      filters: { ...EMPTY_FILTERS, minCpc: "6" },
      sortField: "keyword",
      sortDir: "asc",
    });
    // The SAR row is not comparable with the dominant EGP display currency
    // and is excluded instead of being mixed into the EGP range.
    expect(filtered.map((r) => r.keyword)).toEqual(["egp-20"]);
  });
});

function makeKgrRow(
  keyword: string,
  opts: {
    searchVolume: number | null;
    kd?: number | null;
    kgr?: number | null;
    classification?: NonNullable<KeywordResearchRow["kgr"]>["classification"];
    status?: NonNullable<KeywordResearchRow["kgr"]>["status"];
  },
): KeywordResearchRow {
  return {
    keyword,
    searchVolume: opts.searchVolume,
    trend: [],
    keywordDifficulty: opts.kd ?? 15,
    cpc: 1,
    competition: 0.2,
    intent: "commercial",
    kgr:
      opts.status === undefined &&
      opts.kgr === undefined &&
      opts.classification === undefined
        ? null
        : {
            kgr: opts.kgr ?? null,
            roundedKgr:
              opts.kgr != null && Number.isFinite(opts.kgr)
                ? opts.kgr.toFixed(2)
                : null,
            classification: opts.classification ?? null,
            status: opts.status ?? "NOT_CHECKED",
            allintitleCount:
              opts.kgr != null && opts.searchVolume != null
                ? Math.round(opts.kgr * opts.searchVolume)
                : null,
            monthlySearchVolume: opts.searchVolume,
            confidence: opts.kgr != null ? "medium" : "unavailable",
            cacheStatus: "hit",
            isStale: false,
            reason: null,
            countProvenance: {
              provider: "brightdata",
              outboundQuery: `allintitle:${keyword}`,
              countryCode: "eg",
              locationCode: 2818,
              languageCode: "ar",
              searchEngine: "google",
              device: "desktop",
              observedAt: "2026-12-07T00:00:00.000Z",
              confidence: "medium",
              querySemanticsVersion: "v1-unquoted-allintitle",
            },
            volumeProvenance: null,
          },
  };
}

describe("applyKeywordFiltersAndSort — KGR filtering, preset & sorting", () => {
  const goldenExact = makeKgrRow("golden-edge", {
    searchVolume: 100,
    kd: 25,
    kgr: 0.25,
    classification: "GOLDEN",
    status: "AVAILABLE",
  });
  const moderate = makeKgrRow("moderate-row", {
    searchVolume: 160,
    kd: 18,
    kgr: 0.46875,
    classification: "MODERATE",
    status: "AVAILABLE",
  });
  const highComp = makeKgrRow("high-row", {
    searchVolume: 90,
    kd: 12,
    kgr: 3.23333,
    classification: "HIGH_COMPETITION",
    status: "AVAILABLE",
  });
  const outsideRange = makeKgrRow("outside-row", {
    searchVolume: 400,
    kd: 10,
    kgr: null,
    status: "OUTSIDE_TRADITIONAL_RANGE",
  });
  const unverified = makeKgrRow("unverified-row", {
    searchVolume: 170,
    kd: 14,
    kgr: null,
    status: "UNVERIFIED_COUNT",
  });
  const lowVolGolden = makeKgrRow("low-vol-golden", {
    searchVolume: 10,
    kd: 10,
    kgr: 0.2,
    classification: "GOLDEN",
    status: "AVAILABLE",
  });
  const notChecked = makeKgrRow("unchecked-row", { searchVolume: 80, kd: 5 });

  const sample = [
    moderate,
    unverified,
    goldenExact,
    outsideRange,
    highComp,
    lowVolGolden,
    notChecked,
  ];

  it("filters by kgrBand and excludes null KGR on min/max range", () => {
    expect(filter(sample, { kgrBand: "golden" }).map((r) => r.keyword)).toEqual(
      ["golden-edge", "low-vol-golden"],
    );

    expect(
      filter(sample, { kgrBand: "unverified" }).map((r) => r.keyword),
    ).toEqual(["unverified-row"]);

    expect(
      filter(sample, { minKgr: "0", maxKgr: "0.3" }).map((r) => r.keyword),
    ).toEqual(["golden-edge", "low-vol-golden"]);
  });

  it("applies Golden Opportunities preset (KD <= 25, KGR <= 0.25, 20 <= vol <= 250)", () => {
    const highKdGolden = makeKgrRow("high-kd-golden", {
      searchVolume: 100,
      kd: 26,
      kgr: 0.1,
      classification: "GOLDEN",
      status: "AVAILABLE",
    });
    const result = filter([...sample, highKdGolden], {
      goldenPreset: "true",
    });
    expect(result.map((r) => r.keyword)).toEqual(["golden-edge"]);
  });

  it("sorts by unrounded KGR asc and desc with null/unavailable always last even when preferMarketMetrics is true", () => {
    const asc = applyKeywordFiltersAndSort({
      rows: sample,
      filters: EMPTY_FILTERS,
      sortField: "kgr",
      sortDir: "asc",
      preferMarketMetrics: true,
    });
    expect(asc.map((r) => r.keyword)).toEqual([
      "low-vol-golden",
      "golden-edge",
      "moderate-row",
      "high-row",
      "outside-row",
      "unchecked-row",
      "unverified-row",
    ]);

    const desc = applyKeywordFiltersAndSort({
      rows: sample,
      filters: EMPTY_FILTERS,
      sortField: "kgr",
      sortDir: "desc",
      preferMarketMetrics: true,
    });
    expect(desc.map((r) => r.keyword)).toEqual([
      "high-row",
      "moderate-row",
      "golden-edge",
      "low-vol-golden",
      "outside-row",
      "unchecked-row",
      "unverified-row",
    ]);
  });
});
