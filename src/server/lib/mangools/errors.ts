export class MangoolsError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryable: boolean;
  /** True when the upstream may have received/billed the request (timeouts, network drops, 5xx). */
  readonly ambiguousBilling: boolean;

  constructor(
    message: string,
    options?: {
      code?: string;
      status?: number;
      retryable?: boolean;
      ambiguousBilling?: boolean;
    },
  ) {
    super(message);
    this.name = "MangoolsError";
    this.code = options?.code ?? "MANGOOLS_ERROR";
    this.status = options?.status;
    this.retryable = options?.retryable ?? false;
    this.ambiguousBilling =
      options?.ambiguousBilling ??
      (options?.status === undefined || options.status >= 500);
  }
}

export class MangoolsAuthError extends MangoolsError {
  constructor(
    message = "Mangools authentication failed. Please verify API key.",
  ) {
    super(message, {
      code: "MANGOOLS_AUTH_ERROR",
      status: 401,
      retryable: false,
      ambiguousBilling: false,
    });
    this.name = "MangoolsAuthError";
  }
}

export class MangoolsQuotaError extends MangoolsError {
  readonly remaining?: number;
  readonly pool?: string;

  constructor(
    message = "Mangools quota exhausted or insufficient lookups remaining.",
    options?: { remaining?: number; pool?: string },
  ) {
    super(message, {
      code: "MANGOOLS_QUOTA_ERROR",
      status: 402,
      retryable: false,
      ambiguousBilling: false,
    });
    this.name = "MangoolsQuotaError";
    this.remaining = options?.remaining;
    this.pool = options?.pool;
  }
}

/**
 * Mangools rate limit error.
 * Explicit requirement: No automatic retries, including HTTP 429.
 */
export class MangoolsRateLimitError extends MangoolsError {
  readonly retryAfterSeconds?: number;

  constructor(
    message = "Mangools rate limit reached (HTTP 429). Automatic retries are disabled.",
    options?: { retryAfterSeconds?: number },
  ) {
    super(message, {
      code: "MANGOOLS_RATE_LIMIT",
      status: 429,
      retryable: false,
      ambiguousBilling: false,
    });
    this.name = "MangoolsRateLimitError";
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export class MangoolsUnsupportedMarketError extends MangoolsError {
  constructor(message: string) {
    super(message, {
      code: "MANGOOLS_UNSUPPORTED_MARKET",
      status: 400,
      retryable: false,
      ambiguousBilling: false,
    });
    this.name = "MangoolsUnsupportedMarketError";
  }
}

export class MangoolsValidationError extends MangoolsError {
  constructor(
    message: string,
    options?: { ambiguousBilling?: boolean; status?: number },
  ) {
    super(message, {
      code: "MANGOOLS_VALIDATION_ERROR",
      status: options?.status ?? 422,
      retryable: false,
      ambiguousBilling: options?.ambiguousBilling ?? false,
    });
    this.name = "MangoolsValidationError";
  }
}

export function isMangoolsAmbiguousBillingError(error: unknown): boolean {
  if (error instanceof MangoolsAuthError) return false;
  if (error instanceof MangoolsQuotaError) return false;
  if (error instanceof MangoolsRateLimitError) return false;
  if (error instanceof MangoolsUnsupportedMarketError) return false;
  if (error instanceof MangoolsError) return error.ambiguousBilling;
  // Unknown transport/abort/runtime errors must NEVER be assumed unbilled.
  return true;
}

/**
 * Sanitizes messages and errors so that credentials, API tokens,
 * and sensitive header data are never leaked in logs or error traces.
 */
export function sanitizeMangoolsLog(value: unknown): string {
  if (typeof value === "string") {
    return value
      .replace(/x-access-token:\s*[^\s,]+/gi, "x-access-token: [REDACTED]")
      .replace(/token=[^\s&]+/gi, "token=[REDACTED]")
      .replace(/apiKey=[^\s&]+/gi, "apiKey=[REDACTED]");
  }
  try {
    const json = JSON.stringify(value);
    return json
      .replace(/"apiKey":\s*"[^"]+"/gi, '"apiKey":"[REDACTED]"')
      .replace(/"x-access-token":\s*"[^"]+"/gi, '"x-access-token":"[REDACTED]"')
      .replace(
        /"credentialsCiphertext":\s*"[^"]+"/gi,
        '"credentialsCiphertext":"[REDACTED]"',
      );
  } catch {
    return "[Unserializable object]";
  }
}
