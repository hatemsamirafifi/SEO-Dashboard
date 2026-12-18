/**
 * Storage resolution plus ETag-CAS read / write / mutate adapters for the
 * durable SE Ranking credit reservation & spend ledger.
 *
 * Crash-recovery invariants (fail-closed, never fail-open):
 * - `"dispatched"` and `"uncertain"` reservations NEVER expire back into the
 *   available budget on timeout or process restart.
 * - Corrupt/unparseable records and storage transport failures THROW
 *   `SeRankingCreditExhaustedError` whenever explicit storage or an R2 CAS
 *   binding is active — the ledger is NEVER silently reset to empty.
 */
import { z } from "zod";
import { NON_EXPIRING_BILLING_TTL_SECONDS } from "@/server/lib/billing-protection-persistence";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import { syncLedgerUnresolvedToAccountState } from "./billing-account-state";
import {
  createInMemoryBillingReconciliationStorage,
  isNonTestRuntime,
  loadBillingReconciliationCas,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import {
  DURABLE_CREDIT_LEDGER_CAS_ATTEMPTS,
  DURABLE_CREDIT_LEDGER_TTL_SECONDS,
  durableCreditLedgerCacheKey,
  durableCreditLedgerMonthKey,
  failClosedLedgerError,
  monthKeySchema,
  parseDurableCreditLedgerRecord,
  pruneDurableCreditLedgerRecord,
  type DurableCreditLedgerRecord,
  type DurableCreditLedgerReservation,
} from "./durable-credit-ledger-record";
import { SeRankingCreditExhaustedError } from "./errors";

/** In-memory ETag-CAS storage compatible with `BillingReconciliationStorage`. */
export function createInMemoryDurableCreditLedgerStorage(): BillingReconciliationStorage & {
  reset: () => void;
} {
  return createInMemoryBillingReconciliationStorage();
}

const durableCreditLedgerFallback = createInMemoryDurableCreditLedgerStorage();

/** Isolated test helper: clears the in-memory fallback store only. */
export function resetDurableCreditLedgerFallback(): void {
  durableCreditLedgerFallback.reset();
}

export async function resolveDurableCreditLedgerStorage(input: {
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
}): Promise<{ storage: BillingReconciliationStorage; durable: boolean }> {
  if (input.storage) return { storage: input.storage, durable: true };
  const cas = await loadBillingReconciliationCas();
  if (cas) return { storage: cas, durable: true };
  if (input.requireDurableStorage || isNonTestRuntime()) {
    throw new SeRankingCreditExhaustedError(
      "SE Ranking durable credit ledger requires durable storage (explicit storage seam or an R2 CAS binding); failing closed instead of falling back to process-local in-memory state.",
    );
  }
  return { storage: durableCreditLedgerFallback, durable: false };
}

export async function readDurableCreditLedgerRecord(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  storage: BillingReconciliationStorage;
  now: Date;
}): Promise<DurableCreditLedgerRecord | null> {
  const key = durableCreditLedgerCacheKey(
    input.organizationId,
    input.accountKey,
    input.monthKey,
  );
  let cached: Awaited<
    ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
  >;
  try {
    cached = await input.storage.getCachedWithEtag(key);
  } catch (err) {
    throw failClosedLedgerError(`read of ${key}`, err);
  }
  if (cached.data === null) return null;
  const record = parseDurableCreditLedgerRecord(
    cached.data,
    input.organizationId,
    input.accountKey,
    input.monthKey,
  );
  return pruneDurableCreditLedgerRecord(record, input.now.getTime());
}

export async function writeDurableCreditLedgerRecord(input: {
  record: DurableCreditLedgerRecord;
  storage: BillingReconciliationStorage;
  expectedEtag: string | null;
}): Promise<boolean> {
  const key = durableCreditLedgerCacheKey(
    input.record.organizationId,
    input.record.accountKey,
    input.record.monthKey,
  );
  const hasUnresolvedHolds = input.record.reservations.some(
    (entry) =>
      entry.status === "reserved" ||
      entry.status === "dispatched" ||
      entry.status === "uncertain",
  );
  const ttlSeconds = hasUnresolvedHolds
    ? NON_EXPIRING_BILLING_TTL_SECONDS
    : DURABLE_CREDIT_LEDGER_TTL_SECONDS;
  try {
    return await input.storage.putCachedIfMatch(
      key,
      input.record,
      ttlSeconds,
      input.expectedEtag,
    );
  } catch (err) {
    throw failClosedLedgerError(`write of ${key}`, err);
  }
}

function unresolvedUnitsOf(record: DurableCreditLedgerRecord | null): number {
  if (record === null) return 0;
  return record.reservations
    .filter((r) => r.status === "dispatched" || r.status === "uncertain")
    .reduce((sum, r) => sum + r.estimatedUnits, 0);
}

/** Apply one reservation-state transition under ETag-CAS. */
export async function mutateDurableReservation(input: {
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  credentialFingerprint?: string;
  reservationId: string;
  transition: (
    reservation: DurableCreditLedgerReservation,
    now: Date,
  ) => boolean;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
}): Promise<boolean> {
  const organizationId = z.string().min(1).parse(input.organizationId);
  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: input.billingAccountKey,
    accountKey: input.accountKey,
    credentialFingerprint: input.credentialFingerprint,
  });
  const canonicalAccountKey = identity.billingAccountKey;
  const { storage } = await resolveDurableCreditLedgerStorage(input);
  const now = input.now ?? new Date();
  const monthKey = monthKeySchema.parse(
    input.monthKey ?? durableCreditLedgerMonthKey(now),
  );
  const key = durableCreditLedgerCacheKey(
    organizationId,
    canonicalAccountKey,
    monthKey,
  );

  for (
    let attempt = 0;
    attempt < DURABLE_CREDIT_LEDGER_CAS_ATTEMPTS;
    attempt++
  ) {
    let cached: Awaited<
      ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
    >;
    try {
      cached = await storage.getCachedWithEtag(key);
    } catch (err) {
      throw failClosedLedgerError(`read of ${key}`, err);
    }
    if (cached.data === null) return false;
    const record = parseDurableCreditLedgerRecord(
      cached.data,
      organizationId,
      canonicalAccountKey,
      monthKey,
    );
    const pruned = pruneDurableCreditLedgerRecord(record, now.getTime());
    const index = pruned.reservations.findIndex(
      (reservation) => reservation.reservationId === input.reservationId,
    );
    if (index === -1) return false;
    const next: DurableCreditLedgerRecord = {
      ...pruned,
      reservations: [...pruned.reservations],
      updatedAt: now.toISOString(),
    };
    const target = { ...next.reservations[index] };
    if (!input.transition(target, now)) return false;
    next.reservations[index] = target;
    const written = await writeDurableCreditLedgerRecord({
      record: next,
      storage,
      expectedEtag: cached.etag,
    });
    if (written) {
      try {
        await syncLedgerUnresolvedToAccountState({
          organizationId,
          billingAccountKey: canonicalAccountKey,
          monthKey,
          unresolvedUnits: unresolvedUnitsOf(next),
          storage,
          now,
        });
      } catch (err) {
        throw failClosedLedgerError("sync of unresolved exposure index", err);
      }
      return true;
    }
  }
  throw new Error(
    "SE Ranking durable credit ledger is under heavy concurrent contention; retry shortly.",
  );
}
