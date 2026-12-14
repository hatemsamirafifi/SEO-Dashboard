/* eslint-disable eslint/max-lines, unicorn/consistent-function-scoping */
import { createHash } from "node:crypto";
import {
  getProviderCircuitView,
  openProviderCircuit,
} from "@/server/features/serp/circuitBreaker";
import { getActiveMangoolsBatchHoldUnits } from "@/server/features/keywords/services/research/selective-enrichment-ledger";
import {
  hashMangoolsAccountKey,
  MANGOOLS_SERP_TIMEOUT_MS,
  type MangoolsClient,
} from "./client";
import {
  buildUnverifiedMangoolsAccounting,
  estimateMangoolsOperationBilling,
  formatMangoolsAccountingTrail,
  MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
  MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER,
  MANGOOLS_WELCOME_LOOKUP_UNITS,
  type MangoolsBillingAccounting,
  type MangoolsPlanClass,
} from "./billing";
import {
  isMangoolsAmbiguousBillingError,
  MangoolsAuthError,
  MangoolsError,
  MangoolsQuotaError,
  MangoolsRateLimitError,
  sanitizeMangoolsLog,
} from "./errors";
import {
  consumeConfirmationTokenRecord,
  createConfirmationTokenRecord,
  getAccountSpendSummaryFromStore,
  getActiveBatchHoldUnitsFromStore,
  getDayKey,
  getMonthKey,
  getOwnBatchHoldReservedUnits,
  getRateSlotState,
  getSpendSummaryFromMemorySync,
  getSpendSummaryFromStore,
  hasMangoolsDurableDb,
  insertReservationRow,
  listMangoolsUsageEvents,
  MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX,
  operationToPool,
  recordMangoolsUsageEvent,
  releaseBatchHoldReservationRow,
  releaseRateSlot,
  resetMangoolsMemoryFallbackState,
  transferBatchHoldReservationUnits,
  tryAcquireRateSlot,
  updateReservationStatus,
  withMangoolsBudgetLock,
  type MangoolsUsageEventRecord,
  type QuotaSpendBuckets,
} from "./quotaRepository";
import {
  recordMangoolsCacheTelemetry,
  type MangoolsCacheTelemetryDelta,
} from "./telemetry";
import type {
  MangoolsChargeSource,
  MangoolsCreditSettings,
  MangoolsLimitsSummary,
  MangoolsNormalizedPoolStatus,
  MangoolsOperationType,
  MangoolsPlatform,
  MangoolsQuotaPool,
} from "./types";

// Canonical operation-type union & normalized pools live in the provider
// types; the credits guardian re-exports the operation union for direct
// `./credits` importers (index.ts explicitly re-exports MangoolsOperationType).
export type { MangoolsOperationType };

// Centralized account-aware billing policy (re-exported for callers).
export {
  classifyMangoolsAccountPlan,
  estimateMangoolsOperationBilling,
  buildUnverifiedMangoolsAccounting,
  formatMangoolsAccountingTrail,
  resolveMangoolsOperationPool,
  MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
  MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER,
  MANGOOLS_WELCOME_LOOKUP_UNITS,
  MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
  MANGOOLS_LINKMINER_WORST_CASE_UNVERIFIED_UNITS,
  MangoolsBillingPolicyError,
} from "./billing";
export type {
  MangoolsAccountPlan,
  MangoolsBillingAccounting,
  MangoolsPlanClass,
} from "./billing";

/**
 * Mangools Credit, Quota & Concurrency Guardian.
 *
 * Enforces:
 * - Operation-specific worst-case cost validation (SERP=1, Keyword=1, Site=1,
 *   Keyword Gap=1..5, LinkMiner=up to 500 backlink rows per page request).
 * - Separate tracking & limits per pool (serps, keywords, sites, links) with
 *   strictly CATEGORY-separated caps: lookup caps (`dailySpendLimit` /
 *   `monthlySpendLimit`) cover ONLY serps/keywords/sites lookup units, while
 *   LinkMiner backlink rows run on their independent
 *   `backlinkRows{Daily,Monthly}Limit` row-unit budgets.
 * - Separate tracking for welcome (`permanent_credits`) vs daily/monthly quotas.
 * - Persistent D1/PG reservations surviving process restarts and multi-worker concurrency.
 * - Account-wide rate-limit coordination across pools (`mangools_account_rate_slots`).
 * - NO automatic release on ambiguous timeouts/5xx/transport errors; limits reconciliation instead.
 * - Zero automatic retries.
 * - Single-use confirmation tokens preventing direct server-function bypasses.
 */

export const MANGOOLS_SERP_COST = 1;
export const MANGOOLS_KEYWORD_COST = 1;
export const MANGOOLS_SITE_COST = 1;
export const MANGOOLS_LOOKUP_COST = 1;
export const MANGOOLS_LINKMINER_WORST_CASE_ROWS = 500;
export const MANGOOLS_CACHE_TTL_SECONDS = 86400; // 24 hours minimum protection
/**
 * Bounded structured SERP evidence retention.
 *
 * Licensing hardening (Phase 2C Part 1): the Mangools API Terms do NOT
 * authorize 30-day structured evidence retention or derivative model training,
 * while the Mangools API docs explicitly document a 24-hour cache window.
 * Evidence therefore expires at the documented 24-hour cache boundary —
 * no extended retention until explicit authorization exists
 * (`MANGOOLS_EXTENDED_RETENTION_AUTHORIZED`).
 */
export const MANGOOLS_EVIDENCE_TTL_SECONDS = MANGOOLS_CACHE_TTL_SECONDS;
/** Explicitly NOT authorized: retention beyond the documented 24-hour cache window. */
export const MANGOOLS_EXTENDED_RETENTION_AUTHORIZED = false as const;
/** Explicitly NOT authorized: training derivative models on Mangools provider data. */
export const MANGOOLS_DERIVATIVE_MODEL_TRAINING_ALLOWED = false as const;
export const MANGOOLS_DEFAULT_POOL_PACING_MS = 11_000;
export const MANGOOLS_BURST_WINDOW_MS = 30_000;

export type MangoolsCacheScope = {
  organizationId?: string;
  projectId?: string;
  accountFingerprint?: string;
};

export type MangoolsReservation = {
  reservationId: string;
  organizationId: string;
  projectId: string | null;
  accountHash: string;
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  chargeSource: MangoolsChargeSource;
  estimatedCost: number;
  reservedCost: number;
  verifiedConsumption: number;
  status: "reserved" | "committed" | "released" | "uncertain" | "reconciled";
  /** Account-aware billing accounting for this operation (mutated on reconcile). */
  readonly accounting: MangoolsBillingAccounting;
  /** Normalized per-pool limits captured in pre-request quota snapshot. */
  readonly limitsBeforePools: MangoolsNormalizedPoolsSnapshot | null;
  commit(actualSpent?: number, summary?: string): Promise<void>;
  release(reason?: string): Promise<void>;
  handleFailure(
    error: unknown,
    client?: MangoolsClient,
  ): Promise<{
    released: boolean;
    reconciled: boolean;
    status: "released" | "uncertain" | "reconciled";
  }>;
};

export type MangoolsNormalizedPoolsSnapshot = {
  serps: MangoolsNormalizedPoolStatus;
  keywords: MangoolsNormalizedPoolStatus;
  links: MangoolsNormalizedPoolStatus;
  sites: MangoolsNormalizedPoolStatus;
};

export type MangoolsQuotaDeltaReconciliation = {
  observedDelta: number;
  welcomeDelta: number;
  dailyDelta: number;
  resetSecondsJump: boolean;
  remainingIncrease: boolean;
  discrepancy:
    | "over_deduction"
    | "quota_reset_detected"
    | "external_quota_increase"
    | "external_pool_activity"
    | null;
};

// Deduplication map for concurrent in-flight lookups (keyed with full org/account/project scope)
const inFlightRequests = new Map<string, Promise<unknown>>();

// Local mutex queue complementing persistent DB rate slots
const poolMutexMap = new Map<string, Promise<void>>();

// Account-wide reconciliation lock (in-memory) keyed by account fingerprint.
const accountSpanMutexes = new Map<string, Promise<void>>();

export function resetMangoolsCreditGuardState(): void {
  inFlightRequests.clear();
  poolMutexMap.clear();
  accountSpanMutexes.clear();
  resetMangoolsMemoryFallbackState();
}

/**
 * Synchronous spend summary helper (reflects in-memory fallback in unit tests;
 * runtime callers should use `getOrganizationMangoolsSpendAsync`).
 */
export function getOrganizationMangoolsSpend(organizationId: string): {
  spent: number;
  reserved: number;
  uncertain: number;
  dailySpent: number;
  dailyReserved: number;
  monthlySpent: number;
  monthlyReserved: number;
  byPool: QuotaSpendBuckets["byPool"];
  byCategory: QuotaSpendBuckets["byCategory"];
  byOperation: QuotaSpendBuckets["byOperation"];
} {
  const buckets = getSpendSummaryFromMemorySync(organizationId);
  return {
    spent: buckets.monthlySpent,
    reserved: buckets.monthlyReserved,
    uncertain: buckets.monthlyUncertain,
    dailySpent: buckets.dailySpent,
    dailyReserved: buckets.dailyReserved,
    monthlySpent: buckets.monthlySpent,
    monthlyReserved: buckets.monthlyReserved,
    byPool: buckets.byPool,
    byCategory: buckets.byCategory,
    byOperation: buckets.byOperation,
  };
}

