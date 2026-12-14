/**
 * Bounded operational delayed-metering policy evaluation for SE Ranking Data API
 * operations under a persisted conservative aggregate baseline.
 */
import { SeRankingCreditExhaustedError } from "./errors";

export const BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY = {
  maxUnmeteredCommittedCredits: 50,
  maxUnmeteredSuccessfulRequests: 3,
  requireFreshSubscriptionCheckBeforeNextRequest: true,
  automaticRetriesOnBillableRequests: 0,
  failClosedOnAmbiguousOrFailedDispatch: true,
  failClosedOnUnexplainedDrift: true,
  failClosedOnExhaustedConservativeBalanceOrCap: true,
  autoReconcileWhenExactPostBaselineDropObserved: true,
} as const;

export type BoundedDelayedMeteringPolicyVerdict =
  | "reconciled_exact"
  | "delayed_metering_bounded"
  | "fail_closed_unmetered_cap_exceeded"
  | "fail_closed_ambiguous_or_failed"
  | "fail_closed_unexplained_drift_or_exhausted";

export function evaluateBoundedDelayedMeteringPolicy(input: {
  requestSucceeded: boolean;
  responseSchemaValid: boolean;
  ambiguousOrTimedOut: boolean;
  baselineProviderRemainingBalance: number;
  observedUnitsLeft: number;
  postBaselineCommitted: number;
  nonBaselinePendingUnits: number;
  unmeteredRequestCount: number;
  conservativeBuffer: number;
  monthlyCap: number;
  totalMonthlyExposure: number;
  requestedNextUnits?: number;
}): {
  verdict: BoundedDelayedMeteringPolicyVerdict;
  allowContinuation: boolean;
  expectedPostBaselineSpend: number;
  observedPostBaselineDeduction: number;
  unmeteredPostBaselineCommitted: number;
  conservativeAvailableBalance: number;
  reason: string;
} {
  const expectedPostBaselineSpend =
    input.postBaselineCommitted + input.nonBaselinePendingUnits;
  const expectedMinimumUnitsLeft =
    input.baselineProviderRemainingBalance - expectedPostBaselineSpend;
  const observedPostBaselineDeduction = Math.max(
    0,
    input.baselineProviderRemainingBalance - input.observedUnitsLeft,
  );
  const unmeteredPostBaselineCommitted = Math.max(
    0,
    input.postBaselineCommitted - observedPostBaselineDeduction,
  );
  const conservativeAvailableBalance = Math.max(
    0,
    input.observedUnitsLeft -
      input.conservativeBuffer -
      input.nonBaselinePendingUnits -
      unmeteredPostBaselineCommitted,
  );

  if (
    input.ambiguousOrTimedOut ||
    !input.requestSucceeded ||
    !input.responseSchemaValid
  ) {
    return {
      verdict: "fail_closed_ambiguous_or_failed",
      allowContinuation: false,
      expectedPostBaselineSpend,
      observedPostBaselineDeduction,
      unmeteredPostBaselineCommitted,
      conservativeAvailableBalance,
      reason:
        "Ambiguous, failed, or schema-invalid dispatch must hold exposure uncertain and halt fail-closed.",
    };
  }
  const nextUnits = input.requestedNextUnits ?? 0;
  if (
    input.observedUnitsLeft < expectedMinimumUnitsLeft ||
    conservativeAvailableBalance < nextUnits ||
    input.totalMonthlyExposure + nextUnits > input.monthlyCap
  ) {
    return {
      verdict: "fail_closed_unexplained_drift_or_exhausted",
      allowContinuation: false,
      expectedPostBaselineSpend,
      observedPostBaselineDeduction,
      unmeteredPostBaselineCommitted,
      conservativeAvailableBalance,
      reason:
        input.observedUnitsLeft < expectedMinimumUnitsLeft
          ? `Observed balance ${input.observedUnitsLeft} dropped below expected ${expectedMinimumUnitsLeft} (expectedPostBaselineSpend=${expectedPostBaselineSpend}).`
          : "Conservative available balance or monthly budget cap exhausted.",
    };
  }
  if (
    unmeteredPostBaselineCommitted >
      BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY.maxUnmeteredCommittedCredits ||
    input.unmeteredRequestCount >
      BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY.maxUnmeteredSuccessfulRequests
  ) {
    return {
      verdict: "fail_closed_unmetered_cap_exceeded",
      allowContinuation: false,
      expectedPostBaselineSpend,
      observedPostBaselineDeduction,
      unmeteredPostBaselineCommitted,
      conservativeAvailableBalance,
      reason: `Unmetered delayed-metering exposure (${unmeteredPostBaselineCommitted} credits, ${input.unmeteredRequestCount} requests) exceeds bounded operational cap.`,
    };
  }
  if (
    unmeteredPostBaselineCommitted === 0 &&
    observedPostBaselineDeduction === input.postBaselineCommitted
  ) {
    return {
      verdict: "reconciled_exact",
      allowContinuation: true,
      expectedPostBaselineSpend,
      observedPostBaselineDeduction,
      unmeteredPostBaselineCommitted: 0,
      conservativeAvailableBalance,
      reason:
        "Observed post-baseline deduction matches committed spend; operational balance reconciled automatically.",
    };
  }
  return {
    verdict: "delayed_metering_bounded",
    allowContinuation: true,
    expectedPostBaselineSpend,
    observedPostBaselineDeduction,
    unmeteredPostBaselineCommitted,
    conservativeAvailableBalance,
    reason: `Delayed metering within bounded limits (${unmeteredPostBaselineCommitted} unmetered credits deducted from conservative headroom=${conservativeAvailableBalance}).`,
  };
}

