/**
 * Dry-run delayed-metering closure proposal, bounded operational policy,
 * and operator-gated reconciliation for post-baseline SE Ranking operations
 * (such as `dres_1aj3lb54expmxdr2jpf`, 99,372 -> 99,362).
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import type {
  AggregateBalanceObservation,
  StoredAggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import { computeAggregateBaselineMonthlyExposure } from "./aggregate-balance-baseline-policy";
import {
  aggregateBalanceBaselineCacheKey,
  appendAggregateBalanceObservation,
  readAggregateBalanceBaseline,
} from "./aggregate-balance-baseline-store";
import { billingAccountStateCacheKey } from "./billing-account-state";
import {
  billingReconciliationCacheKey,
  getSeRankingBillingReconciliationGate,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import { BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY } from "./delayed-metering-policy";
import {
  getDurableCreditLedgerExposure,
  reconcileDurableReservation,
} from "./durable-credit-ledger";
import { durableCreditLedgerCacheKey } from "./durable-credit-ledger-schema";
import { SeRankingCreditExhaustedError } from "./errors";
import { assessSeRankingPermissionMatrix } from "./internal-cache-licensing";

export {
  BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY,
  evaluateBoundedDelayedMeteringPolicy,
  type BoundedDelayedMeteringPolicyVerdict,
} from "./delayed-metering-policy";

const closureInputSchema = z.object({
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

function computeClosureDigest(input: {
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

export async function buildDelayedMeteringClosureDryRunPlan(
  rawInput: BuildDelayedMeteringClosureInput,
): Promise<DelayedMeteringClosureDryRunPlan> {
  const parsed = closureInputSchema.parse(rawInput);
  const identity = await resolveSeRankingBillingAccountIdentity({
    accountKey: parsed.accountKey,
  });
  const canonicalAccountKey = identity.billingAccountKey;

  const [baseline, ledgerExposure, rawLedger, unscopedGate] = await Promise.all(
    [
      readAggregateBalanceBaseline({
        organizationId: parsed.organizationId,
        accountKey: canonicalAccountKey,
        monthKey: parsed.monthKey,
        storage: rawInput.storage,
        requireDurableStorage: true,
      }),
      getDurableCreditLedgerExposure({
        organizationId: parsed.organizationId,
        accountKey: canonicalAccountKey,
        storage: rawInput.storage,
        requireDurableStorage: true,
        monthKey: parsed.monthKey,
      }),
      rawInput.storage.getCachedWithEtag(
        durableCreditLedgerCacheKey(
          parsed.organizationId,
          canonicalAccountKey,
          parsed.monthKey,
        ),
      ),
      getSeRankingBillingReconciliationGate(
        parsed.organizationId,
        canonicalAccountKey,
        rawInput.storage,
        {
          requireDurableStorage: true,
        },
      ),
    ],
  );
  if (!baseline) {
    throw new SeRankingCreditExhaustedError(
      "Persisted aggregate balance baseline missing; cannot plan closure.",
    );
  }

  const incrementalObservedDeduction =
    parsed.previousBaselineBalance - parsed.observedRemainingBalance;
  const aggregateObservedConsumption =
    parsed.initialAllowance - parsed.observedRemainingBalance;
  const expectedAggregate =
    baseline.historicalCommittedSpend +
    parsed.reconciledUnits +
    baseline.historicalUncertainAttribution;
  const arithmeticVerified =
    incrementalObservedDeduction === parsed.reconciledUnits &&
    aggregateObservedConsumption === expectedAggregate &&
    ledgerExposure.committedUnits ===
      baseline.historicalCommittedSpend + parsed.reconciledUnits &&
    baseline.providerRemainingBalance === parsed.previousBaselineBalance;
  if (!arithmeticVerified) {
    throw new SeRankingCreditExhaustedError(
      "Delayed-metering closure arithmetic check failed against local ledger and baseline.",
    );
  }

  const rawResList = (
    rawLedger.data as {
      reservations?: Array<{ reservationId?: string; status?: string }>;
    } | null
  )?.reservations;
  const targetRes = rawResList?.find(
    (r) => r.reservationId === parsed.reservationId,
  );
  if (!targetRes) {
    throw new SeRankingCreditExhaustedError(
      `Reservation '${parsed.reservationId}' not found in durable ledger.`,
    );
  }

  const exposureBeforeClosure = computeAggregateBaselineMonthlyExposure({
    baseline,
    effectiveCommittedUnits: ledgerExposure.committedUnits,
    effectivePendingUnits:
      ledgerExposure.legacyShadowUnresolvedUnits +
      ledgerExposure.uncertainUnits,
    observedProviderRemainingBalance: parsed.previousBaselineBalance,
  });
  const exposureAfterClosure = computeAggregateBaselineMonthlyExposure({
    baseline,
    effectiveCommittedUnits: ledgerExposure.committedUnits,
    effectivePendingUnits:
      ledgerExposure.legacyShadowUnresolvedUnits +
      ledgerExposure.uncertainUnits,
    observedProviderRemainingBalance: parsed.observedRemainingBalance,
  });

  const observationEventId = `balance-obs:org=${parsed.organizationId}:acct=${canonicalAccountKey}:month=${parsed.monthKey}:res=${parsed.reservationId}:left=${parsed.observedRemainingBalance}:at=${parsed.observedAt}`;
  const observationToAppend: AggregateBalanceObservation = {
    observationEventId,
    observedAt: parsed.observedAt,
    observedAtPrecision: parsed.observedAtPrecision,
    ...(parsed.observedAtNote ? { observedAtNote: parsed.observedAtNote } : {}),
    source: "user_provided_dashboard_evidence",
    previousBalance: parsed.previousBaselineBalance,
    observedRemainingBalance: parsed.observedRemainingBalance,
    incrementalObservedDeduction,
    aggregateObservedConsumption,
    reconciledReservationIds: [parsed.reservationId],
    reconciledPostBaselineUnits: parsed.reconciledUnits,
    historicalCommittedSpend: baseline.historicalCommittedSpend,
    historicalUncertainAttribution: baseline.historicalUncertainAttribution,
    conservativeSafetyBuffer: exposureAfterClosure.balanceCheckPendingUnits,
    conservativeAvailableBalance: exposureAfterClosure.effectiveUnitsLeft,
    arithmeticDiscrepancy: 0,
    externalActivityStatus: baseline.attributionStatus,
    historicalAttributionResolved: baseline.historicalAttributionResolved,
    recordedAt: parsed.recordedAt,
  };

  const closureApprovalDigest = computeClosureDigest({
    organizationId: parsed.organizationId,
    canonicalAccountKey,
    monthKey: parsed.monthKey,
    reservationId: parsed.reservationId,
    reconciledUnits: parsed.reconciledUnits,
    observationToAppend,
    baselineReconciliationEventId: baseline.baselineReconciliationEventId,
  });

  const matrix = assessSeRankingPermissionMatrix({
    deploymentMode: "private_local_internal",
    writtenConfirmationReceived: false,
  });
  const internalPerm = matrix.permissions.find(
    (a) => a.permission === "internal_seo_analytics",
  );
  const kdPerm = matrix.permissions.find(
    (a) => a.permission === "independent_kd_scoring",
  );
  const legacy32 = canonicalAccountKey.slice(0, 32);

  return {
    dryRunOnly: true,
    mutatedActiveStorage: false,
    organizationId: parsed.organizationId,
    canonicalAccountKey,
    monthKey: parsed.monthKey,
    reservationId: parsed.reservationId,
    arithmeticVerified,
    arithmeticSummary: {
      initialAllowance: parsed.initialAllowance,
      previousBaselineBalance: parsed.previousBaselineBalance,
      currentDashboardBalance: parsed.observedRemainingBalance,
      incrementalObservedDeduction,
      aggregateObservedConsumption,
      historicalCommittedSpend: baseline.historicalCommittedSpend,
      newCommittedAuthorityOperation: parsed.reconciledUnits,
      historicalUncertainAttribution: baseline.historicalUncertainAttribution,
      arithmeticDiscrepancy: 0,
    },
    exposureBeforeClosure,
    exposureAfterClosure,
    observationToAppend,
    proposedStorageChanges: {
      creditLedgerKey: durableCreditLedgerCacheKey(
        parsed.organizationId,
        canonicalAccountKey,
        parsed.monthKey,
      ),
      reservationTransition: {
        reservationId: parsed.reservationId,
        fromStatus: targetRes.status ?? "committed",
        toStatus: "reconciled",
        verifiedUnits: parsed.reconciledUnits,
        committedExposureBefore: ledgerExposure.committedUnits,
        committedExposureAfter: ledgerExposure.committedUnits,
      },
      aggregateBaselineKey: aggregateBalanceBaselineCacheKey(
        parsed.organizationId,
        canonicalAccountKey,
        parsed.monthKey,
      ),
      originalBaselinePreserved: {
        providerRemainingBalance: baseline.providerRemainingBalance,
        aggregateProviderConsumption: baseline.aggregateProviderConsumption,
        historicalCommittedSpend: baseline.historicalCommittedSpend,
        historicalUncertainAttribution: baseline.historicalUncertainAttribution,
        baselineReconciliationEventId: baseline.baselineReconciliationEventId,
      },
      unchangedKeys: [
        billingAccountStateCacheKey(parsed.organizationId, canonicalAccountKey),
        billingAccountStateCacheKey(parsed.organizationId, legacy32),
        billingReconciliationCacheKey(
          parsed.organizationId,
          canonicalAccountKey,
          parsed.monthKey,
        ),
        durableCreditLedgerCacheKey(
          parsed.organizationId,
          legacy32,
          parsed.monthKey,
        ),
        "seranking:scoped-live-grant:v1:org=delegated-local-admin:acct=40eabf651529a7b1c14dd863148bc47ef529c1337e50bd45592ed4cd6b9fd23a:month=2026-12:grant=scoped_grant_616ec179bd8ead23",
      ],
    },
    operationalDelayedMeteringPolicy:
      BOUNDED_DELAYED_METERING_OPERATIONAL_POLICY,
    licensingPosture: {
      internalAnalyticsStatus:
        internalPerm?.status ?? "PERMITTED_UNDER_GENERAL_TOS",
      internalAnalyticsTosSections: internalPerm?.tosSections ?? [
        "2.1",
        "2.2(B)(i)",
        "8.2",
      ],
      independentKdAndCompetingProductsStatus:
        kdPerm?.status ?? "BLOCKED_REQUIRES_WRITTEN_CONSENT",
      writtenProviderPermissionReceived: false,
      engineCState: {
        status: "inactive_blocked",
        activationAllowed: false,
        numericKd: null,
      },
    },
    closureApprovalDigest,
    readyForOperatorApproval:
      arithmeticVerified && !unscopedGate.allowed && !baseline.driftDiscrepancy,
  };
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
