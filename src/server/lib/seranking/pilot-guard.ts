/**
 * SE Ranking Phase 4C Live URL Authority Feasibility Pilot Guard.
 *
 * Strict 4-request fail-closed `fetch` wrapper for the 44-URL / 528-credit
 * feasibility pilot:
 *   1. GET  /v1/account/subscription      (0 credits — entitlement preflight)
 *   2. POST /v1/backlinks/authority       (440 credits — exact 44 URLs, NO `mode`)
 *   3. POST /v1/backlinks/refdomains/count (88 credits — exact 44 URLs, `mode: "url"`)
 *   4. GET  /v1/account/subscription      (0 credits — credit reconciliation)
 *
 * Safety contract:
 * - Every allow/deny decision runs BEFORE `baseFetch` (`origFetchInvoked: false`).
 * - Total cap: 4 HTTP requests max, zero automatic retries.
 * - Query-param credentials (`?apikey=`) are blocked pre-dispatch.
 * - Any failed/non-2xx billable POST latches `billableFailureLatched` (stopping
 *   further billable POSTs) while still permitting 1 safe reconciliation GET to
 *   `/v1/account/subscription` if `subscriptionDispatched < 2`.
 * - Sanitized trace records method, pathname only, endpoint kind, status, and
 *   timings — NEVER Authorization headers, API keys, or raw provider payloads.
 */
import { sanitizeSeRankingErrorSnippet, SeRankingError } from "./errors";
import {
  extractSanitizedRateLimitHeaders,
  nowMonotonicMs,
  parseRetryAfterMs,
} from "./rateLimiter";

export const SERANKING_PILOT_HTTP_LIMITS = {
  maxTotalRequests: 4,
  maxSubscriptionRequests: 2,
  maxAuthorityRequests: 1,
  maxRefdomainsRequests: 1,
  maxTargetsPerBatch: 44,
  maxBillableCredits: 528,
  maxRetries: 0,
} as const;

export const DEFAULT_SERANKING_PILOT_BASE_URL = "https://api.seranking.com";

export type SeRankingPilotEndpointKind =
  | "account_subscription"
  | "backlinks_authority"
  | "backlinks_refdomains_count"
  | "disallowed";

export type SeRankingPilotTraceStage =
  | "pre_dispatch_guard_blocked"
  | "upstream_dispatched";

export type SeRankingPilotTraceEntry = {
  index: number;
  stage: SeRankingPilotTraceStage;
  origFetchInvoked: boolean;
  method: string;
  /** URL pathname only (never credentials or full URL). */
  path: string;
  endpointKind: SeRankingPilotEndpointKind;
  httpStatus: number | null;
  durationMs: number;
  dispatchedAtUtc: string | null;
  completedAtUtc: string | null;
  dispatchedMonotonicMs: number | null;
  completedMonotonicMs: number | null;
  interRequestIntervalFromPrevCompletionMs: number | null;
  rateLimitHeaders: Record<string, string>;
  retryAfterMs: number | null;
  sanitizedErrorSnippet: string | null;
  reason: string;
};

export type SeRankingPilotCounts = {
  total: number;
  dispatched: number;
  subscriptionDispatched: number;
  authorityDispatched: number;
  refdomainsDispatched: number;
  blockedPreDispatch: number;
  blockedAfterLock: number;
  billableFailureLatched: boolean;
  subscriptionLatchedFailure: boolean;
};

export type SeRankingAuthorityPilotGuard = {
  fetch: typeof fetch;
  lock: () => void;
  isLocked: () => boolean;
  latchBillableFailure: (reason: string) => void;
  getCounts: () => SeRankingPilotCounts;
  getTrace: () => readonly SeRankingPilotTraceEntry[];
  getLimits: () => typeof SERANKING_PILOT_HTTP_LIMITS;
};

