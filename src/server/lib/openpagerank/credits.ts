/**
 * Atomic ETag-CAS quota reservation, free-only enforcement, and rate-limit
 * accounting for Open Page Rank (uses R2 prefix `opr:quota:v1:`, never D1
 * migrations or SE Ranking billing keys).
 */
import {
  OPEN_PAGE_RANK_FREE_MONTHLY_DOMAINS,
  OPEN_PAGE_RANK_FREE_RPM,
  OPEN_PAGE_RANK_MAX_BULK_DOMAINS,
  OpenPageRankError,
  type OpenPageRankPlanTier,
} from "./types";
import {
  CAS_ATTEMPTS,
  OPR_QUOTA_TTL_SECONDS,
  currentMonthKey,
  emptyLedger,
  oprQuotaLedgerKey,
  parseLedger,
  resolveStorage,
  sumReservedUnits,
  type OpenPageRankCasStorage,
  type OpenPageRankQuotaLedger,
} from "./credits-ledger";

export {
  createInMemoryOpenPageRankStorage,
  fingerprintOpenPageRankKey,
  getOpenPageRankQuotaSummary,
  normalizePlanTier,
} from "./credits-ledger";
export { oprQuotaLedgerKey };
export type { OpenPageRankCasStorage, OpenPageRankQuotaLedger };

export type OpenPageRankQuotaReservation = {
  reservationId: string;
  estimatedUnits: number;
  monthKey: string;
  commit: (
    actualUnits?: number,
    providerRemaining?: number | null,
  ) => Promise<void>;
  markDegraded: (reason: string) => Promise<void>;
  release: () => Promise<void>;
};

