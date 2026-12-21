/**
 * Durable account-scoped SE Ranking credit reservation & spend ledger
 * (Phase 4F).
 *
 * A strictly separate ledger from the reconciliation OUTCOME records in
 * `billing-reconciliation.ts` (which verify upstream credit deductions); this
 * module tracks the lifecycle of every locally reserved credit hold under R2
 * key `seranking:credit-ledger:v1:*` via ETag-CAS, sharing the same
 * `BillingReconciliationStorage` seam.
 *
 * Crash-recovery invariants (fail-closed, never fail-open):
 * - `"dispatched"` and `"uncertain"` reservations NEVER expire back into the
 *   available budget on timeout or process restart: a restarted process with
 *   empty in-memory maps still sees them and counts them against both the
 *   monthly cap and the balance check.
 * - Corrupt/unparseable records and storage transport failures THROW
 *   `SeRankingCreditExhaustedError` whenever explicit storage or an R2 CAS
 *   binding is active — the ledger is NEVER silently reset to empty.
 * - Pruning only ever drops old `"released"` rows and folds old settled
 *   (`"committed"` / `"reconciled"`) rows into the durable
 *   `historicalCommittedUnits` counter, so settled spend never disappears
 *   even when old reservation rows are pruned to bound the R2 object size.
 *   `"reserved"`, `"dispatched"`, and `"uncertain"` rows are never pruned.
 * - When a durable `billing-reconciliation` record exists with a higher
 *   `committedLocalSpend` (e.g. a historical import), it is treated as a
 *   committed FLOOR via `Math.max` — never added on top (no double counting).
 *
 * Post-reserve lifecycle transitions and historical committed recording live in
 * `durable-credit-ledger-mutations.ts` and are re-exported here.
 */
