import { AppError } from "@/server/lib/errors";

export class SeRankingError extends Error {
  public readonly upstreamStatus?: number;

  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly responseBody?: unknown,
    upstreamStatus?: number | null,
  ) {
    super(message);
    this.name = "SeRankingError";
    this.upstreamStatus =
      upstreamStatus === null ? undefined : (upstreamStatus ?? statusCode);
  }
}

export class SeRankingAuthError extends SeRankingError {
  constructor(
    message = "SE Ranking authentication failed. Please check your API key.",
    upstreamStatus = 401,
  ) {
    super(message, upstreamStatus, undefined, upstreamStatus);
    this.name = "SeRankingAuthError";
  }
}

export class SeRankingPermissionError extends SeRankingAuthError {
  constructor(
    message = "SE Ranking denied access to this endpoint or resource.",
    upstreamStatus = 403,
  ) {
    super(message, upstreamStatus);
    this.name = "SeRankingPermissionError";
  }
}

export type SeRankingRateLimitDiagnostics = {
  retryAfterMs?: number | null;
  rateLimitHeaders?: Record<string, string>;
  sanitizedBodySnippet?: string | null;
};

export function sanitizeSeRankingErrorSnippet(body: unknown): string | null {
  let raw = "";
  if (typeof body === "string") {
    raw = body;
  } else if (body !== null && body !== undefined) {
    try {
      raw = JSON.stringify(body);
    } catch {
      raw = "";
    }
  }
  const normalized = raw
    .replace(/\s+/gu, " ")
    .replace(/(Token\s+)[A-Za-z0-9._-]+/giu, "$1[REDACTED]")
    .replace(/(apikey=)[^&\s]+/giu, "$1[REDACTED]")
    .trim();
  if (!normalized) return null;
  return normalized.length > 200
    ? `${normalized.slice(0, 197)}...`
    : normalized;
}

export class SeRankingRateLimitError extends SeRankingError {
  public readonly retryAfterMs: number | null;
  public readonly rateLimitHeaders: Record<string, string>;
  public readonly sanitizedBodySnippet: string | null;

  constructor(
    message = "SE Ranking rate limit exceeded (HTTP 429).",
    upstreamStatus = 429,
    diagnostics?: SeRankingRateLimitDiagnostics,
  ) {
    super(message, 429, undefined, upstreamStatus);
    this.name = "SeRankingRateLimitError";
    this.retryAfterMs = diagnostics?.retryAfterMs ?? null;
    this.rateLimitHeaders = diagnostics?.rateLimitHeaders ?? {};
    this.sanitizedBodySnippet = diagnostics?.sanitizedBodySnippet ?? null;
  }
}

export type SeRankingCreditLimitScope = "local_budget" | "provider_credits";

export class SeRankingCreditExhaustedError extends SeRankingError {
  public readonly limitScope: SeRankingCreditLimitScope;

  constructor(
    message = "SE Ranking account has insufficient credits.",
    upstreamStatus: number | null = 402,
    limitScope: SeRankingCreditLimitScope = "provider_credits",
  ) {
    super(message, 402, undefined, upstreamStatus);
    this.name = "SeRankingCreditExhaustedError";
    this.limitScope = limitScope;
  }
}

export class SeRankingLocalBudgetError extends SeRankingCreditExhaustedError {
  constructor(
    message = "Local SE Ranking budget or protective limit reached.",
  ) {
    super(message, null, "local_budget");
    this.name = "SeRankingLocalBudgetError";
  }
}

export class KeywordResearchBudgetRequiredError extends SeRankingLocalBudgetError {
  constructor(
    message = "SE Ranking keyword research requires an approved local credit budget (configure SERANKING_KEYWORD_RESEARCH_CREDIT_CAP).",
  ) {
    super(message);
    this.name = "KeywordResearchBudgetRequiredError";
  }
}

export class SeRankingNotFoundError extends SeRankingError {
  constructor(
    message = "SE Ranking resource not found.",
    upstreamStatus = 404,
  ) {
    super(message, 404, undefined, upstreamStatus);
    this.name = "SeRankingNotFoundError";
  }
}

export class SeRankingValidationError extends SeRankingError {
  public readonly rawItemCount?: number;

