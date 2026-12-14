import * as offlineSuiteMocks from "./offline-suite-mocks";
const { envHolder, mocks, resetOfflineMockState } = offlineSuiteMocks;
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  KeywordPlannerClient,
  type KeywordPlannerFetch,
} from "@/server/lib/google-ads-keyword-planner/client";
import { resolveCloudProjectContext } from "@/server/lib/google-ads-keyword-planner/auth";
import {
  getKeywordPlannerCloudProjectSpendSummary,
  getKeywordPlannerSpendSummary,
  listKeywordPlannerUsageEvents,
  reserveKeywordPlannerOperation,
  settleKeywordPlannerOperationPartial,
} from "@/server/lib/google-ads-keyword-planner/quota-repository";
import {
  computeKeywordPlannerAccountHash,
  computeKeywordPlannerAuthContextHash,
  computeKeywordPlannerCloudProjectQuotaKey,
  computeKeywordPlannerCustomerQuotaKey,
  KeywordPlannerError,
} from "@/server/lib/google-ads-keyword-planner/types";
import {
  issueKeywordPlannerConfirmationToken,
  verifyAndConsumeKeywordPlannerConfirmationToken,
  type KeywordPlannerConfirmationBounds,
} from "@/server/lib/google-ads-keyword-planner/confirmation";
import { executeGoogleAdsKeywordPlannerBatch } from "./execute";
import { previewSelectiveMetricEnrichment } from "../selective-enrichment-preview";
import {
  historicalMetricsRow,
  plannerDeps,
  startOfflineMiniflareR2,
  storeKeywordPlannerConfig,
} from "./offline-suite-shared";

/**
 * Brief 1 hardening suite (offline, zero live network):
 *  1. shared budget & spacing across grantAccountId switches,
 *  2. shared budget & spacing across loginCustomerId switches,
 *  3. independent Cloud-project ledger accounting,
 *  4. GoogleAdsFailure-proven 4xx commits (consumed),
 *  5. proven pre-dispatch cancellation releases cleanly,
 *  6. ambiguous failures keep worst-case uncertain holds,
 *  7. partial multi-chunk settlement (committed + uncertain + released),
 * 10. confirmation-token invalidation on identity/currency/context change.
 */

const SMS_PROJECT = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
const NOW = new Date("2026-11-29T00:00:00.000Z");

type HardeningResponder =
  | { status: number; body: unknown }
  | { error: Error }
  | { timeout: true };

/** Sequential single-shot fetch spy: drains the queue loudly, supports
 *  hanging (never-resolving) responses that reject only when the client's
 *  own timeout aborts the request signal — mirroring real fetch semantics. */
function makeHardeningFetch(responses: HardeningResponder[]): {
  fetchFn: KeywordPlannerFetch;
  urls: string[];
} {
  const queue = [...responses];
  const urls: string[] = [];
  const fetchFn = vi.fn(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      const next = queue.shift();
      if (!next)
        throw new Error(
          "Unexpected live planner fetch call (queue exhausted).",
        );
      urls.push(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url,
      );
      if ("timeout" in next) {
        const signal = init?.signal as AbortSignal | undefined;
        return new Promise<Response>((resolve, reject) => {
          if (signal?.aborted) {
            reject(new Error("The operation was aborted (timeout)"));
            return;
          }
          signal?.addEventListener(
            "abort",
            () => reject(new Error("The operation was aborted (timeout)")),
            { once: true },
          );
        });
      }
      if ("error" in next) throw next.error;
      return new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { "content-type": "application/json" },
      });
    },
  ) as unknown as KeywordPlannerFetch;
  return { fetchFn, urls };
}

function googleAdsFailureEnvelope(
  status: number,
  requestId: string,
): Record<string, unknown> {
  return {
    error: {
      code: status,
      message: "Request contains an invalid argument.",
      details: [
        {
          "@type":
            "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
          errors: [
            { errorCode: {}, message: "Keyword is invalid.", requestId },
          ],
        },
      ],
    },
  };
}

function baseConfigPatch(
  customerId: string,
  extra: Record<string, unknown> = {},
) {
  return {
    enabled: true,
    customerId,
    grantAccountId: `grant-${customerId}`,
    grantUserId: "user_offline",
    billingCurrencyCode: "AED",
    cloudApiReadyRecorded: true,
    accessLevelRecorded: "STANDARD" as const,
    keywordPlanningPermissionRecorded: true,
    rateLimitSpacingMs: 0,
    dailyOperationLimit: 10,
    monthlyOperationLimit: 100,
    maxRequestsPerAction: 1,
    maxKeywordsPerBatch: 20,
    ...extra,
  };
}

