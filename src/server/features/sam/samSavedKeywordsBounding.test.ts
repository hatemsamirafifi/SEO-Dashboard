import { describe, expect, it } from "vitest";
import {
  boundAgentSavedKeywordsOutput,
  SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT,
  SAM_SAVED_KEYWORDS_MAX_BYTES,
} from "./samSavedKeywordsBounding";

const ENCODER = new TextEncoder();

function bytesOf(value: unknown): number {
  return ENCODER.encode(JSON.stringify(value)).length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function dataOf(output: unknown): Record<string, unknown> {
  if (isRecord(output) && isRecord(output.data)) return output.data;
  throw new Error("expected data object on bounded output");
}

function rowsOf(data: Record<string, unknown>): Array<Record<string, unknown>> {
  const rows = data.rows;
  if (!Array.isArray(rows)) throw new Error("expected rows array");
  return rows.map((row) => {
    if (!isRecord(row) || Array.isArray(row))
      throw new Error("expected row record");
    return row;
  });
}

function summaryOf(output: unknown): string {
  return isRecord(output) && typeof output.summary === "string"
    ? output.summary
    : "";
}

// 48-entry monthly history ≈ 2.1 KB per row — the bulk live telemetry blamed
// for the 361,808-byte / 179-keyword payload.
function monthlySearches() {
  return Array.from({ length: 48 }, (_, i) => ({
    year: 2022 + Math.floor(i / 12),
    month: (i % 12) + 1,
    searchVolume: 800 + i * 13,
  }));
}

function savedRow(n: number) {
  return {
    id: `row-${String(n).padStart(3, "0")}`,
    projectId: "p1",
    keyword: `garden idea ${n}`,
    locationCode: n < 90 ? 2840 : 2784,
    languageCode: n < 90 ? "en" : "ar",
    createdAt: "2026-02-01",
    searchVolume: 900 + n,
    cpc: 1.25,
    competition: 0.4,
    keywordDifficulty: 20 + (n % 50),
    intent: "informational",
    monthlySearches: monthlySearches(),
    fetchedAt: "2026-01-15",
    tags:
      n % 2 === 0
        ? [
            {
              id: "t1",
              name: "seo",
              normalizedName: "seo",
              color: "blue",
            },
            {
              id: "t2",
              name: "content",
              normalizedName: "content",
              color: null,
            },
          ]
        : [],
  };
}

// Rows that stay heavy even after compaction (long Arabic keywords, nested
// KGR provenance, five tags) to exercise the byte-budget proportional trim.
function heavyRow(n: number) {
  return {
    ...savedRow(n),
    keyword: `تصميم حدائق منازل دبي للسنة الحالية رقم ${n}`,
    allintitleCount: 85 + n,
    kgrClassification: "good",
    source: "serper",
    freshness: "fresh",
    domain: "example.com",
    tags: ["seo", "content", "arabic", "dubai", "ideas"],
    kgr: {
      status: "available",
      classification: "good",
      kgr: 0.25,
      roundedKgr: "0.25",
      allintitleCount: 85,
      monthlySearchVolume: 1300,
      confidence: "medium",
      cacheStatus: "hit",
      isStale: false,
      reason: null,
      countProvenance: {
        provider: "serper",
        outboundQuery: "allintitle:design",
        countryCode: "ae",
        locationCode: 2840,
        languageCode: "en",
        searchEngine: "google",
        device: "desktop",
        observedAt: "2026-01-20T00:00:00Z",
        confidence: "medium",
        querySemanticsVersion: "v1-unquoted-allintitle",
      },
      volumeProvenance: {
        source: "serper",
        keyword: "x",
        countryCode: "ae",
        locationCode: 2840,
        languageCode: "en",
        observedAt: "2026-01-15T00:00:00Z",
        freshness: "fresh",
      },
    },
  };
}

function savedKeywordsOutput(
  rowCount: number,
  extraData: Record<string, unknown> = {},
) {
  const rows = Array.from({ length: rowCount }, (_, i) => savedRow(i));
  return {
    summary:
      `Saved keywords (${rowCount} of 500):\n` +
      rows.map((row) => `- ${row.keyword}  vol:${row.searchVolume}`).join("\n"),
    data: {
      rows,
      totalCount: 500,
      tags: [
        {
          id: "t1",
          name: "seo",
          normalizedName: "seo",
          color: "blue",
          keywordCount: 90,
        },
      ],
      meta: { url: "/p/p1/saved", organizationId: "org1", projectId: "p1" },
      ...extraData,
    },
  };
}

describe("boundAgentSavedKeywordsOutput", () => {
  it("compacts a 180-row result (>350 KB) into a bounded agent payload (<48 KB)", () => {
    const input = savedKeywordsOutput(180);
    expect(bytesOf(input)).toBeGreaterThan(350_000);

    const output = boundAgentSavedKeywordsOutput(input);
    expect(bytesOf(output)).toBeLessThan(SAM_SAVED_KEYWORDS_MAX_BYTES);

    const data = dataOf(output);
    const rows = rowsOf(data);
    expect(rows.length).toBeLessThanOrEqual(SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT);
    expect(data.agentCompacted).toBe(true);
    expect(data.monthlyTrendOmitted).toBe(true);
    expect(data.agentTruncated).toBe(true);
    expect(data.agentRowCount).toBe(rows.length);
    expect(data.totalCount).toBe(500);
    // The project's tag summaries survive untouched.
    expect(data.tags).toEqual(input.data.tags);

    for (const row of rows) {
      expect(row.monthlySearches).toBeUndefined();
      expect(row.projectId).toBeUndefined();
    }
    // Tag objects flattened to plain names on the first (even) row.
    expect(rows[0]?.tags).toEqual(["seo", "content"]);
  });

  it("preserves critical analytical, provenance, and KGR fields on compacted rows", () => {
    const richRow = {
      ...heavyRow(0),
      id: "row-rich",
      keyword: "garden patio ideas",
      locationCode: 2840,
      languageCode: "en",
      searchVolume: 1300,
      cpc: 2.5,
      competition: 0.6,
      keywordDifficulty: 35,
      intent: "informational",
      fetchedAt: "2026-01-15T09:30:00Z",
      createdAt: "2026-02-01T08:00:00Z",
    };
    const input = {
      summary: "Saved keywords (1 of 1):\n- garden patio ideas",
      data: { rows: [richRow], totalCount: 1, tags: [] },
    };
    const data = dataOf(boundAgentSavedKeywordsOutput(input));
    expect(data.metricCounts).toEqual({
      volumeMissing: 0,
      volumeZero: 0,
      kdMeasured: 1,
      kgrMeasured: 1,
      storedIntent: 1,
      storedIntentBreakdown: { informational: 1 },
    });
    const row = rowsOf(data)[0];
    if (!row) throw new Error("expected one row");

    expect(row.id).toBe("row-rich");
    expect(row.keyword).toBe("garden patio ideas");
    expect(row.locationCode).toBe(2840);
    expect(row.languageCode).toBe("en");
    expect(row.searchVolume).toBe(1300);
    expect(row.keywordDifficulty).toBe(35);
    expect(row.cpc).toBe(2.5);
    expect(row.competition).toBe(0.6);
    expect(row.intent).toBe("informational");
    expect(row.fetchedAt).toBe("2026-01-15T09:30:00Z");
    expect(row.createdAt).toBe("2026-02-01T08:00:00Z");
    // Flat KGR/provenance scalars survive verbatim.
    expect(row.allintitleCount).toBe(85);
    expect(row.kgrClassification).toBe("good");
    expect(row.source).toBe("serper");
    expect(row.freshness).toBe("fresh");
    expect(row.domain).toBe("example.com");
    // Tag names only.
    expect(row.tags).toEqual(["seo", "content", "arabic", "dubai", "ideas"]);
    // Nested KGR data compacted to its scalars; bulky provenance dropped.
    const kgr = row.kgr;
    if (!isRecord(kgr)) throw new Error("expected compacted kgr record");
    expect(kgr.kgr).toBe(0.25);
    expect(kgr.allintitleCount).toBe(85);
    expect(kgr.classification).toBe("good");
    expect(kgr.source).toBe("serper");
    expect(kgr.freshness).toBe("fresh");
    expect(kgr.countProvenance).toBeUndefined();
    // The stripped bulk stays stripped.
    expect(row.monthlySearches).toBeUndefined();
    expect(row.projectId).toBeUndefined();
  });

  it("flags truncation and tells the model how to pull narrower slices", () => {
    const input = savedKeywordsOutput(180);
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    const rows = rowsOf(data);

    // Row-limit path: light compacted rows fit the byte budget, so exactly
    // the limit is kept.
    expect(rows).toHaveLength(SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT);
    expect(data.agentTruncated).toBe(true);

    const summary = summaryOf(output);
    expect(summary).toContain(`${SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT} of 500`);
    expect(summary).toContain("monthlySearches");
    expect(summary).toContain("list_saved_keywords");
    expect(summary).toContain("search");
    expect(summary).toContain("tags");
    expect(summary).toContain("2840/en");
    // Concise: no row-by-row listing duplicated next to data.rows.
    expect(summary.length).toBeLessThan(1000);
    expect(summary).not.toContain("garden idea 149");
  });

  it("passes error payloads and non-row outputs through untouched", () => {
    const errorOutput = {
      summary: "Database unavailable.",
      data: { ok: false, reason: "unavailable" },
    };
    expect(boundAgentSavedKeywordsOutput(errorOutput)).toBe(errorOutput);
    expect(boundAgentSavedKeywordsOutput(null)).toBe(null);
    expect(boundAgentSavedKeywordsOutput("text")).toBe("text");
    const noRows = { summary: "s", data: { ok: true, note: "n" } };
    expect(boundAgentSavedKeywordsOutput(noRows)).toBe(noRows);
    const blocked = { recoveryBlocked: true, error: "blocked for this turn" };
    expect(boundAgentSavedKeywordsOutput(blocked)).toBe(blocked);
  });

  it("keeps small in-bounds results compact without truncating rows", () => {
    const input = savedKeywordsOutput(3, { totalCount: 3 });
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    expect(rowsOf(data)).toHaveLength(3);
    expect(data.agentTruncated).toBe(false);
    expect(data.agentCompacted).toBe(true);
    expect(data.monthlyTrendOmitted).toBe(true);
    expect(data.agentRowCount).toBe(3);
  });

  it("trims rows proportionally when compacted rows alone exceed the byte budget", () => {
    const rows = Array.from({ length: 180 }, (_, i) => heavyRow(i));
    const input = { summary: "s", data: { rows, totalCount: 180 } };
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    const bounded = rowsOf(data);

    expect(bounded.length).toBeLessThan(SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT);
    expect(bounded.length).toBeGreaterThanOrEqual(1);
    expect(bytesOf(bounded)).toBeLessThanOrEqual(SAM_SAVED_KEYWORDS_MAX_BYTES);
    expect(data.agentTruncated).toBe(true);
    expect(data.agentRowCount).toBe(bounded.length);
    expect(data.totalCount).toBe(180);
  });

  it("supports the raw CallToolResult { content, structuredContent } shape", () => {
    const rows = [savedRow(0), savedRow(1)];
    const input = {
      content: [
        {
          type: "text",
          text: "Saved keywords (2 of 2):\n- garden idea 0\n- garden idea 1",
        },
      ],
      structuredContent: { rows, totalCount: 2, tags: [] },
    };
    const output = boundAgentSavedKeywordsOutput(input);
    const structured =
      isRecord(output) && isRecord(output.structuredContent)
        ? output.structuredContent
        : undefined;
    if (!structured) throw new Error("expected structuredContent on output");
    expect(structured.agentCompacted).toBe(true);
    expect(structured.totalCount).toBe(2);
    expect(rowsOf(structured)).toHaveLength(2);

    const content =
      isRecord(output) && Array.isArray(output.content) ? output.content : [];
    const first = content[0];
    expect(
      isRecord(first) && typeof first.text === "string" ? first.text : "",
    ).toContain("monthlySearches");
  });

  it("derives totalCount from the actual rows when absent — never fabricates numbers", () => {
    const input = { summary: "s", data: { rows: [savedRow(0)] } };
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    expect(data.totalCount).toBe(1);
    expect(data.agentRowCount).toBe(1);
    expect(data.agentTruncated).toBe(false);
    const summary = summaryOf(output);
    expect(summary).toContain("1 of 1");
  });

  // A deterministic paginated payload, mirroring the tool's metadata contract.
  function pagedOutput(
    start: number,
    count: number,
    meta: Record<string, unknown>,
  ) {
    const rows = Array.from({ length: count }, (_, i) => savedRow(start + i));
    return {
      summary: "legacy summary",
      data: {
        rows,
        tags: [],
        meta: { url: "/p/p1/saved", organizationId: "org1", projectId: "p1" },
        ...meta,
      },
    };
  }

  it("keeps a complete later page intact and reports rows beyond it precisely", () => {
    const input = pagedOutput(50, 50, {
      page: 2,
      limit: 50,
      rowCount: 50,
      totalCount: 179,
      totalPages: 4,
      hasMore: true,
      nextPage: 3,
      matchedCountScope: "project",
    });
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    const rows = rowsOf(data);

    expect(rows).toHaveLength(50);
    expect(rows.map((row) => row.id)).toEqual(
      Array.from(
        { length: 50 },
        (_, i) => `row-${String(50 + i).padStart(3, "0")}`,
      ),
    );
    expect(data.agentTruncated).toBe(false);
    expect(data.pageRowCount).toBe(50);
    expect(data.omittedInPage).toBe(0);
    expect(data.rowsBeyondPage).toBe(179 - 50 - 50);
    const summary = summaryOf(output);
    expect(summary).toContain("Page 2 of 4");
    expect(summary).toContain("starting at page=3");
    expect(summary).toContain("79 matched rows on later pages");
    expect(summary).not.toContain("clipped");
  });

  it("walks a 179-row dataset across limit-50 pages with exact coverage and no overlap", () => {
    const pages = [
      pagedOutput(0, 50, {
        page: 1,
        limit: 50,
        rowCount: 50,
        totalCount: 179,
        totalPages: 4,
        hasMore: true,
        nextPage: 2,
        matchedCountScope: "project",
      }),
      pagedOutput(50, 50, {
        page: 2,
        limit: 50,
        rowCount: 50,
        totalCount: 179,
        totalPages: 4,
        hasMore: true,
        nextPage: 3,
        matchedCountScope: "project",
      }),
      pagedOutput(100, 50, {
        page: 3,
        limit: 50,
        rowCount: 50,
        totalCount: 179,
        totalPages: 4,
        hasMore: true,
        nextPage: 4,
        matchedCountScope: "project",
      }),
      pagedOutput(150, 29, {
        page: 4,
        limit: 50,
        rowCount: 29,
        totalCount: 179,
        totalPages: 4,
        hasMore: false,
        nextPage: null,
        matchedCountScope: "project",
      }),
    ];

    const seenIds: unknown[] = [];
    const beyondPerPage: unknown[] = [];
    for (const pageInput of pages) {
      const output = boundAgentSavedKeywordsOutput(pageInput);
      const data = dataOf(output);
      const rows = rowsOf(data);
      expect(data.agentTruncated).toBe(false);
      expect(data.omittedInPage).toBe(0);
      beyondPerPage.push(data.rowsBeyondPage);
      for (const row of rows) seenIds.push(row.id);
    }

    // Exact coverage: each page's rows survive bounding, ids unique overall.
    expect(seenIds).toHaveLength(179);
    expect(new Set(seenIds).size).toBe(179);
    expect(beyondPerPage).toEqual([129, 79, 29, 0]);

    const firstSummary = summaryOf(boundAgentSavedKeywordsOutput(pages[0]));
    expect(firstSummary).toContain("starting at page=2");
    const lastSummary = summaryOf(boundAgentSavedKeywordsOutput(pages[3]));
    expect(lastSummary).toContain("final page of the whole-project saved set");
    expect(lastSummary).not.toContain("starting at page");
  });

  it("distinguishes rows omitted inside a clipped page from rows beyond it (limit-250 trap)", () => {
    // The whole 179-row dataset arrived on one limit-250 page; the agent row
    // cap keeps 150. The 29 omitted rows are INSIDE this page — there is no
    // next page, and none exists that would recover them.
    const input = pagedOutput(0, 179, {
      page: 1,
      limit: 250,
      rowCount: 179,
      totalCount: 179,
      totalPages: 1,
      hasMore: false,
      nextPage: null,
      matchedCountScope: "project",
    });
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    const rows = rowsOf(data);

    expect(rows).toHaveLength(SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT);
    expect(data.agentTruncated).toBe(true);
    expect(data.pageRowCount).toBe(179);
    expect(data.omittedInPage).toBe(179 - SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT);
    expect(data.rowsBeyondPage).toBe(0);
    const summary = summaryOf(output);
    expect(summary).toContain("will not recover them");
    expect(summary).toContain("Restart pagination from page 1 with limit=50");
    expect(summary).not.toContain("starting at page");
  });

  it("never offers the next page as recovery when a mid-dataset page is clipped", () => {
    // Page 1 of a 350-row dataset at limit 100, heavy enough to clip below
    // the byte budget: hasMore is true, but the omitted rows belong to THIS
    // page — the retry plan must restart at limit 50, not advance the page.
    const rows = Array.from({ length: 100 }, (_, i) => ({
      ...savedRow(i),
      keyword: "k".repeat(700),
    }));
    const input = {
      summary: "legacy summary",
      data: {
        rows,
        tags: [],
        page: 1,
        limit: 100,
        rowCount: 100,
        totalCount: 350,
        totalPages: 4,
        hasMore: true,
        nextPage: 2,
        matchedCountScope: "project",
      },
    };
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    const bounded = rowsOf(data);

    expect(bounded.length).toBeLessThan(100);
    expect(bytesOf(bounded)).toBeLessThanOrEqual(SAM_SAVED_KEYWORDS_MAX_BYTES);
    expect(data.agentTruncated).toBe(true);
    expect(data.pageRowCount).toBe(100);
    expect(data.omittedInPage).toBe(100 - bounded.length);
    expect(data.rowsBeyondPage).toBe(350 - 0 - 100);
    const summary = summaryOf(output);
    expect(summary).toContain("will not recover them");
    expect(summary).toContain("Restart pagination from page 1 with limit=50");
    expect(summary).not.toContain("starting at page=2");
  });

  it("reports incompleteness when even a limit-50 page is clipped", () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      ...savedRow(i),
      keyword: "k".repeat(1200),
    }));
    const input = {
      summary: "legacy summary",
      data: {
        rows,
        tags: [],
        page: 1,
        limit: 50,
        rowCount: 50,
        totalCount: 179,
        totalPages: 4,
        hasMore: true,
        nextPage: 2,
        matchedCountScope: "project",
      },
    };
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    const bounded = rowsOf(data);

    expect(bounded.length).toBeLessThan(50);
    expect(bytesOf(bounded)).toBeLessThanOrEqual(SAM_SAVED_KEYWORDS_MAX_BYTES);
    expect(data.agentTruncated).toBe(true);
    expect(data.omittedInPage).toBe(50 - bounded.length);
    const summary = summaryOf(output);
    expect(summary).toContain("clipped even at limit=50");
    expect(summary).toContain("Report the dataset as incomplete");
    expect(summary).toContain("never claim full coverage");
    expect(summary).not.toContain("Restart pagination");
    expect(summary).not.toContain("starting at page=2");
  });

  it("keeps the filtered match scope explicit with exact beyond-page counts", () => {
    const input = pagedOutput(0, 50, {
      page: 1,
      limit: 50,
      rowCount: 50,
      totalCount: 60,
      totalPages: 2,
      hasMore: true,
      nextPage: 2,
      matchedCountScope: "filters",
    });
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);
    const rows = rowsOf(data);

    expect(rows).toHaveLength(50);
    expect(data.agentTruncated).toBe(false);
    expect(data.omittedInPage).toBe(0);
    expect(data.rowsBeyondPage).toBe(10);
    expect(data.totalCount).toBe(60);
    const summary = summaryOf(output);
    expect(summary).toContain("filtered match set");
    expect(summary).toContain("starting at page=2");
    expect(summary).toContain("10 matching rows on later pages");
  });

  it("omits beyond-page counts for legacy payloads without pagination metadata", () => {
    const input = savedKeywordsOutput(180);
    const output = boundAgentSavedKeywordsOutput(input);
    const data = dataOf(output);

    expect(data.pageRowCount).toBe(180);
    expect(data.omittedInPage).toBe(180 - SAM_SAVED_KEYWORDS_AGENT_ROW_LIMIT);
    expect(data.agentTruncated).toBe(true);
    // No page/limit metadata → beyond-page counts are unknowable, so they are
    // never fabricated.
    expect(data.rowsBeyondPage).toBeUndefined();
    const summary = summaryOf(output);
    expect(summary).toContain("list_saved_keywords");
    expect(summary).toContain("`search`");
    expect(summary).toContain("`tags`");
    expect(summary).not.toContain("Page ");
  });
});
