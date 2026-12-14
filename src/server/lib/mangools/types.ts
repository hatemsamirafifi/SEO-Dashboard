/* eslint-disable eslint/max-lines -- normalized provider contract & result shapes */
export type MangoolsPlatform = "desktop" | "mobile";

export type MangoolsPlatformId = 1 | 2; // 1 = desktop, 2 = mobile

export type MangoolsQuotaPool = "serps" | "keywords" | "sites" | "links";

/** Billable Mangools operations (canonical union lives in the provider types). */
export type MangoolsOperationType =
  | "serp_lookup"
  | "keyword_lookup"
  | "backlink_rows"
  | "site_lookup";

export type MangoolsChargeSource =
  | "welcome"
  | "daily"
  | "mixed"
  | "cache"
  | "unknown";

export type MangoolsMarketConfig = {
  locationCode: number;
  locationId: number;
  countryCode: "EG" | "SA";
  countryName: string;
  languageCode: string;
  languageId: number;
};

export type MangoolsFeatureFlags = {
  masterEnabled: boolean;
  kdCalculation: boolean;
  serpCompetitors: boolean;
  linkMinerBacklinks: boolean;
  siteProfilerDomainOverview: boolean;
  competitorKeywords: boolean;
  keywordGap: boolean;
};

export const DEFAULT_MANGOOLS_FEATURE_FLAGS: MangoolsFeatureFlags = {
  masterEnabled: false,
  kdCalculation: false,
  serpCompetitors: false,
  linkMinerBacklinks: false,
  siteProfilerDomainOverview: false,
  competitorKeywords: false,
  keywordGap: false,
};

export type MangoolsCreditSettings = {
  // Legacy global caps (still enforced alongside pool budgets)
  dailySpendLimit: number;
  monthlySpendLimit: number;
  // Separate pool budgets (SERP, keyword, site, backlink-row)
  serpDailyLimit: number;
  serpMonthlyLimit: number;
  keywordDailyLimit: number;
  keywordMonthlyLimit: number;
  siteDailyLimit: number;
  siteMonthlyLimit: number;
  backlinkRowsDailyLimit: number;
  backlinkRowsMonthlyLimit: number;
  // Operational bounds
  maxBacklinkRowsPerRequest: number;
  maxCompetitorsKeywordGap: number;
  cacheTtlSeconds: number;
};

export const DEFAULT_MANGOOLS_CREDIT_SETTINGS: MangoolsCreditSettings = {
  dailySpendLimit: 50,
  monthlySpendLimit: 500,
  serpDailyLimit: 25,
  serpMonthlyLimit: 250,
  keywordDailyLimit: 25,
  keywordMonthlyLimit: 250,
  siteDailyLimit: 25,
  siteMonthlyLimit: 250,
  backlinkRowsDailyLimit: 500,
  backlinkRowsMonthlyLimit: 5000,
  maxBacklinkRowsPerRequest: 50,
  maxCompetitorsKeywordGap: 5,
  cacheTtlSeconds: 86400,
};

export type MangoolsCompetitorMetricTimestamps = {
  mozTs: number | null;
  majesticTs: number | null;
  rankTs: number | null;
  fbTs: number | null;
};

export type MangoolsNonOrganicSerpItem = {
  rank: number | null;
  type: string | null;
  title: string | null;
};

export type MangoolsCompetitorMetric = {
  rank: number;
  resultType?: string | null;
  url: string;
  title: string;
  domain: string;
  description: string;
  da: number | null; // Domain Authority (Moz pda)
  pa: number | null; // Page Authority (Moz upa)
  cf: number | null; // Citation Flow (Majestic)
  tf: number | null; // Trust Flow (Majestic)
  lps: number | null; // Link Profile Strength (m.rank.v.r)
  ev: number | null; // Estimated Visits
  ctr?: number | null; // Estimated Click-Through Rate (kept distinct from ev)
  links: number | null; // External Backlinks (ExtBackLinks)
  refDomains?: number | null; // Referring Domains (Majestic RefDomains, never inferred from links)
  refIps?: number | null; // Referring IPs (Majestic RefIPs)
  topRank?: number | null;
  fbShares: number | null;
  metricTimestamps?: MangoolsCompetitorMetricTimestamps | null;
  mId?: string | number | null;
};

