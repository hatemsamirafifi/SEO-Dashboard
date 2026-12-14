export type SerperFeatureFlags = {
  /** Existing Google organic SERP (`/search`). */
  googleSearch: boolean;
  /** Serper Autocomplete (`/autocomplete`). Disabled by default. */
  autocompleteDiscovery: boolean;
  /** Related Searches extraction from Serper Search. Disabled by default. */
  relatedSearchesDiscovery: boolean;
  /** People Also Ask extraction from Serper Search. Disabled by default. */
  peopleAlsoAskDiscovery: boolean;
};

export const DEFAULT_SERPER_FEATURE_FLAGS: SerperFeatureFlags = {
  googleSearch: true,
  autocompleteDiscovery: false,
  relatedSearchesDiscovery: false,
  peopleAlsoAskDiscovery: false,
};

export type SerperCreditSettings = {
  dailyLimit: number;
  monthlyLimit: number;
  maxRequestsPerAction: number;
  cacheTtlSeconds: number;
};

export const DEFAULT_SERPER_CREDIT_SETTINGS: SerperCreditSettings = {
  dailyLimit: 50,
  monthlyLimit: 500,
  maxRequestsPerAction: 1,
  cacheTtlSeconds: 86400,
};

export type SerperMarketConfig = {
  locationCode: number;
  gl: string;
  hl: string;
  countryName: string;
};

export type SerperAutocompleteSuggestion = {
  value: string;
  type: string | null;
  relevance: number | null;
};

export type SerperAutocompleteResult = {
  seedKeyword: string;
  normalizedQuery: string;
  locationCode: number;
  gl: string;
  hl: string;
  suggestions: SerperAutocompleteSuggestion[];
  fetchedAt: string;
  source: "serper";
  fromCache: boolean;
};

export type SerperOperationType =
  | "autocomplete_lookup"
  | "google_search"
  | "serp_discovery_lookup"
  | "connection_test";

export type SerperUsageEvent = {
  id: string;
  organizationId: string;
  accountHash: string;
  projectId: string | null;
  reservationId?: string | null;
  operationType: SerperOperationType;
  unitsConsumed: number;
  providerReportedCredits?: number | null;
  cacheHit: boolean;
  status: "success" | "cache_hit" | "failed" | "uncertain" | "reconciled";
  summary: string;
  dayKey: string;
  monthKey: string;
  createdAt: string;
};

export type SerperQuotaReservation = {
  id: string;
  organizationId: string;
  accountHash: string;
  projectId: string | null;
  operationType: SerperOperationType;
  reservedUnits: number;
  verifiedUnits?: number | null;
  status: "reserved" | "committed" | "released" | "uncertain" | "reconciled";
  requestFingerprint: string;
  confirmationToken?: string | null;
  cacheKey?: string | null;
  errorMessage?: string | null;
  dayKey: string;
  monthKey: string;
  expiresAt: string;
  createdAt: string;
  updatedAt?: string;
};

export type SerperSpendBucket = {
  dailySpent: number;
  dailyReserved: number;
  dailyUncertain: number;
  monthlySpent: number;
  monthlyReserved: number;
  monthlyUncertain: number;
};

export type SerperAccountAndOrgSpend = {
  account: SerperSpendBucket;
  organization: SerperSpendBucket;
  byOperation: Record<
    SerperOperationType,
    { spent: number; reserved: number; uncertain: number }
  >;
  telemetry: {
    totalRequests: number;
    upstreamRequests: number;
    billableRequests: number;
    reservedCredits: number;
    committedCredits: number;
    providerReportedCredits: number;
    uncertainCredits: number;
    cacheHits: number;
    avoidedRequests: number;
    searchConsumption: number;
    autocompleteConsumption: number;
    connectionTestConsumption: number;
  };
};