import { z } from "zod";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import {
  getSeRankingBillingReconciliationRecord,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import {
  computePriorMonthsUnresolvedUnits,
  getDurableCreditLedgerExposure,
  readLegacyShadowCurrentMonthExposure,
  resolveCasAggregateBaselineCapFloor,
  type DurableCreditLedgerExposure,
} from "./durable-credit-ledger-exposure";
import {
  DURABLE_CREDIT_LEDGER_CAS_ATTEMPTS,
  durableCreditLedgerCacheKey,
  durableCreditLedgerMonthKey,
  durableLedgerUsage,
  failClosedLedgerError,
  monthKeySchema,
  newDurableCreditLedgerRecord,
  parseDurableCreditLedgerRecord,
  previousMonthKeyOf,
  pruneDurableCreditLedgerRecord,
  resolveDurableCreditLedgerStorage,
  writeDurableCreditLedgerRecord,
  type DurableCreditLedgerRecord,
} from "./durable-credit-ledger-schema";
import { SeRankingCreditExhaustedError } from "./errors";

export {
  createInMemoryDurableCreditLedgerStorage,
  DURABLE_CREDIT_LEDGER_RESERVATION_STATUSES,
  durableCreditLedgerCacheKey,
  durableCreditLedgerMonthKey,
  durableCreditLedgerRecordSchema,
  durableCreditLedgerReservationSchema,
  resetDurableCreditLedgerFallback,
  type DurableCreditLedgerRecord,
  type DurableCreditLedgerReservation,
  type DurableCreditLedgerReservationStatus,
  type DurableCreditLedgerUsage,
} from "./durable-credit-ledger-schema";
export { getDurableCreditLedgerExposure, type DurableCreditLedgerExposure };
export {
  commitDurableReservation,
  markDurableReservationDispatched,
  markDurableReservationUncertain,
  reconcileDurableReservation,
  recordDurableCommittedHistoricalEntry,
  releaseDurableReservation,
} from "./durable-credit-ledger-mutations";

export type DurableCreditLedgerReservationHandle = {
  reservationId: string;
  estimatedUnits: number;
  monthKey: string;
};

/**
 * Atomically reserve credits in the durable ledger under ETag-CAS.
 *
 * Reads the CURRENT and PREVIOUS month records inside the CAS loop, computes
 * `committedUnits + activeReservedUnits + dispatchedUnits + uncertainUnits +
 * prevMonthUnresolvedUnits`, enforces `perRequestCap` and `monthlyCap`, and
 * writes the `"reserved"` entry BEFORE returning. A durable
 * `billing-reconciliation` record with a higher `committedLocalSpend`
 * (e.g. a historical import) is treated as the committed floor via `Math.max`
 * — never added on top, so historical spend is never double-counted.
 */
export async function reserveDurableCreditLedgerUnits(input: {
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  credentialFingerprint?: string;
  operation: string;
  estimatedUnits: number;
  perRequestCap?: number;
  monthlyCap?: number;
  reservationId?: string;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
}): Promise<DurableCreditLedgerReservationHandle> {
  const organizationId = z.string().min(1).parse(input.organizationId);
  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: input.billingAccountKey,
    accountKey: input.accountKey,
    credentialFingerprint: input.credentialFingerprint,
  });
  const accountKey = identity.billingAccountKey;
  const estimatedUnits = z.number().int().min(0).parse(input.estimatedUnits);
  const reservationId =
    input.reservationId ??
    `dres_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const { storage, durable } = await resolveDurableCreditLedgerStorage(input);
  const now = input.now ?? new Date();
  const monthKey = monthKeySchema.parse(
    input.monthKey ?? durableCreditLedgerMonthKey(now),
  );
  const prevMonthKey = previousMonthKeyOf(monthKey);

  if (
    input.perRequestCap !== undefined &&
    estimatedUnits > input.perRequestCap
  ) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking operation '${input.operation}' estimated cost (${estimatedUnits} units) exceeds the per-request cap (${input.perRequestCap} units).`,
    );
  }

  // Committed floor from the durable reconciliation record (historical import
  // etc.). Read with the SAME resolved storage seam; corrupt records throw
  // fail-closed inside `getSeRankingBillingReconciliationRecord`.
  let reconciliationCommittedSpend = 0;
  try {
    const reconciliationRecord = await getSeRankingBillingReconciliationRecord({
      organizationId,
      accountKey,
      monthKey,
      storage: durable ? storage : undefined,
    });
    reconciliationCommittedSpend =
      reconciliationRecord?.committedLocalSpend ?? 0;
  } catch (err) {
    throw failClosedLedgerError(
      "committed-floor read of the billing-reconciliation record",
      err,
    );
  }

  for (
    let attempt = 0;
    attempt < DURABLE_CREDIT_LEDGER_CAS_ATTEMPTS;
    attempt++
  ) {
    const key = durableCreditLedgerCacheKey(
      organizationId,
      accountKey,
      monthKey,
    );
    let cached: Awaited<
      ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
    >;
    try {
      cached = await storage.getCachedWithEtag(key);
    } catch (err) {
      throw failClosedLedgerError(`read of ${key}`, err);
    }
    const current =
      cached.data === null
        ? newDurableCreditLedgerRecord(
            organizationId,
            accountKey,
            monthKey,
            now,
          )
        : pruneDurableCreditLedgerRecord(
            parseDurableCreditLedgerRecord(
              cached.data,
              organizationId,
              accountKey,
              monthKey,
            ),
            now.getTime(),
          );
    const usage = durableLedgerUsage(current);
    const seenIds = new Set(current.reservations.map((r) => r.reservationId));
    const [legacyCurrent, prevMonthUnresolved] = await Promise.all([
      readLegacyShadowCurrentMonthExposure({
        organizationId,
        canonicalAccountKey: accountKey,
        credentialFingerprint: identity.credentialFingerprint,
        monthKey,
        storage,
        now,
        seenReservationIds: seenIds,
      }),
      computePriorMonthsUnresolvedUnits({
        organizationId,
        canonicalAccountKey: accountKey,
        credentialFingerprint: identity.credentialFingerprint,
        currentMonthKey: monthKey,
        prevMonthKey,
        storage,
        now,
      }),
    ]);
    const committedFloor = Math.max(
      usage.committedUnits,
      reconciliationCommittedSpend,
      legacyCurrent.committedUnitsFloor,
    );
    const pendingUnits =
      usage.activeReservedUnits +
      usage.dispatchedUnits +
      usage.uncertainUnits +
      legacyCurrent.unresolvedUnits +
      prevMonthUnresolved;
    let baselineMonthlyCapFloor: number | null;
    try {
      baselineMonthlyCapFloor = await resolveCasAggregateBaselineCapFloor({
        organizationId,
        canonicalAccountKey: accountKey,
        credentialFingerprint: identity.credentialFingerprint ?? null,
        monthKey,
        committedFloor,
        pendingUnits,
        storage,
        now,
      });
    } catch (err) {
      throw failClosedLedgerError(
        "aggregate-balance-baseline check in reservation CAS loop",
        err,
      );
    }
    const totalExposure =
      baselineMonthlyCapFloor ?? committedFloor + pendingUnits;
    if (
      input.monthlyCap !== undefined &&
      totalExposure + estimatedUnits > input.monthlyCap
    ) {
      throw new SeRankingCreditExhaustedError(
        `SE Ranking monthly credit limit reached for organization ${organizationId} account ${accountKey} (effective exposure ${totalExposure}, committed floor ${committedFloor}, reserved ${usage.activeReservedUnits}, dispatched ${usage.dispatchedUnits}, uncertain ${usage.uncertainUnits}, prior-month unresolved ${prevMonthUnresolved}; requesting ${estimatedUnits} more against a cap of ${input.monthlyCap}).`,
      );
    }

    const next: DurableCreditLedgerRecord = {
      ...current,
      reservations: [
        ...current.reservations,
        {
          reservationId,
          operation: input.operation,
          estimatedUnits,
          status: "reserved",
          createdAt: now.toISOString(),
          dispatchedAt: null,
          endpoint: null,
          settledAt: null,
          settledUnits: null,
          reason: null,
        },
      ],
      updatedAt: now.toISOString(),
    };
    const written = await writeDurableCreditLedgerRecord({
      record: next,
      storage,
      expectedEtag: cached.data === null ? null : cached.etag,
    });
    if (written) return { reservationId, estimatedUnits, monthKey };
  }
  throw new Error(
    "SE Ranking durable credit ledger is under heavy concurrent contention; retry shortly.",
  );
}
