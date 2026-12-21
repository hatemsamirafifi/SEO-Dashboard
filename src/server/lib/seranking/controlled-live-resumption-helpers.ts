/**
 * Result types, baseline loader, reconciliation snapshot polling, and outcome
 * reconciler helpers for `controlled-live-resumption.ts`.
 */
import type { StoredAggregateBalanceBaseline } from "./aggregate-balance-baseline";
import {
  readAggregateBalanceBaseline,
  recordAggregateBaselineDriftCheck,
} from "./aggregate-balance-baseline-store";
import type { BillingReconciliationStorage } from "./billing-reconciliation-schemas";
import type { SeRankingClient } from "./client";
import type {
  ControlledSingleOpGuard,
  ControlledTraceEntry,
} from "./controlled-live-guard";
import type { SeRankingCreditReservation } from "./credits";
import { SeRankingCreditExhaustedError } from "./errors";
import type { ScopedLiveAuthorizationGrant } from "./scoped-live-authorization";
import type { SeRankingSubscription } from "./types";

const sleep = (ms: number): Promise<void> =>
  ms > 0
    ? new Promise((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();

export type ControlledLiveResumptionResult = {
  status: "completed" | "completed_with_reconciliation_stop" | "aborted";
  grant: ScopedLiveAuthorizationGrant;
  organizationId: string;
  canonicalAccountKey: string;
  targetUrl: string;
  authorityCachePopulated: false;
  engineCState: {
    status: "inactive_blocked";
    activationAllowed: false;
    numericKd: null;
  };
  balanceBefore: number | null;
  balanceAfter: number | null;
  actualCreditDeduction: number | null;
  monthlyAccountingExposure: number;
  conservativeBuffer: number;
  conservativeAvailableBalance: number | null;
  reservationId: string | null;
  reservationState: string | null;
  authorityResponseSummary: {
    returnedPageCount: number;
    matchedTarget: boolean;
    inlinkRankMeasured: boolean;
    domainInlinkRankMeasured: boolean;
  } | null;
  httpCounts: {
    total: number;
    subscription: number;
    authority: number;
    blocked: number;
  };
  trace: readonly ControlledTraceEntry[];
  executionError: string | null;
};

export async function loadValidatedBaseline(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  storage: BillingReconciliationStorage;
}): Promise<StoredAggregateBalanceBaseline> {
  const baseline = await readAggregateBalanceBaseline({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    monthKey: input.monthKey,
    storage: input.storage,
    requireDurableStorage: true,
  });
  if (!baseline) {
    throw new SeRankingCreditExhaustedError(
      "Persisted aggregate balance baseline missing; refusing live operation.",
    );
  }
  if (
    baseline.providerRemainingBalance !== 99372 ||
    baseline.historicalCommittedSpend !== 528 ||
    baseline.historicalUncertainAttribution !== 100 ||
    baseline.baselineUncertainIncludedInBalance
  ) {
    throw new SeRankingCreditExhaustedError(
      "Persisted baseline does not match expected conservative resumption snapshot (99,372 / 528 / 100 / buffer=true).",
    );
  }
  return baseline;
}

export async function fetchReconciliationSnapshot(input: {
  client: SeRankingClient;
  guard: ControlledSingleOpGuard;
  baselineBalance: number;
  postAuthorityWaitMs: number;
  delayedMeteringWaitMs: number;
}): Promise<SeRankingSubscription> {
  await sleep(input.postAuthorityWaitMs);
  const first = await input.client.getSubscription();
  if (
    first.units_left === input.baselineBalance &&
    input.guard.getCounts().total < 4
  ) {
    await sleep(input.delayedMeteringWaitMs);
    return input.client.getSubscription();
  }
  return first;
}

export async function reconcileOutcome(input: {
  reservation: SeRankingCreditReservation;
  authoritySucceeded: boolean;
  subAfter: SeRankingSubscription;
  baseline: StoredAggregateBalanceBaseline;
  storage: BillingReconciliationStorage;
  initialError: string | null;
}): Promise<{
  status: ControlledLiveResumptionResult["status"];
  driftDetected: boolean;
  error: string | null;
}> {
  const afterLeft = input.subAfter.units_left;
  const expectedAfter = input.baseline.providerRemainingBalance - 10;
  if (input.authoritySucceeded && afterLeft === expectedAfter) {
    await input.reservation.commit(10);
    return {
      status: "completed",
      driftDetected: false,
      error: input.initialError,
    };
  }
  if (
    input.authoritySucceeded &&
    afterLeft === input.baseline.providerRemainingBalance
  ) {
    await input.reservation.commit(10);
    return {
      status: "completed_with_reconciliation_stop",
      driftDetected: false,
      error:
        "Delayed metering: provider units_left remained 99,372 after follow-up checks; preserved 10 committed credits and stopped.",
    };
  }
  const driftDetected =
    typeof afterLeft === "number" && afterLeft < expectedAfter;
  if (input.authoritySucceeded && driftDetected) {
    await input.reservation.commit(10);
  }
  if (driftDetected) {
    await recordAggregateBaselineDriftCheck({
      organizationId: input.baseline.organizationId,
      accountKey: input.baseline.accountKey,
      monthKey: input.baseline.monthKey,
      observedUnitsLeft: afterLeft,
      expectedPostBaselineSpend: input.authoritySucceeded ? 10 : 0,
      storage: input.storage,
      requireDurableStorage: true,
    });
  }
  return {
    status: "completed_with_reconciliation_stop",
    driftDetected,
    error:
      input.initialError ??
      `Post-request balance reconciliation discrepancy (units_left=${String(afterLeft)}).`,
  };
}
