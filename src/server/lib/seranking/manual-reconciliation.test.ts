import { describe, expect, it } from "vitest";
import {
  evaluateManualSeRankingReconciliation,
  manualSeRankingReconciliationInputSchema,
} from "./manual-reconciliation";

const ACTIVE_FP_PREFIX = "40eabf651529";

function consistentInput(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: "org-manual-recon",
    accountKey: "fp-manual-alpha-0001",
    beforeBalance: 100000,
    expectedCredits: 528,
    expectedAfterBalance: 99472,
    dashboardReportedBalance: 99472,
    usageEntries: [
      { description: "backlinks/authority batch (44 URLs)", credits: 440 },
      {
        description: "backlinks/refdomains/count batch (44 URLs)",
        credits: 88,
      },
    ],
    accountFingerprintPrefix: ACTIVE_FP_PREFIX,
    expectedAccountFingerprintPrefix: ACTIVE_FP_PREFIX,
    subscriptionStatus: "active" as const,
    otherConcurrentActivityObserved: false,
    ...overrides,
  };
}

describe("evaluateManualSeRankingReconciliation", () => {
  it("confirms fully consistent dashboard evidence (100000 -> 99472 matching 528 credits)", () => {
    const evaluation = evaluateManualSeRankingReconciliation(consistentInput());

    expect(evaluation.observedConsumedCredits).toBe(528);
    expect(evaluation.balanceMatches).toBe(true);
    expect(evaluation.usageEntriesSum).toBe(528);
    expect(evaluation.usageEntriesMatch).toBe(true);
    expect(evaluation.fingerprintPrefixMatches).toBe(true);
    expect(evaluation.subscriptionActive).toBe(true);
    expect(evaluation.noConflictingConcurrentActivity).toBe(true);
    expect(evaluation.conflictReasons).toEqual([]);
    expect(evaluation.canClearProtectiveBlock).toBe(true);
  });

  it("never lets a matching balance alone override observed concurrent activity", () => {
    const evaluation = evaluateManualSeRankingReconciliation(
      consistentInput({
        otherConcurrentActivityObserved: true,
        concurrentActivityDetails: "scheduled keyword export ran at 22:46",
      }),
    );

    expect(evaluation.balanceMatches).toBe(true);
    expect(evaluation.canClearProtectiveBlock).toBe(false);
    expect(evaluation.conflictReasons).toEqual([
      "other_concurrent_activity_observed:scheduled keyword export ran at 22:46",
    ]);
  });

  it("never lets a matching balance alone override a usage-entries sum mismatch", () => {
    const evaluation = evaluateManualSeRankingReconciliation(
      consistentInput({
        usageEntries: [
          { description: "backlinks/authority batch (44 URLs)", credits: 440 },
          {
            description: "backlinks/refdomains/count batch (44 URLs)",
            credits: 88,
          },
          { description: "keyword export (unexpected)", credits: 100 },
        ],
      }),
    );

    expect(evaluation.balanceMatches).toBe(true);
    expect(evaluation.usageEntriesSum).toBe(628);
    expect(evaluation.canClearProtectiveBlock).toBe(false);
    expect(evaluation.conflictReasons).toEqual([
      "usage_entries_sum_mismatch:sum=628,expected=528",
    ]);
  });

  it("never lets a matching balance alone override a non-active subscription status", () => {
    const evaluation = evaluateManualSeRankingReconciliation(
      consistentInput({ subscriptionStatus: "expired" }),
    );

    expect(evaluation.balanceMatches).toBe(true);
    expect(evaluation.canClearProtectiveBlock).toBe(false);
    expect(evaluation.conflictReasons).toEqual([
      "subscription_status_not_active:expired",
    ]);
  });

  it("never lets a matching balance alone override a mismatched fingerprint prefix", () => {
    const evaluation = evaluateManualSeRankingReconciliation(
      consistentInput({
        accountFingerprintPrefix: "3fd8591b1c16",
        expectedAccountFingerprintPrefix: ACTIVE_FP_PREFIX,
      }),
    );

    expect(evaluation.balanceMatches).toBe(true);
    expect(evaluation.canClearProtectiveBlock).toBe(false);
    expect(evaluation.conflictReasons).toEqual([
      `account_fingerprint_prefix_mismatch:reported=3fd8591b1c16,expected=${ACTIVE_FP_PREFIX}`,
    ]);
  });

  it("reports a non-matching dashboard balance as a conflict", () => {
    const evaluation = evaluateManualSeRankingReconciliation(
      consistentInput({ dashboardReportedBalance: 99400 }),
    );

    expect(evaluation.observedConsumedCredits).toBe(600);
    expect(evaluation.balanceMatches).toBe(false);
    expect(evaluation.canClearProtectiveBlock).toBe(false);
    expect(evaluation.conflictReasons).toHaveLength(1);
    expect(evaluation.conflictReasons[0]).toContain(
      "dashboard_balance_mismatch",
    );
  });

  it("surfaces every conflicting signal at once when several exist", () => {
    const evaluation = evaluateManualSeRankingReconciliation(
      consistentInput({
        dashboardReportedBalance: 99400,
        subscriptionStatus: "unknown",
        otherConcurrentActivityObserved: true,
      }),
    );

    expect(evaluation.canClearProtectiveBlock).toBe(false);
    expect(evaluation.conflictReasons).toHaveLength(3);
    expect(evaluation.conflictReasons.join("\n")).toContain(
      "dashboard_balance_mismatch",
    );
    expect(evaluation.conflictReasons.join("\n")).toContain(
      "subscription_status_not_active:unknown",
    );
    expect(evaluation.conflictReasons.join("\n")).toContain(
      "other_concurrent_activity_observed",
    );
  });

  it("rejects invalid or malformed dashboard input at the Zod boundary", () => {
    const invalid = [
      consistentInput({ beforeBalance: -1 }),
      consistentInput({ dashboardReportedBalance: 99472.5 }),
      consistentInput({ expectedCredits: -528 }),
      consistentInput({ usageEntries: [{ description: "", credits: 10 }] }),
      consistentInput({ accountFingerprintPrefix: "" }),
      consistentInput({ subscriptionStatus: "paused" as "active" }),
    ];
    for (const input of invalid) {
      expect(
        manualSeRankingReconciliationInputSchema.safeParse(input).success,
      ).toBe(false);
      expect(() =>
        evaluateManualSeRankingReconciliation(input as never),
      ).toThrow();
    }
  });
});
