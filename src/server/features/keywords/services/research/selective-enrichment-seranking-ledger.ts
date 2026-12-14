import { z } from "zod";
import { resolveSeRankingBillingAccountIdentity } from "@/server/lib/seranking/account-identity";
import { isNonTestRuntime } from "@/server/lib/seranking/billing-reconciliation-schemas";
import { SeRankingCreditExhaustedError } from "@/server/lib/seranking/errors";
import { loadR2Cas } from "./selective-enrichment-ledger";

const SE_RANKING_LEDGER_TTL_SECONDS = 40 * 24 * 60 * 60;
const SE_RANKING_RESERVATION_TTL_MS = 15 * 60 * 1000;
const SE_RANKING_UNCERTAIN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const SE_RANKING_SETTLED_RETENTION_MS = 60 * 60 * 1000;
const SE_RANKING_LEDGER_CAS_ATTEMPTS = 6;

type SelectiveSeRankingReservationStatus =
  | "reserved"
  | "committed"
  | "uncertain"
  | "released";

type SelectiveSeRankingLedgerReservation = {
  id: string;
  units: number;
  status: SelectiveSeRankingReservationStatus;
  expiresAtMs: number;
};

type SelectiveSeRankingLedger = {
  monthKey: string;
  spentUnits: number;
  uncertainUnits: number;
  reservations: SelectiveSeRankingLedgerReservation[];
  updatedAt: string;
};

export type SelectiveSeRankingLedgerUsage = {
  monthKey: string;
  spentUnits: number;
  activeReservedUnits: number;
  uncertainUnits: number;
  /** spent + active reservations + uncertain — the conservative committed total. */
  committedUnits: number;
};

export type SelectiveSeRankingReservation = {
  reservationId: string;
  units: number;
  commit(actualUnits?: number): Promise<void>;
  markUncertain(): Promise<void>;
  release(): Promise<void>;
};

const seRankingLedgerReservationSchema = z.object({
  id: z.string(),
  units: z.number(),
  status: z.enum(["reserved", "committed", "uncertain", "released"]),
  expiresAtMs: z.number(),
});

const seRankingLedgerSchema = z.object({
  monthKey: z.string(),
  spentUnits: z.number(),
  uncertainUnits: z.number(),
  reservations: z.array(seRankingLedgerReservationSchema),
  updatedAt: z.string(),
});

const seRankingLedgerFallback = new Map<string, SelectiveSeRankingLedger>();

export function resetSeRankingLedgerFallback(): void {
  seRankingLedgerFallback.clear();
}

function getMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function seRankingLedgerCacheKey(
  organizationId: string,
  accountHash: string,
  monthKey = getMonthKey(),
): string {
  return `selective:seranking_ledger:org=${organizationId}:acct=${accountHash}:month=${monthKey}`;
}

function emptySeRankingLedger(
  monthKey = getMonthKey(),
): SelectiveSeRankingLedger {
  return {
    monthKey,
    spentUnits: 0,
    uncertainUnits: 0,
    reservations: [],
    updatedAt: new Date().toISOString(),
  };
}

function pruneSeRankingLedger(
  ledger: SelectiveSeRankingLedger,
  now = Date.now(),
): SelectiveSeRankingLedger {
  return {
    ...ledger,
    reservations: ledger.reservations.filter((r) => r.expiresAtMs > now),
  };
}

function ledgerUsage(
  ledger: SelectiveSeRankingLedger,
): SelectiveSeRankingLedgerUsage {
  const reserved = ledger.reservations
    .filter((r) => r.status === "reserved")
    .reduce((sum, r) => sum + r.units, 0);
  return {
    monthKey: ledger.monthKey,
    spentUnits: ledger.spentUnits,
    activeReservedUnits: reserved,
    uncertainUnits: ledger.uncertainUnits,
    committedUnits: ledger.spentUnits + reserved + ledger.uncertainUnits,
  };
}

/**
 * Fail-closed parse of a durable selective SE Ranking ledger: a corrupt,
 * unparseable, or month-scoped-mismatched record THROWS instead of being
 * treated as an empty ledger (silently dropping spent, uncertain, or reserved
 * units would be fail-open).
 */
function parseSeRankingLedgerOrFail(
  data: unknown,
  monthKey: string,
): SelectiveSeRankingLedger {
  const parsed = seRankingLedgerSchema.safeParse(data);
  if (!parsed.success || parsed.data.monthKey !== monthKey) {
    throw new Error(
      `SE Ranking selective budget ledger for month=${monthKey} failed validation (corrupt or scope-mismatched record); failing closed instead of resetting to an empty ledger.`,
    );
  }
  return parsed.data;
}

async function readSeRankingLedger(
  organizationId: string,
  accountHash: string,
  monthKey: string,
): Promise<SelectiveSeRankingLedger> {
  const { billingAccountKey } = await resolveSeRankingBillingAccountIdentity({
    accountKey: accountHash,
  });
  const key = seRankingLedgerCacheKey(
    organizationId,
    billingAccountKey,
    monthKey,
  );
  const cas = await loadR2Cas();
  if (!cas) {
    if (isNonTestRuntime()) {
      throw new SeRankingCreditExhaustedError(
        "SE Ranking selective ledger requires durable R2 CAS storage in production; failing closed.",
      );
    }
    return pruneSeRankingLedger(
      seRankingLedgerFallback.get(key) ?? emptySeRankingLedger(monthKey),
    );
  }
  const cached = await cas.getCachedWithEtag(key);
  if (cached.data === null) return emptySeRankingLedger(monthKey);
  return pruneSeRankingLedger(
    parseSeRankingLedgerOrFail(cached.data, monthKey),
  );
}

