import { z } from "zod";
import {
  DEFAULT_EXCHANGE_RATE_PROVIDER,
  EXCHANGE_RATE_PROVIDER_IDS,
  fetchExchangeRateSnapshot,
  type ExchangeRateProviderId,
  type ExchangeRateSnapshot,
  type FetchExchangeRateSnapshotInput,
} from "./exchange-rate-provider";

/**
 * Independent R2 cache namespace for verified FX snapshots:
 *   fresh snapshot key:   `seo:currency:rates:<provider>:<baseCurrency>`
 *   durable last-known key: `seo:currency:rates:last-known:<provider>:<baseCurrency>`
 *
 * The namespace is entirely separate from the legacy `dataforseo-cache/` and
 * `google-ads-keyword-planner:` prefixes. When a refresh cannot reach the
 * network (kill switch off, E2E mode, transport failure) the durable
 * last-known snapshot is served STRICTLY from cache with `status: "stale"` —
 * the fallback itself never touches the network.
 *
 * Storage is dual-path exactly like the planner CAS storage: real R2 through
 * `cloudflare:workers` env when a binding exists, plus a process-local Map
 * fallback for isolated Vitest runs without a Miniflare proxy. Errors from
 * real R2 reads/writes PROPAGATE (fail closed); only the R2-availability
 * probe itself degrades to the memory bucket.
 */

const FRESH_KEY_PREFIX = "seo:currency:rates:";
const LAST_KNOWN_KEY_PREFIX = "seo:currency:rates:last-known:";
export const SEO_CURRENCY_LAST_KNOWN_TTL_SECONDS = 90 * 86400;
export const SEO_CURRENCY_DEFAULT_TTL_SECONDS = 86_400;

export type ExchangeRateCacheStatus = "fresh" | "stale" | "unavailable";

export type CachedExchangeRateSnapshot = {
  status: ExchangeRateCacheStatus;
  snapshot: ExchangeRateSnapshot | null;
  isStale: boolean;
};

const snapshotSchema = z.object({
  provider: z.enum(EXCHANGE_RATE_PROVIDER_IDS),
  baseCurrency: z.string().min(3).max(8),
  rates: z.record(z.string(), z.number()),
  rateTimestamp: z.string().min(4),
  fetchedAt: z.string().min(4),
});

function clampTtlSeconds(ttlSeconds: number | undefined): number {
  if (ttlSeconds === undefined) return SEO_CURRENCY_DEFAULT_TTL_SECONDS;
  return Math.min(7 * 86_400, Math.max(3_600, Math.round(ttlSeconds)));
}

function buildFreshKey(providerId: string, baseCurrency: string): string {
  return `${FRESH_KEY_PREFIX}${providerId}:${baseCurrency.toUpperCase()}`;
}

function buildLastKnownKey(providerId: string, baseCurrency: string): string {
  return `${LAST_KNOWN_KEY_PREFIX}${providerId}:${baseCurrency.toUpperCase()}`;
}

type MemoryEntry = { data: unknown; expiresAt: number };
const memoryBuckets = new Map<string, MemoryEntry>();

/** Test-only: clears the process-local fallback so suites start clean. */
export function resetSeoCurrencyCacheForTests(): void {
  memoryBuckets.clear();
}

