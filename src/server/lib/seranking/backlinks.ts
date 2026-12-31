import { z } from "zod";
import type { SeRankingClient } from "./client";
import { SeRankingError, SeRankingValidationError } from "./errors";
import {
  seRankingAuthorityHistoryItemSchema,
  seRankingBacklinkItemSchema,
  seRankingBacklinkPageItemSchema,
  seRankingBacklinksAuthorityRequestSchema,
  seRankingBacklinksAuthorityResponseSchema,
  seRankingBacklinksHistoryItemSchema,
  seRankingBacklinksRefdomainsCountRequestSchema,
  seRankingBacklinksRefdomainsCountResponseSchema,
  seRankingBacklinksSummarySchema,
  seRankingReferringDomainItemSchema,
} from "./schemas";
import type {
  SeRankingAuthorityHistoryItem,
  SeRankingBacklinkItem,
  SeRankingBacklinkPageItem,
  SeRankingBacklinksAuthorityResponse,
  SeRankingBacklinksHistoryItem,
  SeRankingBacklinksRefdomainsCountResponse,
  SeRankingBacklinksSummary,
  SeRankingReferringDomainItem,
} from "./types";

/**
 * API contract for `POST /v1/backlinks/metrics` (documented, NOT implemented
 * here): it returns aggregate backlink counts, referring domains, subnets, IPs,
 * and dofollow/nofollow statistics for a target. It does NOT return
 * `inlink_rank` or `domain_inlink_rank` page authority values — those come
 * exclusively from the dedicated `POST /v1/backlinks/authority` endpoint.
 */

function extractArrayData(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "object" && raw !== null) {
    const rec = raw as Record<string, unknown>;
    if (Array.isArray(rec.data)) return rec.data;
    if (Array.isArray(rec.items)) return rec.items;
    if (Array.isArray(rec.new_lost_backlinks_count)) {
      return rec.new_lost_backlinks_count;
    }
  }
  return [];
}

export type BacklinksSummaryOptions = {
  target: string;
  mode?: "domain" | "host" | "url";
  noRetry?: boolean;
};

function requireNonEmptyBacklinkTarget(
  target: string | undefined,
  endpoint: string,
): string {
  const trimmed = typeof target === "string" ? target.trim() : "";
  if (trimmed.length === 0) {
    throw new SeRankingError(
      `SE Ranking ${endpoint} requires a non-empty target before upstream HTTP dispatch.`,
    );
  }
  return trimmed;
}

const BACKLINKS_SUMMARY_METRIC_KEYS = [
  "total_backlinks",
  "backlinks",
  "referring_domains",
  "refdomains",
  "referring_ips",
  "ips",
  "referring_subnets",
  "subnets",
  "dofollow",
  "dofollow_backlinks",
  "nofollow",
  "nofollow_backlinks",
  "domain_inlink_rank",
  "inlink_rank",
];

function extractSummaryFallbackCandidate(
  raw: unknown,
  requestedTarget: string,
): Record<string, unknown> | null {
  let candidate: unknown = raw;
  if (Array.isArray(raw)) {
    candidate = raw.length > 0 ? raw[0] : null;
  } else if (typeof raw === "object" && raw !== null) {
    const rec = raw as Record<string, unknown>;
    if (Array.isArray(rec.summary)) {
      candidate = rec.summary.length > 0 ? rec.summary[0] : null;
    } else if (Array.isArray(rec.data)) {
      candidate = rec.data.length > 0 ? rec.data[0] : null;
    } else {
      return null;
    }
  }
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    Array.isArray(candidate)
  ) {
    return null;
  }
  const item = candidate as Record<string, unknown>;
  const hasMetric = BACKLINKS_SUMMARY_METRIC_KEYS.some((key) => key in item);
  if (!hasMetric) return null;
  const hasTarget =
    typeof item.target === "string" && item.target.trim().length > 0;
  return hasTarget ? item : { ...item, target: requestedTarget };
}

