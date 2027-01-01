import type { BillingCustomerContext } from "@/server/billing/subscription";
import { GscService } from "@/server/features/gsc/services/GscService";
import { getSeoDataRouter } from "@/server/lib/seo-data";
import { ProviderUnavailableError } from "@/server/lib/seo-data/errors";
import { authorizePlannerResearchFallback } from "@/server/lib/seo-data/providers/google-ads-planner-fallback";
import { parseStoredPlannerEnvelope } from "@/server/lib/seo-data/providers/planner-envelope";
import { keywordOpportunityKey } from "@/shared/keyword-relevance";
import { getKeywordResearchCountry } from "@/shared/keyword-research-sources";
import type {
  KeywordOpportunitySource,
  KeywordResearchAttribution,
  KeywordResearchRow,
  KeywordResearchSourceStatus,
} from "@/types/keywords";
import type { ResolvedResearchKeywordsInput } from "@/types/schemas/keywords";
import { mapGoogleResearchRecords } from "./google-records";

export const ARABIC_LETTER = /(?=\p{Script=Arabic})\p{Letter}/u;
export const MAX_LOCAL_CANDIDATES = 1000;

export type Observation = {
  row: KeywordResearchRow;
  attribution: KeywordResearchAttribution;
};

export function observe(
  row: KeywordResearchRow,
  source: KeywordOpportunitySource,
  observedAt: string | null,
  cacheStatus: KeywordResearchAttribution["cacheStatus"],
): Observation {
  return {
    row,
    attribution: {
      keyword: row.keyword,
      source,
      observedAt,
      cacheStatus,
      confidence:
        source === "gsc"
          ? "observed"
          : source === "internal"
            ? "stored_keyword"
            : "provider_estimate",
    },
  };
}

export function opportunity(keyword: string): KeywordResearchRow {
  return {
    keyword,
    searchVolume: null,
    trend: [],
    cpc: null,
    competition: null,
    keywordDifficulty: null,
    intent: null,
  };
}

export function addObservations(
  destination: Map<string, KeywordResearchRow>,
  observations: Observation[],
  limit: number,
): void {
  for (const { row, attribution } of observations) {
    if (!ARABIC_LETTER.test(row.keyword)) continue;
    const key = keywordOpportunityKey(row.keyword);
    const previous = destination.get(key);
    if (previous) {
      if (
        !previous.attribution?.some(
          (entry) => entry.source === attribution.source,
        )
      ) {
        previous.attribution?.push(attribution);
      }
      continue;
    }
    if (destination.size >= limit) continue;

    const intent = row.intent === "unknown" ? null : row.intent;
    destination.set(key, {
      ...row,
      intent,
      attribution: [attribution],
      metricAvailability: {
        searchVolume: row.searchVolume !== null,
        cpc: row.cpc !== null,
        keywordDifficulty: row.keywordDifficulty !== null,
        competition: row.competition !== null,
        intent: intent !== null,
        trend: row.trend.length > 0,
      },
    });
  }
}

const RATE_LIMIT_NAMES = new Set(["RateLimitError", "SeRankingRateLimitError"]);
const LOCAL_BUDGET_NAMES = new Set([
  "KeywordResearchBudgetRequiredError",
  "SeRankingLocalBudgetError",
  "BudgetExceededError",
]);
const CREDIT_CODES = new Set(["PAYMENT_REQUIRED", "INSUFFICIENT_CREDITS"]);
const AUTH_ERROR_ADS = new Set(["OAUTH_TOKEN_FAILURE", "OAUTH_TOKEN_INVALID"]);
const PERMISSION_ADS = new Set(["PERMISSION_DENIED", "API_ACCESS_RESTRICTED"]);
const INVALID_ADS = new Set(["MALFORMED_RESPONSE", "INVALID_REQUEST"]);

function getErrorMeta(error: Error) {
  const code =
    "code" in error && typeof error.code === "string" ? error.code : undefined;
  const status =
    "status" in error && typeof error.status === "number"
      ? error.status
      : "statusCode" in error && typeof error.statusCode === "number"
        ? error.statusCode
        : undefined;
  const upstreamStatus =
    "upstreamStatus" in error && typeof error.upstreamStatus === "number"
      ? error.upstreamStatus
      : undefined;
  const limitScope =
    "limitScope" in error && typeof error.limitScope === "string"
      ? error.limitScope
      : undefined;
  const ads =
    "firstPartyError" in error &&
    typeof error.firstPartyError === "object" &&
    error.firstPartyError !== null &&
    "errorClass" in error.firstPartyError &&
    typeof error.firstPartyError.errorClass === "string"
      ? error.firstPartyError.errorClass
      : undefined;
  return { name: error.name, code, status, upstreamStatus, limitScope, ads };
}