type R2BucketBinding = {
  get(key: string): Promise<{
    text: () => Promise<string>;
    customMetadata?: Record<string, string>;
  } | null>;
  put(
    key: string,
    body: string,
    options: {
      httpMetadata?: { contentType: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
};

function isR2BucketBinding(value: unknown): value is R2BucketBinding {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<R2BucketBinding>;
  return (
    typeof candidate.get === "function" && typeof candidate.put === "function"
  );
}

/**
 * Late-bound `cloudflare:workers` env (same policy as `runtime-env`): the
 * dynamic import lets plain Vitest runs fall back to the memory bucket
 * instead of failing module evaluation, and re-checking per call honors
 * beforeAll-attached Miniflare proxies.
 */
export async function probeSeoCurrencyR2Binding(): Promise<R2BucketBinding | null> {
  try {
    const mod = await import("cloudflare:workers");
    const candidate: unknown = Reflect.get(mod.env, "R2");
    return isR2BucketBinding(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

type SimpleBucket = {
  read(): Promise<unknown>;
  write(data: unknown, ttlSeconds: number): Promise<void>;
};

function memoryBucket(key: string): SimpleBucket {
  return {
    read: async () => {
      const entry = memoryBuckets.get(key);
      if (!entry) return null;
      if (entry.expiresAt <= Date.now()) return null;
      return entry.data;
    },
    write: async (data, ttlSeconds) => {
      memoryBuckets.set(key, {
        data,
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
    },
  };
}

function r2Bucket(binding: R2BucketBinding, key: string): SimpleBucket {
  return {
    read: async () => {
      const object = await binding.get(key);
      if (!object) return null;
      const expiresAt = object.customMetadata?.expiresAt;
      if (expiresAt && Date.parse(expiresAt) < Date.now()) return null;
      try {
        const parsed: unknown = JSON.parse(await object.text());
        return parsed;
      } catch {
        return null;
      }
    },
    write: async (data, ttlSeconds) => {
      await binding.put(key, JSON.stringify(data), {
        httpMetadata: { contentType: "application/json" },
        customMetadata: {
          expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
        },
      });
    },
  };
}

/** Dual-path bucket: real R2 when a binding exists, memory otherwise. The
 *  binding probe runs per call so late-bound test proxies are honored. */
async function getSeoCurrencyBucket(key: string): Promise<SimpleBucket> {
  const binding = await probeSeoCurrencyR2Binding();
  return binding ? r2Bucket(binding, key) : memoryBucket(key);
}

function parseSnapshot(data: unknown): ExchangeRateSnapshot | null {
  const parsed = snapshotSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

/** STRICTLY cache-first read. Zero network access, ever. */
export async function getCachedExchangeRateSnapshot(input: {
  providerId: string;
  baseCurrency: string;
  ttlSeconds?: number;
  now?: Date;
}): Promise<CachedExchangeRateSnapshot> {
  const now = input.now ?? new Date();
  const ttlSeconds = clampTtlSeconds(input.ttlSeconds);
  const key = buildFreshKey(input.providerId, input.baseCurrency);
  const lastKnownKey = buildLastKnownKey(input.providerId, input.baseCurrency);
  try {
    const freshRaw = await (await getSeoCurrencyBucket(key)).read();
    const fresh = freshRaw === null ? null : parseSnapshot(freshRaw);
    if (fresh && isSnapshotFresh(fresh, ttlSeconds, now)) {
      return { status: "fresh", snapshot: fresh, isStale: false };
    }
    const lastKnown = parseSnapshot(
      await (await getSeoCurrencyBucket(lastKnownKey)).read(),
    );
    if (lastKnown) {
      return { status: "stale", snapshot: lastKnown, isStale: true };
    }
  } catch {
    // Storage trouble must never break reads: fail closed to unavailable.
    return { status: "unavailable", snapshot: null, isStale: false };
  }
  return { status: "unavailable", snapshot: null, isStale: false };
}

function isSnapshotFresh(
  snapshot: ExchangeRateSnapshot,
  ttlSeconds: number,
  now: Date,
): boolean {
  const fetched = Date.parse(snapshot.fetchedAt);
  if (!Number.isFinite(fetched)) return false;
  return now.getTime() - fetched <= ttlSeconds * 1000;
}

/** Persists a verified snapshot into BOTH cache rows: the fresh key is
 *  governed by the configured TTL, the last-known key by the long 90-day
 *  retention so stale fallback always has a source. Failures propagate. */
export async function storeExchangeRateSnapshot(input: {
  providerId: string;
  baseCurrency: string;
  snapshot: ExchangeRateSnapshot;
  ttlSeconds?: number;
}): Promise<void> {
  const ttlSeconds = clampTtlSeconds(input.ttlSeconds);
  const freshKey = buildFreshKey(input.providerId, input.baseCurrency);
  const lastKnownKey = buildLastKnownKey(input.providerId, input.baseCurrency);
  await (
    await getSeoCurrencyBucket(freshKey)
  ).write(input.snapshot, ttlSeconds);
  await (
    await getSeoCurrencyBucket(lastKnownKey)
  ).write(input.snapshot, SEO_CURRENCY_LAST_KNOWN_TTL_SECONDS);
}

export type RefreshExchangeRateSnapshotInput = {
  providerId?: ExchangeRateProviderId;
  baseCurrency: string;
  ttlSeconds?: number;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
};

/**
 * Cache-first orchestration: fresh cache wins WITHOUT a single network byte;
 * on miss, exactly ONE provider fetch attempt is made (no retries, no
 * cross-provider fallback); on transport failure the previously read cache
 * result (stale from last-known, or unavailable) is returned as-is.
 */
export async function refreshExchangeRateSnapshot(
  input: RefreshExchangeRateSnapshotInput,
): Promise<CachedExchangeRateSnapshot> {
  const providerId: ExchangeRateProviderId =
    input.providerId ?? DEFAULT_EXCHANGE_RATE_PROVIDER;
  const cached = await getCachedExchangeRateSnapshot({
    providerId,
    baseCurrency: input.baseCurrency,
    ttlSeconds: input.ttlSeconds,
    now: input.now,
  });
  if (cached.status === "fresh") return cached;

  const fetchInput: FetchExchangeRateSnapshotInput = {
    providerId,
    baseCurrency: input.baseCurrency,
    timeoutMs: input.timeoutMs,
    now: input.now,
  };
  const snapshot = await fetchExchangeRateSnapshot(
    input.fetchFn === undefined
      ? fetchInput
      : { ...fetchInput, fetchFn: input.fetchFn },
  );
  if (!snapshot) return cached;
  await storeExchangeRateSnapshot({
    providerId,
    baseCurrency: input.baseCurrency,
    snapshot,
    ttlSeconds: input.ttlSeconds,
  });
  return { status: "fresh", snapshot, isStale: false };
}
