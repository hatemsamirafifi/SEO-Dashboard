/**
 * Durable account-level SE Ranking rollover state index (Phase 4F).
 *
 * Monthly reconciliation and credit-ledger objects remain partitioned by
 * `YYYY-MM` with a 40-day R2 soft TTL. Relying solely on `M` and `M-1` lets
 * unresolved exposure or protective blocks vanish after `> 1` month rollover
 * (e.g. `2026-10 -> 2026-12` or `2026-12 -> 2027-02`).
 *
 * This module maintains a long-lived (`365d` TTL) account-level index at
 * `seranking:billing-account-state:v1:org=<org>:acct=<billingAccountKey>` via
 * the exact same `BillingReconciliationStorage` ETag-CAS seam, tracking:
 * - months with active protective blocks + conservative block snapshots
 * - months with unresolved (`dispatched` / `uncertain`) credit holds + unit floors
 * - known linked credential fingerprints sharing this billing account
 */
import { z } from "zod";
import { NON_EXPIRING_BILLING_TTL_SECONDS } from "@/server/lib/billing-protection-persistence";
import { SeRankingCreditExhaustedError } from "./errors";

export const BILLING_ACCOUNT_STATE_TTL_SECONDS = 5 * 365 * 24 * 60 * 60;
const BILLING_ACCOUNT_STATE_REFRESH_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const BILLING_ACCOUNT_STATE_CAS_ATTEMPTS = 6;

function resolveAccountStateTtlSeconds(
  state: SeRankingBillingAccountState,
): number {
  const hasActiveProtection =
    Object.keys(state.blockedMonths).length > 0 ||
    Object.keys(state.unresolvedUnitsByMonth).length > 0;
  return hasActiveProtection
    ? NON_EXPIRING_BILLING_TTL_SECONDS
    : BILLING_ACCOUNT_STATE_TTL_SECONDS;
}

export type BillingStorageLike = {
  getCachedWithEtag: (
    key: string,
  ) => Promise<{ data: unknown; etag: string | null }>;
  putCachedIfMatch: <T>(
    key: string,
    data: T,
    ttlSeconds: number,
    expectedEtag: string | null,
  ) => Promise<boolean>;
};

const blockedMonthSnapshotSchema = z.object({
  committedLocalSpend: z.number().int().min(0),
  protectiveBlockReason: z.string().min(1),
  protectiveBlockedAt: z.string().min(1),
});

const billingAccountStateSchema = z.object({
  version: z.literal(1),
  organizationId: z.string().min(1),
  billingAccountKey: z.string().min(1),
  blockedMonths: z.record(z.string(), blockedMonthSnapshotSchema),
  unresolvedUnitsByMonth: z.record(z.string(), z.number().int().min(0)),
  committedSpendByMonth: z.record(z.string(), z.number().int().min(0)),
  knownCredentialFingerprints: z.array(z.string().min(1)),
  updatedAt: z.string().min(1),
});

export type SeRankingBillingAccountState = z.infer<
  typeof billingAccountStateSchema
>;

export function billingAccountStateCacheKey(
  organizationId: string,
  billingAccountKey: string,
): string {
  return `seranking:billing-account-state:v1:org=${organizationId}:acct=${billingAccountKey}`;
}

function emptyBillingAccountState(
  organizationId: string,
  billingAccountKey: string,
  now: Date,
): SeRankingBillingAccountState {
  return {
    version: 1,
    organizationId,
    billingAccountKey,
    blockedMonths: {},
    unresolvedUnitsByMonth: {},
    committedSpendByMonth: {},
    knownCredentialFingerprints: [],
    updatedAt: now.toISOString(),
  };
}