export async function getOrganizationMangoolsSpendAsync(
  organizationId: string,
): Promise<{
  spent: number;
  reserved: number;
  uncertain: number;
  dailySpent: number;
  dailyReserved: number;
  dailyUncertain: number;
  monthlySpent: number;
  monthlyReserved: number;
  monthlyUncertain: number;
  byPool: QuotaSpendBuckets["byPool"];
  byCategory: QuotaSpendBuckets["byCategory"];
  byOperation: QuotaSpendBuckets["byOperation"];
}> {
  const buckets = await getSpendSummaryFromStore(organizationId);
  return {
    spent: buckets.monthlySpent,
    reserved: buckets.monthlyReserved,
    uncertain: buckets.monthlyUncertain,
    dailySpent: buckets.dailySpent,
    dailyReserved: buckets.dailyReserved,
    dailyUncertain: buckets.dailyUncertain,
    monthlySpent: buckets.monthlySpent,
    monthlyReserved: buckets.monthlyReserved,
    monthlyUncertain: buckets.monthlyUncertain,
    byPool: buckets.byPool,
    byCategory: buckets.byCategory,
    byOperation: buckets.byOperation,
  };
}

export async function getMangoolsUsageHistory(
  organizationId: string,
  limit = 25,
): Promise<MangoolsUsageEventRecord[]> {
  return listMangoolsUsageEvents(organizationId, limit);
}

export async function recordMangoolsCacheHitEvent(input: {
  organizationId: string;
  accountHash?: string;
  projectId?: string | null;
  operationType: MangoolsOperationType;
  summary: string;
}): Promise<void> {
  await recordMangoolsUsageEvent({
    organizationId: input.organizationId,
    accountHash: input.accountHash ?? "cached",
    projectId: input.projectId ?? null,
    operationType: input.operationType,
    poolName: operationToPool(input.operationType),
    chargeSource: "cache",
    cacheHit: true,
    unitsConsumed: 0,
    status: "cache_hit",
    summary: input.summary,
  });
}

function formatScopeSegment(scope?: MangoolsCacheScope): string {
  const org = scope?.organizationId?.trim() || "global";
  const proj = scope?.projectId?.trim() || "orgwide";
  const acct = scope?.accountFingerprint?.trim() || "default";
  return `org=${org}:proj=${proj}:acct=${acct}`;
}

export function buildMangoolsCacheKey(
  input: {
    keyword: string;
    locationCode: number;
    languageCode: string;
    platform: MangoolsPlatform;
  } & MangoolsCacheScope,
): string {
  const normalizedKeyword = input.keyword.trim().normalize("NFC").toLowerCase();
  const normalizedLanguage = input.languageCode.trim().toLowerCase();
  const scopePart = formatScopeSegment(input);
  return `mangools:kd:${scopePart}:${input.locationCode}:${normalizedLanguage}:${input.platform}:${normalizedKeyword}`;
}

export function buildMangoolsSerpEvidenceKey(
  input: {
    keyword: string;
    locationCode: number;
    languageCode: string;
    platform: MangoolsPlatform;
  } & MangoolsCacheScope,
): string {
  const normalizedKeyword = input.keyword.trim().normalize("NFC").toLowerCase();
  const normalizedLanguage = input.languageCode.trim().toLowerCase();
  const scopePart = formatScopeSegment(input);
  return `mangools:serp-evidence:v1:${scopePart}:${input.locationCode}:${normalizedLanguage}:${input.platform}:${normalizedKeyword}`;
}

export function buildLinkMinerCacheKey(
  input: {
    target: string;
    scope?: "domain" | "url";
    page?: number;
    limit?: number;
    filter?: string;
  } & MangoolsCacheScope,
): string {
  const normalizedTarget = input.target.trim().toLowerCase();
  const targetScope = input.scope ?? "domain";
  const page = input.page ?? 0;
  const limit = input.limit ?? 50;
  const filter = input.filter ?? "all";
  const scopePart = formatScopeSegment(input);
  return `mangools:linkminer:${scopePart}:${targetScope}:${normalizedTarget}:${page}:${limit}:${filter}`;
}

export function buildSiteProfilerCacheKey(
  input: string | ({ domain: string } & MangoolsCacheScope),
): string {
  if (typeof input === "string") {
    return `mangools:siteprofiler:${formatScopeSegment()}:${input.trim().toLowerCase()}`;
  }
  return `mangools:siteprofiler:${formatScopeSegment(input)}:${input.domain.trim().toLowerCase()}`;
}

export function buildSiteProfilerSupplementCacheKey(
  input: { domain: string; supplement: string } & MangoolsCacheScope,
): string {
  return `mangools:siteprofiler-supplement:${formatScopeSegment(input)}:${input.supplement
    .trim()
    .toLowerCase()}:${input.domain.trim().toLowerCase()}`;
}

export function buildCompetitorKeywordsCacheKey(
  input: {
    domain: string;
    locationCode: number;
    languageCode: string;
    page?: number;
  } & MangoolsCacheScope,
): string {
  const normalizedDomain = input.domain.trim().toLowerCase();
  const page = input.page ?? 0;
  return `mangools:compkw:${formatScopeSegment(input)}:${input.locationCode}:${input.languageCode}:${normalizedDomain}:${page}`;
}

export function buildKeywordGapCacheKey(
  input: {
    targetDomain: string;
    competitorDomains: string[];
    locationCode: number;
    languageCode: string;
  } & MangoolsCacheScope,
): string {
  const target = input.targetDomain.trim().toLowerCase();
  const comps = [...input.competitorDomains]
    .map((d) => d.trim().toLowerCase())
    .toSorted()
    .join(",");
  return `mangools:gap:${formatScopeSegment(input)}:${input.locationCode}:${input.languageCode}:${target}:vs:${comps}`;
}

/**
 * Deduplicate concurrent identical requests so simultaneous calls within the same
 * org + project + account share one upstream execution without bleeding across tenants.
 */
export async function deduplicateMangoolsRequest<T>(
  scopedCacheKey: string,
  fetcher: () => Promise<T>,
): Promise<T> {
  const existing = inFlightRequests.get(scopedCacheKey);
  if (existing) {
    return existing as Promise<T>;
  }

  const promise = (async () => {
    try {
      return await fetcher();
    } finally {
      inFlightRequests.delete(scopedCacheKey);
    }
  })();

  inFlightRequests.set(scopedCacheKey, promise);
  return promise;
}

/**
 * Local serial mutex per pool key (kept for backward compatibility & unit tests).
 */
export async function withPoolBurstProtection<T>(
  poolName: string,
  action: () => Promise<T>,
): Promise<T> {
  const currentMutex = poolMutexMap.get(poolName) ?? Promise.resolve();

  let releaseCurrent: () => void = () => {};
  const nextMutex = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });

  poolMutexMap.set(
    poolName,
    currentMutex.then(() => nextMutex),
  );

  try {
    await currentMutex;
    return await action();
  } finally {
    releaseCurrent();
  }
}

/**
 * Account-wide reconciliation span lock keyed by the account fingerprint.
 * Serializes `(limitsBefore -> billable provider request -> limitsAfter)` for
 * every operation against the same Mangools account so concurrent quota
 * snapshot deltas never interleave (in-process and cross-worker via the
 * durable `mangools_account_rate_slots` lease).
 */
