/**
 * Shared contracts for the independent shared SEO provider namespace
 * `google_ads_keyword_planner`. This namespace is deliberately separate from
 * the legacy per-project Google Ads advertising connection: it never reads
 * GOOGLE_ADS_ENABLED, never shares cache keys, and never shares a transport.
 */

export * from "./errors";

export const GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID =
  "google_ads_keyword_planner";

/**
 * Shown next to the independent Cloud-project spend summary: the local cloud
 * ledger accounts only THIS provider's operations and makes no claim of
 * exclusive control over Google's shared upstream Cloud project quota.
 */
export const GCP_PROJECT_CONTEXT_UNCONFIGURED_NOTE =
  "Local Cloud-project accounting tracks only this independent provider's operations; " +
  "legacy reporting or other authorized clients may also consume upstream Google Cloud quota.";

/** Independent env kill switch; defaults to false when unset or not true/1. */
export const GOOGLE_ADS_KEYWORD_PLANNER_ENABLED_ENV =
  "GOOGLE_ADS_KEYWORD_PLANNER_ENABLED";

export function isKeywordPlannerEnvEnabled(
  value: string | null | undefined,
): boolean {
  return value === "true" || value === "1";
}

export type KeywordPlannerNetwork =
  | "GOOGLE_SEARCH"
  | "GOOGLE_SEARCH_AND_PARTNERS";

/** Calendar month as 1..12 (numeric); month names are wire-format only. */
export type KeywordPlannerYearMonth = { year: number; month: number };

export type KeywordPlannerYearMonthRange = {
  start: KeywordPlannerYearMonth;
  end: KeywordPlannerYearMonth;
};

function paddedMonth(month: number): string {
  return String(month).padStart(2, "0");
}

/** `YYYY-MM..YYYY-MM`, used in cache identities and confirmation tokens. */
export function formatKeywordPlannerDateRangeKey(
  range: KeywordPlannerYearMonthRange,
): string {
  return `${range.start.year}-${paddedMonth(range.start.month)}..${range.end.year}-${paddedMonth(range.end.month)}`;
}

// ---------------------------------------------------------------------------
// Observation / measurement types
// ---------------------------------------------------------------------------

export type KeywordPlannerMonthlyVolume = {
  year: number;
  month: number;
  /** Genuine zero stays 0; a missing month stays null (never coerced to 0). */
  searches: number | null;
};

export type KeywordPlannerKeywordMetrics = {
  avgMonthlySearches: number | null;
  averageCpcMicros: number | null;
  averageCpc: number | null;
  lowTopOfPageBidMicros: number | null;
  lowTopOfPageBid: number | null;
  highTopOfPageBidMicros: number | null;
  highTopOfPageBid: number | null;
  competition: "LOW" | "MEDIUM" | "HIGH" | null;
  competitionIndex: number | null;
  monthlySearchVolumes: KeywordPlannerMonthlyVolume[];
};

export const KEYWORD_PLANNER_EMPTY_METRICS: KeywordPlannerKeywordMetrics = {
  avgMonthlySearches: null,
  averageCpcMicros: null,
  averageCpc: null,
  lowTopOfPageBidMicros: null,
  lowTopOfPageBid: null,
  highTopOfPageBidMicros: null,
  highTopOfPageBid: null,
  competition: null,
  competitionIndex: null,
  monthlySearchVolumes: [],
};

/**
 * One submitted keyword's observation. `submittedKeyword` is the exact
 * submitted string (Arabic spelling preserved); `canonicalKeyword` is what
 * Google returned for the group this submission measured.
 */
export type KeywordPlannerKeywordObservation = {
  submittedKeyword: string;
  canonicalKeyword: string;
  sharedMeasurementId: string;
  closeVariants: string[];
  wasReturnedByProvider: boolean;
} & KeywordPlannerKeywordMetrics;

/**
 * Deduplicated measurement group: one canonical keyword with its close
 * variants plus every submitted keyword that measured into it. The
 * sharedMeasurementId guarantees close variants are never double-aggregated
 * or misrepresented as independent exact volumes.
 */
export type KeywordPlannerGroupObservation = {
  sharedMeasurementId: string;
  canonicalKeyword: string;
  closeVariants: string[];
  submittedKeywords: string[];
  metrics: KeywordPlannerKeywordMetrics;
};

/** Explicit warning when the research customer's billing currency differs
 *  from the target market's local currency (e.g. AED customer on Egypt). */
export type KeywordPlannerHistoricalMetricsResult = {
  keywords: KeywordPlannerKeywordObservation[];
  groups: KeywordPlannerGroupObservation[];
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  dateRange: KeywordPlannerYearMonthRange;
  dateRangeKey: string;
  currencyCode: string;
  marketCurrencyMismatchWarning: boolean;
  providerTimestamp: string;
  fetchedAt: string;
};

/** Service-level request contract for historical metrics (Brief 1). */
export type KeywordPlannerHistoricalMetricsRequest = {
  organizationId: string;
  projectId: string | null;
  accountHash: string;
  customerId: string;
  loginCustomerId: string | null;
  grantUserId: string;
  grantAccountId: string;
  billingCurrencyCode: string;
  keywords: string[];
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  dateRange: KeywordPlannerYearMonthRange;
};