const NETWORK_ERROR_PATTERN =
  /dns lookup failed|temporary failure in name resolution|enotfound|eai_again|eai_noname|getaddrinfo|econnrefused|econnreset|etimedout|connect timeout|und_err_connect_timeout|connection timed out|socket hang up|fetch failed|timed out|network error|internal error; reference/iu;

function readObjectField(value: object, key: string): unknown {
  return key in value ? Reflect.get(value, key) : undefined;
}

function hasNetworkCause(error: unknown, depth = 0): boolean {
  if (depth > 4 || error == null) return false;
  if (typeof error === "string") {
    return NETWORK_ERROR_PATTERN.test(error);
  }
  if (typeof error !== "object") return false;
  if (readObjectField(error, "name") === "GscNetworkError") return true;
  const status = readObjectField(error, "status");
  const statusCode = readObjectField(error, "statusCode");
  const upstreamStatus = readObjectField(error, "upstreamStatus");
  if (status === 504 || statusCode === 504 || upstreamStatus === 504) {
    return true;
  }
  const message = readObjectField(error, "message");
  const code = readObjectField(error, "code");
  const haystack = [
    typeof message === "string" ? message : "",
    typeof code === "string" ? code : "",
  ].join(" ");
  if (haystack && NETWORK_ERROR_PATTERN.test(haystack)) return true;
  for (const nestedKey of ["cause", "body", "error"] as const) {
    const nested = readObjectField(error, nestedKey);
    if (nested != null && hasNetworkCause(nested, depth + 1)) return true;
  }
  return false;
}

export function classifyFailure(error: unknown): KeywordResearchSourceStatus {
  if (!(error instanceof Error)) return "unavailable";
  const { name, code, status, upstreamStatus, limitScope, ads } =
    getErrorMeta(error);

  if (
    status === 429 ||
    code === "RATE_LIMITED" ||
    RATE_LIMIT_NAMES.has(name) ||
    ads === "QUOTA_EXHAUSTED" ||
    ads === "QUOTA_TEMPORARILY_EXHAUSTED"
  )
    return "rate_limited";
  if (
    LOCAL_BUDGET_NAMES.has(name) ||
    code === "BUDGET_EXCEEDED" ||
    limitScope === "local_budget"
  )
    return "local_budget_limit";
  if (
    status === 402 ||
    (code && CREDIT_CODES.has(code)) ||
    name === "SeRankingCreditExhaustedError"
  )
    return "credit_limit";
  if (name === "ProviderUnsupportedError") return "no_coverage";
  if (name === "GscApiError" && "apiDisabled" in error && error.apiDisabled)
    return "unavailable";
  if (hasNetworkCause(error)) return "network_error";
  if (
    status === 401 ||
    code === "UNAUTHENTICATED" ||
    name === "AuthenticationError" ||
    (name === "SeRankingAuthError" && upstreamStatus !== 403) ||
    name === "GscTokenError" ||
    (ads && AUTH_ERROR_ADS.has(ads))
  )
    return "auth_error";
  if (
    status === 403 ||
    code === "FORBIDDEN" ||
    name === "PermissionDeniedError" ||
    name === "SeRankingPermissionError" ||
    (name === "SeRankingAuthError" && upstreamStatus === 403) ||
    (ads && PERMISSION_ADS.has(ads))
  )
    return "permission_denied";
  if (
    code === "VALIDATION_ERROR" ||
    name === "SeRankingValidationError" ||
    (ads && INVALID_ADS.has(ads))
  )
    return "invalid_response";
  return "unavailable";
}

function sanitizeDiagnosticMessage(message: string): string {
  return message
    .replace(/\s+/gu, " ")
    .replace(/(Token\s+)[A-Za-z0-9._-]+/giu, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/giu, "$1[REDACTED]")
    .replace(/(apikey=)[^&\s]+/giu, "$1[REDACTED]")
    .trim();
}