export async function withMangoolsAccountQuotaSpan<T>(
  accountHash: string,
  action: () => Promise<T>,
): Promise<T> {
  const key = accountHash?.trim() || "default";
  const currentMutex = accountSpanMutexes.get(key) ?? Promise.resolve();

  let releaseMutex: () => void = () => {};
  const nextMutex = new Promise<void>((resolve) => {
    releaseMutex = resolve;
  });
  accountSpanMutexes.set(
    key,
    currentMutex.then(() => nextMutex),
  );

  try {
    await currentMutex;

    const slotKey = `mangools:quota-span:${key}`;
    const acquiredAtIso = new Date().toISOString();
    const leaseUntilIso = new Date(Date.now() + 120_000).toISOString();
    let lease = await tryAcquireRateSlot({
      slotKey,
      accountHash: key,
      poolName: "__quota_span__",
      nowIso: acquiredAtIso,
      leaseUntilIso,
    });
    const waitDeadline = Date.now() + 4_000;
    while (!lease) {
      if (Date.now() > waitDeadline) {
        throw new MangoolsRateLimitError(
          "Mangools account quota snapshot span is locked by another worker; refusing to interleave quota accounting.",
          { retryAfterSeconds: 120 },
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
      lease = await tryAcquireRateSlot({
        slotKey,
        accountHash: key,
        poolName: "__quota_span__",
        nowIso: new Date().toISOString(),
        leaseUntilIso,
      });
    }

    try {
      return await action();
    } finally {
      await releaseRateSlot({
        slotKey,
        epoch: lease.epoch,
        freeAtIso: new Date().toISOString(),
        windowStartedAt: lease.windowStartedAt,
        windowCount: lease.windowCount,
      });
    }
  } finally {
    releaseMutex();
  }
}

/**
 * Single-shot account pool rate slot acquisition honoring the documented
 * `reqs-per-short-period` burst window (3 requests / 30 seconds per account
 * and pool by default). Returns a release callback; throws MangoolsRateLimitError
 * when neither the slot nor the burst window can be granted in time.
 *
 * Used to space free (non-billable) SiteProfiler supplement requests
 * sequentially instead of the historical Promise.all burst.
 */
export async function acquireMangoolsRateSlot(input: {
  accountHash: string;
  poolName: MangoolsQuotaPool | "limits";
  reqsPerShortPeriod?: number;
  maxWaitMs?: number;
}): Promise<{
  slotKey: string;
  release: () => Promise<void>;
  windowRemainingMs: number;
}> {
  const slotKey = `${input.accountHash}:${input.poolName}`;
  const burstMax = Math.max(1, input.reqsPerShortPeriod ?? 3);
  const maxWaitMs = input.maxWaitMs ?? 20_000;
  const startMs = Date.now();

  let lease: Awaited<ReturnType<typeof tryAcquireRateSlot>> = null;
  while (!lease) {
    const nowMs = Date.now();
    lease = await tryAcquireRateSlot({
      slotKey,
      accountHash: input.accountHash,
      poolName: input.poolName,
      nowIso: new Date(nowMs).toISOString(),
      leaseUntilIso: new Date(nowMs + 30_000).toISOString(),
    });
    if (!lease) {
      const current = await getRateSlotState(slotKey);
      const freeAtMs = current ? Date.parse(current.freeAt) : nowMs + 500;
      const waitMs = Math.max(100, freeAtMs - nowMs);
      if (Date.now() - startMs + waitMs > maxWaitMs) {
        throw new MangoolsRateLimitError(
          `Mangools ${input.poolName} slot cooldown active for this account (${Math.ceil(waitMs / 1000)}s remaining).`,
          { retryAfterSeconds: Math.ceil(waitMs / 1000) },
        );
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(waitMs, 2_000)),
      );
    }
  }

  const windowStartMs = Date.parse(lease.windowStartedAt);
  const withinWindow =
    !Number.isNaN(windowStartMs) &&
    Date.now() - windowStartMs < MANGOOLS_BURST_WINDOW_MS;
  if (withinWindow && lease.windowCount >= burstMax) {
    const windowRemainingMs =
      MANGOOLS_BURST_WINDOW_MS - (Date.now() - windowStartMs);
    await releaseRateSlot({
      slotKey,
      epoch: lease.epoch,
      freeAtIso: new Date(
        Date.now() + Math.max(1000, windowRemainingMs),
      ).toISOString(),
      windowStartedAt: lease.windowStartedAt,
      windowCount: lease.windowCount,
    });
    throw new MangoolsRateLimitError(
      `Mangools ${input.poolName} burst limit reached (${burstMax} requests per 30s window). Please wait ${Math.ceil(windowRemainingMs / 1000)}s.`,
      { retryAfterSeconds: Math.ceil(windowRemainingMs / 1000) },
    );
  }

  const nextWindowStart = withinWindow
    ? lease.windowStartedAt
    : new Date().toISOString();
  const nextWindowCount = withinWindow ? lease.windowCount + 1 : 1;

  return {
    slotKey,
    windowRemainingMs: withinWindow
      ? MANGOOLS_BURST_WINDOW_MS - (Date.now() - windowStartMs)
      : MANGOOLS_BURST_WINDOW_MS,
    release: async () => {
      await releaseRateSlot({
        slotKey,
        epoch: lease.epoch,
        freeAtIso: new Date().toISOString(),
        windowStartedAt: nextWindowStart,
        windowCount: nextWindowCount,
      });
    },
  };
}

/**
 * Durable, account-wide + per-pool rate limit coordinator backed by `mangools_account_rate_slots`.
 * Enforces cross-worker spacing, 30s burst limit (`reqs-per-short-period`), and Retry-After cooldowns.
 */
export async function withAccountPoolRateLimit<T>(input: {
  accountHash: string;
  poolName: MangoolsQuotaPool | "limits";
  reqsPerShortPeriod?: number;
  pacingMs?: number;
  maxWaitMs?: number;
  /** Lease duration on `mangools_account_rate_slots`; must exceed the upstream request timeout. */
  leaseMs?: number;
  action: () => Promise<T>;
}): Promise<T> {
  const slotKey = `${input.accountHash}:${input.poolName}`;
  const defaultPacing = process.env.VITEST
    ? 0
    : MANGOOLS_DEFAULT_POOL_PACING_MS;
  const pacingMs = input.pacingMs ?? defaultPacing;
  const maxWaitMs = input.maxWaitMs ?? 20_000;
  const leaseMs = Math.max(30_000, input.leaseMs ?? 30_000);
  const burstMax = Math.max(1, input.reqsPerShortPeriod ?? 3);

  return withPoolBurstProtection(slotKey, async () => {
    const startMs = Date.now();
    let lease: Awaited<ReturnType<typeof tryAcquireRateSlot>> = null;

    while (!lease) {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const leaseUntilIso = new Date(nowMs + leaseMs).toISOString();

      lease = await tryAcquireRateSlot({
        slotKey,
        accountHash: input.accountHash,
        poolName: input.poolName,
        nowIso,
        leaseUntilIso,
      });

      if (!lease) {
        const current = await getRateSlotState(slotKey);
        const freeAtMs = current ? Date.parse(current.freeAt) : nowMs + 500;
        const waitMs = Math.max(100, freeAtMs - nowMs);
        if (Date.now() - startMs + waitMs > maxWaitMs) {
          throw new MangoolsRateLimitError(
            `Mangools ${input.poolName} pool cooldown active for this account (${Math.ceil(waitMs / 1000)}s remaining).`,
            { retryAfterSeconds: Math.ceil(waitMs / 1000) },
          );
        }
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(waitMs, 2_000)),
        );
      }
    }

    // Enforce 30s sliding burst window check
    const windowStartMs = Date.parse(lease.windowStartedAt);
    const withinWindow =
      !Number.isNaN(windowStartMs) &&
      Date.now() - windowStartMs < MANGOOLS_BURST_WINDOW_MS;
    if (withinWindow && lease.windowCount >= burstMax) {
      const windowRemainingMs =
        MANGOOLS_BURST_WINDOW_MS - (Date.now() - windowStartMs);
      await releaseRateSlot({
        slotKey,
        epoch: lease.epoch,
        freeAtIso: new Date(
          Date.now() + Math.max(1000, windowRemainingMs),
        ).toISOString(),
        windowStartedAt: lease.windowStartedAt,
        windowCount: lease.windowCount,
      });
      throw new MangoolsRateLimitError(
        `Mangools ${input.poolName} burst limit reached (${burstMax} requests per 30s window). Please wait ${Math.ceil(windowRemainingMs / 1000)}s.`,
        { retryAfterSeconds: Math.ceil(windowRemainingMs / 1000) },
      );
    }

    let nextWindowStart = withinWindow
      ? lease.windowStartedAt
      : new Date().toISOString();
    let nextWindowCount = withinWindow ? lease.windowCount + 1 : 1;
    let nextFreeAtMs = Date.now() + pacingMs;

    try {
      const result = await input.action();
      return result;
    } catch (err) {
      if (err instanceof MangoolsRateLimitError) {
        const retryMs = (err.retryAfterSeconds ?? 15) * 1000;
        nextFreeAtMs = Date.now() + Math.max(retryMs, pacingMs);
        nextWindowCount = burstMax;
      }
      throw err;
    } finally {
      await releaseRateSlot({
        slotKey,
        epoch: lease.epoch,
        freeAtIso: new Date(nextFreeAtMs).toISOString(),
        windowStartedAt: nextWindowStart,
        windowCount: nextWindowCount,
      });
    }
  });
}

// ================= Confirmation Token Helpers =================
export function computeMangoolsRequestHash(
  payload: Record<string, unknown>,
): string {
  const ordered = Object.keys(payload)
    .toSorted()
    .map((key) => `${key}=${JSON.stringify(payload[key])}`)
    .join("&");
  return createHash("sha256").update(ordered).digest("hex").slice(0, 32);
}

export async function issueMangoolsConfirmationToken(input: {
  organizationId: string;
  projectId: string;
  operationType: MangoolsOperationType;
  requestHash: string;
  estimatedCost: number;
  chargeSource?: MangoolsChargeSource;
}): Promise<string> {
  return createConfirmationTokenRecord({
    organizationId: input.organizationId,
    projectId: input.projectId,
    operationType: input.operationType,
    poolName: operationToPool(input.operationType),
    requestHash: input.requestHash,
    estimatedCost: Math.max(1, input.estimatedCost),
    chargeSource: input.chargeSource ?? "daily",
  });
}

