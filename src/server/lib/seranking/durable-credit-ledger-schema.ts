/**
 * Schemas, storage resolution, pruning, and pure usage helpers for the durable
 * SE Ranking credit reservation & spend ledger (`durable-credit-ledger.ts`).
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
import { SeRankingCreditExhaustedError } from "./errors";

export const DURABLE_CREDIT_LEDGER_TTL_SECONDS = 40 * 24 * 60 * 60;
export const DURABLE_CREDIT_LEDGER_CAS_ATTEMPTS = 6;
const RELEASED_ROW_RETENTION_MS = 60 * 60 * 1000;
const SETTLED_ROW_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const DURABLE_CREDIT_LEDGER_RESERVATION_STATUSES = [
  "reserved",
  "dispatched",
  "committed",
  "released",
  "uncertain",
  "reconciled",
] as const;

export type DurableCreditLedgerReservationStatus =
  (typeof DURABLE_CREDIT_LEDGER_RESERVATION_STATUSES)[number];

export type DurableCreditLedgerReservation = {
  reservationId: string;
  operation: string;
  estimatedUnits: number;
  status: DurableCreditLedgerReservationStatus;
  createdAt: string;
  dispatchedAt: string | null;
  endpoint: string | null;
  settledAt: string | null;
  settledUnits: number | null;
  reason: string | null;
};

export type DurableCreditLedgerRecord = {
  version: 1;
  organizationId: string;
  accountKey: string;
  monthKey: string;
  historicalCommittedUnits: number;
  reservations: DurableCreditLedgerReservation[];
  updatedAt: string;
};

export const monthKeySchema = z.string().regex(/^\d{4}-\d{2}$/u);

export const durableCreditLedgerReservationSchema = z.object({
  reservationId: z.string().min(1),
  operation: z.string().min(1),
  estimatedUnits: z.number().int().min(0),
  status: z.enum(DURABLE_CREDIT_LEDGER_RESERVATION_STATUSES),
  createdAt: z.string().min(1),
  dispatchedAt: z.string().min(1).nullable(),
  endpoint: z.string().min(1).nullable(),
  settledAt: z.string().min(1).nullable(),
  settledUnits: z.number().int().min(0).nullable(),
  reason: z.string().min(1).nullable(),
});

export const durableCreditLedgerRecordSchema = z.object({
  version: z.literal(1),
  organizationId: z.string().min(1),
  accountKey: z.string().min(1),
  monthKey: monthKeySchema,
  historicalCommittedUnits: z.number().int().min(0),
  reservations: z.array(durableCreditLedgerReservationSchema),
  updatedAt: z.string().min(1),
});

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

export function failClosedLedgerError(
  action: string,
  cause: unknown,
): SeRankingCreditExhaustedError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new SeRankingCreditExhaustedError(
    `SE Ranking durable credit ledger ${action} failed closed (committed spend and dispatched/uncertain holds are never silently reset): ${detail}`,
  );
}

export function durableCreditLedgerMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function previousMonthKeyOf(monthKey: string): string {
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}

export function durableCreditLedgerCacheKey(
  organizationId: string,
  accountKey: string,
  monthKey: string,
): string {
  return `seranking:credit-ledger:v1:org=${organizationId}:acct=${accountKey}:month=${monthKey}`;
}

export function newDurableCreditLedgerRecord(
  organizationId: string,
  accountKey: string,
  monthKey: string,
  now: Date,
): DurableCreditLedgerRecord {
  return {
    version: 1,
    organizationId,
    accountKey,
    monthKey,
    historicalCommittedUnits: 0,
    reservations: [],
    updatedAt: now.toISOString(),
  };
}

export function parseDurableCreditLedgerRecord(
  data: unknown,
  organizationId: string,
  accountKey: string,
  monthKey: string,
): DurableCreditLedgerRecord {
  const parsed = durableCreditLedgerRecordSchema.safeParse(data);
  if (!parsed.success) {
    throw failClosedLedgerError(
      `record for org=${organizationId} acct=${accountKey} month=${monthKey} failed schema validation`,
      parsed.error,
    );
  }
  const record = parsed.data;
  if (
    record.organizationId !== organizationId ||
    record.accountKey !== accountKey ||
    record.monthKey !== monthKey
  ) {
    throw failClosedLedgerError(
      `record scope mismatch for org=${organizationId} acct=${accountKey} month=${monthKey}`,
      new Error(
        "record was written under a different organization/account/month scope",
      ),
    );
  }
  return record;
}

/**
 * Prune ONLY old `"released"` rows and fold old settled rows into
 * `historicalCommittedUnits`. `"reserved"`, `"dispatched"`, and `"uncertain"`
 * rows are NEVER pruned.
 */
export function pruneDurableCreditLedgerRecord(
  record: DurableCreditLedgerRecord,
  nowMs: number,
): DurableCreditLedgerRecord {
  let historicalCommittedUnits = record.historicalCommittedUnits;
  const reservations: DurableCreditLedgerReservation[] = [];
  for (const reservation of record.reservations) {
    if (reservation.status === "released") {
      const createdMs = Date.parse(reservation.createdAt);
      if (
        Number.isFinite(createdMs) &&
        nowMs - createdMs > RELEASED_ROW_RETENTION_MS
      ) {
        continue;
      }
      reservations.push(reservation);
      continue;
    }
    if (
      reservation.status === "committed" ||
      reservation.status === "reconciled"
    ) {
      const settledMs = Date.parse(
        reservation.settledAt ?? reservation.createdAt,
      );
      if (
        Number.isFinite(settledMs) &&
        nowMs - settledMs > SETTLED_ROW_RETENTION_MS
      ) {
        historicalCommittedUnits +=
          reservation.settledUnits ?? reservation.estimatedUnits;
        continue;
      }
    }
    reservations.push(reservation);
  }
  return { ...record, historicalCommittedUnits, reservations };
}

export type DurableCreditLedgerUsage = {
  activeReservedUnits: number;
  dispatchedUnits: number;
  uncertainUnits: number;
  committedUnits: number;
  unreconciledCommittedReservationUnits: number[];
};

export function durableLedgerUsage(
  record: DurableCreditLedgerRecord,
): DurableCreditLedgerUsage {
  let activeReservedUnits = 0;
  let dispatchedUnits = 0;
  let uncertainUnits = 0;
  let committedUnits = record.historicalCommittedUnits;
  const unreconciledCommittedReservationUnits: number[] = [];
  for (const reservation of record.reservations) {
    switch (reservation.status) {
      case "reserved":
        activeReservedUnits += reservation.estimatedUnits;
        break;
      case "dispatched":
        dispatchedUnits += reservation.estimatedUnits;
        break;
      case "uncertain":
        uncertainUnits += reservation.estimatedUnits;
        break;
      case "committed": {
        const units = reservation.settledUnits ?? reservation.estimatedUnits;
        committedUnits += units;
        if (reservation.endpoint !== "historical_phase_4d_import") {
          unreconciledCommittedReservationUnits.push(units);
        }
        break;
      }
      case "reconciled":
        committedUnits +=
          reservation.settledUnits ?? reservation.estimatedUnits;
        break;
      case "released":
        break;
    }
  }
  return {
    activeReservedUnits,
    dispatchedUnits,
    uncertainUnits,
    committedUnits,
    unreconciledCommittedReservationUnits,
  };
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
