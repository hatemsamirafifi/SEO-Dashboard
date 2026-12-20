import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import { resetSeRankingBillingAccountAliases } from "./account-identity";
import { consolidateAggregateBalanceBaseline } from "./aggregate-balance-baseline";
import { computeAggregateBaselineMonthlyExposure } from "./aggregate-balance-baseline-policy";
import { persistAggregateBalanceBaseline } from "./aggregate-balance-baseline-store";
import { billingAccountStateCacheKey } from "./billing-account-state";
import {
  createInMemoryBillingReconciliationStorage,
  recordSeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import { reserveSeRankingCredits, resetCreditGuardState } from "./credits";
import {
  resolveEffectiveCreditExposure,
  verifySubscriptionSufficiency,
} from "./credits-durable";
import type { SeRankingClient } from "./client";
import {
  applyDelayedMeteringClosureWithApproval,
  buildDelayedMeteringClosureDryRunPlan,
  evaluateBoundedDelayedMeteringPolicy,
} from "./delayed-metering-closure";
import {
  getDurableCreditLedgerExposure,
  markDurableReservationUncertain,
  recordDurableCommittedHistoricalEntry,
  reserveDurableCreditLedgerUnits,
  commitDurableReservation,
} from "./durable-credit-ledger";
import { SeRankingCreditExhaustedError } from "./errors";
import { UNRELATED_HISTORICAL_NOVEMBER_KEY } from "./aggregate-balance-baseline-resumption";

const ORG = "delegated-local-admin";
const CANONICAL =
  "40eabf651529a7b1c14dd863148bc47ef529c1337e50bd45592ed4cd6b9fd23a";
const LEGACY = "40eabf651529a7b1c14dd863148bc47e";
const MONTH = "2026-12";
const NOW = new Date("2026-12-07T21:16:19.000Z");

async function seedDelayedMeteringFixture() {
  const storage = createInMemoryBillingReconciliationStorage();
  await recordSeRankingBillingReconciliationOutcome({
    organizationId: ORG,
    accountKey: CANONICAL,
    monthKey: MONTH,
    reconciliationEventId: "evt:historical-phase-4d",
    expectedCommittedSpend: 528,
    observedConsumed: 0,
    subscriptionStatus: "active",
    storage,
  });
  await recordDurableCommittedHistoricalEntry({
    organizationId: ORG,
    accountKey: CANONICAL,
    monthKey: MONTH,
    reservationId: "historical-phase-4d",
    operation: "backlinks_authority+backlinks_refdomains_count",
    committedUnits: 528,
    storage,
  });
  const res10 = await reserveDurableCreditLedgerUnits({
    organizationId: ORG,
    accountKey: CANONICAL,
    operation: "backlinks_authority",
    estimatedUnits: 10,
    reservationId: "dres_1aj3lb54expmxdr2jpf",
    storage,
    monthKey: MONTH,
    now: NOW,
  });
  await commitDurableReservation({
    organizationId: ORG,
    accountKey: CANONICAL,
    reservationId: res10.reservationId,
    settledUnits: 10,
    storage,
    monthKey: MONTH,
    now: NOW,
  });
  await reserveDurableCreditLedgerUnits({
    organizationId: ORG,
    accountKey: LEGACY,
    operation: "backlinks_summary",
    estimatedUnits: 100,
    reservationId: "dres_850dongy75tmxd84ueg",
    storage,
    monthKey: MONTH,
    now: NOW,
  });
  await markDurableReservationUncertain({
    organizationId: ORG,
    accountKey: LEGACY,
    reservationId: "dres_850dongy75tmxd84ueg",
    reason: "historical_zod_validation",
    storage,
    monthKey: MONTH,
    now: NOW,
  });
  const { baseline } = consolidateAggregateBalanceBaseline({
    canonicalAccountKey: CANONICAL,
    canonicalCommittedUnits: 528,
    legacyShadowAccountKey: LEGACY,
    legacyUncertainReservations: [
      { reservationId: "dres_850dongy75tmxd84ueg", estimatedUnits: 100 },
    ],
    unrelatedAccountKeys: [UNRELATED_HISTORICAL_NOVEMBER_KEY],
    initialAllowance: 100000,
    providerRemainingBalance: 99372,
    observedAt: "2026-12-07",
    observedAtPrecision: "date_only_exact_time_unknown",
    observedAtNote: "Dashboard balance 99,372 reported on 2026-12-07",
    subscriptionExpiresAt: "2026-12-17",
    operatorAuthorized: true,
    policyMode: "conservative_baseline_resumption",
    baselineUncertainIncludedInBalance: false,
  });
  const persisted = await persistAggregateBalanceBaseline({
    organizationId: ORG,
    accountKey: CANONICAL,
    monthKey: MONTH,
    baseline,
    storage,
  });
  return { storage, baseline: persisted.baseline };
}

describe("delayed metering closure, drift accounting, and bounded policy", () => {
  afterEach(() => vi.useRealTimers());

  beforeEach(() => {
    resetSeRankingBillingAccountAliases();
    resetCreditGuardState();
  });

  it("sets expectedPostBaselineSpend to 10 (never 110) and refuses hiding unexplained drops behind the 100-credit buffer", async () => {
    const { storage, baseline } = await seedDelayedMeteringFixture();
    const eff = await resolveEffectiveCreditExposure({
      options: {
        organizationId: ORG,
        operation: "backlinks_authority",
        storage,
        requireDurableStorage: true,
      },
      scopedAccountKey: CANONICAL,
      billingAccountKey: CANONICAL,
      credentialFingerprint: CANONICAL,
      spentUnits: 0,
      inMemoryPending: 0,
      monthKey: MONTH,
      now: NOW,
    });

    expect(eff.effectiveCommitted).toBe(538);
    expect(eff.monthlyCapCommittedSpend).toBe(638);
    expect(eff.balanceCheckPendingUnits).toBe(100);
    // Crucial: expectedPostBaselineSpend counts ONLY actual post-baseline spend (10), never the 100 buffer!
    expect(eff.driftGuard?.expectedPostBaselineSpend).toBe(10);

    // An unexplained 50-credit drop to 99,312 MUST trip drift (99,372 - 10 = 99,362), not hide behind 99,262!
    const makeClient = (unitsLeft: number) =>
      ({
        getSubscription: vi.fn().mockResolvedValue({
          status: "active",
          units_left: unitsLeft,
          units_limit: 100000,
          expiration_date: "2026-12-17",
        }),
      }) as unknown as SeRankingClient;

    await expect(
      verifySubscriptionSufficiency({
        client: makeClient(99312),
        accountKey: CANONICAL,
        subscriptionByAccount: new Map(),
        estimatedUnits: 10,
        balanceCheckPendingUnits: eff.balanceCheckPendingUnits,
        driftGuard: eff.driftGuard,
        wallet: null,
        now: NOW,
      }),
    ).rejects.toThrow(/drift|over-consumption/i);

    void baseline;
  });

  it("reduces conservative headroom by unmetered committed spend and avoids double-counting after 99,362 is confirmed", async () => {
    const { baseline } = await seedDelayedMeteringFixture();

    // Delayed metering phase (provider still 99,372 while 10 post-baseline credits are committed):
    const beforeDrop = computeAggregateBaselineMonthlyExposure({
      baseline,
      effectiveCommittedUnits: 538,
      effectivePendingUnits: 100,
      observedProviderRemainingBalance: 99372,
    });
    expect(beforeDrop.monthlyCapCommittedSpend).toBe(638);
    expect(beforeDrop.expectedPostBaselineSpend).toBe(10);
    expect(beforeDrop.unmeteredPostBaselineCommitted).toBe(10);
    expect(beforeDrop.balanceCheckHoldUnits).toBe(110);
    expect(beforeDrop.effectiveUnitsLeft).toBe(99262);

    // Confirmed deduction phase (provider dropped to 99,362): no double-counting!
    const afterDrop = computeAggregateBaselineMonthlyExposure({
      baseline,
      effectiveCommittedUnits: 538,
      effectivePendingUnits: 100,
      observedProviderRemainingBalance: 99362,
    });
    expect(afterDrop.monthlyCapCommittedSpend).toBe(638);
    expect(afterDrop.expectedPostBaselineSpend).toBe(10);
    expect(afterDrop.unmeteredPostBaselineCommitted).toBe(0);
    expect(afterDrop.balanceCheckHoldUnits).toBe(100);
    expect(afterDrop.effectiveUnitsLeft).toBe(99262);

    // Verify verifySubscriptionSufficiency enforces conservative headroom with live unmetered deduction:
    const { storage } = await seedDelayedMeteringFixture();
    const { driftGuard, balanceCheckPendingUnits } =
      await resolveEffectiveCreditExposure({
        options: {
          organizationId: ORG,
          operation: "backlinks_authority",
          storage,
          requireDurableStorage: true,
        },
        scopedAccountKey: CANONICAL,
        billingAccountKey: CANONICAL,
        credentialFingerprint: CANONICAL,
        spentUnits: 0,
        inMemoryPending: 0,
        monthKey: MONTH,
        now: NOW,
      });
    // Simulate a tight baseline (provider=200, buffer=100, unmetered=10 -> headroom=90):
    // requesting 95 fails when live units_left=200 (200 < 95 + 100 + 10 = 205),
    // AND when baseline=200 -> 190 (post-drop, unmetered=0), requesting 95 STILL fails cleanly (190 < 95 + 100 + 0 = 195).
    await expect(
      verifySubscriptionSufficiency({
        client: {
          getSubscription: vi.fn().mockResolvedValue({
            status: "active",
            units_left: 200,
            units_limit: 100000,
            expiration_date: "2026-12-17",
          }),
        } as unknown as SeRankingClient,
        accountKey: CANONICAL,
        subscriptionByAccount: new Map(),
        estimatedUnits: 95,
        balanceCheckPendingUnits,
        driftGuard: {
          ...driftGuard!,
          baselineProviderRemainingBalance: 200,
          expectedPostBaselineSpend: 10,
          postBaselineCommitted: 10,
        },
        wallet: null,
        now: NOW,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
    void reserveSeRankingCredits;
  });

  it("builds a zero-mutation dry-run closure plan and applies idempotently in isolated storage when approved", async () => {
    // The apply path reconciles the seeded reservation using the system clock.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const { storage } = await seedDelayedMeteringFixture();
    const spyPut = vi.spyOn(storage, "putCachedIfMatch");

    const plan = await buildDelayedMeteringClosureDryRunPlan({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reservationId: "dres_1aj3lb54expmxdr2jpf",
      reconciledUnits: 10,
      initialAllowance: 100000,
      previousBaselineBalance: 99372,
      observedRemainingBalance: 99362,
      observedAt: "2026-12-07",
      observedAtPrecision: "date_only_exact_time_unknown",
      observedAtNote: "Dashboard balance 99,362 reported 2026-12-07T21:16:19Z",
      recordedAt: NOW.toISOString(),
      storage,
    });

    expect(spyPut).not.toHaveBeenCalled();
    expect(plan.dryRunOnly).toBe(true);
    expect(plan.mutatedActiveStorage).toBe(false);
    expect(plan.arithmeticVerified).toBe(true);
    expect(plan.exposureBeforeClosure.effectiveUnitsLeft).toBe(99262);
    expect(plan.exposureAfterClosure.effectiveUnitsLeft).toBe(99262);
    expect(plan.exposureAfterClosure.unmeteredPostBaselineCommitted).toBe(0);
    expect(plan.exposureAfterClosure.monthlyCapCommittedSpend).toBe(638);
    expect(plan.licensingPosture.internalAnalyticsTosSections).toContain(
      "2.2(B)(i)",
    );
    expect(plan.licensingPosture.internalAnalyticsTosSections).toContain("8.2");
    expect(plan.licensingPosture.writtenProviderPermissionReceived).toBe(false);
    expect(plan.licensingPosture.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(plan.readyForOperatorApproval).toBe(true);

    // Rejects dryRun=true or tampered digest
    await expect(
      applyDelayedMeteringClosureWithApproval({
        dryRun: true,
        confirmOperatorApproval: true,
        approvalDigest: plan.closureApprovalDigest,
        organizationId: ORG,
        accountKey: CANONICAL,
        monthKey: MONTH,
        reservationId: "dres_1aj3lb54expmxdr2jpf",
        reconciledUnits: 10,
        observationToAppend: plan.observationToAppend,
        storage,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    await expect(
      applyDelayedMeteringClosureWithApproval({
        dryRun: false,
        confirmOperatorApproval: true,
        approvalDigest: "tampered",
        organizationId: ORG,
        accountKey: CANONICAL,
        monthKey: MONTH,
        reservationId: "dres_1aj3lb54expmxdr2jpf",
        reconciledUnits: 10,
        observationToAppend: plan.observationToAppend,
        storage,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Apply in isolated in-memory storage & verify idempotency + preserved baseline history
    const applied = await applyDelayedMeteringClosureWithApproval({
      dryRun: false,
      confirmOperatorApproval: true,
      approvalDigest: plan.closureApprovalDigest,
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reservationId: "dres_1aj3lb54expmxdr2jpf",
      reconciledUnits: 10,
      observationToAppend: plan.observationToAppend,
      storage,
    });
    expect(applied.applied).toBe(true);
    expect(applied.reservationTransitioned).toBe(true);
    expect(applied.observationReplayed).toBe(false);
    expect(applied.baseline.providerRemainingBalance).toBe(99372);
    expect(applied.baseline.aggregateProviderConsumption).toBe(628);
    expect(applied.baseline.balanceObservations).toHaveLength(1);
    expect(
      applied.baseline.balanceObservations[0].observedRemainingBalance,
    ).toBe(99362);

    // Replay is strictly idempotent
    const replayed = await applyDelayedMeteringClosureWithApproval({
      dryRun: false,
      confirmOperatorApproval: true,
      approvalDigest: plan.closureApprovalDigest,
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reservationId: "dres_1aj3lb54expmxdr2jpf",
      reconciledUnits: 10,
      observationToAppend: plan.observationToAppend,
      storage,
    });
    expect(replayed.observationReplayed).toBe(true);
    expect(replayed.baseline.balanceObservations).toHaveLength(1);

    const ledger = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: CANONICAL,
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    expect(ledger.committedUnits).toBe(538);
    expect(ledger.legacyShadowUnresolvedUnits).toBe(100);
    expect(ledger.totalExposureUnits).toBe(638);
  });

  it("enforces bounded operational delayed-metering policy and fail-closed stops across all outcomes", () => {
    expect(
      evaluateBoundedDelayedMeteringPolicy({
        requestSucceeded: true,
        responseSchemaValid: true,
        ambiguousOrTimedOut: false,
        baselineProviderRemainingBalance: 99372,
        observedUnitsLeft: 99362,
        postBaselineCommitted: 10,
        nonBaselinePendingUnits: 0,
        unmeteredRequestCount: 0,
        conservativeBuffer: 100,
        monthlyCap: 80000,
        totalMonthlyExposure: 638,
      }).verdict,
    ).toBe("reconciled_exact");

    const bounded = evaluateBoundedDelayedMeteringPolicy({
      requestSucceeded: true,
      responseSchemaValid: true,
      ambiguousOrTimedOut: false,
      baselineProviderRemainingBalance: 99372,
      observedUnitsLeft: 99372,
      postBaselineCommitted: 10,
      nonBaselinePendingUnits: 0,
      unmeteredRequestCount: 1,
      conservativeBuffer: 100,
      monthlyCap: 80000,
      totalMonthlyExposure: 638,
    });
    expect(bounded.verdict).toBe("delayed_metering_bounded");
    expect(bounded.allowContinuation).toBe(true);
    expect(bounded.conservativeAvailableBalance).toBe(99262);

    expect(
      evaluateBoundedDelayedMeteringPolicy({
        requestSucceeded: true,
        responseSchemaValid: true,
        ambiguousOrTimedOut: false,
        baselineProviderRemainingBalance: 99372,
        observedUnitsLeft: 99372,
        postBaselineCommitted: 60,
        nonBaselinePendingUnits: 0,
        unmeteredRequestCount: 2,
        conservativeBuffer: 100,
        monthlyCap: 80000,
        totalMonthlyExposure: 688,
      }).verdict,
    ).toBe("fail_closed_unmetered_cap_exceeded");

    expect(
      evaluateBoundedDelayedMeteringPolicy({
        requestSucceeded: false,
        responseSchemaValid: false,
        ambiguousOrTimedOut: true,
        baselineProviderRemainingBalance: 99372,
        observedUnitsLeft: 99372,
        postBaselineCommitted: 10,
        nonBaselinePendingUnits: 0,
        unmeteredRequestCount: 1,
        conservativeBuffer: 100,
        monthlyCap: 80000,
        totalMonthlyExposure: 638,
      }).verdict,
    ).toBe("fail_closed_ambiguous_or_failed");

    expect(
      evaluateBoundedDelayedMeteringPolicy({
        requestSucceeded: true,
        responseSchemaValid: true,
        ambiguousOrTimedOut: false,
        baselineProviderRemainingBalance: 99372,
        observedUnitsLeft: 99312,
        postBaselineCommitted: 10,
        nonBaselinePendingUnits: 0,
        unmeteredRequestCount: 0,
        conservativeBuffer: 100,
        monthlyCap: 80000,
        totalMonthlyExposure: 638,
      }).verdict,
    ).toBe("fail_closed_unexplained_drift_or_exhausted");
  });

  it("enforces maxUnmeteredSuccessfulRequests (3) and maxUnmeteredCommittedCredits (50) end-to-end in reserveSeRankingCredits", async () => {
    const makeBaselineStorage = async () => {
      const storage = createInMemoryBillingReconciliationStorage();
      await recordDurableCommittedHistoricalEntry({
        organizationId: ORG,
        accountKey: CANONICAL,
        monthKey: MONTH,
        reservationId: "historical-phase-4d",
        operation: "backlinks_authority+backlinks_refdomains_count",
        committedUnits: 528,
        storage,
      });
      await reserveDurableCreditLedgerUnits({
        organizationId: ORG,
        accountKey: LEGACY,
        operation: "backlinks_summary",
        estimatedUnits: 100,
        reservationId: "dres_850dongy75tmxd84ueg",
        storage,
        monthKey: MONTH,
        now: NOW,
      });
      await markDurableReservationUncertain({
        organizationId: ORG,
        accountKey: LEGACY,
        reservationId: "dres_850dongy75tmxd84ueg",
        reason: "historical_zod_validation",
        storage,
        monthKey: MONTH,
        now: NOW,
      });
      const { baseline } = consolidateAggregateBalanceBaseline({
        canonicalAccountKey: CANONICAL,
        canonicalCommittedUnits: 528,
        legacyShadowAccountKey: LEGACY,
        legacyUncertainReservations: [
          { reservationId: "dres_850dongy75tmxd84ueg", estimatedUnits: 100 },
        ],
        unrelatedAccountKeys: [UNRELATED_HISTORICAL_NOVEMBER_KEY],
        initialAllowance: 100000,
        providerRemainingBalance: 99372,
        observedAt: "2026-12-07",
        subscriptionExpiresAt: "2026-12-17",
        operatorAuthorized: true,
        policyMode: "conservative_baseline_resumption",
        baselineUncertainIncludedInBalance: false,
      });
      await persistAggregateBalanceBaseline({
        organizationId: ORG,
        accountKey: CANONICAL,
        monthKey: MONTH,
        baseline,
        storage,
      });
      return storage;
    };

    const frozenClient = {
      getSubscription: vi.fn().mockResolvedValue({
        status: "active" as const,
        units_left: 99372,
        units_limit: 100000,
        expiration_date: "2026-12-17",
      }),
    } as unknown as SeRankingClient;

    // 1. Allows up to 3 sequential 10-credit unmetered requests, blocks the 4th while balance stays frozen at 99372,
    // and resumes cleanly once provider units_left reflects the 30-credit drop (99342).
    const storageReqCap = await makeBaselineStorage();
    for (let i = 0; i < 3; i++) {
      const res = await reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        accountKey: CANONICAL,
        client: frozenClient,
        storage: storageReqCap,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
      });
      await res.commit();
    }
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        accountKey: CANONICAL,
        client: frozenClient,
        storage: storageReqCap,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
      }),
    ).rejects.toThrow(/unmetered request cap exceeded/i);

    const droppedClient = {
      getSubscription: vi.fn().mockResolvedValue({
        status: "active" as const,
        units_left: 99342,
        units_limit: 100000,
        expiration_date: "2026-12-17",
      }),
    } as unknown as SeRankingClient;
    const fourthRes = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "backlinks_authority",
      count: 1,
      accountKey: CANONICAL,
      client: droppedClient,
      storage: storageReqCap,
      requireDurableStorage: true,
      monthKey: MONTH,
      now: NOW,
    });
    expect(fourthRes.estimatedUnits).toBe(10);
    await fourthRes.release();

    // 2. Blocks when liveUnmeteredCommitted + estimatedUnits > 50 (e.g., 30 unmetered + 30 requested = 60 > 50,
    // while request count 1 + 1 = 2 is still <= 3).
    const storageCreditCap = await makeBaselineStorage();
    const first30 = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "backlinks_refdomains_count",
      count: 15,
      accountKey: CANONICAL,
      client: frozenClient,
      storage: storageCreditCap,
      requireDurableStorage: true,
      monthKey: MONTH,
      now: NOW,
    });
    expect(first30.estimatedUnits).toBe(30);
    await first30.commit();
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 3,
        accountKey: CANONICAL,
        client: frozenClient,
        storage: storageCreditCap,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
      }),
    ).rejects.toThrow(/unmetered credit cap exceeded/i);
  });

  it("does not rewrite seranking:billing-account-state when reconciling a committed reservation", async () => {
    const { storage } = await seedDelayedMeteringFixture();
    const accountStateKey = billingAccountStateCacheKey(ORG, CANONICAL);
    const beforeState = await storage.getCachedWithEtag(accountStateKey);
    expect(beforeState.etag).not.toBeNull();

    const plan = await buildDelayedMeteringClosureDryRunPlan({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reservationId: "dres_1aj3lb54expmxdr2jpf",
      reconciledUnits: 10,
      initialAllowance: 100000,
      previousBaselineBalance: 99372,
      observedRemainingBalance: 99362,
      observedAt: "2026-12-07",
      observedAtPrecision: "date_only_exact_time_unknown",
      observedAtNote: "Dashboard balance 99,362 reported 2026-12-07T21:16:19Z",
      recordedAt: NOW.toISOString(),
      storage,
    });
    await applyDelayedMeteringClosureWithApproval({
      dryRun: false,
      confirmOperatorApproval: true,
      approvalDigest: plan.closureApprovalDigest,
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reservationId: "dres_1aj3lb54expmxdr2jpf",
      reconciledUnits: 10,
      observationToAppend: plan.observationToAppend,
      storage,
      requireDurableStorage: true,
    });

    const afterState = await storage.getCachedWithEtag(accountStateKey);
    expect(afterState.etag).toBe(beforeState.etag);
  });
});