export async function verifyAndConsumeMangoolsConfirmationToken(input: {
  token?: string | null;
  organizationId: string;
  projectId: string;
  operationType: MangoolsOperationType;
  requestHash: string;
}): Promise<{ estimatedCost: number }> {
  if (!input.token?.trim()) {
    throw new MangoolsRateLimitOrValidationError(
      "Missing Mangools confirmation token. Please run the pre-flight cost check and confirm in the UI.",
    );
  }
  const result = await consumeConfirmationTokenRecord({
    token: input.token.trim(),
    organizationId: input.organizationId,
    projectId: input.projectId,
    operationType: input.operationType,
    requestHash: input.requestHash,
  });
  if (!result.ok) {
    throw new MangoolsRateLimitOrValidationError(result.reason);
  }
  return { estimatedCost: result.estimatedCost };
}

class MangoolsRateLimitOrValidationError extends MangoolsError {
  constructor(message: string) {
    super(message, {
      code: "MANGOOLS_CONFIRMATION_REQUIRED",
      status: 400,
      retryable: false,
      ambiguousBilling: false,
    });
  }
}

export type ReserveMangoolsCreditsOptions = {
  organizationId: string;
  projectId?: string | null;
  accountHash?: string;
  operationType?: MangoolsOperationType;
  units?: number;
  client?: MangoolsClient;
  requestFingerprint?: string;
  /** Daily cap for THIS operation's budget category (lookup units for serps/keywords/sites; backlink-row units for links). */
  maxDailyBudget?: number;
  /** Monthly cap for THIS operation's budget category (lookup units for serps/keywords/sites; backlink-row units for links). */
  maxMonthlyBudget?: number;
  poolDailyLimit?: number;
  poolMonthlyLimit?: number;
  creditSettings?: Partial<MangoolsCreditSettings>;
  bypassQuotaCheck?: boolean;
  /** Keyword Gap: unique competitor domains charged as competitor-keyword lookups. */
  uniqueCompetitorCount?: number;
  /** Keyword Gap: target/shared keyword lookups in the same batch (default 0). */
  targetKeywordLookups?: number;
  /** LinkMiner: display rows requested for this page (row-based billing, no multiplier). */
  requestedLinkRows?: number;
  /**
   * Selective-enrichment batch step only: exclude this caller-owned R2 hold
   * from the active-batch-hold cap check. The batch's own worst-case hold
   * covers this step — its units transfer into the D1 reservation on
   * settlement — so counting it here would double-count. Single-shot
   * operations omit this and therefore count ALL active batch holds, which is
   * what prevents a lone `Calculate KD`/`SiteProfiler` call from exceeding the
   * org budget while a batch is pending.
   */
  excludeSelectiveBatchHoldId?: string;
};

/**
 * Resolve pool + CATEGORY budgets from credit settings.
 *
 * Budget categories are strictly separated (never mixed across unit scales):
 * - Lookup pools (`serps`, `keywords`, `sites`): governed by their per-pool
 *   limits AND the combined lookup caps (`dailySpendLimit` /
 *   `monthlySpendLimit`).
 * - Backlink pool (`links`): governed ONLY by the independent
 *   `backlinkRowsDailyLimit` / `backlinkRowsMonthlyLimit` backlink-row-unit
 *   budget — it never consumes or is consumed by the lookup caps.
 */
export function resolvePoolLimitsFromSettings(
  poolName: MangoolsQuotaPool,
  settings?: Partial<MangoolsCreditSettings>,
): {
  poolDailyLimit: number;
  poolMonthlyLimit: number;
  globalDailyLimit: number;
  globalMonthlyLimit: number;
} {
  const lookupDailyLimit = settings?.dailySpendLimit ?? 200;
  const lookupMonthlyLimit = settings?.monthlySpendLimit ?? 2000;
  switch (poolName) {
    case "serps":
      return {
        poolDailyLimit: settings?.serpDailyLimit ?? lookupDailyLimit,
        poolMonthlyLimit: settings?.serpMonthlyLimit ?? lookupMonthlyLimit,
        globalDailyLimit: lookupDailyLimit,
        globalMonthlyLimit: lookupMonthlyLimit,
      };
    case "keywords":
      return {
        poolDailyLimit: settings?.keywordDailyLimit ?? lookupDailyLimit,
        poolMonthlyLimit: settings?.keywordMonthlyLimit ?? lookupMonthlyLimit,
        globalDailyLimit: lookupDailyLimit,
        globalMonthlyLimit: lookupMonthlyLimit,
      };
    case "sites":
      return {
        poolDailyLimit: settings?.siteDailyLimit ?? lookupDailyLimit,
        poolMonthlyLimit: settings?.siteMonthlyLimit ?? lookupMonthlyLimit,
        globalDailyLimit: lookupDailyLimit,
        globalMonthlyLimit: lookupMonthlyLimit,
      };
    case "links":
      // Independent backlink category: the "global" caps for this pool ARE
      // the backlink-row budgets (callers that explicitly pass a cap still
      // apply, measured against backlink-row units only).
      return {
        poolDailyLimit:
          settings?.backlinkRowsDailyLimit ?? Math.max(500, lookupDailyLimit),
        poolMonthlyLimit:
          settings?.backlinkRowsMonthlyLimit ??
          Math.max(5000, lookupMonthlyLimit),
        globalDailyLimit:
          settings?.backlinkRowsDailyLimit ?? Math.max(500, lookupDailyLimit),
        globalMonthlyLimit:
          settings?.backlinkRowsMonthlyLimit ??
          Math.max(5000, lookupMonthlyLimit),
      };
  }
}

