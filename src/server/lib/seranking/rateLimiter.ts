import { SeRankingError } from "./errors";
import {
  extractSanitizedRateLimitHeaders,
  nowMonotonicMs,
  parseRetryAfterMs,
  resolveEffectiveRps,
  SERANKING_PLAN_MAX_RPS,
  type RateLimiterCoordinator,
  type RateLimiterLease,
  type RateLimiterOptions,
  type RateLimiterReleaseInfo,
  type SeRankingAccountPlanClass,
} from "./rate-limit-policy";
import {
  CloudflareDoRateLimiterCoordinator,
  SeRankingRateLimiter,
} from "./rate-limiter-do";

export {
  CloudflareDoRateLimiterCoordinator,
  extractSanitizedRateLimitHeaders,
  nowMonotonicMs,
  parseRetryAfterMs,
  resolveEffectiveRps,
  SERANKING_PLAN_MAX_RPS,
  SeRankingRateLimiter,
  type RateLimiterCoordinator,
  type RateLimiterLease,
  type RateLimiterOptions,
  type RateLimiterReleaseInfo,
  type SeRankingAccountPlanClass,
};

export async function getApiKeyFingerprint(apiKey: string): Promise<string> {
  const payload = new TextEncoder().encode(apiKey.trim());
  const digest = await crypto.subtle.digest("SHA-256", payload);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

type TurnWaiter = {
  resolve: () => void;
  reject: (err: Error) => void;
  settled: boolean;
};

type KeyLimiterState = {
  nextAllowedTime: number;
  queueLength: number;
  planClass: SeRankingAccountPlanClass;
  nextAllowedMonotonicMs: number;
  retryAfterUntilMonotonicMs: number;
  inFlight: boolean;
  waiters: TurnWaiter[];
};

function createEmptyKeyState(): KeyLimiterState {
  return {
    nextAllowedTime: 0,
    queueLength: 0,
    planClass: "unknown",
    nextAllowedMonotonicMs: 0,
    retryAfterUntilMonotonicMs: 0,
    inFlight: false,
    waiters: [],
  };
}

function waitDelayWithAbort(
  delayMs: number,
  record: KeyLimiterState,
  signal?: AbortSignal,
): Promise<void> {
  if (delayMs <= 0) return Promise.resolve();
  record.queueLength += 1;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      record.queueLength = Math.max(0, record.queueLength - 1);
      reject(
        new SeRankingError(
          "Request aborted while waiting in rate limit queue",
          499,
        ),
      );
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      record.queueLength = Math.max(0, record.queueLength - 1);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function waitForInFlightTurn(
  record: KeyLimiterState,
  maxQueue: number,
  signal?: AbortSignal,
): Promise<void> {
  if (!record.inFlight) {
    record.inFlight = true;
    return Promise.resolve();
  }
  if (record.waiters.length + record.queueLength >= maxQueue) {
    return Promise.reject(
      new SeRankingError(
        `Rate limit queue capacity reached (max ${maxQueue} concurrent requests). Try again later.`,
        429,
      ),
    );
  }
  record.queueLength += 1;
  return new Promise<void>((resolve, reject) => {
    const waiter: TurnWaiter = {
      settled: false,
      resolve: () => {
        if (waiter.settled) return;
        waiter.settled = true;
        signal?.removeEventListener("abort", onAbort);
        record.queueLength = Math.max(0, record.queueLength - 1);
        resolve();
      },
      reject: (err: Error) => {
        if (waiter.settled) return;
        waiter.settled = true;
        signal?.removeEventListener("abort", onAbort);
        record.queueLength = Math.max(0, record.queueLength - 1);
        reject(err);
      },
    };
    const onAbort = () => {
      const idx = record.waiters.indexOf(waiter);
      if (idx >= 0) record.waiters.splice(idx, 1);
      waiter.reject(
        new SeRankingError(
          "Request aborted while waiting in rate limit queue",
          499,
        ),
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    record.waiters.push(waiter);
  });
}

function handOffInFlightTurn(record: KeyLimiterState): void {
  while (record.waiters.length > 0) {
    const next = record.waiters.shift();
    if (next && !next.settled) {
      // Keep record.inFlight = true across direct FIFO handoff.
      next.resolve();
      return;
    }
  }
  record.inFlight = false;
}

export class InMemoryRateLimiterCoordinator implements RateLimiterCoordinator {
  private readonly state = new Map<string, KeyLimiterState>();
  private readonly maxQueue: number;

  constructor(maxQueue = 50) {
    this.maxQueue = maxQueue;
  }

  private getOrCreate(keyFingerprint: string): KeyLimiterState {
    let record = this.state.get(keyFingerprint);
    if (!record) {
      record = createEmptyKeyState();
      this.state.set(keyFingerprint, record);
    }
    return record;
  }

  setAccountPlanClass(
    keyFingerprint: string,
    planClass: SeRankingAccountPlanClass,
  ): void {
    this.getOrCreate(keyFingerprint).planClass = planClass;
  }

  getAccountPlanClass(keyFingerprint: string): SeRankingAccountPlanClass {
    return this.state.get(keyFingerprint)?.planClass ?? "unknown";
  }

  getQueueLength(keyFingerprint: string): number {
    return this.state.get(keyFingerprint)?.queueLength ?? 0;
  }

  reset(keyFingerprint?: string): void {
    if (keyFingerprint) {
      this.state.delete(keyFingerprint);
    } else {
      this.state.clear();
    }
  }

  async acquire(
    keyFingerprint: string,
    options?: RateLimiterOptions,
  ): Promise<void> {
    if (options?.signal?.aborted) {
      throw new SeRankingError(
        "Request aborted before acquiring rate limit slot",
        499,
      );
    }
    const record = this.getOrCreate(keyFingerprint);
    const now = Date.now();
    const baseTime = Math.max(now, record.nextAllowedTime);
    if (baseTime > now && record.queueLength >= this.maxQueue) {
      throw new SeRankingError(
        `Rate limit queue capacity reached (max ${this.maxQueue} concurrent requests). Try again later.`,
        429,
      );
    }
    const effectiveRps = resolveEffectiveRps(
      options?.planClass ?? record.planClass,
      options?.rps,
    );
    const minIntervalMs = Math.round(1000 / effectiveRps);
    const timeoutMs = options?.timeoutMs ?? 30000;
    const delay = baseTime - now;
    if (delay > timeoutMs) {
      throw new SeRankingError(
        `SE Ranking request timed out in rate limit queue: wait time (${delay}ms) exceeds timeout (${timeoutMs}ms)`,
        504,
      );
    }
    record.nextAllowedTime = baseTime + minIntervalMs;
    await waitDelayWithAbort(delay, record, options?.signal);
  }

  async acquireLease(
    keyFingerprint: string,
    options?: RateLimiterOptions,
  ): Promise<RateLimiterLease> {
    if (options?.signal?.aborted) {
      throw new SeRankingError(
        "Request aborted before acquiring rate limit slot",
        499,
      );
    }
    const record = this.getOrCreate(keyFingerprint);
    const effectivePlan = options?.planClass ?? record.planClass;
    const effectiveRps = resolveEffectiveRps(effectivePlan, options?.rps);
    const rollingIntervalMs = Math.ceil(1000 / effectiveRps);
    const timeoutMs = options?.timeoutMs ?? 30000;
    const serialize = options?.serializeInFlight ?? true;

    if (serialize) {
      await waitForInFlightTurn(record, this.maxQueue, options?.signal);
    }

    const startMonotonic = nowMonotonicMs();
    try {
      if (options?.signal?.aborted) {
        throw new SeRankingError(
          "Request aborted before acquiring rate limit slot",
          499,
        );
      }
      const earliest = Math.max(
        record.nextAllowedMonotonicMs,
        record.retryAfterUntilMonotonicMs,
      );
      const delay = Math.max(0, Math.ceil(earliest - startMonotonic));
      if (delay > timeoutMs) {
        throw new SeRankingError(
          `SE Ranking request timed out in rate limit queue: wait time (${delay}ms) exceeds timeout (${timeoutMs}ms)`,
          504,
        );
      }
      if (!serialize) {
        record.nextAllowedMonotonicMs = Math.max(
          record.nextAllowedMonotonicMs,
          startMonotonic + delay + rollingIntervalMs,
        );
      }
      await waitDelayWithAbort(delay, record, options?.signal);

      const acquiredAt = nowMonotonicMs();
      record.nextAllowedMonotonicMs = Math.max(
        record.nextAllowedMonotonicMs,
        acquiredAt + rollingIntervalMs,
      );

      let released = false;
      return {
        acquiredAtMonotonicMs: acquiredAt,
        waitedMs: Math.max(0, acquiredAt - startMonotonic),
        release: (info?: RateLimiterReleaseInfo) => {
          if (released) return;
          released = true;
          const completedAt = nowMonotonicMs();
          const defaultPostMs = effectiveRps <= 1 ? rollingIntervalMs : 0;
          const postCompletionMs = Math.max(
            0,
            info?.minPostCompletionMs ??
              options?.minPostCompletionMs ??
              defaultPostMs,
          );
          if (typeof info?.retryAfterMs === "number" && info.retryAfterMs > 0) {
            record.retryAfterUntilMonotonicMs = Math.max(
              record.retryAfterUntilMonotonicMs,
              completedAt + info.retryAfterMs,
            );
          }
          record.nextAllowedMonotonicMs = Math.max(
            record.nextAllowedMonotonicMs,
            completedAt + postCompletionMs,
            record.retryAfterUntilMonotonicMs,
          );
          if (serialize) handOffInFlightTurn(record);
        },
      };
    } catch (error) {
      if (serialize) handOffInFlightTurn(record);
      throw error;
    }
  }
}

// Global process-wide coordinator instance for in-memory fallback
export const globalInMemoryRateLimiter = new InMemoryRateLimiterCoordinator(50);

/**
 * Returns the effective rate limiter coordinator for the current execution runtime:
 * - Uses Cloudflare Durable Object if env.SE_RANKING_RATE_LIMITER is bound.
 * - Otherwise falls back to global in-memory queue coordinator.
 */
export function getRateLimiterCoordinator(
  customEnv?: unknown,
): RateLimiterCoordinator {
  try {
    // Check if customEnv has SE_RANKING_RATE_LIMITER
    const envObj =
      typeof customEnv === "object" && customEnv !== null
        ? (customEnv as { SE_RANKING_RATE_LIMITER?: unknown })
        : undefined;
    if (envObj?.SE_RANKING_RATE_LIMITER) {
      return new CloudflareDoRateLimiterCoordinator(
        envObj.SE_RANKING_RATE_LIMITER,
      );
    }
    // Check global cloudflare:workers env if running inside Worker runtime
    if (typeof globalThis !== "undefined") {
      // oxlint-disable-next-line typescript/no-explicit-any
      const cfEnv = (globalThis as any).__env__ || (globalThis as any).env;
      if (cfEnv?.SE_RANKING_RATE_LIMITER) {
        return new CloudflareDoRateLimiterCoordinator(
          cfEnv.SE_RANKING_RATE_LIMITER,
        );
      }
    }
  } catch {
    // Non-Cloudflare environment
  }
  return globalInMemoryRateLimiter;
}
