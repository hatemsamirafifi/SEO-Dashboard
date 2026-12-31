import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as SeoConfig from "@/server/lib/seo-data/config";
import type * as RuntimeEnv from "@/server/lib/runtime-env";
import type * as plannerFallback from "@/server/lib/seo-data/providers/google-ads-planner-fallback";
import { DataRouter } from "@/server/lib/seo-data/data-router";
import { createSerankingProvider } from "@/server/lib/seo-data/providers/seranking-provider";
import {
  getOrganizationSeRankingSpend,
  resetCreditGuardState,
} from "@/server/lib/seranking/credits";
import { GscApiError, GscTokenError } from "@/server/lib/gscClient";
import { research } from "./research";

const state = vi.hoisted(() => ({
  cache: new Map<string, unknown>(),
  env: new Map<string, string>(),
  transport: vi.fn<typeof fetch>(),
  getPerformance: vi.fn(),
  listResearchOpportunities: vi.fn(async () => []),
  authorizePlanner: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/seo-data", () => ({ getSeoDataRouter: () => router }));
vi.mock("@/server/lib/seo-data/config", async (importOriginal) => ({
  ...(await importOriginal<typeof SeoConfig>()),
  getProviderFeatureFlags: async () => ({
    routerEnabled: true,
    serankingEnabled: true,
    dataforseoEnabled: false,
    gscEnabled: state.env.get("GOOGLE_SEARCH_CONSOLE_ENABLED") === "true",
    googleAdsEnabled: state.env.get("GOOGLE_ADS_ENABLED") === "true",
    bingWebmasterEnabled: false,
    localCrawlerEnabled: true,
  }),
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
  getOptionalEnvValue: async (key: string) => state.env.get(key),
}));
vi.mock("@/server/features/settings/services/SeRankingSettingsService", () => ({
  resolveEffectiveSeRankingConfig: async () => ({
    provider: "seranking",
    configured: true,
    enabled: true,
    circuitBreakerEnabled: true,
    maxRetries: 0,
    apiKey: "test-key-never-logged",
    baseUrl: "https://api.seranking.com",
    source: "organization",
    priority: 1,
  }),
}));
vi.mock("@/server/features/gsc/services/GscService", () => ({
  GscService: { getPerformance: state.getPerformance },
}));
vi.mock(
  "@/server/lib/seo-data/providers/google-ads-planner-fallback",
  async (importOriginal) => ({
    ...(await importOriginal<typeof plannerFallback>()),
    authorizePlannerResearchFallback: state.authorizePlanner,
  }),
);
vi.mock(
  "@/server/features/keywords/repositories/KeywordResearchRepository",
  () => ({
    KeywordResearchRepository: {
      listResearchOpportunities: state.listResearchOpportunities,
      upsertKeywordMetric: vi.fn(async () => {}),
    },
  }),
);

const router = new DataRouter();
router.register(createSerankingProvider());

const customer = {
  organizationId: "org_audit",
  projectId: "proj_eg",
  userId: "user_audit",
  userEmail: "audit@example.test",
};

function requestUrl(input: string | Request | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function discoveryCalls() {
  return state.transport.mock.calls.filter(([url]) =>
    requestUrl(url).includes("/v1/keywords/"),
  );
}

function activeTrialSubscription(unitsLeft = 99600) {
  return Response.json({
    subscription_info: {
      status: "active",
      start_date: "2026-12-23 00:53:06",
      expiraton_date: "2027-01-06 00:53:06",
      units_limit: 100000,
      units_left: unitsLeft,
    },
  });
}

describe("SE Ranking credit & keyword research root-cause audit regressions", () => {
  beforeEach(() => {
    resetCreditGuardState();
    state.cache.clear();
    state.env.clear();
    state.env.set("SERANKING_KEYWORD_RESEARCH_CREDIT_CAP", "500");
    state.env.set("GOOGLE_ADS_ENABLED", "false");
    state.env.set("GOOGLE_SEARCH_CONSOLE_ENABLED", "true");
    state.transport.mockReset();
    state.getPerformance.mockReset();
    state.listResearchOpportunities.mockReset().mockResolvedValue([]);
    state.authorizePlanner.mockReset();
    vi.stubGlobal("fetch", state.transport);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("blocks locally with local_budget_limit when SERANKING_KEYWORD_RESEARCH_CREDIT_CAP is unset", async () => {
    state.env.delete("SERANKING_KEYWORD_RESEARCH_CREDIT_CAP");
    state.getPerformance.mockRejectedValue(
      new GscTokenError("OAuth token expired"),
    );

    const result = await research(
      {
        projectId: "proj_eg",
        keywords: ["أنظمة التدفئة"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 5,
        mode: "auto",
        clickstream: false,
      },
      customer,
    );

    expect(state.transport).not.toHaveBeenCalled();
    expect(result.diagnostics.sourceAttempts[0]).toMatchObject({
      provider: "seranking",
      status: "local_budget_limit",
    });
    expect(result.diagnostics.sourceAttempts[0]?.reason).toContain(
      "SERANKING_KEYWORD_RESEARCH_CREDIT_CAP",
    );
    expect(
      result.diagnostics.sourceAttempts.find((a) => a.provider === "gsc"),
    ).toMatchObject({
      status: "auth_error",
      reason:
        "Search Console OAuth grant expired or revoked; reconnect Google Search Console",
    });
    expect(
      result.diagnostics.sourceAttempts.find(
        (a) => a.provider === "google_ads",
      ),
    ).toMatchObject({
      status: "skipped",
      reason: "Google Ads provider is disabled (GOOGLE_ADS_ENABLED=false)",
    });
  });

  it("blocks locally with local_budget_limit when monthly cap is exceeded without calling discovery", async () => {
    state.env.set("SERANKING_MONTHLY_CREDIT_CAP", "30");
    state.transport.mockResolvedValue(activeTrialSubscription(99600));
    state.getPerformance.mockResolvedValue({
      siteUrl: "https://example.com/",
      connectedBy: null,
      request: { startDate: "2026-09-01", endDate: "2026-12-01" },
      rows: [],
    });

    const result = await research(
      {
        projectId: "proj_eg",
        keywords: ["عطور رجالية"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 5,
        mode: "suggestions",
        clickstream: false,
      },
      customer,
    );

    expect(discoveryCalls()).toHaveLength(0);
    expect(result.diagnostics.sourceAttempts[0]).toMatchObject({
      provider: "seranking",
      status: "local_budget_limit",
    });
    expect(result.diagnostics.sourceAttempts[0]?.reason).toContain(
      "monthly credit limit",
    );
  });

  it("succeeds for Arabic Egypt discovery with 99,600 active credits and reuses cache with 0 extra credits", async () => {
    state.transport.mockImplementation(async (url) => {
      if (requestUrl(url).includes("/account/subscription")) {
        return activeTrialSubscription(99600);
      }
      return Response.json({
        total: 5,
        keywords: Array.from({ length: 5 }, (_, i) => ({
          keyword: `عطور رجالية ${i + 1}`,
          volume: 1000 - i * 100,
          cpc: 0.5,
          difficulty: 20 + i,
          competition: 0.4,
          intents: ["C"],
          history_trend: { "2026-11-01": 1000 - i * 100 },
        })),
      });
    });

    const first = await research(
      {
        projectId: "proj_eg",
        keywords: ["عطور رجالية"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 5,
        mode: "suggestions",
        clickstream: false,
      },
      customer,
    );

    expect(first.rows).toHaveLength(5);
    expect(first.diagnostics.sourceAttempts[0]).toMatchObject({
      provider: "seranking",
      status: "available",
      fromCache: false,
    });
    expect(discoveryCalls()).toHaveLength(1);
    expect(requestUrl(discoveryCalls()[0][0])).toContain("source=eg");
    expect(getOrganizationSeRankingSpend("org_audit")).toBe(50);

    // Cache hit still succeeds even if the local cap is later unset.
    state.env.delete("SERANKING_KEYWORD_RESEARCH_CREDIT_CAP");
    const second = await research(
      {
        projectId: "proj_eg",
        keywords: ["عطور رجالية"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 5,
        mode: "suggestions",
        clickstream: false,
      },
      customer,
    );

    expect(second.rows).toHaveLength(5);
    expect(second.diagnostics.fromCache).toBe(true);
    expect(discoveryCalls()).toHaveLength(1);
    expect(getOrganizationSeRankingSpend("org_audit")).toBe(50);
  });

  it("reports credit_limit on real provider credit exhaustion (units_left: 0 and HTTP 402)", async () => {
    state.transport.mockImplementation(async (url) => {
      if (requestUrl(url).includes("/account/subscription")) {
        return activeTrialSubscription(0);
      }
      return Response.json({ message: "Insufficient units" }, { status: 402 });
    });
    state.getPerformance.mockResolvedValue({
      siteUrl: "https://example.com/",
      connectedBy: null,
      request: { startDate: "2026-09-01", endDate: "2026-12-01" },
      rows: [],
    });

    const zeroUnits = await research(
      {
        projectId: "proj_eg",
        keywords: ["عطور فخمة"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 5,
        mode: "suggestions",
        clickstream: false,
      },
      customer,
    );
    expect(discoveryCalls()).toHaveLength(0);
    expect(zeroUnits.diagnostics.sourceAttempts[0]).toMatchObject({
      provider: "seranking",
      status: "credit_limit",
    });

    resetCreditGuardState();
    state.transport.mockImplementation(async (url) => {
      if (requestUrl(url).includes("/account/subscription")) {
        return activeTrialSubscription(99600);
      }
      return Response.json({ message: "Insufficient units" }, { status: 402 });
    });
    const http402 = await research(
      {
        projectId: "proj_eg",
        keywords: ["عطور شتوية"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 5,
        mode: "suggestions",
        clickstream: false,
      },
      customer,
    );
    expect(discoveryCalls()).toHaveLength(1);
    expect(http402.diagnostics.sourceAttempts[0]).toMatchObject({
      provider: "seranking",
      status: "credit_limit",
    });
  });

  it("distinguishes provider 401 auth_error, 403 permission_denied, and 429 rate_limited", async () => {
    state.getPerformance.mockResolvedValue({
      siteUrl: "https://example.com/",
      connectedBy: null,
      request: { startDate: "2026-09-01", endDate: "2026-12-01" },
      rows: [],
    });

    const cases = [
      { kw: "عطور 401", status: 401, expected: "auth_error" },
      { kw: "عطور 403", status: 403, expected: "permission_denied" },
      { kw: "عطور 429", status: 429, expected: "rate_limited" },
    ] as const;

    for (const c of cases) {
      resetCreditGuardState();
      state.transport.mockImplementation(async (url) => {
        if (requestUrl(url).includes("/account/subscription")) {
          return activeTrialSubscription(99600);
        }
        return Response.json(
          { message: `HTTP ${c.status}` },
          { status: c.status },
        );
      });

      const res = await research(
        {
          projectId: "proj_eg",
          keywords: [c.kw],
          locationCode: 2818,
          languageCode: "ar",
          resultLimit: 5,
          mode: "suggestions",
          clickstream: false,
        },
        customer,
      );
      expect(res.diagnostics.sourceAttempts[0]).toMatchObject({
        provider: "seranking",
        status: c.expected,
      });
    }
  });

  it("reports accurate Google Ads fallback skip reasons when disabled vs enabled", async () => {
    state.transport.mockImplementation(async (url) => {
      if (requestUrl(url).includes("/account/subscription")) {
        return activeTrialSubscription(99600);
      }
      return Response.json({ total: 0, keywords: [] });
    });
    state.getPerformance.mockRejectedValue(
      new GscApiError(403, "Search Console denied access", "forbidden"),
    );

    // Provider enabled, automatic fallback flag disabled
    state.env.set("GOOGLE_ADS_ENABLED", "true");
    state.env.set("GOOGLE_ADS_KEYWORD_RESEARCH_FALLBACK_ENABLED", "false");
    const disabledFallback = await research(
      {
        projectId: "proj_eg",
        keywords: ["كلمة غير موجودة"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 5,
        mode: "suggestions",
        clickstream: false,
      },
      customer,
    );
    expect(
      disabledFallback.diagnostics.sourceAttempts.find(
        (a) => a.provider === "google_ads",
      ),
    ).toMatchObject({
      status: "skipped",
      reason: "Automatic Keyword Planner fallback is disabled",
    });
    expect(
      disabledFallback.diagnostics.sourceAttempts.find(
        (a) => a.provider === "gsc",
      ),
    ).toMatchObject({
      status: "permission_denied",
      reason:
        "Connected Google account lacks verified Search Console permission for this property",
    });

    // Both enabled: fallback is attempted after confirmed empty SE Ranking coverage
    state.env.set("GOOGLE_ADS_KEYWORD_RESEARCH_FALLBACK_ENABLED", "true");
    state.authorizePlanner.mockRejectedValue(
      new Error("Google Ads not connected"),
    );
    const enabledFallback = await research(
      {
        projectId: "proj_eg",
        keywords: ["كلمة ثانية"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 5,
        mode: "suggestions",
        clickstream: false,
      },
      customer,
    );
    expect(state.authorizePlanner).toHaveBeenCalledTimes(1);
    expect(
      enabledFallback.diagnostics.sourceAttempts.find(
        (a) => a.provider === "google_ads",
      )?.status,
    ).not.toBe("skipped");
  });

  it("classifies DNS/network/timeout failures as network_error distinctly from auth_error and permission_denied", async () => {
    state.transport.mockImplementation(async (url) => {
      if (requestUrl(url).includes("/account/subscription")) {
        return activeTrialSubscription(99600);
      }
      throw new TypeError("fetch failed: DNS lookup failed");
    });
    state.getPerformance.mockRejectedValue(
      new GscTokenError(
        "Could not mint a Search Console access token",
        new Error("Temporary failure in name resolution: accounts.google.com"),
      ),
    );

    const res = await research(
      {
        projectId: "proj_eg",
        keywords: ["أنظمة التدفئة للمباني السكنية متعددة الوحدات"],
        locationCode: 2818,
        languageCode: "ar",
        resultLimit: 150,
        mode: "auto",
        clickstream: false,
      },
      customer,
    );

    expect(
      res.diagnostics.sourceAttempts.find((a) => a.provider === "seranking"),
    ).toMatchObject({
      status: "network_error",
      reason: "Network or DNS failure reaching provider; retry shortly",
    });
    expect(
      res.diagnostics.sourceAttempts.find((a) => a.provider === "gsc"),
    ).toMatchObject({
      status: "network_error",
      reason: "Network or DNS failure reaching provider; retry shortly",
    });
  });

  it("supports exact Flier Heat auto parameters (Egypt/Arabic, limit 150) with empty coverage, cache hit, and concurrent single-flight dedup", async () => {
    state.transport.mockImplementation(async (url) => {
      if (requestUrl(url).includes("/account/subscription")) {
        return activeTrialSubscription(99600);
      }
      await new Promise((r) => setTimeout(r, 25));
      return Response.json({ total: 0, keywords: [] });
    });
    state.getPerformance.mockResolvedValue({
      siteUrl: "https://flierheat.com/",
      connectedBy: null,
      request: { startDate: "2026-09-27", endDate: "2026-12-23" },
      rows: [],
    });

    const input = {
      projectId: "08012b42-1c82-49c0-ba9d-26c3d04f17c4",
      keywords: ["أنظمة التدفئة للمباني السكنية متعددة الوحدات"],
      locationCode: 2818,
      languageCode: "ar",
      resultLimit: 150,
      mode: "auto" as const,
      clickstream: false,
    };

    const flierCustomer = {
      ...customer,
      projectId: input.projectId,
    };

    // Fire two identical concurrent requests — single-flight prevents duplicate paid calls
    const [r1, r2] = await Promise.all([
      research(input, flierCustomer),
      research(input, flierCustomer),
    ]);

    expect(
      discoveryCalls().map(([u]) => new URL(requestUrl(u)).pathname),
    ).toEqual(["/v1/keywords/similar", "/v1/keywords/related"]);
    for (const [u] of discoveryCalls()) {
      expect(new URL(requestUrl(u)).searchParams.get("source")).toBe("eg");
      // SERANKING_KEYWORD_RESEARCH_CREDIT_CAP=500 caps discovery at 50 rows (500 credits max)
      expect(Number(new URL(requestUrl(u)).searchParams.get("limit"))).toBe(50);
    }
    expect(r1.diagnostics.coverage).toBe("empty");
    expect(r2.diagnostics.coverage).toBe("empty");
    expect(getOrganizationSeRankingSpend("org_audit")).toBe(0);

    // Repeat call hits negative cache (0 extra discovery calls)
    const r3 = await research(input, flierCustomer);
    expect(discoveryCalls()).toHaveLength(2);
    expect(
      r3.diagnostics.sourceAttempts.filter((a) => a.provider === "seranking"),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "suggestions",
          status: "no_coverage",
          fromCache: true,
        }),
      ]),
    );
  });

  it("routes all supported keyword research modes cleanly on Egypt/Arabic", async () => {
    const modeToPath: Array<{
      mode:
        | "suggestions"
        | "similar"
        | "related"
        | "questions"
        | "longtail"
        | "ideas";
      expectedPath: string;
    }> = [
      { mode: "suggestions", expectedPath: "/v1/keywords/similar" },
      { mode: "similar", expectedPath: "/v1/keywords/similar" },
      { mode: "ideas", expectedPath: "/v1/keywords/similar" },
      { mode: "related", expectedPath: "/v1/keywords/related" },
      { mode: "questions", expectedPath: "/v1/keywords/questions" },
      { mode: "longtail", expectedPath: "/v1/keywords/longtail" },
    ];

    state.getPerformance.mockResolvedValue({
      siteUrl: "https://flierheat.com/",
      connectedBy: null,
      request: { startDate: "2026-09-27", endDate: "2026-12-23" },
      rows: [],
    });

    for (const { mode, expectedPath } of modeToPath) {
      resetCreditGuardState();
      state.cache.clear();
      state.transport.mockReset();
      state.transport.mockImplementation(async (url) => {
        if (requestUrl(url).includes("/account/subscription")) {
          return activeTrialSubscription(99600);
        }
        if (mode === "longtail") {
          return Response.json({ total: 1, keywords: [`عطور ${mode}`] });
        }
        return Response.json({
          total: 1,
          keywords: [
            {
              keyword: `عطور ${mode}`,
              volume: 100,
              cpc: 0.5,
              difficulty: 20,
              competition: 0.3,
              intents: ["C"],
            },
          ],
        });
      });

      const res = await research(
        {
          projectId: "proj_eg",
          keywords: [`بذرة ${mode}`],
          locationCode: 2818,
          languageCode: "ar",
          resultLimit: 5,
          mode,
          clickstream: false,
        },
        customer,
      );

      expect(res.rows).toHaveLength(1);
      expect(discoveryCalls()).toHaveLength(1);
      expect(new URL(requestUrl(discoveryCalls()[0][0])).pathname).toBe(
        expectedPath,
      );
      expect(
        new URL(requestUrl(discoveryCalls()[0][0])).searchParams.get("source"),
      ).toBe("eg");
    }
  });
});