export class SeRankingPilotBlockedError extends SeRankingError {
  constructor(reason: string) {
    super(`SE RANKING PILOT GUARD BLOCKED: ${reason}`, 403);
    this.name = "SeRankingPilotBlockedError";
    this.reason = reason;
  }
  public readonly reason: string;
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function extractUrl(input: Parameters<typeof fetch>[0]): URL | null {
  try {
    if (typeof input === "string") return new URL(input);
    if (input instanceof URL) return new URL(input.href);
    return new URL(input.url);
  } catch {
    return null;
  }
}

function classifyEndpointKind(pathname: string): SeRankingPilotEndpointKind {
  if (pathname === "/v1/account/subscription") return "account_subscription";
  if (pathname === "/v1/backlinks/authority") return "backlinks_authority";
  if (pathname === "/v1/backlinks/refdomains/count") {
    return "backlinks_refdomains_count";
  }
  return "disallowed";
}

function isAllowedPostQuery(url: URL): boolean {
  if (url.search === "") return true;
  const entries = [...url.searchParams.entries()];
  return (
    entries.length === 1 &&
    entries[0][0] === "output" &&
    entries[0][1] === "json"
  );
}

function targetsMatchExpected(
  actual: unknown,
  expectedTargets: readonly string[],
): string | null {
  if (!Array.isArray(actual)) return "pilot_body_target_not_array";
  if (actual.length === 0) return "pilot_body_target_empty";
  if (actual.length > SERANKING_PILOT_HTTP_LIMITS.maxTargetsPerBatch) {
    return "pilot_body_target_exceeds_batch_cap";
  }
  if (actual.length !== expectedTargets.length) {
    return "pilot_body_target_count_mismatch";
  }
  for (let i = 0; i < expectedTargets.length; i += 1) {
    if (actual[i] !== expectedTargets[i]) {
      return "pilot_body_target_mismatch";
    }
  }
  return null;
}

function parseJsonBody(
  rawBody: Parameters<typeof fetch>[1] extends infer I
    ? I extends { body?: infer B }
      ? B
      : unknown
    : unknown,
): Record<string, unknown> | string {
  if (typeof rawBody !== "string" || rawBody.trim().length === 0) {
    return "pilot_body_missing_or_not_string";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return "pilot_body_invalid_json";
  }
  if (!isRecordLike(parsed)) return "pilot_body_not_object";
  return parsed;
}

function validatePostPayload(
  endpointKind: "backlinks_authority" | "backlinks_refdomains_count",
  rawBody: unknown,
  expectedTargets: readonly string[],
): string | null {
  const parsed = parseJsonBody(
    typeof rawBody === "string" ? rawBody : undefined,
  );
  if (typeof parsed === "string") return parsed;

  const keys = Object.keys(parsed);
  if (endpointKind === "backlinks_authority") {
    if ("mode" in parsed) return "pilot_authority_mode_param_forbidden";
    if (keys.length !== 1 || keys[0] !== "target") {
      return "pilot_authority_unexpected_body_keys";
    }
    return targetsMatchExpected(parsed.target, expectedTargets);
  }

  if (keys.length !== 2 || !("target" in parsed) || !("mode" in parsed)) {
    return "pilot_refdomains_unexpected_body_keys";
  }
  if (parsed.mode !== "url") return "pilot_refdomains_mode_must_be_url";
  return targetsMatchExpected(parsed.target, expectedTargets);
}

function makeTraceEntry(
  index: number,
  stage: SeRankingPilotTraceStage,
  origFetchInvoked: boolean,
  fields: Omit<
    SeRankingPilotTraceEntry,
    "index" | "stage" | "origFetchInvoked"
  >,
): SeRankingPilotTraceEntry {
  return { index, stage, origFetchInvoked, ...fields };
}

export function createSeRankingAuthorityPilotGuardFetch(options: {
  expectedTargets: readonly string[];
  baseUrl?: string;
  baseFetch?: typeof fetch;
}): SeRankingAuthorityPilotGuard {
  if (
    options.expectedTargets.length === 0 ||
    options.expectedTargets.length >
      SERANKING_PILOT_HTTP_LIMITS.maxTargetsPerBatch
  ) {
    throw new SeRankingPilotBlockedError(
      "pilot_invalid_expected_targets_count",
    );
  }
  const expectedTargets = [...options.expectedTargets];
  const limits = SERANKING_PILOT_HTTP_LIMITS;
  const baseUrl = (
    options.baseUrl?.trim() || DEFAULT_SERANKING_PILOT_BASE_URL
  ).replace(/\/+$/u, "");
  const allowedOrigin = new URL(baseUrl).origin;
  const baseFetch = options.baseFetch ?? globalThis.fetch.bind(globalThis);

  const trace: SeRankingPilotTraceEntry[] = [];
  let dispatchedCount = 0;
  let subscriptionDispatched = 0;
  let authorityDispatched = 0;
  let refdomainsDispatched = 0;
  let blockedPreDispatchCount = 0;
  let blockedAfterLockCount = 0;
  let locked = false;
  let billableFailureLatched = false;
  let billableFailureReason: string | null = null;
  let subscriptionLatchedFailure = false;
  let subscriptionFailureReason: string | null = null;
  let prevCompletedMonotonicMs: number | null = null;

  const recordBlock = (
    method: string,
    path: string,
    endpointKind: SeRankingPilotEndpointKind,
    reason: string,
  ): SeRankingPilotBlockedError => {
    blockedPreDispatchCount += 1;
    trace.push(
      makeTraceEntry(trace.length, "pre_dispatch_guard_blocked", false, {
        method,
        path,
        endpointKind,
        httpStatus: null,
        durationMs: 0,
        dispatchedAtUtc: null,
        completedAtUtc: null,
        dispatchedMonotonicMs: null,
        completedMonotonicMs: null,
        interRequestIntervalFromPrevCompletionMs: null,
        rateLimitHeaders: {},
        retryAfterMs: null,
        sanitizedErrorSnippet: null,
        reason,
      }),
    );
    return new SeRankingPilotBlockedError(reason);
  };

  const guardFetch: typeof fetch = async (input, init) => {
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const url = extractUrl(input);
    if (url === null) {
      throw recordBlock(
        method,
        "[unparsable]",
        "disallowed",
        "pilot_url_unparsable",
      );
    }
    const path = url.pathname;
    const endpointKind = classifyEndpointKind(path);

    if (locked) {
      blockedAfterLockCount += 1;
      throw recordBlock(method, path, endpointKind, "pilot_guard_locked");
    }
    if (dispatchedCount >= limits.maxTotalRequests) {
      throw recordBlock(
        method,
        path,
        endpointKind,
        "pilot_total_request_cap_exhausted",
      );
    }
    if (url.origin !== allowedOrigin) {
      throw recordBlock(
        method,
        path,
        "disallowed",
        `pilot_origin_blocked:${url.origin}`,
      );
    }
    if (url.searchParams.has("apikey")) {
      throw recordBlock(
        method,
        path,
        endpointKind,
        "pilot_credential_in_url_blocked",
      );
    }
    if (endpointKind === "disallowed") {
      throw recordBlock(method, path, "disallowed", "pilot_endpoint_blocked");
    }

    if (endpointKind === "account_subscription") {
      if (method !== "GET") {
        throw recordBlock(
          method,
          path,
          endpointKind,
          "pilot_subscription_method_not_get",
        );
      }
      if (url.search !== "") {
        throw recordBlock(
          method,
          path,
          endpointKind,
          "pilot_subscription_query_not_allowed",
        );
      }
      if (subscriptionLatchedFailure) {
        throw recordBlock(
          method,
          path,
          endpointKind,
          `pilot_subscription_failed_latched:${subscriptionFailureReason ?? "unknown"}`,
        );
      }
      if (subscriptionDispatched >= limits.maxSubscriptionRequests) {
        throw recordBlock(
          method,
          path,
          endpointKind,
          "pilot_subscription_cap_exhausted",
        );
      }
      subscriptionDispatched += 1;
    } else {
      if (billableFailureLatched) {
        throw recordBlock(
          method,
          path,
          endpointKind,
          `pilot_billable_blocked_after_failure:${billableFailureReason ?? "unknown"}`,
        );
      }
      if (method !== "POST") {
        throw recordBlock(
          method,
          path,
          endpointKind,
          "pilot_billable_method_not_post",
        );
      }
      if (!isAllowedPostQuery(url)) {
        throw recordBlock(
          method,
          path,
          endpointKind,
          "pilot_billable_query_not_allowed",
        );
      }
      const bodyViolation = validatePostPayload(
        endpointKind,
        init?.body,
        expectedTargets,
      );
      if (bodyViolation !== null) {
        throw recordBlock(method, path, endpointKind, bodyViolation);
      }
      if (endpointKind === "backlinks_authority") {
        if (authorityDispatched >= limits.maxAuthorityRequests) {
          throw recordBlock(
            method,
            path,
            endpointKind,
            "pilot_authority_cap_exhausted",
          );
        }
        authorityDispatched += 1;
      } else {
        if (refdomainsDispatched >= limits.maxRefdomainsRequests) {
          throw recordBlock(
            method,
            path,
            endpointKind,
            "pilot_refdomains_cap_exhausted",
          );
        }
        refdomainsDispatched += 1;
      }
    }

    dispatchedCount += 1;
    const dispatchedAtMonotonicMs = nowMonotonicMs();
    const dispatchedAtUtc = new Date().toISOString();
    const intervalFromPrevCompletionMs =
      prevCompletedMonotonicMs !== null
        ? Math.max(
            0,
            Math.round(
              (dispatchedAtMonotonicMs - prevCompletedMonotonicMs) * 100,
            ) / 100,
          )
        : null;
    try {
      const response = await baseFetch(input, init);
      const completedAtMonotonicMs = nowMonotonicMs();
      const completedAtUtc = new Date().toISOString();
      prevCompletedMonotonicMs = completedAtMonotonicMs;
      const httpStatus = response.status;
      const rateLimitHeaders = extractSanitizedRateLimitHeaders(
        response.headers,
      );
      const retryAfterMs = parseRetryAfterMs(
        response.headers.get("retry-after"),
      );
      const durationMs = Math.max(
        0,
        Math.round(completedAtMonotonicMs - dispatchedAtMonotonicMs),
      );
      let sanitizedErrorSnippet: string | null = null;
      let reason = "pilot_request_dispatched";
      if (!response.ok) {
        reason = `upstream_http_${httpStatus}`;
        const rawErrText = await response
          .clone()
          .text()
          .catch(() => null);
        sanitizedErrorSnippet = sanitizeSeRankingErrorSnippet(rawErrText);
        if (endpointKind === "account_subscription") {
          subscriptionLatchedFailure = true;
          subscriptionFailureReason = reason;
        }
        billableFailureLatched = true;
        billableFailureReason = reason;
      }
      trace.push(
        makeTraceEntry(trace.length, "upstream_dispatched", true, {
          method,
          path,
          endpointKind,
          httpStatus,
          durationMs,
          dispatchedAtUtc,
          completedAtUtc,
          dispatchedMonotonicMs:
            Math.round(dispatchedAtMonotonicMs * 100) / 100,
          completedMonotonicMs: Math.round(completedAtMonotonicMs * 100) / 100,
          interRequestIntervalFromPrevCompletionMs:
            intervalFromPrevCompletionMs,
          rateLimitHeaders,
          retryAfterMs,
          sanitizedErrorSnippet,
          reason,
        }),
      );
      return response;
    } catch (error) {
      const completedAtMonotonicMs = nowMonotonicMs();
      const completedAtUtc = new Date().toISOString();
      prevCompletedMonotonicMs = completedAtMonotonicMs;
      const errReason = `upstream_throw:${error instanceof Error ? error.name : "unknown"}`;
      if (endpointKind === "account_subscription") {
        subscriptionLatchedFailure = true;
        subscriptionFailureReason = errReason;
      }
      billableFailureLatched = true;
      billableFailureReason = errReason;
      trace.push(
        makeTraceEntry(trace.length, "upstream_dispatched", true, {
          method,
          path,
          endpointKind,
          httpStatus: null,
          durationMs: Math.max(
            0,
            Math.round(completedAtMonotonicMs - dispatchedAtMonotonicMs),
          ),
          dispatchedAtUtc,
          completedAtUtc,
          dispatchedMonotonicMs:
            Math.round(dispatchedAtMonotonicMs * 100) / 100,
          completedMonotonicMs: Math.round(completedAtMonotonicMs * 100) / 100,
          interRequestIntervalFromPrevCompletionMs:
            intervalFromPrevCompletionMs,
          rateLimitHeaders: {},
          retryAfterMs: null,
          sanitizedErrorSnippet: sanitizeSeRankingErrorSnippet(
            error instanceof Error ? error.message : String(error),
          ),
          reason: errReason,
        }),
      );
      throw error;
    }
  };

  return {
    fetch: guardFetch,
    lock: () => {
      locked = true;
    },
    isLocked: () => locked,
    latchBillableFailure: (reason: string) => {
      billableFailureLatched = true;
      billableFailureReason = reason;
    },
    getCounts: () => ({
      total: dispatchedCount + blockedPreDispatchCount,
      dispatched: dispatchedCount,
      subscriptionDispatched,
      authorityDispatched,
      refdomainsDispatched,
      blockedPreDispatch: blockedPreDispatchCount,
      blockedAfterLock: blockedAfterLockCount,
      billableFailureLatched,
      subscriptionLatchedFailure,
    }),
    getTrace: () => trace,
    getLimits: () => limits,
  };
}
