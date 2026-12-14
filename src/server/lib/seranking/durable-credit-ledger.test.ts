import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import {
  assertBillingReconciliationAllowsRequest,
  createInMemoryBillingReconciliationStorage,
  getSeRankingBillingReconciliationGate,
  resetBillingReconciliationFallback,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import {
  getDurableCreditLedgerExposure,
  releaseDurableReservation,
} from "./durable-credit-ledger";
import {
  getSeRankingAccountProtectiveBlock,
  getSeRankingAccountSpend,
  recordAndAssertProtectiveBlock,
  reserveSeRankingCredits,
  resetCreditGuardState,
} from "./credits";
import { SeRankingCreditExhaustedError } from "./errors";

const ORG = "org-durable-ledger";
const ACCT_A = "fp-durable-ledger-acct-a";
const ACCT_B = "fp-durable-ledger-acct-b";
const richSubscriptionClient = {
  getSubscription: async () => ({
    status: "active" as const,
    units_left: 1_000_000,
    units_limit: 1_000_000,
  }),
};

describe("durable SE Ranking credit ledger (isolated disposable storage)", () => {
  let storage: BillingReconciliationStorage;

  beforeEach(() => {
    storage = createInMemoryBillingReconciliationStorage();
    resetCreditGuardState();
    resetBillingReconciliationFallback();
  });

  it("reserves durably before dispatch, marks dispatched, commits on 2xx, and records committed consumption", async () => {
    const reservation = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "backlinks_authority",
      count: 10,
      accountKey: ACCT_A,
      client: richSubscriptionClient,
      customMonthlyCap: 1000,
      storage,
    });
    expect(reservation.estimatedUnits).toBe(100);

    let exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
    });
    expect(exposure.activeReservedUnits).toBe(100);
    expect(exposure.committedUnits).toBe(0);

    await reservation.markDispatched?.({ endpoint: "/v1/backlinks/authority" });
    expect(reservation.getState?.()).toBe("dispatched");

    exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
    });
    expect(exposure.activeReservedUnits).toBe(0);
    expect(exposure.dispatchedUnits).toBe(100);
    // A dispatched hold is never treated as reusable budget.
    expect(exposure.totalExposureUnits).toBe(100);

    await reservation.commit(100);
    expect(reservation.getState?.()).toBe("committed");
    exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
    });
    expect(exposure.dispatchedUnits).toBe(0);
    expect(exposure.committedUnits).toBe(100);
    expect(exposure.totalExposureUnits).toBe(100);
    expect(getSeRankingAccountSpend(ORG, ACCT_A)).toBe(100);
  });

  it("holds ambiguous undefined/504 failures as uncertain and NEVER releases dispatched or uncertain holds", async () => {
    // Ambiguous timeout (upstream status undefined) after dispatch.
    const uncertain = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "domain_overview",
      accountKey: ACCT_A,
      client: richSubscriptionClient,
      customMonthlyCap: 1000,
      storage,
    });
    await uncertain.markDispatched?.({ endpoint: "domain_overview" });
    await uncertain.markUncertain?.("network abort after dispatch");
    expect(uncertain.getState?.()).toBe("uncertain");

    // release() is a strict no-op once dispatched/uncertain.
    await uncertain.release();
    expect(uncertain.getState?.()).toBe("uncertain");

    let exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
    });
    expect(exposure.uncertainUnits).toBe(100);
    expect(exposure.totalExposureUnits).toBe(100);

    // The durable row-level release is refused for non-reserved states.
    const released = await releaseDurableReservation({
      organizationId: ORG,
      accountKey: ACCT_A,
      reservationId: uncertain.reservationId,
      storage,
    });
    expect(released).toBe(false);
    exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
    });
    expect(exposure.uncertainUnits).toBe(100);
  });

  it("enforces the exact monthly cap under concurrent Promise.all CAS collisions with zero overspend", async () => {
    const attempts = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        reserveSeRankingCredits({
          organizationId: ORG,
          operation: "domain_overview", // 100 credits each
          accountKey: ACCT_A,
          client: richSubscriptionClient,
          customMonthlyCap: 300,
          storage,
        }),
      ),
    );
    const fulfilled = attempts.filter((a) => a.status === "fulfilled");
    const rejected = attempts.filter((a) => a.status === "rejected");
    expect(fulfilled).toHaveLength(3);
    expect(rejected).toHaveLength(2);
    for (const rejection of rejected) {
      expect(rejection.reason).toBeInstanceOf(SeRankingCreditExhaustedError);
    }
    const exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
    });
    expect(exposure.activeReservedUnits).toBe(300);
    expect(exposure.totalExposureUnits).toBe(300);
  });

  it("simulated process crash after dispatch: restarted process still counts the crashed dispatched reservation", async () => {
    const crashed = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "backlinks_authority",
      count: 5, // 50 credits
      accountKey: ACCT_A,
      client: richSubscriptionClient,
      customMonthlyCap: 1000,
      storage,
    });
    await crashed.markDispatched?.({ endpoint: "/v1/backlinks/authority" });

    // Simulated process crash: ALL in-memory maps are wiped; the disposable
    // durable storage survives.
    resetCreditGuardState();
    expect(getSeRankingAccountSpend(ORG, ACCT_A)).toBe(0);

    // The crashed dispatched hold still counts against the monthly cap.
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "domain_overview", // 100 credits
        accountKey: ACCT_A,
        client: richSubscriptionClient,
        customMonthlyCap: 140,
        storage,
      }),
    ).rejects.toThrow(/monthly credit limit reached/i);

    // ...and against the subscription balance check.
    const lowBalanceClient = {
      getSubscription: async () => ({
        status: "active" as const,
        units_left: 130,
        units_limit: 100000,
      }),
    };
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "domain_overview",
        accountKey: ACCT_A,
        client: lowBalanceClient,
        customMonthlyCap: 1000,
        storage,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // With enough headroom the reservation succeeds, but the durable ledger
    // still carries the crashed hold — its budget is never reused.
    const restarted = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "domain_overview",
      accountKey: ACCT_A,
      client: richSubscriptionClient,
      customMonthlyCap: 1000,
      storage,
    });
    const exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
    });
    expect(exposure.dispatchedUnits).toBe(50);
    expect(exposure.activeReservedUnits).toBe(100);
    expect(exposure.totalExposureUnits).toBe(150);
    await restarted.release();
  });

  it("counts cross-month unresolved exposure and protective blocks into month M+1", async () => {
    // Month M (2026-11): dispatched + uncertain holds that never settled.
    const monthMReservation = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "backlinks_authority",
      count: 5, // 50 credits
      accountKey: ACCT_A,
      client: richSubscriptionClient,
      customMonthlyCap: 1000,
      storage,
      now: new Date("2026-11-20T12:00:00.000Z"),
    });
    await monthMReservation.markDispatched?.({
      endpoint: "/v1/backlinks/authority",
    });
    await monthMReservation.markUncertain?.(
      "timeout after dispatch in month M",
    );

    // Month M+1 (2026-12): the unresolved exposure still counts.
    const next = new Date("2026-12-05T12:00:00.000Z");
    const exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
      now: next,
    });
    expect(exposure.monthKey).toBe("2026-12");
    expect(exposure.prevMonthKey).toBe("2026-11");
    expect(exposure.prevMonthUnresolvedUnits).toBe(50);

    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "domain_overview", // 100 credits
        accountKey: ACCT_A,
        client: richSubscriptionClient,
        customMonthlyCap: 140, // 50 unresolved + 100 requested > 140
        storage,
        now: next,
      }),
    ).rejects.toThrow(/monthly credit limit reached/i);

    // A month-M protective block also blocks authorization in month M+1.
    await recordAndAssertProtectiveBlock({
      organizationId: ORG,
      accountKey: ACCT_B,
      reason: "Unreconciled uncertain consumption from month M.",
      expectedCommittedSpend: 50,
      storage,
      monthKey: "2026-11",
    });
    const gate = await getSeRankingBillingReconciliationGate(
      ORG,
      ACCT_B,
      storage,
    );
    expect(gate.allowed).toBe(false);
    await expect(
      assertBillingReconciliationAllowsRequest(ORG, ACCT_B, storage),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("isolates credential rotation: account B is unaffected by blocked/spent account A", async () => {
    const spent = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "domain_overview",
      accountKey: ACCT_A,
      client: richSubscriptionClient,
      customMonthlyCap: 1000,
      storage,
    });
    expect(() => spent).not.toThrow();
    await spent.commit(100);
    await recordAndAssertProtectiveBlock({
      organizationId: ORG,
      accountKey: ACCT_A,
      reason: "Unreconciled uncertain consumption.",
      expectedCommittedSpend: 528,
      storage,
    });

    // Account A is durably blocked (even after a restart).
    resetCreditGuardState();
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "domain_overview",
        accountKey: ACCT_A,
        client: richSubscriptionClient,
        customMonthlyCap: 1000,
        storage,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Account B (rotated credential) is isolated and can reserve cleanly.
    const resB = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "domain_overview",
      accountKey: ACCT_B,
      client: richSubscriptionClient,
      customMonthlyCap: 150,
      storage,
    });
    await resB.commit(100);
    const exposureB = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_B,
      storage,
    });
    expect(exposureB.committedUnits).toBe(100);
    expect(exposureB.totalExposureUnits).toBe(100);
  });

  it("activates BOTH in-memory and durable protective blocks that survive a process restart", async () => {
    await recordAndAssertProtectiveBlock({
      organizationId: ORG,
      accountKey: ACCT_A,
      reason: "Unreconciled uncertain consumption.",
      expectedCommittedSpend: 440,
      storage,
    });
    expect(getSeRankingAccountProtectiveBlock(ORG, ACCT_A)).toContain(
      "Unreconciled",
    );

    // Simulated restart: in-memory block gone, durable block still active.
    resetCreditGuardState();
    expect(getSeRankingAccountProtectiveBlock(ORG, ACCT_A)).toBeNull();
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "domain_overview",
        accountKey: ACCT_A,
        client: richSubscriptionClient,
        storage,
      }),
    ).rejects.toThrow(/protective block active/i);
  });

  it("treats a higher durable reconciliation committed floor as committed spend without double counting", async () => {
    // Historical import floor: 528 committed via the reconciliation record.
    await recordAndAssertProtectiveBlock({
      organizationId: ORG,
      accountKey: ACCT_A,
      reason: "Historical import pending reconciliation.",
      expectedCommittedSpend: 528,
      storage,
    });
    // The protective block is NOT active in this scenario — clear it with an
    // exact verified reconciliation before asserting the committed floor.
    const { recordSeRankingBillingReconciliationOutcome } =
      await import("./billing-reconciliation");
    await recordSeRankingBillingReconciliationOutcome({
      organizationId: ORG,
      accountKey: ACCT_A,
      reconciliationEventId: "evt-floor-clear",
      expectedCommittedSpend: 528,
      observedConsumed: 528,
      subscriptionStatus: "active",
      storage,
    });
    const gate = await getSeRankingBillingReconciliationGate(
      ORG,
      ACCT_A,
      storage,
    );
    expect(gate.allowed).toBe(true);
    expect(gate.committedLocalSpend).toBe(528);
    // Simulate a fresh process after clearing the durable protective block so the
    // committed floor (528) is evaluated without stale in-memory block state.
    resetCreditGuardState();

    // The ledger is EMPTY (no reservation rows), yet the reconciliation floor
    // of 528 still counts against the monthly cap — max(), never added.
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 6, // 60 credits: 528 floor + 60 > 580 cap
        accountKey: ACCT_A,
        client: richSubscriptionClient,
        customMonthlyCap: 580,
        storage,
      }),
    ).rejects.toThrow(/monthly credit limit reached/i);

    const ok = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "backlinks_authority",
      count: 5, // 50 credits: 528 floor + 50 = 578 <= 580
      accountKey: ACCT_A,
      client: richSubscriptionClient,
      customMonthlyCap: 580,
      storage,
    });
    await ok.release();
  });

  it("fails closed: requireDurableStorage without storage, throwing storage, and corrupt records", async () => {
    // No R2 CAS binding in this hermetic runtime: requiring durable storage
    // without an explicit seam fails closed.
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "domain_overview",
        accountKey: ACCT_A,
        client: richSubscriptionClient,
        requireDurableStorage: true,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Throwing storage: transport failures propagate fail-closed.
    const throwing: BillingReconciliationStorage = {
      getCachedWithEtag: async () => {
        throw new Error("r2 transport down");
      },
      putCachedIfMatch: async () => {
        throw new Error("r2 transport down");
      },
    };
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "domain_overview",
        accountKey: ACCT_A,
        client: richSubscriptionClient,
        storage: throwing,
      }),
    ).rejects.toThrow(/r2 transport down|failed closed/i);

    // Corrupt durable JSON: NEVER silently reset to an empty ledger.
    const corrupt: BillingReconciliationStorage = {
      getCachedWithEtag: async () => ({
        data: { corrupted: "not-a-ledger" },
        etag: "corrupt-etag",
      }),
      putCachedIfMatch: async () => true,
    };
    await expect(
      getDurableCreditLedgerExposure({
        organizationId: ORG,
        accountKey: ACCT_A,
        storage: corrupt,
      }),
    ).rejects.toThrow(/failed closed/i);
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "domain_overview",
        accountKey: ACCT_A,
        client: richSubscriptionClient,
        storage: corrupt,
      }),
    ).rejects.toThrow(/fail(?:ed|ing) closed/i);
  });

  it("keeps a process restart simulation honest: resetCreditGuardState clears only process-local state", async () => {
    const reservation = await reserveSeRankingCredits({
      organizationId: ORG,
      operation: "domain_overview",
      accountKey: ACCT_A,
      client: richSubscriptionClient,
      customMonthlyCap: 1000,
      storage,
    });
    resetCreditGuardState();
    // The disposable storage still holds the reservation: exposure persists.
    const exposure = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: ACCT_A,
      storage,
    });
    expect(exposure.activeReservedUnits).toBe(100);
    // ...while the fresh in-memory maps read zero.
    expect(getSeRankingAccountSpend(ORG, ACCT_A)).toBe(0);
    await reservation.release();
  });
});
