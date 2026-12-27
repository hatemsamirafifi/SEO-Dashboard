// Pure SSRF-safe sitemap discovery & resumable bounded public site crawler
// helpers, extracted from samWebResearchTools.ts to keep both modules concise.

import { normalizeAndValidateStartUrl } from "@/server/lib/audit/url-policy";
import {
  fetchRobotsPolicy,
  safePublicFetch,
  type SafeFetchOptions,
} from "./samSafeFetch";
import {
  decodeCrawlCursor,
  encodeCrawlCursor,
  MAX_CURSOR_QUEUE,
  MAX_CURSOR_VISITED,
  normalizeMaxTotalPages,
  sameOrigin,
  type CrawlCursorState,
} from "./samCrawlCursor";
import {
  extractAnalyzedPageSummary,
  parseSitemapDocument,
  type AnalyzedPageSummary,
} from "./samWebResearchHelpers";

export type CrawlDeps = { fetchOptions?: SafeFetchOptions };

export const DEFAULT_CRAWL_BATCH_SIZE = 15;
export const MAX_CRAWL_BATCH_SIZE = 40;
// Legacy aliases kept for existing callers.
export const DEFAULT_CRAWL_PAGES = DEFAULT_CRAWL_BATCH_SIZE;
export const MAX_CRAWL_PAGES = MAX_CRAWL_BATCH_SIZE;

const MAX_SITEMAPS_CHECKED = 12;

export type CrawlCoverageStatus =
  | "complete"
  | "partial_sample"
  | "user_limit_reached";

export type CrawlCoverage = {
  crawledThisBatch: number;
  totalCrawled: number;
  failedCount: number;
  remainingInQueue: number;
  totalDiscovered: number;
  hasMore: boolean;
  isComplete: boolean;
  coverageStatus: CrawlCoverageStatus;
  coverageNote: string;
};

export type CrawlBatchInput = {
  siteUrl: string;
  batchSize?: number;
  maxTotalPages?: number | null;
  cursor?: string | null;
  deps?: CrawlDeps;
};

export type CrawlBatchResult = {
  ok: boolean;
  origin: string;
  robotsAllowed: boolean;
  crawledCount: number;
  failedCount: number;
  pages: AnalyzedPageSummary[];
  nextCursor: string | null;
  coverage: CrawlCoverage;
  unavailableReason?: string;
};

export type CrawlPublicWebsiteOptions = {
  batchSize?: number;
  maxTotalPages?: number | null;
  cursor?: string | null;
  fetchOptions?: SafeFetchOptions;
  deps?: CrawlDeps;
};

function emptyCoverage(
  note: string,
  failedCount = 0,
): CrawlCoverage {
  return {
    crawledThisBatch: 0,
    totalCrawled: 0,
    failedCount,
    remainingInQueue: 0,
    totalDiscovered: 0,
    hasMore: false,
    isComplete: false,
    coverageStatus: "partial_sample",
    coverageNote: note,
  };
}

export async function discoverPublicSitemaps(
  siteUrl: string,
  limit = 100,
  deps: CrawlDeps = {},
): Promise<{
  ok: boolean;
  origin: string;
  sitemapsChecked: string[];
  urls: string[];
  truncated: boolean;
  hasMore: boolean;
  remainingSitemapsCount: number;
  coverageNote: string;
}> {
  const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
  const robots = await fetchRobotsPolicy(siteUrl, deps.fetchOptions);
  const queue = [
    ...robots.sitemapUrls,
    `${robots.origin}/sitemap.xml`,
    `${robots.origin}/sitemap_index.xml`,
  ];
  const seenSitemaps = new Set<string>();
  const collected = new Set<string>();

  while (
    queue.length > 0 &&
    seenSitemaps.size < MAX_SITEMAPS_CHECKED &&
    collected.size < safeLimit
  ) {
    const sitemapUrl = queue.shift();
    if (!sitemapUrl || seenSitemaps.has(sitemapUrl)) continue;
    seenSitemaps.add(sitemapUrl);
    const res = await safePublicFetch(sitemapUrl, {
      ...deps.fetchOptions,
      robots: null,
      accept: "application/xml,text/xml,*/*",
    });
    if (!res.ok) continue;
    const parsed = parseSitemapDocument(res.body, robots.origin);
    for (const nested of parsed.nestedSitemaps) {
      if (!seenSitemaps.has(nested)) queue.push(nested);
    }
    for (const pageUrl of parsed.pageUrls) {
      if (collected.size < safeLimit) collected.add(pageUrl);
    }
  }

  const remainingSitemaps = new Set(
    queue.filter((url) => !seenSitemaps.has(url)),
  );
  const remainingSitemapsCount = remainingSitemaps.size;
  const truncated =
    collected.size >= safeLimit || remainingSitemapsCount > 0;
  const coverageNote = truncated
    ? `Sitemap discovery is incomplete: returned ${collected.size} URL(s) from ${seenSitemaps.size} sitemap(s) checked; ${remainingSitemapsCount} sitemap(s) remain queued${collected.size >= safeLimit ? ` and the ${safeLimit}-URL result limit was reached` : ""}. Treat discovered URLs as a sample, not complete site coverage.`
    : `Sitemap discovery checked ${seenSitemaps.size} sitemap(s) and returned ${collected.size} URL(s).`;

  return {
    ok: true,
    origin: robots.origin,
    sitemapsChecked: [...seenSitemaps],
    urls: [...collected],
    truncated,
    hasMore: truncated,
    remainingSitemapsCount,
    coverageNote,
  };
}

