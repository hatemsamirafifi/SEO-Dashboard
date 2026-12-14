/**
 * Determines whether a serialized SE Ranking billing record in R2 holds an
 * active protective block or unresolved exposure (`reserved`, `dispatched`, or
 * `uncertain`) that MUST NOT expire via TTL even after extended cold periods
 * with zero reads.
 */
const DURABLE_BILLING_PREFIXES = [
  "seranking:billing-account-state:",
  "seranking:billing-reconciliation:",
  "seranking:credit-ledger:",
  "seranking:aggregate-balance-baseline:",
  "seranking:scoped-live-grant:",
] as const;

export const NON_EXPIRING_BILLING_TTL_SECONDS = Number.POSITIVE_INFINITY;

export function isSeRankingBillingProtectionKey(key: string): boolean {
  return DURABLE_BILLING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasNonEmptyRecordKeys(value: unknown): boolean {
  return isPlainObject(value) && Object.keys(value).length > 0;
}

export function isProtectedSeRankingBillingPayload(
  key: string,
  parsed: unknown,
): boolean {
  if (!isSeRankingBillingProtectionKey(key) || !isPlainObject(parsed)) {
    return false;
  }

  // Account-level index: active protective blocks or unresolved month floors
  if (key.startsWith("seranking:billing-account-state:")) {
    return (
      hasNonEmptyRecordKeys(parsed.blockedMonths) ||
      hasNonEmptyRecordKeys(parsed.unresolvedUnitsByMonth)
    );
  }

  // Monthly reconciliation record: unresolved or actively blocked
  if (key.startsWith("seranking:billing-reconciliation:")) {
    return parsed.protectiveBlockReason != null || parsed.resolved === false;
  }

  // Monthly durable credit ledger: any reserved / dispatched / uncertain hold
  if (
    key.startsWith("seranking:credit-ledger:") &&
    Array.isArray(parsed.reservations)
  ) {
    return parsed.reservations.some(
      (entry) =>
        isPlainObject(entry) &&
        (entry.status === "reserved" ||
          entry.status === "dispatched" ||
          entry.status === "uncertain"),
    );
  }

  // Aggregate balance baseline: never expire when protective block or drift is latched
  if (key.startsWith("seranking:aggregate-balance-baseline:")) {
    return (
      parsed.protectiveBlockRetained === true ||
      parsed.driftDiscrepancy === true
    );
  }

  // Single-use scoped live grants must never expire via TTL (prevents replay)
  if (key.startsWith("seranking:scoped-live-grant:")) {
    return true;
  }

  return false;
}
