/**
 * Reconciliation helpers and types for `pilot-billing.ts`.
 */
import {
  triggerSeRankingAccountProtectiveBlock,
  type SeRankingCreditReservation,
  type SeRankingReservationState,
} from "./credits";
import type {
  SeRankingAuthorityPilotGuard,
  SeRankingPilotTraceEntry,
} from "./pilot-guard";
import type { SeRankingSubscription } from "./types";

export type PilotReconciliationStatus =
  | "reconciled_exact"
  | "reconciled_verified_uncharged"
  | "reconciled_verified_charged"
  | "delayed_metering_pending"
  | "partial_deduction_pending"
  | "reconciled_discrepancy"
  | "unreconciled_held_conservatively"
  | "reconciliation_unavailable";

export type PilotReservationAudit = {
  operation: "backlinks_authority" | "backlinks_refdomains_count";
  reservationId: string;
  estimatedUnits: number;
  state: SeRankingReservationState | "not_reserved";
};

export type PilotBillingSequenceResult = {
  accountKey: string;
  authorityRaw: unknown;
  refdomainsRaw: unknown;
  executionError: string | null;
  expectedCredits: number;
  observedConsumedCredits: number | null;
  ledgerSpendRecorded: number;
  pendingUnitsRemaining: number;
  subscriptionBefore: SeRankingSubscription | null;
  subscriptionAfter: SeRankingSubscription | null;
  authorityCompletedAtUtc: string | null;
  refdomainsCompletedAtUtc: string | null;
  guardCounts: ReturnType<SeRankingAuthorityPilotGuard["getCounts"]>;
  guardTrace: ReturnType<SeRankingAuthorityPilotGuard["getTrace"]>;
  guardLimits: ReturnType<SeRankingAuthorityPilotGuard["getLimits"]>;
  guardLocked: boolean;
  reconciliation: {
    status: PilotReconciliationStatus;
    committedBeforeReconcile: number;
    expectedCreditsForDispatched: number;
    observedConsumedCredits: number | null;
    uncertainCreditsHeld: number;
    unexpectedConsumptionDetected: boolean;
    protectiveBlockReason: string | null;
    reservations: PilotReservationAudit[];
  };
};

export type PilotExecutionState = {
  authorityRaw: unknown;
  refdomainsRaw: unknown;
  executionError: string | null;
  authReservation: SeRankingCreditReservation | null;
  refReservation: SeRankingCreditReservation | null;
  committedBeforeReconcile: number;
  uncertainReservation: {
    reservation: SeRankingCreditReservation;
    estimatedUnits: number;
  } | null;
  lastCommitted: {
    reservation: SeRankingCreditReservation;
    committedUnits: number;
  } | null;
};

export function extractEndpointCompletedAtUtc(
  trace: readonly SeRankingPilotTraceEntry[],
  endpointKind: "backlinks_authority" | "backlinks_refdomains_count",
): string | null {
  for (let idx = trace.length - 1; idx >= 0; idx -= 1) {
    const entry = trace[idx];
    if (
      entry.endpointKind === endpointKind &&
      entry.stage === "upstream_dispatched" &&
      entry.completedAtUtc !== null
    ) {
      return entry.completedAtUtc;
    }
  }
  return null;
}

export async function resolvePilotReconciliation(params: {
  guard: SeRankingAuthorityPilotGuard;
  organizationId: string;
  accountKey: string;
  observedConsumed: number | null;
  expectedMaxForDispatched: number;
  state: PilotExecutionState;
}): Promise<{
  status: PilotReconciliationStatus;
  uncertainCreditsHeld: number;
  unexpectedConsumptionDetected: boolean;
}> {
  const {
    guard,
    organizationId,
    accountKey,
    observedConsumed,
    expectedMaxForDispatched,
    state,
  } = params;
  let status: PilotReconciliationStatus = "reconciliation_unavailable";
  let uncertainCreditsHeld = 0;

  if (state.uncertainReservation) {
    if (observedConsumed !== null && observedConsumed >= 0) {
      const observedUncertainUnits = Math.max(
        0,
        observedConsumed - state.committedBeforeReconcile,
      );
      await state.uncertainReservation.reservation.reconcile?.(
        observedUncertainUnits,
      );
      status =
        observedUncertainUnits === 0
          ? "reconciled_verified_uncharged"
          : "reconciled_verified_charged";
    } else {
      uncertainCreditsHeld = state.uncertainReservation.estimatedUnits;
      status = "unreconciled_held_conservatively";
      guard.latchBillableFailure("unreconciled_uncertain_consumption");
      triggerSeRankingAccountProtectiveBlock(
        organizationId,
        accountKey,
        "Unreconciled uncertain consumption after dispatched billable failure.",
      );
    }
  } else if (observedConsumed !== null) {
    if (observedConsumed === state.committedBeforeReconcile) {
      status = "reconciled_exact";
    } else if (
      observedConsumed < 0 ||
      observedConsumed > expectedMaxForDispatched
    ) {
      status = "reconciled_discrepancy";
    } else if (state.committedBeforeReconcile > 0 && observedConsumed === 0) {
      status = "delayed_metering_pending";
    } else if (
      state.committedBeforeReconcile > 0 &&
      observedConsumed < state.committedBeforeReconcile
    ) {
      status = "partial_deduction_pending";
    } else {
      status = "reconciled_discrepancy";
    }
  }

  if (
    status === "delayed_metering_pending" ||
    status === "partial_deduction_pending"
  ) {
    guard.latchBillableFailure(status);
    triggerSeRankingAccountProtectiveBlock(
      organizationId,
      accountKey,
      `${status === "delayed_metering_pending" ? "Delayed metering pending" : "Partial deduction pending"}: observed=${observedConsumed}, committed=${state.committedBeforeReconcile}, expectedMax=${expectedMaxForDispatched}. Local ledger conservatively keeps ${state.committedBeforeReconcile} committed credits until unambiguous reconciliation evidence arrives.`,
    );
    state.executionError =
      state.executionError ??
      `Unresolved SE Ranking credit consumption (${status}: observed=${observedConsumed}, committed=${state.committedBeforeReconcile}, expectedMax=${expectedMaxForDispatched}). Protective block stays active until verified reconciliation.`;
    return {
      status,
      uncertainCreditsHeld,
      unexpectedConsumptionDetected: true,
    };
  }

  const unexpectedConsumptionDetected =
    observedConsumed !== null &&
    (observedConsumed < 0 ||
      observedConsumed > expectedMaxForDispatched ||
      (state.executionError === null &&
        observedConsumed !== expectedMaxForDispatched));

  if (unexpectedConsumptionDetected && observedConsumed !== null) {
    if (
      !state.uncertainReservation &&
      state.lastCommitted &&
      observedConsumed > state.committedBeforeReconcile
    ) {
      const extraUnits = observedConsumed - state.committedBeforeReconcile;
      await state.lastCommitted.reservation.reconcile?.(
        state.lastCommitted.committedUnits + extraUnits,
      );
    }
    guard.latchBillableFailure("unexpected_credit_consumption");
    triggerSeRankingAccountProtectiveBlock(
      organizationId,
      accountKey,
      `Unexpected consumption: observed=${observedConsumed}, expectedMax=${expectedMaxForDispatched}, committed=${state.committedBeforeReconcile}`,
    );
    state.executionError =
      state.executionError ??
      `Unexpected SE Ranking credit consumption detected (observed=${observedConsumed}, expected=${expectedMaxForDispatched}).`;
  }

  return { status, uncertainCreditsHeld, unexpectedConsumptionDetected };
}