export async function crawlPublicWebsiteBatch(
  input: CrawlBatchInput,
): Promise<CrawlBatchResult> {
  const deps = input.deps ?? {};
  const validate =
    deps.fetchOptions?.validateUrl ?? normalizeAndValidateStartUrl;
  let rootUrl: string;
  try {
    rootUrl = await validate(input.siteUrl);
  } catch {
    return {
      ok: false,
      origin: input.siteUrl,
      robotsAllowed: false,
      crawledCount: 0,
      failedCount: 1,
      pages: [],
      nextCursor: null,
      coverage: emptyCoverage(
        "Crawl blocked: the target URL was rejected by SSRF/URL validation. No pages were crawled.",
        1,
      ),
      unavailableReason: "blocked_ssrf",
    };
  }
  const origin = new URL(rootUrl).origin;
  const batchSize = Math.min(
    MAX_CRAWL_BATCH_SIZE,
    Math.max(1, Math.floor(input.batchSize ?? DEFAULT_CRAWL_BATCH_SIZE)),
  );

  let state: CrawlCursorState;
  const rawCursor = input.cursor?.trim() ?? "";
  if (rawCursor.length > 0) {
    const decoded = decodeCrawlCursor(rawCursor, origin);
    if (!decoded) {
      return {
        ok: false,
        origin,
        robotsAllowed: false,
        crawledCount: 0,
        failedCount: 0,
        pages: [],
        nextCursor: null,
        coverage: emptyCoverage(
          "Crawl cursor was rejected: it is malformed, corrupted, or belongs to a different origin. Start a new crawl with cursor omitted.",
        ),
        unavailableReason: "invalid_cursor",
      };
    }
    const cursorMax = decoded.maxTotalPages;
    const explicitMax =
      input.maxTotalPages === undefined
        ? cursorMax
        : normalizeMaxTotalPages(input.maxTotalPages);
    state = {
      ...decoded,
      maxTotalPages: explicitMax,
    };
  } else {
    const sitemap = await discoverPublicSitemaps(
      rootUrl,
      MAX_CURSOR_QUEUE,
      deps,
    );
    const seedQueue = [rootUrl, ...sitemap.urls].filter(
      (url, idx, all) => all.indexOf(url) === idx,
    );
    state = {
      origin,
      visited: [],
      queue: seedQueue.slice(0, MAX_CURSOR_QUEUE),
      totalCrawled: 0,
      failedCount: 0,
      maxTotalPages: normalizeMaxTotalPages(input.maxTotalPages),
    };
  }

  const robots = await fetchRobotsPolicy(rootUrl, deps.fetchOptions);
  const visited = new Set(state.visited);
  const queue = [...state.queue];
  const queued = new Set(queue);
  const pages: AnalyzedPageSummary[] = [];
  let totalCrawled = state.totalCrawled;
  let failedCount = state.failedCount;

  while (queue.length > 0 && pages.length < batchSize) {
    if (
      state.maxTotalPages !== null &&
      totalCrawled >= state.maxTotalPages
    ) {
      break;
    }
    const nextUrl = queue.shift();
    if (!nextUrl || visited.has(nextUrl)) continue;
    queued.delete(nextUrl);
    visited.add(nextUrl);
    if (!sameOrigin(nextUrl, origin)) continue;
    if (!robots.policy.isAllowed(nextUrl)) continue;
    const fetched = await safePublicFetch(nextUrl, {
      ...deps.fetchOptions,
      robots: robots.policy,
    });
    if (!fetched.ok) {
      failedCount += 1;
      continue;
    }
    const page = extractAnalyzedPageSummary({
      html: fetched.body,
      url: fetched.finalUrl,
      statusCode: fetched.statusCode,
      responseTimeMs: fetched.responseTimeMs,
      maxExcerptChars: 2_500,
    });
    pages.push(page);
    totalCrawled += 1;
    for (const link of page.internalLinks) {
      if (
        !visited.has(link.href) &&
        !queued.has(link.href) &&
        link.href.startsWith(origin) &&
        queue.length < MAX_CURSOR_QUEUE
      ) {
        queue.push(link.href);
        queued.add(link.href);
      }
    }
  }

  const remainingInQueue = queue.length;
  const userLimitReached =
    state.maxTotalPages !== null &&
    totalCrawled >= state.maxTotalPages &&
    remainingInQueue > 0;
  const hasMore = remainingInQueue > 0 && !userLimitReached;
  const isComplete = remainingInQueue === 0 && !userLimitReached;
  const coverageStatus: CrawlCoverageStatus = userLimitReached
    ? "user_limit_reached"
    : isComplete
      ? "complete"
      : "partial_sample";
  const nextState: CrawlCursorState = {
    origin,
    visited: [...visited].slice(-MAX_CURSOR_VISITED),
    queue: queue.slice(0, MAX_CURSOR_QUEUE),
    totalCrawled,
    failedCount,
    maxTotalPages: state.maxTotalPages,
  };
  const nextCursor = hasMore ? encodeCrawlCursor(nextState) : null;
  const totalDiscovered = visited.size + queue.length;

  let coverageNote: string;
  if (coverageStatus === "complete") {
    coverageNote = `Complete coverage of discovered URLs: crawled ${totalCrawled} page(s) total (${failedCount} failed) and the queue is empty.`;
  } else if (coverageStatus === "user_limit_reached") {
    coverageNote = `Coverage is NOT complete: reached the configured maxTotalPages=${state.maxTotalPages} ceiling with ${remainingInQueue} discovered URL(s) still queued (${totalCrawled} crawled, ${failedCount} failed). Do not claim complete-site coverage; increase maxTotalPages to continue beyond the user limit.`;
  } else {
    const limitNote =
      state.maxTotalPages !== null
        ? ` maxTotalPages=${state.maxTotalPages} ceiling applies across resumed batches (${Math.max(0, state.maxTotalPages - totalCrawled)} more before the user limit).`
        : " No maxTotalPages ceiling is set.";
    coverageNote = `Partial sample coverage (NOT complete): crawled ${pages.length} page(s) this batch, ${totalCrawled} total, ${failedCount} failed, ${remainingInQueue} remaining in queue.${limitNote} Call crawl_website again with cursor="${nextCursor ?? ""}" to continue.`;
  }

  return {
    ok: pages.length > 0 || totalCrawled > 0,
    origin,
    robotsAllowed: robots.policy.isAllowed(rootUrl),
    crawledCount: pages.length,
    failedCount,
    pages,
    nextCursor,
    coverage: {
      crawledThisBatch: pages.length,
      totalCrawled,
      failedCount,
      remainingInQueue,
      totalDiscovered,
      hasMore,
      isComplete,
      coverageStatus,
      coverageNote,
    },
  };
}