async function assertAndInsertMangoolsReservation(input: {
  reservationId: string;
  organizationId: string;
  projectId: string | null;
  accountHash: string;
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  chargeSource: MangoolsChargeSource;
  units: number;
  poolDailyLimit: number;
  poolMonthlyLimit: number;
  maxDailyBudget: number;
  maxMonthlyBudget: number;
  explicitMaxDailyBudget: boolean;
  explicitMaxMonthlyBudget: boolean;
  excludeSelectiveBatchHoldId?: string;
  requestFingerprint?: string;
  limitsBefore: MangoolsLimitsSummary | null;
  limitsBeforeJson: string | null;
}): Promise<void> {
  const {
    reservationId,
    organizationId,
    projectId,
    accountHash,
    operationType,
    poolName,
    chargeSource,
    units,
    poolDailyLimit,
    poolMonthlyLimit,
    maxDailyBudget,
    maxMonthlyBudget,
    limitsBefore,
    limitsBeforeJson,
  } = input;

  await withMangoolsBudgetLock(accountHash, async () => {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + 120_000).toISOString();
    const useD1 = hasMangoolsDurableDb();

    const [orgSpend, acctSpend] = await Promise.all([
      getSpendSummaryFromStore(organizationId, now),
      getAccountSpendSummaryFromStore(accountHash, now),
    ]);

    const ownHoldUnits =
      useD1 && input.excludeSelectiveBatchHoldId
        ? await getOwnBatchHoldReservedUnits({
            holdId: input.excludeSelectiveBatchHoldId,
            organizationId,
            accountHash,
            poolName,
            now,
          })
        : 0;
    const coveredByOwnHold = Math.min(units, ownHoldUnits);
    const netAdditionalUnits = Math.max(0, units - coveredByOwnHold);

    // When durable D1 is active, selective-enrichment batch holds live in D1
    // (`mangools_quota_reservations`) and are already counted inside orgSpend
    // and acctSpend — no R2 read is needed (so R2 outages cannot break D1
    // budget protection). Pure unit tests without D1 fall back to R2 CAS holds.
    const activeHoldUnits = useD1
      ? 0
      : await getActiveMangoolsBatchHoldUnits({
          organizationId,
          accountHash,
          excludeHoldId: input.excludeSelectiveBatchHoldId ?? null,
        });
    const holdPoolAddend = poolName === "serps" ? activeHoldUnits : 0;
    const holdCategoryAddend = poolName === "links" ? 0 : activeHoldUnits;
    const holdNote =
      activeHoldUnits > 0
        ? ` (includes ${activeHoldUnits} unit(s) pending in active Mangools selective-batch holds)`
        : "";

    const orgPoolUsage = orgSpend.byPool[poolName];
    const acctPoolUsage = acctSpend.byPool[poolName];
    const poolDailyInUse = Math.max(
      orgPoolUsage.dailySpent +
        orgPoolUsage.dailyReserved +
        orgPoolUsage.dailyUncertain +
        holdPoolAddend,
      acctPoolUsage.dailySpent +
        acctPoolUsage.dailyReserved +
        acctPoolUsage.dailyUncertain +
        holdPoolAddend,
    );
    const poolMonthlyInUse = Math.max(
      orgPoolUsage.monthlySpent +
        orgPoolUsage.monthlyReserved +
        orgPoolUsage.monthlyUncertain +
        holdPoolAddend,
      acctPoolUsage.monthlySpent +
        acctPoolUsage.monthlyReserved +
        acctPoolUsage.monthlyUncertain +
        holdPoolAddend,
    );

    if (poolDailyInUse + netAdditionalUnits > poolDailyLimit) {
      throw new MangoolsQuotaError(
        `Organization ${organizationId} exceeded its daily ${poolName} budget (${poolDailyInUse}/${poolDailyLimit} consumed/held; this ${operationType} needs ${units})${holdNote}.`,
        {
          remaining: Math.max(0, poolDailyLimit - poolDailyInUse),
          pool: poolName,
        },
      );
    }

    if (poolMonthlyInUse + netAdditionalUnits > poolMonthlyLimit) {
      throw new MangoolsQuotaError(
        `Organization ${organizationId} exceeded its monthly ${poolName} budget (${poolMonthlyInUse}/${poolMonthlyLimit} consumed/held; this ${operationType} needs ${units})${holdNote}.`,
        {
          remaining: Math.max(0, poolMonthlyLimit - poolMonthlyInUse),
          pool: poolName,
        },
      );
    }

    const isBacklinkPool = poolName === "links";
    const orgCategoryBuckets = isBacklinkPool
      ? orgSpend.byCategory.backlinks
      : orgSpend.byCategory.lookup;
    const acctCategoryBuckets = isBacklinkPool
      ? acctSpend.byCategory.backlinks
      : acctSpend.byCategory.lookup;
    const enforceDailyCategoryCap =
      !isBacklinkPool || input.explicitMaxDailyBudget;
    const enforceMonthlyCategoryCap =
      !isBacklinkPool || input.explicitMaxMonthlyBudget;

    const categoryDailyInUse = Math.max(
      orgCategoryBuckets.dailySpent +
        orgCategoryBuckets.dailyReserved +
        orgCategoryBuckets.dailyUncertain +
        holdCategoryAddend,
      acctCategoryBuckets.dailySpent +
        acctCategoryBuckets.dailyReserved +
        acctCategoryBuckets.dailyUncertain +
        holdCategoryAddend,
    );
    if (
      enforceDailyCategoryCap &&
      categoryDailyInUse + netAdditionalUnits > maxDailyBudget
    ) {
      throw new MangoolsQuotaError(
        isBacklinkPool
          ? `Organization ${organizationId} has reached its daily backlink-rows budget (${categoryDailyInUse}/${maxDailyBudget} row units consumed).`
          : `Organization ${organizationId} has reached its daily Mangools lookup spend limit (${categoryDailyInUse}/${maxDailyBudget} lookup units consumed; backlink rows use their independent budget)${holdNote}.`,
        {
          remaining: Math.max(0, maxDailyBudget - categoryDailyInUse),
          pool: poolName,
        },
      );
    }

    const categoryMonthlyInUse = Math.max(
      orgCategoryBuckets.monthlySpent +
        orgCategoryBuckets.monthlyReserved +
        orgCategoryBuckets.monthlyUncertain +
        holdCategoryAddend,
      acctCategoryBuckets.monthlySpent +
        acctCategoryBuckets.monthlyReserved +
        acctCategoryBuckets.monthlyUncertain +
        holdCategoryAddend,
    );
    if (
      enforceMonthlyCategoryCap &&
      categoryMonthlyInUse + netAdditionalUnits > maxMonthlyBudget
    ) {
      throw new MangoolsQuotaError(
        isBacklinkPool
          ? `Organization ${organizationId} has reached its monthly backlink-rows budget (${categoryMonthlyInUse}/${maxMonthlyBudget} row units consumed).`
          : `Organization ${organizationId} has reached its monthly Mangools lookup spend limit (${categoryMonthlyInUse}/${maxMonthlyBudget} lookup units consumed; backlink rows use their independent budget)${holdNote}.`,
        {
          remaining: Math.max(0, maxMonthlyBudget - categoryMonthlyInUse),
          pool: poolName,
        },
      );
    }

    if (limitsBefore) {
      const livePool = limitsBefore.pools[poolName];
      const liveSourceRemaining =
        chargeSource === "welcome"
          ? livePool.welcomeRemaining
          : chargeSource === "daily"
            ? livePool.dailyRemaining
            : livePool.remaining;
      const otherInFlightReserved =
        Math.max(0, acctPoolUsage.monthlyReserved - coveredByOwnHold) +
        holdPoolAddend;
      if (otherInFlightReserved + units > liveSourceRemaining) {
        throw new MangoolsQuotaError(
          `Physical Mangools account has insufficient remaining ${chargeSource} ${poolName} quota (${otherInFlightReserved} in-flight/held + ${units} requested > ${liveSourceRemaining} live remaining).`,
          {
            remaining: Math.max(0, liveSourceRemaining - otherInFlightReserved),
            pool: poolName,
          },
        );
      }
    }

    await insertReservationRow({
      id: reservationId,
      organizationId,
      accountHash,
      projectId,
      operationType,
      poolName,
      chargeSource,
      reservedUnits: units,
      requestFingerprint:
        input.requestFingerprint ??
        `${operationType}:${organizationId}:${nowIso}`,
      limitsBeforeJson,
      dayKey: getDayKey(now),
      monthKey: getMonthKey(now),
      expiresAt,
      nowIso,
    });

    if (useD1 && input.excludeSelectiveBatchHoldId && coveredByOwnHold > 0) {
      await transferBatchHoldReservationUnits({
        holdId: input.excludeSelectiveBatchHoldId,
        deltaUnits: coveredByOwnHold,
        nowIso,
      });
    }
  });
}

/**
 * Atomically reserve worst-case credits before dispatching a live Mangools lookup.
 * Account-aware billing policy is derived from the FRESH limits snapshot
 * (fail closed when plan/multiplier or pool availability cannot be verified),
 * the org budget is checked against the authoritative reserved units (never
 * auto-raised), and the pre-request quota snapshot (`limits_before_json`) is
 * persisted for post-request reconciliation.
 */
export async function reserveMangoolsCredits(
  options: ReserveMangoolsCreditsOptions,
): Promise<MangoolsReservation> {
  const { organizationId, client } = options;
  const operationType: MangoolsOperationType =
    options.operationType ?? "serp_lookup";
  const poolName = operationToPool(operationType);
  const accountHash =
    options.accountHash ?? client?.getAccountHash() ?? "default";

  let units = Math.max(1, options.units ?? 1);
  let accounting: MangoolsBillingAccounting;
  let limitsBefore: MangoolsLimitsSummary | null = null;
  let limitsBeforePools: MangoolsNormalizedPoolsSnapshot | null = null;
  let chargeSource: MangoolsChargeSource = "daily";

  if (client && !options.bypassQuotaCheck) {
    // Fail-closed circuit guard: refuse billable reservation while the
    // Mangools circuit breaker is open for this org/account.
    const circuit = getProviderCircuitView({
      provider: "mangools",
      organizationId,
      credentialFingerprint: accountHash,
    });
    if (circuit.state === "open") {
      throw new MangoolsQuotaError(
        `Mangools circuit breaker is open (${circuit.reason ?? "reconciliation guard"}); billable requests are blocked until inspected.`,
        { pool: poolName },
      );
    }

    limitsBefore = await client.getLimits();
    limitsBeforePools = JSON.parse(
      JSON.stringify(limitsBefore.pools),
    ) as MangoolsNormalizedPoolsSnapshot;

    if (!limitsBefore.authenticated) {
      throw new MangoolsAuthError(
        "Mangools limits endpoint returned zero limits (authentication failed or unconfigured account).",
      );
    }

    accounting = estimateMangoolsOperationBilling({
      limits: limitsBefore,
      operationType,
      uniqueCompetitorCount: options.uniqueCompetitorCount,
      targetKeywordLookups: options.targetKeywordLookups,
      requestedLinkRows: options.requestedLinkRows,
      maxBacklinkRowsPerRequest:
        options.creditSettings?.maxBacklinkRowsPerRequest,
    });
    units = accounting.reservedUnits;
    chargeSource = accounting.chargeSource;
  } else {
    accounting = buildUnverifiedMangoolsAccounting({
      operationType,
      poolName,
      reservedUnits: units,
    });
  }

  const derivedLimits = resolvePoolLimitsFromSettings(
    poolName,
    options.creditSettings,
  );
  const poolDailyLimit = options.poolDailyLimit ?? derivedLimits.poolDailyLimit;
  const poolMonthlyLimit =
    options.poolMonthlyLimit ?? derivedLimits.poolMonthlyLimit;
  const maxDailyBudget =
    options.maxDailyBudget ?? derivedLimits.globalDailyLimit;
  const maxMonthlyBudget =
    options.maxMonthlyBudget ?? derivedLimits.globalMonthlyLimit;

  const reservationId = crypto.randomUUID();
  const limitsBeforeJson = limitsBefore
    ? JSON.stringify(limitsBefore.pools)
    : null;

  await assertAndInsertMangoolsReservation({
    reservationId,
    organizationId,
    projectId: options.projectId ?? null,
    accountHash,
    operationType,
    poolName,
    chargeSource,
    units,
    poolDailyLimit,
    poolMonthlyLimit,
    maxDailyBudget,
    maxMonthlyBudget,
    explicitMaxDailyBudget: options.maxDailyBudget !== undefined,
    explicitMaxMonthlyBudget: options.maxMonthlyBudget !== undefined,
    excludeSelectiveBatchHoldId: options.excludeSelectiveBatchHoldId,
    requestFingerprint: options.requestFingerprint,
    limitsBefore,
    limitsBeforeJson,
  });

  let status: MangoolsReservation["status"] = "reserved";
  let verifiedConsumption = 0;

  const reservation: MangoolsReservation = {
    reservationId,
    organizationId,
    projectId: options.projectId ?? null,
    accountHash,
    operationType,
    poolName,
    chargeSource,
    estimatedCost: units,
    reservedCost: units,
    get verifiedConsumption() {
      return verifiedConsumption;
    },
    set verifiedConsumption(value: number) {
      verifiedConsumption = value;
    },
    get accounting() {
      return accounting;
    },
    get limitsBeforePools() {
      return limitsBeforePools;
    },
    get status() {
      return status;
    },
    set status(nextStatus: MangoolsReservation["status"]) {
      status = nextStatus;
    },
    commit: async (actualSpent = units, summary) => {
      if (status === "committed" || status === "released") return;
      const spent = Math.max(0, actualSpent);
      status = "committed";
      verifiedConsumption = spent;
      accounting.actualUnits = spent;
      accounting.observedUnits = spent;
      await updateReservationStatus({
        id: reservationId,
        status: "committed",
        verifiedUnits: spent,
        nowIso: new Date().toISOString(),
      });
      await recordMangoolsUsageEvent({
        organizationId,
        accountHash,
        projectId: options.projectId ?? null,
        reservationId,
        operationType,
        poolName,
        chargeSource,
        cacheHit: false,
        unitsConsumed: spent,
        status: "success",
        summary:
          summary ??
          `${operationType} (${poolName}): ${spent} unit(s) via ${chargeSource}`,
      });
    },
    release: async (reason) => {
      if (status !== "reserved") return;
      status = "released";
      verifiedConsumption = 0;
      await updateReservationStatus({
        id: reservationId,
        status: "released",
        verifiedUnits: 0,
        errorMessage: reason ?? "Pre-billing release",
        nowIso: new Date().toISOString(),
      });
    },
    handleFailure: async (error, reconcileClient) => {
      if (status !== "reserved") {
        if (status === "committed") {
          return { released: false, reconciled: true, status: "reconciled" };
        }
        return {
          released: status === "released",
          reconciled: status === "reconciled",
          status,
        };
      }

      const errorMessage =
        error instanceof Error ? error.message : String(error);

      if (!isMangoolsAmbiguousBillingError(error)) {
        await reservation.release(errorMessage);
        accounting.actualUnits = 0;
        accounting.observedUnits = 0;
        await recordMangoolsUsageEvent({
          organizationId,
          accountHash,
          projectId: options.projectId ?? null,
          reservationId,
          operationType,
          poolName,
          chargeSource,
          cacheHit: false,
          unitsConsumed: 0,
          status: "failed",
          summary: `${operationType} pre-billing failure (${poolName}): ${errorMessage}`,
        });
        return { released: true, reconciled: false, status: "released" };
      }

      // Ambiguous timeout / network drop / 5xx: NEVER blindly release or retry!
      const outcome = await reconcileMangoolsReservationAfterRequest({
        reservation,
        client: reconcileClient ?? client ?? null,
        summary: `${operationType} ambiguous failure (${poolName}): ${errorMessage}`,
        failedAfterBillable: true,
      });
      if (outcome.status === "committed") {
        return { released: false, reconciled: true, status: "reconciled" };
      }
      if (outcome.status === "reconciled") {
        return { released: false, reconciled: true, status: "reconciled" };
      }
      return { released: false, reconciled: false, status: "uncertain" };
    },
  };

  return reservation;
}

