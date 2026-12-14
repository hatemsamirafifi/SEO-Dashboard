/**
 * Dry-run-only preparation and explicit-operator-approval persistence helpers
 * for `conservative_baseline_resumption`.
 *
 * Strictly zero automatic paid requests, zero live HTTP calls, zero mutation
 * during planning, and strict isolation of unrelated November billing keys.
 */
import { z } from "zod";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import {
  consolidateAggregateBalanceBaseline,
  observedAtPrecisionSchema,
  storedAggregateBalanceBaselineSchema,
  type AggregateBalanceBaseline,
  type StoredAggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import {
  computeAggregateBaselineMonthlyExposure,
  computeBaselineApprovalDigests,
  deriveAggregateBaselinePolicy,
  FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS,
} from "./aggregate-balance-baseline-policy";
import {
  aggregateBalanceBaselineCacheKey,
  persistAggregateBalanceBaseline,
  readAggregateBalanceBaseline,
} from "./aggregate-balance-baseline-store";
import {
  getSeRankingBillingReconciliationGate,
  getSeRankingBillingReconciliationRecord,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import type { ConcurrentActivityStatus } from "./billing-reconciliation-schemas";
import {
  DEFAULT_MONTHLY_CREDIT_CAP,
  DEFAULT_REQUEST_CREDIT_CAP,
} from "./credits-pricing";
import { getDurableCreditLedgerExposure } from "./durable-credit-ledger";
import { evaluateSubscriptionExpiration } from "./entitlement";
import { SeRankingCreditExhaustedError } from "./errors";

export { FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS };

export const UNRELATED_HISTORICAL_NOVEMBER_KEY =
  "3fd8591b1c167bc505239f1b021f049c4d531ee46380f83a0b750f963bf3d890";

const resumptionPlanInputSchema = z.object({
  organizationId: z.string().min(1),
  accountKey: z.string().min(1),
  billingAccountKey: z.string().min(1).optional(),
  credentialFingerprint: z.string().min(1).optional(),
  legacyShadowAccountKey: z.string().min(1),
  monthKey: z.string().regex(/^\d{4}-\d{2}$/u),
  initialAllowance: z.number().int().min(0),
  previousProviderRemainingBalance: z.number().int().min(0),
  latestProviderRemainingBalance: z.number().int().min(0),
  historicalCommittedSpend: z.number().int().min(0),
  historicalUncertainAttribution: z.number().int().min(0),
  uncertainReservationIds: z.array(z.string().min(1)).min(1),
  externalActivityStatus: z.enum([
    "unknown",
    "confirmed_none",
    "confirmed_present",
  ] satisfies readonly ConcurrentActivityStatus[]),
  historicalAttributionResolved: z.literal(false),
  baselineUncertainIncludedInBalance: z.boolean().default(false),
  observedAt: z.string().min(1),
  observedAtPrecision: observedAtPrecisionSchema.optional(),
  observedAtNote: z.string().min(1).optional(),
  subscriptionExpiresAt: z.string().min(1),
  perRequestCreditCap: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_REQUEST_CREDIT_CAP),
  monthlyCreditCap: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_MONTHLY_CREDIT_CAP),
  unrelatedAccountKeys: z
    .array(z.string().min(1))
    .default([UNRELATED_HISTORICAL_NOVEMBER_KEY]),
});

export type BuildConservativeBaselineResumptionInput = z.input<
  typeof resumptionPlanInputSchema
> & {
  storage: BillingReconciliationStorage;
  now?: Date;
};

export type ConservativeBaselineResumptionPlan = {
  dryRunOnly: true;
  mutatedActiveStorage: false;
  organizationId: string;
  canonicalAccountKey: string;
  legacyShadowAccountKey: string;
  monthKey: string;
  targetCacheKey: string;
  unrelatedKeysPreserved: string[];
  arithmeticVerified: boolean;
  incrementalDeduction: number;
  externalActivityStatus: ConcurrentActivityStatus;
  historicalAttributionResolved: false;
  otherConcurrentActivityObserved: null;
  baselineUncertainIncludedInBalance: boolean;
  subscriptionExpiresAt: string;
  subscriptionExpiredAtPlanTime: boolean;
  localSnapshot: {
    existingBaselinePresent: boolean;
    existingProtectiveBlockReason: string | null;
    reconciliationCommittedSpend: number;
    ledgerCommittedUnits: number;
    ledgerUnresolvedUnits: number;
    effectiveCommittedUnits: number;
    effectivePendingUnits: number;
  };
  exposureSummary: ReturnType<
    typeof computeAggregateBaselineMonthlyExposure
  > & {
    availableConservativeBalance: number;
    monthlyCreditCap: number;
    remainingMonthlyCapHeadroom: number;
    perRequestCreditCap: number;
  };
  firstBoundedOperationPolicy: typeof FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS;
  firstLiveOperationApproval: typeof FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS & {
    liveApprovalDigest: string;
    preservedLegacyBlockStillRequiresLiveStepResolution: boolean;
  };
  engineCState: {
    status: "inactive_blocked";
    activationAllowed: false;
    numericKd: null;
  };
  baselinePayload: AggregateBalanceBaseline;
  approvalDigest: string;
  blockers: string[];
  readyForOperatorApproval: boolean;
};