export type MangoolsSerpRawItem = {
  rank?: number | null;
  type?: string | null;
  url?: string | null;
  title?: string | null;
  domain?: string | null;
  base_url?: string | null;
  description?: string | null;
  desc?: string | null;
  snippet?: string | null;
  da?: number | null;
  pa?: number | null;
  cf?: number | null;
  tf?: number | null;
  lps?: number | null;
  ev?: number | null;
  links?: number | null;
  external_links?: number | null;
  ref_domains?: number | null;
  referring_domains?: number | null;
  ref_ips?: number | null;
  referring_ips?: number | null;
  fb_shares?: number | null;
  topRank?: number | null;
  ctr?: number | null;
  mId?: string | number | null;
  metrics?: {
    da?: number | null;
    pa?: number | null;
    cf?: number | null;
    tf?: number | null;
    lps?: number | null;
    ev?: number | null;
  } | null;
  m?: {
    fb?: { v?: { l?: number | null } | null; ts?: number | null } | null;
    moz?: {
      v?: { pda?: number | null; upa?: number | null } | null;
      ts?: number | null;
    } | null;
    majestic?: {
      v?: {
        CitationFlow?: number | null;
        TrustFlow?: number | null;
        ExtBackLinks?: number | null;
        RefDomains?: number | null;
        RefIPs?: number | null;
      } | null;
      ts?: number | null;
    } | null;
    rank?: { v?: { r?: number | null } | null; ts?: number | null } | null;
  } | null;
};

export type MangoolsSerpRawData = {
  keyword?: string | null;
  kw?: string | null;
  location_id?: number | null;
  language_id?: number | null;
  platform_id?: number | null;
  rank?: number | null; // Keyword-level difficulty (0-100)
  rank_updated_at?: number | string | null;
  created_at?: number | string | null;
  serpFeatures?: unknown;
  serp_features?: unknown;
  serpFeaturesImpact?: unknown;
  serp_features_impact?: unknown;
  searchIntent?: unknown;
  search_intent?: unknown;
  contentTypes?: unknown;
  content_types?: unknown;
  kwOpps?: unknown;
  kw_opps?: unknown;
  totalResults?: unknown;
  total_results?: unknown;
  items?: MangoolsSerpRawItem[] | null; // Official OpenAPI 3.0.0 SERP entries
  results?:
    | number
    | {
        organic?: MangoolsSerpRawItem[] | null;
      }
    | MangoolsSerpRawItem[]
    | null;
};

/**
 * Stage A live inspection (2026-11): Mangools `/kwfinder/serps` places SERP
 * metadata keys at the TOP LEVEL of the response JSON
 * (`{ rkID, serp, kwOpps, searchIntent, contentTypes, serpFeatures, ... }`),
 * while legacy fixtures occasionally nest them under `serp` or `data.serp`.
 * Both shapes (plus their snake_case twins) are declared optional & unknown so
 * the parser can resolve them deterministically without assuming non-null.
 */
export type MangoolsSerpRawResponse = {
  status?: string;
  rkID?: string | null;
  serp?: MangoolsSerpRawData | null;
  kwOpps?: unknown;
  kw_opps?: unknown;
  searchIntent?: unknown;
  search_intent?: unknown;
  contentTypes?: unknown;
  content_types?: unknown;
  serpFeatures?: unknown;
  serp_features?: unknown;
  serpFeaturesImpact?: unknown;
  serp_features_impact?: unknown;
  totalResults?: unknown;
  total_results?: unknown;
  data?: {
    serp?: MangoolsSerpRawData | null;
    kwOpps?: unknown;
    kw_opps?: unknown;
    searchIntent?: unknown;
    search_intent?: unknown;
    contentTypes?: unknown;
    content_types?: unknown;
    serpFeatures?: unknown;
    serp_features?: unknown;
    serpFeaturesImpact?: unknown;
    serp_features_impact?: unknown;
    totalResults?: unknown;
    total_results?: unknown;
  } | null;
};

