import { z } from "zod";
import {
  KeywordPlannerQuotaError,
  type KeywordPlannerUsageEvent,
} from "./types";
import { getPlannerCasBucket } from "./cas-storage";

/**
 * Ledger storage core for the durable physical-operation quota repository.
 * Two independent CAS namespaces:
 *  - CUSTOMER ledger `google-ads-keyword-planner:ledger:<customerQuotaKey>`:
 *    budget + rate-limit spacing for the physical Ads customer.
 *  - CLOUD PROJECT ledger `google-ads-keyword-planner:cloud-ledger:<cloudProjectQuotaKey>`:
 *    this provider's local independent accounting of its own daily/monthly
 *    operations attributed to the OAuth Cloud project. It does NOT claim
 *    exclusive control of Google's shared upstream Cloud project quota
 *    (legacy reporting or other authorized clients may also consume it).
 * Storage is R2 through ETag CAS (`getCachedWithEtag` + `putCachedIfMatch`);
 * when `env.R2` is absent (isolated unit tests) a process-local fallback
 * mimics the CAS semantics. In production and Miniflare runs, storage
 * failures propagate — the caller fails closed. Expired reservations are
 * promoted to `uncertain` by MAINTENANCE before every mutation, so
 * crashed/restarted workers never lose worst-case accounting.
 */

export const LEDGER_KEY_PREFIX = "google-ads-keyword-planner:ledger:";
export const CLOUD_LEDGER_KEY_PREFIX =
  "google-ads-keyword-planner:cloud-ledger:";
export const LEDGER_TTL_SECONDS = 100 * 24 * 60 * 60;
/** Bounded CAS retries; exhausted retries surface as a quota error. */
export const LEDGER_CAS_MAX_ATTEMPTS = 10;
export const RESERVATION_TTL_MS_DEFAULT = 120_000;
export const EVENTS_MAX = 100;

export type LedgerBucket = { operations: number; uncertainOperations: number };

export type LedgerInFlight = {
  reservationId: string;
  organizationId: string;
  projectId: string | null;
  operationType: string;
  operationsReserved: number;
  status: "reserved" | "uncertain";
  keywordCount: number;
  reservedAt: string;
  expiresAt: string;
  /** Auth-context attribution only (never a quota key). */
  authContextHash: string;
  /** Non-secret Cloud project identity recorded on the reservation. */
  cloudProjectContext: string;
};

export type LedgerState = {
  ledgerVersion: 1;
  accountHash: string;
  daily: Record<string, LedgerBucket>;
  monthly: Record<string, LedgerBucket>;
  inFlight: Record<string, LedgerInFlight>;
  lastDispatchedAt: string | null;
  events: KeywordPlannerUsageEvent[];
  updatedAt: string;
};

export function buildKeywordPlannerLedgerKey(accountHash: string): string {
  return buildKeywordPlannerCustomerLedgerKey(accountHash);
}

export function buildKeywordPlannerCustomerLedgerKey(
  customerQuotaKey: string,
): string {
  return `${LEDGER_KEY_PREFIX}${customerQuotaKey}`;
}

export function buildKeywordPlannerCloudLedgerKey(
  cloudProjectQuotaKey: string,
): string {
  return `${CLOUD_LEDGER_KEY_PREFIX}${cloudProjectQuotaKey}`;
}

export function keywordPlannerDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function keywordPlannerMonthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

export function emptyLedgerBucket(): LedgerBucket {
  return { operations: 0, uncertainOperations: 0 };
}

const bucketSchema = z.object({
  operations: z.number().min(0),
  uncertainOperations: z.number().min(0),
});
const inFlightSchema = z.object({
  reservationId: z.string().min(1),
  organizationId: z.string().min(1),
  projectId: z.string().nullable(),
  operationType: z.string().min(1),
  operationsReserved: z.number().int().min(1).max(5),
  status: z.enum(["reserved", "uncertain"]),
  keywordCount: z.number().int().min(0),
  reservedAt: z.string(),
  expiresAt: z.string(),
  // Lenient defaults so ledgers persisted before identity-splitting still parse.
  authContextHash: z.string().default(""),
  cloudProjectContext: z.string().default(""),
});
const ledgerSchema = z.object({
  ledgerVersion: z.literal(1),
  accountHash: z.string().min(1),
  daily: z.record(z.string(), bucketSchema),
  monthly: z.record(z.string(), bucketSchema),
  inFlight: z.record(z.string(), inFlightSchema),
  lastDispatchedAt: z.string().nullable(),
  events: z.array(
    z.object({
      timestamp: z.string(),
      organizationId: z.string(),
      projectId: z.string().nullable(),
      operationType: z.string(),
      status: z.enum([
        "reserved",
        "committed",
        "released",
        "uncertain",
        "promoted",
      ]),
      operationsReserved: z.number().int().min(0),
      operationsCommitted: z.number().int().min(0),
      keywordCount: z.number().int().min(0),
      summary: z.string().max(500),
      authContextHash: z.string().default(""),
      cloudProjectContext: z.string().default(""),
    }),
  ),
  updatedAt: z.string(),
});

function emptyState(accountHash: string, now: Date): LedgerState {
  return {
    ledgerVersion: 1,
    accountHash,
    daily: {},
    monthly: {},
    inFlight: {},
    lastDispatchedAt: null,
    events: [],
    updatedAt: now.toISOString(),
  };
}