function assertNoUnrelatedKeyTampering(
  unrelatedKeys: ReadonlyArray<string>,
  canonicalAccountKey: string,
  legacyShadowAccountKey: string,
  credentialFingerprint: string | null,
): void {
  const blocked = new Set([
    ...unrelatedKeys,
    UNRELATED_HISTORICAL_NOVEMBER_KEY,
  ]);
  if (
    blocked.has(canonicalAccountKey) ||
    blocked.has(legacyShadowAccountKey) ||
    (credentialFingerprint !== null && blocked.has(credentialFingerprint))
  ) {
    throw new SeRankingCreditExhaustedError(
      "Conservative baseline resumption refused: unrelated historical credential must remain isolated and cannot be consolidated or aliased.",
    );
  }
}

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

/**
 * Operator-gated persistence helper. Refuses to mutate storage unless `dryRun ===
 * false`, `confirmOperatorApproval === true`, the digest matches the dry-run
 * plan payload, unrelated keys stay isolated, and the subscription has not
 * reached `subscriptionExpiresAt`.
 */
export async function applyConservativeBaselineResumptionWithApproval(input: {
  dryRun: boolean;
  confirmOperatorApproval: boolean;
  approvalDigest: string;
  organizationId: string;
  accountKey: string;
  monthKey: string;
  baselinePayload: AggregateBalanceBaseline;
  unrelatedKeysPreserved?: ReadonlyArray<string>;
  storage: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  now?: Date;
}): Promise<{
  persisted: boolean;
  replayed: boolean;
  targetCacheKey: string;
  baseline: StoredAggregateBalanceBaseline;
}> {
  if (input.dryRun || !input.confirmOperatorApproval) {
    throw new SeRankingCreditExhaustedError(
      "Conservative baseline resumption persistence refused: requires dryRun=false and confirmOperatorApproval=true.",
    );
  }
  const now = input.now ?? new Date();
  const identity = await resolveSeRankingBillingAccountIdentity({
    accountKey: input.accountKey,
  });
  const canonicalAccountKey = identity.billingAccountKey;
  const unrelated = [
    ...new Set([
      ...(input.unrelatedKeysPreserved ?? []),
      UNRELATED_HISTORICAL_NOVEMBER_KEY,
    ]),
  ];
  assertNoUnrelatedKeyTampering(
    unrelated,
    canonicalAccountKey,
    "",
    identity.credentialFingerprint,
  );
  if (input.baselinePayload.subscriptionExpiresAt !== undefined) {
    const exp = evaluateSubscriptionExpiration(
      input.baselinePayload.subscriptionExpiresAt,
      now,
    );
    if (exp.expired) {
      throw new SeRankingCreditExhaustedError(
        `Conservative baseline resumption persistence refused: ${exp.reason ?? "subscription expired"}.`,
      );
    }
  }
  const targetCacheKey = aggregateBalanceBaselineCacheKey(
    input.organizationId,
    canonicalAccountKey,
    input.monthKey,
  );
  const { approvalDigest: expectedDigest } = computeBaselineApprovalDigests({
    organizationId: input.organizationId,
    canonicalAccountKey,
    monthKey: input.monthKey,
    targetCacheKey,
    unrelatedKeysPreserved: unrelated,
    baselinePayload: input.baselinePayload,
  });
  if (input.approvalDigest !== expectedDigest) {
    throw new SeRankingCreditExhaustedError(
      "Conservative baseline resumption persistence refused: operator approvalDigest mismatch.",
    );
  }
  const result = await persistAggregateBalanceBaseline({
    organizationId: input.organizationId,
    accountKey: canonicalAccountKey,
    monthKey: input.monthKey,
    baseline: input.baselinePayload,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
  });
  storedAggregateBalanceBaselineSchema.parse(result.baseline);
  return {
    persisted: true,
    replayed: result.replayed,
    targetCacheKey,
    baseline: result.baseline,
  };
}
