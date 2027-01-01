/**
 * Durable cross-month & legacy-shadow exposure computation for the SE Ranking
 * credit ledger (Phase 4F + Phase 5C legacy 32-char SHA-256 continuity).
 */
import { z } from "zod";
import {
  legacyTruncatedSha256Key,
  resolveSeRankingBillingAccountIdentity,
} from "./account-identity";
import {
  computeAggregateBaselineMonthlyExposure,
  deriveAggregateBaselinePolicy,
  describeAggregateBaselineProtectiveBlock,
} from "./aggregate-balance-baseline-policy";
import { readAggregateBalanceBaselineWithStorage } from "./aggregate-balance-baseline-store";
import { readBillingAccountState } from "./billing-account-state";
import type { BillingReconciliationStorage } from "./billing-reconciliation";
import { evaluateSubscriptionExpiration } from "./entitlement";
import {
  SeRankingCreditExhaustedError,
  SeRankingLocalBudgetError,
} from "./errors";
import {
  durableCreditLedgerMonthKey,
  durableLedgerUsage,
  failClosedLedgerError,
  monthKeySchema,
  previousMonthKeyOf,
  readDurableCreditLedgerRecord,
  resolveDurableCreditLedgerStorage,
  type DurableCreditLedgerRecord,
} from "./durable-credit-ledger-schema";

function unresolvedUnitsOf(
  record: DurableCreditLedgerRecord | null,
  seenReservationIds?: Set<string>,
): number {
  if (record === null) return 0;
  let total = 0;
  for (const r of record.reservations) {
    if (seenReservationIds?.has(r.reservationId)) continue;
    seenReservationIds?.add(r.reservationId);
    if (r.status === "dispatched" || r.status === "uncertain") {
      total += r.estimatedUnits;
    }
  }
  return total;
}

export async function computePriorMonthsUnresolvedUnits(input: {
  organizationId: string;
  canonicalAccountKey: string;
  credentialFingerprint?: string | null;
  currentMonthKey: string;
  prevMonthKey: string;
  storage: BillingReconciliationStorage;
  now: Date;
}): Promise<number> {
  const keysToCheck = [
    input.canonicalAccountKey,
    ...new Set(
      [
        legacyTruncatedSha256Key(input.canonicalAccountKey),
        legacyTruncatedSha256Key(input.credentialFingerprint),
      ].filter(
        (k): k is string => k !== null && k !== input.canonicalAccountKey,
      ),
    ),
  ];

  const seenReservationIds = new Set<string>();
  let total = 0;

  for (const acctKey of keysToCheck) {
    let accountState: Awaited<ReturnType<typeof readBillingAccountState>>;
    try {
      accountState = await readBillingAccountState({
        organizationId: input.organizationId,
        billingAccountKey: acctKey,
        storage: input.storage,
        now: input.now,
      });
    } catch (err) {
      throw failClosedLedgerError("read of durable billing account state", err);
    }
    const monthCandidates = new Set<string>([input.prevMonthKey]);
    if (accountState !== null) {
      for (const m of Object.keys(accountState.unresolvedUnitsByMonth)) {
        if (m !== input.currentMonthKey) monthCandidates.add(m);
      }
    }
    for (const month of monthCandidates) {
      const rec = await readDurableCreditLedgerRecord({
        organizationId: input.organizationId,
        accountKey: acctKey,
        monthKey: month,
        storage: input.storage,
        now: input.now,
      });
      const recordedFloor = accountState?.unresolvedUnitsByMonth[month] ?? 0;
      total +=
        rec !== null
          ? unresolvedUnitsOf(rec, seenReservationIds)
          : recordedFloor;
    }
  }
  return total;
}