export type MangoolsPoolDetail = {
  limit?: number | null;
  remaining?: number | null;
  reset?: number | string | null;
  reset_in_seconds?: number | null;
};

export type MangoolsLimitsRawResponse = {
  "competitor-keywords-rows"?: number | null;
  "related-keywords-rows"?: number | null;
  "reqs-per-short-period"?: number | null;
  highestPlan?: string | null;
  platformPlan?: string | null;
  upgraded_account?: boolean | null;
  api_quota?: {
    limit?: number | null;
    remaining?: number | null;
    reset?: number | string | null;
    serps?: MangoolsPoolDetail | null;
    "related-keywords"?: MangoolsPoolDetail | null;
  } | null;
  permanent_credits?: {
    serps?:
      | number
      | { limit?: number | null; remaining?: number | null }
      | null;
    keywords?: number | null;
    "related-keywords"?:
      | number
      | { limit?: number | null; remaining?: number | null }
      | null;
  } | null;
  resources?: {
    serps?: MangoolsPoolDetail | null;
    "related-keywords"?: MangoolsPoolDetail | null;
    links?: MangoolsPoolDetail | null;
    "sp-overview"?: MangoolsPoolDetail | null;
  } | null;
  pools?: {
    serps?: MangoolsPoolDetail | null;
    "related-keywords"?: MangoolsPoolDetail | null;
    links?: MangoolsPoolDetail | null;
    siteprofiler?: MangoolsPoolDetail | null;
    sites?: MangoolsPoolDetail | null;
  } | null;
  /**
   * Explicit verified reduced-billing entitlement (1 unit per daily lookup /
   * LinkMiner row). `upgraded_account` alone does NOT prove the reduced rate
   * (live evidence 2026-11: a trial account deducted 2 units per backlink
   * row); an absent flag is UNVERIFIED and must keep the conservative 2x
   * default.
   */
  verified_reduced_daily_billing?: boolean | null;
};

export type MangoolsNormalizedPoolStatus = {
  limit: number;
  remaining: number;
  welcomeLimit: number;
  welcomeRemaining: number;
  dailyLimit: number;
  dailyRemaining: number;
  resetInSeconds: number | null;
  chargeSource: "welcome" | "daily" | "exhausted";
};

export type MangoolsLimitsSummary = {
  serpsRemaining: number;
  serpsLimit: number;
  keywordsRemaining: number;
  keywordsLimit: number;
  linksRemaining: number;
  linksLimit: number;
  sitesRemaining: number;
  sitesLimit: number;
  pools: {
    serps: MangoolsNormalizedPoolStatus;
    keywords: MangoolsNormalizedPoolStatus;
    links: MangoolsNormalizedPoolStatus;
    sites: MangoolsNormalizedPoolStatus;
  };
  reqsPerShortPeriod: number;
  competitorKeywordsRows: number | null;
  relatedKeywordsRows: number | null;
  highestPlan: string | null;
  platformPlan: string | null;
  upgradedAccount: boolean | null;
  /** Explicit verified reduced-billing entitlement; null = unverified (conservative 2x default). */
  verifiedReducedDailyBilling?: boolean | null;
  raw: MangoolsLimitsRawResponse;
  authenticated: boolean;
  verifiedViaAuthEndpoint?: boolean;
};

export type MangoolsJsonPrimitive = string | number | boolean | null;
export type MangoolsSerializableRecord = Record<
  string,
  | MangoolsJsonPrimitive
  | MangoolsJsonPrimitive[]
  | Record<string, MangoolsJsonPrimitive | MangoolsJsonPrimitive[]>
>;

/** Deterministic lifecycle of one SERP metadata field found in the provider payload. */
export type MangoolsSerpMetadataState =
  | "present"
  | "empty"
  | "null"
  | "missing"
  | "unknown_shape";

