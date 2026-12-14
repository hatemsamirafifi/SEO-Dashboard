/**
 * Pure policy derivation for the conservative SE Ranking aggregate balance
 * baseline: monthly-cap floor, double-subtraction-safe exposure split, and the
 * fail-closed drift tripwire. No storage or network access here.
 */
import { createHash } from "node:crypto";
import {
  latestObservedProviderBalance,
  type AggregateBalanceBaseline,
  type StoredAggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import type { ConcurrentActivityStatus } from "./billing-reconciliation-schemas";
import { SeRankingCreditExhaustedError } from "./errors";
import { SERANKING_PLAN_MAX_RPS } from "./rate-limit-policy";

type AnyAggregateBaseline =
  | AggregateBalanceBaseline
  | StoredAggregateBalanceBaseline;

export type AggregateBaselinePolicy = {
  totalSpendFloor: number;
  providerRemainingBalance: number;
  attributionStatus: ConcurrentActivityStatus;
  historicalAttributionResolved: boolean;
  resumptionAuthorized: boolean;
  protectiveBlockRetained: boolean;
};

export function hasDriftDiscrepancy(
  baseline: AnyAggregateBaseline,
): baseline is StoredAggregateBalanceBaseline {
  return "driftDiscrepancy" in baseline && baseline.driftDiscrepancy;
}

export function deriveAggregateBaselinePolicy(
  baseline: AnyAggregateBaseline,
): AggregateBaselinePolicy {
  return {
    totalSpendFloor: Math.max(
      baseline.aggregateProviderConsumption,
      baseline.historicalCommittedSpend +
        baseline.baselineCoveredUncertainUnits,
    ),
    providerRemainingBalance: baseline.providerRemainingBalance,
    attributionStatus: baseline.attributionStatus,
    historicalAttributionResolved: baseline.historicalAttributionResolved,
    resumptionAuthorized:
      baseline.policyMode === "conservative_baseline_resumption" &&
      baseline.operatorAuthorized,
    protectiveBlockRetained:
      baseline.protectiveBlockRetained || hasDriftDiscrepancy(baseline),
  };
}

export function describeAggregateBaselineProtectiveBlock(
  baseline: AnyAggregateBaseline,
): string {
  if (hasDriftDiscrepancy(baseline)) {
    return `Aggregate balance baseline drift discrepancy (unexpected over-consumption): observedUnitsLeft=${String(baseline.lastDriftObservedUnitsLeft)} is below the expected post-baseline balance ${String(baseline.providerRemainingBalance)}; failing closed.`;
  }
  return `Aggregate balance baseline retains the protective block (policyMode=${baseline.policyMode}, attributionStatus=${baseline.attributionStatus}, historicalAttributionResolved=${String(baseline.historicalAttributionResolved)}, operatorAuthorized=${String(baseline.operatorAuthorized)}).`;
}

export type AggregateBaselineUnresolvedReservation = {
  reservationId: string;
  estimatedUnits: number;
};

export type AggregateBaselineExposurePolicy = {
  monthlyCapCommittedSpend: number;
  postBaselineCommitted: number;
  baselineCoveredUnresolvedUnits: number;
  nonBaselinePendingUnits: number;
  balanceCheckPendingUnits: number;
  excludedFromBalanceCheckUnits: number;
  expectedPostBaselineSpend: number;
  observedProviderRemainingBalance: number;
  unmeteredPostBaselineCommitted: number;
  balanceCheckHoldUnits: number;
  providerRemainingBalance: number;
  effectiveUnitsLeft: number;
  protectiveBlockActive: boolean;
};

/**
 * Single source of truth for the conservative monthly-cap exposure.
 *
 * The aggregate floor (`628`) already contains the historical uncertain units
 * and must stay additive with genuinely NEW committed spend and NEW pending
 * holds. `expectedPostBaselineSpend` counts ONLY actual post-baseline activity
 * (`postBaselineCommitted + nonBaselinePendingUnits`), never the historical
 * 100-credit safety buffer, while `unmeteredPostBaselineCommitted` deducts
 * newly committed but not-yet-metered spend from conservative headroom without
 * double-counting once the provider balance drops.
 */
export function computeAggregateBaselineMonthlyExposure(input: {
  baseline: AnyAggregateBaseline;
  effectiveCommittedUnits: number;
  effectivePendingUnits: number;
  baselineCoveredPendingUnits?: number;
  observedProviderRemainingBalance?: number;
}): AggregateBaselineExposurePolicy {
  const policy = deriveAggregateBaselinePolicy(input.baseline);
  const effectiveCommittedUnits = Math.max(0, input.effectiveCommittedUnits);
  const effectivePendingUnits = Math.max(0, input.effectivePendingUnits);
  const postBaselineCommitted = Math.max(
    0,
    effectiveCommittedUnits - input.baseline.historicalCommittedSpend,
  );
  const baselineCoveredPendingUnits = Math.min(
    effectivePendingUnits,
    Math.max(
      0,
      input.baselineCoveredPendingUnits ??
        Math.min(
          effectivePendingUnits,
          input.baseline.historicalUncertainAttribution,
        ),
    ),
  );
  const nonBaselinePendingUnits = Math.max(
    0,
    effectivePendingUnits - baselineCoveredPendingUnits,
  );
  const monthlyCapCommittedSpend =
    policy.totalSpendFloor + postBaselineCommitted + nonBaselinePendingUnits;
  const uncertainIncludedInBalance =
    input.baseline.baselineUncertainIncludedInBalance;
  const balanceCheckPendingUnits = uncertainIncludedInBalance
    ? nonBaselinePendingUnits
    : effectivePendingUnits;
  const excludedFromBalanceCheckUnits = uncertainIncludedInBalance
    ? baselineCoveredPendingUnits
    : 0;
  const observedBalance =
    input.observedProviderRemainingBalance ??
    latestObservedProviderBalance(input.baseline);
  const expectedPostBaselineSpend =
    postBaselineCommitted + nonBaselinePendingUnits;
  const observedPostBaselineDeduction = Math.max(
    0,
    input.baseline.providerRemainingBalance - observedBalance,
  );
  const unmeteredPostBaselineCommitted = Math.max(
    0,
    postBaselineCommitted - observedPostBaselineDeduction,
  );
  const balanceCheckHoldUnits =
    balanceCheckPendingUnits + unmeteredPostBaselineCommitted;
  return {
    monthlyCapCommittedSpend,
    postBaselineCommitted,
    baselineCoveredUnresolvedUnits: baselineCoveredPendingUnits,
    nonBaselinePendingUnits,
    balanceCheckPendingUnits,
    excludedFromBalanceCheckUnits,
    expectedPostBaselineSpend,
    observedProviderRemainingBalance: observedBalance,
    unmeteredPostBaselineCommitted,
    balanceCheckHoldUnits,
    providerRemainingBalance: input.baseline.providerRemainingBalance,
    effectiveUnitsLeft: Math.max(0, observedBalance - balanceCheckHoldUnits),
    protectiveBlockActive: policy.protectiveBlockRetained,
  };
}

/**
 * Split unresolved exposure into baseline-covered (already inside
 * `providerRemainingBalance`) and genuinely new holds (still deducted).
 */
export function resolveAggregateBaselineExposure(input: {
  baseline: AnyAggregateBaseline;
  committedUnits: number;
  unresolvedReservations: ReadonlyArray<AggregateBaselineUnresolvedReservation>;
}): AggregateBaselineExposurePolicy {
  const coveredIds = new Set(
    input.baseline.baselineCoveredUncertainReservationIds,
  );
  let coveredPresent = 0;
  let totalUnresolved = 0;
  for (const reservation of input.unresolvedReservations) {
    totalUnresolved += reservation.estimatedUnits;
    if (coveredIds.has(reservation.reservationId)) {
      coveredPresent += reservation.estimatedUnits;
    }
  }
  return computeAggregateBaselineMonthlyExposure({
    baseline: input.baseline,
    effectiveCommittedUnits: input.committedUnits,
    effectivePendingUnits: totalUnresolved,
    baselineCoveredPendingUnits: Math.min(
      coveredPresent,
      input.baseline.baselineCoveredUncertainUnits,
    ),
  });
}

/**
 * Integration helper: given the already-computed `effectivePending`, remove
 * only the baseline-covered portion (matched by reservation id) so the same
 * units are never subtracted twice from `units_left`.
 */
export function computeAggregateBaselinePendingAdjustment(input: {
  baseline: AnyAggregateBaseline;
  effectivePending: number;
  unresolvedReservations: ReadonlyArray<AggregateBaselineUnresolvedReservation>;
}): {
  baselineCoveredPendingUnits: number;
  nonBaselinePendingUnits: number;
  balanceCheckPendingUnits: number;
  excludedFromBalanceCheckUnits: number;
} {
  const coveredIds = new Set(
    input.baseline.baselineCoveredUncertainReservationIds,
  );
  let matchedCoveredUnits = 0;
  for (const reservation of input.unresolvedReservations) {
    if (coveredIds.has(reservation.reservationId)) {
      matchedCoveredUnits += reservation.estimatedUnits;
    }
  }
  const exposure = computeAggregateBaselineMonthlyExposure({
    baseline: input.baseline,
    effectiveCommittedUnits: 0,
    effectivePendingUnits: input.effectivePending,
    baselineCoveredPendingUnits: Math.min(
      matchedCoveredUnits,
      input.baseline.baselineCoveredUncertainUnits,
    ),
  });
  return {
    baselineCoveredPendingUnits: exposure.baselineCoveredUnresolvedUnits,
    nonBaselinePendingUnits: exposure.nonBaselinePendingUnits,
    balanceCheckPendingUnits: exposure.balanceCheckPendingUnits,
    excludedFromBalanceCheckUnits: exposure.excludedFromBalanceCheckUnits,
  };
}

export function evaluateAggregateBaselineMonthlyCap(input: {
  baseline: AnyAggregateBaseline;
  committedUnits: number;
  requestedUnits: number;
  monthlyCap: number;
  pendingUnits?: number;
}): {
  monthlyCapSpendFloor: number;
  totalIfApproved: number;
  allowed: boolean;
  postBaselineCommitted: number;
  nonBaselinePendingUnits: number;
} {
  const exposure = computeAggregateBaselineMonthlyExposure({
    baseline: input.baseline,
    effectiveCommittedUnits: input.committedUnits,
    effectivePendingUnits: input.pendingUnits ?? 0,
  });
  const monthlyCapSpendFloor = exposure.monthlyCapCommittedSpend;
  const totalIfApproved = monthlyCapSpendFloor + input.requestedUnits;
  return {
    monthlyCapSpendFloor,
    totalIfApproved,
    allowed: totalIfApproved <= input.monthlyCap,
    postBaselineCommitted: exposure.postBaselineCommitted,
    nonBaselinePendingUnits: exposure.nonBaselinePendingUnits,
  };
}

export type AggregateBaselineDriftCheck = {
  baselineReconciliationEventId: string | null;
  providerRemainingBalance: number;
  expectedPostBaselineSpend: number;
  expectedUnitsLeft: number;
  observedUnitsLeft: number;
  discrepancyUnits: number;
  unexpectedOverConsumption: boolean;
  status: "reconciled_immediate_match" | "unexpected_over_consumption";
  protectiveBlockActive: boolean;
  reason: string | null;
};

export function evaluateAggregateBaselineDrift(input: {
  baseline: AnyAggregateBaseline;
  observedUnitsLeft: number;
  expectedPostBaselineSpend?: number;
}): AggregateBaselineDriftCheck {
  const expectedPostBaselineSpend = input.expectedPostBaselineSpend ?? 0;
  const expectedUnitsLeft =
    input.baseline.providerRemainingBalance - expectedPostBaselineSpend;
  const discrepancyUnits = Math.max(
    0,
    expectedUnitsLeft - input.observedUnitsLeft,
  );
  const unexpectedOverConsumption = input.observedUnitsLeft < expectedUnitsLeft;
  const policy = deriveAggregateBaselinePolicy(input.baseline);
  return {
    baselineReconciliationEventId:
      "baselineReconciliationEventId" in input.baseline
        ? input.baseline.baselineReconciliationEventId
        : null,
    providerRemainingBalance: input.baseline.providerRemainingBalance,
    expectedPostBaselineSpend,
    expectedUnitsLeft,
    observedUnitsLeft: input.observedUnitsLeft,
    discrepancyUnits,
    unexpectedOverConsumption,
    status: unexpectedOverConsumption
      ? "unexpected_over_consumption"
      : "reconciled_immediate_match",
    protectiveBlockActive:
      policy.protectiveBlockRetained || unexpectedOverConsumption,
    reason: unexpectedOverConsumption
      ? `Aggregate balance drift: observedUnitsLeft=${input.observedUnitsLeft} is ${discrepancyUnits} units below expectedUnitsLeft=${expectedUnitsLeft} (providerRemainingBalance=${input.baseline.providerRemainingBalance} - expectedPostBaselineSpend=${expectedPostBaselineSpend}); failing closed.`
      : null,
  };
}

export function assertAggregateBaselineDriftAllowsRequest(
  check: AggregateBaselineDriftCheck,
): void {
  if (check.unexpectedOverConsumption) {
    throw new SeRankingCreditExhaustedError(
      check.reason ??
        "SE Ranking aggregate balance baseline drift detected; failing closed.",
    );
  }
}

export const FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS = {
  operation: "backlinks_authority" as const,
  maxTargetsPerRequest: 1,
  maxEstimatedCredits: 10,
  requireFreshSubscriptionCheck: true as const,
  planClass: "trial" as const,
  maxRps: SERANKING_PLAN_MAX_RPS.trial,
  minPostCompletionMs: 2000,
  noRetry: true as const,
  autoRefresh: false as const,
  stopOnUnexpectedBalanceDrift: true as const,
  requiresSeparateExplicitLiveApproval: true as const,
} as const;

export function computeBaselineApprovalDigests(input: {
  organizationId: string;
  canonicalAccountKey: string;
  monthKey: string;
  targetCacheKey: string;
  unrelatedKeysPreserved: ReadonlyArray<string>;
  baselinePayload: AggregateBalanceBaseline;
}): { approvalDigest: string; liveApprovalDigest: string } {
  const canonicalPayload = JSON.stringify({
    organizationId: input.organizationId,
    canonicalAccountKey: input.canonicalAccountKey,
    monthKey: input.monthKey,
    targetCacheKey: input.targetCacheKey,
    unrelatedKeysPreserved: [...input.unrelatedKeysPreserved].toSorted(),
    baselinePayload: input.baselinePayload,
  });
  const approvalDigest = createHash("sha256")
    .update(canonicalPayload)
    .digest("hex");
  const liveApprovalDigest = createHash("sha256")
    .update(
      JSON.stringify({
        baselineApprovalDigest: approvalDigest,
        policy: FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS,
      }),
    )
    .digest("hex");
  return { approvalDigest, liveApprovalDigest };
}