export function buildAccountHashFromKey(apiKey: string): string {
  return hashMangoolsAccountKey(apiKey);
}

/**
 * Atomically acquire a durable D1 selective-enrichment batch hold inside the
 * same physical-account budget lock (`withMangoolsBudgetLock`) used by
 * `reserveMangoolsCredits`. Checks org daily/monthly limits, physical-account
 * daily/monthly limits, global lookup caps, and live provider pool remaining
 * in one atomic critical section — zero cross-storage R2/D1 TOCTOU window and
 * zero schema migration required.
 */
export async function acquireMangoolsD1BatchHold(input: {
  organizationId: string;
  projectId?: string | null;
  accountHash: string;
  units: number;
  chargeSource: MangoolsChargeSource;
  creditSettings?: Partial<MangoolsCreditSettings>;
  providerPoolRemaining?: number | null;
  ttlMs?: number;
}): Promise<{
  holdId: string;
  backedByD1: true;
  release: () => Promise<void>;
}> {
  const units = Math.max(1, Math.floor(input.units));
  const holdId = crypto.randomUUID();
  const limitsCfg = resolvePoolLimitsFromSettings(
    "serps",
    input.creditSettings,
  );

  await withMangoolsBudgetLock(input.accountHash, async () => {
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + (input.ttlMs ?? 10 * 60 * 1000),
    ).toISOString();

    const [orgSpend, acctSpend] = await Promise.all([
      getSpendSummaryFromStore(input.organizationId, now),
      getAccountSpendSummaryFromStore(input.accountHash, now),
    ]);

    const serpsDailyInUse = Math.max(
      orgSpend.byPool.serps.dailySpent +
        orgSpend.byPool.serps.dailyReserved +
        orgSpend.byPool.serps.dailyUncertain,
      acctSpend.byPool.serps.dailySpent +
        acctSpend.byPool.serps.dailyReserved +
        acctSpend.byPool.serps.dailyUncertain,
    );
    const serpsMonthlyInUse = Math.max(
      orgSpend.byPool.serps.monthlySpent +
        orgSpend.byPool.serps.monthlyReserved +
        orgSpend.byPool.serps.monthlyUncertain,
      acctSpend.byPool.serps.monthlySpent +
        acctSpend.byPool.serps.monthlyReserved +
        acctSpend.byPool.serps.monthlyUncertain,
    );
    const lookupDailyInUse = Math.max(
      orgSpend.byCategory.lookup.dailySpent +
        orgSpend.byCategory.lookup.dailyReserved +
        orgSpend.byCategory.lookup.dailyUncertain,
      acctSpend.byCategory.lookup.dailySpent +
        acctSpend.byCategory.lookup.dailyReserved +
        acctSpend.byCategory.lookup.dailyUncertain,
    );
    const lookupMonthlyInUse = Math.max(
      orgSpend.byCategory.lookup.monthlySpent +
        orgSpend.byCategory.lookup.monthlyReserved +
        orgSpend.byCategory.lookup.monthlyUncertain,
      acctSpend.byCategory.lookup.monthlySpent +
        acctSpend.byCategory.lookup.monthlyReserved +
        acctSpend.byCategory.lookup.monthlyUncertain,
    );

    const maxAllowedByBudget = Math.max(
      0,
      Math.min(
        limitsCfg.poolDailyLimit - serpsDailyInUse,
        limitsCfg.poolMonthlyLimit - serpsMonthlyInUse,
        limitsCfg.globalDailyLimit - lookupDailyInUse,
        limitsCfg.globalMonthlyLimit - lookupMonthlyInUse,
        input.providerPoolRemaining != null
          ? input.providerPoolRemaining - acctSpend.byPool.serps.monthlyReserved
          : Number.POSITIVE_INFINITY,
      ),
    );

    if (units > maxAllowedByBudget) {
      throw new MangoolsQuotaError(
        `Concurrent Mangools enrichment batch would exceed remaining budget (${units} requested > ${maxAllowedByBudget} remaining across org/account limits).`,
        { remaining: maxAllowedByBudget, pool: "serps" },
      );
    }

    await insertReservationRow({
      id: holdId,
      organizationId: input.organizationId,
      accountHash: input.accountHash,
      projectId: input.projectId ?? null,
      operationType: "serp_lookup",
      poolName: "serps",
      chargeSource: input.chargeSource,
      reservedUnits: units,
      requestFingerprint: `${MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX}${holdId}`,
      limitsBeforeJson: null,
      dayKey: getDayKey(now),
      monthKey: getMonthKey(now),
      expiresAt,
      nowIso,
    });
  });

  let released = false;
  return {
    holdId,
    backedByD1: true,
    release: async () => {
      if (released) return;
      released = true;
      await withMangoolsBudgetLock(input.accountHash, async () => {
        await releaseBatchHoldReservationRow({
          holdId,
          reason: "Selective Mangools batch completed or stopped",
          nowIso: new Date().toISOString(),
        });
      });
    },
  };
}

export async function getActiveMangoolsD1BatchHoldUnits(input: {
  accountHash: string;
  organizationId?: string | null;
  excludeHoldId?: string | null;
}): Promise<number> {
  return getActiveBatchHoldUnitsFromStore(input);
}

export { hasMangoolsDurableDb };

/**
 * Compare two normalized quota snapshots for one pool and decide whether the
 * observed delta can be attributed to the single accounted request.
 * External activity (quota resets, remaining counts that INCREASED, negative
 * per-pool drops) is never attributed to the request — it yields an explicit
 * discrepancy classification instead.
 *
 * A `null -> positive` resetInSeconds transition is the FIRST consumption
 * initiating the monthly pool timer, NOT a quota reset (live evidence
 * 2026-11: 2000 -> 1728 with resetInSeconds null -> 447399 was a normal
 * 272-unit deduction, previously misclassified as quota_reset_detected). It
 * counts as normal consumption only when EVERY remaining counter decreased
 * monotonically — any increase (including per-pool increases) is external
 * activity, and a genuine reset requires BOTH timers to be non-null with the
 * after-timer strictly greater.
 */
