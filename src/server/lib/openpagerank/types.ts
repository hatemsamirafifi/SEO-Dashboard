/**
 * Open Page Rank (by Keywords Everywhere) core types and policy defaults.
 *
 * Provider values are strictly domain/host-level authority signals derived from
 * the Common Crawl open web graph. Never equate these metrics to Moz DA/PA,
 * Google PageRank, Mangools LPS, or SE Ranking Page InLink Rank.
 */

export const OPEN_PAGE_RANK_BASE_URL =
  "https://openpagerank.keywordseverywhere.com" as const;
export const OPEN_PAGE_RANK_MAX_BULK_DOMAINS = 100 as const;
export const OPEN_PAGE_RANK_FREE_MONTHLY_DOMAINS = 30_000 as const;
export const OPEN_PAGE_RANK_FREE_RPM = 60 as const;
export const OPEN_PAGE_RANK_DEFAULT_TIMEOUT_MS = 25_000 as const;

export const OPEN_PAGE_RANK_NOT_EQUIVALENT_TO = [
  "moz_da",
  "moz_pa",
  "mangools_lps",
  "seranking_inlink_rank",
  "google_pagerank",
] as const;

export type OpenPageRankPlanTier =
  | "free"
  | "bronze"
  | "silver"
  | "gold"
  | "platinum"
  | "unknown";

export type OpenPageRankCachePolicy =
  | "request_scoped"
  | "ephemeral_24h"
  | "disabled";

export type OpenPageRankAuthorityScope = "registered_domain" | "subdomain_host";

export type OpenPageRankStatus =
  | "available"
  | "missing"
  | "invalid_input"
  | "failed";

export type OpenPageRankHistoryPoint = {
  date: string;
  openPageRank: number;
  /** `false` = measured Common Crawl release; `true` = linearly interpolated estimate. */
  estimated: boolean;
};

export type OpenPageRankHostMetric = {
  host: string;
  found: boolean;
  status: OpenPageRankStatus;
  openPageRank: number | null;
  globalRank: number | null;
  /** Authority-weighted linking host count (not a literal raw backlink-host count). */
  authorityWeightedReferringHosts: number | null;
  authorityScope: "subdomain_host";
  history: OpenPageRankHistoryPoint[];
  measuredHistoryCount: number;
  estimatedHistoryCount: number;
  countsTowardMonthlyQuota: false;
};

export type OpenPageRankProviderProvenance = {
  provider: "open_page_rank";
  baseUrl: typeof OPEN_PAGE_RANK_BASE_URL;
  underlyingDataSource: "common_crawl_open_web_graph";
  asOf: string | null;
  retrievedAt: string;
  notEquivalentTo: typeof OPEN_PAGE_RANK_NOT_EQUIVALENT_TO;
  weightedReferringDomainsNote: string;
  scopeNote: string;
};

export type OpenPageRankDomainMetric = {
  requestedInput: string;
  normalizedHost: string | null;
  registeredDomain: string | null;
  authorityScope: OpenPageRankAuthorityScope;
  found: boolean;
  status: OpenPageRankStatus;
  openPageRank: number | null;
  globalRank: number | null;
  /** Authority-weighted count of linking domains (not a literal raw backlink-domain count). */
  authorityWeightedReferringDomains: number | null;
  asOf: string | null;
  retrievedAt: string;
  monthlyHistory: OpenPageRankHistoryPoint[];
  measuredHistoryCount: number;
  estimatedHistoryCount: number;
  subdomainMetric: OpenPageRankHostMetric | null;
  providerProvenance: OpenPageRankProviderProvenance;
};

export type OpenPageRankUsageSnapshot = {
  tier: OpenPageRankPlanTier;
  monthlyDomainLimit: number;
  domainsUsed: number;
  domainsRemaining: number;
  resetsAt: string | null;
  requestsPerMinute: number;
  checkedAt: string;
};

export type OpenPageRankHealthSnapshot = {
  status: string;
  asOf: string | null;
  redis: string | null;
  checkedAt: string;
  latencyMs: number;
};

export type OpenPageRankQuotaHeaders = {
  rateLimitLimit: number | null;
  rateLimitRemaining: number | null;
  rateLimitReset: number | null;
  domainsLimit: number | null;
  domainsRemaining: number | null;
  domainsReset: number | null;
  retryAfterSeconds: number | null;
};

export type OpenPageRankSettingsConfig = {
  enabled: boolean;
  allowPaidPlans: boolean;
  monthlyDomainBudget: number;
  maxDomainsPerOperation: number;
  cachePolicy: OpenPageRankCachePolicy;
  /** Policy invariant: zero automatic lookups on page load or scheduler. */
  automaticEnrichmentEnabled: false;
  /** Policy invariant: zero automatic retries for quota-consuming bulk requests. */
  maxRetries: 0;
  allowExternalAiTransmission: boolean;
  lastHealthAsOf: string | null;
  lastUsageSnapshot: OpenPageRankUsageSnapshot | null;
  lastCheckedAt: string | null;
  lastTestError: string | null;
};

export const DEFAULT_OPEN_PAGE_RANK_SETTINGS: OpenPageRankSettingsConfig = {
  enabled: false,
  allowPaidPlans: false,
  monthlyDomainBudget: 5000,
  maxDomainsPerOperation: 100,
  cachePolicy: "request_scoped",
  automaticEnrichmentEnabled: false,
  maxRetries: 0,
  allowExternalAiTransmission: false,
  lastHealthAsOf: null,
  lastUsageSnapshot: null,
  lastCheckedAt: null,
  lastTestError: null,
};

export type OpenPageRankErrorCode =
  | "AUTH_FAILED"
  | "IPV4_RESTRICTION"
  | "RATE_LIMITED"
  | "QUOTA_EXHAUSTED"
  | "PAID_PLAN_BLOCKED"
  | "DEGRADED_METERING"
  | "INVALID_RESPONSE"
  | "NETWORK_ERROR"
  | "DISABLED";

export class OpenPageRankError extends Error {
  readonly code: OpenPageRankErrorCode;
  readonly httpStatus: number | null;
  readonly retryAfterSeconds: number | null;

  constructor(
    code: OpenPageRankErrorCode,
    message: string,
    options?: { httpStatus?: number | null; retryAfterSeconds?: number | null },
  ) {
    super(message);
    this.name = "OpenPageRankError";
    this.code = code;
    this.httpStatus = options?.httpStatus ?? null;
    this.retryAfterSeconds = options?.retryAfterSeconds ?? null;
  }
}
