/**
 * Durable ETag-CAS persistence for the conservative SE Ranking aggregate
 * balance baseline. Reads fail closed on schema drift or scope mismatch and
 * writes are idempotent on a deterministic baseline reconciliation event id.
 */
import { NON_EXPIRING_BILLING_TTL_SECONDS } from "@/server/lib/billing-protection-persistence";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import {
  AGGREGATE_BALANCE_BASELINE_CAS_ATTEMPTS,
  aggregateBalanceBaselineSchema,
  aggregateBalanceObservationSchema,
  aggregateBaselineReconciliationEventId,
  storedAggregateBalanceBaselineSchema,
  type AggregateBalanceBaseline,
  type AggregateBalanceObservation,
  type StoredAggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import {
  evaluateAggregateBaselineDrift,
  type AggregateBaselineDriftCheck,
} from "./aggregate-balance-baseline-policy";
import {
  resolveBillingReconciliationStorage,
  type BillingReconciliationStorage,
} from "./billing-reconciliation-schemas";
import { SeRankingCreditExhaustedError } from "./errors";

export function aggregateBalanceBaselineCacheKey(
  organizationId: string,
  accountKey: string,
  monthKey: string,
): string {
  return `seranking:aggregate-balance-baseline:v1:org=${organizationId}:acct=${accountKey}:month=${monthKey}`;
}

function parseStoredBaseline(
  raw: unknown,
  organizationId: string,
  accountKey: string,
  monthKey: string,
): StoredAggregateBalanceBaseline {
  const parsed = storedAggregateBalanceBaselineSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking aggregate balance baseline for org=${organizationId} acct=${accountKey} month=${monthKey} failed validation; failing closed instead of dropping an operator authorization.`,
    );
  }
  const record = parsed.data;
  if (
    record.organizationId !== organizationId ||
    record.accountKey !== accountKey ||
    record.monthKey !== monthKey
  ) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking aggregate balance baseline scope mismatch for org=${organizationId} acct=${accountKey} month=${monthKey}; failing closed.`,
    );
  }
  return record;
}

function failClosedBaselineStorageError(
  operation: string,
  err: unknown,
): never {
  if (err instanceof SeRankingCreditExhaustedError) {
    throw err;
  }
  const detail = err instanceof Error ? err.message : String(err);
  throw new SeRankingCreditExhaustedError(
    `SE Ranking aggregate balance baseline failed closed during ${operation}: ${detail}`,
  );
}

export async function readAggregateBalanceBaselineWithStorage(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  storage: BillingReconciliationStorage;
}): Promise<StoredAggregateBalanceBaseline | null> {
  let cached: Awaited<
    ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
  >;
  try {
    cached = await input.storage.getCachedWithEtag(
      aggregateBalanceBaselineCacheKey(
        input.organizationId,
        input.accountKey,
        input.monthKey,
      ),
    );
  } catch (err) {
    failClosedBaselineStorageError(
      `read of ${aggregateBalanceBaselineCacheKey(input.organizationId, input.accountKey, input.monthKey)}`,
      err,
    );
  }
  if (cached.data === null) return null;
  return parseStoredBaseline(
    cached.data,
    input.organizationId,
    input.accountKey,
    input.monthKey,
  );
}

export async function readAggregateBalanceBaseline(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
}): Promise<StoredAggregateBalanceBaseline | null> {
  const storage = await resolveBillingReconciliationStorage(
    input.storage,
    input.requireDurableStorage === true,
  );
  return readAggregateBalanceBaselineWithStorage({ ...input, storage });
}

export type PersistAggregateBaselineResult = {
  baseline: StoredAggregateBalanceBaseline;
  replayed: boolean;
};

/**
 * Persist the operator-authorized baseline. Replaying the same deterministic
 * event id is idempotent (the 628 aggregate is never added twice), and a
 * conflicting baseline under the same scope fails closed instead of silently
 * overwriting an existing authorization.
 */
export async function persistAggregateBalanceBaseline(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  baseline: AggregateBalanceBaseline;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
}): Promise<PersistAggregateBaselineResult> {
  const baseline = aggregateBalanceBaselineSchema.parse(input.baseline);
  const identity = await resolveSeRankingBillingAccountIdentity({
    accountKey: input.accountKey,
  });
  const storage = await resolveBillingReconciliationStorage(
    input.storage,
    input.requireDurableStorage === true,
  );
  const key = aggregateBalanceBaselineCacheKey(
    input.organizationId,
    identity.billingAccountKey,
    input.monthKey,
  );
  const eventId = aggregateBaselineReconciliationEventId({
    organizationId: input.organizationId,
    accountKey: identity.billingAccountKey,
    monthKey: input.monthKey,
    baseline,
  });
  const candidate: StoredAggregateBalanceBaseline = {
    ...baseline,
    organizationId: input.organizationId,
    accountKey: identity.billingAccountKey,
    monthKey: input.monthKey,
    baselineReconciliationEventId: eventId,
    driftDiscrepancy: false,
    lastDriftObservedUnitsLeft: null,
    balanceObservations: [],
  };
  for (
    let attempt = 0;
    attempt < AGGREGATE_BALANCE_BASELINE_CAS_ATTEMPTS;
    attempt++
  ) {
    let cached: Awaited<
      ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
    >;
    try {
      cached = await storage.getCachedWithEtag(key);
    } catch (err) {
      failClosedBaselineStorageError(`CAS read of ${key}`, err);
    }
    if (cached.data === null) {
      let written: boolean;
      try {
        written = await storage.putCachedIfMatch(
          key,
          candidate,
          NON_EXPIRING_BILLING_TTL_SECONDS,
          null,
        );
      } catch (err) {
        failClosedBaselineStorageError(`CAS write of ${key}`, err);
      }
      if (written) return { baseline: candidate, replayed: false };
      continue;
    }
    const existing = parseStoredBaseline(
      cached.data,
      input.organizationId,
      identity.billingAccountKey,
      input.monthKey,
    );
    if (existing.baselineReconciliationEventId === eventId) {
      return { baseline: existing, replayed: true };
    }
    throw new SeRankingCreditExhaustedError(
      `SE Ranking aggregate balance baseline already exists for org=${input.organizationId} acct=${identity.billingAccountKey} month=${input.monthKey} with a different reconciliation event id; refusing to overwrite an existing operator authorization.`,
    );
  }
  throw new Error(
    "SE Ranking aggregate balance baseline is under heavy concurrent contention; retry shortly.",
  );
}

