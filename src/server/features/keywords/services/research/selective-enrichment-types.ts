import type { MangoolsClient } from "@/server/lib/mangools/client";
import type { SeRankingClient } from "@/server/lib/seranking/client";
import type { KeywordPlannerClient } from "@/server/lib/google-ads-keyword-planner/client";
import type { ProjectRelevanceCategory } from "./project-relevance";
import type { ProviderCapabilityRow } from "./provider-capabilities";
import type {
  SelectiveEnrichmentField,
  SelectiveEnrichmentProvider,
} from "./selective-enrichment-store";

/** Display-currency preview for the planner's monetary metrics, derived by
 *  the independent SEO currency engine (pure; never touches FX networks). */
export type KeywordPlannerCurrencyPreview = {
  /** Source (billing) currency the provider returns monetary metrics in. */
  sourceCurrencyCode: string;
  /** Research target market's default currency (e.g. EGP for Egypt). */
  marketCurrencyCode: string | null;
  /** Currency display values will show in (source when conversion is off/unavailable). */
  displayCurrencyCode: string | null;
  /** Operator-accurate conversion note for the preview card. */
  conversionNote: string;
  mode: "auto_market" | "original_provider" | "custom";
  customDisplayCurrency: string | null;
};

export type EnrichmentFieldStatus =
  | "available"
  | "cached"
  | "stale"
  | "missing"
  | "unsupported_by_provider"
  | "no_provider_data"
  | "budget_blocked"
  | "pending"
  | "failed";

export type PreviewKeywordEnrichmentRow = {
  keyword: string;
  projectRelevanceCategory: ProjectRelevanceCategory;
  searchVolume: number | null;
  cpc: number | null;
  keywordDifficulty: number | null;
  fieldStatus: Record<SelectiveEnrichmentField, EnrichmentFieldStatus>;
  needsEnrichment: boolean;
};

export type ExcludedEnrichmentKeyword = {
  keyword: string;
  projectRelevanceCategory: ProjectRelevanceCategory;
  reason: "low_relevance" | "no_missing_fields";
};

export type ProviderEnrichmentAssessment = {
  provider: SelectiveEnrichmentProvider;
  label: string;
  configured: boolean;
  enabled: boolean;
  eligible: boolean;
  blockedReason: string | null;
  /** Hashed provider API key, or "unconfigured" when no key is available. */
  accountHash: string;
  supportedFields: SelectiveEnrichmentField[];
  unsupportedFields: SelectiveEnrichmentField[];
  eligibleKeywordCount: number;
  estimatedUnits: number;
  budgetPool: string;
  remainingDailyBudget: number | null;
  remainingMonthlyBudget: number | null;
  remainingProviderPool: number | null;
  chargeSource?: "welcome" | "daily" | "credits";
  egyptArabicWarning: string | null;
  /** Additive unit semantics for providers that are not credit-billed. */
  unitLabel?: "credits" | "lookup_units" | "api_operations";
  /** Additive: the shared research customer billing currency (planner only). */
  billingCurrencyCode?: string | null;
  /** Additive: warning when the target market currency differs (planner only). */
  marketCurrencyMismatchWarning?: string | null;
  /** Additive: keywordPlanNetwork bound to this assessment (planner only). */
  network?: string | null;
  /** Additive: historical month window key bound to this assessment (planner only). */
  dateRangeKey?: string | null;
  /** Additive: display-currency preview from the SEO currency engine (planner only). */
  currencyPreview?: KeywordPlannerCurrencyPreview | null;
};

export type SelectiveEnrichmentPreviewResult = {
  projectId: string;
  locationCode: number;
  languageCode: string;
  fields: SelectiveEnrichmentField[];
  items: PreviewKeywordEnrichmentRow[];
  excludedKeywords: ExcludedEnrichmentKeyword[];
  providerAssessments: Record<
    SelectiveEnrichmentProvider,
    ProviderEnrichmentAssessment
  >;
  selectedProvider: SelectiveEnrichmentProvider;
  eligibleKeywords: string[];
  estimatedCost: number;
  budgetPool: string;
  warnings: string[];
  canExecute: boolean;
  blockedReason: string | null;
  confirmationToken: string | null;
  capabilityMatrix: ProviderCapabilityRow[];
  creditsConsumed: 0;
};

export type SelectiveEnrichmentExecutionItem = {
  keyword: string;
  status:
    | "available"
    | "cached"
    | "no_provider_data"
    | "failed"
    | "budget_blocked";
  uncertain: boolean;
  searchVolume: number | null;
  cpc: number | null;
  keywordDifficulty: number | null;
  provider: SelectiveEnrichmentProvider;
  message?: string;
};

export type SelectiveEnrichmentExecutionResult = {
  provider: SelectiveEnrichmentProvider;
  budgetPool: string;
  creditsReserved: number;
  creditsCommitted: number;
  succeededCount: number;
  noDataCount: number;
  failedCount: number;
  uncertainCount: number;
  items: SelectiveEnrichmentExecutionItem[];
  warnings: string[];
  /** Additive unit semantics for providers that are not credit-billed. */
  unitLabel?: "credits" | "lookup_units" | "api_operations";
  /** Additive: currency monetary metrics were returned in (planner only). */
  billingCurrencyCode?: string | null;
};

export type SelectiveEnrichmentDeps = {
  mangoolsClient?: MangoolsClient;
  seRankingClient?: Pick<SeRankingClient, "request" | "getSubscription">;
  customSeRankingRequestCap?: number;
  customSeRankingMonthlyCap?: number;
  googleAdsKeywordPlannerClient?: Pick<
    KeywordPlannerClient,
    "generateKeywordHistoricalMetrics"
  >;
  googleAdsKeywordPlannerTokenProvider?: () => Promise<string>;
  googleAdsKeywordPlannerNow?: Date;
};