/** State map for the six tracked SERP metadata fields. */
export type MangoolsSerpMetadataStatus = {
  searchIntent?: MangoolsSerpMetadataState;
  serpFeatures?: MangoolsSerpMetadataState;
  serpFeaturesImpact?: MangoolsSerpMetadataState;
  contentTypes?: MangoolsSerpMetadataState;
  kwOpps?: MangoolsSerpMetadataState;
  totalResults?: MangoolsSerpMetadataState;
};

export type MangoolsKdCalculationResult = {
  keyword: string;
  keywordDifficulty: number | null; // Numeric 0 is valid! null when no score
  difficultyLabel?: string | null;
  source: "mangools";
  status: "available" | "unavailable";
  rankUpdatedAt: number | null;
  updatedAt: string | null;
  serpCreatedAt?: string | null;
  /** Provider keyword request id from the top-level `rkID` field (null when non-string key present). */
  rkId?: string | null;
  totalResults?: number | null;
  serpFeatures?: string[] | null;
  serpFeaturesImpact?: number | MangoolsSerializableRecord | null;
  searchIntent?: string | string[] | MangoolsSerializableRecord | null;
  contentTypes?: string[] | MangoolsSerializableRecord | null;
  kwOpps?:
    | Array<MangoolsJsonPrimitive | MangoolsSerializableRecord>
    | MangoolsSerializableRecord
    | null;
  /** Deterministic per-field metadata state recorded during parsing. */
  serpMetadataStatus?: MangoolsSerpMetadataStatus;
  nonOrganicItems?: MangoolsNonOrganicSerpItem[];
  evidenceReference?: string | null;
  evidencePersistenceStatus?: "stored" | "partial_failed" | "skipped";
  evidencePersistenceWarning?: string | null;
  platform: MangoolsPlatform;
  locationCode: number;
  languageCode: string;
  fromCache: boolean;
  stale?: boolean;
  confidence: "provider_estimate" | "observed";
  competitorMetrics: MangoolsCompetitorMetric[];
};

/**
 * Bounded, sanitized versioned SERP evidence envelope (`mangools:serp-evidence:v1:*`).
 * Stores permitted structured SERP & URL-level evidence with explicit retention TTL
 * and zero credentials, cookies, or Authorization headers.
 */
export type MangoolsSerpEvidenceEnvelopeV1 = {
  schemaVersion: "v1";
  provider: "mangools";
  endpoint: "/kwfinder/serps";
  retentionPolicy: "bounded_structured_evidence";
  ttlSeconds: number;
  expiresAt: string;
  requestedKeyword: string;
  normalizedKeyword: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
  platform: MangoolsPlatform;
  searchEngine: "google";
  requestTimestamp: string;
  providerMeasuredAt: string | null;
  serpCreatedAt: string | null;
  fetchTimestamp: string;
  originalProviderKd: number | null;
  /** `null` preserved verbatim for missing/null/unknown-shape provider values (never coerced to []). */
  serpFeatures: string[] | null;
  serpFeaturesImpact: number | MangoolsSerializableRecord | null;
  searchIntent: string | string[] | MangoolsSerializableRecord | null;
  contentTypes: string[] | MangoolsSerializableRecord | null;
  kwOpps:
    | Array<MangoolsJsonPrimitive | MangoolsSerializableRecord>
    | MangoolsSerializableRecord
    | null;
  /**
   * Optional Phase 2C metadata state snapshot. Only populated on new Phase 2C
   * writes; legacy Stage A `v1` envelopes omit it and MUST stay integrity-valid
   * (the hash simply covers the object as stored).
   */
  serpMetadataStatus?: MangoolsSerpMetadataStatus;
  nonOrganicItems: MangoolsNonOrganicSerpItem[];
  normalizedUrlEvidence: MangoolsCompetitorMetric[];
  sanitizedProviderSummary: Record<string, unknown> | null;
  organizationId?: string;
  projectId?: string;
  accountFingerprint?: string;
  integrityHash: string;
};

// ================= LinkMiner Types =================
export type LinkMinerLinkItem = {
  urlFrom: string;
  urlTo: string;
  anchor: string;
  nofollow: boolean;
  isNew: boolean;
  isLost: boolean;
  da: number | null;
  pa: number | null;
  cf: number | null;
  tf: number | null;
  ls?: number | null;
  elCount: number | null;
  firstSeen: string | null;
  lastSeen: string | null;
};