export function computeMangoolsQuotaSnapshotDelta(
  before: MangoolsNormalizedPoolStatus | null,
  after: MangoolsNormalizedPoolStatus,
): MangoolsQuotaDeltaReconciliation {
  if (!before) {
    return {
      observedDelta: 0,
      welcomeDelta: 0,
      dailyDelta: 0,
      resetSecondsJump: false,
      remainingIncrease: false,
      discrepancy: "external_pool_activity",
    };
  }

  const welcomeDelta = before.welcomeRemaining - after.welcomeRemaining;
  const dailyDelta = before.dailyRemaining - after.dailyRemaining;
  const observedDelta = welcomeDelta + dailyDelta;
  const remainingIncrease = after.remaining > before.remaining;

  // First consumption initiating the monthly pool timer (resetInSeconds null ->
  // positive while all pools decreased) is normal consumption, never a reset.
  // A genuine quota reset requires a previous (non-null) timer that JUMPED:
  // both snapshots must carry reset timers and the after timer must exceed
  // the before timer. A null -> value transition (timer started) never counts.
  const resetSecondsJump =
    before.resetInSeconds !== null &&
    after.resetInSeconds !== null &&
    after.resetInSeconds > before.resetInSeconds;

  let discrepancy: MangoolsQuotaDeltaReconciliation["discrepancy"] = null;
  if (remainingIncrease) {
    discrepancy = "external_quota_increase";
  } else if (resetSecondsJump) {
    discrepancy = "quota_reset_detected";
  } else if (welcomeDelta < 0 || dailyDelta < 0) {
    discrepancy = "external_pool_activity";
  }

  return {
    observedDelta,
    welcomeDelta,
    dailyDelta,
    resetSecondsJump,
    remainingIncrease,
    // `timerInitiatedByFirstConsumption` is normal consumption: discrepancy
    // stays null and the observed delta is attributed to the accounted
    // request like any other monotonic deduction.
    discrepancy,
  };
}

function tripMangoolsCircuitBreaker(input: {
  organizationId: string;
  accountHash: string;
  projectId?: string | null;
  reason: string;
}): void {
  openProviderCircuit(
    {
      provider: "mangools",
      organizationId: input.organizationId,
      projectId: input.projectId ?? null,
      credentialFingerprint: input.accountHash,
    },
    sanitizeMangoolsLog(input.reason),
  );
  console.warn(
    `[mangools] circuit breaker OPENED (fail closed): ${sanitizeMangoolsLog(input.reason)}`,
  );
}

export type MangoolsReconciliationOutcome = {
  status: "committed" | "released" | "uncertain" | "reconciled";
  observedDelta: number | null;
  actualUnits: number | null;
  discrepancy: string | null;
  breakerTripped: boolean;
};

/**
 * Post-request quota reconciliation for ONE accounted reservation.
 * ALWAYS fetches the post-request snapshot (`limits_after_json` persisted even
 * on success), computes the observed welcome/daily delta, and classifies
 * uncertainty without overwriting `reservedUnits`. Over-deductions beyond the
 * reserved worst case trip the Mangools circuit breaker (fail closed).
 */
export async function reconcileMangoolsReservationAfterRequest(input: {
  reservation: MangoolsReservation;
  client: MangoolsClient | null;
  summary?: string;
  failedAfterBillable?: boolean;
}): Promise<MangoolsReconciliationOutcome> {
  const { reservation, client } = input;
  const accounting = reservation.accounting;
  const baseSummary =
    input.summary ?? `${reservation.operationType} (${reservation.poolName})`;
  const nowIso = new Date().toISOString();

  if (reservation.status === "committed" || reservation.status === "released") {
    return {
      status: reservation.status,
      observedDelta: null,
      actualUnits:
        reservation.status === "committed" ? accounting.actualUnits : 0,
      discrepancy: null,
      breakerTripped: false,
    };
  }

  let limitsAfter: MangoolsLimitsSummary | null = null;
  try {
    if (client) {
      limitsAfter = await client.getLimits();
    }
  } catch (err) {
    limitsAfter = null;
    const message =
      err instanceof Error ? sanitizeMangoolsLog(err.message) : String(err);
    accounting.actualUnits = null;
    accounting.observedUnits = null;
    reservation.status = "uncertain";
    reservation.verifiedConsumption = accounting.reservedUnits;
    // Post-request snapshot failed: explicitly uncertain, hold worst-case units.
    await updateReservationStatus({
      id: reservation.reservationId,
      status: "uncertain",
      verifiedUnits: accounting.reservedUnits,
      errorMessage: `Post-request quota snapshot failed (uncertain): ${message}`,
      nowIso,
    });
    await recordMangoolsUsageEvent({
      organizationId: reservation.organizationId,
      accountHash: reservation.accountHash,
      projectId: reservation.projectId,
      reservationId: reservation.reservationId,
      operationType: reservation.operationType,
      poolName: reservation.poolName,
      chargeSource: reservation.chargeSource,
      cacheHit: false,
      unitsConsumed: accounting.reservedUnits,
      status: "uncertain",
      summary: `${baseSummary}: post-request snapshot failed (${message}); holding ${accounting.reservedUnits} reserved unit(s) pending inspection. ${formatMangoolsAccountingTrail(accounting)}`,
    });
    return {
      status: "uncertain",
      observedDelta: null,
      actualUnits: null,
      discrepancy: "post_request_snapshot_failed",
      breakerTripped: false,
    };
  }

  if (!limitsAfter) {
    // No client available for snapshot: keep deterministic in-memory truth.
    const status = input.failedAfterBillable ? "uncertain" : "committed";
    const eventStatus = status === "committed" ? "success" : status;
    const actualUnits = accounting.reservedUnits;
    reservation.status = status;
    reservation.verifiedConsumption = actualUnits;
    await updateReservationStatus({
      id: reservation.reservationId,
      status,
      verifiedUnits: actualUnits,
      nowIso,
    });
    await recordMangoolsUsageEvent({
      organizationId: reservation.organizationId,
      accountHash: reservation.accountHash,
      projectId: reservation.projectId,
      reservationId: reservation.reservationId,
      operationType: reservation.operationType,
      poolName: reservation.poolName,
      chargeSource: reservation.chargeSource,
      cacheHit: false,
      unitsConsumed: actualUnits,
      status: eventStatus,
      summary: `${baseSummary}: no snapshot client; holding ${actualUnits} reserved unit(s) as ${status}. ${formatMangoolsAccountingTrail(accounting)}`,
    });
    await recordTelemetryDeltaSafely(reservation.organizationId, {
      observedUnits: actualUnits,
      actualQuotaUnits: actualUnits,
    });
    if (input.failedAfterBillable) {
      accounting.actualUnits = null;
      accounting.observedUnits = null;
    } else {
      accounting.actualUnits = actualUnits;
      accounting.observedUnits = actualUnits;
    }
    return {
      status,
      observedDelta: null,
      actualUnits: null,
      discrepancy: null,
      breakerTripped: false,
    };
  }

  const poolsAfterJson = JSON.stringify(limitsAfter.pools);
  const beforePool =
    reservation.limitsBeforePools?.[reservation.poolName] ?? null;
  const afterPool = limitsAfter.pools[reservation.poolName];
  const delta = computeMangoolsQuotaSnapshotDelta(beforePool, afterPool);
  const expectedUnits = accounting.expectedUnits;

  // Discrepancy: observed over-deduction beyond the reserved worst case.
  if (delta.discrepancy === null && delta.observedDelta > expectedUnits) {
    delta.discrepancy = "over_deduction";
  }

  if (delta.discrepancy) {
    const isOverDeduction = delta.discrepancy === "over_deduction";
    accounting.actualUnits = null;
    accounting.observedUnits = delta.observedDelta;
    reservation.status = "uncertain";
    reservation.verifiedConsumption = accounting.reservedUnits;
    await updateReservationStatus({
      id: reservation.reservationId,
      status: "uncertain",
      verifiedUnits: accounting.reservedUnits,
      limitsAfterJson: poolsAfterJson,
      errorMessage: `Quota reconciliation discrepancy (${delta.discrepancy}): reserved=${expectedUnits}, observedDelta=${delta.observedDelta}, welcomeDelta=${delta.welcomeDelta}, dailyDelta=${delta.dailyDelta}, resetJump=${delta.resetSecondsJump}`,
      nowIso,
    });
    await recordMangoolsUsageEvent({
      organizationId: reservation.organizationId,
      accountHash: reservation.accountHash,
      projectId: reservation.projectId,
      reservationId: reservation.reservationId,
      operationType: reservation.operationType,
      poolName: reservation.poolName,
      chargeSource: reservation.chargeSource,
      cacheHit: false,
      unitsConsumed: accounting.reservedUnits,
      status: "uncertain",
      summary: `${baseSummary}: quota discrepancy (${delta.discrepancy}); reserved=${expectedUnits}, observedDelta=${delta.observedDelta} (welcome ${delta.welcomeDelta}, daily ${delta.dailyDelta}); holding ${accounting.reservedUnits} reserved unit(s) pending inspection. ${formatMangoolsAccountingTrail(accounting)}`,
    });
    await recordTelemetryDeltaSafely(reservation.organizationId, {
      observedUnits: Math.max(0, delta.observedDelta),
    });
    if (isOverDeduction) {
      tripMangoolsCircuitBreaker({
        organizationId: reservation.organizationId,
        accountHash: reservation.accountHash,
        reason: `Mangools quota over-deduction on ${reservation.operationType} (${reservation.poolName}): reserved ${expectedUnits}, observed ${delta.observedDelta}`,
      });
    }
    return {
      status: "uncertain",
      observedDelta: delta.observedDelta,
      actualUnits: null,
      discrepancy: delta.discrepancy,
      breakerTripped: isOverDeduction,
    };
  }

  // Clean reconciliation: observed delta within [0, reserved worst case].
  const actualUnits = Math.max(0, delta.observedDelta);

  // Phase B4 conservative accounting: after an ambiguous failure (client timeout,
  // network drop, 5xx), an immediate unchanged quota snapshot (observedDelta === 0)
  // does NOT prove that no delayed upstream charge can occur while the provider
  // finishes processing the in-flight request. Retain conservative `uncertain`
  // accounting holding worst-case `reservedUnits` instead of silently freeing to 0.
  if (input.failedAfterBillable && actualUnits === 0) {
    accounting.actualUnits = null;
    accounting.observedUnits = 0;
    reservation.status = "uncertain";
    reservation.verifiedConsumption = accounting.reservedUnits;
    await updateReservationStatus({
      id: reservation.reservationId,
      status: "uncertain",
      verifiedUnits: accounting.reservedUnits,
      limitsAfterJson: poolsAfterJson,
      errorMessage: `Ambiguous failure with immediate observedDelta=0: delayed upstream charge cannot be ruled out; holding ${accounting.reservedUnits} reserved unit(s) conservatively as uncertain`,
      nowIso,
    });
    await recordMangoolsUsageEvent({
      organizationId: reservation.organizationId,
      accountHash: reservation.accountHash,
      projectId: reservation.projectId,
      reservationId: reservation.reservationId,
      operationType: reservation.operationType,
      poolName: reservation.poolName,
      chargeSource: reservation.chargeSource,
      cacheHit: false,
      unitsConsumed: accounting.reservedUnits,
      status: "uncertain",
      summary: `${baseSummary}: immediate post-failure snapshot observedDelta=0 (delayed charge cannot be ruled out); holding ${accounting.reservedUnits} reserved unit(s) as uncertain. ${formatMangoolsAccountingTrail(accounting)}`,
    });
    return {
      status: "uncertain",
      observedDelta: 0,
      actualUnits: null,
      discrepancy: "ambiguous_timeout_zero_delta",
      breakerTripped: false,
    };
  }

  accounting.actualUnits = actualUnits;
  accounting.observedUnits = actualUnits;
  const finalStatus = input.failedAfterBillable ? "reconciled" : "committed";
  const eventStatus = finalStatus === "committed" ? "success" : "reconciled";
  reservation.status = finalStatus;
  reservation.verifiedConsumption = actualUnits;
  await updateReservationStatus({
    id: reservation.reservationId,
    status: finalStatus,
    verifiedUnits: actualUnits,
    limitsAfterJson: poolsAfterJson,
    errorMessage: input.failedAfterBillable
      ? `Reconciled after ambiguous failure: observedDelta=${actualUnits}`
      : null,
    nowIso,
  });
  await recordMangoolsUsageEvent({
    organizationId: reservation.organizationId,
    accountHash: reservation.accountHash,
    projectId: reservation.projectId,
    reservationId: reservation.reservationId,
    operationType: reservation.operationType,
    poolName: reservation.poolName,
    chargeSource: reservation.chargeSource,
    cacheHit: false,
    unitsConsumed: actualUnits,
    status: eventStatus,
    summary: `${baseSummary}: reserved=${expectedUnits}, observedDelta=${actualUnits} (welcome ${delta.welcomeDelta}, daily ${delta.dailyDelta}). ${formatMangoolsAccountingTrail(accounting)}`,
  });
  await recordTelemetryDeltaSafely(reservation.organizationId, {
    observedUnits: actualUnits,
    actualQuotaUnits: actualUnits,
  });
  return {
    status: finalStatus,
    observedDelta: delta.observedDelta,
    actualUnits,
    discrepancy: null,
    breakerTripped: false,
  };
}

