export type CapabilitySupportState =
  | "documented_and_verified_live"
  | "documented_and_implemented"
  | "documented_not_implemented"
  | "unsupported";

export type ProviderCapabilityRow = {
  provider: string;
  endpointOrSource: string;
  budgetPool: string;
  costModel: string;
  exactSearchVolume: CapabilitySupportState;
  bulkSearchVolume: CapabilitySupportState;
  cpc: CapabilitySupportState;
  organicKd: CapabilitySupportState;
  relatedKeywords: CapabilitySupportState;
  questions: CapabilitySupportState;
  competitorMetrics: CapabilitySupportState;
  egyptArabicCoverage:
    | "verified_limited"
    | "verified_partial"
    | "insufficient_observed"
    | "first_party_only"
    | "n_a";
  notes: string;
};

/**
 * Read-only capability matrix distinguishing documented capabilities,
 * offline/implemented adapters, unsupported operations, and empirically
 * observed Egyptian Arabic coverage limits.
 */
export function getProviderCapabilityMatrix(): ProviderCapabilityRow[] {
  return [
    {
      provider: "serper_autocomplete",
      endpointOrSource: "POST https://google.serper.dev/autocomplete",
      budgetPool: "Serper Account Budget (daily/monthly query caps)",
      costModel: "1 Serper query credit per lookup",
      exactSearchVolume: "unsupported",
      bulkSearchVolume: "unsupported",
      cpc: "unsupported",
      organicKd: "unsupported",
      relatedKeywords: "documented_and_verified_live",
      questions: "documented_and_verified_live",
      competitorMetrics: "unsupported",
      egyptArabicCoverage: "verified_partial",
      notes:
        "Returns real-time Google query predictions (gl=eg, hl=ar verified live with 5 suggestions). Never supplies Volume, CPC, or KD.",
    },
    {
      provider: "serper_search",
      endpointOrSource: "POST https://google.serper.dev/search",
      budgetPool: "Serper Account Budget (shared with Autocomplete & Tests)",
      costModel: "1+ Serper query credit per SERP page",
      exactSearchVolume: "unsupported",
      bulkSearchVolume: "unsupported",
      cpc: "unsupported",
      organicKd: "unsupported",
      relatedKeywords: "documented_and_implemented",
      questions: "documented_and_implemented",
      competitorMetrics: "unsupported",
      egyptArabicCoverage: "verified_partial",
      notes:
        "Extracts organic SERP, relatedSearches, and peopleAlsoAsk when Google returns them. Does not return Search Volume, CPC, or KD.",
    },
    {
      provider: "mangools_on_demand_kd",
      endpointOrSource: "GET /kwfinder/serp (on-demand KD/SERP)",
      budgetPool: "Mangools Lookups (Welcome / Daily Lookup Pool)",
      costModel: "1 lookup unit per keyword",
      exactSearchVolume: "unsupported",
      bulkSearchVolume: "unsupported",
      cpc: "unsupported",
      organicKd: "documented_and_verified_live",
      relatedKeywords: "unsupported",
      questions: "unsupported",
      competitorMetrics: "documented_and_verified_live",
      egyptArabicCoverage: "verified_partial",
      notes:
        "Verified live on Egypt Arabic desktop (KD=18 for 'إنشاء ملاعب صناعية'). Returns SERP competitors and KD only unless metrics come from keyword endpoints.",
    },
    {
      provider: "mangools_competitor_and_gap",
      endpointOrSource: "Competitor Keywords & Keyword Gap (cached)",
      budgetPool: "Mangools Lookups (Welcome / Daily Lookup Pool)",
      costModel: "1 lookup unit per domain/gap request",
      exactSearchVolume: "documented_and_verified_live",
      bulkSearchVolume: "unsupported",
      cpc: "documented_and_verified_live",
      organicKd: "documented_and_verified_live",
      relatedKeywords: "unsupported",
      questions: "unsupported",
      competitorMetrics: "documented_and_verified_live",
      egyptArabicCoverage: "verified_partial",
      notes:
        "Verified live through cache hydration of project-scoped Competitor Keywords & Keyword Gap runs. Hydrates cached Search Volume, CPC, and partial KD for resolved project competitors at 0 cost.",
    },
    {
      provider: "mangools_keyword_imports",
      endpointOrSource:
        "POST /kwfinder/keyword-imports + POST /kwfinder/keywords",
      budgetPool: "Mangools Lookups",
      costModel: "Per-import lookup",
      exactSearchVolume: "documented_not_implemented",
      bulkSearchVolume: "documented_not_implemented",
      cpc: "documented_not_implemented",
      organicKd: "documented_not_implemented",
      relatedKeywords: "unsupported",
      questions: "unsupported",
      competitorMetrics: "unsupported",
      egyptArabicCoverage: "insufficient_observed",
      notes:
        "Officially documented in Mangools API v3, NOT wired into OpenSEO client; prior testing showed insufficient Egyptian Arabic database coverage.",
    },
    {
      provider: "seranking_export",
      endpointOrSource: "POST /v1/keywords/export",
      budgetPool: "SE Ranking Independent Research Credits",
      costModel: "100 SE Ranking credits per batch (up to 5,000 keywords)",
      exactSearchVolume: "documented_and_implemented",
      bulkSearchVolume: "documented_and_implemented",
      cpc: "documented_and_implemented",
      organicKd: "documented_and_implemented",
      relatedKeywords: "documented_and_implemented",
      questions: "documented_and_implemented",
      competitorMetrics: "unsupported",
      egyptArabicCoverage: "insufficient_observed",
      notes:
        "Implemented for bulk Volume/CPC/KD/intent lookup; previous Egypt Arabic exact-keyword checks returned frequent no_coverage.",
    },
    {
      provider: "google_ads_keyword_planner",
      endpointOrSource:
        "POST /v26/customers/{id}:generateKeywordHistoricalMetrics",
      budgetPool: "Google Ads Keyword Planner Shared API Operations",
      costModel: "1 Google Ads API operation per batch (not credit-billed)",
      exactSearchVolume: "documented_and_implemented",
      bulkSearchVolume: "documented_and_implemented",
      cpc: "documented_and_implemented",
      organicKd: "unsupported",
      relatedKeywords: "unsupported",
      questions: "unsupported",
      competitorMetrics: "unsupported",
      egyptArabicCoverage: "verified_partial",
      notes:
        "Organization-shared research account: historical monthly Search Volume, Average CPC (in customer billing currency), monthly trends and paid-search advertising competition. NEVER supplies Organic Keyword Difficulty.",
    },
    {
      provider: "google_search_console",
      endpointOrSource: "GSC searchAnalytics / gsc_search_performance",
      budgetPool: "Free (First-party OAuth site data)",
      costModel: "0 credits",
      exactSearchVolume: "unsupported",
      bulkSearchVolume: "unsupported",
      cpc: "unsupported",
      organicKd: "unsupported",
      relatedKeywords: "unsupported",
      questions: "unsupported",
      competitorMetrics: "unsupported",
      egyptArabicCoverage: "first_party_only",
      notes:
        "Provides site-specific clicks, impressions, CTR, and avg position only. Impressions are site performance, NOT market Search Volume.",
    },
  ];
}

