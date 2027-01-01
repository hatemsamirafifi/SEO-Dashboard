import type { KeywordKgrData } from "@/shared/kgr";

export type KeywordIntent =
  | "informational"
  | "commercial"
  | "transactional"
  | "navigational"
  | "unknown";

export type MonthlySearch = {
  year: number;
  month: number;
  searchVolume: number;
};

export type KeywordOpportunitySource =
  | "seranking"
  | "google_ads"
  | "google_ads_planner"
  | "google_ads_keyword_planner"
  | "dataforseo"
  | "gsc"
  | "internal"
  | "mangools"
  | "serper";

export type KeywordDifficultySource = {
  provider:
    | "seranking"
    | "mangools"
    | "dataforseo"
    | "openseo_estimated"
    | "unknown";
  difficulty: number | null;
  updatedAt: string | null;
  rankUpdatedAt?: number | null;
  platform?: "desktop" | "mobile";
  isPrimary?: boolean;
};

export type KeywordResearchSourceStatus =
  | "available"
  | "no_coverage"
  | "unavailable"
  | "network_error"
  | "auth_error"
  | "permission_denied"
  | "rate_limited"
  | "local_budget_limit"
  | "credit_limit"
  | "invalid_response"
  | "skipped";

export type KeywordResearchAttribution = {
  source: KeywordOpportunitySource;
  keyword: string;
  observedAt: string | null;
  cacheStatus: "hit" | "miss" | "stored" | "stale";
  /** Describes the evidence for the opportunity, independent of relevance. */
  confidence: "provider_estimate" | "observed" | "stored_keyword";
  sitePerformance?: {
    impressions: number | null;
    clicks: number | null;
    startDate: string;
    endDate: string;
  };
};

/** Additive currency-conversion provenance for one keyword, produced by the
 *  independent SEO currency engine. The three currency dimensions — source
 *  (provider/billing), market (research target) and display (resolved) — are
 *  independent; conversion is display-only and NEVER mutates stored values. */
export type KeywordCurrencyConversion = {
  sourceCurrencyCode: string;
  marketCurrencyCode: string | null;
  displayCurrencyCode: string | null;
  targetMarket: string | null;
  /** Per-metric provenance for the three monetary planner fields. */
  metrics: {
    averageCpc: KeywordMonetaryConversionProvenance | null;
    lowTopOfPageBid: KeywordMonetaryConversionProvenance | null;
    highTopOfPageBid: KeywordMonetaryConversionProvenance | null;
  };
  /** Aggregated warning when display conversion is unavailable. */
  warning: string | null;
};

export type KeywordMonetaryConversionProvenance = {
  originalAmount: number | null;
  originalAmountMicros: number | null;
  originalCurrency: string;
  convertedAmount: number | null;
  convertedCurrency: string | null;
  exchangeRate: number | null;
  exchangeRateSource: string | null;
  exchangeRateTimestamp: string | null;
  conversionTimestamp: string;
  conversionStatus: string;
  isExchangeRateStale: boolean;
  targetMarket: string | null;
  measurementTimestamp: string | null;
  attributionLabel?: string | null;
  attributionUrl?: string | null;
  warning?: string | null;
};

/** First-party Google Ads Keyword Planner metrics for one keyword, carried
 *  SEPARATELY from the organic fields (searchVolume / cpc /
 *  keywordDifficulty): a Google advertising estimate never overwrites — or
 *  pretends to be — an organic provider's value. Money is in account-
 *  currency units (converted from micros) with the currency attached, and
 *  `sharedEstimate` marks a keyword that is only a close-variant member of
 *  a canonical group whose numbers it shares (never a per-variant volume).
 *  The SEO currency engine fields below are additive display metadata: the
 *  base monetary fields always keep the ORIGINAL provider values. */
export type KeywordGoogleAdsPlannerMetrics = {
  avgMonthlySearches: number | null;
  competition: string | null;
  competitionIndex: number | null;
  lowTopOfPageBid: number | null;
  highTopOfPageBid: number | null;
  /** The serving fetch timestamp of the stored observation. */
  observedAt: string;
  sharedEstimate: boolean;
  /** Canonical keyword of the close-variant group the estimate belongs to. */
  canonicalConcept: string | null;
  currencyCode: string | null;
  /** Additive: the exact Average CPC in the research customer billing currency. */
  averageCpc?: number | null;
  /** Additive: month-level historical searches per calendar month. */
  monthlySearchVolumes?: Array<{
    year: number;
    month: number;
    searches: number | null;
  }>;
  /** Additive: close-variant strings Google measured into the same group. */
  closeVariants?: string[];
  /** Additive: deterministic measurement-group id shared by close variants. */
  sharedMeasurementId?: string;
  /** Additive: which planner pipeline produced this annotation. */
  source?: "google_ads_planner" | "google_ads_keyword_planner";
  /** Additive (SEO currency engine): original source currency of the metrics. */
  sourceCurrencyCode?: string | null;
  /** Additive (SEO currency engine): research target market currency. */
  marketCurrencyCode?: string | null;
  /** Additive (SEO currency engine): resolved display currency. */
  displayCurrencyCode?: string | null;
  /** Additive (SEO currency engine): original monetary amounts (source currency). */
  averageCpcOriginal?: number | null;
  lowTopOfPageBidOriginal?: number | null;
  highTopOfPageBidOriginal?: number | null;
  /** Additive (SEO currency engine): per-metric conversion provenance. */
  currencyConversion?: KeywordCurrencyConversion | null;
};