export type AggregateBaselineDriftRecordResult = {
  baseline: StoredAggregateBalanceBaseline | null;
  check: AggregateBaselineDriftCheck | null;
  recorded: boolean;
};

/**
 * Persist a fail-closed drift discrepancy. Once recorded, the protective block
 * stays active even when conservative resumption was previously authorized.
 */
export async function recordAggregateBaselineDriftCheck(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  observedUnitsLeft: number;
  expectedPostBaselineSpend?: number;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
}): Promise<AggregateBaselineDriftRecordResult> {
  const identity = await resolveSeRankingBillingAccountIdentity({
    accountKey: input.accountKey,
  });
  const storage = await resolveBillingReconciliationStorage(
    input.storage,
    input.requireDurableStorage === true,
  );
  const key = aggregateBalanceBaselineCacheKey(
    input.organizationId,
    identity.billingAccountKey,
    input.monthKey,
  );
  for (
    let attempt = 0;
    attempt < AGGREGATE_BALANCE_BASELINE_CAS_ATTEMPTS;
    attempt++
  ) {
    let cached: Awaited<
      ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
    >;
    try {
      cached = await storage.getCachedWithEtag(key);
    } catch (err) {
      failClosedBaselineStorageError(`drift CAS read of ${key}`, err);
    }
    if (cached.data === null) {
      return { baseline: null, check: null, recorded: false };
    }
    const baseline = parseStoredBaseline(
      cached.data,
      input.organizationId,
      identity.billingAccountKey,
      input.monthKey,
    );
    const check = evaluateAggregateBaselineDrift({
      baseline,
      observedUnitsLeft: input.observedUnitsLeft,
      expectedPostBaselineSpend: input.expectedPostBaselineSpend,
    });
    if (!check.unexpectedOverConsumption || baseline.driftDiscrepancy) {
      return { baseline, check, recorded: false };
    }
    let written: boolean;
    try {
      written = await storage.putCachedIfMatch(
        key,
        {
          ...baseline,
          driftDiscrepancy: true,
          lastDriftObservedUnitsLeft: input.observedUnitsLeft,
        },
        NON_EXPIRING_BILLING_TTL_SECONDS,
        cached.etag,
      );
    } catch (err) {
      failClosedBaselineStorageError(`drift CAS write of ${key}`, err);
    }
    if (written) {
      return { baseline, check, recorded: true };
    }
  }
  throw new Error(
    "SE Ranking aggregate balance baseline is under heavy concurrent contention; retry shortly.",
  );
}

/**
 * Append a verified post-baseline dashboard observation without overwriting the
 * original baseline evidence or audit history. Idempotent on `observationEventId`.
 */
export async function appendAggregateBalanceObservation(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  observation: AggregateBalanceObservation;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
}): Promise<PersistAggregateBaselineResult> {
  const observation = aggregateBalanceObservationSchema.parse(
    input.observation,
  );
  const identity = await resolveSeRankingBillingAccountIdentity({
    accountKey: input.accountKey,
  });
  const storage = await resolveBillingReconciliationStorage(
    input.storage,
    input.requireDurableStorage === true,
  );
  const key = aggregateBalanceBaselineCacheKey(
    input.organizationId,
    identity.billingAccountKey,
    input.monthKey,
  );
  for (
    let attempt = 0;
    attempt < AGGREGATE_BALANCE_BASELINE_CAS_ATTEMPTS;
    attempt++
  ) {
    let cached: Awaited<
      ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
    >;
    try {
      cached = await storage.getCachedWithEtag(key);
    } catch (err) {
      failClosedBaselineStorageError(`observation CAS read of ${key}`, err);
    }
    if (cached.data === null) {
      throw new SeRankingCreditExhaustedError(
        `Cannot append balance observation '${observation.observationEventId}': baseline missing for org=${input.organizationId} acct=${identity.billingAccountKey} month=${input.monthKey}.`,
      );
    }
    const existing = parseStoredBaseline(
      cached.data,
      input.organizationId,
      identity.billingAccountKey,
      input.monthKey,
    );
    if (
      existing.balanceObservations.some(
        (entry) => entry.observationEventId === observation.observationEventId,
      )
    ) {
      return { baseline: existing, replayed: true };
    }
    const updated: StoredAggregateBalanceBaseline = {
      ...existing,
      balanceObservations: [...existing.balanceObservations, observation],
    };
    let written: boolean;
    try {
      written = await storage.putCachedIfMatch(
        key,
        updated,
        NON_EXPIRING_BILLING_TTL_SECONDS,
        cached.etag,
      );
    } catch (err) {
      failClosedBaselineStorageError(`observation CAS write of ${key}`, err);
    }
    if (written) return { baseline: updated, replayed: false };
  }
  throw new Error(
    "SE Ranking aggregate balance baseline is under heavy concurrent contention; retry shortly.",
  );
}
