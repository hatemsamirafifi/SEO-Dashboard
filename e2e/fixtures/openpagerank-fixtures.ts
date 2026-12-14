import {
  normalizeOpenPageRankTarget,
  OPEN_PAGE_RANK_BASE_URL,
  OPEN_PAGE_RANK_NOT_EQUIVALENT_TO,
  type OpenPageRankDomainMetric,
} from "@/server/lib/openpagerank";
import type { OpenPageRankBulkEnrichmentResult } from "@/server/features/openpagerank/OpenPageRankService";

const FIXTURE_HISTORY = [
  { date: "2026-08-01", openPageRank: 1.42, estimated: true },
  { date: "2026-09-01", openPageRank: 1.55, estimated: false },
  { date: "2026-10-01", openPageRank: 1.58, estimated: true },
  { date: "2026-11-01", openPageRank: 1.62, estimated: false },
];

export function getOpenPageRankE2eFixture(
  targets: readonly string[],
  includeHistory: boolean,
): OpenPageRankBulkEnrichmentResult {
  const retrievedAt = "2026-12-08T00:00:00.000Z";
  const asOf = "2026-11-01";
  const items: OpenPageRankDomainMetric[] = targets.map((raw, idx) => {
    const norm = normalizeOpenPageRankTarget(raw);
    const domain = norm.registeredDomain ?? raw;
    const isMissing =
      domain.includes("missing") || domain.includes("grassyardksa");
    const isZero = domain.includes("greengrass") || idx % 4 === 3;
    const history = includeHistory && !isMissing ? FIXTURE_HISTORY : [];
    return {
      requestedInput: raw,
      normalizedHost: norm.normalizedHost,
      registeredDomain: norm.registeredDomain,
      authorityScope: norm.isSubdomain ? "subdomain_host" : "registered_domain",
      found: !isMissing,
      status: isMissing ? "missing" : "available",
      openPageRank: isMissing
        ? null
        : isZero
          ? 0
          : norm.isSubdomain
            ? 1.1
            : 1.62,
      globalRank: isMissing
        ? null
        : isZero
          ? 140_000_000
          : 12_500_000 + idx * 1000,
      authorityWeightedReferringDomains: isMissing ? null : isZero ? 0 : 14,
      asOf,
      retrievedAt,
      monthlyHistory: history,
      measuredHistoryCount: history.filter((h) => !h.estimated).length,
      estimatedHistoryCount: history.filter((h) => h.estimated).length,
      subdomainMetric: norm.isSubdomain
        ? {
            host: norm.normalizedHost ?? raw,
            found: !isMissing,
            status: isMissing ? "missing" : "available",
            openPageRank: isMissing ? null : 1.1,
            globalRank: isMissing ? null : 24_000_000,
            authorityWeightedReferringHosts: isMissing ? null : 5,
            authorityScope: "subdomain_host",
            history,
            measuredHistoryCount: history.filter((h) => !h.estimated).length,
            estimatedHistoryCount: history.filter((h) => h.estimated).length,
            countsTowardMonthlyQuota: false,
          }
        : null,
      providerProvenance: {
        provider: "open_page_rank",
        baseUrl: OPEN_PAGE_RANK_BASE_URL,
        underlyingDataSource: "common_crawl_open_web_graph",
        asOf,
        retrievedAt,
        notEquivalentTo: OPEN_PAGE_RANK_NOT_EQUIVALENT_TO,
        weightedReferringDomainsNote:
          "Authority-weighted referring domain/host count from Common Crawl web graph; NOT a literal raw backlink count.",
        scopeNote:
          "Domain/host-level authority only (not page-level authority, Moz DA/PA, Mangools LPS, or SE Ranking InLink Rank).",
      },
    };
  });

  const uniqueDomains = new Set(
    items.map((i) => i.registeredDomain).filter((d): d is string => Boolean(d)),
  );

  return {
    executed: true,
    asOf,
    retrievedAt,
    latencyMs: 28,
    estimatedQuotaCost: uniqueDomains.size,
    actualQuotaConsumedEstimate: uniqueDomains.size,
    quotaHeaders: {
      rateLimitLimit: 60,
      rateLimitRemaining: 59,
      rateLimitReset: null,
      domainsLimit: 30000,
      domainsRemaining: 30000 - uniqueDomains.size,
      domainsReset: null,
      retryAfterSeconds: null,
    },
    invalidInputs: [],
    items,
  };
}
