import type {
  KeywordOpportunitySource,
  KeywordResearchRow,
  KeywordResearchSourceStatus,
} from "@/types/keywords";

const SEARCH_CONSOLE_COUNTRIES = new Map([
  [2818, "egy"],
  [2682, "sau"],
]);

export function getKeywordResearchCountry(
  locationCode: number,
  languageCode: string,
) {
  return languageCode === "ar"
    ? SEARCH_CONSOLE_COUNTRIES.get(locationCode)
    : undefined;
}

export const KEYWORD_SOURCE_LABELS: Record<KeywordOpportunitySource, string> = {
  seranking: "SE Ranking",
  google_ads: "Google Ads Keyword Planner",
  google_ads_planner: "Google Ads Keyword Planner (stored)",
  google_ads_keyword_planner: "Google Ads Keyword Planner (shared)",
  gsc: "Search Console",
  internal: "Project keywords",
  mangools: "Mangools",
  serper: "Serper Autocomplete",
  dataforseo: "DataForSEO — Historical",
};

export const KEYWORD_SOURCE_STATUS_LABELS: Record<
  KeywordResearchSourceStatus,
  string
> = {
  available: "Opportunities found",
  no_coverage: "No matching opportunities",
  unavailable: "Unavailable",
  network_error: "Network failure",
  auth_error: "Authentication failed",
  permission_denied: "Permission denied",
  rate_limited: "Rate limited",
  local_budget_limit: "Local budget limit reached",
  credit_limit: "Provider credit limit reached",
  invalid_response: "Invalid provider response",
  skipped: "Skipped",
};

export function hasKeywordMarketMetrics(row: KeywordResearchRow) {
  return (
    row.searchVolume != null ||
    row.keywordDifficulty != null ||
    row.cpc != null ||
    row.competition != null ||
    (row.intent != null && row.intent !== "unknown") ||
    Boolean(row.providerIntents?.length) ||
    row.trend.length > 0
  );
}
