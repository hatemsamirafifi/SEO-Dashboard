import * as offlineSuiteMocks from "./offline-suite-mocks";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { assertKeywordPlannerEndpointAllowed } from "@/server/lib/google-ads-keyword-planner/client";
import { mintReadOnlyPlannerAccessToken } from "@/server/lib/google-ads-keyword-planner/auth";
const { envHolder, mocks, resetOfflineMockState } = offlineSuiteMocks;
import {
  previewSelectiveMetricEnrichment,
  selectProviderForPreview,
} from "../selective-enrichment-preview";
import { getSerperCachedKeywordsTool } from "@/server/mcp/tools/get-serper-cached-keywords";
import {
  historicalMetricsRow,
  makeFetchFunction,
  offlineMangoolsClient,
  plannerDeps,
  seedPlannerCache,
  startOfflineMiniflareR2,
  storeKeywordPlannerConfig,
} from "./offline-suite-shared";
import { computeKeywordPlannerAccountHash } from "@/server/lib/google-ads-keyword-planner/types";

const SMS_PROJECT = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
let accountSequence = 0;

async function storeConfig(
  organizationId: string,
): Promise<{ customerId: string; accountHash: string }> {
  accountSequence += 1;
  const customerId = String(300000000 + accountSequence).padStart(10, "0");
  await storeKeywordPlannerConfig(mocks.settingsDb, organizationId, {
    enabled: true,
    customerId,
    grantAccountId: `grant-${customerId}`,
    grantUserId: "user_offline",
    billingCurrencyCode: "AED",
    cloudApiReadyRecorded: true,
    accessLevelRecorded: "STANDARD",
    keywordPlanningPermissionRecorded: true,
    rateLimitSpacingMs: 0,
  });
  const accountHash = await computeKeywordPlannerAccountHash({
    customerId,
    loginCustomerId: null,
    grantAccountId: `grant-${customerId}`,
  });
  return { customerId, accountHash };
}

type SamToolResult = {
  structuredContent: {
    googleAdsKeywordPlannerCache: Record<string, unknown>;
    items: Array<Record<string, unknown>>;
    enrichmentProposals: Array<Record<string, unknown>>;
    creditsConsumed: number;
  };
};