async function mutateSeRankingLedger<T>(
  organizationId: string,
  accountHash: string,
  monthKey: string,
  mutator: (ledger: SelectiveSeRankingLedger) => {
    ledger: SelectiveSeRankingLedger;
    value: T;
  },
): Promise<T> {
  const { billingAccountKey } = await resolveSeRankingBillingAccountIdentity({
    accountKey: accountHash,
  });
  const key = seRankingLedgerCacheKey(
    organizationId,
    billingAccountKey,
    monthKey,
  );
  const cas = await loadR2Cas();

  if (!cas) {
    if (isNonTestRuntime()) {
      throw new SeRankingCreditExhaustedError(
        "SE Ranking selective ledger requires durable R2 CAS storage in production; failing closed.",
      );
    }
    const current = pruneSeRankingLedger(
      seRankingLedgerFallback.get(key) ?? emptySeRankingLedger(monthKey),
    );
    const { ledger, value } = mutator(current);
    seRankingLedgerFallback.set(key, ledger);
    return value;
  }

  for (let attempt = 0; attempt < SE_RANKING_LEDGER_CAS_ATTEMPTS; attempt++) {
    const cached = await cas.getCachedWithEtag(key);
    const current =
      cached.data === null
        ? emptySeRankingLedger(monthKey)
        : pruneSeRankingLedger(
            parseSeRankingLedgerOrFail(cached.data, monthKey),
          );
    const { ledger, value } = mutator(current);
    ledger.updatedAt = new Date().toISOString();
    const written = await cas.putCachedIfMatch(
      key,
      ledger,
      SE_RANKING_LEDGER_TTL_SECONDS,
      cached.data === null ? null : cached.etag,
    );
    if (written) return value;
  }

  throw new Error(
    "SE Ranking budget ledger is under heavy concurrent contention; retry shortly.",
  );
}

export async function getSelectiveSeRankingLedgerUsage(
  organizationId: string,
  accountHash: string,
  monthKey = getMonthKey(),
): Promise<SelectiveSeRankingLedgerUsage> {
  const ledger = await readSeRankingLedger(
    organizationId,
    accountHash,
    monthKey,
  );
  return ledgerUsage(ledger);
}

/**
 * Reserve worst-case SE Ranking units in the durable R2 CAS monthly ledger.
 * Enforces both per-request and monthly caps against
 * `spentUnits + activeReservedUnits + uncertainUnits`.
 */
export async function reserveSelectiveSeRankingUnits(input: {
  organizationId: string;
  accountHash: string;
  units: number;
  monthlyCap: number;
  requestCap: number;
  ttlMs?: number;
  reservationId?: string;
}): Promise<SelectiveSeRankingReservation> {
  const units = Math.max(0, input.units);
  const reservationId = input.reservationId ?? `selres_${crypto.randomUUID()}`;
  const monthKey = getMonthKey();
  const ttlMs = input.ttlMs ?? SE_RANKING_RESERVATION_TTL_MS;

  await mutateSeRankingLedger(
    input.organizationId,
    input.accountHash,
    monthKey,
    (ledger) => {
      if (units > input.requestCap) {
        throw new Error(
          `SE Ranking export cost (${units} credits) exceeds per-request cap (${input.requestCap}).`,
        );
      }
      const usage = ledgerUsage(ledger);
      if (usage.committedUnits + units > input.monthlyCap) {
        throw new Error(
          `SE Ranking export cost (${units} credits) would exceed remaining monthly budget (${Math.max(0, input.monthlyCap - usage.committedUnits)} of ${input.monthlyCap} credits remaining after ${usage.spentUnits} spent, ${usage.activeReservedUnits} reserved, and ${usage.uncertainUnits} uncertain).`,
        );
      }
      ledger.reservations.push({
        id: reservationId,
        units,
        status: "reserved",
        expiresAtMs: Date.now() + ttlMs,
      });
      return { ledger, value: undefined };
    },
  );

  const settle = async (
    status: "committed" | "uncertain" | "released",
    actualUnits = units,
  ): Promise<void> => {
    await mutateSeRankingLedger(
      input.organizationId,
      input.accountHash,
      monthKey,
      (ledger) => {
        const reservation = ledger.reservations.find(
          (entry) => entry.id === reservationId,
        );
        if (!reservation || reservation.status !== "reserved") {
          return { ledger, value: undefined };
        }
        const settledUnits = Math.max(0, actualUnits);
        reservation.status = status;
        reservation.expiresAtMs =
          Date.now() +
          (status === "uncertain"
            ? SE_RANKING_UNCERTAIN_RETENTION_MS
            : SE_RANKING_SETTLED_RETENTION_MS);
        if (status === "committed") {
          ledger.spentUnits += settledUnits;
        } else if (status === "uncertain") {
          ledger.uncertainUnits += settledUnits;
        }
        return { ledger, value: undefined };
      },
    );
  };

  return {
    reservationId,
    units,
    commit: async (actualUnits?: number) =>
      settle("committed", actualUnits ?? units),
    markUncertain: async () => settle("uncertain", units),
    release: async () => settle("released", 0),
  };
}
