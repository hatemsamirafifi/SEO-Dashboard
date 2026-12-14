/**
 * SE Ranking Data API entitlement preflight guard (Phase 4A).
 *
 * Strict one-shot guard around `fetch` for a ZERO-credit entitlement check:
 * exactly ONE `GET /v1/account/subscription` request to the SE Ranking Data
 * API origin is ever allowed, with zero retries and no other endpoints. It
 * exists so the licensing/entitlement gate (Engine C stays
 * `inactive_blocked`, `numericKd: null` pending written provider
 * confirmation) can be evaluated WITHOUT spending credits or touching
 * backlinks / rank-tracking endpoints.
 *
 * Safety contract:
 * - Every allow/deny decision happens BEFORE `baseFetch` (stage
 *   `pre_dispatch_guard_blocked`, `origFetchInvoked: false`).
 * - `SERANKING_PREFLIGHT_HTTP_LIMITS.maxTotalRequests === 1`: after the one
 *   allowed dispatch any further attempt is blocked pre-dispatch.
 * - Zero retries: any thrown error or non-2xx response latches a terminal
 *   failure; every subsequent attempt is blocked pre-dispatch.
 * - `lock()` blocks all further HTTP attempts pre-dispatch.
 * - The sanitized trace records method, path, status and timings only —
 *   Authorization headers, API keys and credential material are NEVER
 *   logged or returned.
 * - The HTTP 200 JSON body is transiently inspected (via a clone, so the
 *   caller still reads its own body once) and BOTH scrubbed (secret-like
 *   values replaced) and schema-parsed forms are captured.
 */
import { seRankingSubscriptionSchema } from "./schemas";
import type { SeRankingSubscription } from "./types";
import { SeRankingError } from "./errors";

/** Hard entitlement-preflight HTTP limits (one free request, no retries). */
export const SERANKING_PREFLIGHT_HTTP_LIMITS = {
  maxTotalRequests: 1,
  maxCredits: 0,
  maxRetries: 0,
  allowedPath: "/v1/account/subscription",
} as const;

export const DEFAULT_SERANKING_PREFLIGHT_BASE_URL = "https://api.seranking.com";

export type SeRankingPreflightStage =
  | "pre_dispatch_guard_blocked"
  | "upstream_dispatched";

export type SeRankingPreflightTraceEntry = {
  /** Monotonic index over every fetch attempt on this guard. */
  index: number;
  stage: SeRankingPreflightStage;
  /** `true` only when the underlying fetch was actually invoked. */
  origFetchInvoked: boolean;
  method: string;
  /** URL pathname only (never the full URL with credentials or query). */
  path: string;
  httpStatus: number | null;
  durationMs: number;
  /** Structured reason string — never contains header or credential material. */
  reason: string;
};

export type SeRankingEntitlementSnapshot = {
  httpStatus: number;
  /** Top-level keys of the provider JSON (structural entitlement overview). */
  topLevelKeys: string[];
  /** Full provider JSON with secret-like values replaced by "[scrubbed]". */
  scrubbedBody: unknown;
  /** Names of keys whose values were scrubbed (names only, never values). */
  scrubbedSecretKeys: string[];
  /** `seRankingSubscriptionSchema.parse` of the raw provider JSON. */
  parsed: SeRankingSubscription | null;
  /** Schema error message when the snapshot could not be parsed. */
  parsedError: string | null;
};

export type SeRankingPreflightCounts = {
  total: number;
  dispatched: number;
  blockedPreDispatch: number;
  blockedAfterLock: number;
  latchedFailures: number;
};

export type SeRankingEntitlementPreflightGuard = {
  fetch: typeof fetch;
  /** Permanently blocks all further HTTP attempts pre-dispatch. */
  lock: () => void;
  isLocked: () => boolean;
  getCounts: () => SeRankingPreflightCounts;
  getTrace: () => readonly SeRankingPreflightTraceEntry[];
  getEntitlementSnapshot: () => SeRankingEntitlementSnapshot | null;
  getLimits: () => typeof SERANKING_PREFLIGHT_HTTP_LIMITS;
};

export class SeRankingPreflightBlockedError extends SeRankingError {
  constructor(reason: string) {
    super(`SE RANKING PREFLIGHT GUARD BLOCKED: ${reason}`, 403);
    this.name = "SeRankingPreflightBlockedError";
    this.reason = reason;
  }
  public readonly reason: string;
}

