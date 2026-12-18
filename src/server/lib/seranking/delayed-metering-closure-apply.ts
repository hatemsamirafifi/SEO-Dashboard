/**
 * Schema, types, approval digest computation, and operator-approved persistence
 * helpers for delayed-metering closure (`delayed-metering-closure.ts`).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  AggregateBalanceObservation,
  StoredAggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import type { computeAggregateBaselineMonthlyExposure } from "./aggregate-balance-baseline-policy";
import {
  appendAggregateBalanceObservation,
  readAggregateBalanceBaseline,
} from "./aggregate-balance-baseline-store";
import type { BillingReconciliationStorage } from "./billing-reconciliation";
import type { BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY } from "./delayed-metering-policy";
import { reconcileDurableReservation } from "./durable-credit-ledger";
import { SeRankingCreditExhaustedError } from "./errors";

export const closureInputSchema = z.object({
  organizationId: z.string().min(1),
  accountKey: z.string().min(1),
  monthKey: z.string().regex(/^\d{4}-\d{2}$/u),
  reservationId: z.string().min(1),
  reconciledUnits: z.number().int().min(1),
  initialAllowance: z.number().int().min(0),
  previousBaselineBalance: z.number().int().min(0),
  observedRemainingBalance: z.number().int().min(0),
  observedAt: z.string().min(1),
  observedAtPrecision: z
    .enum(["date_only_exact_time_unknown", "exact_iso_timestamp"])
    .default("date_only_exact_time_unknown"),
  observedAtNote: z.string().min(1).optional(),
  recordedAt: z.string().min(1),
});

export type BuildDelayedMeteringClosureInput = z.input<
  typeof closureInputSchema
> & {
  storage: BillingReconciliationStorage;
};

export type DelayedMeteringClosureDryRunPlan = {
  dryRunOnly: true;
  mutatedActiveStorage: false;
  organizationId: string;
  canonicalAccountKey: string;
  monthKey: string;
  reservationId: string;
  arithmeticVerified: boolean;
  arithmeticSummary: {
    initialAllowance: number;
    previousBaselineBalance: number;
    currentDashboardBalance: number;
    incrementalObservedDeduction: number;
    aggregateObservedConsumption: number;
    historicalCommittedSpend: number;
    newCommittedAuthorityOperation: number;
    historicalUncertainAttribution: number;
    arithmeticDiscrepancy: 0;
  };
  exposureBeforeClosure: ReturnType<
    typeof computeAggregateBaselineMonthlyExposure
  >;
  exposureAfterClosure: ReturnType<
    typeof computeAggregateBaselineMonthlyExposure
  >;
  observationToAppend: AggregateBalanceObservation;
  proposedStorageChanges: {
    creditLedgerKey: string;
    reservationTransition: {
      reservationId: string;
      fromStatus: string;
      toStatus: "reconciled";
      verifiedUnits: number;
      committedExposureBefore: number;
      committedExposureAfter: number;
    };
    aggregateBaselineKey: string;
    originalBaselinePreserved: {
      providerRemainingBalance: number;
      aggregateProviderConsumption: number;
      historicalCommittedSpend: number;
      historicalUncertainAttribution: number;
      baselineReconciliationEventId: string;
    };
    unchangedKeys: string[];
  };
  operationalDelayedMeteringPolicy: typeof BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY;
  licensingPosture: {
    internalAnalyticsStatus: string;
    internalAnalyticsTosSections: string[];
    independentKdAndCompetingProductsStatus: string;
    writtenProviderPermissionReceived: false;
    engineCState: {
      status: "inactive_blocked";
      activationAllowed: false;
      numericKd: null;
    };
  };
  closureApprovalDigest: string;
  readyForOperatorApproval: boolean;
};

export function computeClosureDigest(input: {
  organizationId: string;
  canonicalAccountKey: string;
  monthKey: string;
  reservationId: string;
  reconciledUnits: number;
  observationToAppend: AggregateBalanceObservation;
  baselineReconciliationEventId: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        organizationId: input.organizationId,
        canonicalAccountKey: input.canonicalAccountKey,
        monthKey: input.monthKey,
        reservationId: input.reservationId,
        reconciledUnits: input.reconciledUnits,
        baselineReconciliationEventId: input.baselineReconciliationEventId,
        observationToAppend: input.observationToAppend,
      }),
    )
    .digest("hex");
}

export async function applyDelayedMeteringClosureWithApproval(input: {
  dryRun: boolean;
  confirmOperatorApproval: boolean;
  approvalDigest: string;
  organizationId: string;
  accountKey: string;
  monthKey: string;
  reservationId: string;
  reconciledUnits: number;
  observationToAppend: AggregateBalanceObservation;
  storage: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
}): Promise<{
  applied: boolean;
  reservationTransitioned: boolean;
  observationReplayed: boolean;
  baseline: StoredAggregateBalanceBaseline;
}> {
  if (input.dryRun || !input.confirmOperatorApproval) {
    throw new SeRankingCreditExhaustedError(
      "Delayed-metering closure persistence refused: requires dryRun=false and confirmOperatorApproval=true.",
    );
  }
  const baseline = await readAggregateBalanceBaseline({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    monthKey: input.monthKey,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
  });
  if (!baseline) {
    throw new SeRankingCreditExhaustedError(
      "Persisted baseline missing for delayed-metering closure.",
    );
  }
  const expectedDigest = computeClosureDigest({
    organizationId: input.organizationId,
    canonicalAccountKey: baseline.accountKey,
    monthKey: input.monthKey,
    reservationId: input.reservationId,
    reconciledUnits: input.reconciledUnits,
    observationToAppend: input.observationToAppend,
    baselineReconciliationEventId: baseline.baselineReconciliationEventId,
  });
  if (input.approvalDigest !== expectedDigest) {
    throw new SeRankingCreditExhaustedError(
      "Delayed-metering closure refused: approvalDigest mismatch.",
    );
  }

  const transitioned = await reconcileDurableReservation({
    organizationId: input.organizationId,
    accountKey: baseline.accountKey,
    reservationId: input.reservationId,
    verifiedUnits: input.reconciledUnits,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
    monthKey: input.monthKey,
  });
  const appended = await appendAggregateBalanceObservation({
    organizationId: input.organizationId,
    accountKey: baseline.accountKey,
    monthKey: input.monthKey,
    observation: input.observationToAppend,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
  });
  return {
    applied: true,
    reservationTransitioned: transitioned,
    observationReplayed: appended.replayed,
    baseline: appended.baseline,
  };
}