export async function getBacklinksSummary(
  client: SeRankingClient,
  options: BacklinksSummaryOptions,
): Promise<SeRankingBacklinksSummary> {
  const target = requireNonEmptyBacklinkTarget(
    options.target,
    "/backlinks/summary",
  );
  const raw = await client.request<unknown>("/backlinks/summary", {
    method: "GET",
    noRetry: options.noRetry ?? true,
    params: {
      target,
      mode: options.mode ?? "domain",
    },
  });

  const parsed = seRankingBacklinksSummarySchema.safeParse(raw);
  if (parsed.success) return parsed.data;

  const fallbackCandidate = extractSummaryFallbackCandidate(raw, target);
  if (fallbackCandidate) {
    const fallbackParsed =
      seRankingBacklinksSummarySchema.safeParse(fallbackCandidate);
    if (fallbackParsed.success) return fallbackParsed.data;
  }

  const issueSummary = parsed.error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
    .join("; ");
  throw new SeRankingValidationError(
    `SE Ranking /backlinks/summary returned an unexpected response shape (${issueSummary})`,
    undefined,
    200,
  );
}

export type BacklinksListOptions = {
  target: string;
  mode?: "domain" | "host" | "url";
  limit?: number;
  offset?: number;
  sort?: string;
  sortOrder?: "asc" | "desc";
  noRetry?: boolean;
};

export async function getReferringDomains(
  client: SeRankingClient,
  options: BacklinksListOptions,
): Promise<{
  items: SeRankingReferringDomainItem[];
  totalCount: number | null;
}> {
  const target = requireNonEmptyBacklinkTarget(
    options.target,
    "/backlinks/refdomains",
  );
  const raw = await client.request<unknown>("/backlinks/refdomains", {
    method: "GET",
    noRetry: options.noRetry ?? true,
    params: {
      target,
      mode: options.mode ?? "domain",
      limit: options.limit ?? 100,
      offset: options.offset ?? 0,
      sort: options.sort,
      sort_order: options.sortOrder,
    },
  });

  const array = extractArrayData(raw);
  const totalCount =
    typeof raw === "object" &&
    raw !== null &&
    "total" in raw &&
    typeof raw.total === "number"
      ? raw.total
      : null;

  return {
    items: z.array(seRankingReferringDomainItemSchema).parse(array),
    totalCount,
  };
}

export async function getBacklinks(
  client: SeRankingClient,
  options: BacklinksListOptions,
): Promise<{ items: SeRankingBacklinkItem[]; totalCount: number | null }> {
  const target = requireNonEmptyBacklinkTarget(
    options.target,
    "/backlinks/all",
  );
  const raw = await client.request<unknown>("/backlinks/all", {
    method: "GET",
    noRetry: options.noRetry ?? true,
    params: {
      target,
      mode: options.mode ?? "domain",
      limit: options.limit ?? 100,
      offset: options.offset ?? 0,
      sort: options.sort,
      sort_order: options.sortOrder,
    },
  });

  const array = extractArrayData(raw);
  const totalCount =
    typeof raw === "object" &&
    raw !== null &&
    "total" in raw &&
    typeof raw.total === "number"
      ? raw.total
      : null;

  return {
    items: z.array(seRankingBacklinkItemSchema).parse(array),
    totalCount,
  };
}

export async function getBacklinkPages(
  client: SeRankingClient,
  options: BacklinksListOptions,
): Promise<{ items: SeRankingBacklinkPageItem[]; totalCount: number | null }> {
  const target = requireNonEmptyBacklinkTarget(
    options.target,
    "/backlinks/indexed-pages",
  );
  const raw = await client.request<unknown>("/backlinks/indexed-pages", {
    method: "GET",
    noRetry: options.noRetry ?? true,
    params: {
      target,
      mode: options.mode ?? "domain",
      limit: options.limit ?? 100,
      offset: options.offset ?? 0,
    },
  });

  const array = extractArrayData(raw);
  const totalCount =
    typeof raw === "object" &&
    raw !== null &&
    "total" in raw &&
    typeof raw.total === "number"
      ? raw.total
      : null;

  return {
    items: z.array(seRankingBacklinkPageItemSchema).parse(array),
    totalCount,
  };
}

export type BacklinksHistoryOptions = {
  target: string;
  mode?: "domain" | "host" | "url";
  dateFrom?: string;
  dateTo?: string;
  noRetry?: boolean;
};

