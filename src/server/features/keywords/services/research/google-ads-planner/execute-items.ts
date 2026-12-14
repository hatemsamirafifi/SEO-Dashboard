import type { KeywordPlannerTargetMarket } from "@/server/lib/google-ads-keyword-planner/historical-metrics";
import {
  normalizeSubmittedKeyword,
  type KeywordPlannerKeywordObservation,
} from "@/server/lib/google-ads-keyword-planner/types";
import {
  GOOGLE_ADS_PLANNER_BUDGET_POOL,
  GOOGLE_ADS_PLANNER_UNIT_LABEL,
  plannerCurrencyMismatchMessage,
  plannerEgyptArabicWarning,
} from "./planner-shared";
import type {
  SelectiveEnrichmentExecutionItem,
  SelectiveEnrichmentExecutionResult,
} from "../selective-enrichment-types";

export function formatPlannerFailureMessage(
  message: string,
  settlement: string,
): string {
  return `${message} (${settlement}; zero auto-retries)`;
}

export function plannerWarnings(
  locationCode: number,
  languageCode: string,
  market: KeywordPlannerTargetMarket | null,
  billingCurrencyCode: string,
): string[] {
  const warnings: string[] = [];
  const egypt = plannerEgyptArabicWarning(locationCode, languageCode);
  const mismatch = plannerCurrencyMismatchMessage({
    market,
    billingCurrencyCode,
  });
  if (egypt) warnings.push(egypt);
  if (mismatch) warnings.push(mismatch);
  return warnings;
}

export function failureItem(input: {
  keyword: string;
  uncertain: boolean;
  message: string;
}): SelectiveEnrichmentExecutionItem {
  return {
    keyword: input.keyword,
    status: "failed",
    uncertain: input.uncertain,
    searchVolume: null,
    cpc: null,
    keywordDifficulty: null,
    provider: "google_ads_keyword_planner",
    message: input.message,
  };
}

export function buildPlannerExecutionItems(input: {
  keywords: string[];
  observations: Map<string, KeywordPlannerKeywordObservation>;
  uncertainKeywords: ReadonlySet<string>;
  plainMessage: string;
}): {
  items: SelectiveEnrichmentExecutionItem[];
  succeededCount: number;
  noDataCount: number;
  failedCount: number;
  uncertainCount: number;
} {
  const items: SelectiveEnrichmentExecutionItem[] = [];
  let succeededCount = 0;
  let noDataCount = 0;
  let failedCount = 0;
  let uncertainCount = 0;
  for (const keyword of input.keywords) {
    const observation = input.observations.get(
      normalizeSubmittedKeyword(keyword),
    );
    const provided = observation?.wasReturnedByProvider === true;
    if (provided) {
      succeededCount += 1;
      items.push({
        keyword,
        status: "available",
        uncertain: false,
        searchVolume: observation?.avgMonthlySearches ?? null,
        cpc: observation?.averageCpc ?? null,
        keywordDifficulty: null,
        provider: "google_ads_keyword_planner",
      });
      continue;
    }
    if (observation) {
      noDataCount += 1;
      items.push({
        keyword,
        status: "no_provider_data",
        uncertain: false,
        searchVolume: null,
        cpc: null,
        keywordDifficulty: null,
        provider: "google_ads_keyword_planner",
      });
      continue;
    }
    failedCount += 1;
    const uncertain = input.uncertainKeywords.has(
      normalizeSubmittedKeyword(keyword),
    );
    if (uncertain) uncertainCount += 1;
    items.push(
      failureItem({ keyword, uncertain, message: input.plainMessage }),
    );
  }
  return { items, succeededCount, noDataCount, failedCount, uncertainCount };
}

export function buildPlannerFailureResult(input: {
  items: SelectiveEnrichmentExecutionItem[];
  chunks: number;
  creditsCommitted: number;
  uncertainCount: number;
  warnings: string[];
  billingCurrencyCode: string;
}): SelectiveEnrichmentExecutionResult {
  return {
    provider: "google_ads_keyword_planner",
    budgetPool: GOOGLE_ADS_PLANNER_BUDGET_POOL,
    creditsReserved: input.chunks,
    creditsCommitted: input.creditsCommitted,
    succeededCount: input.items.filter((item) => item.status === "available")
      .length,
    noDataCount: input.items.filter(
      (item) => item.status === "no_provider_data",
    ).length,
    failedCount: input.items.filter((item) => item.status === "failed").length,
    uncertainCount: input.uncertainCount,
    items: input.items,
    warnings: input.warnings,
    unitLabel: GOOGLE_ADS_PLANNER_UNIT_LABEL,
    billingCurrencyCode: input.billingCurrencyCode,
  };
}
