/**
 * Reservation lifecycle mutations for the durable SE Ranking credit ledger:
 * historical committed recording and every post-reserve state transition
 * (`"dispatched"`, `"committed"`, `"released"`, `"uncertain"`, `"reconciled"`).
 *
 * Every transition is an ETag-CAS mutation that REFUSES illegal state moves, so
 * a dispatched/uncertain hold can never silently return its budget.
 */
import { z } from "zod";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import type { BillingReconciliationStorage } from "./billing-reconciliation";
import {
  DURABLE_CREDIT_LEDGER_CAS_ATTEMPTS,
  durableCreditLedgerCacheKey,
  durableLedgerUsage,
  failClosedLedgerError,
  monthKeySchema,
  mutateDurableReservation,
  newDurableCreditLedgerRecord,
  parseDurableCreditLedgerRecord,
  writeDurableCreditLedgerRecord,
  type DurableCreditLedgerRecord,
} from "./durable-credit-ledger-schema";

/**
 * Idempotently record a historical committed spend entry in the durable credit
 * ledger (e.g. Phase 4D 528-credit recovery) so BOTH durable ledgers record
 * the exact committed exposure across process restarts without double-counting.
 */
export async function recordDurableCommittedHistoricalEntry(input: {
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  monthKey: string;
  reservationId: string;
  operation: string;
  committedUnits: number;
  dispatchedAt?: string | null;
  settledAt?: string | null;
  storage: BillingReconciliationStorage;
}): Promise<{ recorded: boolean; replayed: boolean; committedUnits: number }> {
  const organizationId = z.string().min(1).parse(input.organizationId);
  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: input.billingAccountKey,
    accountKey: input.accountKey,
  });
  const accountKey = identity.billingAccountKey;
  const monthKey = monthKeySchema.parse(input.monthKey);
  const committedUnits = z.number().int().min(0).parse(input.committedUnits);
  const key = durableCreditLedgerCacheKey(organizationId, accountKey, monthKey);
  const now = new Date();

  for (
    let attempt = 0;
    attempt < DURABLE_CREDIT_LEDGER_CAS_ATTEMPTS;
    attempt++
  ) {
    let cached: Awaited<
      ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
    >;
    try {
      cached = await input.storage.getCachedWithEtag(key);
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
        : parseDurableCreditLedgerRecord(
            cached.data,
            organizationId,
            accountKey,
            monthKey,
          );
    const alreadyPresent = current.reservations.some(
      (entry) => entry.reservationId === input.reservationId,
    );
    if (alreadyPresent) {
      return {
        recorded: false,
        replayed: true,
        committedUnits: durableLedgerUsage(current).committedUnits,
      };
    }
    const next: DurableCreditLedgerRecord = {
      ...current,
      reservations: [
        ...current.reservations,
        {
          reservationId: input.reservationId,
          operation: input.operation,
          estimatedUnits: committedUnits,
          status: "committed",
          createdAt: input.dispatchedAt ?? now.toISOString(),
          dispatchedAt: input.dispatchedAt ?? null,
          endpoint: "historical_phase_4d_import",
          settledAt: input.settledAt ?? now.toISOString(),
          settledUnits: committedUnits,
          reason: "delayed_metering_pending",
        },
      ],
      updatedAt: now.toISOString(),
    };
    const written = await writeDurableCreditLedgerRecord({
      record: next,
      storage: input.storage,
      expectedEtag: cached.data === null ? null : cached.etag,
    });
    if (written) {
      return {
        recorded: true,
        replayed: false,
        committedUnits: durableLedgerUsage(next).committedUnits,
      };
    }
  }
  throw new Error(
    "SE Ranking durable credit ledger is under heavy concurrent contention; retry shortly.",
  );
}

