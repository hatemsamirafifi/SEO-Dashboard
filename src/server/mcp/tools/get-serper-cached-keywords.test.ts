import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/mcp/project-auth", () => ({
  withMcpProjectAuth:
    (fn: (args: unknown, ctx: unknown) => Promise<unknown>) =>
    (args: unknown, ctx: unknown) =>
      fn(args, ctx),
}));

const mocks = vi.hoisted(() => ({
  listCached: vi.fn(),
}));

vi.mock(
  "@/server/features/keywords/services/research/serper-discovery",
  () => ({
    listCachedSerperAutocompleteForProject: mocks.listCached,
  }),
);

import { getSerperCachedKeywordsTool } from "./get-serper-cached-keywords";

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  structuredContent: {
    cached: boolean;
    creditsConsumed: number;
    items: Array<Record<string, unknown>>;
    seedEvidence: Record<string, unknown> | null;
    seedSerp: Record<string, unknown> | null;
    relatedSearches: Array<Record<string, unknown>>;
    peopleAlsoAsk: Array<Record<string, unknown>>;
    capabilityMatrix: Array<Record<string, unknown>>;
    enrichmentProposals: Array<{
      provider: string;
      authorizationRequired: boolean;
      autoExecute: boolean;
    }>;
    competitorContext: Record<string, unknown>;
    competitorContextStatus: string;
    competitorContextSource: string;
    competitorDomains: string[];
    readOnlyNote: string;
  };
};

describe("get_serper_cached_keywords SAM tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function seedCachedSnapshot(): void {
    mocks.listCached.mockResolvedValue([
      {
        seedKeyword: "إنشاء ملاعب صناعية",
        normalizedQuery: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        gl: "eg",
        hl: "ar",
        suggestions: [
          {
            value: "تكلفة إنشاء ملعب كرة قدم نجيل صناعي",
            type: "QUERY",
            relevance: 950,
          },
        ],
        fetchedAt: "2026-11-26T00:00:00.000Z",
        source: "serper",
        fromCache: true,
      },
    ]);
  }

  async function runTool(args: Record<string, unknown>): Promise<ToolResult> {
    return (await getSerperCachedKeywordsTool.handler(
      {
        projectId: "proj_1",
        locationCode: 2818,
        languageCode: "ar",
        limit: 25,
        ...args,
      },
      {
        auth: { organizationId: "org_1", userId: "user_1" },
        baseUrl: "http://localhost:3101",
      } as never,
    )) as unknown as ToolResult;
  }

  it("reads cached Serper Autocomplete + extended intelligence at 0 credits without auto-executing enrichment", async () => {
    seedCachedSnapshot();

    const res = await runTool({});

    expect(res.structuredContent.cached).toBe(true);
    expect(res.structuredContent.creditsConsumed).toBe(0);
    expect(res.structuredContent.items).toHaveLength(1);
    expect(res.structuredContent.items[0]?.searchVolume).toBeNull();
    expect(res.structuredContent.items[0]?.keywordDifficulty).toBeNull();
    expect(res.structuredContent.items[0]?.source).toBe("serper_autocomplete");
    expect(
      res.structuredContent.items[0]?.projectRelevanceCategory,
    ).toBeTruthy();
    expect(res.structuredContent.items[0]?.metricSources).toBeTruthy();
    expect(res.structuredContent.items[0]?.competitorBestPosition).toBeNull();
    expect(res.structuredContent.items[0]?.projectPosition).toBeNull();
    expect(res.structuredContent.items[0]?.attribution).toEqual([
      {
        source: "serper",
        keyword: "تكلفة إنشاء ملعب كرة قدم نجيل صناعي",
        observedAt: "2026-11-26T00:00:00.000Z",
        cacheStatus: "hit",
        confidence: "observed",
      },
    ]);
    expect(res.structuredContent.items[0]?.fetchedAt).toBeTruthy();
    expect(
      res.structuredContent.capabilityMatrix.length,
    ).toBeGreaterThanOrEqual(5);
    expect(
      res.structuredContent.enrichmentProposals.every(
        (p) => p.authorizationRequired && !p.autoExecute,
      ),
    ).toBe(true);
  });

  it("exposes competitor context (unavailable when the project has none), seed SERP evidence, and a read-only note", async () => {
    seedCachedSnapshot();

    const res = await runTool({});

    expect(res.structuredContent.competitorContextStatus).toBe("unavailable");
    expect(res.structuredContent.competitorContextSource).toBe("none");
    expect(res.structuredContent.competitorDomains).toEqual([]);
    expect(res.structuredContent.competitorContext).toEqual({
      status: "unavailable",
      source: "none",
      domains: [],
      reason: "No competitor domains configured or cached for this project.",
    });
    expect(res.structuredContent.readOnlyNote).toContain("Cache-only");
    expect(res.structuredContent.readOnlyNote).toContain("0 credits");
    expect(res.structuredContent.seedSerp).toMatchObject({
      keyword: "إنشاء ملاعب صناعية",
      foundInCache: false,
    });
    const text = res.content[0]?.text ?? "";
    expect(text).toContain("Competitor context: unavailable/none");
    expect(text).toContain("0 credits spent");
    // Cache-only: no enrichment was ever auto-executed or auto-saved.
    expect(
      res.structuredContent.enrichmentProposals.every((p) => !p.autoExecute),
    ).toBe(true);
  });

  it("resolves explicit user-supplied competitor domains, normalized, without the target domain", async () => {
    seedCachedSnapshot();

    const res = await runTool({
      competitorDomains: [
        "  https://WWW.Turf-Egypt.com:8443/path ",
        "turf-ms.com.",
        "items.json",
      ],
    });

    expect(res.structuredContent.competitorContextStatus).toBe("resolved");
    expect(res.structuredContent.competitorContextSource).toBe("explicit");
    expect(res.structuredContent.competitorDomains).toEqual([
      "turf-egypt.com",
      "turf-ms.com",
    ]);
    const text = res.content[0]?.text ?? "";
    expect(text).toContain("Competitor context: resolved/explicit");
    expect(text).toContain("turf-egypt.com");
  });

  it("reports unavailable/explicit when all supplied competitor inputs are invalid", async () => {
    seedCachedSnapshot();

    const res = await runTool({
      competitorDomains: ["competitors", "ملاعب صناعية"],
    });

    expect(res.structuredContent.competitorContextStatus).toBe("unavailable");
    expect(res.structuredContent.competitorContextSource).toBe("explicit");
    expect(res.structuredContent.competitorDomains).toEqual([]);
    expect(res.structuredContent.competitorContext).toMatchObject({
      status: "unavailable",
      source: "explicit",
      domains: [],
    });
  });

  it("keeps an empty competitor-context payload in the no-cache response", async () => {
    mocks.listCached.mockResolvedValue([]);

    const res = await runTool({ query: "لا يوجد شيئ" });

    expect(res.structuredContent.cached).toBe(false);
    expect(res.structuredContent.competitorContextStatus).toBe("unavailable");
    expect(res.structuredContent.competitorContextSource).toBe("none");
    expect(res.structuredContent.readOnlyNote).toContain("auto-enrich");
  });
});