export function describeFailureReason(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const upstreamStatus =
    "upstreamStatus" in error && typeof error.upstreamStatus === "number"
      ? error.upstreamStatus
      : undefined;
  const httpStatus =
    "status" in error && typeof error.status === "number"
      ? error.status
      : undefined;

  if (error.name === "KeywordResearchBudgetRequiredError") {
    return sanitizeDiagnosticMessage(error.message);
  }
  if (
    error.name === "SeRankingLocalBudgetError" ||
    error.name === "BudgetExceededError"
  ) {
    return sanitizeDiagnosticMessage(error.message);
  }
  if (error.name === "SeRankingCreditExhaustedError") {
    return "SE Ranking account has insufficient spendable Data API credits or an inactive subscription";
  }
  if (
    error.name === "SeRankingPermissionError" ||
    error.name === "PermissionDeniedError" ||
    (error.name === "SeRankingAuthError" && upstreamStatus === 403)
  ) {
    return "Provider denied access to this endpoint or market (HTTP 403)";
  }
  if (
    error.name === "SeRankingAuthError" ||
    error.name === "AuthenticationError"
  ) {
    return "Provider rejected credentials (HTTP 401); check API key in Settings";
  }
  if (
    error.name === "SeRankingRateLimitError" ||
    error.name === "RateLimitError"
  ) {
    return "Provider rate limit reached (HTTP 429); retry shortly";
  }
  if (hasNetworkCause(error)) {
    return "Network or DNS failure reaching provider; retry shortly";
  }
  if (error.name === "GscNotConnectedError") {
    return "No verified property is connected to this project";
  }
  if (error.name === "GscTokenError") {
    return "Search Console OAuth grant expired or revoked; reconnect Google Search Console";
  }
  if (error.name === "GscApiError") {
    if ("apiDisabled" in error && error.apiDisabled === true) {
      return "Google Search Console API is disabled for this OAuth project";
    }
    if (httpStatus === 403) {
      return "Connected Google account lacks verified Search Console permission for this property";
    }
    if (httpStatus === 401) {
      return "Search Console authentication failed; reconnect Google Search Console";
    }
  }
  if (error instanceof ProviderUnavailableError) {
    return sanitizeDiagnosticMessage(error.message);
  }
  return undefined;
}

export async function googleAdsOpportunities(
  input: ResolvedResearchKeywordsInput,
  seed: string,
  billingCustomer: BillingCustomerContext,
) {
  const { scope } = await authorizePlannerResearchFallback(billingCustomer);
  // A single bounded page keeps fallback quota independent of the open-ended
  // Planner result set. The requested result limit also caps its page size.
  const response = await getSeoDataRouter().route({
    dataType: "keyword_ideas",
    keyword: seed,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    onlyProvider: "google_ads",
    billingCustomer,
    constraints: {
      source: "ideas",
      limit: Math.min(input.resultLimit, 500),
      plannerScope: scope,
    },
  });
  const envelope = parseStoredPlannerEnvelope(response.data);
  if (!envelope || envelope.dataType !== "keyword_ideas") {
    throw new ProviderUnavailableError(
      "google_ads",
      "Keyword Planner response could not be read.",
    );
  }
  // The estimate belongs to the canonical group. Rendering each close variant
  // with the same numbers would give the appearance of independent estimates.
  const canonical = mapGoogleResearchRecords(
    envelope.records.map((record) => ({
      ...record,
      closeVariants: [],
    })),
  );
  const variants = envelope.records.flatMap(({ closeVariants }) =>
    closeVariants.map(opportunity),
  );
  return {
    envelope,
    observations: [...canonical, ...variants].map((row) =>
      observe(
        { ...row, cpcCurrencyCode: envelope.currencyCode },
        "google_ads",
        envelope.sourceFetchedAt,
        response.fromCache ? "hit" : "miss",
      ),
    ),
    fromCache: response.fromCache,
    attemptedProviders: response.attemptedProviders ?? [],
  };
}

export async function gscOpportunities(
  input: ResolvedResearchKeywordsInput,
  organizationId: string,
  isRelevant: (keyword: string) => boolean,
): Promise<Observation[]> {
  const country = getKeywordResearchCountry(
    input.locationCode,
    input.languageCode,
  );
  if (!country) return [];
  const result = await GscService.getPerformance({
    projectId: input.projectId,
    organizationId,
    dimensions: ["query"],
    dateRange: "last_90_days",
    dataState: "final",
    filters: [
      { dimension: "country", operator: "equals", expression: country },
    ],
    rowLimit: MAX_LOCAL_CANDIDATES,
  });
  const observedAt = new Date().toISOString();
  return result.rows.flatMap((record) => {
    const keyword = record.keys?.[0]?.trim();
    if (!keyword || !isRelevant(keyword)) return [];
    const entry = observe(opportunity(keyword), "gsc", observedAt, "miss");
    entry.attribution.sitePerformance = {
      impressions: Number.isFinite(record.impressions)
        ? record.impressions
        : null,
      clicks: Number.isFinite(record.clicks) ? record.clicks : null,
      startDate: result.request.startDate,
      endDate: result.request.endDate,
    };
    return [entry];
  });
}