const SECRET_LIKE_KEY_PATTERN =
  /(authorization|token|api[-_]?key|secret|password|credential|cookie)/iu;

const SNAPSHOT_MAX_DEPTH = 6;

function scrubSecretLookingValues(
  value: unknown,
  depth: number,
  scrubbedKeys: Set<string>,
): unknown {
  if (Array.isArray(value)) {
    if (depth >= SNAPSHOT_MAX_DEPTH) return "[depth-capped]";
    return value.map((entry) =>
      scrubSecretLookingValues(entry, depth + 1, scrubbedKeys),
    );
  }
  if (isRecordLike(value)) {
    if (depth >= SNAPSHOT_MAX_DEPTH) return "[depth-capped]";
    const clone: Record<string, unknown> = {};
    for (const [key, fieldValue] of Object.entries(value)) {
      if (SECRET_LIKE_KEY_PATTERN.test(key)) {
        scrubbedKeys.add(key);
        clone[key] = "[scrubbed]";
        continue;
      }
      clone[key] = scrubSecretLookingValues(
        fieldValue,
        depth + 1,
        scrubbedKeys,
      );
    }
    return clone;
  }
  return value;
}

/** Returns the request URL, or `null` when the input is not a parsable absolute URL. */
function extractRequestUrl(input: Parameters<typeof fetch>[0]): URL | null {
  try {
    if (typeof input === "string") return new URL(input);
    if (input instanceof URL) return new URL(input.href);
    return new URL(input.url);
  } catch {
    return null;
  }
}