export type KeywordResearchRow = {
  keyword: string;
  searchVolume: number | null;
  trend: MonthlySearch[];
  keywordDifficulty: number | null;
  cpc: number | null;
  competition: number | null;
  intent: KeywordIntent | null;
  providerIntents?: string[];
  /** First entry produced the row's market metrics. Other entries attest to the keyword only. */
  attribution?: KeywordResearchAttribution[];
  cpcCurrencyCode?: string | null;
  metricAvailability?: Record<
    | "searchVolume"
    | "cpc"
    | "keywordDifficulty"
    | "competition"
    | "intent"
    | "trend",
    boolean
  >;
  matchType?: "exact" | "phrase" | "partial" | "related";
  relevanceScore?: number;
  relevanceTier?: "high" | "medium" | "low";
  isWeaklyRelated?: boolean;
  difficultySources?: Record<string, KeywordDifficultySource>;
  selectedDifficultySource?: string;
  metricSources?: {
    searchVolume?: string | null;
    keywordDifficulty?: string | null;
    cpc?: string | null;
  };
  mangoolsDifficulty?: {
    difficulty: number | null;
    updatedAt: string | null;
    rankUpdatedAt: number | null;
    platform: "desktop" | "mobile";
    status: "available" | "unavailable";
    /** True when the cached Mangools snapshot was served past its TTL. */
    stale?: boolean;
    evidenceCoverage?: "high" | "partial" | "insufficient" | null;
    missingEvidenceReasons?: string[];
  } | null;
  /** Additive (SEO currency engine): primary display currency fields set
   *  when the independent planner served this row's monetary metrics.
   *  `cpc`/`cpcCurrencyCode` may be display-converted while originals stay
   *  in `googleAdsMetrics` + the `*Original` fields below. */
  sourceCurrencyCode?: string | null;
  marketCurrencyCode?: string | null;
  displayCurrencyCode?: string | null;
  averageCpcOriginal?: number | null;
  lowTopOfPageBidOriginal?: number | null;
  highTopOfPageBidOriginal?: number | null;
  currencyConversion?: KeywordCurrencyConversion | null;
  kgr?: KeywordKgrData | null;
};

export type SeedOverviewMetricsStatus =
  | "available"
  | "missing_from_provider"
  | "unavailable"
  | "budget_required";

export type SeedOverviewInfo = {
  keyword: string;
  exactMatchFound: boolean;
  metricsStatus: SeedOverviewMetricsStatus;
  row: KeywordResearchRow | null;
  /** Provider that served the exact lookup (e.g. "seranking"). */
  provider?: string;
  /** True when the payload came from the DataRouter cache without a fresh
   *  provider call. */
  fromCache?: boolean;
};

export type SavedKeywordRow = {
  id: string;
  projectId: string;
  keyword: string;
  locationCode: number;
  languageCode: string;
  createdAt: string;
  searchVolume: number | null;
  cpc: number | null;
  competition: number | null;
  keywordDifficulty: number | null;
  intent: string | null;
  monthlySearches: MonthlySearch[];
  fetchedAt: string | null;
  tags: SavedKeywordTag[];
  /** Present when the project's Google Ads identity has a stored planner
   *  estimate covering this keyword; absent otherwise. */
  googleAdsPlanner?: SavedKeywordGoogleAdsPlanner;
  kgr?: KeywordKgrData | null;
};

export type SavedKeywordTag = {
  id: string;
  name: string;
  normalizedName: string;
  /** Palette key (e.g. "blue"). Null = derive a stable color from the id. */
  color: string | null;
};

/** First-party Google Ads Keyword Planner estimate attached to a saved
 *  keyword when the project's Ads identity has one in the normalized
 *  planner storage. Google-native honesty: absent planner metrics stay
 *  null (NOT organic difficulty or DFS competition), money fields are
 *  currency units (planner micros / 1e6) of `currencyCode`, and a variant
 *  keyword shares its canonical group's estimate (`sharedEstimate`) instead
 *  of getting a copied or summed estimate. `fetchedAt` is the serving
 *  planner fetch the numbers came from. */
export type SavedKeywordGoogleAdsPlanner = {
  /** The canonical keyword this estimate belongs to (normalized text). */
  canonicalKeyword: string;
  isCanonical: boolean;
  sharedEstimate: boolean;
  searchVolume: number | null;
  cpc: number | null;
  lowTopOfPageBid: number | null;
  highTopOfPageBid: number | null;
  competitionLevel: "LOW" | "MEDIUM" | "HIGH" | null;
  competitionIndex: number | null;
  currencyCode: string | null;
  fetchedAt: string;
  /** Months Google reported with a volume; a reported null volume is
   *  absent trend data and is omitted (never fabricated to zero). */
  monthlySearches: MonthlySearch[];
};

export type SavedKeywordTagSummary = SavedKeywordTag & {
  keywordCount: number;
};

export type SerpResultItem = {
  rank: number;
  title: string;
  url: string;
  domain: string;
  description: string;
  etv: number | null;
  estimatedPaidTrafficCost: number | null;
  referringDomains: number | null;
  backlinks: number | null;
  isNew: boolean;
  rankChange: number | null;
  // Competitive enrichment overlay (spec 007, additive): present only when
  // the analysis ran with enrichment. etv/referringDomains/backlinks above
  // keep their snapshot values unless enrichment returned better ones.
  domainRank?: number | null;
  pageRank?: number | null;
  spamScore?: number | null;
  stale?: boolean | null;
  provider?: string | null;
  fetchedAt?: string | null;
  // Row enrichment status — mirrors SerpEnrichmentStatus in
  // server/features/serp/types.ts (kept as literals to avoid a
  // shared→server import; the vocabulary is frozen by contract).
  metricStatus?: "available" | "partial" | "unavailable" | "failed";
};
