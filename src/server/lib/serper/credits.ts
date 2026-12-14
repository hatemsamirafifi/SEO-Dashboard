/* eslint-disable eslint/max-lines */
import { createHash } from "node:crypto";
import {
  acquireSerperRateSlot,
  consumeSerperConfirmationTokenRow,
  getSerperDayKey,
  getSerperMonthKey,
  getSerperSpendFromStore,
  insertSerperConfirmationTokenRow,
  insertSerperUsageEventRow,
  listSerperUncertainReservationsFromStore,
  listSerperUsageEventsFromStore,
  reserveSerperReservationAtomic,
  resetSerperMemoryStoreForTests,
  updateSerperReservationRow,
} from "./quotaRepository";
import {
  DEFAULT_SERPER_CREDIT_SETTINGS,
  type SerperAccountAndOrgSpend,
  type SerperAutocompleteResult,
  type SerperCreditSettings,
  type SerperOperationType,
  type SerperQuotaReservation,
  type SerperUsageEvent,
} from "./types";

const TOKEN_TTL_MS = 10 * 60 * 1000;
const RATE_MIN_SPACING_MS = 1000;

const inFlightRequests = new Map<string, Promise<unknown>>();
const reservationLocks = new Map<string, Promise<unknown>>();

export function buildSerperAccountHash(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 32);
}

export function computeSerperRequestHash(
  input: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex")
    .slice(0, 32);
}

export class SerperQuotaError extends Error {
  readonly code = "SERPER_QUOTA_EXCEEDED";
  constructor(message: string) {
    super(message);
    this.name = "SerperQuotaError";
  }
}

export async function getSerperAccountAndOrgSpendAsync(input: {
  organizationId: string;
  accountHash: string;
  now?: Date;
}): Promise<SerperAccountAndOrgSpend> {
  return getSerperSpendFromStore(input);
}

export async function getOrganizationSerperSpendAsync(
  organizationId: string,
  accountHash = "default",
  now = new Date(),
): Promise<{
  dailySpent: number;
  dailyReserved: number;
  dailyUncertain: number;
  monthlySpent: number;
  monthlyReserved: number;
  monthlyUncertain: number;
}> {
  const spend = await getSerperSpendFromStore({
    organizationId,
    accountHash,
    now,
  });
  return spend.organization;
}

export async function getSerperUsageHistory(
  organizationId: string,
  limit = 20,
): Promise<SerperUsageEvent[]> {
  return listSerperUsageEventsFromStore(organizationId, limit);
}

export async function getSerperUncertainReservations(
  organizationId: string,
  limit = 20,
): Promise<SerperQuotaReservation[]> {
  return listSerperUncertainReservationsFromStore(organizationId, limit);
}

export async function recordSerperCacheHitEvent(input: {
  organizationId: string;
  accountHash: string;
  projectId?: string | null;
  operationType: SerperOperationType;
  summary: string;
}): Promise<void> {
  const now = new Date();
  await insertSerperUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.organizationId,
    accountHash: input.accountHash,
    projectId: input.projectId ?? null,
    reservationId: null,
    operationType: input.operationType,
    unitsConsumed: 0,
    providerReportedCredits: null,
    cacheHit: true,
    status: "cache_hit",
    summary: input.summary,
    dayKey: getSerperDayKey(now),
    monthKey: getSerperMonthKey(now),
    createdAt: now.toISOString(),
  });
}

async function runSerializedByAccount<T>(
  accountHash: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = reservationLocks.get(accountHash) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(
    () => undefined,
    () => undefined,
  );
  reservationLocks.set(accountHash, cleanup);
  try {
    return await next;
  } finally {
    if (reservationLocks.get(accountHash) === cleanup) {
      reservationLocks.delete(accountHash);
    }
  }
}