async function plannerPreview(org: string, keyword: string, now?: Date) {
  return previewSelectiveMetricEnrichment(
    {
      projectId: SMS_PROJECT,
      locationCode: 2818,
      languageCode: "ar",
      keywords: [keyword],
      fields: ["searchVolume", "cpc"],
      provider: "google_ads_keyword_planner",
    },
    { organizationId: org },
    plannerDeps(
      makeHardeningFetch([{ status: 200, body: { results: [] } }]).fetchFn,
      now ?? NOW,
    ),
  );
}

async function runExecute(
  org: string,
  keywords: string[],
  token: string | null,
  deps?: Parameters<typeof executeGoogleAdsKeywordPlannerBatch>[2],
) {
  return executeGoogleAdsKeywordPlannerBatch(
    {
      projectId: SMS_PROJECT,
      locationCode: 2818,
      languageCode: "ar",
      fields: ["searchVolume", "cpc"],
      keywords,
      confirmedByUser: true,
      confirmationToken: token ?? "sel_missing_token",
    },
    { organizationId: org },
    deps,
  );
}

describe("Brief 1 hardening: identity separation, evidence-based billing, cloud ledger (offline)", () => {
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

  // 6.1: same customer, different grants → ONE budget & ONE spacing window.
  it("shares the customer budget and rate-limit spacing across grantAccountId switches", async () => {
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const customerId = "4410000001";
    const hashGrantA = await computeKeywordPlannerAccountHash({
      customerId,
      loginCustomerId: null,
      grantAccountId: "grant-A1",
    });
    const hashGrantB = await computeKeywordPlannerAccountHash({
      customerId,
      loginCustomerId: null,
      grantAccountId: "grant-B2",
    });
    expect(hashGrantA).toBe(hashGrantB);
    expect(hashGrantA).toBe(
      await computeKeywordPlannerCustomerQuotaKey(customerId),
    );
    // Auth-context attribution stays DISTINCT (never a quota key).
    const authA = await computeKeywordPlannerAuthContextHash({
      customerId,
      loginCustomerId: null,
      grantAccountId: "grant-A1",
    });
    const authB = await computeKeywordPlannerAuthContextHash({
      customerId,
      loginCustomerId: null,
      grantAccountId: "grant-B2",
    });
    expect(authA).not.toBe(authB);
    expect(authA).not.toBe(hashGrantA);

    // Budget: grant A consumes the single daily op; grant B is refused on
    // the SAME ledger (one physical customer, one daily budget).
    const reservedA = await reserveKeywordPlannerOperation({
      accountHash: hashGrantA,
      organizationId: "org_grant_share_a",
      projectId: null,
      operationType: "keyword_metrics_batch",
      operations: 1,
      dailyLimit: 1,
      monthlyLimit: 10,
      rateLimitSpacingMs: 0,
      now: NOW,
    });
    await expect(
      reserveKeywordPlannerOperation({
        accountHash: hashGrantB,
        organizationId: "org_grant_share_b",
        projectId: null,
        operationType: "keyword_metrics_batch",
        operations: 1,
        dailyLimit: 1,
        monthlyLimit: 10,
        rateLimitSpacingMs: 0,
        now: NOW,
      }),
    ).rejects.toThrow(/Daily operation limit reached/);
    // Settle the direct reservation so it cannot leak into later steps.
    await settleKeywordPlannerOperationPartial({
      accountHash: hashGrantA,
      reservationId: reservedA.reservationId,
      operationsCommitted: 1,
      operationsUncertain: 0,
      now: NOW,
    });

    // Spacing: one 5s anchor set under grant A blocks grant B inside 5s too.
    const spacingCustomerId = "4410000002";
    const hashSpacingA = await computeKeywordPlannerAccountHash({
      customerId: spacingCustomerId,
      loginCustomerId: null,
      grantAccountId: "grant-A1",
    });
    const hashSpacingB = await computeKeywordPlannerAccountHash({
      customerId: spacingCustomerId,
      loginCustomerId: null,
      grantAccountId: "grant-B2",
    });
    const first = await reserveKeywordPlannerOperation({
      accountHash: hashSpacingA,
      organizationId: "org_spacing_share_a",
      projectId: null,
      operationType: "keyword_metrics_batch",
      operations: 1,
      dailyLimit: 10,
      monthlyLimit: 100,
      rateLimitSpacingMs: 5000,
      now: NOW,
    });
    await settleKeywordPlannerOperationPartial({
      accountHash: hashSpacingA,
      reservationId: first.reservationId,
      operationsCommitted: 1,
      operationsUncertain: 0,
      now: NOW,
    });
    await expect(
      reserveKeywordPlannerOperation({
        accountHash: hashSpacingB,
        organizationId: "org_spacing_share_b",
        projectId: null,
        operationType: "keyword_metrics_batch",
        operations: 1,
        dailyLimit: 10,
        monthlyLimit: 100,
        rateLimitSpacingMs: 5000,
        now: new Date(NOW.getTime() + 1000),
      }),
    ).rejects.toThrow(/Rate-limit spacing not elapsed/);

    // Full-pipeline proof (fresh customer id so no direct-ledger in-flight
    // residue interferes): two orgs, same customerId, different grants —
    // org B's preview is budget-blocked because A's ledger is shared.
    const pipelineCustomerId = "4410000013";
    const orgA = "org_grant_pipeline_a";
    const orgB = "org_grant_pipeline_b";
    await storeKeywordPlannerConfig(
      mocks.settingsDb,
      orgA,
      baseConfigPatch(pipelineCustomerId, {
        grantAccountId: "grant-A1",
        dailyOperationLimit: 1,
        monthlyOperationLimit: 10,
      }),
    );
    await storeKeywordPlannerConfig(
      mocks.settingsDb,
      orgB,
      baseConfigPatch(pipelineCustomerId, {
        grantAccountId: "grant-B2",
        dailyOperationLimit: 1,
        monthlyOperationLimit: 10,
      }),
    );
    const keyword = "أرضيات ملاعب صناعية للجيم";
    const previewA = await plannerPreview(orgA, keyword);
    const executeResult = await runExecute(
      orgA,
      previewA.eligibleKeywords,
      previewA.confirmationToken,
      plannerDeps(
        makeHardeningFetch([
          {
            status: 200,
            body: { results: [historicalMetricsRow({ text: keyword })] },
          },
        ]).fetchFn,
        NOW,
      ),
    );
    expect(executeResult.creditsCommitted).toBe(1);
    const previewB = await plannerPreview(orgB, keyword);
    expect(previewB.canExecute).toBe(false);
    expect(previewB.blockedReason ?? "").toContain("remaining shared daily");
  });

  // 6.2: same customer, manager id switches (null vs non-null) → ONE budget.
  it("shares the customer budget and rate-limit spacing across loginCustomerId switches", async () => {
    const customerId = "4410000003";
    const hashNoManager = await computeKeywordPlannerAccountHash({
      customerId,
      loginCustomerId: null,
      grantAccountId: "grant-1",
    });
    const hashWithManager = await computeKeywordPlannerAccountHash({
      customerId,
      loginCustomerId: "9988776655",
      grantAccountId: "grant-1",
    });
    expect(hashNoManager).toBe(hashWithManager);
    // Also identical when BOTH grant ids differ at once.
    const hashBoth = await computeKeywordPlannerAccountHash({
      customerId,
      loginCustomerId: "9988776655",
      grantAccountId: "grant-2",
    });
    expect(hashNoManager).toBe(hashBoth);

    const reserved = await reserveKeywordPlannerOperation({
      accountHash: hashNoManager,
      organizationId: "org_manager_share_a",
      projectId: null,
      operationType: "keyword_metrics_batch",
      operations: 1,
      dailyLimit: 1,
      monthlyLimit: 10,
      rateLimitSpacingMs: 0,
      now: NOW,
    });
    await expect(
      reserveKeywordPlannerOperation({
        accountHash: hashWithManager,
        organizationId: "org_manager_share_b",
        projectId: null,
        operationType: "keyword_metrics_batch",
        operations: 1,
        dailyLimit: 1,
        monthlyLimit: 10,
        rateLimitSpacingMs: 0,
        now: NOW,
      }),
    ).rejects.toThrow(/Daily operation limit reached/);
    await settleKeywordPlannerOperationPartial({
      accountHash: hashNoManager,
      reservationId: reserved.reservationId,
      operationsCommitted: 1,
      operationsUncertain: 0,
      now: NOW,
    });
  });

  // 6.3: the Cloud-project ledger tracks dispatched & uncertain ops
  // independently (and separately) across customers and projects.
  it("tracks cloud-project operations independently of the customer ledgers", async () => {
    const cloudContext = "gcp-project:hardening-cloud-1";
    const cloudKey =
      await computeKeywordPlannerCloudProjectQuotaKey(cloudContext);
    const before = await getKeywordPlannerCloudProjectSpendSummary(
      cloudContext,
      NOW,
    );
    const hashA = await computeKeywordPlannerAccountHash({
      customerId: "4410000004",
      loginCustomerId: null,
      grantAccountId: "grant-x",
    });
    const hashB = await computeKeywordPlannerAccountHash({
      customerId: "4410000005",
      loginCustomerId: "9988776655",
      grantAccountId: "grant-y",
    });
    const reservedA = await reserveKeywordPlannerOperation({
      accountHash: hashA,
      organizationId: "org_cloud_a",
      projectId: "proj_a",
      operationType: "keyword_metrics_batch",
      operations: 1,
      dailyLimit: 10,
      monthlyLimit: 100,
      rateLimitSpacingMs: 0,
      authContextHash: "auth-cloud-a",
      cloudProjectContext: cloudContext,
      now: NOW,
    });
    await reserveKeywordPlannerOperation({
      accountHash: hashB,
      organizationId: "org_cloud_b",
      projectId: "proj_b",
      operationType: "keyword_metrics_batch",
      operations: 2,
      dailyLimit: 10,
      monthlyLimit: 100,
      rateLimitSpacingMs: 0,
      authContextHash: "auth-cloud-b",
      cloudProjectContext: cloudContext,
      now: NOW,
    });
    // Customer A's op is marked uncertain; B's stays reserved (in flight).
    await settleKeywordPlannerOperationPartial({
      accountHash: hashA,
      reservationId: reservedA.reservationId,
      operationsCommitted: 0,
      operationsUncertain: 1,
      cloudProjectContext: cloudContext,
      now: NOW,
    });
    const after = await getKeywordPlannerCloudProjectSpendSummary(
      cloudContext,
      NOW,
    );
    expect(after.dailyUncertain - before.dailyUncertain).toBe(1);
    expect(after.dailyReserved - before.dailyReserved).toBe(2);
    expect(after.dailyUsed - before.dailyUsed).toBe(0);
    expect(after.accountHash).toBe(cloudKey);
    expect(reservedA.cloudProjectContext).toBe(cloudContext);

    // The customer ledgers keep their own separate buckets.
    const spendA = await getKeywordPlannerSpendSummary(hashA, NOW);
    const spendB = await getKeywordPlannerSpendSummary(hashB, NOW);
    expect(spendA.dailyUncertain).toBe(1);
    expect(spendB.dailyReserved).toBe(2);
    expect(spendB.dailyUncertain).toBe(0);
    // Reservations/events recorded the identity attribution.
    const eventsB = await listKeywordPlannerUsageEvents(hashB, 10, NOW);
    expect(eventsB[0]?.cloudProjectContext).toBe(cloudContext);
    expect(eventsB[0]?.authContextHash).toBe("auth-cloud-b");
    expect(eventsB[0]?.organizationId).toBe("org_cloud_b");

    // A different Cloud project context gets its own independent ledger.
    const otherContext = "gcp-project:hardening-cloud-2";
    const otherKey =
      await computeKeywordPlannerCloudProjectQuotaKey(otherContext);
    expect(otherKey).not.toBe(cloudKey);
    const other = await getKeywordPlannerCloudProjectSpendSummary(
      otherContext,
      NOW,
    );
    expect(other.dailyUsed + other.dailyUncertain + other.dailyReserved).toBe(
      0,
    );
  });

  // 6.4: HTTP 400 / 403 with a GoogleAdsFailure envelope COMMITS the op.
  it("commits operations proven dispatched by a GoogleAdsFailure envelope (400 and 403)", async () => {
    for (const spec of [
      {
        status: 400,
        org: "org_envelope_400",
        customerId: "4410000006",
        requestId: "req-400-proof",
      },
      {
        status: 403,
        org: "org_envelope_403",
        customerId: "4410000007",
        requestId: "req-403-proof",
      },
    ]) {
      process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
      await storeKeywordPlannerConfig(
        mocks.settingsDb,
        spec.org,
        baseConfigPatch(spec.customerId),
      );
      const keyword = "تكلفة تركيب أرضيات رياضية";
      const preview = await plannerPreview(spec.org, keyword);
      // The pipeline resolves the deployment-level Cloud project context via
      // resolveCloudProjectContext(); compute the exact same value here so
      // the delta assertions target the ledger the pipeline really wrote.
      const cloudContext = await resolveCloudProjectContext();
      const before = await getKeywordPlannerCloudProjectSpendSummary(
        cloudContext,
        NOW,
      );
      const wire = makeHardeningFetch([
        {
          status: spec.status,
          body: googleAdsFailureEnvelope(spec.status, spec.requestId),
        },
      ]);
      const result = await runExecute(
        spec.org,
        preview.eligibleKeywords,
        preview.confirmationToken,
        plannerDeps(wire.fetchFn, NOW),
      );
      expect(result.failedCount).toBe(preview.eligibleKeywords.length);
      expect(result.uncertainCount).toBe(0);
      expect(result.creditsCommitted).toBe(1);
      for (const item of result.items) {
        expect(item.uncertain).toBe(false);
        expect(item.message).toContain("committed to the ledgers");
      }
      expect(wire.urls).toHaveLength(1);
      const accountHash = await computeKeywordPlannerAccountHash({
        customerId: spec.customerId,
        loginCustomerId: null,
        grantAccountId: `grant-${spec.customerId}`,
      });
      const spend = await getKeywordPlannerSpendSummary(accountHash, NOW);
      expect(spend.dailyUsed).toBe(1);
      expect(spend.dailyUncertain).toBe(0);
      expect(spend.dailyReserved).toBe(0);
      // The cloud ledger settled consistently (committed, too).
      const after = await getKeywordPlannerCloudProjectSpendSummary(
        cloudContext,
        NOW,
      );
      expect(after.dailyUsed - before.dailyUsed).toBe(1);
      expect(after.dailyUncertain - before.dailyUncertain).toBe(0);
      expect(after.accountHash).toBe(
        await computeKeywordPlannerCloudProjectQuotaKey(cloudContext),
      );
    }
  });

  // 6.5: proven pre-dispatch cancellation releases the reservation cleanly.
  // Each sub-case advances the clock beyond the (clamped) 1000ms spacing so
  // only the release semantics are under test, never spacing refusals.
  it("releases the reservation when dispatch never happened (pre-abort / mint failure)", async () => {
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const customerId = "4410000008";
    const org = "org_pre_dispatch_release";
    await storeKeywordPlannerConfig(
      mocks.settingsDb,
      org,
      baseConfigPatch(customerId),
    );

    // (a) A client-side pre-dispatch AbortError (billingOutcome: released):
    // the reservation is released and nothing is held or uncertain.
    const releasedClient = {
      generateKeywordHistoricalMetrics: async () => {
        throw new KeywordPlannerError(
          "Keyword Planner request was aborted before dispatch; nothing was sent.",
          { billingOutcome: "released" },
        );
      },
    };
    const nowA = NOW;
    const nowB = new Date(NOW.getTime() + 60_000);
    const keywordA = "أسعار ملاعب كرة قدم صغيرة";
    const previewA = await plannerPreview(org, keywordA, nowA);
    const releasedDeps = plannerDeps(makeHardeningFetch([]).fetchFn, nowA);
    releasedDeps.googleAdsKeywordPlannerClient = releasedClient;
    const resultA = await runExecute(
      org,
      previewA.eligibleKeywords,
      previewA.confirmationToken,
      releasedDeps,
    );
    expect(resultA.failedCount).toBe(previewA.eligibleKeywords.length);
    expect(resultA.uncertainCount).toBe(0);
    expect(resultA.creditsCommitted).toBe(0);
    for (const item of resultA.items) {
      expect(item.uncertain).toBe(false);
      expect(item.message).toContain("reservation released");
    }
    const accountHash = await computeKeywordPlannerAccountHash({
      customerId,
      loginCustomerId: null,
      grantAccountId: `grant-${customerId}`,
    });
    const spendA = await getKeywordPlannerSpendSummary(accountHash, nowA);
    expect(spendA.dailyUsed).toBe(0);
    expect(spendA.dailyUncertain).toBe(0);
    expect(spendA.dailyReserved).toBe(0);

    // (b) Token mint failure BEFORE dispatch → clean release as well.
    const keywordB = "إنشاء ملعب تنس صغير";
    const previewB = await plannerPreview(org, keywordB, nowB);
    const mintFailureDeps = plannerDeps(makeHardeningFetch([]).fetchFn, nowB);
    mintFailureDeps.googleAdsKeywordPlannerTokenProvider = async () => {
      throw new Error("simulated OAuth token mint failure");
    };
    const resultB = await runExecute(
      org,
      previewB.eligibleKeywords,
      previewB.confirmationToken,
      mintFailureDeps,
    );
    expect(resultB.failedCount).toBe(previewB.eligibleKeywords.length);
    expect(resultB.uncertainCount).toBe(0);
    expect(resultB.creditsCommitted).toBe(0);
    for (const item of resultB.items) {
      expect(item.message).toContain("simulated OAuth token mint failure");
      expect(item.message).toContain("reservation released");
    }
    const spendB = await getKeywordPlannerSpendSummary(accountHash, nowB);
    expect(spendB.dailyUsed).toBe(0);
    expect(spendB.dailyUncertain).toBe(0);
    expect(spendB.dailyReserved).toBe(0);
  });

  // 6.6: ambiguous failures keep the worst-case uncertain hold.
  it("retains uncertain holds for timeout, network failure, 5xx, 429 and unproven 4xx", async () => {
    const transportCases: Array<{
      body: "HTTP 500" | "HTTP 429" | "network" | "plain 400";
      responder: HardeningResponder;
    }> = [
      { body: "HTTP 500", responder: { status: 500, body: {} } },
      { body: "HTTP 429", responder: { status: 429, body: {} } },
      { body: "network", responder: { error: new TypeError("fetch failed") } },
      { body: "plain 400", responder: { status: 400, body: {} } },
    ];
    for (const spec of transportCases) {
      const wire = makeHardeningFetch([spec.responder]);
      const client = new KeywordPlannerClient({
        fetchFn: wire.fetchFn,
        timeoutMs: 5000,
      });
      await expect(
        client.generateKeywordHistoricalMetrics({
          customerId: "1234567890",
          loginCustomerId: null,
          accessToken: "t",
          body: {} as Record<string, unknown>,
        }),
      ).rejects.toMatchObject({
        billingOutcome: "uncertain",
        ambiguousBilling: true,
      });
      expect(wire.urls).toHaveLength(1); // single attempt, zero retries
    }
    const timeoutClient = new KeywordPlannerClient({
      timeoutMs: 15,
      fetchFn: ((url: unknown, init: unknown) =>
        new Promise<Response>((_, reject) => {
          const signal = (init as RequestInit).signal as AbortSignal;
          signal.addEventListener(
            "abort",
            () => reject(new Error("The operation was aborted")),
            { once: true },
          );
        })) as unknown as typeof fetch,
    });
    await expect(
      timeoutClient.generateKeywordHistoricalMetrics({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
        body: {} as Record<string, unknown>,
      }),
    ).rejects.toMatchObject({ billingOutcome: "uncertain" });

    // Pipeline-level: a plain (non-GoogleAdsFailure) 400 keeps the hold on
    // the durable customer ledger AND the cloud ledger.
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const customerId = "4410000009";
    const org = "org_ambiguous_pipeline";
    await storeKeywordPlannerConfig(
      mocks.settingsDb,
      org,
      baseConfigPatch(customerId),
    );
    const keyword = "ملاعب تنس أرضيات بولي يوريثان";
    const preview = await plannerPreview(org, keyword);
    // Pipeline cloud ledger context: the deployment-level value in Vitest.
    const cloudContext = await resolveCloudProjectContext();
    const before = await getKeywordPlannerCloudProjectSpendSummary(
      cloudContext,
      NOW,
    );
    const result = await runExecute(
      org,
      preview.eligibleKeywords,
      preview.confirmationToken,
      plannerDeps(makeHardeningFetch([{ status: 400, body: {} }]).fetchFn, NOW),
    );
    expect(result.uncertainCount).toBe(preview.eligibleKeywords.length);
    expect(result.creditsCommitted).toBe(0);
    const accountHash = await computeKeywordPlannerAccountHash({
      customerId,
      loginCustomerId: null,
      grantAccountId: `grant-${customerId}`,
    });
    const spend = await getKeywordPlannerSpendSummary(accountHash, NOW);
    expect(spend.dailyUncertain).toBe(1);
    expect(spend.dailyUsed).toBe(0);
    const after = await getKeywordPlannerCloudProjectSpendSummary(
      cloudContext,
      NOW,
    );
    expect(after.dailyUncertain - before.dailyUncertain).toBe(1);
    expect(after.dailyUsed - before.dailyUsed).toBe(0);
  });

  // 6.7: partial multi-chunk execution settles each chunk by its evidence.
  it("settles multi-chunk executions chunk-by-chunk (completed + failing + un-dispatched)", async () => {
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const chunkOne = ["أرضيات ملعب صناعي خارجية", "شبك حماية ملاعب الأطفال"];
    const chunkTwo = ["أسعار إنشاء ملعب كرة قدم", "ملاعب رياضية للمدارس"];

    // Case A: chunk 1 succeeds (2xx), chunk 2 hangs → client timeout is an
    // ambiguous outcome → 1 committed + 1 uncertain, and chunk 1's keywords
    // keep their measured data in the returned items.
    {
      const customerId = "4410000010";
      const org = "org_partial_timeout";
      await storeKeywordPlannerConfig(
        mocks.settingsDb,
        org,
        baseConfigPatch(customerId, {
          maxRequestsPerAction: 2,
          maxKeywordsPerBatch: 2,
        }),
      );
      const preview = await previewSelectiveMetricEnrichment(
        {
          projectId: SMS_PROJECT,
          locationCode: 2818,
          languageCode: "ar",
          keywords: [...chunkOne, ...chunkTwo],
          fields: ["searchVolume", "cpc"],
          provider: "google_ads_keyword_planner",
        },
        { organizationId: org },
        plannerDeps(
          makeHardeningFetch([{ status: 200, body: { results: [] } }]).fetchFn,
          NOW,
        ),
      );
      const hangingWire = makeHardeningFetch([
        {
          status: 200,
          body: {
            results: [
              historicalMetricsRow({ text: chunkOne[0] ?? "" }),
              historicalMetricsRow({ text: chunkOne[1] ?? "" }),
            ],
          },
        },
        { timeout: true },
      ]);
      const deps = plannerDeps(hangingWire.fetchFn, NOW);
      deps.googleAdsKeywordPlannerClient = new KeywordPlannerClient({
        fetchFn: hangingWire.fetchFn,
        timeoutMs: 25,
      });
      // Pipeline cloud ledger context: the deployment-level value in Vitest.
      const cloudContext = await resolveCloudProjectContext();
      const before = await getKeywordPlannerCloudProjectSpendSummary(
        cloudContext,
        NOW,
      );
      const result = await runExecute(
        org,
        preview.eligibleKeywords,
        preview.confirmationToken,
        deps,
      );
      expect(result.creditsCommitted).toBe(1);
      expect(result.succeededCount).toBe(2); // chunk 1's keywords kept their data
      for (const row of result.items.filter((entry) =>
        chunkOne.includes(entry.keyword),
      )) {
        expect(row.status).toBe("available");
        expect(row.searchVolume).toBe(12300);
      }
      expect(result.uncertainCount).toBe(2); // chunk 2 held worst-case
      for (const row of result.items.filter((entry) =>
        chunkTwo.includes(entry.keyword),
      )) {
        expect(row.uncertain).toBe(true);
        expect(row.message).toContain("zero auto-retries");
      }
      const accountHash = await computeKeywordPlannerAccountHash({
        customerId,
        loginCustomerId: null,
        grantAccountId: `grant-${customerId}`,
      });
      const spend = await getKeywordPlannerSpendSummary(accountHash, NOW);
      expect(spend.dailyUsed).toBe(1);
      expect(spend.dailyUncertain).toBe(1);
      expect(spend.dailyReserved).toBe(0);
      const after = await getKeywordPlannerCloudProjectSpendSummary(
        cloudContext,
        NOW,
      );
      expect(after.dailyUsed - before.dailyUsed).toBe(1);
      expect(after.dailyUncertain - before.dailyUncertain).toBe(1);
    }

    // Case B: chunk 1 succeeds, chunk 2 returns a GoogleAdsFailure 400 →
    // BOTH chunks commit (dispatch proven), no uncertain holds.
    {
      const customerId = "4410000011";
      const org = "org_partial_consumed";
      await storeKeywordPlannerConfig(
        mocks.settingsDb,
        org,
        baseConfigPatch(customerId, {
          maxRequestsPerAction: 2,
          maxKeywordsPerBatch: 2,
        }),
      );
      const preview = await previewSelectiveMetricEnrichment(
        {
          projectId: SMS_PROJECT,
          locationCode: 2818,
          languageCode: "ar",
          keywords: [...chunkOne, ...chunkTwo],
          fields: ["searchVolume", "cpc"],
          provider: "google_ads_keyword_planner",
        },
        { organizationId: org },
        plannerDeps(
          makeHardeningFetch([{ status: 200, body: { results: [] } }]).fetchFn,
          NOW,
        ),
      );
      const wire = makeHardeningFetch([
        {
          status: 200,
          body: {
            results: [
              historicalMetricsRow({ text: chunkOne[0] ?? "" }),
              historicalMetricsRow({ text: chunkOne[1] ?? "" }),
            ],
          },
        },
        { status: 400, body: googleAdsFailureEnvelope(400, "req-partial-b") },
      ]);
      // Pipeline cloud ledger context: the deployment-level value in Vitest.
      const cloudContext = await resolveCloudProjectContext();
      const before = await getKeywordPlannerCloudProjectSpendSummary(
        cloudContext,
        NOW,
      );
      const result = await runExecute(
        org,
        preview.eligibleKeywords,
        preview.confirmationToken,
        plannerDeps(wire.fetchFn, NOW),
      );
      expect(result.succeededCount).toBe(2);
      expect(result.failedCount).toBe(2);
      expect(result.uncertainCount).toBe(0);
      expect(result.creditsCommitted).toBe(2);
      const accountHash = await computeKeywordPlannerAccountHash({
        customerId,
        loginCustomerId: null,
        grantAccountId: `grant-${customerId}`,
      });
      const spend = await getKeywordPlannerSpendSummary(accountHash, NOW);
      expect(spend.dailyUsed).toBe(2);
      expect(spend.dailyUncertain).toBe(0);
      const after = await getKeywordPlannerCloudProjectSpendSummary(
        cloudContext,
        NOW,
      );
      expect(after.dailyUsed - before.dailyUsed).toBe(2);
      expect(after.dailyUncertain - before.dailyUncertain).toBe(0);
    }
  });

  // 6.10: confirmation-token invalidation on any bound field change.
  it("invalidates confirmation tokens when currency, cloud context, or identity changes", async () => {
    const base: KeywordPlannerConfirmationBounds = {
      organizationId: "org_confirm_hardening",
      projectId: SMS_PROJECT,
      customerId: "4410000012",
      loginCustomerId: null,
      grantAccountId: "grant-confirm-1",
      cloudProjectContext: "gcp-project:hardening-confirm",
      billingCurrencyCode: "AED",
      keywords: ["إنشاء ملاعب صناعية"],
      fields: ["searchVolume"],
      locationCode: 2818,
      languageCode: "ar",
      network: "GOOGLE_SEARCH",
      yearMonthRange: {
        start: { year: 2025, month: 11 },
        end: { year: 2026, month: 10 },
      },
      maxOperations: 1,
    };
    const { token } = await issueKeywordPlannerConfirmationToken({
      bounds: base,
      now: NOW,
    });
    const mutations: Array<
      [Partial<KeywordPlannerConfirmationBounds>, string]
    > = [
      [{ billingCurrencyCode: "EGP" }, "billingCurrencyCode"],
      [
        { cloudProjectContext: "gcp-project:somewhere-else" },
        "cloudProjectContext",
      ],
      [{ customerId: "4410000099" }, "customerId"],
      [{ loginCustomerId: "9876543210" }, "loginCustomerId"],
      [{ grantAccountId: "grant-confirm-2" }, "grantAccountId"],
    ];
    for (const [mutation, field] of mutations) {
      await expect(
        verifyAndConsumeKeywordPlannerConfirmationToken({
          token,
          bounds: { ...base, ...mutation },
          now: NOW,
        }),
      ).rejects.toThrow(new RegExp(`mismatched: ${field}`));
    }
    // Failed verifications never consume: the untouched bounds still work.
    const payload = await verifyAndConsumeKeywordPlannerConfirmationToken({
      token,
      bounds: base,
      now: NOW,
    });
    expect(payload.customerId).toBe(base.customerId);
    expect(payload.cloudProjectContext).toBe(base.cloudProjectContext);
    expect(payload.billingCurrencyCode).toBe(base.billingCurrencyCode);
    // And a replay is refused afterwards.
    await expect(
      verifyAndConsumeKeywordPlannerConfirmationToken({
        token,
        bounds: base,
        now: NOW,
      }),
    ).rejects.toThrow(/already been used/);
  });
});
