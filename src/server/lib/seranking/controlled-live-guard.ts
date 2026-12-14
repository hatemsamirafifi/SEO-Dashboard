/**
 * Pre-dispatch HTTP guard for one controlled single-target SE Ranking authority
 * resumption run (max 4 total HTTP requests: up to 3 subscription checks and 1
 * `POST /v1/backlinks/authority` request for 1 exact target, 0 retries).
 */
import {
  SeRankingCreditExhaustedError,
  sanitizeSeRankingErrorSnippet,
} from "./errors";
import {
  extractSanitizedRateLimitHeaders,
  nowMonotonicMs,
  parseRetryAfterMs,
} from "./rateLimiter";

export type ControlledTraceEntry = {
  index: number;
  stage: "pre_dispatch_blocked" | "dispatched";
  method: string;
  path: string;
  httpStatus: number | null;
  durationMs: number;
  dispatchedAtUtc: string;
  completedAtUtc: string;
  interRequestIntervalFromPrevCompletionMs: number | null;
  rateLimitHeaders: Record<string, string>;
  retryAfterMs: number | null;
  sanitizedError: string | null;
  reason: string;
};

export type ControlledSingleOpGuard = {
  fetch: typeof fetch;
  lock: () => void;
  getCounts: () => {
    total: number;
    subscription: number;
    authority: number;
    blocked: number;
  };
  getTrace: () => readonly ControlledTraceEntry[];
};

function parseUrlSafe(input: Parameters<typeof fetch>[0]): URL | null {
  try {
    if (typeof input === "string") return new URL(input);
    if (input instanceof URL) return new URL(input.href);
    return new URL(input.url);
  } catch {
    return null;
  }
}

function validateAuthorityPayload(
  rawBody: unknown,
  expectedTarget: string,
): string | null {
  if (typeof rawBody !== "string") return "missing_json_body";
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody) as unknown;
  } catch {
    return "malformed_json_body";
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "body_not_object";
  }
  const keys = Object.keys(parsed);
  if (keys.length !== 1 || keys[0] !== "target")
    return "body_unexpected_fields";
  const targetArr = (parsed as { target?: unknown }).target;
  if (
    !Array.isArray(targetArr) ||
    targetArr.length !== 1 ||
    targetArr[0] !== expectedTarget
  ) {
    return "body_target_mismatch";
  }
  return null;
}

export function createControlledSingleOpGuardFetch(input: {
  baseFetch?: typeof fetch;
  expectedTarget: string;
}): ControlledSingleOpGuard {
  const upstreamFetch = input.baseFetch ?? globalThis.fetch;
  let locked = false;
  let total = 0;
  let subscription = 0;
  let authority = 0;
  let blocked = 0;
  let lastCompletedMono: number | null = null;
  const trace: ControlledTraceEntry[] = [];

  const recordBlock = (method: string, path: string, reason: string): never => {
    blocked += 1;
    const nowUtc = new Date().toISOString();
    trace.push({
      index: trace.length + 1,
      stage: "pre_dispatch_blocked",
      method,
      path,
      httpStatus: null,
      durationMs: 0,
      dispatchedAtUtc: nowUtc,
      completedAtUtc: nowUtc,
      interRequestIntervalFromPrevCompletionMs: null,
      rateLimitHeaders: {},
      retryAfterMs: null,
      sanitizedError: reason,
      reason,
    });
    throw new SeRankingCreditExhaustedError(
      `Controlled live guard blocked: ${reason}`,
    );
  };

  return {
    lock: () => {
      locked = true;
    },
    getCounts: () => ({ total, subscription, authority, blocked }),
    getTrace: () => [...trace],
    fetch: async (reqInput, init) => {
      const url = parseUrlSafe(reqInput);
      const method = (init?.method ?? "GET").toUpperCase();
      const pathname = url?.pathname ?? "invalid-url";
      if (locked) recordBlock(method, pathname, "guard_locked");
      const safeUrl = url ?? recordBlock(method, pathname, "invalid_url");
      if (
        safeUrl.searchParams.has("apikey") ||
        safeUrl.searchParams.has("api_key")
      ) {
        recordBlock(method, pathname, "query_credentials_forbidden");
      }
      if (total >= 4)
        recordBlock(method, pathname, "max_total_http_requests_4_exceeded");

      const isSub = method === "GET" && pathname === "/v1/account/subscription";
      const isAuth =
        method === "POST" && pathname === "/v1/backlinks/authority";
      if (!isSub && !isAuth)
        recordBlock(
          method,
          pathname,
          `disallowed_endpoint_${method}_${pathname}`,
        );
      if (isSub && subscription >= 3)
        recordBlock(method, pathname, "max_subscription_requests_3_exceeded");
      if (isAuth) {
        if (authority >= 1)
          recordBlock(method, pathname, "max_billable_requests_1_exceeded");
        const queryOk =
          safeUrl.search === "" || safeUrl.search === "?output=json";
        if (!queryOk)
          recordBlock(method, pathname, "disallowed_authority_query");
        const bodyErr = validateAuthorityPayload(
          init?.body,
          input.expectedTarget,
        );
        if (bodyErr) recordBlock(method, pathname, bodyErr);
      }

      total += 1;
      if (isSub) subscription += 1;
      else authority += 1;

      const dispatchedMono = nowMonotonicMs();
      const intervalMs =
        lastCompletedMono === null
          ? null
          : Math.max(0, Math.round(dispatchedMono - lastCompletedMono));
      const dispatchedAtUtc = new Date().toISOString();
      try {
        const res = await upstreamFetch(reqInput, init);
        const completedMono = nowMonotonicMs();
        lastCompletedMono = completedMono;
        trace.push({
          index: trace.length + 1,
          stage: "dispatched",
          method,
          path: pathname,
          httpStatus: res.status,
          durationMs: Math.max(0, Math.round(completedMono - dispatchedMono)),
          dispatchedAtUtc,
          completedAtUtc: new Date().toISOString(),
          interRequestIntervalFromPrevCompletionMs: intervalMs,
          rateLimitHeaders: extractSanitizedRateLimitHeaders(res.headers),
          retryAfterMs: parseRetryAfterMs(res.headers.get("retry-after")),
          sanitizedError: res.ok ? null : `HTTP ${res.status}`,
          reason: isSub
            ? "non_billable_subscription_check"
            : "single_billable_authority_check",
        });
        return res;
      } catch (err) {
        const completedMono = nowMonotonicMs();
        lastCompletedMono = completedMono;
        const msg = err instanceof Error ? err.message : String(err);
        trace.push({
          index: trace.length + 1,
          stage: "dispatched",
          method,
          path: pathname,
          httpStatus: null,
          durationMs: Math.max(0, Math.round(completedMono - dispatchedMono)),
          dispatchedAtUtc,
          completedAtUtc: new Date().toISOString(),
          interRequestIntervalFromPrevCompletionMs: intervalMs,
          rateLimitHeaders: {},
          retryAfterMs: null,
          sanitizedError: sanitizeSeRankingErrorSnippet(msg),
          reason: "network_or_abort_error",
        });
        throw err;
      }
    },
  };
}
