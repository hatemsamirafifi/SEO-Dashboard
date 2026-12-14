import {
  computeKeywordPlannerCloudProjectQuotaKey,
  type KeywordPlannerReservation,
  type KeywordPlannerSpendSummary,
  type KeywordPlannerUsageEvent,
} from "./types";
import {
  RESERVATION_TTL_MS_DEFAULT,
  buildKeywordPlannerCloudLedgerKey,
  emptyLedgerBucket,
  keywordPlannerDayKey,
  keywordPlannerMonthKey,
  mutateLedger,
  pushLedgerEvent,
  type LedgerInFlight,
  type LedgerState,
} from "./ledger-core";
import {
  settleBothLedgers,
  type KeywordPlannerPartialSettlement,
  type SettleResult,
} from "./quota-settlement";

export {
  buildKeywordPlannerCloudLedgerKey,
  buildKeywordPlannerLedgerKey,
} from "./ledger-core";
export type { KeywordPlannerPartialSettlement } from "./quota-settlement";

export type ReserveKeywordPlannerOperationInput = {
  accountHash: string;
  organizationId: string;
  projectId: string | null;
  operationType: string;
  /** API operations (not credits); clamped to [1, 5]. */
  operations: number;
  keywordCount?: number;
  dailyLimit: number;
  monthlyLimit: number;
  rateLimitSpacingMs: number;
  now?: Date;
  /** Optional bounded reservation TTL override (10s..600s), for tests. */
  reservationTtlMs?: number;
  /** Non-secret Cloud project identity (`gcp-project:<sha256-16hex>`). */
  cloudProjectContext?: string;
  /** Auth-context attribution only (never a quota key). */
  authContextHash?: string;
};

export type SettleKeywordPlannerOperationInput = {
  accountHash: string;
  reservationId: string;
  now?: Date;
  summary?: string;
  cloudProjectContext?: string;
};

export type KeywordPlannerSpendLimits = {
  dailyLimit?: number;
  monthlyLimit?: number;
};

function reservedInFlightSum(state: LedgerState): number {
  return Object.values(state.inFlight)
    .filter((entry) => entry.status === "reserved")
    .reduce((sum, entry) => sum + entry.operationsReserved, 0);
}

