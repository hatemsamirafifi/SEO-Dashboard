/**
 * Process-local SE Ranking credit guard state: account-scoped spend tracking,
 * pending holds, cached entitlements, and protective blocks.
 *
 * This state is the fast in-process layer; the durable ledger and
 * billing-reconciliation records remain authoritative and fail-closed.
 */
import { lookupBillingAccountAliasSync } from "./account-identity";
import { resetBillingReconciliationFallback } from "./billing-reconciliation";
import { resetDurableCreditLedgerFallback } from "./durable-credit-ledger";
import type { SeRankingSubscription } from "./types";

type OrgPeriodSpend = {
  monthKey: string;
  spentUnits: number;
};

export const accountSpendMap = new Map<string, OrgPeriodSpend>();

export const subscriptionByAccount = new Map<
  string,
  {
    data: SeRankingSubscription;
    fetchedAt: number;
  }
>();
export const pendingByAccount = new Map<string, number>();
export const protectiveBlockByAccount = new Map<string, string>();

export function toAccountSpendKey(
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

export function getMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}
