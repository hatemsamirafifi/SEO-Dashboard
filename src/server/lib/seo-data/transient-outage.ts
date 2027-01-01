const NON_OUTAGE_ERROR_NAMES = new Set([
  "AuthenticationError",
  "PermissionDeniedError",
  "BudgetExceededError",
  "SeRankingLocalBudgetError",
  "KeywordResearchBudgetRequiredError",
  "SeRankingCreditExhaustedError",
  "SeRankingAuthError",
  "SeRankingPermissionError",
  "SeRankingValidationError",
  "ProviderUnsupportedError",
]);

const NON_OUTAGE_STATUSES = new Set([400, 401, 402, 403]);

const TRANSIENT_OUTAGE_MARKERS = [
  "dns lookup failed",
  "temporary failure in name resolution",
  "eai_again",
  "eai_noname",
  "enotfound",
  "getaddrinfo",
  "econnreset",
  "etimedout",
  "econnrefused",
  "connect timeout",
  "und_err_connect_timeout",
  "connection timed out",
  "timed out",
  "fetch failed",
  "network error",
  "socket hang up",
];

function readErrProp(obj: object, key: string): unknown {
  return key in obj ? Reflect.get(obj, key) : undefined;
}

/**
 * Classifies whether a provider error represents a transient outage (DNS,
 * network, timeout, 429, or 5xx) eligible for stale-on-outage keyword cache
 * fallback. Auth, permission, budget, credit-exhaustion, validation, and
 * unsupported errors always return `false`.
 */
export function isTransientOutageError(error: unknown, depth = 0): boolean {
  if (depth > 4 || error == null || typeof error !== "object") {
    return false;
  }
  const name = readErrProp(error, "name");
  if (typeof name === "string" && NON_OUTAGE_ERROR_NAMES.has(name)) {
    return false;
  }
  const status = readErrProp(error, "status");
  const statusCode = readErrProp(error, "statusCode");
  const upstreamStatus = readErrProp(error, "upstreamStatus");
  const numericStatus =
    typeof upstreamStatus === "number"
      ? upstreamStatus
      : typeof status === "number"
        ? status
        : typeof statusCode === "number"
          ? statusCode
          : undefined;
  if (numericStatus !== undefined && NON_OUTAGE_STATUSES.has(numericStatus)) {
    return false;
  }
  if (
    name === "RateLimitError" ||
    name === "SeRankingRateLimitError" ||
    name === "GscNetworkError" ||
    (numericStatus !== undefined &&
      (numericStatus === 429 || numericStatus >= 500))
  ) {
    return true;
  }
  const msg = readErrProp(error, "message");
  const code = readErrProp(error, "code");
  const haystack = [
    typeof msg === "string" ? msg : "",
    typeof code === "string" ? code : "",
  ]
    .join(" ")
    .toLowerCase();
  if (
    haystack &&
    TRANSIENT_OUTAGE_MARKERS.some((marker) => haystack.includes(marker))
  ) {
    return true;
  }
  const cause = readErrProp(error, "cause");
  return cause != null && isTransientOutageError(cause, depth + 1);
}