export type IndependentAuthorityCapabilityRow = {
  provider: string;
  method: "GET" | "POST";
  endpoint: string;
  budgetPool: string;
  creditsPerTarget: number;
  maxTargetsPerBatch: number | null;
  requestShape: string;
  responseShape: string;
  acceptsModeParameter: boolean;
  inlinkRankSupport: "returned" | "unsupported" | "not_applicable";
  domainInlinkRankSupport: "returned" | "unsupported" | "not_applicable";
  isEntitlementPreflight: boolean;
  notes: string;
};

/**
 * Contract-corrected capability matrix for the independent URL-authority pilot
 * (Engine C evidence source). Corrections over the generic matrix:
 *
 * - `POST /v1/backlinks/metrics` does NOT return `inlink_rank` /
 *   `domain_inlink_rank`; page authority comes only from the dedicated
 *   `/backlinks/authority` endpoint.
 * - `/backlinks/authority` accepts a bare `{ target: string[] }` request and
 *   accepts NO `mode` parameter (never assumed, never sent).
 * - `/backlinks/refdomains/count` IS mode-aware (`domain` | `host` | `url`).
 * - SE Ranking inlink_rank (0-1000-ish provider scale) is NOT equivalent to
 *   Moz PA/DA or Mangools LPS and must not be treated as a substitute metric.
 */