export async function reserveSerperCredits(input: {
  organizationId: string;
  accountHash: string;
  projectId?: string | null;
  operationType: SerperOperationType;
  units?: number;
  requestFingerprint: string;
  confirmationToken?: string | null;
  cacheKey?: string | null;
  creditSettings?: Partial<SerperCreditSettings>;
}): Promise<SerperQuotaReservation> {
  const units = Math.max(1, input.units ?? 1);
  const dailyLimit =
    input.creditSettings?.dailyLimit ??
    DEFAULT_SERPER_CREDIT_SETTINGS.dailyLimit;
  const monthlyLimit =
    input.creditSettings?.monthlyLimit ??
    DEFAULT_SERPER_CREDIT_SETTINGS.monthlyLimit;
  const maxPerAction =
    input.creditSettings?.maxRequestsPerAction ??
    DEFAULT_SERPER_CREDIT_SETTINGS.maxRequestsPerAction;

  if (units > maxPerAction) {
    throw new SerperQuotaError(
      `Serper request exceeds maxRequestsPerAction (${units} > ${maxPerAction}).`,
    );
  }

  return runSerializedByAccount(input.accountHash, async () => {
    const now = new Date();
    const reservation: SerperQuotaReservation = {
      id: crypto.randomUUID(),
      organizationId: input.organizationId,
      accountHash: input.accountHash,
      projectId: input.projectId ?? null,
      operationType: input.operationType,
      reservedUnits: units,
      verifiedUnits: null,
      status: "reserved",
      requestFingerprint: input.requestFingerprint,
      confirmationToken: input.confirmationToken ?? null,
      cacheKey: input.cacheKey ?? null,
      errorMessage: null,
      dayKey: getSerperDayKey(now),
      monthKey: getSerperMonthKey(now),
      expiresAt: new Date(now.getTime() + 120_000).toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    const inserted = await reserveSerperReservationAtomic({
      row: reservation,
      dailyLimit,
      monthlyLimit,
    });
    if (!inserted) {
      const spend = await getSerperSpendFromStore({
        organizationId: input.organizationId,
        accountHash: input.accountHash,
        now,
      });
      const acctDailyInUse =
        spend.account.dailySpent +
        spend.account.dailyReserved +
        spend.account.dailyUncertain;
      const acctMonthlyInUse =
        spend.account.monthlySpent +
        spend.account.monthlyReserved +
        spend.account.monthlyUncertain;
      if (acctDailyInUse + units > dailyLimit) {
        throw new SerperQuotaError(
          `Serper account ${input.accountHash.slice(0, 8)} exceeded daily cap (${acctDailyInUse}/${dailyLimit}).`,
        );
      }
      throw new SerperQuotaError(
        `Serper account ${input.accountHash.slice(0, 8)} exceeded monthly cap (${acctMonthlyInUse}/${monthlyLimit}).`,
      );
    }
    return reservation;
  });
}

export async function commitSerperReservation(input: {
  reservation: SerperQuotaReservation;
  summary: string;
  providerReportedCredits?: number | null;
}): Promise<void> {
  const actualUnits =
    input.providerReportedCredits ?? input.reservation.reservedUnits;
  await updateSerperReservationRow({
    id: input.reservation.id,
    status: "committed",
    verifiedUnits: actualUnits,
  });

  const now = new Date();
  await insertSerperUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.reservation.organizationId,
    accountHash: input.reservation.accountHash,
    projectId: input.reservation.projectId,
    reservationId: input.reservation.id,
    operationType: input.reservation.operationType,
    unitsConsumed: actualUnits,
    providerReportedCredits: input.providerReportedCredits ?? null,
    cacheHit: false,
    status: "success",
    summary: input.summary,
    dayKey: input.reservation.dayKey,
    monthKey: input.reservation.monthKey,
    createdAt: now.toISOString(),
  });
}

/**
 * Mark an ambiguous failure (timeout, network error, 5xx, unparseable JSON)
 * as `uncertain` instead of blindly releasing — upstream may have charged it.
 */
export async function markSerperReservationUncertain(input: {
  reservation: SerperQuotaReservation;
  reason: string;
}): Promise<void> {
  await updateSerperReservationRow({
    id: input.reservation.id,
    status: "uncertain",
    verifiedUnits: input.reservation.reservedUnits,
    errorMessage: input.reason,
  });

  const now = new Date();
  await insertSerperUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.reservation.organizationId,
    accountHash: input.reservation.accountHash,
    projectId: input.reservation.projectId,
    reservationId: input.reservation.id,
    operationType: input.reservation.operationType,
    unitsConsumed: input.reservation.reservedUnits,
    providerReportedCredits: null,
    cacheHit: false,
    status: "uncertain",
    summary: `Uncertain outcome (${input.reason}); holding ${input.reservation.reservedUnits} reserved unit(s).`,
    dayKey: input.reservation.dayKey,
    monthKey: input.reservation.monthKey,
    createdAt: now.toISOString(),
  });
}

/**
 * Determine whether an upstream HTTP error proves that zero Serper credits were
 * consumed. Never rely exclusively on HTTP status codes (bare 401/403/429 with
 * HTML or generic/empty bodies must remain `uncertain`).
 */
export function hasVerifiedSerperNonChargeEvidence(input: {
  status: number | null;
  body: string;
  code?: string;
}): boolean {
  if (input.status === null) return false;
  if (![400, 401, 402, 403, 429].includes(input.status)) return false;
  const trimmed = input.body.trim();
  if (!trimmed || /^\s*</.test(trimmed)) return false;

  let messageText = trimmed;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "message" in parsed &&
      typeof (parsed as { message?: unknown }).message === "string"
    ) {
      messageText = (parsed as { message: string }).message;
    }
  } catch {
    // Non-JSON plain text body: still requires explicit non-charge message below
  }

  if (input.status === 401 || input.status === 403) {
    return /unauthoriz|invalid api key|forbidden|authentication/i.test(
      messageText,
    );
  }
  if (input.status === 400 || input.status === 402) {
    return /not enough credits|insufficient|quota exhausted|credit/i.test(
      messageText,
    );
  }
  return /too many requests|rate limit|not enough credits|insufficient|quota exhausted|credit/i.test(
    messageText,
  );
}

