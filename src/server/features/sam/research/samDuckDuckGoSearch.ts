// Free DuckDuckGo HTML fallback search for SAM-3 open-web research.
//
// Used only when no SearXNG base URL is configured. All network access goes
// through safePublicFetch (SSRF + redirect validation) with a strict timeout
// and a respectful per-isolate rate limit. Never bypasses CAPTCHAs or
// anti-bot challenges — blocked/anomaly responses return an honest
// unavailable status with zero fabricated results.

import * as cheerio from "cheerio";
import { safePublicFetch, type SafeFetchOptions } from "./samSafeFetch";

export type OpenWebSearchResult = {
  title: string;
  url: string;
  snippet: string;
  domain: string;
  position: number;
  engines?: string[];
};

export type OpenWebSearchResponse = {
  available: boolean;
  source: "searxng" | "duckduckgo_public" | "none";
  query: string;
  language?: string;
  results: OpenWebSearchResult[];
  relatedSearches: string[];
  unresponsiveEngines?: string[];
  reason?: string;
  provenance: "public_search_observation" | "unknown";
};

const DUCKDUCKGO_HTML_ENDPOINT = "https://html.duckduckgo.com/html/";
const DUCKDUCKGO_TIMEOUT_MS = 8_000;
const MIN_REQUEST_INTERVAL_MS = 800;

let lastRequestAt = 0;
let rateLimitQueue: Promise<void> = Promise.resolve();

export function resetDuckDuckGoRateLimitForTests(): void {
  lastRequestAt = 0;
  rateLimitQueue = Promise.resolve();
}

async function waitForRateLimitSlot(): Promise<void> {
  const previous = rateLimitQueue;
  let release!: () => void;
  rateLimitQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  const waitMs = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
  if (waitMs > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
  }
  lastRequestAt = Date.now();
  release();
}

const BLOCK_MARKERS =
  /anomaly-modal|anomaly_modal|challenge-form|unusual traffic|verify (?:that )?you are (?:a )?human|are you a robot|bot detection/i;
const BLOCKED_TITLE = /<title>[^<]*(?:captcha|anomaly|error)[^<]*<\/title>/i;

function unavailableDuckDuckGoResponse(
  query: string,
  reason = "search_blocked_or_unavailable",
): OpenWebSearchResponse {
  return {
    available: false,
    source: "duckduckgo_public",
    query,
    results: [],
    relatedSearches: [],
    reason,
    provenance: "unknown",
  };
}

function resolveDuckDuckGoResultUrl(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed, "https://duckduckgo.com/");
  } catch {
    return null;
  }
  const isDuckDuckGoHost =
    parsed.hostname === "duckduckgo.com" ||
    parsed.hostname.endsWith(".duckduckgo.com");
  if (isDuckDuckGoHost) {
    const uddg = parsed.searchParams.get("uddg");
    if (!uddg) return null;
    try {
      const target = new URL(uddg);
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        return null;
      }
      return target.toString();
    } catch {
      return null;
    }
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  return parsed.toString();
}

function parseDuckDuckGoHtml(
  body: string,
  limit: number,
): {
  results: OpenWebSearchResult[];
  relatedSearches: string[];
} {
  const $ = cheerio.load(body);
  const results: OpenWebSearchResult[] = [];
  const seenUrls = new Set<string>();

  $(".result").each((_, element) => {
    if (results.length >= limit) return;
    const root = $(element);
    if (root.hasClass("result--ad")) return;
    const link = root.find("a.result__a").first();
    const href = link.attr("href");
    if (!href) return;
    const url = resolveDuckDuckGoResultUrl(href);
    if (!url || seenUrls.has(url)) return;
    const title = link.text().trim().replace(/\s+/g, " ").slice(0, 200);
    if (!title) return;
    const snippet = root
      .find(".result__snippet")
      .first()
      .text()
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 400);
    let domain: string;
    try {
      domain = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return;
    }
    if (!domain) return;
    seenUrls.add(url);
    results.push({
      title,
      url,
      snippet,
      domain,
      position: results.length + 1,
    });
  });

  const relatedSearches: string[] = [];
  const seenRelated = new Set<string>();
  $(
    ".result--related a.result__a, .result--related .result__snippet a, #related_searches a",
  ).each((_, element) => {
    if (relatedSearches.length >= 15) return;
    const text = $(element).text().trim().replace(/\s+/g, " ");
    if (!text || text.length > 120 || seenRelated.has(text)) return;
    seenRelated.add(text);
    relatedSearches.push(text);
  });

  return { results, relatedSearches };
}

export async function runDuckDuckGoHtmlSearch(
  query: string,
  options: {
    maxResults?: number;
    fetchOptions?: SafeFetchOptions;
  } = {},
): Promise<OpenWebSearchResponse> {
  const limit = Math.min(20, Math.max(1, options.maxResults ?? 10));
  let requestUrl: string;
  try {
    const url = new URL(DUCKDUCKGO_HTML_ENDPOINT);
    url.searchParams.set("q", query);
    requestUrl = url.toString();
  } catch {
    return unavailableDuckDuckGoResponse(query);
  }

  await waitForRateLimitSlot();

  const fetched = await safePublicFetch(requestUrl, {
    ...options.fetchOptions,
    robots: null,
    accept: "text/html,application/xhtml+xml",
    timeoutMs: Math.min(
      DUCKDUCKGO_TIMEOUT_MS,
      options.fetchOptions?.timeoutMs ?? DUCKDUCKGO_TIMEOUT_MS,
    ),
  });
  if (!fetched.ok || fetched.statusCode !== 200) {
    return unavailableDuckDuckGoResponse(query);
  }
  if (BLOCK_MARKERS.test(fetched.body) || BLOCKED_TITLE.test(fetched.body)) {
    return unavailableDuckDuckGoResponse(query);
  }

  const { results, relatedSearches } = parseDuckDuckGoHtml(fetched.body, limit);
  if (results.length === 0) {
    return unavailableDuckDuckGoResponse(query);
  }

  return {
    available: true,
    source: "duckduckgo_public",
    query,
    results,
    relatedSearches,
    provenance: "public_search_observation",
  };
}