export async function crawlPublicWebsite(
  siteUrl: string,
  maxPagesOrOptions: number | CrawlPublicWebsiteOptions = DEFAULT_CRAWL_PAGES,
  deps: CrawlDeps = {},
): Promise<CrawlBatchResult> {
  if (typeof maxPagesOrOptions === "object" && maxPagesOrOptions !== null) {
    return crawlPublicWebsiteBatch({
      siteUrl,
      batchSize: maxPagesOrOptions.batchSize ?? DEFAULT_CRAWL_BATCH_SIZE,
      maxTotalPages:
        maxPagesOrOptions.maxTotalPages === undefined
          ? null
          : maxPagesOrOptions.maxTotalPages,
      cursor: maxPagesOrOptions.cursor ?? null,
      deps:
        maxPagesOrOptions.deps ??
        (maxPagesOrOptions.fetchOptions
          ? { fetchOptions: maxPagesOrOptions.fetchOptions }
          : {}),
    });
  }
  const cap = Math.min(
    MAX_CRAWL_BATCH_SIZE,
    Math.max(1, Math.floor(maxPagesOrOptions)),
  );
  // Backwards-compatible numeric call: cap total pages at the requested count.
  return crawlPublicWebsiteBatch({
    siteUrl,
    batchSize: cap,
    maxTotalPages: cap,
    deps,
  });
}
