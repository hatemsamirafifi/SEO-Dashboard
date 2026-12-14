import type * as SeoConfig from "@/server/lib/seo-data/config";
import type * as RuntimeEnv from "@/server/lib/runtime-env";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DataRouter } from "@/server/lib/seo-data/data-router";
import { createSerankingProvider } from "@/server/lib/seo-data/providers/seranking-provider";
import {
  resetCreditGuardState,
  getOrganizationSeRankingSpend,
} from "@/server/lib/seranking/credits";
import {
  getKeywordResearchSeedMetrics,
  enrichKeywordResearchCandidates,
} from "./market-metrics";

const state = vi.hoisted(() => ({
  cache: new Map<string, unknown>(),
  budget: undefined as string | undefined,
  transport: vi.fn<typeof fetch>(),
}));

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@/server/lib/seo-data", () => ({ getSeoDataRouter: () => router }));
vi.mock("@/server/lib/seo-data/config", async (importOriginal) => ({
  ...(await importOriginal<typeof SeoConfig>()),
  getProviderFeatureFlags: async () => ({
    routerEnabled: true,
    serankingEnabled: true,
  }),
  isProviderEnabled: (name: string) => name === "seranking",
  getCacheTtl: async () => 3600,
}));
vi.mock("@/server/lib/r2-cache", () => ({
  buildCacheKey: async (name: string, input: unknown) =>
    `${name}:${JSON.stringify(input)}`,
  getCached: async (key: string) => state.cache.get(key) ?? null,
  setCached: async (key: string, data: unknown) => {
    state.cache.set(key, data);
  },
}));
vi.mock("@/server/lib/runtime-env", async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeEnv>()),
  getOptionalEnvValue: async (key: string) =>
    key === "SERANKING_KEYWORD_RESEARCH_CREDIT_CAP" ? state.budget : undefined,
}));
vi.mock("@/server/features/settings/services/SeRankingSettingsService", () => ({
  resolveEffectiveSeRankingConfig: async () => ({
    configured: true,
    enabled: true,
    apiKey: "fixture-key",
  }),
}));

const router = new DataRouter();
router.register(createSerankingProvider());

const keyword = "إنشاء ملاعب صناعية";
const market = { projectId: "project", locationCode: 2818, languageCode: "ar" };
const customer = {
  organizationId: "org",
  projectId: "project",
  userId: "user",
  userEmail: "fixture@example.test",
};

