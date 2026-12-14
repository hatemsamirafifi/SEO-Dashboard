import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

let mockCasSeq = 0;
const mockR2Cas = new Map<string, { data: unknown; etag: string }>();

vi.mock("@/server/lib/r2-cache", () => ({
  getCachedWithEtag: vi.fn(async (key: string) => {
    const entry = mockR2Cas.get(key);
    return {
      data: entry ? structuredClone(entry.data) : null,
      etag: entry?.etag ?? null,
    };
  }),
  putCachedIfMatch: vi.fn(
    async (
      key: string,
      data: unknown,
      _ttlSeconds: number,
      expectedEtag: string | null,
    ) => {
      const existing = mockR2Cas.get(key);
      const matches =
        expectedEtag === null
          ? existing === undefined
          : existing !== undefined && existing.etag === expectedEtag;
      if (!matches) return false;
      mockCasSeq += 1;
      mockR2Cas.set(key, {
        data: structuredClone(data),
        etag: `etag_${mockCasSeq}`,
      });
      return true;
    },
  ),
  getCached: vi.fn(async () => null),
  setCached: vi.fn(async () => {}),
  deleteCached: vi.fn(async () => {}),
}));

import {
  assertBillingReconciliationAllowsRequest,
  billingReconciliationEventSchema,
  createInMemoryBillingReconciliationStorage,
  getSeRankingBillingReconciliationGate,
  getSeRankingBillingReconciliationRecord,
  recordSeRankingBillingReconciliationOutcome,
  resetBillingReconciliationFallback,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import { SeRankingCreditExhaustedError } from "./errors";

const ORG_ID = "org-billing-recon";
const ACCT = "fp-billing-alpha-0001";
const ACCT_OTHER = "fp-billing-beta-0002";
const PILOT_SPEND = 528;

function makeEvent(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: ORG_ID,
    accountKey: ACCT,
    reconciliationEventId: `evt-${Math.random().toString(36).slice(2, 10)}`,
    expectedCommittedSpend: PILOT_SPEND,
    observedConsumed: PILOT_SPEND,
    subscriptionStatus: "active" as const,
    otherConcurrentActivityObserved: false,
    ...overrides,
  };
}