function materializeState(
  data: unknown,
  accountHash: string,
  now: Date,
): LedgerState | null {
  const parsed = ledgerSchema.safeParse(data);
  if (!parsed.success) return null;
  const state = parsed.data as LedgerState;
  state.events = state.events.slice(0, EVENTS_MAX);
  state.updatedAt = now.toISOString();
  return state;
}

function previousMonthKey(now: Date): string {
  const previous = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
  );
  return keywordPlannerMonthKey(previous);
}

/** Expired in-flight reservations become worst-case `uncertain` holds. */
function promoteExpiredReservations(
  state: LedgerState,
  now: Date,
  promoted: KeywordPlannerUsageEvent[],
): void {
  const nowMs = now.getTime();
  for (const [id, entry] of Object.entries(state.inFlight)) {
    const expiresAtMs = Date.parse(entry.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs > nowMs) continue;
    const dayKey = keywordPlannerDayKey(now);
    const monthKey = keywordPlannerMonthKey(now);
    const daily = state.daily[dayKey] ?? emptyLedgerBucket();
    daily.uncertainOperations += entry.operationsReserved;
    state.daily[dayKey] = daily;
    const monthly = state.monthly[monthKey] ?? emptyLedgerBucket();
    monthly.uncertainOperations += entry.operationsReserved;
    state.monthly[monthKey] = monthly;
    delete state.inFlight[id];
    promoted.push({
      timestamp: now.toISOString(),
      organizationId: entry.organizationId,
      projectId: entry.projectId,
      operationType: entry.operationType,
      status: "promoted",
      operationsReserved: entry.operationsReserved,
      operationsCommitted: 0,
      keywordCount: entry.keywordCount,
      summary: "Expired reservation conservatively promoted to uncertain.",
      authContextHash: entry.authContextHash,
      cloudProjectContext: entry.cloudProjectContext,
    });
  }
}

/** Keeps the ledger bounded: current+previous day, current+previous month. */
function pruneBuckets(state: LedgerState, now: Date): void {
  const keepDays = new Set([
    keywordPlannerDayKey(now),
    keywordPlannerDayKey(new Date(now.getTime() - 86_400_000)),
  ]);
  for (const dayKey of Object.keys(state.daily)) {
    if (!keepDays.has(dayKey)) delete state.daily[dayKey];
  }
  const keepMonths = new Set([
    keywordPlannerMonthKey(now),
    previousMonthKey(now),
  ]);
  for (const monthKey of Object.keys(state.monthly)) {
    if (!keepMonths.has(monthKey)) delete state.monthly[monthKey];
  }
}

export function pushLedgerEvent(
  state: LedgerState,
  event: KeywordPlannerUsageEvent,
): void {
  state.events = [event, ...state.events].slice(0, EVENTS_MAX);
}

export type MutationOutcome<T> =
  | { refuse: string }
  | { state: LedgerState; result: T };

/**
 * One atomic read-modify-write cycle through ETag CAS. Losing writers re-read
 * the just-advanced ledger and re-evaluate (limits, spacing) before deciding.
 * `ledgerKey` selects the storage namespace (customer ledger by default; the
 * cloud-project ledger passes its own key). `accountHash` remains the
 * identity recorded INSIDE the ledger state (for the cloud ledger this is
 * the `cloudProjectQuotaKey`).
 */
export async function mutateLedger<T>(input: {
  accountHash: string;
  ledgerKey?: string;
  now: Date;
  mutation: (state: LedgerState) => MutationOutcome<T>;
}): Promise<T> {
  const storageKey =
    input.ledgerKey ?? buildKeywordPlannerLedgerKey(input.accountHash);
  const bucket = getPlannerCasBucket(storageKey);
  for (let attempt = 0; attempt < LEDGER_CAS_MAX_ATTEMPTS; attempt++) {
    const read = await bucket.read();
    const state =
      materializeState(read.data, input.accountHash, input.now) ??
      emptyState(input.accountHash, input.now);
    const promoted: KeywordPlannerUsageEvent[] = [];
    promoteExpiredReservations(state, input.now, promoted);
    pruneBuckets(state, input.now);
    for (const event of promoted) pushLedgerEvent(state, event);
    const outcome = input.mutation(state);
    if ("refuse" in outcome) throw new KeywordPlannerQuotaError(outcome.refuse);
    state.updatedAt = input.now.toISOString();
    const written = await bucket.casWrite(
      outcome.state,
      read.etag,
      LEDGER_TTL_SECONDS,
    );
    if (written) return outcome.result;
  }
  throw new KeywordPlannerQuotaError(
    "Keyword Planner ledger contention exhausted its bounded CAS retries.",
  );
}

export function buildLedgerEvent(input: {
  now: Date;
  entry: LedgerInFlight;
  status: KeywordPlannerUsageEvent["status"];
  operationsCommitted: number;
  summary: string;
}): KeywordPlannerUsageEvent {
  return {
    timestamp: input.now.toISOString(),
    organizationId: input.entry.organizationId,
    projectId: input.entry.projectId,
    operationType: input.entry.operationType,
    status: input.status,
    operationsReserved: input.entry.operationsReserved,
    operationsCommitted: input.operationsCommitted,
    keywordCount: input.entry.keywordCount,
    summary: input.summary,
    authContextHash: input.entry.authContextHash,
    cloudProjectContext: input.entry.cloudProjectContext,
  };
}