export function getIndependentAuthorityCapabilityMatrix(): IndependentAuthorityCapabilityRow[] {
  return [
    {
      provider: "seranking_backlinks_metrics",
      method: "POST",
      endpoint: "POST /v1/backlinks/metrics",
      budgetPool: "SE Ranking Data API Credits",
      creditsPerTarget: 10,
      maxTargetsPerBatch: 100,
      requestShape: "{ target: string[] }",
      responseShape:
        "{ backlinks, refdomains, subnets, ips, dofollow_backlinks, nofollow_backlinks, from_home_page_backlinks }",
      acceptsModeParameter: true,
      inlinkRankSupport: "unsupported",
      domainInlinkRankSupport: "unsupported",
      isEntitlementPreflight: false,
      notes:
        "Returns aggregate backlink counts, referring domains, subnets, IPs, and dofollow/nofollow statistics ONLY. inlink_rank: unsupported, domain_inlink_rank: unsupported — page authority must come from POST /v1/backlinks/authority.",
    },
    {
      provider: "seranking_backlinks_authority",
      method: "POST",
      endpoint: "POST /v1/backlinks/authority",
      budgetPool: "SE Ranking Data API Credits",
      creditsPerTarget: 10,
      maxTargetsPerBatch: 100,
      requestShape:
        "{ target: string[] } (explicitly acceptsModeParameter: false — no mode field is ever assumed or sent)",
      responseShape: "{ pages: [{ url, inlink_rank, domain_inlink_rank }] }",
      acceptsModeParameter: false,
      inlinkRankSupport: "returned",
      domainInlinkRankSupport: "returned",
      isEntitlementPreflight: false,
      notes:
        "Batch page-authority endpoint. inlink_rank / domain_inlink_rank use SE Ranking's own metric system (seranking_inlink_rank); non-equivalent to Moz PA/DA or Mangools LPS and must not be compared numerically against them.",
    },
    {
      provider: "seranking_backlinks_refdomains_count",
      method: "POST",
      endpoint: "POST /v1/backlinks/refdomains/count",
      budgetPool: "SE Ranking Data API Credits",
      creditsPerTarget: 2,
      maxTargetsPerBatch: 100,
      requestShape:
        '{ target: string[], mode: "url" } (acceptsModeParameter: true, defaults to "url" for specific-page batches)',
      responseShape: "{ metrics: [{ target, refdomains }] }",
      acceptsModeParameter: true,
      inlinkRankSupport: "not_applicable",
      domainInlinkRankSupport: "not_applicable",
      isEntitlementPreflight: false,
      notes:
        "Batch referring-domain counts per target. Mode must be explicitly chosen: domain | host | url. 2 credits per target.",
    },
    {
      provider: "seranking_account_subscription",
      method: "GET",
      endpoint: "GET /v1/account/subscription",
      budgetPool: "Free entitlement check (0 credits)",
      creditsPerTarget: 0,
      maxTargetsPerBatch: null,
      requestShape: "{}",
      responseShape:
        "{ status, units_limit, units_left, start_date, expiration_date | expiraton_date }",
      acceptsModeParameter: false,
      inlinkRankSupport: "not_applicable",
      domainInlinkRankSupport: "not_applicable",
      isEntitlementPreflight: true,
      notes:
        "0-credit entitlement preflight before any batch. Verifies subscription status and remaining units; no measurement data returns. SE Ranking misspells the expiration field as expiraton_date (Phase 4A live snapshot; canonical expiration_date wins when present). The response does NOT report a dedicated API Wallet balance: /v1/account/subscription reports general platform units only, which are not equivalent to API Wallet credits.",
    },
  ];
}