export async function reserveKeywordPlannerOperation(
  input: ReserveKeywordPlannerOperationInput,
): Promise<KeywordPlannerReservation> {
  const now = input.now ?? new Date();
  const operations = Math.min(5, Math.max(1, Math.round(input.operations)));
  const authContextHash = input.authContextHash ?? "";
  const cloudProjectContext = input.cloudProjectContext ?? "";
  const ttlMs = Math.min(
    600_000,
    Math.max(
      10_000,
      Math.round(input.reservationTtlMs ?? RESERVATION_TTL_MS_DEFAULT),
    ),
  );
  const reservationId = crypto.randomUUID();
  const keywordCount = Math.max(0, Math.round(input.keywordCount ?? 0));

  const reservation = await mutateLedger<KeywordPlannerReservation>({
    accountHash: input.accountHash,
    now,
    mutation: (state) => {
      const dayKey = keywordPlannerDayKey(now);
      const monthKey = keywordPlannerMonthKey(now);
      const daily = state.daily[dayKey] ?? emptyLedgerBucket();
      const monthly = state.monthly[monthKey] ?? emptyLedgerBucket();
      // In-flight reservations count against the same physical limits so N
      // concurrent requests across ALL projects of the org cannot overrun.
      const withThisRequest = reservedInFlightSum(state) + operations;
      if (
        daily.operations + daily.uncertainOperations + withThisRequest >
        input.dailyLimit
      ) {
        return {
          refuse: `Daily operation limit reached (${input.dailyLimit}) for this shared Ads account.`,
        };
      }
      if (
        monthly.operations + monthly.uncertainOperations + withThisRequest >
        input.monthlyLimit
      ) {
        return {
          refuse: `Monthly operation limit reached (${input.monthlyLimit}) for this shared Ads account.`,
        };
      }
      if (
        state.lastDispatchedAt !== null &&
        now.getTime() <
          Date.parse(state.lastDispatchedAt) + input.rateLimitSpacingMs
      ) {
        const waitMs =
          Date.parse(state.lastDispatchedAt) +
          input.rateLimitSpacingMs -
          now.getTime();
        return {
          refuse: `Rate-limit spacing not elapsed; retry in ~${Math.max(0, Math.ceil(waitMs / 1000))}s.`,
        };
      }
      state.daily[dayKey] = daily;
      state.monthly[monthKey] = monthly;
      state.lastDispatchedAt = now.toISOString();
      const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
      state.inFlight[reservationId] = {
        reservationId,
        organizationId: input.organizationId,
        projectId: input.projectId,
        operationType: input.operationType,
        operationsReserved: operations,
        status: "reserved",
        keywordCount,
        reservedAt: now.toISOString(),
        expiresAt,
        authContextHash,
        cloudProjectContext,
      };
      pushLedgerEvent(state, {
        timestamp: now.toISOString(),
        organizationId: input.organizationId,
        projectId: input.projectId,
        operationType: input.operationType,
        status: "reserved",
        operationsReserved: operations,
        operationsCommitted: 0,
        keywordCount,
        summary: "Reserved",
        authContextHash,
        cloudProjectContext,
      });
      return {
        result: {
          reservationId,
          accountHash: input.accountHash,
          organizationId: input.organizationId,
          projectId: input.projectId,
          operationType: input.operationType,
          operationsReserved: operations,
          status: "reserved",
          reservedAt: now.toISOString(),
          expiresAt,
          authContextHash,
          cloudProjectContext,
        },
        state,
      };
    },
  });

  // Cloud-project ledger: RECORD + track the reservation in its own
  // independent namespace. It never refuses: the customer-level ledger is
  // the budget/spacing enforcer, while this ledger only accounts (local,
  // independent) daily/monthly operations attributed to the Cloud project.
  // Storage failure still fails closed with compensation (customer release)
  // so the two ledgers can never disagree about a "held" operation.
  if (cloudProjectContext !== "") {
    const cloudQuotaKey =
      await computeKeywordPlannerCloudProjectQuotaKey(cloudProjectContext);
    try {
      await mutateLedger<void>({
        accountHash: cloudQuotaKey,
        ledgerKey: buildKeywordPlannerCloudLedgerKey(cloudQuotaKey),
        now,
        mutation: (state) => {
          state.lastDispatchedAt = now.toISOString();
          state.inFlight[reservationId] = {
            reservationId,
            organizationId: input.organizationId,
            projectId: input.projectId,
            operationType: input.operationType,
            operationsReserved: operations,
            status: "reserved",
            keywordCount,
            reservedAt: now.toISOString(),
            expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
            authContextHash,
            cloudProjectContext,
          };
          pushLedgerEvent(state, {
            timestamp: now.toISOString(),
            organizationId: input.organizationId,
            projectId: input.projectId,
            operationType: input.operationType,
            status: "reserved",
            operationsReserved: operations,
            operationsCommitted: 0,
            keywordCount,
            summary: "Reserved (cloud project ledger)",
            authContextHash,
            cloudProjectContext,
          });
          return { state, result: undefined };
        },
      });
    } catch (error: unknown) {
      await releaseKeywordPlannerOperation({
        accountHash: input.accountHash,
        reservationId,
        now,
        summary: "Released (cloud project ledger failed; compensated)",
      }).catch(() => undefined);
      throw error;
    }
  }

  return reservation;
}

/** Verified billed outcome: moves reserved operations into daily/monthly spend. */
export async function commitKeywordPlannerOperation(
  input: SettleKeywordPlannerOperationInput,
): Promise<SettleResult> {
  const now = input.now ?? new Date();
  return settleBothLedgers({
    accountHash: input.accountHash,
    reservationId: input.reservationId,
    cloudProjectContext: input.cloudProjectContext,
    now,
    summary: input.summary ?? "Committed",
    action: "commit",
    split: { operationsCommitted: 0, operationsUncertain: 0 },
  });
}

/** Only for VERIFIED non-charge pre-dispatch / deterministic API failures. */
export async function releaseKeywordPlannerOperation(
  input: SettleKeywordPlannerOperationInput,
): Promise<SettleResult> {
  const now = input.now ?? new Date();
  return settleBothLedgers({
    accountHash: input.accountHash,
    reservationId: input.reservationId,
    cloudProjectContext: input.cloudProjectContext,
    now,
    summary: input.summary ?? "Released (verified non-charge)",
    action: "release",
    split: { operationsCommitted: 0, operationsUncertain: 0 },
  });
}

/** Timeout / network / 5xx: holds the worst-case operation count. */
export async function markKeywordPlannerOperationUncertain(
  input: SettleKeywordPlannerOperationInput,
): Promise<SettleResult> {
  const now = input.now ?? new Date();
  return settleBothLedgers({
    accountHash: input.accountHash,
    reservationId: input.reservationId,
    cloudProjectContext: input.cloudProjectContext,
    now,
    summary: input.summary ?? "Uncertain (ambiguous upstream outcome)",
    action: "uncertain",
    split: { operationsCommitted: 0, operationsUncertain: 0 },
  });
}

/**
 * Partial multi-chunk settlement: splits `operationsReserved` cleanly into
 * `{ committed, uncertain, released }` (summing to the reserved count) and
 * applies the same split to BOTH the customer and cloud project ledgers.
 */