// ---------------------------------------------------------------------------
// Ledger / confirmation / spend contracts
// ---------------------------------------------------------------------------

/** Durable single-use confirmation token bound to every execution field. */
export type KeywordPlannerConfirmationPayload = {
  token: string;
  organizationId: string;
  projectId: string | null;
  customerId: string;
  loginCustomerId: string | null;
  grantAccountId: string | null;
  cloudProjectContext: string;
  billingCurrencyCode: string;
  keywords: string[];
  fields: string[];
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  yearMonthRange: KeywordPlannerYearMonthRange;
  maxOperations: number;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
};

export type KeywordPlannerReservation = {
  reservationId: string;
  accountHash: string;
  organizationId: string;
  projectId: string | null;
  operationType: string;
  operationsReserved: number;
  status: "reserved" | "settled" | "uncertain";
  reservedAt: string;
  expiresAt: string;
  /** Auth-context attribution only (never a quota key). */
  authContextHash: string;
  /** Non-secret Cloud project identity this dispatch was attributed to. */
  cloudProjectContext: string;
};

export type KeywordPlannerUsageEvent = {
  timestamp: string;
  organizationId: string;
  projectId: string | null;
  operationType: string;
  status: "reserved" | "committed" | "released" | "uncertain" | "promoted";
  operationsReserved: number;
  operationsCommitted: number;
  keywordCount: number;
  summary: string;
  /** Auth-context attribution only (never a quota key). */
  authContextHash: string;
  /** Non-secret Cloud project identity recorded with the event. */
  cloudProjectContext: string;
};

export type KeywordPlannerSpendSummary = {
  accountHash: string;
  dayKey: string;
  monthKey: string;
  dailyUsed: number;
  dailyUncertain: number;
  dailyReserved: number;
  dailyRemaining: number | null;
  monthlyUsed: number;
  monthlyUncertain: number;
  monthlyReserved: number;
  monthlyRemaining: number | null;
  lastDispatchedAt: string | null;
  updatedAt: string | null;
};

// ---------------------------------------------------------------------------
// Key normalization primitives
// ---------------------------------------------------------------------------

/**
 * Normalizes a submitted keyword for lookup keys only: trim, collapse
 * whitespace, lowercase Latin letters. Arabic spelling differences are NEVER
 * stripped (hamza, alif, ya, ta-marbuta stay distinct), so
 * "إنشاء ملاعب صناعية" and "انشاء ملاعب صناعية" remain different keys.
 */
export function normalizeSubmittedKeyword(keyword: string): string {
  const trimmed = keyword.trim().replace(/\s+/g, " ");
  return trimmed.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** Deterministic SHA-256 hex digest (stable across runtimes). */
export async function keywordPlannerSha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Physical-account identity: SHA-256 over the customer id ONLY. Every
 * project in an organization that shares this hash shares the same durable
 * physical-operation ledger, budget and rate-limit spacing. Changing
 * `loginCustomerId` or `grantAccountId` MUST NOT change this key: those are
 * auth-context details, not the physical Google Ads customer.
 */
export async function computeKeywordPlannerAccountHash(input: {
  customerId: string;
  loginCustomerId: string | null;
  grantAccountId: string | null;
}): Promise<string> {
  void input.loginCustomerId;
  void input.grantAccountId;
  return computeKeywordPlannerCustomerQuotaKey(input.customerId);
}

/**
 * Customer-level quota identity: SHA-256("keyword-planner-customer-v1:" +
 * customerId). Depends ONLY on the normalized 10-digit customer id, so the
 * same physical Google Ads customer is always accounted on exactly one
 * ledger (and one rate-limit spacing window) regardless of which OAuth
 * grant reference or manager (login) id is used to reach it.
 */
export async function computeKeywordPlannerCustomerQuotaKey(
  customerId: string,
): Promise<string> {
  return keywordPlannerSha256Hex(`keyword-planner-customer-v1:${customerId}`);
}

/**
 * Auth-context attribution identity (NEVER a quota key): SHA-256 over the
 * customer id, manager id and grant reference. Only used to record which
 * auth configuration a dispatch was attributed to.
 */
export async function computeKeywordPlannerAuthContextHash(input: {
  customerId: string;
  loginCustomerId: string | null;
  grantAccountId: string | null;
}): Promise<string> {
  return keywordPlannerSha256Hex(
    `keyword-planner-authctx-v1:${input.customerId}:${input.loginCustomerId ?? "-"}:${input.grantAccountId ?? "-"}`,
  );
}

/**
 * Cloud-project quota identity: SHA-256("keyword-planner-cloud-v1:" +
 * cloudProjectContext). Stored in its OWN independent ledger namespace so
 * this provider's operations are also tracked per local Cloud project (a
 * local accounting only; Google's shared upstream Cloud project quota is
 * not exclusively controlled here).
 */
export async function computeKeywordPlannerCloudProjectQuotaKey(
  cloudProjectContext: string,
): Promise<string> {
  return keywordPlannerSha256Hex(
    `keyword-planner-cloud-v1:${cloudProjectContext}`,
  );
}