describe("durable SE Ranking billing reconciliation ledger", () => {
  beforeEach(() => {
    mockR2Cas.clear();
    mockCasSeq = 0;
    resetBillingReconciliationFallback();
  });

  it("1. classifies an immediate matching deduction as reconciled_immediate_match without a block", async () => {
    const outcome = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({ reconciliationEventId: "evt-immediate" }),
    );

    expect(outcome.status).toBe("reconciled_immediate_match");
    expect(outcome.replayed).toBe(false);
    expect(outcome.eventKey).toBe("evt:evt-immediate");
    expect(outcome.committedLocalSpend).toBe(PILOT_SPEND);
    expect(outcome.resolved).toBe(true);
    expect(outcome.protectiveBlockReason).toBeNull();
    expect(outcome.protectiveBlockedAt).toBeNull();
    expect(outcome.observedUpstreamDeduction).toBe(PILOT_SPEND);

    const gate = await getSeRankingBillingReconciliationGate(ORG_ID, ACCT);
    expect(gate.allowed).toBe(true);
    expect(gate.committedLocalSpend).toBe(PILOT_SPEND);
    await assertBillingReconciliationAllowsRequest(ORG_ID, ACCT);
  });

  it("2. keeps delayed metering pending then confirms once via reconciled_delayed_match without double-charging", async () => {
    const pending = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-delayed-a",
        observedConsumed: 0,
      }),
    );
    expect(pending.status).toBe("delayed_metering_pending");
    expect(pending.committedLocalSpend).toBe(PILOT_SPEND);
    expect(pending.resolved).toBe(false);
    expect(pending.protectiveBlockReason).toContain("Delayed metering pending");
    expect(pending.protectiveBlockedAt).not.toBeNull();

    const blockedGate = await getSeRankingBillingReconciliationGate(
      ORG_ID,
      ACCT,
    );
    expect(blockedGate.allowed).toBe(false);
    await expect(
      assertBillingReconciliationAllowsRequest(ORG_ID, ACCT),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    const confirmed = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-delayed-b",
        observedConsumed: PILOT_SPEND,
      }),
    );
    expect(confirmed.status).toBe("reconciled_delayed_match");
    expect(confirmed.committedLocalSpend).toBe(PILOT_SPEND);
    expect(confirmed.resolved).toBe(true);
    expect(confirmed.protectiveBlockReason).toBeNull();

    const gate = await getSeRankingBillingReconciliationGate(ORG_ID, ACCT);
    expect(gate.allowed).toBe(true);
    expect(gate.committedLocalSpend).toBe(PILOT_SPEND);

    // Replaying the confirmation never double-charges or double-releases.
    const replay = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-delayed-b",
        observedConsumed: PILOT_SPEND,
      }),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.status).toBe("reconciled_delayed_match");
    expect(replay.committedLocalSpend).toBe(PILOT_SPEND);
    expect(replay.protectiveBlockReason).toBeNull();
  });

  it("3. keeps partial deduction pending with the conservative committed spend and a durable block", async () => {
    const outcome = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-partial",
        observedConsumed: 264,
      }),
    );

    expect(outcome.status).toBe("partial_deduction_pending");
    expect(outcome.committedLocalSpend).toBe(PILOT_SPEND);
    expect(outcome.resolved).toBe(false);
    expect(outcome.protectiveBlockReason).toContain(
      "Partial deduction pending",
    );
    expect(outcome.observedUpstreamDeduction).toBe(264);

    const gate = await getSeRankingBillingReconciliationGate(ORG_ID, ACCT);
    expect(gate.allowed).toBe(false);
    await expect(
      assertBillingReconciliationAllowsRequest(ORG_ID, ACCT),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("4. keeps the full 528 committed spend durably blocked when 0 deduction is observed after 2xx success", async () => {
    const outcome = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({ reconciliationEventId: "evt-zero", observedConsumed: 0 }),
    );

    expect(outcome.status).toBe("delayed_metering_pending");
    expect(outcome.committedLocalSpend).toBe(PILOT_SPEND);
    expect(outcome.protectiveBlockReason).toContain("Delayed metering pending");
    expect(outcome.observedUpstreamDeduction).toBe(0);

    const record = await getSeRankingBillingReconciliationRecord({
      organizationId: ORG_ID,
      accountKey: ACCT,
    });
    expect(record?.committedLocalSpend).toBe(PILOT_SPEND);
    expect(record?.protectiveBlockReason).toContain("Delayed metering pending");
    expect(record?.protectiveBlockedAt).not.toBeNull();
    expect(record?.processedEventKeys).toContain("evt:evt-zero");
  });

  it("5. updates the durable ledger to full observed spend on over-consumption and retains spend on negative drift", async () => {
    const over = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-over",
        accountKey: ACCT,
        observedConsumed: 600,
      }),
    );
    expect(over.status).toBe("unexpected_over_consumption");
    expect(over.committedLocalSpend).toBe(600);
    expect(over.resolved).toBe(false);
    expect(over.protectiveBlockReason).toContain("Unexpected over-consumption");
    await expect(
      assertBillingReconciliationAllowsRequest(ORG_ID, ACCT),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    const negativeDrift = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-negative",
        accountKey: ACCT_OTHER,
        observedConsumed: -40,
      }),
    );
    expect(negativeDrift.status).toBe("unexpected_over_consumption");
    expect(negativeDrift.committedLocalSpend).toBe(PILOT_SPEND);
    expect(negativeDrift.protectiveBlockReason).toContain(
      "Negative balance drift",
    );
  });

  it("6. refuses to clear the protective block or reduce committed spend on concurrent account activity", async () => {
    await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-conflict-a",
        observedConsumed: 0,
      }),
    );

    const outcome = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-conflict-b",
        observedConsumed: PILOT_SPEND,
        otherConcurrentActivityObserved: true,
      }),
    );

    expect(outcome.status).toBe("concurrent_activity_conflict");
    expect(outcome.committedLocalSpend).toBe(PILOT_SPEND);
    expect(outcome.resolved).toBe(false);
    expect(outcome.protectiveBlockReason).toContain(
      "Concurrent account activity",
    );

    const gate = await getSeRankingBillingReconciliationGate(ORG_ID, ACCT);
    expect(gate.allowed).toBe(false);
    expect(gate.committedLocalSpend).toBe(PILOT_SPEND);
  });

  it("7. blocks clearing and authorization while the subscription is expired, disabled, or inactive", async () => {
    for (const [index, subscriptionStatus] of [
      "expired",
      "disabled",
      "inactive",
    ].entries()) {
      const accountKey = `fp-billing-status-${index}`;
      const outcome = await recordSeRankingBillingReconciliationOutcome(
        makeEvent({
          reconciliationEventId: `evt-status-${subscriptionStatus}`,
          accountKey,
          observedConsumed: PILOT_SPEND,
          subscriptionStatus: subscriptionStatus as "expired",
        }),
      );
      expect(outcome.status).toBe("expired_subscription_blocked");
      expect(outcome.committedLocalSpend).toBe(PILOT_SPEND);
      expect(outcome.resolved).toBe(false);
      expect(outcome.protectiveBlockReason).toContain(subscriptionStatus);
      await expect(
        assertBillingReconciliationAllowsRequest(ORG_ID, accountKey),
      ).rejects.toThrow(SeRankingCreditExhaustedError);
    }
  });

  it("8. isolates credential rotation: mismatched fingerprint evidence never mutates the original record", async () => {
    const seeded = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-rotated-a",
        observedConsumed: 0,
      }),
    );
    expect(seeded.protectiveBlockReason).not.toBeNull();
    const before = await getSeRankingBillingReconciliationRecord({
      organizationId: ORG_ID,
      accountKey: ACCT,
    });

    const rotated = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-rotated-b",
        credentialFingerprint: "rotated-credential-fp-999",
        observedConsumed: PILOT_SPEND,
      }),
    );

    expect(rotated.status).toBe("credential_rotated_isolated");
    expect(rotated.committedLocalSpend).toBe(PILOT_SPEND);
    expect(rotated.protectiveBlockReason).toBe(before?.protectiveBlockReason);

    const after = await getSeRankingBillingReconciliationRecord({
      organizationId: ORG_ID,
      accountKey: ACCT,
    });
    expect(after?.updatedAt).toBe(before?.updatedAt);
    expect(after?.processedEventKeys).toEqual(before?.processedEventKeys);
    expect(after?.processedEventKeys).not.toContain("evt:evt-rotated-b");
    expect(after?.statusHistory).toEqual(before?.statusHistory);
  });

  it("9. retains the conservative spend and durable block on unknown billing state", async () => {
    const missingBalance = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-unknown-a",
        observedConsumed: null,
      }),
    );
    expect(missingBalance.status).toBe("unknown_billing_state");
    expect(missingBalance.committedLocalSpend).toBe(PILOT_SPEND);
    expect(missingBalance.resolved).toBe(false);
    expect(missingBalance.protectiveBlockReason).toContain(
      "Unknown billing state",
    );
    expect(missingBalance.observedUpstreamDeduction).toBeNull();

    const unknownSubscription =
      await recordSeRankingBillingReconciliationOutcome(
        makeEvent({
          reconciliationEventId: "evt-unknown-b",
          accountKey: ACCT_OTHER,
          observedConsumed: PILOT_SPEND,
          subscriptionStatus: "unknown",
        }),
      );
    expect(unknownSubscription.status).toBe("unknown_billing_state");
    expect(unknownSubscription.committedLocalSpend).toBe(PILOT_SPEND);
    expect(unknownSubscription.protectiveBlockReason).toContain(
      "Unknown billing state",
    );

    await expect(
      assertBillingReconciliationAllowsRequest(ORG_ID, ACCT),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("10. survives a simulated process restart (in-memory state cleared, R2 CAS kept) and replays idempotently", async () => {
    await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-restart-a",
        observedConsumed: 0,
      }),
    );

    // Simulated process restart: clear ALL in-memory Maps; keep the R2 CAS store.
    resetBillingReconciliationFallback();

    const recordAfterRestart = await getSeRankingBillingReconciliationRecord({
      organizationId: ORG_ID,
      accountKey: ACCT,
    });
    expect(recordAfterRestart?.committedLocalSpend).toBe(PILOT_SPEND);
    expect(recordAfterRestart?.protectiveBlockReason).toContain(
      "Delayed metering pending",
    );
    expect(recordAfterRestart?.protectiveBlockedAt).not.toBeNull();

    const gateAfterRestart = await getSeRankingBillingReconciliationGate(
      ORG_ID,
      ACCT,
    );
    expect(gateAfterRestart.allowed).toBe(false);
    expect(gateAfterRestart.committedLocalSpend).toBe(PILOT_SPEND);
    expect(gateAfterRestart.protectiveBlockReason).toContain(
      "Delayed metering pending",
    );
    await expect(
      assertBillingReconciliationAllowsRequest(ORG_ID, ACCT),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Duplicate event replay after the restart neither double-charges nor
    // double-releases.
    const replay = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-restart-a",
        observedConsumed: 0,
      }),
    );
    expect(replay.replayed).toBe(true);
    expect(replay.status).toBe("delayed_metering_pending");
    expect(replay.committedLocalSpend).toBe(PILOT_SPEND);
    expect(replay.protectiveBlockReason).not.toBeNull();

    const afterReplay = await getSeRankingBillingReconciliationRecord({
      organizationId: ORG_ID,
      accountKey: ACCT,
    });
    expect(afterReplay?.committedLocalSpend).toBe(PILOT_SPEND);
    expect(
      afterReplay?.processedEventKeys.filter((k) => k === "evt:evt-restart-a"),
    ).toHaveLength(1);
    expect(afterReplay?.protectiveBlockReason).not.toBeNull();

    // The late exact confirmation resolves exactly once.
    const confirmed = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-restart-b",
        observedConsumed: PILOT_SPEND,
      }),
    );
    expect(confirmed.status).toBe("reconciled_delayed_match");
    expect(confirmed.committedLocalSpend).toBe(PILOT_SPEND);
    expect(confirmed.protectiveBlockReason).toBeNull();

    const confirmedReplay = await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-restart-b",
        observedConsumed: PILOT_SPEND,
      }),
    );
    expect(confirmedReplay.replayed).toBe(true);
    expect(confirmedReplay.status).toBe("reconciled_delayed_match");
    expect(confirmedReplay.committedLocalSpend).toBe(PILOT_SPEND);
    expect(confirmedReplay.protectiveBlockReason).toBeNull();

    const finalRecord = await getSeRankingBillingReconciliationRecord({
      organizationId: ORG_ID,
      accountKey: ACCT,
    });
    expect(finalRecord?.committedLocalSpend).toBe(PILOT_SPEND);
    expect(finalRecord?.resolved).toBe(true);
    await assertBillingReconciliationAllowsRequest(ORG_ID, ACCT);
  });

  it("requires an event identity so replays cannot double-charge or double-release", () => {
    const anonymous = {
      organizationId: ORG_ID,
      accountKey: ACCT,
      expectedCommittedSpend: PILOT_SPEND,
      observedConsumed: PILOT_SPEND,
      subscriptionStatus: "active" as const,
    };
    expect(billingReconciliationEventSchema.safeParse(anonymous).success).toBe(
      false,
    );
    expect(
      billingReconciliationEventSchema.safeParse({
        ...anonymous,
        runId: "run-42",
      }).success,
    ).toBe(false);
    expect(
      billingReconciliationEventSchema.safeParse({
        ...anonymous,
        runId: "run-42",
        stage: "post_response_reconcile",
      }).success,
    ).toBe(true);
  });

  it("supports (runId, stage) idempotency keys and the injectable in-memory storage seam", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const event = {
      organizationId: ORG_ID,
      accountKey: ACCT,
      runId: "run-seam",
      stage: "post_response_reconcile",
      expectedCommittedSpend: PILOT_SPEND,
      observedConsumed: 0,
      subscriptionStatus: "active" as const,
    };

    const first = await recordSeRankingBillingReconciliationOutcome({
      ...event,
      storage,
    });
    expect(first.status).toBe("delayed_metering_pending");
    expect(first.eventKey).toBe("runstage:run-seam:post_response_reconcile");

    const replay = await recordSeRankingBillingReconciliationOutcome({
      ...event,
      storage,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.status).toBe("delayed_metering_pending");
    expect(replay.committedLocalSpend).toBe(PILOT_SPEND);

    const gate = await getSeRankingBillingReconciliationGate(
      ORG_ID,
      ACCT,
      storage,
    );
    expect(gate.allowed).toBe(false);
    expect(gate.committedLocalSpend).toBe(PILOT_SPEND);
    await expect(
      assertBillingReconciliationAllowsRequest(ORG_ID, ACCT, storage),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("retries the durable write on CAS etag conflicts and preserves concurrent writes", async () => {
    const inner = createInMemoryBillingReconciliationStorage();
    await recordSeRankingBillingReconciliationOutcome({
      ...makeEvent({
        reconciliationEventId: "evt-race-seed",
        observedConsumed: 0,
      }),
      storage: inner,
    });

    let injectedConflict = false;
    const racing: BillingReconciliationStorage = {
      getCachedWithEtag: async (key: string) => {
        const snapshot = await inner.getCachedWithEtag(key);
        if (!injectedConflict) {
          injectedConflict = true;
          await recordSeRankingBillingReconciliationOutcome({
            ...makeEvent({
              reconciliationEventId: "evt-race-concurrent",
              expectedCommittedSpend: 440,
              observedConsumed: 0,
            }),
            storage: inner,
          });
        }
        return snapshot;
      },
      putCachedIfMatch: (key, data, ttlSeconds, expectedEtag) =>
        inner.putCachedIfMatch(key, data, ttlSeconds, expectedEtag),
    };

    const outcome = await recordSeRankingBillingReconciliationOutcome({
      ...makeEvent({
        reconciliationEventId: "evt-race-ours",
        observedConsumed: PILOT_SPEND,
      }),
      storage: racing,
    });

    expect(outcome.status).toBe("reconciled_delayed_match");
    expect(outcome.committedLocalSpend).toBe(PILOT_SPEND);
    expect(outcome.protectiveBlockReason).toBeNull();

    const record = await getSeRankingBillingReconciliationRecord({
      organizationId: ORG_ID,
      accountKey: ACCT,
      storage: inner,
    });
    expect(record?.processedEventKeys).toContain("evt:evt-race-concurrent");
    expect(record?.processedEventKeys).toContain("evt:evt-race-ours");
    expect(record?.committedLocalSpend).toBe(PILOT_SPEND);
    expect(record?.resolved).toBe(true);
  });

  it("retains protective blocks across month boundaries in the fail-closed request gate", async () => {
    const now = new Date();
    const previousMonth = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
    )
      .toISOString()
      .slice(0, 7);
    await recordSeRankingBillingReconciliationOutcome(
      makeEvent({
        reconciliationEventId: "evt-prev-month",
        monthKey: previousMonth,
        observedConsumed: 0,
      }),
    );

    const gate = await getSeRankingBillingReconciliationGate(ORG_ID, ACCT);
    expect(gate.allowed).toBe(false);
    expect(gate.protectiveBlockReason).toContain("Delayed metering pending");
    await expect(
      assertBillingReconciliationAllowsRequest(ORG_ID, ACCT),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });
});