function requestUrl(input: string | Request | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function exportBody(): unknown {
  const body = exportCalls()[0]?.[1]?.body;
  if (typeof body !== "string") throw new Error("Expected a JSON export body");
  return JSON.parse(body);
}

function exportCalls() {
  return state.transport.mock.calls.filter(([url]) =>
    requestUrl(url).includes("/v1/keywords/export"),
  );
}

beforeEach(() => {
  resetCreditGuardState();
  state.cache.clear();
  state.budget = undefined;
  state.transport.mockReset();
  vi.stubGlobal("fetch", state.transport);
  state.transport.mockImplementation(async (url) => {
    if (requestUrl(url).includes("/account/subscription")) {
      return Response.json({
        status: "active",
        units_left: 500,
        units_limit: 500,
      });
    }
    if (requestUrl(url).includes("/keywords/export")) {
      return Response.json([
        {
          keyword,
          is_data_found: true,
          volume: 0,
          difficulty: 23,
          cpc: 0,
          competition: 0,
          intents: ["L", "C"],
          history_trend: { "2026-09-01": 0 },
        },
      ]);
    }
    return Response.json({ total: 0, keywords: [] });
  });
});

describe("SE Ranking market metrics", () => {
  it("requires an approved cap before any uncached export", async () => {
    expect(
      await getKeywordResearchSeedMetrics({ ...market, keyword }, customer),
    ).toMatchObject({ metricsStatus: "budget_required", row: null });
    expect(state.transport).not.toHaveBeenCalled();
  });

  it("loads the Egypt seed with zero metrics and reuses its cache without approval", async () => {
    state.budget = "100";
    const result = await getKeywordResearchSeedMetrics(
      { ...market, keyword },
      customer,
    );
    expect(result).toMatchObject({
      metricsStatus: "available",
      exactMatchFound: true,
      row: {
        searchVolume: 0,
        cpc: 0,
        competition: 0,
        keywordDifficulty: 23,
        providerIntents: ["local", "commercial"],
        trend: [{ year: 2026, month: 9, searchVolume: 0 }],
      },
    });
    expect(exportCalls()).toHaveLength(1);
    expect(exportCalls()[0]?.[0]).toMatch(/\/v1\/keywords\/export\?source=eg$/);
    expect(exportBody()).toEqual({
      keywords: [keyword],
    });
    expect(getOrganizationSeRankingSpend("org")).toBe(100);
    state.budget = undefined;
    expect(
      await getKeywordResearchSeedMetrics({ ...market, keyword }, customer),
    ).toMatchObject({ metricsStatus: "available", fromCache: true });
    expect(exportCalls()).toHaveLength(1);
  });

  it("keeps exact metrics independent when both discovery endpoints are empty", async () => {
    state.budget = "100";
    for (const source of ["similar", "related"]) {
      const discovery = await router.route({
        dataType: "keyword_ideas",
        keyword,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        billingCustomer: customer,
        onlyProvider: "seranking",
        seRankingResearchCredits: 10,
        constraints: {
          source,
          limit: 1,
          keywordResearchAction: "discovery-v1",
        },
      });
      expect(discovery.data).toEqual([]);
    }
    expect(getOrganizationSeRankingSpend("org")).toBe(0);
    expect(
      await getKeywordResearchSeedMetrics({ ...market, keyword }, customer),
    ).toMatchObject({
      metricsStatus: "available",
      row: { keywordDifficulty: 23 },
    });
    expect(getOrganizationSeRankingSpend("org")).toBe(100);
    expect(exportCalls()).toHaveLength(1);
  });

  it("does not retry a failed billable POST", async () => {
    state.budget = "100";
    state.transport.mockResolvedValueOnce(
      Response.json({ status: "active", units_left: 500, units_limit: 500 }),
    );
    state.transport.mockResolvedValueOnce(
      Response.json({ error: "upstream" }, { status: 500 }),
    );
    expect(
      await getKeywordResearchSeedMetrics({ ...market, keyword }, customer),
    ).toMatchObject({ metricsStatus: "unavailable", row: null });
    expect(exportCalls()).toHaveLength(1);
    // Ambiguous dispatched HTTP 500: the 100 reserved credits are held
    // conservatively as `uncertain` — never released back into the budget
    // pool (the upstream server may still have committed the charge).
    expect(getOrganizationSeRankingSpend("org")).toBe(100);
  });

  it("uses Saudi scope and a separate cache for bulk lookups", async () => {
    state.budget = "100";
    const saudi = { ...market, locationCode: 2682 };
    await getKeywordResearchSeedMetrics({ ...saudi, keyword }, customer);
    const result = await enrichKeywordResearchCandidates(
      { ...saudi, keywords: [keyword, keyword] },
      customer,
    );
    expect(result.rows).toHaveLength(1);
    expect(exportCalls()).toHaveLength(2);
    for (const [url] of exportCalls()) expect(url).toMatch(/source=sa$/);
    expect(getOrganizationSeRankingSpend("org")).toBe(200);
    const reread = await enrichKeywordResearchCandidates(
      { ...saudi, keywords: [keyword] },
      customer,
    );
    expect(reread.fromCache).toBe(true);
    expect(exportCalls()).toHaveLength(2);
  });

  it("keeps Arab letter variants separate for exact lookups", async () => {
    state.budget = "100";
    const variant = "انشاء ملاعب صناعية";
    expect(
      await getKeywordResearchSeedMetrics(
        { ...market, keyword: variant },
        customer,
      ),
    ).toMatchObject({
      keyword: variant,
      metricsStatus: "missing_from_provider",
      row: null,
    });
    expect(exportBody()).toEqual({
      keywords: [variant],
    });
  });

  it("runs at most one 100-keyword batch under a 100-credit authorization", async () => {
    state.budget = "100";
    const keywords = Array.from(
      { length: 101 },
      (_, index) => `إنشاء ملعب ${index}`,
    );
    const result = await enrichKeywordResearchCandidates(
      { ...market, keywords },
      customer,
    );
    expect(exportCalls()).toHaveLength(1);
    expect(exportBody()).toEqual({
      keywords: keywords.toSorted().slice(0, 100),
    });
    expect(result.checkedKeywords).toHaveLength(100);
    expect(result.status).toBe("budget_required");
    expect(getOrganizationSeRankingSpend("org")).toBe(100);
  });

  it("treats is_data_found false as missing even when the provider has zero placeholders", async () => {
    state.budget = "100";
    state.transport.mockResolvedValueOnce(
      Response.json({ status: "active", units_left: 500, units_limit: 500 }),
    );
    state.transport.mockResolvedValueOnce(
      Response.json([
        {
          keyword,
          is_data_found: false,
          volume: 0,
          difficulty: 0,
          cpc: 0,
          intents: ["C"],
        },
      ]),
    );
    expect(
      await getKeywordResearchSeedMetrics({ ...market, keyword }, customer),
    ).toMatchObject({
      metricsStatus: "missing_from_provider",
      exactMatchFound: false,
      row: null,
    });
    expect(getOrganizationSeRankingSpend("org")).toBe(100);
  });
});
