/**
 * Account-aware rate-limit policy, Retry-After parsing, header sanitization,
 * and monotonic timing helpers for SE Ranking API transport.
 */
export type SeRankingAccountPlanClass = "trial" | "standard" | "unknown";

export const SERANKING_PLAN_MAX_RPS: Record<SeRankingAccountPlanClass, number> =
  {
    trial: 1,
    unknown: 1,
    standard: 10,
  };

export type RateLimiterOptions = {
  rps?: number;
  planClass?: SeRankingAccountPlanClass;
  minPostCompletionMs?: number;
  serializeInFlight?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type RateLimiterReleaseInfo = {
  retryAfterMs?: number | null;
  minPostCompletionMs?: number;
};

export type RateLimiterLease = {
  acquiredAtMonotonicMs: number;
  waitedMs: number;
  release(info?: RateLimiterReleaseInfo): void;
};

export interface RateLimiterCoordinator {
  acquire(keyFingerprint: string, options?: RateLimiterOptions): Promise<void>;
  acquireLease?(
    keyFingerprint: string,
    options?: RateLimiterOptions,
  ): Promise<RateLimiterLease>;
  setAccountPlanClass?(
    keyFingerprint: string,
    planClass: SeRankingAccountPlanClass,
  ): void;
  getAccountPlanClass?(keyFingerprint: string): SeRankingAccountPlanClass;
  getQueueLength?(keyFingerprint: string): number;
  reset?(keyFingerprint?: string): void;
}

const RATE_LIMIT_HEADER_PATTERN =
  /^(retry-after|x-rate-?limit-.*|rate-?limit-.*)$/iu;

export function nowMonotonicMs(): number {
  if (
    typeof performance !== "undefined" &&
    typeof performance.now === "function"
  ) {
    return performance.now();
  }
  return Date.now();
}

export function resolveEffectiveRps(
  planClass: SeRankingAccountPlanClass,
  requestedRps?: number,
): number {
  const cap =
    SERANKING_PLAN_MAX_RPS[planClass] ?? SERANKING_PLAN_MAX_RPS.unknown;
  const requested =
    typeof requestedRps === "number" &&
    Number.isFinite(requestedRps) &&
    requestedRps > 0
      ? requestedRps
      : cap === 10
        ? 10
        : 1;
  return Math.min(cap, requested);
}

export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowEpochMs = Date.now(),
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/u.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return null;
    return Math.max(0, Math.ceil(seconds * 1000));
  }
  const parsedDateMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedDateMs)) return null;
  return Math.max(0, Math.ceil(parsedDateMs - nowEpochMs));
}

export function extractSanitizedRateLimitHeaders(
  headers: Headers | Record<string, string> | null | undefined,
): Record<string, string> {
  if (!headers) return {};
  const result: Record<string, string> = {};
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      if (RATE_LIMIT_HEADER_PATTERN.test(key)) {
        result[key.toLowerCase()] = value.slice(0, 128);
      }
    });
    return result;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (RATE_LIMIT_HEADER_PATTERN.test(key) && typeof value === "string") {
      result[key.toLowerCase()] = value.slice(0, 128);
    }
  }
  return result;
}