/** Narrow record check used for the entitlement snapshot (no casts). */
function isRecordLike(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createSeRankingEntitlementPreflightGuardFetch(options?: {
  baseUrl?: string;
  baseFetch?: typeof fetch;
}): SeRankingEntitlementPreflightGuard {
  const limits = SERANKING_PREFLIGHT_HTTP_LIMITS;
  const baseUrl = (
    options?.baseUrl?.trim() || DEFAULT_SERANKING_PREFLIGHT_BASE_URL
  ).replace(/\/+$/u, "");
  const allowedOrigin = new URL(baseUrl).origin;
  const baseFetch = options?.baseFetch ?? globalThis.fetch.bind(globalThis);

  const trace: SeRankingPreflightTraceEntry[] = [];
  let dispatchedCount = 0;
  let blockedPreDispatchCount = 0;
  let blockedAfterLockCount = 0;
  let latchedFailures = 0;
  let locked = false;
  let latchedFailureReason: string | null = null;
  let entitlementSnapshot: SeRankingEntitlementSnapshot | null = null;

  /**
   * Records a pre-dispatch block (counters + trace) WITHOUT throwing, so call
   * sites use an explicit `throw blockedError(...)` — plain throw statements
   * keep TypeScript's control-flow analysis exact.
   */
  const blockedError = (
    method: string,
    path: string,
    reason: string,
  ): SeRankingPreflightBlockedError => {
    blockedPreDispatchCount += 1;
    trace.push({
      index: trace.length,
      stage: "pre_dispatch_guard_blocked",
      origFetchInvoked: false,
      method,
      path,
      httpStatus: null,
      durationMs: 0,
      reason,
    });
    return new SeRankingPreflightBlockedError(reason);
  };

  const guardFetch: typeof fetch = async (input, init) => {
    const startedAt = Date.now();
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const url = extractRequestUrl(input);
    if (url === null) {
      throw blockedError(method, "[unparsable]", "preflight_url_unparsable");
    }
    const path = `${url.pathname}${url.search}`;

    // 1) Lock: after lock() no HTTP attempt is possible.
    if (locked) {
      blockedAfterLockCount += 1;
      throw blockedError(method, path, "preflight_guard_locked");
    }
    // 2) Terminal failure latch: zero retries — one failure ends the preflight.
    if (latchedFailureReason !== null) {
      throw blockedError(
        method,
        path,
        `preflight_failed_latched:${latchedFailureReason}`,
      );
    }
    // 3) Hard 1-request cap.
    if (dispatchedCount >= limits.maxTotalRequests) {
      throw blockedError(method, path, "preflight_request_cap_exhausted");
    }
    // 4) Method: GET only.
    if (method !== "GET") {
      throw blockedError(method, path, "preflight_method_blocked_not_get");
    }
    // 5) Origin: exact SE Ranking Data API origin (never any other provider).
    if (url.origin !== allowedOrigin) {
      throw blockedError(
        method,
        path,
        `preflight_origin_blocked:${url.origin}`,
      );
    }
    // 6) Path: exactly /v1/account/subscription (no query, no variant). This
    // blocks /v1/backlinks/authority, /v1/backlinks/refdomains/count,
    // /v1/backlinks/metrics, rank-tracking endpoints and everything else
    // BEFORE any dispatch.
    if (url.pathname !== limits.allowedPath || url.search !== "") {
      throw blockedError(
        method,
        path,
        "preflight_path_blocked_not_entitlement",
      );
    }

    dispatchedCount += 1;
    try {
      const response = await baseFetch(input, init);
      const httpStatus = response.status;
      if (!response.ok) {
        latchedFailures += 1;
        latchedFailureReason = `upstream_http_${httpStatus}`;
        trace.push({
          index: trace.length,
          stage: "upstream_dispatched",
          origFetchInvoked: true,
          method,
          path,
          httpStatus,
          durationMs: Date.now() - startedAt,
          reason: latchedFailureReason,
        });
        return response;
      }

      // Transient entitlement inspection via a clone: the caller keeps its
      // own unread body stream; we parse a scrubbed copy for the snapshot.
      try {
        const clonedForSnapshot = response.clone();
        const rawBody: unknown = await clonedForSnapshot.json();
        const scrubbedKeys = new Set<string>();
        const scrubbedBody = scrubSecretLookingValues(rawBody, 0, scrubbedKeys);
        const topLevelKeys = isRecordLike(rawBody) ? Object.keys(rawBody) : [];
        let parsed: SeRankingSubscription | null = null;
        let parsedError: string | null = null;
        try {
          parsed = seRankingSubscriptionSchema.parse(rawBody);
        } catch (schemaError) {
          parsedError =
            schemaError instanceof Error
              ? `subscription_schema_parse_failed:${schemaError.name}`
              : "subscription_schema_parse_failed";
        }
        entitlementSnapshot = {
          httpStatus,
          topLevelKeys,
          scrubbedBody,
          scrubbedSecretKeys: [...scrubbedKeys],
          parsed,
          parsedError,
        };
      } catch (snapshotError) {
        entitlementSnapshot = {
          httpStatus,
          topLevelKeys: [],
          scrubbedBody: null,
          scrubbedSecretKeys: [],
          parsed: null,
          parsedError:
            snapshotError instanceof Error
              ? `entitlement_snapshot_unparseable:${snapshotError.name}`
              : "entitlement_snapshot_unparseable",
        };
      }

      trace.push({
        index: trace.length,
        stage: "upstream_dispatched",
        origFetchInvoked: true,
        method,
        path,
        httpStatus,
        durationMs: Date.now() - startedAt,
        reason: "entitlement_preflight_dispatched",
      });
      return response;
    } catch (error) {
      // Upstream throw: latch failure (zero retries) and rethrow the ORIGINAL
      // error so the caller's classifier keeps working. Only the error NAME is
      // recorded — never message bodies that might embed provider payloads.
      latchedFailures += 1;
      latchedFailureReason = `upstream_throw:${error instanceof Error ? error.name : "unknown"}`;
      trace.push({
        index: trace.length,
        stage: "upstream_dispatched",
        origFetchInvoked: true,
        method,
        path,
        httpStatus: null,
        durationMs: Date.now() - startedAt,
        reason: latchedFailureReason,
      });
      throw error;
    }
  };

  return {
    fetch: guardFetch,
    lock: () => {
      locked = true;
    },
    isLocked: () => locked,
    getCounts: () => ({
      total: dispatchedCount + blockedPreDispatchCount,
      dispatched: dispatchedCount,
      blockedPreDispatch: blockedPreDispatchCount,
      blockedAfterLock: blockedAfterLockCount,
      latchedFailures,
    }),
    getTrace: () => trace,
    getEntitlementSnapshot: () => entitlementSnapshot,
    getLimits: () => limits,
  };
}
