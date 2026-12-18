import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { ToolExtra } from "@/server/mcp/context";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_AUTH_CONTEXT_PROP } from "@/server/mcp/context";

const mocks = vi.hoisted(() => ({
  getProjectForOrganization: vi.fn(),
  getSavedKeywords: vi.fn(),
  saveKeywords: vi.fn(),
}));

vi.mock("@/server/features/projects/services/ProjectService", () => ({
  ProjectService: {
    getProjectForOrganization: mocks.getProjectForOrganization,
  },
}));

vi.mock("@/server/features/keywords/services/KeywordResearchService", () => ({
  KeywordResearchService: {
    getSavedKeywords: mocks.getSavedKeywords,
    saveKeywords: mocks.saveKeywords,
  },
}));

const authContext = {
  userId: "user_123",
  userEmail: "alice@example.com",
  organizationId: "org_123",
  clientId: "client_123",
  scopes: ["mcp"],
  audience: "https://open-seo.test/mcp",
  subject: "user_123",
  baseUrl: "https://open-seo.test",
};

const toolExtra: ToolExtra = {
  signal: new AbortController().signal,
  requestId: 1,
  sendNotification: vi.fn(),
  sendRequest: vi.fn(),
  authInfo: {
    token: "token",
    clientId: "client_123",
    scopes: ["mcp"],
    resource: new URL("https://open-seo.test/mcp"),
    extra: { [MCP_AUTH_CONTEXT_PROP]: authContext },
  } satisfies AuthInfo,
};

