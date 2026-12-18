/**
 * Dry-run-only preparation and explicit-operator-approval persistence helpers
 * for `conservative_baseline_resumption`.
 *
 * Strictly zero automatic paid requests, zero live HTTP calls, zero mutation
 * during planning, and strict isolation of unrelated November billing keys.
 */
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import {
  consolidateAggregateBalanceBaseline,
  type AggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import {
  computeAggregateBaselineMonthlyExposure,
  computeBaselineApprovalDigests,
  deriveAggregateBaselinePolicy,
  FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS,
} from "./aggregate-balance-baseline-policy";
import {
  aggregateBalanceBaselineCacheKey,
  readAggregateBalanceBaseline,
} from "./aggregate-balance-baseline-store";
import {
  applyConservativeBaselineResumptionWithApproval,
  assertNoUnrelatedKeyTampering,
  resumptionPlanInputSchema,
  UNRELATED_HISTORICAL_NOVEMBER_KEY,
  type BuildConservativeBaselineResumptionInput,
  type ConservativeBaselineResumptionPlan,
} from "./aggregate-balance-baseline-resumption-apply";
import {
  getSeRankingBillingReconciliationGate,
  getSeRankingBillingReconciliationRecord,
} from "./billing-reconciliation";
import { getDurableCreditLedgerExposure } from "./durable-credit-ledger";
import { evaluateSubscriptionExpiration } from "./entitlement";

export {
  applyConservativeBaselineResumptionWithApproval,
  FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS,
  UNRELATED_HISTORICAL_NOVEMBER_KEY,
  type BuildConservativeBaselineResumptionInput,
  type ConservativeBaselineResumptionPlan,
};

/**
 * Pure read-only dry-run plan builder for `conservative_baseline_resumption`.
 * Reads active ledger/reconciliation/baseline records without writing anything
 * and produces a deterministic `approvalDigest` for explicit operator sign-off.
 */
export async function buildConservativeBaselineResumptionPlan(
  rawInput: BuildConservativeBaselineResumptionInput,
): Promise<ConservativeBaselineResumptionPlan> {
  const parsed = resumptionPlanInputSchema.parse(rawInput);
  const now = rawInput.now ?? new Date();
  const identity = await resolveSeRankingBillingAccountIdentity({
    accountKey: parsed.accountKey,
    billingAccountKey: parsed.billingAccountKey,
    credentialFingerprint: parsed.credentialFingerprint,
  });
  const canonicalAccountKey = identity.billingAccountKey;
  assertNoUnrelatedKeyTampering(
    parsed.unrelatedAccountKeys,
    canonicalAccountKey,
    parsed.legacyShadowAccountKey,
    identity.credentialFingerprint,
  );

  const unrelatedKeysPreserved = [
    ...new Set([
      ...parsed.unrelatedAccountKeys,
      UNRELATED_HISTORICAL_NOVEMBER_KEY,
    ]),
  ];
  const incrementalDeduction =
    parsed.previousProviderRemainingBalance -
    parsed.latestProviderRemainingBalance;
  const expectedAggregate =
    parsed.initialAllowance - parsed.latestProviderRemainingBalance;
  const arithmeticVerified =
    expectedAggregate ===
      parsed.historicalCommittedSpend + parsed.historicalUncertainAttribution &&
    incrementalDeduction === parsed.historicalUncertainAttribution;

  const uncertainReservations = parsed.uncertainReservationIds.map(
    (reservationId, index) => ({
      reservationId,
      estimatedUnits: index === 0 ? parsed.historicalUncertainAttribution : 0,
    }),
  );
  const { baseline } = consolidateAggregateBalanceBaseline({
    canonicalAccountKey,
    canonicalCommittedUnits: parsed.historicalCommittedSpend,
    legacyShadowAccountKey: parsed.legacyShadowAccountKey,
    legacyUncertainReservations: uncertainReservations,
    unrelatedAccountKeys: unrelatedKeysPreserved,
    initialAllowance: parsed.initialAllowance,
    providerRemainingBalance: parsed.latestProviderRemainingBalance,
    observedAt: parsed.observedAt,
    observedAtPrecision: parsed.observedAtPrecision,
    observedAtNote: parsed.observedAtNote,
    subscriptionExpiresAt: parsed.subscriptionExpiresAt,
    operatorAuthorized: true,
    policyMode: "conservative_baseline_resumption",
    baselineUncertainIncludedInBalance:
      parsed.baselineUncertainIncludedInBalance,
  });
  const baselinePayload: AggregateBalanceBaseline = {
    ...baseline,
    attributionStatus: parsed.externalActivityStatus,
    historicalAttributionResolved: parsed.historicalAttributionResolved,
  };
  const [existingBaseline, ledgerExposure, reconRecord, reconGate] =
    await Promise.all([
      readAggregateBalanceBaseline({
        organizationId: parsed.organizationId,
        accountKey: canonicalAccountKey,
        monthKey: parsed.monthKey,
        storage: rawInput.storage,
      }),
      getDurableCreditLedgerExposure({
        organizationId: parsed.organizationId,
        accountKey: canonicalAccountKey,
        billingAccountKey: canonicalAccountKey,
        credentialFingerprint: identity.credentialFingerprint ?? undefined,
        storage: rawInput.storage,
        monthKey: parsed.monthKey,
        now,
      }),
      getSeRankingBillingReconciliationRecord({
        organizationId: parsed.organizationId,
        accountKey: canonicalAccountKey,
        monthKey: parsed.monthKey,
        storage: rawInput.storage,
      }),
      getSeRankingBillingReconciliationGate(
        parsed.organizationId,
        canonicalAccountKey,
        rawInput.storage,
        { now },
      ),
    ]);

  const effectiveCommittedUnits = Math.max(
    ledgerExposure.committedUnits,
    reconRecord?.committedLocalSpend ?? 0,
    parsed.historicalCommittedSpend,
  );
  const effectivePendingUnits =
    ledgerExposure.activeReservedUnits +
    ledgerExposure.dispatchedUnits +
    ledgerExposure.uncertainUnits +
    ledgerExposure.legacyShadowUnresolvedUnits +
    ledgerExposure.prevMonthUnresolvedUnits;
  const exposure = computeAggregateBaselineMonthlyExposure({
    baseline: baselinePayload,
    effectiveCommittedUnits,
    effectivePendingUnits,
  });
  const remainingMonthlyCapHeadroom = Math.max(
    0,
    parsed.monthlyCreditCap - exposure.monthlyCapCommittedSpend,
  );
  const expCheck = evaluateSubscriptionExpiration(
    parsed.subscriptionExpiresAt,
    now,
  );
  const blockers: string[] = [];
  if (!arithmeticVerified) {
    blockers.push("arithmetic_reconciliation_mismatch");
  }
  if (expCheck.expired) {
    blockers.push(
      `subscription_expired:${expCheck.reason ?? parsed.subscriptionExpiresAt}`,
    );
  }
  if (
    remainingMonthlyCapHeadroom <
    FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS.maxEstimatedCredits
  ) {
    blockers.push("insufficient_monthly_cap_headroom");
  }
  if (
    parsed.perRequestCreditCap <
    FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS.maxEstimatedCredits
  ) {
    blockers.push("per_request_cap_below_minimum_bounded_operation");
  }
  if (
    existingBaseline &&
    deriveAggregateBaselinePolicy(existingBaseline).protectiveBlockRetained
  ) {
    blockers.push("existing_baseline_protective_block_active");
  }

  const targetCacheKey = aggregateBalanceBaselineCacheKey(
    parsed.organizationId,
    canonicalAccountKey,
    parsed.monthKey,
  );
  const { approvalDigest, liveApprovalDigest } = computeBaselineApprovalDigests(
    {
      organizationId: parsed.organizationId,
      canonicalAccountKey,
      monthKey: parsed.monthKey,
      targetCacheKey,
      unrelatedKeysPreserved,
      baselinePayload,
    },
  );

  return {
    dryRunOnly: true,
    mutatedActiveStorage: false,
    organizationId: parsed.organizationId,
    canonicalAccountKey,
    legacyShadowAccountKey: parsed.legacyShadowAccountKey,
    monthKey: parsed.monthKey,
    targetCacheKey,
    unrelatedKeysPreserved,
    arithmeticVerified,
    incrementalDeduction,
    externalActivityStatus: parsed.externalActivityStatus,
    historicalAttributionResolved: false,
    otherConcurrentActivityObserved: null,
    baselineUncertainIncludedInBalance:
      baselinePayload.baselineUncertainIncludedInBalance,
    subscriptionExpiresAt: parsed.subscriptionExpiresAt,
    subscriptionExpiredAtPlanTime: expCheck.expired,
    localSnapshot: {
      existingBaselinePresent: existingBaseline !== null,
      existingProtectiveBlockReason: reconGate.protectiveBlockReason,
      reconciliationCommittedSpend: reconRecord?.committedLocalSpend ?? 0,
      ledgerCommittedUnits: ledgerExposure.committedUnits,
      ledgerUnresolvedUnits: effectivePendingUnits,
      effectiveCommittedUnits,
      effectivePendingUnits,
    },
    exposureSummary: {
      ...exposure,
      availableConservativeBalance: exposure.effectiveUnitsLeft,
      monthlyCreditCap: parsed.monthlyCreditCap,
      remainingMonthlyCapHeadroom,
      perRequestCreditCap: parsed.perRequestCreditCap,
    },
    firstBoundedOperationPolicy: FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS,
    firstLiveOperationApproval: {
      ...FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS,
      liveApprovalDigest,
      preservedLegacyBlockStillRequiresLiveStepResolution: Boolean(
        reconGate.protectiveBlockReason,
      ),
    },
    engineCState: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
    baselinePayload,
    approvalDigest,
    blockers,
    readyForOperatorApproval: blockers.length === 0,
  };
}
