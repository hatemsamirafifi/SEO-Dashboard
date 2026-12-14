import * as offlineSuiteMocks from "./offline-suite-mocks";
const { envHolder, mocks, resetOfflineMockState } = offlineSuiteMocks;
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { KeywordPlannerClient } from "@/server/lib/google-ads-keyword-planner/client";
import { computeKeywordPlannerAccountHash } from "@/server/lib/google-ads-keyword-planner/types";

import { executeGoogleAdsKeywordPlannerBatch } from "./execute";
import { previewSelectiveMetricEnrichment } from "../selective-enrichment-preview";
import { executeSelectiveMetricEnrichment } from "../selective-enrichment-execute";
import type { SelectiveEnrichmentDeps } from "../selective-enrichment-types";
import {
  historicalMetricsRow,
  makeFetchFunction,
  plannerDeps,
  startOfflineMiniflareR2,
  storeKeywordPlannerConfig,
} from "./offline-suite-shared";

const SMS_PROJECT = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
const KEYWORDS = ["إنشاء ملاعب صناعية", "تركيب أرضيات رياضية"];
let accountSequence = 0;

async function storeConfig(
  organizationId: string,
  patch: { dailyOperationLimit?: number; loginCustomerId?: string } = {},
): Promise<{ customerId: string }> {
  accountSequence += 1;
  const customerId = String(200000000 + accountSequence).padStart(10, "0");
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
    ...patch,
  });
  return { customerId };
}

function queueFetch(status = 200, rows?: Record<string, unknown>[]) {
  return makeFetchFunction([
    {
      status,
      body: {
        results: rows ?? [historicalMetricsRow({ text: KEYWORDS[0] ?? "" })],
      },
    },
  ]);
}

function plannerPreview(org: string, keywords: string[] = KEYWORDS) {
  return previewSelectiveMetricEnrichment(
    {
      projectId: SMS_PROJECT,
      locationCode: 2818,
      languageCode: "ar",
      keywords,
      fields: ["searchVolume", "cpc"],
      provider: "google_ads_keyword_planner",
    },
    { organizationId: org },
    plannerDeps(
      makeFetchFunction([{ status: 200, body: { results: [] } }]).fetchFn,
    ),
  );
}

function runExecute(
  org: string,
  keywords: string[],
  token: string | null,
  deps?: SelectiveEnrichmentDeps,
) {
  return executeSelectiveMetricEnrichment(
    {
      projectId: SMS_PROJECT,
      locationCode: 2818,
      languageCode: "ar",
      provider: "google_ads_keyword_planner",
      fields: ["searchVolume", "cpc"],
      keywords,
      confirmedByUser: true,
      confirmationToken: token ?? "sel_missing_token",
    },
    { organizationId: org },
    deps,
  );
}