describe("saved keyword MCP tools", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.getProjectForOrganization.mockReset();
    mocks.getProjectForOrganization.mockResolvedValue({
      id: "project_1",
      locationCode: 2840,
      languageCode: "en",
    });
    mocks.getSavedKeywords.mockReset();
    mocks.saveKeywords.mockReset();
  });

  it("passes tags through save_keywords", async () => {
    mocks.saveKeywords.mockResolvedValue({
      success: true,
      savedKeywordIds: ["saved_1"],
    });
    const { saveKeywordsTool } = await import("./save-keywords");

    const result = await saveKeywordsTool.handler(
      {
        projectId: "project_1",
        keywords: ["technical seo"],
        tags: ["Content"],
      },
      toolExtra,
    );

    expect(mocks.saveKeywords).toHaveBeenCalledWith({
      projectId: "project_1",
      keywords: ["technical seo"],
      tags: ["Content"],
      tagMode: "append",
      locationCode: 2840,
      languageCode: "en",
    });
    expect(result.structuredContent).toMatchObject({
      savedCount: 1,
      tags: ["Content"],
      tagMode: "append",
    });
  });

  it("replaces tags through save_keywords when requested", async () => {
    mocks.saveKeywords.mockResolvedValue({
      success: true,
      savedKeywordIds: ["saved_1", "saved_2"],
    });
    const { saveKeywordsTool } = await import("./save-keywords");

    const result = await saveKeywordsTool.handler(
      {
        projectId: "project_1",
        keywords: ["semrush alternative", "semrush pricing"],
        tags: ["cluster: affordable semrush alternatives"],
        tagMode: "replace",
      },
      toolExtra,
    );

    expect(mocks.saveKeywords).toHaveBeenCalledWith({
      projectId: "project_1",
      keywords: ["semrush alternative", "semrush pricing"],
      tags: ["cluster: affordable semrush alternatives"],
      tagMode: "replace",
      locationCode: 2840,
      languageCode: "en",
    });
    expect(result.structuredContent).toMatchObject({
      savedCount: 2,
      tags: ["cluster: affordable semrush alternatives"],
      tagMode: "replace",
    });
  });

  it("rejects replace mode without replacement tags before saving", async () => {
    const { saveKeywordsTool } = await import("./save-keywords");

    await expect(() =>
      saveKeywordsTool.handler(
        {
          projectId: "project_1",
          keywords: ["semrush alternative"],
          tagMode: "replace",
        },
        toolExtra,
      ),
    ).rejects.toThrow("Replacement tags are required");
    expect(mocks.saveKeywords).not.toHaveBeenCalled();
  });

  it("filters list_saved_keywords by search and tag names", async () => {
    mocks.getSavedKeywords.mockResolvedValue({
      totalCount: 1,
      tags: [
        {
          id: "tag_1",
          name: "Content",
          normalizedName: "content",
          keywordCount: 1,
        },
      ],
      rows: [
        {
          id: "saved_1",
          keyword: "technical seo",
          searchVolume: 120,
          keywordDifficulty: 18,
          cpc: 2.5,
          tags: [{ id: "tag_1", name: "Content", normalizedName: "content" }],
        },
      ],
    });
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");

    const result = await listSavedKeywordsTool.handler(
      {
        projectId: "project_1",
        search: "technical",
        tags: ["Content"],
        limit: 50,
      },
      toolExtra,
    );

    expect(mocks.getSavedKeywords).toHaveBeenCalledWith(
      {
        projectId: "project_1",
        search: "technical",
        tagNames: ["Content"],
        page: 1,
        pageSize: 50,
        sort: "createdAt",
        order: "desc",
      },
      { organizationId: "org_123" },
    );
    expect(result.structuredContent).toMatchObject({
      totalCount: 1,
      rows: [{ keyword: "technical seo" }],
    });
    const [content] = result.content;
    expect(content).toMatchObject({ type: "text" });
    expect(content?.type === "text" ? content.text : "").toContain(
      "tags:Content",
    );
  });

  // Deterministic 179-row dataset mirroring the live SMS D1 project: stable
  // createdAt+id order, sliced by the same page/pageSize math the service
  // applies, so walking pages must reproduce the full set exactly.
  const savedDataset = Array.from({ length: 179 }, (_, i) => ({
    id: `saved_${String(i).padStart(3, "0")}`,
    keyword: `garden idea ${i}`,
    searchVolume: 100 + i,
    keywordDifficulty: 10 + (i % 30),
    cpc: 1.5,
    tags: [],
  }));

  function mockPagedDataset() {
    mocks.getSavedKeywords.mockImplementation(
      async (input: { page?: number; pageSize?: number }) => {
        const page = input.page ?? 1;
        const pageSize = input.pageSize ?? 50;
        const start = (page - 1) * pageSize;
        return {
          rows: savedDataset.slice(start, start + pageSize),
          totalCount: savedDataset.length,
          tags: [],
        };
      },
    );
  }

  it("defaults to page 1 / limit 100 and reports deterministic pagination metadata", async () => {
    mockPagedDataset();
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");

    const result = await listSavedKeywordsTool.handler(
      { projectId: "project_1" },
      toolExtra,
    );

    expect(mocks.getSavedKeywords).toHaveBeenCalledWith(
      {
        projectId: "project_1",
        search: undefined,
        tagNames: undefined,
        page: 1,
        pageSize: 100,
        sort: "createdAt",
        order: "desc",
      },
      { organizationId: "org_123" },
    );
    expect(result.structuredContent).toMatchObject({
      page: 1,
      limit: 100,
      rowCount: 100,
      totalCount: 179,
      totalPages: 2,
      hasMore: true,
      nextPage: 2,
      matchedCountScope: "project",
    });
    const text =
      result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toContain("Saved keywords (100 of 179)");
    expect(text).toContain("Page 1 of 2");
    expect(text).toContain("Continue with page=2.");
  });

  it("passes a requested page through to the tenant-authorized service", async () => {
    mockPagedDataset();
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");

    const result = await listSavedKeywordsTool.handler(
      { projectId: "project_1", page: 2, limit: 50 },
      toolExtra,
    );

    expect(mocks.getSavedKeywords).toHaveBeenCalledWith(
      {
        projectId: "project_1",
        search: undefined,
        tagNames: undefined,
        page: 2,
        pageSize: 50,
        sort: "createdAt",
        order: "desc",
      },
      { organizationId: "org_123" },
    );
    expect(result.structuredContent).toMatchObject({
      page: 2,
      limit: 50,
      rowCount: 50,
      totalPages: 4,
      hasMore: true,
      nextPage: 3,
      matchedCountScope: "project",
    });
  });

  it("walks all 179 records across fixed limit-50 pages with exact coverage and no overlap", async () => {
    mockPagedDataset();
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");

    const seenIds: string[] = [];
    const pageMeta: Array<{
      page: number;
      rowCount: number;
      hasMore: boolean;
      nextPage: number | null;
    }> = [];
    for (let page = 1; page <= 4; page++) {
      const start = (page - 1) * 50;
      const expectedRows = savedDataset.slice(start, start + 50);
      const result = await listSavedKeywordsTool.handler(
        { projectId: "project_1", page, limit: 50 },
        toolExtra,
      );
      const data = result.structuredContent;
      if (!data) throw new Error("expected structuredContent");
      // Exact per-page slice: no gap, no duplicate, stable order.
      expect(data.rows).toEqual(expectedRows);
      seenIds.push(...expectedRows.map((row) => row.id));
      const hasMore = start + 50 < 179;
      expect(data).toMatchObject({
        page,
        limit: 50,
        rowCount: expectedRows.length,
        totalPages: 4,
        hasMore,
        nextPage: hasMore ? page + 1 : null,
        matchedCountScope: "project",
      });
      pageMeta.push({
        page,
        rowCount: expectedRows.length,
        hasMore,
        nextPage: hasMore ? page + 1 : null,
      });
    }

    // Exact coverage: every row retrieved once, no duplicates across pages.
    expect(seenIds).toHaveLength(179);
    expect(new Set(seenIds).size).toBe(179);
    expect(pageMeta).toEqual([
      { page: 1, rowCount: 50, hasMore: true, nextPage: 2 },
      { page: 2, rowCount: 50, hasMore: true, nextPage: 3 },
      { page: 3, rowCount: 50, hasMore: true, nextPage: 4 },
      { page: 4, rowCount: 29, hasMore: false, nextPage: null },
    ]);
    const finalResult = await listSavedKeywordsTool.handler(
      { projectId: "project_1", page: 4, limit: 50 },
      toolExtra,
    );
    const finalText =
      finalResult.content[0]?.type === "text"
        ? finalResult.content[0].text
        : "";
    expect(finalText).toContain("final page");
  });

  it("reports the filtered match scope without implying a whole-project total", async () => {
    const filteredRows = savedDataset.slice(0, 23);
    mocks.getSavedKeywords.mockResolvedValue({
      rows: filteredRows,
      totalCount: 23,
      tags: [],
    });
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");

    const result = await listSavedKeywordsTool.handler(
      { projectId: "project_1", search: "garden", tags: ["Ideas"], limit: 50 },
      toolExtra,
    );

    expect(result.structuredContent).toMatchObject({
      totalCount: 23,
      rowCount: 23,
      page: 1,
      limit: 50,
      totalPages: 1,
      hasMore: false,
      nextPage: null,
      matchedCountScope: "filters",
    });
    // No false full total: the filtered payload never claims 179.
    expect(result.structuredContent?.totalCount).toBe(23);
    const text =
      result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toContain(
      "totalCount counts only rows matching the current filters",
    );
  });

  it("reports an empty page without pagination continuation", async () => {
    mockPagedDataset();
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");

    const result = await listSavedKeywordsTool.handler(
      { projectId: "project_1", page: 5, limit: 50 },
      toolExtra,
    );

    expect(result.structuredContent).toMatchObject({
      page: 5,
      rowCount: 0,
      hasMore: false,
      nextPage: null,
    });
    const text =
      result.content[0]?.type === "text" ? result.content[0].text : "";
    expect(text).toContain("Page 5 has no results. The last page is 4.");
  });

  it("reports rows beyond the page limit without offering an invalid continuation", async () => {
    mocks.getSavedKeywords.mockResolvedValue({
      rows: savedDataset.slice(0, 50),
      totalCount: 50_001,
      tags: [],
    });
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");
    const result = await listSavedKeywordsTool.handler(
      { projectId: "project_1", page: 1000, limit: 50 },
      toolExtra,
    );
    expect(result.structuredContent).toMatchObject({
      hasMore: true,
      nextPage: null,
      totalPages: 1001,
    });
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining("The page limit was reached"),
    });
  });

  it("bounds the page argument to a positive integer up to 1000, defaulting to 1", async () => {
    const { z: zod } = await import("zod");
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");
    const schema = zod.object(listSavedKeywordsTool.config.inputSchema);

    const defaulted = schema.safeParse({ projectId: "project_1" });
    expect(defaulted.success).toBe(true);
    if (!defaulted.success) throw new Error("expected default parse to pass");
    expect(defaulted.data.page).toBe(1);

    for (const badPage of [0, -1, 2.5, 1001, Number.MAX_SAFE_INTEGER]) {
      expect(
        schema.safeParse({ projectId: "project_1", page: badPage }).success,
      ).toBe(false);
    }
    expect(
      schema.safeParse({ projectId: "project_1", page: 1000 }).success,
    ).toBe(true);
  });

  it("emits pagination metadata that satisfies the tool's own output schema", async () => {
    mockPagedDataset();
    const { normalizeObjectSchema, safeParseAsync } =
      await import("@modelcontextprotocol/sdk/server/zod-compat.js");
    const { listSavedKeywordsTool } = await import("./list-saved-keywords");
    const schema = normalizeObjectSchema(
      listSavedKeywordsTool.config.outputSchema,
    );
    if (!schema) throw new Error("output schema did not normalize");

    const result = await listSavedKeywordsTool.handler(
      { projectId: "project_1", page: 2, limit: 50 },
      toolExtra,
    );
    const parsed = await safeParseAsync(schema, result.structuredContent);
    expect(parsed.success).toBe(true);
  });
});
