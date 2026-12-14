import { env } from "cloudflare:workers";
import { sortBy } from "remeda";
import { isProtectedSeRankingBillingPayload } from "./billing-protection-persistence";

/**
 * Cache TTL constants in seconds.
 */
export const CACHE_TTL = {
  /** Related keyword research results */
  researchResult: 86400,
  /** AI provider model catalogs (OpenRouter models endpoint) */
  aiModels: 43200,
} as const;

const CACHE_PREFIX = "dataforseo-cache/";

/**
 * Build a deterministic cache key from an endpoint slug and input params.
 * Uses a SHA-256 digest for stability across runtimes.
 */
export async function buildCacheKey(
  prefix: string,
  params: Record<string, unknown>,
): Promise<string> {
  const raw = JSON.stringify(
    Object.fromEntries(sortBy(Object.entries(params), ([key]) => key)),
  );

  return `${prefix}:${await sha256Hex(raw)}`;
}

/**
 * Get a cached JSON value from R2. Returns null on miss or expiry.
 * Callers should validate the shape with Zod before trusting it — schema
 * drift between writes and reads is otherwise silent.
 */
export async function getCached(key: string): Promise<unknown> {
  const obj = await env.R2.get(`${CACHE_PREFIX}${key}`);
  if (!obj) return null;

  const expiresAt = obj.customMetadata?.expiresAt;
  if (expiresAt && Date.parse(expiresAt) < Date.now()) return null;

  try {
    return JSON.parse(await obj.text());
  } catch {
    return null;
  }
}

/**
 * Get a cached JSON value IGNORING expiry (stale fallback, spec 007).
 * R2 TTLs here are soft metadata — expired objects persist — so a failed
 * refresh can still serve the previous value as stale instead of nothing.
 * Returns null on miss or corrupt JSON. Callers MUST validate the shape
 * with Zod and mark served values stale; never present them as fresh.
 */
export async function getStaleCached(key: string): Promise<unknown> {
  const obj = await env.R2.get(`${CACHE_PREFIX}${key}`);
  if (!obj) return null;

  try {
    return JSON.parse(await obj.text());
  } catch {
    return null;
  }
}

/**
 * Store a JSON value in R2 with a soft TTL via custom metadata.
 */
export async function setCached<T>(
  key: string,
  data: T,
  ttlSeconds: number,
): Promise<void> {
  await env.R2.put(`${CACHE_PREFIX}${key}`, JSON.stringify(data), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: {
      expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    },
  });
}

/**
 * Explicitly remove a cached object from R2 (used for cache purge / retention cleanup).
 */
export async function deleteCached(key: string): Promise<void> {
  await env.R2.delete(`${CACHE_PREFIX}${key}`);
}

/**
 * Feature-detect a usable R2 binding in this runtime. Real Cloudflare Workers
 * and miniflare runtimes always return `true`, so callers treat R2 ETag-CAS as
 * authoritative (fail-closed); hermetic unit tests that stub
 * `cloudflare:workers` with `env: {}` get `false` and fall back to isolated
 * in-memory CAS storage instead.
 */
export function hasR2Binding(): boolean {
  return Boolean(
    env?.R2 &&
    typeof env.R2.get === "function" &&
    typeof env.R2.put === "function",
  );
}

/**
 * Read a JSON value together with its R2 ETag for optimistic concurrency
 * (compare-and-swap). Expiry is honoured exactly like `getCached`: an expired
 * object is reported as a miss, so callers never resurrect stale state.
 * The ETag is still returned on an expiry/corrupt-JSON miss so a caller can
 * CAS-replace the object if it owns the lifecycle.
 */
export async function getCachedWithEtag(
  key: string,
): Promise<{ data: unknown; etag: string | null }> {
  const obj = await env.R2.get(`${CACHE_PREFIX}${key}`);
  if (!obj) return { data: null, etag: null };

  const expiresAt = obj.customMetadata?.expiresAt;
  const expired = Boolean(expiresAt && Date.parse(expiresAt) < Date.now());

  try {
    const parsed: unknown = JSON.parse(await obj.text());
    if (expired && !isProtectedSeRankingBillingPayload(key, parsed)) {
      return { data: null, etag: obj.etag };
    }
    return { data: parsed, etag: obj.etag };
  } catch {
    return { data: null, etag: obj.etag };
  }
}

/**
 * Atomically write a JSON value only when the current object matches
 * `expectedEtag`. Pass `null` to require that the key does not exist yet
 * (`etagDoesNotMatch: "*"`). Returns `false` when another writer won the race
 * or the expected object is gone; callers must treat that as a conflict and
 * re-read instead of overwriting.
 */
export async function putCachedIfMatch<T>(
  key: string,
  data: T,
  ttlSeconds: number,
  expectedEtag: string | null,
): Promise<boolean> {
  const putResult = await env.R2.put(
    `${CACHE_PREFIX}${key}`,
    JSON.stringify(data),
    {
      onlyIf:
        expectedEtag === null
          ? { etagDoesNotMatch: "*" }
          : { etagMatches: expectedEtag },
      httpMetadata: { contentType: "application/json" },
      customMetadata:
        Number.isFinite(ttlSeconds) && ttlSeconds > 0
          ? {
              expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
            }
          : {},
    },
  );
  return Boolean(putResult);
}

/**
 * Compute a deterministic SHA-256 digest for cache keys.
 */
async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );

  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
