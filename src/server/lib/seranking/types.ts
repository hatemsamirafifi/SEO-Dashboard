import type {
  RateLimiterCoordinator,
  SeRankingAccountPlanClass,
} from "./rateLimiter";

export type SeRankingConfig = {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  rps?: number;
  planClass?: SeRankingAccountPlanClass;
  minPostCompletionMs?: number;
  rateLimiter?: RateLimiterCoordinator;
};

/**
 * Normalized SE Ranking subscription status. Missing, blank, or unrecognized
 * upstream status strings normalize (fail-closed) to `"unknown"` — they are
 * NEVER defaulted to `"active"`.
 */
export type SeRankingSubscriptionStatus =
  | "active"
  | "inactive"
  | "expired"
  | "disabled"
  | "unknown";

/**
 * Which upstream field supplied the resolved expiration date. SE Ranking
 * misspells the trial expiration field as `expiraton_date` (observed live in
 * the Phase 4A snapshot), so both spellings are captured as evidence and the
 * canonical `expiration_date` always wins.
 */
export type SeRankingExpirationDateSource =
  | "expiration_date"
  | "expiraton_date"
  | "both_matching"
  | "both_conflicting"
  | "missing";

export type SeRankingSubscriptionExpirationEvidence = {
  expiration_date: string | null;
  expiraton_date: string | null;
  source: SeRankingExpirationDateSource;
  conflict: boolean;
};

export type SeRankingSubscription = {
  status: SeRankingSubscriptionStatus;
  rawStatus?: string | null;
  start_date?: string;
  expiration_date?: string;
  expirationEvidence?: SeRankingSubscriptionExpirationEvidence;
  units_limit: number | null;
  units_left: number | null;
  /** Nominal (unparsed) balance — NOT necessarily spendable. */
  nominalUnitsLeft?: number | null;
  nominalUnitsLimit?: number | null;
  /**
   * Spendable balance: equals `units_left` only on `"active"` subscriptions.
   * Nominal unused credits on `"expired"` / `"disabled"` / `"inactive"`
   * subscriptions are never spendable (Phase 4A observed live).
   */
  spendableUnitsLeft?: number | null;
};

export type SeRankingHistoryTrendItem = {
  date: string;
  volume: number;
};

export type SeRankingKeywordExportItem = {
  keyword: string;
  is_data_found?: boolean;
  providerIntents?: string[];
  volume: number | null;
  cpc: number | null;
  competition: number | null;
  difficulty: number | null;
  intent: string | null;
  history_trend?: SeRankingHistoryTrendItem[];
};

export type SeRankingKeywordSuggestionItem = {
  keyword: string;
  volume: number | null;
  cpc: number | null;
  competition: number | null;
  difficulty: number | null;
  intent?: string | null;
  history_trend?: SeRankingHistoryTrendItem[];
};

export type SeRankingDomainOverview = {
  organic?: {
    base_domain?: string;
    target?: string;
    keywords_count?: number | null;
    traffic_sum?: number | null;
    price_sum?: number | null;
  };
  adv?: {
    base_domain?: string;
    target?: string;
    keywords_count?: number | null;
    traffic_sum?: number | null;
    price_sum?: number | null;
  };
};

export type SeRankingDomainKeywordItem = {
  keyword: string;
  position: number;
  prev_position?: number | null;
  volume?: number | null;
  cpc?: number | null;
  url?: string | null;
  traffic?: number | null;
  difficulty?: number | null;
  intent?: string | null;
};

export type SeRankingDomainPageItem = {
  url: string;
  traffic?: number | null;
  keywords_count?: number | null;
};

export type SeRankingDomainCompetitorItem = {
  domain: string;
  keywords_count?: number | null;
  common_keywords?: number | null;
  traffic?: number | null;
  total_keywords?: number | null;
  avg_position?: number | null;
  visibility?: number | null;
};

export type SeRankingBacklinksSummary = {
  target: string;
  mode?: string;
  total_backlinks: number;
  referring_domains: number;
  referring_ips?: number | null;
  referring_subnets?: number | null;
  dofollow?: number | null;
  nofollow?: number | null;
  domain_inlink_rank?: number | null;
  new_backlinks?: number | null;
  lost_backlinks?: number | null;
  text_links?: number | null;
  image_links?: number | null;
  redirect_links?: number | null;
};

export type SeRankingReferringDomainItem = {
  domain: string;
  backlinks: number;
  inlink_rank?: number | null;
  dofollow?: number | null;
  nofollow?: number | null;
  first_seen?: string | null;
  last_seen?: string | null;
};

export type SeRankingBacklinkItem = {
  source_url: string;
  target_url: string;
  anchor?: string | null;
  inlink_rank?: number | null;
  dofollow?: boolean | null;
  first_seen?: string | null;
  last_seen?: string | null;
};

export type SeRankingBacklinkPageItem = {
  url: string;
  backlinks: number;
  referring_domains?: number | null;
  inlink_rank?: number | null;
};

export type SeRankingBacklinksHistoryItem = {
  date: string;
  count?: number | null;
  backlinks?: number | null;
  referring_domains?: number | null;
  new?: number | null;
  lost?: number | null;
  new_backlinks?: number | null;
  lost_backlinks?: number | null;
  new_referring_domains?: number | null;
  lost_referring_domains?: number | null;
  inlink_rank?: number | null;
};

export type SeRankingAuthorityHistoryItem = {
  date: string;
  inlink_rank?: number | null;
  trust_score?: number | null;
};

export type SeRankingBacklinksAuthorityRequest = {
  target: string[];
};

export type SeRankingBacklinksAuthorityPage = {
  url: string;
  inlink_rank: number | null;
  domain_inlink_rank: number | null;
};

export type SeRankingBacklinksAuthorityResponse = {
  pages: SeRankingBacklinksAuthorityPage[];
};

export type SeRankingBacklinksRefdomainsCountRequest = {
  target: string[];
  mode: "domain" | "host" | "url";
};

export type SeRankingBacklinksRefdomainsCountItem = {
  target: string;
  refdomains: number | null;
};

export type SeRankingBacklinksRefdomainsCountResponse = {
  metrics: SeRankingBacklinksRefdomainsCountItem[];
};