export async function getBacklinksHistory(
  client: SeRankingClient,
  options: BacklinksHistoryOptions,
): Promise<SeRankingBacklinksHistoryItem[]> {
  // Official SE Ranking endpoint: /backlinks/history/cumulative (or /backlinks/history)
  let raw: unknown;
  try {
    raw = await client.request<unknown>("/backlinks/history/cumulative", {
      method: "GET",
      noRetry: options.noRetry ?? true,
      params: {
        target: options.target,
        mode: options.mode ?? "domain",
        date_from: options.dateFrom,
        date_to: options.dateTo,
      },
    });
  } catch (err: unknown) {
    if (err instanceof SeRankingError && err.statusCode === 404) {
      raw = await client.request<unknown>("/backlinks/history", {
        method: "GET",
        noRetry: options.noRetry ?? true,
        params: {
          target: options.target,
          mode: options.mode ?? "domain",
          date_from: options.dateFrom,
          date_to: options.dateTo,
        },
      });
    } else {
      throw err;
    }
  }

  const array = extractArrayData(raw);
  return z.array(seRankingBacklinksHistoryItemSchema).parse(array);
}

export type DomainAuthorityHistoryOptions = {
  target: string;
  dateFrom?: string;
  dateTo?: string;
  granularity?: "by_day" | "by_week" | "by_month";
  noRetry?: boolean;
};

export async function getDomainAuthorityHistory(
  client: SeRankingClient,
  options: DomainAuthorityHistoryOptions,
): Promise<SeRankingAuthorityHistoryItem[]> {
  const raw = await client.request<unknown>(
    "/backlinks/authority/domain/history",
    {
      method: "GET",
      noRetry: options.noRetry ?? true,
      params: {
        target: options.target,
        date_from: options.dateFrom,
        date_to: options.dateTo,
        granularity: options.granularity ?? "by_day",
      },
    },
  );

  const array = extractArrayData(raw);
  return z.array(seRankingAuthorityHistoryItemSchema).parse(array);
}

export type BacklinksAuthorityBatchOptions = {
  targets: string[];
  noRetry?: boolean;
};

/**
 * Batch page-authority lookup via `POST /v1/backlinks/authority`.
 *
 * The request carries ONLY `{ target: string[] }` — no `mode` parameter exists
 * for this endpoint and none is ever assumed or sent. Up to 100 targets per
 * batch at 10 credits per target. The raw response is parsed with a strict
 * schema that preserves measured `0` values while mapping missing/null
 * authority values to `null`.
 */
export async function getBacklinksAuthorityBatch(
  client: SeRankingClient,
  options: BacklinksAuthorityBatchOptions,
): Promise<SeRankingBacklinksAuthorityResponse> {
  const payload = seRankingBacklinksAuthorityRequestSchema.parse({
    target: options.targets,
  });

  const raw = await client.request<unknown>("/backlinks/authority", {
    method: "POST",
    params: { output: "json" },
    body: payload,
    noRetry: options.noRetry ?? true,
  });

  return seRankingBacklinksAuthorityResponseSchema.parse(raw);
}

export type BacklinksRefdomainsCountBatchOptions = {
  targets: string[];
  mode?: "domain" | "host" | "url";
  noRetry?: boolean;
};

/**
 * Batch referring-domain counts via `POST /v1/backlinks/refdomains/count`.
 *
 * Unlike `/backlinks/authority`, this endpoint accepts an explicit `mode`
 * (`domain` | `host` | `url`) which defaults to `"url"` for specific-page
 * batches. Up to 100 targets per batch at 2 credits per target.
 */
export async function getBacklinksRefdomainsCountBatch(
  client: SeRankingClient,
  options: BacklinksRefdomainsCountBatchOptions,
): Promise<SeRankingBacklinksRefdomainsCountResponse> {
  const payload = seRankingBacklinksRefdomainsCountRequestSchema.parse({
    target: options.targets,
    mode: options.mode ?? "url",
  });

  const raw = await client.request<unknown>("/backlinks/refdomains/count", {
    method: "POST",
    params: { output: "json" },
    body: payload,
    noRetry: options.noRetry ?? true,
  });

  return seRankingBacklinksRefdomainsCountResponseSchema.parse(raw);
}
