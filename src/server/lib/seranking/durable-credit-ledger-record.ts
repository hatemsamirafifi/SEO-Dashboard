/**
 * Record schemas, types, and pure usage helpers for the durable SE Ranking
 * credit reservation & spend ledger (`durable-credit-ledger.ts`).
 *
 * Storage resolution and ETag-CAS read/write/mutate adapters live in
 * `durable-credit-ledger-storage.ts`; `durable-credit-ledger-schema.ts`
 * re-exports both modules.
 */
import { z } from "zod";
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