function parseBillingAccountState(
  raw: unknown,
  organizationId: string,
  billingAccountKey: string,
): SeRankingBillingAccountState {
  const parsed = billingAccountStateSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.organizationId !== organizationId ||
    parsed.data.billingAccountKey !== billingAccountKey
  ) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking durable billing account state for org=${organizationId} acct=${billingAccountKey} failed validation (corrupt or scope-mismatched); failing closed.`,
    );
  }
  return parsed.data;
}

export async function readBillingAccountState(input: {
  organizationId: string;
  billingAccountKey: string;
  storage: BillingStorageLike;
  now?: Date;
}): Promise<SeRankingBillingAccountState | null> {
  const key = billingAccountStateCacheKey(
    input.organizationId,
    input.billingAccountKey,
  );
  const cached = await input.storage.getCachedWithEtag(key);
  if (cached.data === null) return null;
  const parsed = parseBillingAccountState(
    cached.data,
    input.organizationId,
    input.billingAccountKey,
  );
  const hasActiveProtection =
    Object.keys(parsed.blockedMonths).length > 0 ||
    Object.keys(parsed.unresolvedUnitsByMonth).length > 0;
  if (hasActiveProtection && input.now) {
    const updatedMs = Date.parse(parsed.updatedAt);
    const nowMs = input.now.getTime();
    if (
      !Number.isNaN(updatedMs) &&
      nowMs - updatedMs >= BILLING_ACCOUNT_STATE_REFRESH_AGE_MS
    ) {
      const refreshed: SeRankingBillingAccountState = {
        ...parsed,
        updatedAt: input.now.toISOString(),
      };
      await input.storage.putCachedIfMatch(
        key,
        refreshed,
        resolveAccountStateTtlSeconds(refreshed),
        cached.etag,
      );
      return refreshed;
    }
  }
  return parsed;
}

async function mutateBillingAccountState(input: {
  organizationId: string;
  billingAccountKey: string;
  storage: BillingStorageLike;
  now: Date;
  updater: (state: SeRankingBillingAccountState) => void;
}): Promise<void> {
  const key = billingAccountStateCacheKey(
    input.organizationId,
    input.billingAccountKey,
  );
  for (
    let attempt = 0;
    attempt < BILLING_ACCOUNT_STATE_CAS_ATTEMPTS;
    attempt++
  ) {
    const cached = await input.storage.getCachedWithEtag(key);
    const current =
      cached.data === null
        ? emptyBillingAccountState(
            input.organizationId,
            input.billingAccountKey,
            input.now,
          )
        : parseBillingAccountState(
            cached.data,
            input.organizationId,
            input.billingAccountKey,
          );
    const next: SeRankingBillingAccountState = {
      ...current,
      blockedMonths: { ...current.blockedMonths },
      unresolvedUnitsByMonth: { ...current.unresolvedUnitsByMonth },
      committedSpendByMonth: { ...current.committedSpendByMonth },
      knownCredentialFingerprints: [...current.knownCredentialFingerprints],
      updatedAt: input.now.toISOString(),
    };
    input.updater(next);
    const written = await input.storage.putCachedIfMatch(
      key,
      next,
      resolveAccountStateTtlSeconds(next),
      cached.data === null ? null : cached.etag,
    );
    if (written) return;
  }
  throw new Error(
    "SE Ranking billing account state is under heavy concurrent contention; retry shortly.",
  );
}

export async function syncReconciliationToAccountState(input: {
  organizationId: string;
  billingAccountKey: string;
  monthKey: string;
  committedLocalSpend: number;
  protectiveBlockReason: string | null;
  protectiveBlockedAt: string | null;
  credentialFingerprint?: string | null;
  storage: BillingStorageLike;
  now: Date;
}): Promise<void> {
  await mutateBillingAccountState({
    organizationId: input.organizationId,
    billingAccountKey: input.billingAccountKey,
    storage: input.storage,
    now: input.now,
    updater: (state) => {
      state.committedSpendByMonth[input.monthKey] = Math.max(
        state.committedSpendByMonth[input.monthKey] ?? 0,
        input.committedLocalSpend,
      );
      if (input.protectiveBlockReason !== null) {
        state.blockedMonths[input.monthKey] = {
          committedLocalSpend: input.committedLocalSpend,
          protectiveBlockReason: input.protectiveBlockReason,
          protectiveBlockedAt:
            input.protectiveBlockedAt ?? input.now.toISOString(),
        };
      } else {
        delete state.blockedMonths[input.monthKey];
      }
      if (
        input.credentialFingerprint &&
        !state.knownCredentialFingerprints.includes(input.credentialFingerprint)
      ) {
        state.knownCredentialFingerprints.push(input.credentialFingerprint);
      }
    },
  });
}

export async function syncLedgerUnresolvedToAccountState(input: {
  organizationId: string;
  billingAccountKey: string;
  monthKey: string;
  unresolvedUnits: number;
  storage: BillingStorageLike;
  now: Date;
}): Promise<void> {
  const existing = await readBillingAccountState({
    organizationId: input.organizationId,
    billingAccountKey: input.billingAccountKey,
    storage: input.storage,
    now: input.now,
  });
  if (
    existing !== null &&
    ((input.unresolvedUnits > 0 &&
      existing.unresolvedUnitsByMonth[input.monthKey] ===
        input.unresolvedUnits) ||
      (input.unresolvedUnits <= 0 &&
        existing.unresolvedUnitsByMonth[input.monthKey] === undefined))
  ) {
    return;
  }
  await mutateBillingAccountState({
    organizationId: input.organizationId,
    billingAccountKey: input.billingAccountKey,
    storage: input.storage,
    now: input.now,
    updater: (state) => {
      if (input.unresolvedUnits > 0) {
        state.unresolvedUnitsByMonth[input.monthKey] = input.unresolvedUnits;
      } else {
        delete state.unresolvedUnitsByMonth[input.monthKey];
      }
    },
  });
}
