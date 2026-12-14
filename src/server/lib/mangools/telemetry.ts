import { getCached, setCached } from "@/server/lib/r2-cache";

/**
 * Bounded Mangools cache/request telemetry.
 *
 * Counters are persisted under ONE bounded R2 key per organization per day
 * (with an in-memory fallback when R2 is unavailable). This deliberately
 * avoids inserting `mangools_usage_events` rows on every cache hit or render:
 * cache-hit bookkeeping is a single bounded counter record, never an event
 * row. All writes are resilient: any R2 failure degrades to the memory
 * fallback and never breaks the surrounding cache read.
 */
export type MangoolsCacheTelemetryDelta = {
  /** Attempted requests to the Mangools API (including ones that failed). */
  upstreamRequests?: number;
  /** Attempts against billable (credit-consuming) Mangools endpoints. */
  billableRequests?: number;
  /** Logical intelligence lookups, whether served from cache or upstream. */
  logicalLookups?: number;
  /** Quota units verified as actually deducted (clean reconciliations). */
  actualQuotaUnits?: number;
  /** Intelligence reads served from the local cache (0 credits). */
  cacheHits?: number;
  /** Provider requests avoided because a cached result was served. */
  avoidedProviderRequests?: number;
  /** Sum of worst-case reserved units across reservations. */
  estimatedUnits?: number;
  /** Sum of observed provider deltas from post-request quota snapshots. */
  observedUnits?: number;
};

export type MangoolsCacheTelemetry = Required<MangoolsCacheTelemetryDelta> & {
  dayKey: string;
  updatedAt: string;
};

export const MANGOOLS_CACHE_HIT_TELEMETRY_DELTA: MangoolsCacheTelemetryDelta = {
  logicalLookups: 1,
  cacheHits: 1,
  avoidedProviderRequests: 1,
};

const TELEMETRY_FIELDS: readonly (keyof MangoolsCacheTelemetryDelta)[] = [
  "upstreamRequests",
  "billableRequests",
  "logicalLookups",
  "actualQuotaUnits",
  "cacheHits",
  "avoidedProviderRequests",
  "estimatedUnits",
  "observedUnits",
];

function getDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function normalizeDelta(
  delta: MangoolsCacheTelemetryDelta,
): Required<MangoolsCacheTelemetryDelta> {
  const normalized = {} as Required<MangoolsCacheTelemetryDelta>;
  for (const field of TELEMETRY_FIELDS) {
    const value = delta[field];
    normalized[field] =
      typeof value === "number" && Number.isFinite(value)
        ? Math.max(0, Math.round(value))
        : 0;
  }
  return normalized;
}

function emptyTelemetry(
  dayKey: string,
  updatedAt: string,
): MangoolsCacheTelemetry {
  return {
    ...normalizeDelta({}),
    dayKey,
    updatedAt,
  };
}

/**
 * In-memory overlay: freshest values per key, used before R2 on reads and
 * always on writes so increments survive R2 outages for the process lifetime.
 */
const memTelemetry = new Map<string, MangoolsCacheTelemetry>();

export function resetMangoolsCacheTelemetryForTests(): void {
  memTelemetry.clear();
}

function buildTelemetryKey(organizationId: string, dayKey: string): string {
  return `mangools:telemetry:day=${dayKey}:org=${organizationId}`;
}

function normalizeTelemetry(raw: unknown): MangoolsCacheTelemetry | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<MangoolsCacheTelemetry>;
  if (typeof candidate.dayKey !== "string") return null;
  const normalized = normalizeDelta(candidate);
  return {
    ...normalized,
    dayKey: candidate.dayKey,
    updatedAt:
      typeof candidate.updatedAt === "string"
        ? candidate.updatedAt
        : new Date().toISOString(),
  };
}

/**
 * Read the current-day bounded telemetry for an organization. Expired
 * previous-day records are treated as zeroed counters for today, keeping the
 * surface bounded without eagerly rewriting storage.
 */
export async function getMangoolsCacheTelemetry(
  organizationId: string,
  now = new Date(),
): Promise<MangoolsCacheTelemetry> {
  const dayKey = getDayKey(now);
  const key = buildTelemetryKey(organizationId, dayKey);
  const memoized = memTelemetry.get(key);
  if (memoized && memoized.dayKey === dayKey) return memoized;

  try {
    const stored = normalizeTelemetry(await getCached(key));
    if (stored && stored.dayKey === dayKey) {
      memTelemetry.set(key, stored);
      return stored;
    }
  } catch {
    // R2 unavailable: fall through to the zeroed in-memory record.
  }
  return emptyTelemetry(dayKey, now.toISOString());
}

/**
 * Apply a counter delta. Resilient by contract: never throws, updates the
 * in-memory overlay immediately, and best-effort persists the merged record
 * to R2 under the bounded daily key.
 */
export async function recordMangoolsCacheTelemetry(
  organizationId: string,
  delta: MangoolsCacheTelemetryDelta,
  now = new Date(),
): Promise<MangoolsCacheTelemetry> {
  const dayKey = getDayKey(now);
  const key = buildTelemetryKey(organizationId, dayKey);
  const increment = normalizeDelta(delta);

  const current = await getMangoolsCacheTelemetry(organizationId, now);

  const merged = {
    ...current,
    dayKey,
    updatedAt: now.toISOString(),
  } as MangoolsCacheTelemetry;
  for (const field of TELEMETRY_FIELDS) {
    merged[field] = current[field] + increment[field];
  }

  memTelemetry.set(key, merged);
  // Keep the in-memory overlay bounded: drop the oldest entries when large.
  if (memTelemetry.size > 500) {
    const oldest = memTelemetry.keys().next().value;
    if (oldest) memTelemetry.delete(oldest);
  }
  try {
    await setCached(key, merged, 48 * 60 * 60);
  } catch {
    // Persisting telemetry must never break the lookup that produced it.
  }
  return merged;
}