export function computeLiveUnmeteredCommitted(input: {
  baselineProviderRemainingBalance?: number;
  postBaselineCommitted?: number;
  observedUnitsLeft: number | null;
}): number {
  if (
    typeof input.observedUnitsLeft !== "number" ||
    typeof input.baselineProviderRemainingBalance !== "number" ||
    typeof input.postBaselineCommitted !== "number"
  ) {
    return 0;
  }
  const observedDrop = Math.max(
    0,
    input.baselineProviderRemainingBalance - input.observedUnitsLeft,
  );
  return Math.max(0, input.postBaselineCommitted - observedDrop);
}

export function countUnmeteredCommittedRequests(
  liveUnmeteredCommitted: number,
  unreconciledCommittedReservationUnits: readonly number[],
): number {
  if (liveUnmeteredCommitted <= 0) return 0;
  let remaining = liveUnmeteredCommitted;
  let count = 0;
  for (let i = unreconciledCommittedReservationUnits.length - 1; i >= 0; i--) {
    if (remaining <= 0) break;
    const units = unreconciledCommittedReservationUnits[i] ?? 0;
    if (units <= 0) continue;
    remaining -= units;
    count++;
  }
  return Math.max(1, count);
}

export function assertBoundedDelayedMeteringAllowsRequest(input: {
  liveUnmeteredCommitted: number;
  estimatedUnits: number;
  unreconciledCommittedReservationUnits?: readonly number[];
}): void {
  if (input.liveUnmeteredCommitted <= 0) return;
  const projectedUnmeteredCredits =
    input.liveUnmeteredCommitted + input.estimatedUnits;
  if (
    projectedUnmeteredCredits >
    BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY.maxUnmeteredCommittedCredits
  ) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking delayed-metering unmetered credit cap exceeded (${input.liveUnmeteredCommitted} unmetered + ${input.estimatedUnits} requested = ${projectedUnmeteredCredits} > max ${BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY.maxUnmeteredCommittedCredits}); failing closed until provider balance reflects prior deductions.`,
    );
  }
  const unmeteredRequests = countUnmeteredCommittedRequests(
    input.liveUnmeteredCommitted,
    input.unreconciledCommittedReservationUnits ?? [],
  );
  if (
    unmeteredRequests + 1 >
    BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY.maxUnmeteredSuccessfulRequests
  ) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking delayed-metering unmetered request cap exceeded (${unmeteredRequests} unmetered requests already committed against max ${BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY.maxUnmeteredSuccessfulRequests}); failing closed until provider balance reflects prior deductions.`,
    );
  }
}