/**
 * Bounded telemetry increment helper. Telemetry is diagnostics, never an
 * accounting source of truth: failures are swallowed so quota enforcement
 * paths cannot be affected.
 */
async function recordTelemetryDeltaSafely(
  organizationId: string,
  delta: MangoolsCacheTelemetryDelta,
): Promise<void> {
  try {
    await recordMangoolsCacheTelemetry(organizationId, delta);
  } catch {
    // Bounded telemetry must never break quota enforcement or billable calls.
  }
}

/**
 * End-to-end billable Mangools operation runner enforcing, per account span:
 * 1. account-wide quota snapshot serialization (limitsBefore -> request -> limitsAfter)
 * 2. account-aware worst-case reservation (fail closed on unknown plan/pool)
 * 3. exactly ONE billable request (zero retries by policy)
 * 4. post-request reconciliation (observed delta, uncertain states, breaker)
 */
export async function runBillableMangoolsLookup<T>(input: {
  organizationId: string;
  projectId?: string | null;
  accountHash: string;
  client: MangoolsClient;
  operationType: MangoolsOperationType;
  uniqueCompetitorCount?: number;
  targetKeywordLookups?: number;
  requestedLinkRows?: number;
  creditSettings?: Partial<MangoolsCreditSettings>;
  requestFingerprint: string;
  pacingMs?: number;
  maxWaitMs?: number;
  summary: string;
  /** Selective-batch step only: exclude the caller's own R2 worst-case hold from the active-hold cap check. */
  excludeSelectiveBatchHoldId?: string;
  /**
   * Invoked after `handleFailure` decided the reservation outcome on a thrown
   * error (never called when the reservation throws before it exists).
   * Lets selective-batch steps settle their R2 hold units exactly once:
   * uncertain keeps worst-case reserved units in D1, reconciled keeps the
   * verified actuals, everything released returns budget to the hold.
   */
  onFailure?: (
    error: unknown,
    outcome: {
      status: "released" | "uncertain" | "reconciled";
      actualUnits: number | null;
      reservedUnits: number;
    },
  ) => Promise<void>;
  execute: () => Promise<T>;
}): Promise<{
  result: T;
  reservation: MangoolsReservation;
  accounting: MangoolsBillingAccounting;
  reconciliation: MangoolsReconciliationOutcome;
}> {
  return withMangoolsAccountQuotaSpan(input.accountHash, async () => {
    const reservation = await reserveMangoolsCredits({
      organizationId: input.organizationId,
      projectId: input.projectId ?? null,
      accountHash: input.accountHash,
      operationType: input.operationType,
      uniqueCompetitorCount: input.uniqueCompetitorCount,
      targetKeywordLookups: input.targetKeywordLookups,
      requestedLinkRows: input.requestedLinkRows,
      creditSettings: input.creditSettings,
      requestFingerprint: input.requestFingerprint,
      excludeSelectiveBatchHoldId: input.excludeSelectiveBatchHoldId,
      client: input.client,
    });
    await recordTelemetryDeltaSafely(input.organizationId, {
      logicalLookups: 1,
      estimatedUnits: Math.max(
        0,
        Math.round(reservation.accounting.reservedUnits || 0),
      ),
    });

    try {
      const result = await withAccountPoolRateLimit({
        accountHash: input.accountHash,
        poolName: reservation.poolName,
        pacingMs: input.pacingMs,
        maxWaitMs: input.maxWaitMs,
        // Ensure the rate-slot lease comfortably exceeds the 45s SERP/KD upstream deadline.
        leaseMs:
          input.operationType === "serp_lookup"
            ? Math.max(60_000, MANGOOLS_SERP_TIMEOUT_MS + 15_000)
            : 30_000,
        action: async () => {
          // Counted at the actual send boundary: a rate-slot acquisition
          // failure or quota pre-check never counts as an upstream request.
          await recordTelemetryDeltaSafely(input.organizationId, {
            upstreamRequests: 1,
            billableRequests: 1,
          });
          return input.execute();
        },
      });

      const reconciliation = await reconcileMangoolsReservationAfterRequest({
        reservation,
        client: input.client,
        summary: input.summary,
      });
      return {
        result,
        reservation,
        accounting: reservation.accounting,
        reconciliation,
      };
    } catch (err) {
      const outcome = await reservation.handleFailure(err, input.client);
      if (input.onFailure) {
        await input.onFailure(err, {
          status: outcome.status,
          actualUnits: reservation.accounting.actualUnits,
          reservedUnits: reservation.accounting.reservedUnits,
        });
      }
      throw err;
    }
  });
}