/** Atomic CAS transition `"reserved"` -> `"dispatched"` (crash-visible dispatch). */
export async function markDurableReservationDispatched(input: {
  organizationId: string;
  accountKey: string;
  reservationId: string;
  endpoint?: string | null;
  dispatchedAt?: string | null;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
}): Promise<boolean> {
  return mutateDurableReservation({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    reservationId: input.reservationId,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
    monthKey: input.monthKey,
    now: input.now,
    transition: (reservation, now) => {
      if (reservation.status !== "reserved") return false;
      reservation.status = "dispatched";
      reservation.dispatchedAt = input.dispatchedAt ?? now.toISOString();
      reservation.endpoint = input.endpoint ?? null;
      return true;
    },
  });
}

/** Atomic CAS transition `"reserved" | "dispatched" | "uncertain"` -> `"committed"`. */
export async function commitDurableReservation(input: {
  organizationId: string;
  accountKey: string;
  reservationId: string;
  settledUnits: number;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
}): Promise<boolean> {
  const settledUnits = z.number().int().min(0).parse(input.settledUnits);
  return mutateDurableReservation({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    reservationId: input.reservationId,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
    monthKey: input.monthKey,
    now: input.now,
    transition: (reservation, now) => {
      if (
        reservation.status !== "reserved" &&
        reservation.status !== "dispatched" &&
        reservation.status !== "uncertain"
      ) {
        return false;
      }
      reservation.status = "committed";
      reservation.settledAt = now.toISOString();
      reservation.settledUnits = settledUnits;
      return true;
    },
  });
}

/**
 * ONLY allows `"reserved"` -> `"released"`. Dispatched, uncertain, committed,
 * and reconciled holds are REFUSED and left unchanged — a dispatched/uncertain
 * hold may already have consumed upstream credits and must never silently
 * return its budget.
 */
export async function releaseDurableReservation(input: {
  organizationId: string;
  accountKey: string;
  reservationId: string;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
}): Promise<boolean> {
  return mutateDurableReservation({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    reservationId: input.reservationId,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
    monthKey: input.monthKey,
    now: input.now,
    transition: (reservation, now) => {
      if (reservation.status !== "reserved") return false;
      reservation.status = "released";
      reservation.settledAt = now.toISOString();
      reservation.settledUnits = 0;
      return true;
    },
  });
}

/** Atomic CAS transition `"reserved" | "dispatched"` -> `"uncertain"`. */
export async function markDurableReservationUncertain(input: {
  organizationId: string;
  accountKey: string;
  reservationId: string;
  reason?: string | null;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
}): Promise<boolean> {
  return mutateDurableReservation({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    reservationId: input.reservationId,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
    monthKey: input.monthKey,
    now: input.now,
    transition: (reservation) => {
      if (
        reservation.status !== "reserved" &&
        reservation.status !== "dispatched"
      ) {
        return false;
      }
      reservation.status = "uncertain";
      reservation.reason = input.reason ?? null;
      return true;
    },
  });
}

/**
 * Atomic CAS transition
 * `"reserved" | "dispatched" | "uncertain" | "committed"` -> `"reconciled"`
 * with VERIFIED settled units (never fabricated).
 */
export async function reconcileDurableReservation(input: {
  organizationId: string;
  accountKey: string;
  reservationId: string;
  verifiedUnits: number;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
}): Promise<boolean> {
  const verifiedUnits = z.number().int().min(0).parse(input.verifiedUnits);
  return mutateDurableReservation({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    reservationId: input.reservationId,
    storage: input.storage,
    requireDurableStorage: input.requireDurableStorage,
    monthKey: input.monthKey,
    now: input.now,
    transition: (reservation, now) => {
      if (
        reservation.status !== "reserved" &&
        reservation.status !== "dispatched" &&
        reservation.status !== "uncertain" &&
        reservation.status !== "committed"
      ) {
        return false;
      }
      reservation.status = "reconciled";
      reservation.settledAt = now.toISOString();
      reservation.settledUnits = verifiedUnits;
      return true;
    },
  });
}
