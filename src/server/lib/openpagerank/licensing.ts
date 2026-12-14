/**
 * Open Page Rank licensing, Terms of Service, and cache governance assessment.
 *
 * Grounded strictly in Keywords Everywhere's published Terms of Service
 * (`https://keywordseverywhere.com/terms.html`, updated May 30, 2023) and the
 * published Open Page Rank docs/methodology/pricing pages. Avoids inventing
 * unverified contractual prohibitions while distinguishing open-source Common
 * Crawl data from Keywords Everywhere's calculated API outputs.
 */
import type { OpenPageRankCachePolicy, OpenPageRankPlanTier } from "./types";

export const OPEN_PAGE_RANK_LICENSE_POLICY = {
  termsUrl: "https://keywordseverywhere.com/terms.html",
  termsUpdatedAt: "2023-05-30",
  docsUrl: "https://keywordseverywhere.com/openpagerank/docs",
  methodologyUrl: "https://keywordseverywhere.com/openpagerank/methodology",
  pricingUrl: "https://keywordseverywhere.com/openpagerank/pricing",
} as const;

export type OpenPageRankGovernanceAssessment = {
  provider: "open_page_rank";
  termsSummary: string[];
  openSourceVsCalculatedOutput: {
    openSourceSource: string;
    providerCalculatedOutputs: string[];
  };
  freeTierOperationalRules: string[];
  recommendedDefaultCachePolicy: "request_scoped";
  mirrorDatasetProhibited: true;
  derivedKdStatus: "inactive_blocked";
  notes: string[];
};

export function assessOpenPageRankGovernance(options?: {
  planTier?: OpenPageRankPlanTier;
  cachePolicy?: OpenPageRankCachePolicy;
}): OpenPageRankGovernanceAssessment {
  const tier = options?.planTier ?? "free";
  const cachePolicy = options?.cachePolicy ?? "request_scoped";

  return {
    provider: "open_page_rank",
    termsSummary: [
      "Keywords Everywhere Terms of Service (Section 5, updated 2023-05-30) retain provider and third-party intellectual property, trademarks, and branding without transferring ownership to customers.",
      "Published Open Page Rank documentation grants API access under account monthly domain allowances and rate limits (30,000 domains/month and 60 req/min observed on Free plan; paid plans grant higher monthly domain/RPM quotas).",
      "Written permission clauses specific to Open Page Rank APIs are NOT asserted beyond what is published: where persistent historical caching or commercial derived redistribution is not explicitly granted in published terms, OpenSEO defaults to request-scoped processing and does not mirror multi-year datasets.",
    ],
    openSourceVsCalculatedOutput: {
      openSourceSource:
        "Common Crawl public web graph (open nonprofit dataset released by Common Crawl).",
      providerCalculatedOutputs: [
        "open_page_rank (0-10 normalized logarithmic global PageRank score)",
        "rank (global PageRank rank)",
        "referring_domains / referring_hosts (authority-weighted linking domain/host counts)",
        "spam-network filtering and multi-release score calibration (historical series since 2018)",
      ],
    },
    freeTierOperationalRules: [
      tier === "free"
        ? "Free API keys bind to one configured IPv4 address (changeable once weekly); calls from another IPv4 return HTTP 403 (address_error)."
        : `Account tier '${tier}' is not single-IPv4 bound per docs, though single-egress discipline is recommended.`,
      "Maximum 100 unique domains or hostnames per POST /v1/domains/bulk request.",
      "Subdomain hosts returned alongside their registered root domain do not add extra monthly quota within the same request; repeated domains in separate requests may consume additional quota.",
      "Monthly limits reset on the 1st of each UTC month; over-limit requests are rejected cleanly without charging extra.",
    ],
    recommendedDefaultCachePolicy: "request_scoped",
    mirrorDatasetProhibited: true,
    derivedKdStatus: "inactive_blocked",
    notes: [
      `Configured OpenSEO cachePolicy: ${cachePolicy} (persistent multi-year mirroring disabled).`,
      "No active contact with Keywords Everywhere support was made during integration.",
      "Independent numeric KD scoring (Engine C) and weight calibration stay separately gated (`inactive_blocked`, `numericKd: null`) until blinded Stage A/B validation passes.",
    ],
  };
}