export async function readLegacyShadowCurrentMonthExposure(input: {
  organizationId: string;
  canonicalAccountKey: string;
  credentialFingerprint?: string | null;
  monthKey: string;
  storage: BillingReconciliationStorage;
  now: Date;
  seenReservationIds?: Set<string>;
}): Promise<{ unresolvedUnits: number; committedUnitsFloor: number }> {
  const legacyKeys = [
    ...new Set(
      [
        legacyTruncatedSha256Key(input.canonicalAccountKey),
        legacyTruncatedSha256Key(input.credentialFingerprint),
      ].filter(
        (k): k is string => k !== null && k !== input.canonicalAccountKey,
      ),
    ),
  ];
  let unresolvedUnits = 0;
  let committedUnitsFloor = 0;
  for (const legacyKey of legacyKeys) {
    const rec = await readDurableCreditLedgerRecord({
      organizationId: input.organizationId,
      accountKey: legacyKey,
      monthKey: input.monthKey,
      storage: input.storage,
      now: input.now,
    });
    if (rec !== null) {
      const usage = durableLedgerUsage(rec);
      committedUnitsFloor = Math.max(committedUnitsFloor, usage.committedUnits);
      unresolvedUnits += unresolvedUnitsOf(rec, input.seenReservationIds);
    }
    const state = await readBillingAccountState({
      organizationId: input.organizationId,
      billingAccountKey: legacyKey,
      storage: input.storage,
      now: input.now,
    });
    if (state !== null) {
      committedUnitsFloor = Math.max(
        committedUnitsFloor,
        state.committedSpendByMonth[input.monthKey] ?? 0,
      );
      if (rec === null) {
        unresolvedUnits += state.unresolvedUnitsByMonth[input.monthKey] ?? 0;
      }
    }
  }
  return { unresolvedUnits, committedUnitsFloor };
}

/**
 * Sum the unresolved holds whose reservation ids are already covered by an
 * aggregate balance baseline. These units are already inside the provider's
 * `units_left`, so callers must not subtract them a second time. Only
 * `reserved`, `dispatched`, and `uncertain` rows count as unresolved.
 */
export async function getBaselineCoveredPendingUnits(input: {
  organizationId: string;
  canonicalAccountKey: string;
  credentialFingerprint?: string | null;
  monthKey: string;
  coveredReservationIds: readonly string[];
  maxCoveredUnits: number;
  storage: BillingReconciliationStorage;
  now: Date;
}): Promise<number> {
  const covered = new Set(input.coveredReservationIds);
  if (covered.size === 0 || input.maxCoveredUnits <= 0) return 0;
  const keys = [
    input.canonicalAccountKey,
    ...new Set(
      [
        legacyTruncatedSha256Key(input.canonicalAccountKey),
        legacyTruncatedSha256Key(input.credentialFingerprint),
      ].filter(
        (k): k is string => k !== null && k !== input.canonicalAccountKey,
      ),
    ),
  ];
  let total = 0;
  for (const key of keys) {
    const record = await readDurableCreditLedgerRecord({
      organizationId: input.organizationId,
      accountKey: key,
      monthKey: input.monthKey,
      storage: input.storage,
      now: input.now,
    });
    if (record === null) continue;
    for (const reservation of record.reservations) {
      if (!covered.has(reservation.reservationId)) continue;
      if (
        reservation.status === "reserved" ||
        reservation.status === "dispatched" ||
        reservation.status === "uncertain"
      ) {
        total += reservation.estimatedUnits;
      }
    }
  }
  return Math.min(total, input.maxCoveredUnits);
}

export type DurableCreditLedgerExposure = {
  monthKey: string;
  prevMonthKey: string;
  activeReservedUnits: number;
  dispatchedUnits: number;
  uncertainUnits: number;
  committedUnits: number;
  unreconciledCommittedReservationUnits: number[];
  prevMonthUnresolvedUnits: number;
  legacyShadowUnresolvedUnits: number;
  totalExposureUnits: number;
};

