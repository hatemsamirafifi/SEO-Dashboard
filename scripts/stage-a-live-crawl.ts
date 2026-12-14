/**
 * Stage A Native SERP KD bounded public-page crawler (`candidate_a_only`).
 *
 * Wraps `analyzePublicPageStructureSafely` with a hard HTTP-request cap and a
 * shared robots cache / per-host spacing map. It never bypasses blocks, never
 * archives raw HTML, and preserves null page-structure values on failure.
 */
import type { RobotsResult } from "@/server/lib/audit/discovery";
import {
  analyzePublicPageStructureSafely,
  type SafePageStructureResult,
  type SafePageStructureStatus,
} from "@/server/lib/keyword-difficulty/stage-a-page-structure";
import {
  STAGE_A_MAX_CRAWLER_HTTP_REQUESTS,
  type SerpCrawlResult,
} from "./stage-a-live-report-helpers";

export async function crawlSerpUrls(
  uniqueUrls: readonly string[],
  keywordByUrl: ReadonlyMap<string, string>,
): Promise<SerpCrawlResult> {
  const robotsCache = new Map<string, RobotsResult>();
  const hostLastFetchMs = new Map<string, number>();
  let crawlerHttpRequests = 0;
  let capReached = false;

  const countingFetch = async (
    requestInput: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    if (crawlerHttpRequests >= STAGE_A_MAX_CRAWLER_HTTP_REQUESTS) {
      capReached = true;
      throw new Error(
        `stage_a_crawler_http_cap:${STAGE_A_MAX_CRAWLER_HTTP_REQUESTS}`,
      );
    }
    crawlerHttpRequests += 1;
    return fetch(requestInput, init);
  };

  const breakdown: Record<SafePageStructureStatus, number> = {
    ok: 0,
    ssrf_blocked: 0,
    robots_disallowed: 0,
    redirect_limit_exceeded: 0,
    access_blocked: 0,
    non_html: 0,
    http_error: 0,
    network_error: 0,
  };
  const byUrl = new Map<string, SafePageStructureResult>();

  for (const url of uniqueUrls) {
    if (capReached) break;
    const result = await analyzePublicPageStructureSafely({
      url,
      keyword: keywordByUrl.get(url) ?? "",
      fetchFn: countingFetch,
      robotsCache,
      hostLastFetchMs,
      minHostSpacingMs: 1000,
      maxRedirects: 3,
      maxBytes: 262_144,
      timeoutMs: 10_000,
    });
    byUrl.set(url, result);
    breakdown[result.status] += 1;
  }

  return {
    uniqueUrls: [...uniqueUrls],
    keywordByUrl: new Map(keywordByUrl),
    byUrl,
    breakdown,
    crawlerHttpRequests,
    capReached,
    overflowUrlCount: 0,
  };
}