describe("Independent Google Ads Keyword Planner — Brief 2 offline suite (Part B2: SAM & regression)", () => {
  let disposeProxy: (() => Promise<void>) | null = null;
  beforeAll(async () => {
    const started = await startOfflineMiniflareR2();
    envHolder.env = started.env as never;
    disposeProxy = started.dispose;
  }, 180_000);
  afterAll(async () => {
    envHolder.env = {};
    await disposeProxy?.();
  });
  beforeEach(() => {
    resetOfflineMockState();
  });

  it("scenario 16: preview marks organic KD unsupported_by_provider when the planner is selected", async () => {
    const org = "org_kd_unsupported";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await storeConfig(org);
    const attempt = await previewSelectiveMetricEnrichment(
      {
        projectId: SMS_PROJECT,
        locationCode: 2818,
        languageCode: "ar",
        keywords: ["ملاعب صناعية اسوان"],
        fields: ["keywordDifficulty", "searchVolume"],
        provider: "google_ads_keyword_planner",
      },
      { organizationId: org },
      plannerDeps(
        makeFetchFunction([{ status: 200, body: { results: [] } }]).fetchFn,
      ),
    );
    expect(
      attempt.providerAssessments.google_ads_keyword_planner.unsupportedFields,
    ).toContain("keywordDifficulty");
    expect(attempt.warnings.join("\n")).toContain(
      "does not supply Organic Keyword Difficulty",
    );
    expect(
      attempt.items.some(
        (item) =>
          item.fieldStatus.keywordDifficulty === "unsupported_by_provider",
      ),
    ).toBe(true);
  });

  it("scenario 17: SAM get_serper_cached_keywords reads the shared planner cache — 0 API ops, no Ads connection, zero secret leakage", async () => {
    const org = "org_sam_planner";
    const { customerId, accountHash } = await storeConfig(org);
    const keyword = "منتجات ملاعب صناعية الرياض";
    mocks.serperSnapshots = [
      {
        seedKeyword: keyword,
        normalizedQuery: keyword,
        locationCode: 2818,
        gl: "eg",
        hl: "ar",
        suggestions: [{ value: keyword, type: "QUERY", relevance: 900 }],
        fetchedAt: "2026-11-26T00:00:00.000Z",
        source: "serper",
        fromCache: true,
      },
    ];
    await seedPlannerCache({
      organizationId: org,
      accountHash,
      keywords: [keyword],
      currencyCode: "AED",
      rows: [historicalMetricsRow({ text: keyword })],
    });
    const result = (await getSerperCachedKeywordsTool.handler(
      {
        projectId: SMS_PROJECT,
        locationCode: 2818,
        languageCode: "ar",
        limit: 50,
      },
      {
        auth: { organizationId: org, userId: "user_sam" },
        baseUrl: "http://localhost:3101",
      } as never,
    )) as unknown as SamToolResult;
    const summary = result.structuredContent.googleAdsKeywordPlannerCache;
    expect(summary.cachedCount).toBe(1);
    expect(summary.apiOperationsConsumed).toBe(0);
    expect(summary.requiresProjectAdvertisingConnection).toBe(false);
    expect(summary.currencies).toEqual(["AED"]);
    const item = result.structuredContent.items.find(
      (row) => row.keyword === keyword,
    );
    expect((item?.googleAdsMetrics as Record<string, unknown>)?.source).toBe(
      "google_ads_keyword_planner",
    );
    const proposal = result.structuredContent.enrichmentProposals.find(
      (p) => p.provider === "google_ads_keyword_planner",
    );
    expect(proposal?.authorizationRequired).toBe(true);
    expect(proposal?.autoExecute).toBe(false);
    expect(String(proposal?.estimatedUnitModel)).toContain(
      "organic KD unsupported",
    );
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(customerId);
    expect(serialized).not.toContain(`grant-${customerId}`);
    expect(serialized).not.toContain("Bearer");
    expect(serialized).not.toContain("refreshToken");
    expect(result.structuredContent.creditsConsumed).toBe(0);
  });

  it("scenario 18: endpoint allowlist rejects campaign/ad_group/conversion/mutate URLs", () => {
    for (const path of [
      "/v26/customers/1234567890:generateCampaignIdeas",
      "/v26/customers/1234567890:generateKeywordIdeas",
      "/v26/customers/1234567890/campaigns:mutate",
      "/v26/customers/1234567890/adGroups",
      "/v26/customers/1234567890/conversions:upload",
      "/v26/customers/1234567890",
    ]) {
      expect(() => assertKeywordPlannerEndpointAllowed(path)).toThrow();
    }
    expect(() =>
      assertKeywordPlannerEndpointAllowed(
        "/v26/customers/1234567890:generateKeywordHistoricalMetrics",
      ),
    ).not.toThrow();
    expect(() =>
      assertKeywordPlannerEndpointAllowed(
        "/v26/customers/1234567890/googleAds:search",
      ),
    ).not.toThrow();
  });

  it("scenario 19: complete independence from legacy GOOGLE_ADS_ENABLED — both directions", async () => {
    const org = "org_legacy_isolation";
    await storeConfig(org);
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    process.env.GOOGLE_ADS_ENABLED = "false";
    const attempt = await previewSelectiveMetricEnrichment(
      {
        projectId: SMS_PROJECT,
        locationCode: 2818,
        languageCode: "ar",
        keywords: ["ملاعب بناء جديدة"],
        fields: ["searchVolume", "cpc"],
        provider: "google_ads_keyword_planner",
      },
      { organizationId: org },
      plannerDeps(
        makeFetchFunction([{ status: 200, body: { results: [] } }]).fetchFn,
      ),
    );
    expect(
      attempt.providerAssessments.google_ads_keyword_planner.eligible,
    ).toBe(true);
    expect(attempt.canExecute).toBe(true);
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "false";
    process.env.GOOGLE_ADS_ENABLED = "true";
    const blocked = await previewSelectiveMetricEnrichment(
      {
        projectId: SMS_PROJECT,
        locationCode: 2818,
        languageCode: "ar",
        keywords: ["ملاعب بناء جديدة"],
        fields: ["searchVolume", "cpc"],
        provider: "google_ads_keyword_planner",
      },
      { organizationId: org },
      plannerDeps(
        makeFetchFunction([{ status: 200, body: { results: [] } }]).fetchFn,
      ),
    );
    expect(blocked.canExecute).toBe(false);
    expect(blocked.blockedReason).toContain(
      "GOOGLE_ADS_KEYWORD_PLANNER_ENABLED is false",
    );
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_offline",
        grantAccountId: "grant-x",
      }),
    ).rejects.toThrow(/GOOGLE_ADS_KEYWORD_PLANNER_ENABLED is not true/);
  });

  it("scenario 20: existing mangools_kd / seranking_export providers keep working unchanged", async () => {
    const org = "org_regression";
    mocks.seranking.current = {
      provider: "seranking",
      configured: true,
      enabled: true,
      apiKey: "test-seranking-key",
      baseUrl: "https://api4.seranking.com",
      maxRetries: 0,
    };
    mocks.mangools.current = {
      ...mocks.mangools.current,
      configured: true,
      enabled: true,
      apiKey: "test-mangools-key",
      featureFlags: { masterEnabled: true, kdCalculation: true },
    };
    try {
      expect(
        selectProviderForPreview(
          "auto",
          ["searchVolume", "cpc"],
          false,
          true,
          false,
        ),
      ).toBe("seranking_export");
      expect(
        selectProviderForPreview(
          "auto",
          ["keywordDifficulty"],
          true,
          true,
          false,
        ),
      ).toBe("mangools_kd");
      const seranking = await previewSelectiveMetricEnrichment(
        {
          projectId: SMS_PROJECT,
          locationCode: 2818,
          languageCode: "ar",
          keywords: ["تركيب ملاعب مصر"],
          fields: ["searchVolume", "cpc"],
          provider: "auto",
        },
        { organizationId: org },
        { mangoolsClient: offlineMangoolsClient() },
      );
      expect(seranking.selectedProvider).toBe("seranking_export");
      expect(
        seranking.providerAssessments.google_ads_keyword_planner.blockedReason,
      ).toContain("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED is false");
      const mangools = await previewSelectiveMetricEnrichment(
        {
          projectId: SMS_PROJECT,
          locationCode: 2818,
          languageCode: "ar",
          keywords: ["تركيب ملاعب مصر"],
          fields: ["keywordDifficulty"],
          provider: "auto",
        },
        { organizationId: org },
        { mangoolsClient: offlineMangoolsClient() },
      );
      expect(mangools.selectedProvider).toBe("mangools_kd");
      expect(mangools.canExecute).toBe(true);
      expect(mangools.estimatedCost).toBe(1);
    } finally {
      mocks.seranking.current = {
        provider: "seranking",
        configured: false,
        enabled: false,
        apiKey: null,
        baseUrl: "https://api4.seranking.com",
        maxRetries: 0,
      };
      mocks.mangools.current = {
        ...mocks.mangools.current,
        configured: false,
        enabled: false,
        apiKey: null,
        featureFlags: { masterEnabled: false, kdCalculation: false },
      };
    }
  });
});