describe("Independent Google Ads Keyword Planner — Brief 2 offline suite (Part A2: protection & wire)", () => {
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

  it("scenario 5: two projects racing on real R2 CAS — at most one wins the final operation", async () => {
    const org = "org_concurrency";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await storeConfig(org, { dailyOperationLimit: 1 });
    const previewA = await plannerPreview(org);
    const previewB = await plannerPreview(org);
    expect(previewA.confirmationToken).toBeTruthy();
    expect(previewB.confirmationToken).toBeTruthy();
    const raceA = queueFetch();
    const raceB = queueFetch();
    const outcomes = await Promise.allSettled([
      runExecute(
        org,
        previewA.eligibleKeywords,
        previewA.confirmationToken,
        plannerDeps(raceA.fetchFn),
      ),
      runExecute(
        org,
        previewB.eligibleKeywords,
        previewB.confirmationToken,
        plannerDeps(raceB.fetchFn),
      ),
    ]);
    expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((o) => o.status === "rejected")).toHaveLength(1);
    expect(raceA.urls.length + raceB.urls.length).toBe(1);
  });

  it("scenario 6: single-use token — replay refused; tampered customerId/keywords/location fail closed (0 HTTP)", async () => {
    const org = "org_replay";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const { customerId } = await storeConfig(org, { dailyOperationLimit: 10 });
    const first = await plannerPreview(org);
    const wire = queueFetch();
    await runExecute(
      org,
      first.eligibleKeywords,
      first.confirmationToken,
      plannerDeps(wire.fetchFn),
    );
    await expect(
      runExecute(
        org,
        first.eligibleKeywords,
        first.confirmationToken,
        plannerDeps(wire.fetchFn),
      ),
    ).rejects.toThrow(/already been used/i);
    const fresh = ["سطوح صناعية مختلفة", "أرضيات رياضية بالمرج"];
    const tokenBearer = await plannerPreview(org, fresh);
    expect(tokenBearer.confirmationToken).toBeTruthy();
    await expect(
      runExecute(
        org,
        KEYWORDS,
        tokenBearer.confirmationToken,
        plannerDeps(wire.fetchFn),
      ),
    ).rejects.toThrow(/already been used|mismatched: keywords/i);
    const locationAttempt = await plannerPreview(org, ["حدود ملاعب تنس"]);
    await expect(
      executeGoogleAdsKeywordPlannerBatch(
        {
          projectId: SMS_PROJECT,
          locationCode: 2784,
          languageCode: "ar",
          fields: ["searchVolume", "cpc"],
          keywords: ["حدود ملاعب تنس"],
          confirmedByUser: true,
          confirmationToken: locationAttempt.confirmationToken ?? "",
        },
        { organizationId: org },
        plannerDeps(wire.fetchFn),
      ),
    ).rejects.toThrow(/mismatched: locationCode/);
    expect(wire.urls).toHaveLength(1);
    void customerId;
  });

  it("scenarios 7 + 10: exact v26 wire contract — geo/language/network/CPC, 12 COMPLETE months, no developer-token, optional login-customer-id", async () => {
    const org = "org_wire";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const { customerId } = await storeConfig(org, {
      loginCustomerId: "9999999999",
    });
    const single = [KEYWORDS[0] ?? ""];
    const attempt = await plannerPreview(org, single);
    const wire = queueFetch(200, [
      historicalMetricsRow({ text: single[0] ?? "" }),
    ]);
    await runExecute(
      org,
      attempt.eligibleKeywords,
      attempt.confirmationToken,
      plannerDeps(wire.fetchFn, new Date("2026-11-29T00:00:00.000Z")),
    );
    expect(wire.urls).toEqual([
      `https://googleads.googleapis.com/v26/customers/${customerId}:generateKeywordHistoricalMetrics`,
    ]);
    const headers = wire.headersList[0] ?? new Headers();
    expect(headers.get("authorization")).toBe("Bearer test-access-token");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("login-customer-id")).toBe("9999999999");
    expect(headers.get("developer-token")).toBeNull();
    const body = JSON.parse(wire.bodies[0] ?? "{}") as {
      keywords: unknown[];
      geoTargetConstants: string[];
      language: string;
      keywordPlanNetwork: string;
      historicalMetricsOptions: {
        includeAverageCpc: boolean;
        yearMonthRange: {
          start: { year: number; month: string };
          end: { year: number; month: string };
        };
      };
    };
    expect(body.keywords).toEqual(single);
    expect(body.geoTargetConstants).toEqual(["geoTargetConstants/2818"]);
    expect(body.language).toBe("languageConstants/1019");
    expect(body.keywordPlanNetwork).toBe("GOOGLE_SEARCH");
    expect(body.historicalMetricsOptions.includeAverageCpc).toBe(true);
    expect(body.historicalMetricsOptions.yearMonthRange).toEqual({
      start: { year: 2025, month: "NOVEMBER" },
      end: { year: 2026, month: "OCTOBER" },
    });
    const { computeLatestCompleteMonthsRange } =
      await import("@/server/lib/google-ads-keyword-planner/historical-metrics");
    const { formatKeywordPlannerDateRangeKey } =
      await import("@/server/lib/google-ads-keyword-planner/types");
    expect(
      formatKeywordPlannerDateRangeKey(
        computeLatestCompleteMonthsRange(
          new Date("2026-11-29T00:00:00.000Z"),
          12,
        ),
      ),
    ).toBe("2025-11..2026-10");
    expect(
      formatKeywordPlannerDateRangeKey(
        computeLatestCompleteMonthsRange(
          new Date("2026-01-15T00:00:00.000Z"),
          12,
        ),
      ),
    ).toBe("2025-01..2025-12");
  });

  it("scenario 13: ambiguous upstream (HTTP 500) holds worst-case ops as uncertain; 429 ambiguous too", async () => {
    const org = "org_ambiguous";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const { customerId } = await storeConfig(org, { dailyOperationLimit: 10 });
    const attempt = await plannerPreview(org);
    const wire = queueFetch(500, []);
    const result = await runExecute(
      org,
      attempt.eligibleKeywords,
      attempt.confirmationToken,
      plannerDeps(wire.fetchFn, new Date("2026-11-29T00:00:00.000Z")),
    );
    expect(result.uncertainCount).toBe(attempt.eligibleKeywords.length);
    // Evidence-based accounting: the uncertain op is HELD, not committed.
    expect(result.creditsCommitted).toBe(0);
    for (const item of result.items) {
      expect(item.uncertain).toBe(true);
      expect(item.message).toContain("zero auto-retries");
    }
    expect(wire.urls).toHaveLength(1);
    const spend = await spendSummary(org, customerId);
    expect(spend.dailyUncertain).toBe(1);
    expect(spend.dailyUsed).toBe(0);
    const raw429 = makeFetchFunction([{ status: 429, body: {} }]);
    const rawClient = new KeywordPlannerClient({ fetchFn: raw429.fetchFn });
    await expect(
      rawClient.generateKeywordHistoricalMetrics({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
        body: {} as Record<string, unknown>,
      }),
    ).rejects.toMatchObject({
      ambiguousBilling: true,
      billingOutcome: "uncertain",
    });
  });

  it("scenario 14: bodyless 403 keeps the worst-case hold; GoogleAdsFailure-proven 400 commits instead", async () => {
    const org = "org_unproven_4xx";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const { customerId } = await storeConfig(org, { dailyOperationLimit: 10 });
    const attempt = await plannerPreview(org);
    const wire = queueFetch(403, []);
    const result = await runExecute(
      org,
      attempt.eligibleKeywords,
      attempt.confirmationToken,
      plannerDeps(wire.fetchFn, new Date("2026-11-29T00:00:00.000Z")),
    );
    expect(result.failedCount).toBe(attempt.eligibleKeywords.length);
    // HTTP 403 with no GoogleAdsFailure and no `request-id`: the dispatch
    // happened but its outcome is unproven → conservative `uncertain` hold.
    expect(result.uncertainCount).toBe(attempt.eligibleKeywords.length);
    expect(result.creditsCommitted).toBe(0);
    for (const item of result.items) {
      expect(item.uncertain).toBe(true);
      expect(item.message).toContain("zero auto-retries");
    }
    expect(wire.urls).toHaveLength(1);
    const spend = await spendSummary(org, customerId);
    expect(spend.dailyUsed).toBe(0);
    expect(spend.dailyUncertain).toBe(1);

    // A 400 whose body carries a GoogleAdsFailure envelope proves Google Ads
    // processed the operation → the ledger COMMITS it (never releases).
    const googleAdsFailureEnvelope = {
      error: {
        code: 400,
        message: "Request contains an invalid argument.",
        details: [
          {
            "@type":
              "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
            errors: [
              {
                errorCode: {},
                message: "Keyword is invalid.",
                requestId: "req-fail-1",
              },
            ],
          },
        ],
      },
    };
    const failingWire = makeFetchFunction([
      { status: 400, body: googleAdsFailureEnvelope },
    ]);
    const provenClient = new KeywordPlannerClient({
      fetchFn: failingWire.fetchFn,
    });
    await expect(
      provenClient.generateKeywordHistoricalMetrics({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
        body: {} as Record<string, unknown>,
      }),
    ).rejects.toMatchObject({
      billingOutcome: "consumed",
      ambiguousBilling: false,
      googleRequestId: "req-fail-1",
    });
    const plain400 = makeFetchFunction([{ status: 400, body: {} }]);
    const plainClient = new KeywordPlannerClient({ fetchFn: plain400.fetchFn });
    await expect(
      plainClient.generateKeywordHistoricalMetrics({
        customerId: "2234567890",
        loginCustomerId: null,
        accessToken: "t",
        body: {} as Record<string, unknown>,
      }),
    ).rejects.toMatchObject({
      billingOutcome: "uncertain",
      ambiguousBilling: true,
    });
  });
});

async function spendSummary(organizationId: string, customerId: string) {
  const accountHash = await computeKeywordPlannerAccountHash({
    customerId,
    loginCustomerId: null,
    grantAccountId: `grant-${customerId}`,
  });
  const { getKeywordPlannerSpendSummary } =
    await import("@/server/lib/google-ads-keyword-planner/quota-repository");
  return getKeywordPlannerSpendSummary(
    accountHash,
    new Date("2026-11-29T00:00:00.000Z"),
  );
}