/**
 * Release a reservation ONLY when reliable evidence proves no billable request
 * was dispatched or charged (e.g. deterministic 401/403/402 before dispatch).
 */
export async function releaseSerperReservation(
  reservationId: string,
  reason = "Verified non-billable / pre-dispatch failure",
): Promise<void> {
  await updateSerperReservationRow({
    id: reservationId,
    status: "released",
    verifiedUnits: 0,
    errorMessage: reason,
  });
}

export async function reconcileSerperUncertainReservation(input: {
  reservationId: string;
  verifiedUnits: number;
  auditNote: string;
}): Promise<boolean> {
  return updateSerperReservationRow({
    id: input.reservationId,
    status: "reconciled",
    verifiedUnits: Math.max(0, input.verifiedUnits),
    errorMessage: input.auditNote,
  });
}

export async function issueSerperConfirmationToken(input: {
  organizationId: string;
  projectId?: string | null;
  accountHash: string;
  operationType: SerperOperationType;
  requestHash: string;
  estimatedCost: number;
}): Promise<string> {
  const token = crypto.randomUUID();
  await insertSerperConfirmationTokenRow({
    token,
    organizationId: input.organizationId,
    projectId: input.projectId ?? "",
    accountHash: input.accountHash,
    operationType: input.operationType,
    requestHash: input.requestHash,
    estimatedCost: input.estimatedCost,
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
  });
  return token;
}

export async function verifyAndConsumeSerperConfirmationToken(input: {
  token?: string | null;
  organizationId: string;
  projectId?: string | null;
  accountHash: string;
  operationType: SerperOperationType;
  requestHash: string;
}): Promise<void> {
  if (!input.token) {
    throw new Error("Explicit user confirmation token is required.");
  }
  const res = await consumeSerperConfirmationTokenRow({
    token: input.token,
    organizationId: input.organizationId,
    projectId: input.projectId ?? "",
    accountHash: input.accountHash,
    operationType: input.operationType,
    requestHash: input.requestHash,
  });
  if (!res.ok) {
    throw new Error(res.reason);
  }
}

export async function deduplicateSerperRequest<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = fn().finally(() => {
    inFlightRequests.delete(key);
  });
  inFlightRequests.set(key, promise);
  return promise;
}

export async function enforceSerperRateSpacing(
  accountHash: string,
  endpoint = "autocomplete",
  minSpacingMs = RATE_MIN_SPACING_MS,
): Promise<void> {
  await acquireSerperRateSlot(accountHash, endpoint, minSpacingMs);
}

export function buildSerperAutocompleteCacheKey(input: {
  organizationId: string;
  accountHash: string;
  gl: string;
  hl: string;
  normalizedQuery: string;
}): string {
  const qHash = createHash("sha256")
    .update(input.normalizedQuery)
    .digest("hex")
    .slice(0, 24);
  return `serper:autocomplete:org=${input.organizationId}:acct=${input.accountHash}:gl=${input.gl}:hl=${input.hl}:q=${qHash}`;
}

export async function getCachedSerperAutocomplete(
  cacheKey: string,
): Promise<SerperAutocompleteResult | null> {
  try {
    const { getCached } = await import("@/server/lib/r2-cache");
    const cached = (await getCached(
      cacheKey,
    )) as SerperAutocompleteResult | null;
    return cached && typeof cached === "object"
      ? { ...cached, fromCache: true }
      : null;
  } catch {
    return null;
  }
}

/**
 * Cache-only lookup that returns fresh entries with `isStale: false` and
 * preserves expired entries via `getStaleCached` with `isStale: true` (0 credits).
 * Never presents stale evidence as fresh.
 */
export async function getCachedOrStaleSerperAutocomplete(
  cacheKey: string,
): Promise<{ result: SerperAutocompleteResult; isStale: boolean } | null> {
  try {
    const { getCached, getStaleCached } = await import("@/server/lib/r2-cache");
    const fresh = (await getCached(
      cacheKey,
    )) as SerperAutocompleteResult | null;
    if (fresh && typeof fresh === "object") {
      return { result: { ...fresh, fromCache: true }, isStale: false };
    }
    const stale = (await getStaleCached(
      cacheKey,
    )) as SerperAutocompleteResult | null;
    if (stale && typeof stale === "object") {
      return { result: { ...stale, fromCache: true }, isStale: true };
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveCachedSerperAutocomplete(
  cacheKey: string,
  result: SerperAutocompleteResult,
  ttlSeconds = DEFAULT_SERPER_CREDIT_SETTINGS.cacheTtlSeconds,
): Promise<void> {
  try {
    const { setCached } = await import("@/server/lib/r2-cache");
    await setCached(cacheKey, { ...result, fromCache: true }, ttlSeconds);
  } catch {
    // best-effort cache persistence
  }
}

export function resetSerperCreditStateForTests(): void {
  resetSerperMemoryStoreForTests();
  inFlightRequests.clear();
  reservationLocks.clear();
}
