import * as offlineSuiteMocks from "./offline-suite-mocks";
const { envHolder, mocks, resetOfflineMockState } = offlineSuiteMocks;
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppError } from "@/server/lib/errors";

import { executeSelectiveMetricEnrichment } from "../selective-enrichment-execute";
import { previewSelectiveMetricEnrichment } from "../selective-enrichment-preview";
import type { SelectiveEnrichmentDeps } from "../selective-enrichment-types";
import type { SelectiveEnrichmentField } from "../selective-enrichment-store";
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
  patch: { dailyOperationLimit?: number; monthlyOperationLimit?: number } = {},
): Promise<void> {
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
}

function queueFetch(status = 200, rows?: Record<string, unknown>[]) {
  const responder = {
    status,
    body: {
      results: rows ?? [historicalMetricsRow({ text: KEYWORDS[0] ?? "" })],
    },
  };
  return makeFetchFunction([responder]);
}

function plannerPreview(
  org: string,
  keywords: string[] = KEYWORDS,
  provider:
    | "auto"
    | "google_ads_keyword_planner" = "google_ads_keyword_planner",
  fields: SelectiveEnrichmentField[] = ["searchVolume", "cpc"],
  projectId: string = SMS_PROJECT,
) {
  return previewSelectiveMetricEnrichment(
    {
      projectId,
      locationCode: 2818,
      languageCode: "ar",
      keywords,
      fields,
      provider,
    },
    { organizationId: org },
    plannerDeps(
      makeFetchFunction([{ status: 200, body: { results: [] } }]).fetchFn,
    ),
  );
}

function runExecute(
  org: string,
  projectId: string,
  keywords: string[],
  token: string | null,
  deps?: SelectiveEnrichmentDeps,
) {
  return executeSelectiveMetricEnrichment(
    {
      projectId,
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

describe("Independent Google Ads Keyword Planner — Brief 2 offline suite (Part A1: isolation)", () => {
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

  it("scenario 1: env unset/`false` blocks an enabled config at preview; execute fails closed with 0 HTTP", async () => {
    const org = "org_dis_default";
    await storeConfig(org);
    const outcome = await plannerPreview(org);
    expect(outcome.canExecute).toBe(false);
    expect(outcome.blockedReason).toContain(
      "GOOGLE_ADS_KEYWORD_PLANNER_ENABLED is false",
    );
    const wire = queueFetch(200, []);
    await expect(
      runExecute(org, SMS_PROJECT, KEYWORDS, null, plannerDeps(wire.fetchFn)),
    ).rejects.toBeInstanceOf(AppError);
    expect(wire.urls).toHaveLength(0);
  });

  it("scenario 2: SMS project (367587e1-…) has NO project Ads connection yet previews & executes cleanly", async () => {
    const org = "org_sms_no_connection";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await storeConfig(org);
    const wire = queueFetch(200, [
      historicalMetricsRow({ text: KEYWORDS[0] ?? "" }),
      historicalMetricsRow({
        text: KEYWORDS[1] ?? "",
        avgMonthlySearches: "5400",
        averageCpcMicros: "800000",
        competition: "LOW",
        competitionIndex: "20",
      }),
    ]);
    const previewResult = await plannerPreview(org);
    expect(previewResult.canExecute).toBe(true);
    expect(previewResult.selectedProvider).toBe("google_ads_keyword_planner");
    expect(previewResult.estimatedCost).toBe(1);
    expect(previewResult.confirmationToken).toBeTruthy();
    const result = await runExecute(
      org,
      SMS_PROJECT,
      previewResult.eligibleKeywords,
      previewResult.confirmationToken,
      plannerDeps(wire.fetchFn),
    );
    expect(result.succeededCount).toBe(2);
    expect(result.unitLabel).toBe("api_operations");
    expect(result.creditsCommitted).toBe(1);
    for (const item of result.items) {
      expect(item.keywordDifficulty).toBeNull();
      expect(item.searchVolume).toBeGreaterThan(0);
      expect(item.cpc).toBeGreaterThan(0);
    }
    expect(mocks.legacyConnectionsCalled).toBe(0);
    expect(wire.urls).toHaveLength(1);
  });

  it("scenario 3: three projects (SMS, Lexan Egypt, Dr-Ahmed Elghoul) share one org account; cached keywords are not re-queried", async () => {
    const org = "org_multiproject";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await storeConfig(org);
    const first = await plannerPreview(org);
    const wire = queueFetch(200, [
      historicalMetricsRow({ text: KEYWORDS[0] ?? "" }),
      historicalMetricsRow({
        text: KEYWORDS[1] ?? "",
        avgMonthlySearches: "5400",
        averageCpcMicros: "800000",
      }),
    ]);
    const executed = await runExecute(
      org,
      SMS_PROJECT,
      first.eligibleKeywords,
      first.confirmationToken,
      plannerDeps(wire.fetchFn),
    );
    expect(executed.succeededCount).toBe(2);
    for (const projectId of [
      "proj_lexan_egypt",
      "proj_dr_ahmed",
      SMS_PROJECT,
    ]) {
      const again = await plannerPreview(
        org,
        KEYWORDS,
        "google_ads_keyword_planner",
        ["searchVolume", "cpc"],
        projectId,
      );
      expect(
        again.providerAssessments.google_ads_keyword_planner.accountHash,
      ).toBeTruthy();
      expect(again.eligibleKeywords).toHaveLength(0);
      expect(again.canExecute).toBe(false);
    }
    expect(mocks.legacyConnectionsCalled).toBe(0);
  });

  it("scenario 4: cross-project daily limits — project B blocked at preview AND execute after project A consumed the last op", async () => {
    const org = "org_cross_limits";
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await storeConfig(org, {
      dailyOperationLimit: 1,
      monthlyOperationLimit: 1,
    });
    const first = await plannerPreview(org);
    const wire = queueFetch();
    await runExecute(
      org,
      SMS_PROJECT,
      first.eligibleKeywords,
      first.confirmationToken,
      plannerDeps(wire.fetchFn),
    );
    const second = await plannerPreview(org, [
      "حدود ملعب تنس جدة",
      "تنس أرضيات بولي يوريثان",
    ]);
    expect(second.canExecute).toBe(false);
    expect(second.blockedReason).toContain("remaining shared daily");
    const blockedWire = queueFetch(200, []);
    await expect(
      runExecute(
        org,
        "proj_b_other",
        KEYWORDS,
        second.confirmationToken,
        plannerDeps(blockedWire.fetchFn),
      ),
    ).rejects.toThrow();
    expect(blockedWire.urls).toHaveLength(0);
  });
});
