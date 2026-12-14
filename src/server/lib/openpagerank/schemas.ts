import { z } from "zod";
import {
  OPEN_PAGE_RANK_BASE_URL,
  OPEN_PAGE_RANK_NOT_EQUIVALENT_TO,
  type OpenPageRankDomainMetric,
  type OpenPageRankHistoryPoint,
  type OpenPageRankHostMetric,
  type OpenPageRankQuotaHeaders,
} from "./types";

export const openPageRankHealthResponseSchema = z.object({
  status: z.string().min(1),
  as_of: z.string().nullable().optional(),
  redis: z.string().nullable().optional(),
});

export const openPageRankUsageResponseSchema = z.object({
  tier: z.string().min(1),
  monthly_domain_limit: z.number().int().min(0),
  domains_used: z.number().int().min(0),
  domains_remaining: z.number().int().min(0),
  resets_at: z.string().nullable().optional(),
  requests_per_minute: z.number().int().min(1),
});

export const openPageRankHistoryEntrySchema = z.object({
  date: z.string().min(1),
  open_page_rank: z.number().min(0).max(10),
  estimated: z.boolean(),
});

export const openPageRankHostEntrySchema = z.object({
  host: z.string().min(1),
  found: z.boolean(),
  open_page_rank: z.number().min(0).max(10).nullable().optional(),
  rank: z.number().int().min(1).nullable().optional(),
  referring_hosts: z.number().int().min(0).nullable().optional(),
  history: z.array(openPageRankHistoryEntrySchema).optional(),
});

export const openPageRankBulkResultEntrySchema = z.object({
  domain: z.string().min(1),
  found: z.boolean(),
  open_page_rank: z.number().min(0).max(10).nullable().optional(),
  rank: z.number().int().min(1).nullable().optional(),
  referring_domains: z.number().int().min(0).nullable().optional(),
  history: z.array(openPageRankHistoryEntrySchema).optional(),
  hosts: z.array(openPageRankHostEntrySchema).optional(),
});

export const openPageRankBulkResponseSchema = z.object({
  as_of: z.string().min(1),
  count: z.number().int().min(0),
  results: z.array(openPageRankBulkResultEntrySchema),
  invalid: z.array(z.string()).default([]),
});

export const openPageRankApiErrorBodySchema = z.object({
  error: z.object({
    type: z.string().min(1).optional(),
    message: z.string().min(1),
  }),
});

export type OpenPageRankBulkResultEntry = z.infer<
  typeof openPageRankBulkResultEntrySchema
>;
export type OpenPageRankHostEntry = z.infer<typeof openPageRankHostEntrySchema>;

function parseIntHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (!raw) return null;
  const num = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(num) ? num : null;
}

export function extractOpenPageRankQuotaHeaders(
  headers: Headers,
): OpenPageRankQuotaHeaders {
  return {
    rateLimitLimit: parseIntHeader(headers, "x-ratelimit-limit"),
    rateLimitRemaining: parseIntHeader(headers, "x-ratelimit-remaining"),
    rateLimitReset: parseIntHeader(headers, "x-ratelimit-reset"),
    domainsLimit: parseIntHeader(headers, "x-domains-limit"),
    domainsRemaining: parseIntHeader(headers, "x-domains-remaining"),
    domainsReset: parseIntHeader(headers, "x-domains-reset"),
    retryAfterSeconds: parseIntHeader(headers, "retry-after"),
  };
}

export function splitHistoryCounts(
  rawHistory:
    | Array<{ date: string; open_page_rank: number; estimated: boolean }>
    | undefined,
): {
  monthlyHistory: OpenPageRankHistoryPoint[];
  measuredHistoryCount: number;
  estimatedHistoryCount: number;
} {
  let measuredHistoryCount = 0;
  let estimatedHistoryCount = 0;
  const monthlyHistory = (rawHistory ?? []).map((point) => {
    if (point.estimated) estimatedHistoryCount += 1;
    else measuredHistoryCount += 1;
    return {
      date: point.date,
      openPageRank: point.open_page_rank,
      estimated: point.estimated,
    };
  });
  return { monthlyHistory, measuredHistoryCount, estimatedHistoryCount };
}

export function buildOprProvenance(asOf: string | null, retrievedAt: string) {
  return {
    provider: "open_page_rank" as const,
    baseUrl: OPEN_PAGE_RANK_BASE_URL,
    underlyingDataSource: "common_crawl_open_web_graph" as const,
    asOf,
    retrievedAt,
    notEquivalentTo: OPEN_PAGE_RANK_NOT_EQUIVALENT_TO,
    weightedReferringDomainsNote:
      "Authority-weighted referring domain/host count from the Common Crawl web graph; NOT a literal raw backlink count.",
    scopeNote:
      "Domain/host-level authority only (not page-level authority, Moz DA/PA, Mangools LPS, or SE Ranking InLink Rank).",
  };
}

export function buildInvalidOprMetric(input: {
  requestedInput: string;
  normalizedHost: string | null;
  registeredDomain: string | null;
  authorityScope: "registered_domain" | "subdomain_host";
  asOf: string | null;
  retrievedAt: string;
}): OpenPageRankDomainMetric {
  return {
    requestedInput: input.requestedInput,
    normalizedHost: input.normalizedHost,
    registeredDomain: input.registeredDomain,
    authorityScope: input.authorityScope,
    found: false,
    status: "invalid_input",
    openPageRank: null,
    globalRank: null,
    authorityWeightedReferringDomains: null,
    asOf: input.asOf,
    retrievedAt: input.retrievedAt,
    monthlyHistory: [],
    measuredHistoryCount: 0,
    estimatedHistoryCount: 0,
    subdomainMetric: null,
    providerProvenance: buildOprProvenance(input.asOf, input.retrievedAt),
  };
}

export function mapOprHostMetric(
  row: OpenPageRankBulkResultEntry | null,
  normalizedHost: string,
): OpenPageRankHostMetric | null {
  const hostRow = row?.hosts?.find(
    (h) => h.host.toLowerCase() === normalizedHost.toLowerCase(),
  );
  if (!hostRow) return null;
  const hist = splitHistoryCounts(hostRow.history);
  return {
    host: hostRow.host.toLowerCase(),
    found: hostRow.found,
    status: hostRow.found ? "available" : "missing",
    openPageRank: hostRow.found ? (hostRow.open_page_rank ?? null) : null,
    globalRank: hostRow.found ? (hostRow.rank ?? null) : null,
    authorityWeightedReferringHosts: hostRow.found
      ? (hostRow.referring_hosts ?? null)
      : null,
    authorityScope: "subdomain_host",
    history: hist.monthlyHistory,
    measuredHistoryCount: hist.measuredHistoryCount,
    estimatedHistoryCount: hist.estimatedHistoryCount,
    countsTowardMonthlyQuota: false,
  };
}
