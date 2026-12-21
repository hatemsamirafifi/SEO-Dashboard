/**
 * Schema, types, isolation guard, and operator-approved persistence helpers for
 * `conservative_baseline_resumption` (`aggregate-balance-baseline-resumption.ts`).
 */
import { z } from "zod";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import {
  observedAtPrecisionSchema,
  storedAggregateBalanceBaselineSchema,
  type AggregateBalanceBaseline,
  type StoredAggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import {
  type computeAggregateBaselineMonthlyExposure,
  computeBaselineApprovalDigests,
  type FIRST_BOUNDED_RESUMPTION_OPERATION_LIMITS,
} from "./aggregate-balance-baseline-policy";
import {
  aggregateBalanceBaselineCacheKey,
  persistAggregateBalanceBaseline,
} from "./aggregate-balance-baseline-store";
import type { BillingReconciliationStorage } from "./billing-reconciliation";
import type { ConcurrentActivityStatus } from "./billing-reconciliation-schemas";
import {
  DEFAULT_MONTHLY_CREDIT_CAP,
  DEFAULT_REQUEST_CREDIT_CAP,
} from "./credits-pricing";
import { evaluateSubscriptionExpiration } from "./entitlement";
import { SeRankingCreditExhaustedError } from "./errors";

export const UNRELATED_HISTORICAL_NOVEMBER_KEY =
  "3fd8591b1c167bc505239f1b021f049c4d531ee46380f83a0b750f963bf3d890";

export const resumptionPlanInputSchema = z.object({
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

export function assertNoUnrelatedKeyTampering(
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