/** Summarize current-month, prior-month, and legacy-shadow durable exposure. */
export async function getDurableCreditLedgerExposure(input: {
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  credentialFingerprint?: string;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
}): Promise<DurableCreditLedgerExposure> {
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
  const prevMonthKey = previousMonthKeyOf(monthKey);

  const current = await readDurableCreditLedgerRecord({
    organizationId,
    accountKey: canonicalAccountKey,
    monthKey,
    storage,
    now,
  });
  const usage =
    current === null
      ? {
          activeReservedUnits: 0,
          dispatchedUnits: 0,
          uncertainUnits: 0,
          committedUnits: 0,
          unreconciledCommittedReservationUnits: [],
        }
      : durableLedgerUsage(current);
  const seenIds = new Set(
    current?.reservations.map((r) => r.reservationId) ?? [],
  );
  const legacyCurrent = await readLegacyShadowCurrentMonthExposure({
    organizationId,
    canonicalAccountKey,
    credentialFingerprint: identity.credentialFingerprint,
    monthKey,
    storage,
    now,
    seenReservationIds: seenIds,
  });
  const prevMonthUnresolvedUnits = await computePriorMonthsUnresolvedUnits({
    organizationId,
    canonicalAccountKey,
    credentialFingerprint: identity.credentialFingerprint,
    currentMonthKey: monthKey,
    prevMonthKey,
    storage,
    now,
  });
  const committedUnits = Math.max(
    usage.committedUnits,
    legacyCurrent.committedUnitsFloor,
  );
  return {
    monthKey,
    prevMonthKey,
    activeReservedUnits: usage.activeReservedUnits,
    dispatchedUnits: usage.dispatchedUnits,
    uncertainUnits: usage.uncertainUnits,
    committedUnits,
    unreconciledCommittedReservationUnits:
      usage.unreconciledCommittedReservationUnits,
    prevMonthUnresolvedUnits,
    legacyShadowUnresolvedUnits: legacyCurrent.unresolvedUnits,
    totalExposureUnits:
      committedUnits +
      usage.activeReservedUnits +
      usage.dispatchedUnits +
      usage.uncertainUnits +
      legacyCurrent.unresolvedUnits +
      prevMonthUnresolvedUnits,
  };
}

/**
 * Enforce baseline protective block, trial expiration, and additive monthly-cap
 * floor inside the durable ledger's ETag-CAS loop.
 */
export async function resolveCasAggregateBaselineCapFloor(input: {
  organizationId: string;
  canonicalAccountKey: string;
  credentialFingerprint: string | null;
  monthKey: string;
  committedFloor: number;
  pendingUnits: number;
  storage: BillingReconciliationStorage;
  now: Date;
}): Promise<number | null> {
  const baseline = await readAggregateBalanceBaselineWithStorage({
    organizationId: input.organizationId,
    accountKey: input.canonicalAccountKey,
    monthKey: input.monthKey,
    storage: input.storage,
  });
  if (baseline === null) return null;
  if (deriveAggregateBaselinePolicy(baseline).protectiveBlockRetained) {
    throw new SeRankingLocalBudgetError(
      describeAggregateBaselineProtectiveBlock(baseline),
    );
  }
  if (baseline.subscriptionExpiresAt !== undefined) {
    const expCheck = evaluateSubscriptionExpiration(
      baseline.subscriptionExpiresAt,
      input.now,
    );
    if (expCheck.expired) {
      throw new SeRankingCreditExhaustedError(
        `SE Ranking aggregate baseline subscription expired: ${expCheck.reason ?? "subscription expiration reached"}.`,
      );
    }
  }
  const coveredPending = await getBaselineCoveredPendingUnits({
    organizationId: input.organizationId,
    canonicalAccountKey: input.canonicalAccountKey,
    credentialFingerprint: input.credentialFingerprint,
    monthKey: input.monthKey,
    coveredReservationIds: baseline.baselineCoveredUncertainReservationIds,
    maxCoveredUnits: baseline.baselineCoveredUncertainUnits,
    storage: input.storage,
    now: input.now,
  });
  return computeAggregateBaselineMonthlyExposure({
    baseline,
    effectiveCommittedUnits: input.committedFloor,
    effectivePendingUnits: input.pendingUnits,
    baselineCoveredPendingUnits: coveredPending,
  }).monthlyCapCommittedSpend;
}
