// Authorized free open-web search (SearXNG with EN/AR localization and URL
// deduplication, falling back to rate-limited DuckDuckGo public HTML).
// Never bypasses CAPTCHAs or access restrictions and never fabricates results.

import { z } from "zod";
import type { SafeFetchOptions } from "./samSafeFetch";
import {
  runDuckDuckGoHtmlSearch,
  type OpenWebSearchResponse,
  type OpenWebSearchResult,
} from "./samDuckDuckGoSearch";

const searxngPayloadSchema = z.object({
  results: z
    .array(
      z.object({
        title: z.string().optional(),
        url: z.string().optional(),
        content: z.string().optional(),
        engine: z.string().optional(),
        engines: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  suggestions: z.array(z.string()).optional(),
  unresponsive_engines: z
    .array(z.tuple([z.string(), z.string()]).or(z.string()))
    .optional(),
});

const SEARXNG_TIMEOUT_MS = 22_000;

function normalizeSearchLanguage(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return undefined;
  const cleaned = trimmed.replaceAll("_", "-");
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(cleaned)) return undefined;
  return cleaned;
}

function canonicalSearchResultUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.hash = "";
    const normalizedPath =
      parsed.pathname.length > 1
        ? parsed.pathname.replace(/\/+$/, "")
        : parsed.pathname;
    parsed.pathname = normalizedPath || "/";
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractUnresponsiveEngineNames(
  entries: ReadonlyArray<string | [string, string]> | undefined,
): string[] {
  if (!entries) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const name = Array.isArray(entry) ? entry[0] : entry;
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names.slice(0, 20);
}

function deduplicateSearxngResults(
  entries: NonNullable<z.infer<typeof searxngPayloadSchema>["results"]>,
  limit: number,
): OpenWebSearchResult[] {
  const results: OpenWebSearchResult[] = [];
  const seenIndexByUrl = new Map<string, number>();

  for (const entry of entries) {
    if (!entry.url) continue;
    const canonical = canonicalSearchResultUrl(entry.url);
    if (!canonical) continue;
    const entryEngines = [
      ...(entry.engines ?? []),
      ...(entry.engine ? [entry.engine] : []),
    ].filter(Boolean);

    const existingIdx = seenIndexByUrl.get(canonical);
    if (existingIdx !== undefined) {
      const existing = results[existingIdx];
      if (existing && entryEngines.length > 0) {
        const merged = new Set([...(existing.engines ?? []), ...entryEngines]);
        existing.engines = [...merged];
      }
      continue;
    }
    if (results.length >= limit) continue;

    let domain = "";
    try {
      domain = new URL(canonical).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    if (!domain) continue;

    seenIndexByUrl.set(canonical, results.length);
    results.push({
      title: (entry.title ?? "").slice(0, 200),
      url: entry.url,
      snippet: (entry.content ?? "").slice(0, 400),
      domain,
      position: results.length + 1,
      ...(entryEngines.length > 0
        ? { engines: [...new Set(entryEngines)] }
        : {}),
    });
  }
  return results;
}

export async function runAuthorizedWebSearch(
  query: string,
  options: {
    language?: string;
    maxResults?: number;
    searxngBaseUrl?: string | null;
    fetchOptions?: SafeFetchOptions;
  },
): Promise<OpenWebSearchResponse> {
  const language = normalizeSearchLanguage(options.language);
  const baseUrl = options.searxngBaseUrl?.trim();
  if (!baseUrl) {
    // Free fallback: DuckDuckGo HTML endpoint (SSRF-safe, strict timeout,
    // rate-limited, honest unavailable on anomaly/CAPTCHA/empty parse).
    return runDuckDuckGoHtmlSearch(query, {
      maxResults: options.maxResults,
      fetchOptions: options.fetchOptions,
    });
  }

  let searxngReason = "search_empty_results";
  let unresponsiveEngines: string[] = [];
  const fetchImpl = options.fetchOptions?.fetchImpl ?? fetch;

  try {
    const url = new URL("/search", baseUrl);
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    if (language) url.searchParams.set("language", language);

    const response = await fetchImpl(url.toString(), {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(SEARXNG_TIMEOUT_MS),
    });
    if (!response.ok) {
      searxngReason = `search_http_${response.status}`;
    } else {
      const rawJson: unknown = await response.json();
      const parsed = searxngPayloadSchema.safeParse(rawJson);
      const payload = parsed.success ? parsed.data : {};
      unresponsiveEngines = extractUnresponsiveEngineNames(
        payload.unresponsive_engines,
      );
      const limit = Math.min(20, Math.max(1, options.maxResults ?? 10));
      const results = deduplicateSearxngResults(payload.results ?? [], limit);
      if (results.length > 0) {
        return {
          available: true,
          source: "searxng",
          query,
          ...(language ? { language } : {}),
          results,
          relatedSearches: (payload.suggestions ?? []).slice(0, 15),
          ...(unresponsiveEngines.length > 0 ? { unresponsiveEngines } : {}),
          provenance: "public_search_observation",
        };
      }
      searxngReason = "search_empty_results";
    }
  } catch {
    searxngReason = "search_network_error";
  }

  // Fallback to free public DuckDuckGo HTML when SearXNG returns empty/error.
  const fallback = await runDuckDuckGoHtmlSearch(query, {
    maxResults: options.maxResults,
    fetchOptions: options.fetchOptions,
  });
  if (fallback.available && fallback.results.length > 0) {
    return {
      ...fallback,
      ...(language ? { language } : {}),
      ...(unresponsiveEngines.length > 0 ? { unresponsiveEngines } : {}),
    };
  }

  return {
    available: false,
    source: "searxng",
    query,
    ...(language ? { language } : {}),
    results: [],
    relatedSearches: [],
    ...(unresponsiveEngines.length > 0 ? { unresponsiveEngines } : {}),
    reason: fallback.reason
      ? `${searxngReason}|${fallback.reason}`
      : searxngReason,
    provenance: "unknown",
  };
}
