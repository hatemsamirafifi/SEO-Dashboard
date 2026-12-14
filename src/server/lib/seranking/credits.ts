import {
  lookupBillingAccountAliasSync,
  resolveSeRankingBillingAccountIdentity,
} from "./account-identity";
import { SeRankingCreditExhaustedError } from "./errors";
import type { SeRankingSubscription } from "./types";
import {
  resetBillingReconciliationFallback,
  type BillingReconciliationStorage,
  type SeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import {
  commitDurableReservation,
  markDurableReservationDispatched,
  markDurableReservationUncertain,
  reconcileDurableReservation,
  releaseDurableReservation,
  reserveDurableCreditLedgerUnits,
  resetDurableCreditLedgerFallback,
  type DurableCreditLedgerReservationHandle,
} from "./durable-credit-ledger";
import {
  estimateCreditCost,
  getMonthlyCreditCap,
  getRequestCreditCap,
  type ReserveCreditsOptions,
  type SeRankingCreditReservation,
  type SeRankingOperation,
  type SeRankingReservationState,
} from "./credits-pricing";
import {
  authorizeDurablePreDispatch,
  recordAndAssertProtectiveBlockDurable,
  resolveEffectiveCreditExposure,
  verifySubscriptionSufficiency,
} from "./credits-durable";
import { consumeScopedLiveAuthorizationGrant } from "./scoped-live-authorization";

export {
  assertBalanceSufficient,
  DEFAULT_MONTHLY_CREDIT_CAP,
  DEFAULT_REQUEST_CREDIT_CAP,
  estimateCreditCost,
  getKeywordResearchCreditCap,
  getMonthlyCreditCap,
  getRequestCreditCap,
  KEYWORD_EXPORT_CREDITS,
  SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET,
  SERANKING_BACKLINKS_BATCH_MAX_TARGETS,
  SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET,
  SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET,
  type ReserveCreditsOptions,
  type SeRankingCreditReservation,
  type SeRankingOperation,
  type SeRankingReservationState,
} from "./credits-pricing";

type OrgPeriodSpend = {
  monthKey: string;
  spentUnits: number;
};

const accountSpendMap = new Map<string, OrgPeriodSpend>();

const subscriptionByAccount = new Map<
  string,
  {
    data: SeRankingSubscription;
    fetchedAt: number;
  }
>();
const pendingByAccount = new Map<string, number>();
const protectiveBlockByAccount = new Map<string, string>();

function toAccountSpendKey(
  organizationId: string,
  accountKey?: string,
): string {
  const trimmed = accountKey?.trim();
  const canonical = trimmed
    ? (lookupBillingAccountAliasSync(trimmed) ?? trimmed)
    : "__unscoped__";
  return `${organizationId}::${canonical}`;
}

export function invalidateSeRankingAccountEntitlementCache(
  accountKey?: string,
): void {
  const normalized = accountKey?.trim();
  if (normalized) {
    subscriptionByAccount.delete(normalized);
    const aliased = lookupBillingAccountAliasSync(normalized);
    if (aliased) subscriptionByAccount.delete(aliased);
    return;
  }
  subscriptionByAccount.clear();
}

export function resetCreditGuardState(): void {
  accountSpendMap.clear();
  subscriptionByAccount.clear();
  pendingByAccount.clear();
  protectiveBlockByAccount.clear();
  // Clear the process-local durable fallbacks too so hermetic tests never
  // leak state across cases. Tests that pass an EXPLICIT disposable storage
  // keep it untouched: they can simulate a process restart by calling this
  // while their storage survives.
  resetBillingReconciliationFallback();
  resetDurableCreditLedgerFallback();
}

export function triggerSeRankingAccountProtectiveBlock(
  organizationId: string,
  accountKey: string | undefined,
  reason: string,
): void {
  protectiveBlockByAccount.set(
    toAccountSpendKey(organizationId, accountKey),
    reason,
  );
  invalidateSeRankingAccountEntitlementCache(accountKey);
}

/**
 * Activate BOTH the in-memory protective block and the durable
 * billing-reconciliation protective block, then return the durable outcome.
 * Callers must await this so the block survives process restarts; evidence is
 * recorded as an unresolved event (no verified deduction), which keeps the
 * durable record fail-closed until an exact verified reconciliation clears it.
 */
export async function recordAndAssertProtectiveBlock(input: {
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
}): Promise<SeRankingBillingReconciliationOutcome> {
  return recordAndAssertProtectiveBlockDurable(input, (canonicalKey) => {
    triggerSeRankingAccountProtectiveBlock(
      input.organizationId,
      canonicalKey,
      input.reason,
    );
  });
}

export function getSeRankingAccountProtectiveBlock(
  organizationId: string,
  accountKey?: string,
): string | null {
  return (
    protectiveBlockByAccount.get(
      toAccountSpendKey(organizationId, accountKey),
    ) ?? null
  );
}

export function clearSeRankingAccountProtectiveBlock(
  organizationId: string,
  accountKey?: string,
): void {
  protectiveBlockByAccount.delete(
    toAccountSpendKey(organizationId, accountKey),
  );
}

export function getSeRankingAccountPending(accountKey: string): number {
  const normalized = accountKey.trim();
  if (!normalized) return 0;
  const canonical = lookupBillingAccountAliasSync(normalized) ?? normalized;
  return pendingByAccount.get(canonical) ?? 0;
}

export function getSeRankingAccountSpend(
  organizationId: string,
  accountKey: string,
): number {
  const currentMonthKey = getMonthKey();
  const record = accountSpendMap.get(
    toAccountSpendKey(organizationId, accountKey),
  );
  if (!record || record.monthKey !== currentMonthKey) return 0;
  return record.spentUnits;
}

export function getOrganizationSeRankingSpend(
  organizationId: string,
  accountKey?: string,
): number {
  if (accountKey !== undefined) {
    return getSeRankingAccountSpend(organizationId, accountKey);
  }
  const currentMonthKey = getMonthKey();
  const orgPrefix = `${organizationId}::`;
  let total = 0;
  for (const [key, record] of accountSpendMap.entries()) {
    if (key.startsWith(orgPrefix) && record.monthKey === currentMonthKey) {
      total += record.spentUnits;
    }
  }
  return total;
}

function getMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export async function reserveSeRankingCredits(
  options: ReserveCreditsOptions,
): Promise<SeRankingCreditReservation> {
  const estimatedUnits = estimateCreditCost(
    options.operation,
    options.count ?? 1,
  );
  if (estimatedUnits <= 0) {
    return {
      reservationId: "free",
      organizationId: options.organizationId,
      estimatedUnits: 0,
      commit: async () => {},
      release: async () => {},
    };
  }

  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: options.billingAccountKey,
    accountKey: options.accountKey,
    credentialFingerprint: options.credentialFingerprint,
  });
  const accountKey = identity.billingAccountKey;
  const spendKey = toAccountSpendKey(options.organizationId, accountKey);
  const now = options.now ?? new Date();
  const monthKey = options.monthKey ?? getMonthKey(now);

  const protectiveBlockReason = protectiveBlockByAccount.get(spendKey);
  if (protectiveBlockReason) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking Data API protective block active for organization ${options.organizationId}: ${protectiveBlockReason}`,
    );
  }
  await authorizeDurablePreDispatch({
    options,
    accountKey,
    credentialFingerprint: identity.credentialFingerprint,
    estimatedUnits,
    now,
  });

  const requestCap = options.customRequestCap ?? (await getRequestCreditCap());
  if (estimatedUnits > requestCap) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking operation '${options.operation}' estimated cost (${estimatedUnits} units) exceeds per-request cap (${requestCap} units)`,
    );
  }

  const monthlyCap = options.customMonthlyCap ?? (await getMonthlyCreditCap());
  let orgRecord = accountSpendMap.get(spendKey);
  if (!orgRecord || orgRecord.monthKey !== monthKey) {
    orgRecord = { monthKey, spentUnits: 0 };
    accountSpendMap.set(spendKey, orgRecord);
  }

  const {
    monthlyCapCommittedSpend,
    balanceCheckPendingUnits,
    driftGuard,
    baselineEventId,
  } = await resolveEffectiveCreditExposure({
    options,
    scopedAccountKey: accountKey,
    billingAccountKey: accountKey,
    credentialFingerprint: identity.credentialFingerprint,
    spentUnits: orgRecord.spentUnits,
    inMemoryPending: pendingByAccount.get(accountKey) ?? 0,
    monthKey,
    now,
  });

  if (monthlyCapCommittedSpend + estimatedUnits > monthlyCap) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking monthly credit limit reached for organization ${options.organizationId} (${monthlyCapCommittedSpend} committed/pending of ${monthlyCap} units)`,
    );
  }

  if (options.client) {
    await verifySubscriptionSufficiency({
      client: options.client,
      accountKey,
      subscriptionByAccount,
      estimatedUnits,
      balanceCheckPendingUnits,
      driftGuard,
      wallet: options.wallet,
      now,
      requireFreshBalance: options.requireFreshBalance,
    });
  }
  if (options.scopedAuthorization) {
    if (!baselineEventId) {
      throw new SeRankingCreditExhaustedError(
        "Scoped live authorization requires a persisted aggregate balance baseline; failing closed.",
      );
    }
    await consumeScopedLiveAuthorizationGrant({
      organizationId: options.organizationId,
      accountKey,
      monthKey,
      baselineReconciliationEventId: baselineEventId,
      scopedAuthorization: options.scopedAuthorization,
      estimatedUnits,
      storage: options.storage,
      requireDurableStorage: options.requireDurableStorage,
      now,
    });
  }

  const durableHandle: DurableCreditLedgerReservationHandle =
    await reserveDurableCreditLedgerUnits({
      organizationId: options.organizationId,
      accountKey,
      billingAccountKey: accountKey,
      credentialFingerprint: identity.credentialFingerprint ?? undefined,
      operation: options.operation,
      estimatedUnits,
      perRequestCap: requestCap,
      monthlyCap,
      storage: options.storage,
      requireDurableStorage: options.requireDurableStorage,
      monthKey,
      now,
    });

  orgRecord.spentUnits += estimatedUnits;
  pendingByAccount.set(
    accountKey,
    (pendingByAccount.get(accountKey) ?? 0) + estimatedUnits,
  );
  let state: SeRankingReservationState = "reserved";
  let accountedUnits = estimatedUnits;
  let pendingReleased = false;

  const clearPendingHoldOnce = () => {
    if (pendingReleased) return;
    pendingReleased = true;
    const remaining = (pendingByAccount.get(accountKey) ?? 0) - estimatedUnits;
    if (remaining > 0) pendingByAccount.set(accountKey, remaining);
    else pendingByAccount.delete(accountKey);
  };

  const decrementCachedBalance = (units: number) => {
    const cached = subscriptionByAccount.get(accountKey);
    // Only decrement a cached NUMERIC balance; `null` units (unverified
    // balance) must stay null rather than becoming a fabricated 0.
    if (cached && cached.data.units_left !== null) {
      const updatedLeft = Math.max(0, cached.data.units_left - units);
      cached.data = {
        ...cached.data,
        units_left: updatedLeft,
        // Keep the nominal/spendable mirrors exact: cached reusable entries
        // are always active, where nominal == spendable == units_left.
        ...(typeof cached.data.nominalUnitsLeft === "number"
          ? {
              nominalUnitsLeft: Math.max(
                0,
                cached.data.nominalUnitsLeft - units,
              ),
            }
          : {}),
        ...(typeof cached.data.spendableUnitsLeft === "number"
          ? {
              spendableUnitsLeft: Math.max(
                0,
                cached.data.spendableUnitsLeft - units,
              ),
            }
          : {}),
      };
    }
  };

  const durableScope = {
    organizationId: options.organizationId,
    accountKey,
    billingAccountKey: accountKey,
    credentialFingerprint: identity.credentialFingerprint ?? undefined,
    reservationId: durableHandle.reservationId,
    storage: options.storage,
    requireDurableStorage: options.requireDurableStorage,
    monthKey,
  };

  return {
    reservationId: durableHandle.reservationId,
    organizationId: options.organizationId,
    estimatedUnits,
    getState: () => state,
    markDispatched: async (meta?: {
      endpoint?: string;
      dispatchedAt?: string;
    }) => {
      if (state !== "reserved" || !durableScope) return;
      await markDurableReservationDispatched({
        ...durableScope,
        endpoint: meta?.endpoint ?? null,
        dispatchedAt: meta?.dispatchedAt ?? null,
      });
      // In-memory pending stays held: a dispatched reservation may already be
      // consuming upstream credits and is never treated as reusable budget.
      state = "dispatched";
    },
    commit: async (actualUnits?: number) => {
      if (
        state !== "reserved" &&
        state !== "uncertain" &&
        state !== "dispatched"
      )
        return;
      const settledUnits =
        actualUnits !== undefined ? Math.max(0, actualUnits) : estimatedUnits;
      if (durableScope) {
        await commitDurableReservation({ ...durableScope, settledUnits });
      }
      state = "committed";
      if (orgRecord) {
        const delta = settledUnits - accountedUnits;
        orgRecord.spentUnits = Math.max(0, orgRecord.spentUnits + delta);
      }
      accountedUnits = settledUnits;
      clearPendingHoldOnce();
      decrementCachedBalance(settledUnits);
    },
    release: async () => {
      // Dispatched, uncertain, committed, or reconciled holds MUST NEVER be
      // released blindly.
      if (state !== "reserved") return;
      if (durableScope) {
        await releaseDurableReservation(durableScope);
      }
      state = "released";
      if (orgRecord) {
        orgRecord.spentUnits = Math.max(
          0,
          orgRecord.spentUnits - accountedUnits,
        );
      }
      accountedUnits = 0;
      clearPendingHoldOnce();
    },
    markUncertain: async (reason: string) => {
      if (state !== "reserved" && state !== "dispatched") return;
      if (durableScope) {
        await markDurableReservationUncertain({ ...durableScope, reason });
      }
      state = "uncertain";
      // Keep orgRecord.spentUnits and pendingByAccount holding estimatedUnits conservatively.
      invalidateSeRankingAccountEntitlementCache(accountKey);
    },
    reconcile: async (verifiedUnits: number) => {
      if (
        state !== "reserved" &&
        state !== "uncertain" &&
        state !== "committed" &&
        state !== "dispatched"
      ) {
        return;
      }
      const verified = Math.max(0, verifiedUnits);
      if (durableScope) {
        await reconcileDurableReservation({
          ...durableScope,
          verifiedUnits: verified,
        });
      }
      state = "reconciled";
      if (orgRecord) {
        const delta = verified - accountedUnits;
        orgRecord.spentUnits = Math.max(0, orgRecord.spentUnits + delta);
      }
      accountedUnits = verified;
      clearPendingHoldOnce();
      invalidateSeRankingAccountEntitlementCache(accountKey);
    },
  };
}