  constructor(
    message = "SE Ranking request validation error.",
    responseBody?: unknown,
    upstreamStatus = 400,
    rawItemCount?: number,
  ) {
    super(message, 400, responseBody, upstreamStatus);
    this.name = "SeRankingValidationError";
    this.rawItemCount = rawItemCount;
  }
}

export class SeRankingUpstreamError extends SeRankingError {
  constructor(
    message = "SE Ranking upstream service error.",
    statusCode = 500,
    upstreamStatus?: number,
  ) {
    super(message, statusCode, undefined, upstreamStatus ?? statusCode);
    this.name = "SeRankingUpstreamError";
  }
}

export function classifySeRankingHttpError(
  status: number,
  body: unknown,
  rateLimitDiagnostics?: SeRankingRateLimitDiagnostics,
): SeRankingError {
  const msg =
    typeof body === "object" &&
    body !== null &&
    "message" in body &&
    typeof body.message === "string"
      ? body.message
      : typeof body === "string"
        ? body
        : `SE Ranking API error HTTP ${status}`;

  const lowerMsg = typeof msg === "string" ? msg.toLowerCase() : "";
  const isQuotaMessage =
    lowerMsg.includes("insufficient") ||
    lowerMsg.includes("quota") ||
    lowerMsg.includes("limit exceeded") ||
    lowerMsg.includes("subscription") ||
    lowerMsg.includes("expired") ||
    lowerMsg.includes("exceeds limit");

  if (status === 429) {
    return new SeRankingRateLimitError(msg, status, {
      ...rateLimitDiagnostics,
      sanitizedBodySnippet:
        rateLimitDiagnostics?.sanitizedBodySnippet ??
        sanitizeSeRankingErrorSnippet(body),
    });
  }
  if (
    status === 402 ||
    ((status === 400 || status === 403) && isQuotaMessage)
  ) {
    return new SeRankingCreditExhaustedError(msg, status);
  }
  if (status === 401) {
    return new SeRankingAuthError(msg, status);
  }
  if (status === 403) {
    return new SeRankingPermissionError(msg, status);
  }
  if (status === 404) {
    return new SeRankingNotFoundError(msg, status);
  }
  if (status === 400 || status === 422) {
    return new SeRankingValidationError(msg, body, status);
  }
  return new SeRankingUpstreamError(msg, status, status);
}

function makeDetails(
  upstream?: number,
  extra?: Record<string, string>,
): Record<string, string> | undefined {
  const d: Record<string, string> = { ...extra };
  if (upstream !== undefined) {
    d.upstreamStatus = String(upstream);
  }
  return Object.keys(d).length > 0 ? d : undefined;
}

export function toAppErrorFromSeRanking(error: unknown): AppError | null {
  if (error instanceof SeRankingPermissionError) {
    return new AppError(
      "FORBIDDEN",
      error.message,
      makeDetails(error.upstreamStatus),
    );
  }
  if (error instanceof SeRankingAuthError) {
    return new AppError(
      "UNAUTHENTICATED",
      error.message,
      makeDetails(error.upstreamStatus),
    );
  }
  if (error instanceof SeRankingLocalBudgetError) {
    return new AppError(
      "PAYMENT_REQUIRED",
      error.message,
      makeDetails(error.upstreamStatus, { limitScope: "local_budget" }),
    );
  }
  if (error instanceof SeRankingCreditExhaustedError) {
    return new AppError(
      "PAYMENT_REQUIRED",
      error.message,
      makeDetails(error.upstreamStatus, { limitScope: "provider_credits" }),
    );
  }
  if (error instanceof SeRankingRateLimitError) {
    return new AppError(
      "RATE_LIMITED",
      error.message,
      makeDetails(error.upstreamStatus),
    );
  }
  if (error instanceof SeRankingNotFoundError) {
    return new AppError(
      "NOT_FOUND",
      error.message,
      makeDetails(error.upstreamStatus),
    );
  }
  if (error instanceof SeRankingValidationError) {
    return new AppError(
      "VALIDATION_ERROR",
      error.message,
      makeDetails(error.upstreamStatus ?? 200, { localStatus: "400" }),
    );
  }
  if (error instanceof SeRankingUpstreamError) {
    return new AppError(
      "UPSTREAM_UNAVAILABLE",
      error.message,
      makeDetails(error.upstreamStatus),
    );
  }
  return null;
}
