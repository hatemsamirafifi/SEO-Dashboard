/**
 * Explicit error classes for the independent google_ads_keyword_planner
 * provider. `billingOutcome` is the DURABLE-LEDGER settlement contract
 * carried by every error:
 *  - "consumed": Google Ads API evidence (GoogleAdsFailure envelope, a
 *    non-empty Google `request-id`, or a 2xx body) proves the operation
 *    reached the Ads API service — the ledger COMMITS it.
 *  - "uncertain": dispatch happened but correctness of the outcome can't be
 *    proven (timeout, network error, 5xx, 429, or 4xx without a
 *    GoogleAdsFailure / request-id) — the ledger holds the worst case.
 *  - "released": proven pre-dispatch local failure — nothing reached the
 *    network, so the reservation is released.
 * `ambiguousBilling` stays for backward compatibility and is now defined as
 * exactly `billingOutcome === "uncertain"`.
 */

export type KeywordPlannerBillingOutcome =
  | "consumed"
  | "uncertain"
  | "released";

export type KeywordPlannerErrorOptions = {
  /** Durable-ledger settlement contract (preferred, authoritative). */
  billingOutcome?: KeywordPlannerBillingOutcome;
  /** Legacy alias: true === "uncertain". Kept so older call sites keep working. */
  ambiguousBilling?: boolean;
  status?: number | null;
  /** Non-secret upstream evidence fields (never tokens or secrets). */
  googleRequestId?: string | null;
  durationMs?: number | null;
  cause?: unknown;
};

export class KeywordPlannerError extends Error {
  readonly billingOutcome: KeywordPlannerBillingOutcome;
  readonly ambiguousBilling: boolean;
  readonly status: number | null;
  readonly googleRequestId: string | null;
  readonly durationMs: number | null;

  constructor(message: string, options: KeywordPlannerErrorOptions = {}) {
    super(message);
    this.name = "KeywordPlannerError";
    this.billingOutcome =
      options.billingOutcome ??
      (options.ambiguousBilling === true ? "uncertain" : "released");
    this.ambiguousBilling = this.billingOutcome === "uncertain";
    this.status = options.status ?? null;
    this.googleRequestId = options.googleRequestId ?? null;
    this.durationMs = options.durationMs ?? null;
  }
}

/** Local durable ledger refused the operation (limit / spacing / contention). */
export class KeywordPlannerQuotaError extends KeywordPlannerError {
  constructor(message: string, options: KeywordPlannerErrorOptions = {}) {
    super(message, options);
    this.name = "KeywordPlannerQuotaError";
  }
}

export class KeywordPlannerAuthError extends KeywordPlannerError {
  constructor(message: string, options: KeywordPlannerErrorOptions = {}) {
    super(message, options);
    this.name = "KeywordPlannerAuthError";
  }
}

export class KeywordPlannerValidationError extends KeywordPlannerError {
  constructor(message: string, options: KeywordPlannerErrorOptions = {}) {
    super(message, options);
    this.name = "KeywordPlannerValidationError";
  }
}

export class KeywordPlannerDisabledError extends KeywordPlannerError {
  constructor(message = "Google Ads Keyword Planner is disabled.") {
    super(message);
    this.name = "KeywordPlannerDisabledError";
  }
}
