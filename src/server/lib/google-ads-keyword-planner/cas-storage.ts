import { env } from "cloudflare:workers";
import {
  getCachedWithEtag,
  putCachedIfMatch,
  setCached,
} from "@/server/lib/r2-cache";

/**
 * ETag compare-and-swap bucket storage for the planner namespace.
 *
 * Durable path: real R2 via `getCachedWithEtag` + `putCachedIfMatch`
 * (`@/server/lib/r2-cache`), stored under logical keys prefixed with
 * `google-ads-keyword-planner:`. Errors from R2 PROPAGATE — production and
 * Miniflare runs fail closed; nobody silently degrades to memory.
 *
 * Memory path: ONLY when `env.R2` is absent (isolated unit tests without a
 * Miniflare proxy). It mimics the CAS semantics with process-local state.
 */

export type CasReadResult = { data: unknown; etag: string | null };

export type CasBucket = {
  read(): Promise<CasReadResult>;
  casWrite(
    data: unknown,
    expectedEtag: string | null,
    ttlSeconds: number,
  ): Promise<boolean>;
  overwrite(data: unknown, ttlSeconds: number): Promise<void>;
};

export function plannerR2Available(): boolean {
  try {
    return Boolean(env.R2);
  } catch {
    return false;
  }
}

type MemoryEntry = { data: unknown; etag: string };

const memoryBuckets = new Map<string, MemoryEntry>();
let memoryEtagSequence = 0;

export function resetPlannerCasMemoryForTests(): void {
  memoryBuckets.clear();
  memoryEtagSequence = 0;
}

const R2_TTL_CEILING_SECONDS = 5 * 365 * 24 * 60 * 60;

export function getPlannerCasBucket(key: string): CasBucket {
  if (!plannerR2Available()) {
    return {
      read: async () => {
        const entry = memoryBuckets.get(key);
        return entry
          ? { data: entry.data, etag: entry.etag }
          : { data: null, etag: null };
      },
      casWrite: async (data, expectedEtag, ttlSeconds) => {
        const entry = memoryBuckets.get(key);
        if (expectedEtag === null) {
          if (entry) return false;
        } else if (!entry || entry.etag !== expectedEtag) {
          return false;
        }
        memoryEtagSequence += 1;
        memoryBuckets.set(key, {
          data: { payload: data, __ttlSeconds: ttlSeconds },
          etag: `mem-etag-${memoryEtagSequence}`,
        });
        return true;
      },
      overwrite: async (data, ttlSeconds) => {
        memoryEtagSequence += 1;
        memoryBuckets.set(key, {
          data: { payload: data, __ttlSeconds: ttlSeconds },
          etag: `mem-etag-${memoryEtagSequence}`,
        });
      },
    };
  }
  return {
    read: () => getCachedWithEtag(key),
    casWrite: async (data, expectedEtag, ttlSeconds) =>
      putCachedIfMatch(
        key,
        data,
        Math.min(ttlSeconds, R2_TTL_CEILING_SECONDS),
        expectedEtag,
      ),
    overwrite: async (data, ttlSeconds) => {
      await setCached(key, data, Math.min(ttlSeconds, R2_TTL_CEILING_SECONDS));
    },
  };
}