export async function reserveOpenPageRankQuota(input: {
  organizationId: string;
  accountFingerprint: string;
  estimatedUnits: number;
  monthlyBudget: number;
  maxDomainsPerOperation: number;
  allowPaidPlans: boolean;
  providerTier?: OpenPageRankPlanTier;
  providerDomainsRemaining?: number | null;
  providerDomainsUsed?: number | null;
  requestsPerMinute?: number;
  storage?: OpenPageRankCasStorage;
  now?: Date;
}): Promise<OpenPageRankQuotaReservation> {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const monthKey = currentMonthKey(now);
  const storage = resolveStorage(input.storage);
  const key = oprQuotaLedgerKey(
    input.organizationId,
    input.accountFingerprint,
    monthKey,
  );

  if (
    !input.allowPaidPlans &&
    input.providerTier &&
    input.providerTier !== "free" &&
    input.providerTier !== "unknown"
  ) {
    throw new OpenPageRankError(
      "PAID_PLAN_BLOCKED",
      `Open Page Rank tier '${input.providerTier}' is blocked under OpenSEO's free-only default policy.`,
    );
  }
  if (
    input.estimatedUnits >
    Math.min(OPEN_PAGE_RANK_MAX_BULK_DOMAINS, input.maxDomainsPerOperation)
  ) {
    throw new OpenPageRankError(
      "QUOTA_EXHAUSTED",
      `Requested ${input.estimatedUnits} unique domains exceeds max domains per operation (${Math.min(OPEN_PAGE_RANK_MAX_BULK_DOMAINS, input.maxDomainsPerOperation)}).`,
    );
  }

  const rpmLimit = Math.max(
    1,
    input.requestsPerMinute ?? OPEN_PAGE_RANK_FREE_RPM,
  );
  const reservationId = `opr_res_${crypto.randomUUID().slice(0, 12)}`;

  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const cached = await storage.getCachedWithEtag(key);
    const current =
      cached.data === null
        ? emptyLedger(
            input.organizationId,
            input.accountFingerprint,
            monthKey,
            now,
          )
        : parseLedger(
            cached.data,
            input.organizationId,
            input.accountFingerprint,
            monthKey,
          );

    if (current.blockedUntilMs !== null && current.blockedUntilMs > nowMs) {
      const waitSec = Math.ceil((current.blockedUntilMs - nowMs) / 1000);
      throw new OpenPageRankError(
        "RATE_LIMITED",
        `Open Page Rank cooldown active; retry after ${waitSec}s.`,
        { httpStatus: 429, retryAfterSeconds: waitSec },
      );
    }

    const recentWindow = current.recentRequestTimestampsMs.filter(
      (t) => nowMs - t < 60_000,
    );
    if (recentWindow.length >= rpmLimit) {
      throw new OpenPageRankError(
        "RATE_LIMITED",
        `Open Page Rank account rate limit reached (${recentWindow.length}/${rpmLimit} requests in the last 60s).`,
        { httpStatus: 429, retryAfterSeconds: 60 },
      );
    }

    const reservedUnits = sumReservedUnits(current);
    const providerUsed =
      input.providerDomainsUsed ?? current.lastProviderUsed ?? 0;
    const confirmedUsed = Math.max(
      current.committedUnits + current.degradedUnits,
      providerUsed,
    );
    const effectiveUsed = confirmedUsed + reservedUnits;
    if (effectiveUsed + input.estimatedUnits > input.monthlyBudget) {
      throw new OpenPageRankError(
        "QUOTA_EXHAUSTED",
        `Open Page Rank monthly domain budget exceeded (used=${effectiveUsed}, requested=${input.estimatedUnits}, budget=${input.monthlyBudget}).`,
      );
    }

    const baseRemaining =
      input.providerDomainsRemaining ??
      current.lastProviderRemaining ??
      Math.max(0, OPEN_PAGE_RANK_FREE_MONTHLY_DOMAINS - confirmedUsed);
    const effectiveRemaining = Math.max(0, baseRemaining - reservedUnits);
    if (input.estimatedUnits > effectiveRemaining) {
      throw new OpenPageRankError(
        "QUOTA_EXHAUSTED",
        `Open Page Rank remaining account domains insufficient (remaining=${effectiveRemaining}, requested=${input.estimatedUnits}).`,
      );
    }

    const next: OpenPageRankQuotaLedger = {
      ...current,
      lastProviderUsed: input.providerDomainsUsed ?? current.lastProviderUsed,
      lastProviderRemaining:
        input.providerDomainsRemaining ?? current.lastProviderRemaining,
      lastProviderTier: input.providerTier ?? current.lastProviderTier,
      recentRequestTimestampsMs: [...recentWindow, nowMs],
      reservations: [
        ...current.reservations,
        {
          reservationId,
          estimatedUnits: input.estimatedUnits,
          status: "reserved",
          createdAt: now.toISOString(),
          reason: null,
        },
      ],
      updatedAt: now.toISOString(),
    };

    const written = await storage.putCachedIfMatch(
      key,
      next,
      OPR_QUOTA_TTL_SECONDS,
      cached.data === null ? null : cached.etag,
    );
    if (written) {
      const transition = async (
        targetStatus: "committed" | "degraded" | "released",
        actualUnits?: number,
        providerRemaining?: number | null,
        reason?: string,
      ) => {
        for (let tAttempt = 0; tAttempt < CAS_ATTEMPTS; tAttempt++) {
          const cur = await storage.getCachedWithEtag(key);
          if (cur.data === null) return;
          const ledger = parseLedger(
            cur.data,
            input.organizationId,
            input.accountFingerprint,
            monthKey,
          );
          const idx = ledger.reservations.findIndex(
            (r) => r.reservationId === reservationId,
          );
          if (idx === -1 || ledger.reservations[idx].status !== "reserved")
            return;
          const entry = ledger.reservations[idx];
          const delta = actualUnits ?? entry.estimatedUnits;
          const updatedReservations = [...ledger.reservations];
          updatedReservations[idx] = {
            ...entry,
            status: targetStatus,
            reason: reason ?? null,
          };
          const updated: OpenPageRankQuotaLedger = {
            ...ledger,
            committedUnits:
              targetStatus === "committed"
                ? ledger.committedUnits + delta
                : ledger.committedUnits,
            degradedUnits:
              targetStatus === "degraded"
                ? ledger.degradedUnits + delta
                : ledger.degradedUnits,
            lastProviderRemaining:
              providerRemaining !== undefined
                ? providerRemaining
                : ledger.lastProviderRemaining,
            reservations: updatedReservations,
            updatedAt: new Date().toISOString(),
          };
          if (
            await storage.putCachedIfMatch(
              key,
              updated,
              OPR_QUOTA_TTL_SECONDS,
              cur.etag,
            )
          )
            return;
        }
      };

      return {
        reservationId,
        estimatedUnits: input.estimatedUnits,
        monthKey,
        commit: (actualUnits, providerRemaining) =>
          transition("committed", actualUnits, providerRemaining),
        markDegraded: (reason) =>
          transition("degraded", undefined, undefined, reason),
        release: () => transition("released"),
      };
    }
  }

  throw new OpenPageRankError(
    "DEGRADED_METERING",
    "Open Page Rank quota ledger is under concurrent contention; retry shortly.",
  );
}

export async function recordOpenPageRankCooldown(input: {
  organizationId: string;
  accountFingerprint: string;
  retryAfterSeconds: number;
  storage?: OpenPageRankCasStorage;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  const monthKey = currentMonthKey(now);
  const storage = resolveStorage(input.storage);
  const key = oprQuotaLedgerKey(
    input.organizationId,
    input.accountFingerprint,
    monthKey,
  );
  const untilMs = now.getTime() + Math.max(1, input.retryAfterSeconds) * 1000;
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const cached = await storage.getCachedWithEtag(key);
    const current =
      cached.data === null
        ? emptyLedger(
            input.organizationId,
            input.accountFingerprint,
            monthKey,
            now,
          )
        : parseLedger(
            cached.data,
            input.organizationId,
            input.accountFingerprint,
            monthKey,
          );
    const next: OpenPageRankQuotaLedger = {
      ...current,
      blockedUntilMs: Math.max(current.blockedUntilMs ?? 0, untilMs),
      updatedAt: now.toISOString(),
    };
    if (
      await storage.putCachedIfMatch(
        key,
        next,
        OPR_QUOTA_TTL_SECONDS,
        cached.data === null ? null : cached.etag,
      )
    ) {
      return;
    }
  }
}
