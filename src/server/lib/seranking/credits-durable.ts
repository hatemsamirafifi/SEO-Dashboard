/**
 * Durable-exposure resolution, subscription sufficiency verification, and
 * protective-block persistence helpers for `credits.ts`.
 */
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import {
  assertBillingReconciliationAllowsRequest,
  getSeRankingBillingReconciliationGate,
  isNonTestRuntime,
  loadBillingReconciliationCas,
  recordSeRankingBillingReconciliationOutcome,
  type BillingReconciliationStorage,
  type SeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import { resolveBillingReconciliationStorage } from "./billing-reconciliation-schemas";
import {
  assertAggregateBaselineDriftAllowsRequest,
  computeAggregateBaselineMonthlyExposure,
} from "./aggregate-balance-baseline-policy";
import {
  readAggregateBalanceBaseline,
  recordAggregateBaselineDriftCheck,
} from "./aggregate-balance-baseline-store";
import {
  assertBoundedDelayedMeteringAllowsRequest,
  computeLiveUnmeteredCommitted,
} from "./delayed-metering-policy";
import { getDurableCreditLedgerExposure } from "./durable-credit-ledger";
import { getBaselineCoveredPendingUnits } from "./durable-credit-ledger-exposure";
import {
  assertBalanceSufficient,
  type ReserveCreditsOptions,
} from "./credits-pricing";
import {
  SeRankingCreditExhaustedError,
  SeRankingLocalBudgetError,
} from "./errors";
import { evaluateSubscriptionExpiration } from "./entitlement";
import type { SeRankingSubscription } from "./types";

const SUBSCRIPTION_CACHE_TTL_MS = 60000;

export async function resolveEffectiveCreditExposure(params: {
  options: ReserveCreditsOptions;
  scopedAccountKey: string;
  billingAccountKey?: string;
  credentialFingerprint?: string | null;
  spentUnits: number;
  inMemoryPending: number;
  monthKey: string;
  now: Date;
}): Promise<{
  effectiveCommitted: number;
  effectivePending: number;
  monthlyCapCommittedSpend: number;
  balanceCheckPendingUnits: number;
  driftGuard: AggregateBaselineDriftGuard | null;
  baselineEventId: string | null;
}> {
  const {
    options,
    scopedAccountKey,
    billingAccountKey,
    credentialFingerprint,
    spentUnits,
    inMemoryPending,
    monthKey,
    now,
  } = params;
  const canonicalAccountKey = billingAccountKey ?? scopedAccountKey;
  let effectiveCommitted = spentUnits;
  let effectivePending = inMemoryPending;
  const [exposure, gate, baseline] = await Promise.all([
    getDurableCreditLedgerExposure({
      organizationId: options.organizationId,
      accountKey: canonicalAccountKey,
      billingAccountKey: canonicalAccountKey,
      credentialFingerprint: credentialFingerprint ?? undefined,
      storage: options.storage,
      requireDurableStorage: options.requireDurableStorage,
      monthKey,
      now,
    }),
    getSeRankingBillingReconciliationGate(
      options.organizationId,
      canonicalAccountKey,
      options.storage,
      {
        requireDurableStorage: options.requireDurableStorage,
        now,
        billingAccountKey: canonicalAccountKey,
        credentialFingerprint: credentialFingerprint ?? undefined,
      },
    ),
    readAggregateBalanceBaseline({
      organizationId: options.organizationId,
      accountKey: canonicalAccountKey,
      monthKey,
      storage: options.storage,
      requireDurableStorage: options.requireDurableStorage,
    }),
  ]);
  effectiveCommitted = Math.max(
    effectiveCommitted,
    exposure.committedUnits,
    gate.committedLocalSpend,
  );
  effectivePending = Math.max(
    effectivePending,
    exposure.activeReservedUnits +
      exposure.dispatchedUnits +
      exposure.uncertainUnits +
      exposure.legacyShadowUnresolvedUnits +
      exposure.prevMonthUnresolvedUnits,
  );
  let monthlyCapCommittedSpend = effectiveCommitted + effectivePending;
  let balanceCheckPendingUnits = effectivePending;
  let driftGuard: AggregateBaselineDriftGuard | null = null;
  if (baseline !== null) {
    if (baseline.subscriptionExpiresAt !== undefined) {
      const baselineExpiration = evaluateSubscriptionExpiration(
        baseline.subscriptionExpiresAt,
        now,
      );
      if (baselineExpiration.expired) {
        throw new SeRankingCreditExhaustedError(
          `SE Ranking aggregate baseline subscription expired: ${baselineExpiration.reason ?? "subscription expiration reached"}.`,
        );
      }
    }
    const storage = await resolveBillingReconciliationStorage(
      options.storage,
      options.requireDurableStorage === true,
    );
    const baselineCoveredPendingUnits = await getBaselineCoveredPendingUnits({
      organizationId: options.organizationId,
      canonicalAccountKey,
      credentialFingerprint: credentialFingerprint ?? null,
      monthKey,
      coveredReservationIds: baseline.baselineCoveredUncertainReservationIds,
      maxCoveredUnits: baseline.baselineCoveredUncertainUnits,
      storage,
      now,
    });
    // Additive exposure: the floor already contains the historical uncertain
    // units, so NEW committed spend and NEW holds must be added on top. The
    // legacy `Math.max(committed, floor)` silently hid post-baseline spend.
    const baselineExposure = computeAggregateBaselineMonthlyExposure({
      baseline,
      effectiveCommittedUnits: effectiveCommitted,
      effectivePendingUnits: effectivePending,
      baselineCoveredPendingUnits,
    });
    monthlyCapCommittedSpend = baselineExposure.monthlyCapCommittedSpend;
    balanceCheckPendingUnits = baselineExposure.balanceCheckPendingUnits;
    driftGuard = {
      organizationId: options.organizationId,
      accountKey: canonicalAccountKey,
      monthKey,
      expectedPostBaselineSpend: baselineExposure.expectedPostBaselineSpend,
      baselineProviderRemainingBalance: baseline.providerRemainingBalance,
      postBaselineCommitted: baselineExposure.postBaselineCommitted,
      unreconciledCommittedReservationUnits:
        exposure.unreconciledCommittedReservationUnits,
      storage: options.storage,
      requireDurableStorage: options.requireDurableStorage,
    };
  }
  return {
    effectiveCommitted,
    effectivePending,
    monthlyCapCommittedSpend,
    balanceCheckPendingUnits,
    driftGuard,
    baselineEventId: baseline?.baselineReconciliationEventId ?? null,
  };
}

export type AggregateBaselineDriftGuard = {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  /**
   * Units the provider may already have consumed beyond the baseline: actual
   * post-baseline committed spend plus genuinely new unresolved holds (never
   * includes the historical 100-credit safety buffer).
   */
  expectedPostBaselineSpend: number;
  baselineProviderRemainingBalance?: number;
  postBaselineCommitted?: number;
  unreconciledCommittedReservationUnits?: number[];
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
};

export async function verifySubscriptionSufficiency(params: {
  client: NonNullable<ReserveCreditsOptions["client"]>;
  accountKey: string | undefined;
  subscriptionByAccount: Map<
    string,
    { data: SeRankingSubscription; fetchedAt: number }
  >;
  estimatedUnits: number;
  /**
   * Pending units that must still be subtracted from `units_left`. Baseline
   * covered holds are already inside the provider balance and are excluded.
   */
  balanceCheckPendingUnits: number;
  /** Present only when an aggregate balance baseline is adopted. */
  driftGuard?: AggregateBaselineDriftGuard | null;
  wallet: ReserveCreditsOptions["wallet"];
  /** Evaluation instant for the conservative expiration check. */
  now?: Date;
  /** Force a live balance read even when the <60s cache looks sufficient. */
  requireFreshBalance?: boolean;
}): Promise<void> {
  const {
    client,
    accountKey,
    subscriptionByAccount,
    estimatedUnits,
    balanceCheckPendingUnits,
    driftGuard,
    wallet,
    now,
    requireFreshBalance,
  } = params;
  const requiredUnits = estimatedUnits + balanceCheckPendingUnits;
  // A baseline-authorized reservation must never trust a <60s cached balance:
  // the provider may have consumed units that the baseline drift tripwire is
  // supposed to detect.
  const enforceExpiration = driftGuard !== null && driftGuard !== undefined;
  const mustFetchFresh = enforceExpiration || requireFreshBalance === true;
  const cached = accountKey ? subscriptionByAccount.get(accountKey) : undefined;
  const cachedUsable =
    cached &&
    Date.now() - cached.fetchedAt < SUBSCRIPTION_CACHE_TTL_MS &&
    cached.data.status === "active" &&
    cached.data.units_left !== null &&
    cached.data.units_left >= requiredUnits;
  const fetchedFresh = !(cachedUsable && !mustFetchFresh);
  const subscription = fetchedFresh
    ? await client.getSubscription()
    : cached.data;
  if (accountKey && fetchedFresh) {
    subscriptionByAccount.set(accountKey, {
      data: subscription,
      fetchedAt: Date.now(),
    });
  }
  const effectiveSubscription = subscription;
  const evaluationNow = now ?? new Date();
  if (enforceExpiration) {
    // Fail closed BEFORE the reservation touches the durable ledger: an
    // active-but-expired (or expiry-less) subscription cannot be billable.
    const expiration = evaluateSubscriptionExpiration(
      effectiveSubscription.expiration_date ?? null,
      evaluationNow,
    );
    if (expiration.expired) {
      throw new SeRankingCreditExhaustedError(
        `SE Ranking subscription cannot authorize a billable reservation: ${expiration.reason ?? "expiration could not be verified"}.`,
      );
    }
  }
  const liveUnmeteredCommitted = computeLiveUnmeteredCommitted({
    baselineProviderRemainingBalance:
      driftGuard?.baselineProviderRemainingBalance,
    postBaselineCommitted: driftGuard?.postBaselineCommitted,
    observedUnitsLeft: effectiveSubscription.units_left ?? null,
  });
  if (driftGuard) {
    assertBoundedDelayedMeteringAllowsRequest({
      liveUnmeteredCommitted,
      estimatedUnits,
      unreconciledCommittedReservationUnits:
        driftGuard.unreconciledCommittedReservationUnits,
    });
  }
  const effectiveRequiredUnits = requiredUnits + liveUnmeteredCommitted;
  assertBalanceSufficient(
    effectiveSubscription,
    effectiveRequiredUnits,
    wallet ?? null,
    enforceExpiration ? evaluationNow : undefined,
  );
  await assertNoUnexplainedAggregateDrift({
    driftGuard,
    subscription: effectiveSubscription,
  });
}

/**
 * Fail-closed tripwire: once a baseline is adopted, an observed `units_left`
 * below `providerRemainingBalance - expectedPostBaselineSpend` means the
 * provider consumed units we cannot attribute. The discrepancy is persisted
 * (which re-blocks the gate) and the request is refused.
 */
async function assertNoUnexplainedAggregateDrift(input: {
  driftGuard: AggregateBaselineDriftGuard | null | undefined;
  subscription: SeRankingSubscription;
}): Promise<void> {
  const { driftGuard, subscription } = input;
  if (!driftGuard || typeof subscription.units_left !== "number") return;
  const { check } = await recordAggregateBaselineDriftCheck({
    organizationId: driftGuard.organizationId,
    accountKey: driftGuard.accountKey,
    monthKey: driftGuard.monthKey,
    observedUnitsLeft: subscription.units_left,
    expectedPostBaselineSpend: driftGuard.expectedPostBaselineSpend,
    storage: driftGuard.storage,
    requireDurableStorage: driftGuard.requireDurableStorage,
  });
  if (check !== null) {
    assertAggregateBaselineDriftAllowsRequest(check);
  }
}

export async function authorizeDurablePreDispatch(params: {
  options: ReserveCreditsOptions;
  accountKey: string;
  credentialFingerprint: string | null;
  estimatedUnits?: number;
  now: Date;
}): Promise<void> {
  const { options, accountKey, credentialFingerprint, estimatedUnits, now } =
    params;
  if (
    (options.requireDurableStorage || isNonTestRuntime()) &&
    !options.storage
  ) {
    const cas = await loadBillingReconciliationCas();
    if (!cas) {
      throw new SeRankingLocalBudgetError(
        "SE Ranking credit reservation requires durable storage (explicit storage seam or an R2 CAS binding); failing closed instead of falling back to process-local in-memory state.",
      );
    }
  }
  await assertBillingReconciliationAllowsRequest(
    options.organizationId,
    accountKey,
    options.storage,
    {
      requireDurableStorage: options.requireDurableStorage,
      now,
      billingAccountKey: accountKey,
      credentialFingerprint: credentialFingerprint ?? undefined,
      scopedAuthorization: options.scopedAuthorization,
      estimatedUnits,
    },
  );
}

export async function recordAndAssertProtectiveBlockDurable(
  input: {
    organizationId: string;
    accountKey: string;
    billingAccountKey?: string;
    credentialFingerprint?: string;
    reason: string;
    expectedCommittedSpend: number;
    reconciliationEventId?: string;
    monthKey?: string;
    storage?: BillingReconciliationStorage;
    requireDurableStorage?: boolean;
  },
  onTriggerLocal: (canonicalAccountKey: string) => void,
): Promise<SeRankingBillingReconciliationOutcome> {
  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: input.billingAccountKey,
    accountKey: input.accountKey,
    credentialFingerprint: input.credentialFingerprint,
  });
  onTriggerLocal(identity.billingAccountKey);
  return persistDurableProtectiveBlockOutcome({
    ...input,
    accountKey: identity.billingAccountKey,
    billingAccountKey: identity.billingAccountKey,
    credentialFingerprint: identity.credentialFingerprint ?? undefined,
  });
}

export async function persistDurableProtectiveBlockOutcome(input: {
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  credentialFingerprint?: string;
  expectedCommittedSpend: number;
  reconciliationEventId?: string;
  monthKey?: string;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
}): Promise<SeRankingBillingReconciliationOutcome> {
  return recordSeRankingBillingReconciliationOutcome({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    billingAccountKey: input.billingAccountKey,
    credentialFingerprint: input.credentialFingerprint,
    monthKey: input.monthKey,
    reconciliationEventId:
      input.reconciliationEventId ??
      `protective_block:${input.organizationId}:${input.billingAccountKey ?? input.accountKey}:${Date.now()}`,
    expectedCommittedSpend: input.expectedCommittedSpend,
    observedConsumed: null,
    subscriptionStatus: "unknown",
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
  });
}
