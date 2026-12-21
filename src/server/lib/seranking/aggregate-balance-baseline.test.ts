import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import {
  consolidateAggregateBalanceBaseline,
  operatorAggregateBalanceBaselineSchema,
  type AggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import {
  deriveAggregateBaselinePolicy,
  evaluateAggregateBaselineDrift,
  evaluateAggregateBaselineMonthlyCap,
  resolveAggregateBaselineExposure,
  assertAggregateBaselineDriftAllowsRequest,
} from "./aggregate-balance-baseline-policy";
import {
  aggregateBalanceBaselineCacheKey,
  persistAggregateBalanceBaseline,
  readAggregateBalanceBaseline,
  recordAggregateBaselineDriftCheck,
} from "./aggregate-balance-baseline-store";
import {
  resetSeRankingBillingAccountAliases,
  legacyTruncatedSha256Key,
} from "./account-identity";
import {
  createInMemoryBillingReconciliationStorage,
  getSeRankingBillingReconciliationGate,
  recordSeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import { resolveConcurrentActivityStatus } from "./billing-reconciliation-schemas";
import { resetCreditGuardState } from "./credits";
import {
  resolveEffectiveCreditExposure,
  verifySubscriptionSufficiency,
} from "./credits-durable";
import type { SeRankingClient } from "./client";
import {
  getDurableCreditLedgerExposure,
  markDurableReservationUncertain,
  reserveDurableCreditLedgerUnits,
} from "./durable-credit-ledger";
import { SeRankingCreditExhaustedError } from "./errors";

const ORG = "org-aggregate-baseline";
const CANONICAL =
  "40eabf651529a7b1c14dd863148bc47ef529c1337e50bd45592ed4cd6b9fd23a";
const LEGACY = "40eabf651529a7b1c14dd863148bc47e";
const NOVEMBER =
  "3fd8591b1c167bc505239f1b021f049c4d531ee46380f83a0b750f963bf3d890";
const MONTH = "2026-12";
const OBSERVED_AT = "2026-12-07T00:00:00.000Z";
const NOW = new Date(OBSERVED_AT);
const UNCERTAIN_RES_ID = "dres_850dongy75tmxd84ueg";

function consolidate(overrides: Record<string, unknown> = {}) {
  return consolidateAggregateBalanceBaseline({
    canonicalAccountKey: CANONICAL,
    canonicalCommittedUnits: 528,
    legacyShadowAccountKey: LEGACY,
    legacyUncertainReservations: [
      { reservationId: UNCERTAIN_RES_ID, estimatedUnits: 100 },
    ],
    unrelatedAccountKeys: [NOVEMBER],
    initialAllowance: 100000,
    providerRemainingBalance: 99372,
    observedAt: OBSERVED_AT,
    ...overrides,
  });
}

function buildBaseline(
  overrides: Record<string, unknown> = {},
): AggregateBalanceBaseline {
  return consolidate(overrides).baseline;
}

async function persist(
  storage: ReturnType<typeof createInMemoryBillingReconciliationStorage>,
  baseline: AggregateBalanceBaseline,
  accountKey = CANONICAL,
) {
  return persistAggregateBalanceBaseline({
    organizationId: ORG,
    accountKey,
    monthKey: MONTH,
    baseline,
    storage,
  });
}

describe("SE Ranking aggregate balance baseline", () => {
  beforeEach(() => {
    resetSeRankingBillingAccountAliases();
    resetCreditGuardState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("consolidates 64-char committed + 32-char uncertain into exactly 628 with zero double-count and leaves the November key untouched", () => {
    const result = consolidate();

    expect(result.consolidatedAggregateConsumption).toBe(628);
    expect(result.baseline.aggregateProviderConsumption).toBe(628);
    expect(result.baseline.historicalCommittedSpend).toBe(528);
    expect(result.baseline.historicalUncertainAttribution).toBe(100);
    // Counted once: 528 + 100, never 528 + 100 + 100.
    expect(
      result.baseline.historicalCommittedSpend +
        result.baseline.historicalUncertainAttribution,
    ).toBe(628);
    expect(result.baseline.baselineCoveredUncertainUnits).toBe(100);
    expect(result.baseline.baselineCoveredUncertainReservationIds).toEqual([
      UNCERTAIN_RES_ID,
    ]);
    expect(result.baseline.initialAllowance).toBe(100000);
    expect(result.baseline.providerRemainingBalance).toBe(99372);

    // The unrelated November key is preserved as an isolated exclusion, never
    // aliased, merged, or revoked.
    expect(result.excludedAccountKeys).toEqual([NOVEMBER]);
    expect(result.excludedAccountKeys).not.toContain(CANONICAL);
    expect(result.excludedAccountKeys).not.toContain(LEGACY);
    expect(legacyTruncatedSha256Key(CANONICAL)).toBe(LEGACY);
    expect(legacyTruncatedSha256Key(NOVEMBER)).not.toBe(LEGACY);

    // A legacy shadow that is not the deterministic truncation is refused.
    expect(() => consolidate({ legacyShadowAccountKey: NOVEMBER })).toThrow(
      SeRankingCreditExhaustedError,
    );
    // The November key can never be smuggled in as "unrelated" while also
    // colliding with a consolidated key.
    expect(() => consolidate({ unrelatedAccountKeys: [CANONICAL] })).toThrow(
      SeRankingCreditExhaustedError,
    );
    // Duplicate uncertain reservation ids would double-count.
    expect(() =>
      consolidate({
        legacyUncertainReservations: [
          { reservationId: UNCERTAIN_RES_ID, estimatedUnits: 100 },
          { reservationId: UNCERTAIN_RES_ID, estimatedUnits: 100 },
        ],
      }),
    ).toThrow(SeRankingCreditExhaustedError);
  });

  it("keeps the explicit three-state attribution distinct and never resolves historical uncertainty", async () => {
    const baseline = buildBaseline();
    expect(baseline.attributionStatus).toBe("unknown");
    expect(baseline.historicalAttributionResolved).toBe(false);
    expect(baseline.source).toBe("user_provided_dashboard_evidence");

    // Unknown attribution can never be marked resolved.
    expect(() =>
      operatorAggregateBalanceBaselineSchema.parse({
        ...baseline,
        historicalAttributionResolved: true,
      }),
    ).toThrow();

    // Backwards-compatible legacy mapping; omitted defaults to confirmed_none
    // for pre-existing callers, while the baseline path passes "unknown".
    expect(
      resolveConcurrentActivityStatus({
        otherConcurrentActivityObserved: true,
      }),
    ).toBe("confirmed_present");
    expect(
      resolveConcurrentActivityStatus({
        otherConcurrentActivityObserved: false,
      }),
    ).toBe("confirmed_none");
    expect(resolveConcurrentActivityStatus({})).toBe("confirmed_none");
    expect(resolveConcurrentActivityStatus({}, "unknown")).toBe("unknown");
    expect(
      resolveConcurrentActivityStatus({
        concurrentActivityStatus: "unknown",
        otherConcurrentActivityObserved: false,
      }),
    ).toBe("unknown");

    // An exact endpoint match under unknown concurrent attribution MUST NOT
    // clear the protective block.
    const storage = createInMemoryBillingReconciliationStorage();
    const delayed = await recordSeRankingBillingReconciliationOutcome({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reconciliationEventId: "evt-delayed",
      expectedCommittedSpend: 528,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage,
    });
    expect(delayed.protectiveBlockReason).not.toBeNull();

    const exactUnknown = await recordSeRankingBillingReconciliationOutcome({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reconciliationEventId: "evt-exact-unknown",
      expectedCommittedSpend: 528,
      observedConsumed: 528,
      subscriptionStatus: "active",
      concurrentActivityStatus: "unknown",
      storage,
    });
    expect(exactUnknown.status).toBe("concurrent_activity_conflict");
    expect(exactUnknown.resolved).toBe(false);
    expect(exactUnknown.protectiveBlockReason).not.toBeNull();

    const exactNone = await recordSeRankingBillingReconciliationOutcome({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      reconciliationEventId: "evt-exact-none",
      expectedCommittedSpend: 528,
      observedConsumed: 528,
      subscriptionStatus: "active",
      concurrentActivityStatus: "confirmed_none",
      storage,
    });
    expect(exactNone.resolved).toBe(true);
    expect(exactNone.protectiveBlockReason).toBeNull();
  });

  it("isolates the baseline per account and never touches the November key", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    await persist(
      storage,
      buildBaseline({
        policyMode: "conservative_baseline_resumption",
        operatorAuthorized: true,
        baselineUncertainIncludedInBalance: true,
        subscriptionExpiresAt: "2026-12-17",
      }),
    );

    const canonical = await readAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      storage,
    });
    expect(canonical?.accountKey).toBe(CANONICAL);
    expect(canonical?.aggregateProviderConsumption).toBe(628);

    // A different account (including the isolated November key) sees nothing.
    for (const otherKey of [
      NOVEMBER,
      LEGACY,
      "ffffffffffffcccccccccccccccccccccccccccccccccccccccccccccccccccc",
    ]) {
      const other = await readAggregateBalanceBaseline({
        organizationId: ORG,
        accountKey: otherKey,
        monthKey: MONTH,
        storage,
      });
      expect(other).toBeNull();
    }

    // The November key has no baseline record at all.
    const novemberEntry = await storage.getCachedWithEtag(
      aggregateBalanceBaselineCacheKey(ORG, NOVEMBER, MONTH),
    );
    expect(novemberEntry.data).toBeNull();

    // A different organization is isolated too.
    const otherOrg = await readAggregateBalanceBaseline({
      organizationId: "org-other",
      accountKey: CANONICAL,
      monthKey: MONTH,
      storage,
    });
    expect(otherOrg).toBeNull();
  });

  it("adopts 99,372 / 628 while preserving the monthly cap floor", () => {
    const baseline = buildBaseline();
    const policy = deriveAggregateBaselinePolicy(baseline);
    expect(policy.totalSpendFloor).toBe(628);
    expect(policy.providerRemainingBalance).toBe(99372);
    expect(policy.attributionStatus).toBe("unknown");
    expect(policy.historicalAttributionResolved).toBe(false);

    const withinCap = evaluateAggregateBaselineMonthlyCap({
      baseline,
      committedUnits: 528,
      requestedUnits: 100,
      monthlyCap: 728,
    });
    expect(withinCap.monthlyCapSpendFloor).toBe(628);
    expect(withinCap.totalIfApproved).toBe(728);
    expect(withinCap.allowed).toBe(true);

    // 628 + 101 > 728: the aggregate floor is never weakened.
    const overCap = evaluateAggregateBaselineMonthlyCap({
      baseline,
      committedUnits: 528,
      requestedUnits: 101,
      monthlyCap: 728,
    });
    expect(overCap.allowed).toBe(false);

    // Even with zero locally committed units, the 628 aggregate floor applies.
    const zeroCommitted = evaluateAggregateBaselineMonthlyCap({
      baseline,
      committedUnits: 0,
      requestedUnits: 629,
      monthlyCap: 628,
    });
    expect(zeroCommitted.monthlyCapSpendFloor).toBe(628);
    expect(zeroCommitted.allowed).toBe(false);
  });

  it("retains the 100-unit safety buffer unless inclusion is established, and avoids double-subtraction when established", () => {
    const bufferBaseline = buildBaseline({
      baselineUncertainIncludedInBalance: false,
    });
    const buffered = resolveAggregateBaselineExposure({
      baseline: bufferBaseline,
      committedUnits: 528,
      unresolvedReservations: [
        { reservationId: UNCERTAIN_RES_ID, estimatedUnits: 100 },
      ],
    });
    expect(buffered.excludedFromBalanceCheckUnits).toBe(0);
    expect(buffered.balanceCheckPendingUnits).toBe(100);
    expect(buffered.effectiveUnitsLeft).toBe(99372 - 100);
    expect(buffered.monthlyCapCommittedSpend).toBe(628);

    const baseline = buildBaseline({
      baselineUncertainIncludedInBalance: true,
    });

    const coveredOnly = resolveAggregateBaselineExposure({
      baseline,
      committedUnits: 528,
      unresolvedReservations: [
        { reservationId: UNCERTAIN_RES_ID, estimatedUnits: 100 },
      ],
    });
    expect(coveredOnly.baselineCoveredUnresolvedUnits).toBe(100);
    expect(coveredOnly.nonBaselinePendingUnits).toBe(0);
    expect(coveredOnly.balanceCheckPendingUnits).toBe(0);
    expect(coveredOnly.effectiveUnitsLeft).toBe(99372);
    expect(coveredOnly.monthlyCapCommittedSpend).toBe(628);

    const withNewHold = resolveAggregateBaselineExposure({
      baseline,
      committedUnits: 528,
      unresolvedReservations: [
        { reservationId: UNCERTAIN_RES_ID, estimatedUnits: 100 },
        { reservationId: "dres_new_hold", estimatedUnits: 250 },
      ],
    });
    expect(withNewHold.baselineCoveredUnresolvedUnits).toBe(100);
    expect(withNewHold.nonBaselinePendingUnits).toBe(250);
    expect(withNewHold.balanceCheckPendingUnits).toBe(250);
    expect(withNewHold.effectiveUnitsLeft).toBe(99372 - 250);
    // Additive: 628 aggregate + the new 250 hold (never hidden under 628).
    expect(withNewHold.monthlyCapCommittedSpend).toBe(878);
  });

  it("integrates the double-subtraction fix through resolveEffectiveCreditExposure", async () => {
    const storage = createInMemoryBillingReconciliationStorage();

    // Legacy 32-char shadow uncertain hold covered by the baseline.
    await reserveDurableCreditLedgerUnits({
      organizationId: ORG,
      accountKey: LEGACY,
      operation: "backlinks_authority",
      estimatedUnits: 100,
      reservationId: UNCERTAIN_RES_ID,
      monthlyCap: 100000,
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    await markDurableReservationUncertain({
      organizationId: ORG,
      accountKey: LEGACY,
      reservationId: UNCERTAIN_RES_ID,
      reason: "timeout_after_dispatch",
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    await persist(
      storage,
      buildBaseline({
        policyMode: "conservative_baseline_resumption",
        operatorAuthorized: true,
        baselineUncertainIncludedInBalance: true,
        subscriptionExpiresAt: "2026-12-17",
      }),
    );

    const options = {
      organizationId: ORG,
      operation: "backlinks_authority" as const,
      storage,
      requireDurableStorage: true,
    };
    const baseExposure = await resolveEffectiveCreditExposure({
      options,
      scopedAccountKey: CANONICAL,
      billingAccountKey: CANONICAL,
      credentialFingerprint: CANONICAL,
      spentUnits: 0,
      inMemoryPending: 0,
      monthKey: MONTH,
      now: NOW,
    });
    // 100 pending is covered, so the balance check subtracts 0 from 99,372.
    expect(baseExposure.effectivePending).toBe(100);
    expect(baseExposure.balanceCheckPendingUnits).toBe(0);
    expect(baseExposure.monthlyCapCommittedSpend).toBe(628);

    // A genuinely new post-baseline hold still reduces units_left headroom.
    await reserveDurableCreditLedgerUnits({
      organizationId: ORG,
      accountKey: CANONICAL,
      operation: "backlinks_authority",
      estimatedUnits: 250,
      reservationId: "dres_new_hold",
      monthlyCap: 100000,
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    const withNewHold = await resolveEffectiveCreditExposure({
      options,
      scopedAccountKey: CANONICAL,
      billingAccountKey: CANONICAL,
      credentialFingerprint: CANONICAL,
      spentUnits: 0,
      inMemoryPending: 0,
      monthKey: MONTH,
      now: NOW,
    });
    expect(withNewHold.effectivePending).toBe(350);
    expect(withNewHold.balanceCheckPendingUnits).toBe(250);
    // 628 aggregate + the new 250 hold.
    expect(withNewHold.monthlyCapCommittedSpend).toBe(878);
  });

  it("survives a restart: baseline, cap floor, and unresolved holds persist across resetCreditGuardState()", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const hold = await reserveDurableCreditLedgerUnits({
      organizationId: ORG,
      accountKey: CANONICAL,
      operation: "backlinks_authority",
      estimatedUnits: 440,
      monthlyCap: 100000,
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    await markDurableReservationUncertain({
      organizationId: ORG,
      accountKey: CANONICAL,
      reservationId: hold.reservationId,
      reason: "timeout_after_dispatch",
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    await persist(
      storage,
      buildBaseline({
        policyMode: "conservative_baseline_resumption",
        operatorAuthorized: true,
        baselineUncertainIncludedInBalance: true,
        subscriptionExpiresAt: "2026-12-17",
      }),
    );

    resetCreditGuardState();

    const reread = await readAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      storage,
    });
    expect(reread?.aggregateProviderConsumption).toBe(628);
    expect(reread?.providerRemainingBalance).toBe(99372);
    expect(deriveAggregateBaselinePolicy(reread!).totalSpendFloor).toBe(628);

    const exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: CANONICAL,
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    expect(exposure.uncertainUnits).toBe(440);

    // The new (non-baseline) hold still reduces headroom after restart.
    const adjusted = resolveAggregateBaselineExposure({
      baseline: reread!,
      committedUnits: 528,
      unresolvedReservations: [
        { reservationId: hold.reservationId, estimatedUnits: 440 },
      ],
    });
    expect(adjusted.nonBaselinePendingUnits).toBe(440);
    expect(adjusted.effectiveUnitsLeft).toBe(99372 - 440);
  });

  it("is idempotent: replaying the same baseline event cannot double-add 628 or 100", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const baseline = buildBaseline();

    const first = await persist(storage, baseline);
    expect(first.replayed).toBe(false);
    const second = await persist(storage, baseline);
    expect(second.replayed).toBe(true);

    const stored = await readAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      storage,
    });
    expect(stored?.aggregateProviderConsumption).toBe(628);
    expect(stored?.historicalUncertainAttribution).toBe(100);
    expect(stored?.baselineCoveredUncertainUnits).toBe(100);

    // A different (still valid) baseline under the same scope is refused
    // instead of silently overwriting the operator authorization.
    const conflicting = buildBaseline({
      canonicalCommittedUnits: 529,
      providerRemainingBalance: 99371,
    });
    await expect(persist(storage, conflicting)).rejects.toThrow(
      SeRankingCreditExhaustedError,
    );
    const stillStored = await readAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      storage,
    });
    expect(stillStored?.aggregateProviderConsumption).toBe(628);
  });

  it("retains the protective block by default and fails closed on unexplained consumption", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const baseline = buildBaseline();
    expect(baseline.policyMode).toBe("protective_block_retained");
    expect(baseline.protectiveBlockRetained).toBe(true);
    expect(
      deriveAggregateBaselinePolicy(baseline).protectiveBlockRetained,
    ).toBe(true);

    await persist(storage, baseline);
    const gate = await getSeRankingBillingReconciliationGate(
      ORG,
      CANONICAL,
      storage,
      { now: NOW },
    );
    expect(gate.allowed).toBe(false);
    expect(gate.protectiveBlockReason).toContain("Aggregate balance baseline");
    // Only the committed portion is exposed, so pending exposure is not
    // double-counted against the monthly cap.
    expect(gate.committedLocalSpend).toBe(528);

    // Expected balance is 99,372 - postBaselineSpend. 99,000 is unexplained.
    const drift = evaluateAggregateBaselineDrift({
      baseline,
      observedUnitsLeft: 99000,
    });
    expect(drift.unexpectedOverConsumption).toBe(true);
    expect(drift.status).toBe("unexpected_over_consumption");
    expect(drift.discrepancyUnits).toBe(372);
    expect(() => assertAggregateBaselineDriftAllowsRequest(drift)).toThrow(
      SeRankingCreditExhaustedError,
    );

    // A matching observation is allowed.
    const matching = evaluateAggregateBaselineDrift({
      baseline,
      observedUnitsLeft: 99372 - 250,
      expectedPostBaselineSpend: 250,
    });
    expect(matching.unexpectedOverConsumption).toBe(false);
    expect(() =>
      assertAggregateBaselineDriftAllowsRequest(matching),
    ).not.toThrow();

    // Persist the discrepancy: the block stays active.
    const recorded = await recordAggregateBaselineDriftCheck({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      observedUnitsLeft: 99000,
      storage,
    });
    expect(recorded.recorded).toBe(true);
    const stored = await readAggregateBalanceBaseline({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      storage,
    });
    expect(stored?.driftDiscrepancy).toBe(true);
    expect(deriveAggregateBaselinePolicy(stored!).protectiveBlockRetained).toBe(
      true,
    );
  });

  it("re-blocks a conservative resumption baseline after unexplained consumption", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const resumption = buildBaseline({
      policyMode: "conservative_baseline_resumption",
      operatorAuthorized: true,
    });
    expect(resumption.protectiveBlockRetained).toBe(false);
    expect(
      deriveAggregateBaselinePolicy(resumption).protectiveBlockRetained,
    ).toBe(false);

    await persist(storage, resumption);
    const allowedGate = await getSeRankingBillingReconciliationGate(
      ORG,
      CANONICAL,
      storage,
      { now: NOW },
    );
    expect(allowedGate.allowed).toBe(true);

    const drift = evaluateAggregateBaselineDrift({
      baseline: resumption,
      observedUnitsLeft: 99000,
    });
    expect(drift.protectiveBlockActive).toBe(true);

    const recorded = await recordAggregateBaselineDriftCheck({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      observedUnitsLeft: 99000,
      storage,
    });
    expect(recorded.recorded).toBe(true);

    const blockedGate = await getSeRankingBillingReconciliationGate(
      ORG,
      CANONICAL,
      storage,
      { now: NOW },
    );
    expect(blockedGate.allowed).toBe(false);
    expect(blockedGate.protectiveBlockReason).toContain("drift discrepancy");
  });

  it("fails closed through the live subscription check when units_left shows unexplained consumption", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const storage = createInMemoryBillingReconciliationStorage();
    await persist(
      storage,
      buildBaseline({
        policyMode: "conservative_baseline_resumption",
        operatorAuthorized: true,
      }),
    );

    const driftGuard = {
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      expectedPostBaselineSpend: 0,
      storage,
    };
    const makeClient = (unitsLeft: number) =>
      ({
        getSubscription: vi.fn().mockResolvedValue({
          status: "active",
          units_left: unitsLeft,
          units_limit: 100000,
          expiration_date: "2026-12-17",
        }),
      }) as unknown as SeRankingClient;

    // Observed balance matches 99,372 with no post-baseline spend: allowed.
    await expect(
      verifySubscriptionSufficiency({
        client: makeClient(99372),
        accountKey: CANONICAL,
        subscriptionByAccount: new Map(),
        estimatedUnits: 100,
        balanceCheckPendingUnits: 0,
        driftGuard,
        wallet: null,
        now: NOW,
      }),
    ).resolves.toBeUndefined();

    // 372 units below the expected balance are unexplained: fail closed and
    // persist the discrepancy so the gate re-blocks.
    await expect(
      verifySubscriptionSufficiency({
        client: makeClient(99000),
        accountKey: CANONICAL,
        subscriptionByAccount: new Map(),
        estimatedUnits: 100,
        balanceCheckPendingUnits: 0,
        driftGuard,
        wallet: null,
        now: NOW,
      }),
    ).rejects.toThrow(/drift|over-consumption/i);

    const gate = await getSeRankingBillingReconciliationGate(
      ORG,
      CANONICAL,
      storage,
      { now: NOW },
    );
    expect(gate.allowed).toBe(false);
    expect(gate.protectiveBlockReason).toContain("drift discrepancy");
  });

  it("verifies valid and expired subscription boundaries deterministically under controlled clock", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    await persist(
      storage,
      buildBaseline({
        policyMode: "conservative_baseline_resumption",
        operatorAuthorized: true,
      }),
    );

    const driftGuard = {
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      expectedPostBaselineSpend: 0,
      storage,
    };
    const makeClient = (unitsLeft: number) =>
      ({
        getSubscription: vi.fn().mockResolvedValue({
          status: "active",
          units_left: unitsLeft,
          units_limit: 100000,
          expiration_date: "2026-12-17",
        }),
      }) as unknown as SeRankingClient;

    const verifyAt = (now?: Date) =>
      verifySubscriptionSufficiency({
        client: makeClient(99372),
        accountKey: CANONICAL,
        subscriptionByAccount: new Map(),
        estimatedUnits: 100,
        balanceCheckPendingUnits: 0,
        driftGuard,
        wallet: null,
        ...(now ? { now } : {}),
      });

    // Valid before expiry: explicit `now` and system-clock-only paths agree.
    await expect(
      verifyAt(new Date("2026-12-16T23:59:59.000Z")),
    ).resolves.toBeUndefined();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T23:59:59.000Z"));
    await expect(verifyAt()).resolves.toBeUndefined();

    // Exact expiration boundary and post-expiration both fail closed, whether
    // evaluated through the controlled system clock or an explicit `now`.
    for (const instant of [
      "2026-12-17T00:00:00.000Z",
      "2026-12-18T00:00:00.000Z",
    ]) {
      const at = new Date(instant);
      vi.setSystemTime(at);
      await expect(verifyAt()).rejects.toThrow(SeRankingCreditExhaustedError);
      await expect(verifyAt()).rejects.toThrow(
        /expiration_date|cannot authorize a billable reservation/i,
      );
      await expect(verifyAt(at)).rejects.toThrow(SeRankingCreditExhaustedError);
      await expect(verifyAt(at)).rejects.toThrow(
        /expiration_date|cannot authorize a billable reservation/i,
      );
    }
  });

  it("restores the real clock after timer-controlled tests", () => {
    expect(vi.isFakeTimers()).toBe(false);
  });
});