export type LinkMinerOverviewResult = {
  target: string;
  scope: "domain" | "url";
  totalBacklinks: number;
  referringDomains: number | null;
  referringIps: number | null;
  returnedPageDistinctDomains?: number | null;
  siteProfilerFallback?: {
    referringDomains: number | null;
    referringIps: number | null;
    source: "siteprofiler_cache";
    fetchedAt: string;
  } | null;
  citationFlow: number | null;
  trustFlow: number | null;
  dofollowRatio: number | null;
  rawReturnedRows?: number;
  links: LinkMinerLinkItem[];
  fetchedAt: string;
  source: "mangools";
  fromCache: boolean;
  stale?: boolean;
};

// ================= SiteProfiler Types =================
export type SiteProfilerTopContent = {
  url: string;
  title: string;
  fbShares: number | null;
  referringDomains: number | null;
};

export type SiteProfilerCompetitor = {
  domain: string;
  similarity: number;
  intersection: number;
};

/** Free, non-billable `/siteprofiler/*` follow-up endpoints for an overview. */
export type SiteProfilerSupplementKey =
  | "top-content"
  | "competitors"
  | "backlink-profile"
  | "audience";

export type SiteProfilerSupplementState =
  | "executed"
  | "cached"
  | "unavailable"
  | "skipped"
  | "failed";

export type SiteProfilerSupplementStatus = {
  key: SiteProfilerSupplementKey;
  state: SiteProfilerSupplementState;
  fetchedAt: string | null;
  reason: string | null;
};

/** Normalized `/siteprofiler/audience` payload (provider shape preserved verbatim as JSON). */
export type SiteProfilerAudienceSupplement = {
  domain: string;
  fetchedAt: string;
  /** Verbatim provider payload serialized as JSON (server-function serializable). */
  rawJson: string;
};

export type SiteProfilerOverviewResult = {
  domain: string;
  da: number | null;
  pa: number | null;
  citationFlow: number | null;
  trustFlow: number | null;
  alexaRank: number | null;
  backlinksCount: number | null;
  referringDomainsCount: number | null;
  referringIpsCount: number | null;
  estimatedMonthlyVisits: number | null;
  topContent: SiteProfilerTopContent[];
  competitors: SiteProfilerCompetitor[];
  /** Response shape: legacy payloads embed top-content/competitors collections directly. */
  payloadShape?: "official" | "legacy";
  /** Audience supplement payload when fetched (free `/siteprofiler/audience` call). */
  audience?: SiteProfilerAudienceSupplement | null;
  /** Per-supplement acquisition state for the free follow-up endpoints. */
  supplements?: SiteProfilerSupplementStatus[];
  fetchedAt: string;
  source: "mangools";
  fromCache: boolean;
  stale?: boolean;
};

// ================= Competitor Research Types =================
export type MangoolsCompetitorKeywordItem = {
  keyword: string;
  searchVolume: number | null;
  cpc: number | null;
  competition: number | null;
  keywordDifficulty: number | null;
  position: number;
  url: string;
  etv: number | null;
};

export type MangoolsCompetitorKeywordsResult = {
  domain: string;
  locationCode: number;
  languageCode: string;
  keywords: MangoolsCompetitorKeywordItem[];
  fetchedAt: string;
  source: "mangools";
  fromCache: boolean;
  stale?: boolean;
};

export type MangoolsKeywordGapItem = {
  keyword: string;
  searchVolume: number | null;
  cpc: number | null;
  competition: number | null;
  keywordDifficulty: number | null;
  targetPosition: number | null; // null if unranked by project
  competitorPositions: Record<string, number>;
  opportunityScore: number;
};

export type MangoolsKeywordGapResult = {
  targetDomain: string;
  competitorDomains: string[];
  locationCode: number;
  languageCode: string;
  keywords: MangoolsKeywordGapItem[];
  fetchedAt: string;
  source: "mangools";
  fromCache: boolean;
  stale?: boolean;
};