export async function settleKeywordPlannerOperationPartial(input: {
  accountHash: string;
  reservationId: string;
  cloudProjectContext?: string;
  operationsCommitted: number;
  operationsUncertain: number;
  now?: Date;
  summary?: string;
}): Promise<SettleResult> {
  const now = input.now ?? new Date();
  return settleBothLedgers({
    accountHash: input.accountHash,
    reservationId: input.reservationId,
    cloudProjectContext: input.cloudProjectContext ?? "",
    now,
    summary: input.summary ?? "Partially settled (multi-chunk execution)",
    action: "partial",
    split: {
      operationsCommitted: input.operationsCommitted,
      operationsUncertain: input.operationsUncertain,
    },
  });
}

async function readSpendSummary(input: {
  identity: string;
  ledgerKey?: string;
  now: Date;
  limits?: KeywordPlannerSpendLimits;
}): Promise<KeywordPlannerSpendSummary> {
  return mutateLedger<KeywordPlannerSpendSummary>({
    accountHash: input.identity,
    ledgerKey: input.ledgerKey,
    now: input.now,
    mutation: (state) => {
      const dayKey = keywordPlannerDayKey(input.now);
      const monthKey = keywordPlannerMonthKey(input.now);
      const daily = state.daily[dayKey] ?? emptyLedgerBucket();
      const monthly = state.monthly[monthKey] ?? emptyLedgerBucket();
      const reserved = reservedInFlightSum(state);
      const remaining = (
        bucket: { operations: number; uncertainOperations: number },
        limit?: number,
      ) =>
        limit === undefined
          ? null
          : Math.max(
              0,
              limit -
                (bucket.operations + bucket.uncertainOperations + reserved),
            );
      return {
        result: {
          accountHash: input.identity,
          dayKey,
          monthKey,
          dailyUsed: daily.operations,
          dailyUncertain: daily.uncertainOperations,
          dailyReserved: reserved,
          dailyRemaining: remaining(daily, input.limits?.dailyLimit),
          monthlyUsed: monthly.operations,
          monthlyUncertain: monthly.uncertainOperations,
          monthlyReserved: reserved,
          monthlyRemaining: remaining(monthly, input.limits?.monthlyLimit),
          lastDispatchedAt: state.lastDispatchedAt,
          updatedAt: state.updatedAt,
        },
        state,
      };
    },
  });
}

export async function getKeywordPlannerSpendSummary(
  accountHash: string,
  now?: Date,
  limits?: KeywordPlannerSpendLimits,
): Promise<KeywordPlannerSpendSummary> {
  return readSpendSummary({
    identity: accountHash,
    now: now ?? new Date(),
    limits,
  });
}

/**
 * Local, independent Cloud-project spend summary: `accountHash` carries the
 * `cloudProjectQuotaKey`, buckets only count THIS provider's operations.
 */
export async function getKeywordPlannerCloudProjectSpendSummary(
  cloudProjectContext: string,
  now?: Date,
  limits?: KeywordPlannerSpendLimits,
): Promise<KeywordPlannerSpendSummary> {
  const cloudQuotaKey =
    await computeKeywordPlannerCloudProjectQuotaKey(cloudProjectContext);
  return readSpendSummary({
    identity: cloudQuotaKey,
    ledgerKey: buildKeywordPlannerCloudLedgerKey(cloudQuotaKey),
    now: now ?? new Date(),
    limits,
  });
}

export async function listKeywordPlannerUsageEvents(
  accountHash: string,
  limit = 50,
  now?: Date,
): Promise<KeywordPlannerUsageEvent[]> {
  const bounded = Math.max(1, Math.min(Math.round(limit), 100));
  return mutateLedger<KeywordPlannerUsageEvent[]>({
    accountHash,
    now: now ?? new Date(),
    mutation: (state) => ({ result: state.events.slice(0, bounded), state }),
  });
}

export async function listKeywordPlannerCloudProjectUsageEvents(
  cloudProjectContext: string,
  limit = 50,
  now?: Date,
): Promise<KeywordPlannerUsageEvent[]> {
  const bounded = Math.max(1, Math.min(Math.round(limit), 100));
  const cloudQuotaKey =
    await computeKeywordPlannerCloudProjectQuotaKey(cloudProjectContext);
  return mutateLedger<KeywordPlannerUsageEvent[]>({
    accountHash: cloudQuotaKey,
    ledgerKey: buildKeywordPlannerCloudLedgerKey(cloudQuotaKey),
    now: now ?? new Date(),
    mutation: (state) => ({ result: state.events.slice(0, bounded), state }),
  });
}

export type { LedgerInFlight };
