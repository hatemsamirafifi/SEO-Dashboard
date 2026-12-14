import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import { resetSeRankingBillingAccountAliases } from "./account-identity";
import {
  consolidateAggregateBalanceBaseline,
  type AggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import {
  computeAggregateBaselineMonthlyExposure,
  evaluateAggregateBaselineMonthlyCap,
} from "./aggregate-balance-baseline-policy";
import {
  applyConservativeBaselineResumptionWithApproval,
  buildConservativeBaselineResumptionPlan,
  UNRELATED_HISTORICAL_NOVEMBER_KEY,
} from "./aggregate-balance-baseline-resumption";
import {
  persistAggregateBalanceBaseline,
  readAggregateBalanceBaseline,
} from "./aggregate-balance-baseline-store";
import { getBacklinksAuthorityBatch, getBacklinksSummary } from "./backlinks";
import {
  createInMemoryBillingReconciliationStorage,
  getSeRankingBillingReconciliationGate,
  recordSeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import { SeRankingClient } from "./client";
import { reserveSeRankingCredits, resetCreditGuardState } from "./credits";
import { getDomainOverview } from "./domains";
import {
  markDurableReservationUncertain,
  reserveDurableCreditLedgerUnits,
} from "./durable-credit-ledger";
import { evaluateSeRankingDataApiEntitlement } from "./entitlement";
import { SeRankingCreditExhaustedError } from "./errors";
import { resolveEffectiveRps } from "./rate-limit-policy";

const ORG = "delegated-local-admin";
const CANONICAL =
  "40eabf651529a7b1c14dd863148bc47ef529c1337e50bd45592ed4cd6b9fd23a";
const LEGACY = "40eabf651529a7b1c14dd863148bc47e";
const MONTH = "2026-12";
const UNCERTAIN_RES_ID = "dres_850dongy75tmxd84ueg";
const OBSERVED_AT = "2026-12-07T18:00:00.000Z";
const NOW = new Date("2026-12-07T19:00:00.000Z");

function makeResumptionBaseline(
  overrides: Partial<{
    baselineUncertainIncludedInBalance: boolean;
    subscriptionExpiresAt: string;
  }> = {},
): AggregateBalanceBaseline {
  return consolidateAggregateBalanceBaseline({
    canonicalAccountKey: CANONICAL,
    canonicalCommittedUnits: 528,
    legacyShadowAccountKey: LEGACY,
    legacyUncertainReservations: [
      { reservationId: UNCERTAIN_RES_ID, estimatedUnits: 100 },
    ],
    unrelatedAccountKeys: [UNRELATED_HISTORICAL_NOVEMBER_KEY],
    initialAllowance: 100000,
    providerRemainingBalance: 99372,
    observedAt: OBSERVED_AT,
    subscriptionExpiresAt: overrides.subscriptionExpiresAt ?? "2026-12-17",
    operatorAuthorized: true,
    policyMode: "conservative_baseline_resumption",
    baselineUncertainIncludedInBalance:
      overrides.baselineUncertainIncludedInBalance ?? true,
  }).baseline;
}

describe("conservative_baseline_resumption safety and dry-run plan", () => {
  beforeEach(() => {
    resetSeRankingBillingAccountAliases();
    resetCreditGuardState();
  });

  it("never hides new post-baseline spend in the 528..628 band under a Math.max floor", () => {
    const baseline = makeResumptionBaseline();
    // Even if dres_850... is NOT counted in pending (=0), 50 credits of new
    // committed spend (528 -> 578) MUST raise exposure from 628 to 678, NOT stay at 628.
    const capEval = evaluateAggregateBaselineMonthlyCap({
      baseline,
      committedUnits: 578,
      requestedUnits: 10,
      monthlyCap: 680,
      pendingUnits: 0,
    });
    expect(capEval.postBaselineCommitted).toBe(50);
    expect(capEval.monthlyCapSpendFloor).toBe(678);
    expect(capEval.totalIfApproved).toBe(688);
    expect(capEval.allowed).toBe(false);

    const direct = computeAggregateBaselineMonthlyExposure({
      baseline,
      effectiveCommittedUnits: 578,
      effectivePendingUnits: 0,
    });
    expect(direct.monthlyCapCommittedSpend).toBe(678);
  });

  it("retains the 100-unit safety buffer when inclusion is not established and avoids double-subtraction once established", async () => {
    const makeClient = (unitsLeft: number) => ({
      getSubscription: vi.fn().mockResolvedValue({
        status: "active" as const,
        units_left: unitsLeft,
        units_limit: 100000,
        expiration_date: "2026-12-17",
      }),
    });

    // Unestablished inclusion: units_left = 100 must NOT allow 10 credits while 100 uncertain stays buffered (needs 110).
    const unestablishedStorage = createInMemoryBillingReconciliationStorage();
    await reserveDurableCreditLedgerUnits({
      organizationId: ORG,
      accountKey: LEGACY,
      operation: "backlinks_summary",
      estimatedUnits: 100,
      reservationId: UNCERTAIN_RES_ID,
      storage: unestablishedStorage,
      monthKey: MONTH,
      now: NOW,
    });
    await markDurableReservationUncertain({
      organizationId: ORG,
      accountKey: LEGACY,
      reservationId: UNCERTAIN_RES_ID,
      reason: "uncertain_test",
      storage: unestablishedStorage,
      monthKey: MONTH,
      now: NOW,
    });
    await persistAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      baseline: makeResumptionBaseline({
        baselineUncertainIncludedInBalance: false,
      }),
      storage: unestablishedStorage,
    });
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        accountKey: CANONICAL,
        client: makeClient(100),
        storage: unestablishedStorage,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Established inclusion (99,472 -> 99,372 proven): 99,372 does not subtract 100 a second time.
    const establishedStorage = createInMemoryBillingReconciliationStorage();
    await reserveDurableCreditLedgerUnits({
      organizationId: ORG,
      accountKey: LEGACY,
      operation: "backlinks_summary",
      estimatedUnits: 100,
      reservationId: UNCERTAIN_RES_ID,
      storage: establishedStorage,
      monthKey: MONTH,
      now: NOW,
    });
    await markDurableReservationUncertain({
      organizationId: ORG,
      accountKey: LEGACY,
      reservationId: UNCERTAIN_RES_ID,
      reason: "established_in_99472_to_99372_drop",
      storage: establishedStorage,
      monthKey: MONTH,
      now: NOW,
    });
    await persistAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      baseline: makeResumptionBaseline({
        baselineUncertainIncludedInBalance: true,
      }),
      storage: establishedStorage,
    });
    const res = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "backlinks_authority",
      count: 1,
      accountKey: CANONICAL,
      client: makeClient(99372),
      storage: establishedStorage,
      requireDurableStorage: true,
      monthKey: MONTH,
      now: NOW,
    });
    expect(res.estimatedUnits).toBe(10);
    await res.release();
  });

  it("forces a fresh non-billable getSubscription check instead of trusting a <60s cached balance", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    await persistAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      baseline: makeResumptionBaseline(),
      storage,
    });

    const getSubscription = vi
      .fn()
      .mockResolvedValueOnce({
        status: "active" as const,
        units_left: 99372,
        units_limit: 100000,
        expiration_date: "2026-12-17",
      })
      .mockResolvedValueOnce({
        status: "active" as const,
        units_left: 99000,
        units_limit: 100000,
        expiration_date: "2026-12-17",
      });

    const first = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "backlinks_authority",
      count: 1,
      accountKey: CANONICAL,
      client: { getSubscription },
      storage,
      requireDurableStorage: true,
      monthKey: MONTH,
      now: NOW,
    });
    expect(getSubscription).toHaveBeenCalledTimes(1);
    await first.release();

    // Even immediately afterward (< 60s), it MUST call getSubscription fresh and catch the drop to 99,000!
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        accountKey: CANONICAL,
        client: { getSubscription },
        storage,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
      }),
    ).rejects.toThrow(/drift|over-consumption/i);
    expect(getSubscription).toHaveBeenCalledTimes(2);
  });

  it("fails closed on or after subscription expiration (2026-12-17) even if upstream status still reports active", async () => {
    const entitlement = evaluateSeRankingDataApiEntitlement({
      subscription: {
        status: "active",
        units_left: 99372,
        units_limit: 100000,
        expiration_date: "2026-12-17",
      },
      requiredCredits: 10,
      now: new Date("2026-12-17T00:00:00.000Z"),
    });
    expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
    expect(entitlement.subscriptionStatus).toBe("expired");
    expect(entitlement.blockingReasons).toContain(
      "subscription_expiration_reached",
    );

    const storage = createInMemoryBillingReconciliationStorage();
    await persistAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      baseline: makeResumptionBaseline({ subscriptionExpiresAt: "2026-12-17" }),
      storage,
    });
    const getSubscription = vi.fn().mockResolvedValue({
      status: "active" as const,
      units_left: 99372,
      units_limit: 100000,
      expiration_date: "2026-12-17",
    });
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        accountKey: CANONICAL,
        client: { getSubscription },
        storage,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: new Date("2026-12-17T00:00:01.000Z"),
      }),
    ).rejects.toThrow(/expired/i);
  });

  it("handles delayed provider metering, concurrent CAS reservations, and restart continuity atomically", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    await persistAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      baseline: makeResumptionBaseline(),
      storage,
    });

    // Monthly cap = 640 leaves only 12 post-baseline credits above 628.
    // Even with units_left still frozen at 99,372 (delayed metering) AND two concurrent requests of 10 each:
    const delayedClient = {
      getSubscription: vi.fn().mockResolvedValue({
        status: "active" as const,
        units_left: 99372,
        units_limit: 100000,
        expiration_date: "2026-12-17",
      }),
    };
    const results = await Promise.allSettled([
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        customMonthlyCap: 640,
        accountKey: CANONICAL,
        client: delayedClient,
        storage,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
      }),
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        customMonthlyCap: 640,
        accountKey: CANONICAL,
        client: delayedClient,
        storage,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
      }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    // Simulate process restart while the first 10-credit reservation is dispatched (still 99,372 upstream).
    if (fulfilled[0]?.status === "fulfilled") {
      await fulfilled[0].value.markDispatched?.({
        endpoint: "/backlinks/authority",
      });
    }
    resetCreditGuardState();

    // After restart, local exposure = 628 + 10 = 638; requesting 10 more against 640 still rejects cleanly.
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        customMonthlyCap: 640,
        accountKey: CANONICAL,
        client: delayedClient,
        storage,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("enforces per-op credit limits, trial 1 RPS pacing, no automatic billable retries, and fail-closed storage", async () => {
    expect(resolveEffectiveRps("trial", 10)).toBe(1);

    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      headers: new Headers({ "content-type": "application/json" }),
      json: () => Promise.resolve({ error: "temporary outage" }),
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      const client = new SeRankingClient({
        apiKey: "test-key",
        maxRetries: 2,
        rps: 10,
      });
      await expect(
        getBacklinksAuthorityBatch(client, {
          targets: ["https://example.com/"],
        }),
      ).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      fetchMock.mockClear();
      await expect(
        getBacklinksSummary(client, { target: "example.com" }),
      ).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      fetchMock.mockClear();
      await expect(
        getDomainOverview(client, { domain: "example.com" }),
      ).rejects.toThrow();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }

    // Fail-closed storage read failure
    const failingStorage = {
      getCached: vi.fn().mockRejectedValue(new Error("R2 down")),
      getCachedWithEtag: vi.fn().mockRejectedValue(new Error("R2 down")),
      putCached: vi.fn().mockRejectedValue(new Error("R2 down")),
      putCachedIfMatch: vi.fn().mockRejectedValue(new Error("R2 down")),
    };
    await expect(
      readAggregateBalanceBaseline({
        organizationId: ORG,
        accountKey: CANONICAL,
        monthKey: MONTH,
        storage: failingStorage,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("builds a zero-mutation dry-run plan and blocks persistence without explicit operator approval", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    await recordSeRankingBillingReconciliationOutcome({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reconciliationEventId: "pilot-528-block",
      expectedCommittedSpend: 528,
      observedConsumed: null,
      subscriptionStatus: "unknown",
      storage,
    });
    await reserveDurableCreditLedgerUnits({
      organizationId: ORG,
      accountKey: LEGACY,
      operation: "backlinks_summary",
      estimatedUnits: 100,
      reservationId: UNCERTAIN_RES_ID,
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    await markDurableReservationUncertain({
      organizationId: ORG,
      accountKey: LEGACY,
      reservationId: UNCERTAIN_RES_ID,
      reason: "zod_validation_failed_uncertain",
      storage,
      monthKey: MONTH,
      now: NOW,
    });

    const spyPutIfMatch = vi.spyOn(storage, "putCachedIfMatch");

    const plan = await buildConservativeBaselineResumptionPlan({
      organizationId: ORG,
      accountKey: CANONICAL,
      legacyShadowAccountKey: LEGACY,
      monthKey: MONTH,
      initialAllowance: 100000,
      previousProviderRemainingBalance: 99472,
      latestProviderRemainingBalance: 99372,
      historicalCommittedSpend: 528,
      historicalUncertainAttribution: 100,
      uncertainReservationIds: [UNCERTAIN_RES_ID],
      externalActivityStatus: "unknown",
      historicalAttributionResolved: false,
      baselineUncertainIncludedInBalance: false,
      observedAt: "2026-12-07",
      observedAtPrecision: "date_only_exact_time_unknown",
      observedAtNote:
        "Dashboard balance observed 2026-12-07; exact clock time unknown.",
      subscriptionExpiresAt: "2026-12-17",
      perRequestCreditCap: 20,
      monthlyCreditCap: 700,
      storage,
      now: NOW,
    });

    expect(plan.dryRunOnly).toBe(true);
    expect(plan.mutatedActiveStorage).toBe(false);
    expect(spyPutIfMatch).not.toHaveBeenCalled();
    expect(plan.arithmeticVerified).toBe(true);
    expect(plan.incrementalDeduction).toBe(100);
    expect(plan.externalActivityStatus).toBe("unknown");
    expect(plan.historicalAttributionResolved).toBe(false);
    expect(plan.otherConcurrentActivityObserved).toBeNull();
    expect(plan.baselineUncertainIncludedInBalance).toBe(false);
    expect(plan.baselinePayload.observedAt).toBe("2026-12-07");
    expect(plan.baselinePayload.observedAtPrecision).toBe(
      "date_only_exact_time_unknown",
    );
    expect(plan.unrelatedKeysPreserved).toContain(
      UNRELATED_HISTORICAL_NOVEMBER_KEY,
    );
    expect(plan.firstBoundedOperationPolicy.maxRps).toBe(1);
    expect(plan.firstBoundedOperationPolicy.minPostCompletionMs).toBe(2000);
    expect(plan.firstBoundedOperationPolicy.autoRefresh).toBe(false);
    expect(plan.firstBoundedOperationPolicy.noRetry).toBe(true);
    expect(
      plan.firstLiveOperationApproval.requiresSeparateExplicitLiveApproval,
    ).toBe(true);
    expect(plan.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(plan.exposureSummary.monthlyCapCommittedSpend).toBe(628);
    expect(plan.exposureSummary.balanceCheckPendingUnits).toBe(100);
    expect(plan.exposureSummary.availableConservativeBalance).toBe(99272);
    expect(plan.exposureSummary.remainingMonthlyCapHeadroom).toBe(72);
    expect(plan.readyForOperatorApproval).toBe(true);

    // Refuses aliasing the unrelated November credential
    await expect(
      buildConservativeBaselineResumptionPlan({
        organizationId: ORG,
        accountKey: UNRELATED_HISTORICAL_NOVEMBER_KEY,
        legacyShadowAccountKey: LEGACY,
        monthKey: MONTH,
        initialAllowance: 100000,
        previousProviderRemainingBalance: 99472,
        latestProviderRemainingBalance: 99372,
        historicalCommittedSpend: 528,
        historicalUncertainAttribution: 100,
        uncertainReservationIds: [UNCERTAIN_RES_ID],
        externalActivityStatus: "unknown",
        historicalAttributionResolved: false,
        observedAt: OBSERVED_AT,
        subscriptionExpiresAt: "2026-12-17",
        storage,
        now: NOW,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Refuses dryRun=true or mismatched digest
    await expect(
      applyConservativeBaselineResumptionWithApproval({
        dryRun: true,
        confirmOperatorApproval: true,
        approvalDigest: plan.approvalDigest,
        organizationId: ORG,
        accountKey: CANONICAL,
        monthKey: MONTH,
        baselinePayload: plan.baselinePayload,
        unrelatedKeysPreserved: plan.unrelatedKeysPreserved,
        storage,
        now: NOW,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    await expect(
      applyConservativeBaselineResumptionWithApproval({
        dryRun: false,
        confirmOperatorApproval: true,
        approvalDigest: "tampered",
        organizationId: ORG,
        accountKey: CANONICAL,
        monthKey: MONTH,
        baselinePayload: plan.baselinePayload,
        unrelatedKeysPreserved: plan.unrelatedKeysPreserved,
        storage,
        now: NOW,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Persists only on explicit operator confirmation + exact digest
    const applied = await applyConservativeBaselineResumptionWithApproval({
      dryRun: false,
      confirmOperatorApproval: true,
      approvalDigest: plan.approvalDigest,
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      baselinePayload: plan.baselinePayload,
      unrelatedKeysPreserved: plan.unrelatedKeysPreserved,
      storage,
      now: NOW,
    });
    expect(applied.persisted).toBe(true);
    expect(applied.baseline.policyMode).toBe(
      "conservative_baseline_resumption",
    );
    const gate = await getSeRankingBillingReconciliationGate(
      ORG,
      CANONICAL,
      storage,
      { now: NOW },
    );
    expect(gate.committedLocalSpend).toBe(528);
  });
});
