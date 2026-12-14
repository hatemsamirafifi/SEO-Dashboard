/**
 * Read-only manual SE Ranking dashboard balance verification (Phase 4E).
 *
 * STRICTLY OFFLINE: zero HTTP calls, zero dashboard scraping, zero guessed
 * numbers. A human transcribes the dashboard evidence (balances, usage
 * entries, subscription status, fingerprint prefix) and this module only
 * VALIDATES and CLASSIFIES it with Zod at the boundary.
 *
 * Core rule: a matching dashboard balance ALONE must NEVER override
 * conflicting evidence. When `otherConcurrentActivityObserved` is true, the
 * usage entries sum mismatches, the subscription is not `"active"`, or the
 * account fingerprint prefix mismatches, the evaluation returns
 * `canClearProtectiveBlock: false` with explicit `conflictReasons` — the
 * durable billing-reconciliation protective block stays active until the
 * durable evidence path confirms it.
 */
import { z } from "zod";

export const manualSeRankingUsageEntrySchema = z.object({
  /** Human-readable description of one dashboard usage row. */
  description: z.string().min(1),
  /** Credits the dashboard attributes to that usage row. */
  credits: z.number().int().min(0),
  /** When the dashboard shows the usage occurred (ISO string or null). */
  observedAt: z.string().min(1).nullable().optional(),
});

export const manualSeRankingReconciliationInputSchema = z.object({
  organizationId: z.string().min(1),
  accountKey: z.string().min(1),
  monthKey: z
    .string()
    .regex(/^\d{4}-\d{2}$/u)
    .optional(),
  /** Dashboard "before" balance read immediately before the run (e.g. 100000). */
  beforeBalance: z.number().int().min(0),
  /** Locally committed credits expected to be deducted (e.g. 528). */
  expectedCredits: z.number().int().min(0),
  /** Expected dashboard balance after the deduction (e.g. 99472). */
  expectedAfterBalance: z.number().int().min(0),
  /** Balance the human actually read on the dashboard after the run. */
  dashboardReportedBalance: z.number().int().min(0),
  usageEntries: z.array(manualSeRankingUsageEntrySchema),
  /** Dashboard account fingerprint prefix (e.g. first 12 hex chars). */
  accountFingerprintPrefix: z.string().min(1),
  /** The organization's expected active binding fingerprint prefix. */
  expectedAccountFingerprintPrefix: z.string().min(1),
  subscriptionStatus: z.enum([
    "active",
    "inactive",
    "expired",
    "disabled",
    "unknown",
  ]),
  otherConcurrentActivityObserved: z.boolean(),
  /** Free-form human notes about the observed concurrent activity (or null). */
  concurrentActivityDetails: z.string().min(1).nullable().optional(),
});

export type ManualSeRankingReconciliationInput = z.infer<
  typeof manualSeRankingReconciliationInputSchema
>;

export type ManualSeRankingReconciliationEvaluation = {
  observedConsumedCredits: number;
  balanceMatches: boolean;
  usageEntriesSum: number;
  usageEntriesMatch: boolean;
  fingerprintPrefixMatches: boolean;
  subscriptionActive: boolean;
  noConflictingConcurrentActivity: boolean;
  conflictReasons: string[];
  /** True ONLY when every piece of evidence is consistent. */
  canClearProtectiveBlock: boolean;
  note: string;
};

/**
 * Evaluate transcribed dashboard evidence. Pure and synchronous: no HTTP
 * calls, no provider clients, no storage writes. Clearing a durable
 * protective block additionally requires the durable billing-reconciliation
 * evidence path — a passing manual check alone never clears it.
 */
export function evaluateManualSeRankingReconciliation(
  input: ManualSeRankingReconciliationInput,
): ManualSeRankingReconciliationEvaluation {
  const evidence = manualSeRankingReconciliationInputSchema.parse(input);
  const observedConsumedCredits =
    evidence.beforeBalance - evidence.dashboardReportedBalance;
  const usageEntriesSum = evidence.usageEntries.reduce(
    (sum, entry) => sum + entry.credits,
    0,
  );

  const balanceMatches =
    evidence.dashboardReportedBalance === evidence.expectedAfterBalance &&
    observedConsumedCredits === evidence.expectedCredits;
  const usageEntriesMatch = usageEntriesSum === evidence.expectedCredits;
  const fingerprintPrefixMatches =
    evidence.accountFingerprintPrefix ===
    evidence.expectedAccountFingerprintPrefix;
  const subscriptionActive = evidence.subscriptionStatus === "active";
  const noConflictingConcurrentActivity =
    !evidence.otherConcurrentActivityObserved;

  const conflictReasons: string[] = [];
  if (!balanceMatches) {
    conflictReasons.push(
      `dashboard_balance_mismatch:reported=${evidence.dashboardReportedBalance},expected=${evidence.expectedAfterBalance},observedConsumed=${observedConsumedCredits},expectedConsumed=${evidence.expectedCredits}`,
    );
  }
  if (!usageEntriesMatch) {
    conflictReasons.push(
      `usage_entries_sum_mismatch:sum=${usageEntriesSum},expected=${evidence.expectedCredits}`,
    );
  }
  if (!fingerprintPrefixMatches) {
    conflictReasons.push(
      `account_fingerprint_prefix_mismatch:reported=${evidence.accountFingerprintPrefix},expected=${evidence.expectedAccountFingerprintPrefix}`,
    );
  }
  if (!subscriptionActive) {
    conflictReasons.push(
      `subscription_status_not_active:${evidence.subscriptionStatus}`,
    );
  }
  if (!noConflictingConcurrentActivity) {
    conflictReasons.push(
      evidence.concurrentActivityDetails
        ? `other_concurrent_activity_observed:${evidence.concurrentActivityDetails}`
        : "other_concurrent_activity_observed",
    );
  }

  return {
    observedConsumedCredits,
    balanceMatches,
    usageEntriesSum,
    usageEntriesMatch,
    fingerprintPrefixMatches,
    subscriptionActive,
    noConflictingConcurrentActivity,
    conflictReasons,
    canClearProtectiveBlock: conflictReasons.length === 0,
    note: "Read-only manual verification only. A matching dashboard balance alone never overrides conflicting evidence; clearing a durable protective block additionally requires the durable billing-reconciliation evidence path.",
  };
}
