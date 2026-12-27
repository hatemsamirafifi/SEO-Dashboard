// Unified SSRF-safe public HTTP fetcher for SAM-3 open-web research.
//
// Reuses `normalizeAndValidateStartUrl` from url-policy.ts on the initial URL
// AND every 3xx redirect hop (max 3 hops), enforces bounded response reading,
// respects timeouts and AbortSignal, and never bypasses authentication,
// CAPTCHAs, paywalls, or robots policies.

import { normalizeAndValidateStartUrl } from "@/server/lib/audit/url-policy";
import { readBoundedText } from "@/server/lib/scrape";
import {
  parseRobotsTxt,
  type RobotsResult,
} from "@/server/lib/audit/discovery";

export type SafeFetchErrorReason =
  | "blocked_ssrf"
  | "blocked_robots"
  | "too_many_redirects"
  | "http_error"
  | "timeout"
  | "network_error";

export type SafeFetchResult =
  | {
      ok: true;
      url: string;
      finalUrl: string;
      statusCode: number;
      contentType: string | null;
      body: string;
      responseTimeMs: number;
    }
  | {
      ok: false;
      url: string;
      reason: SafeFetchErrorReason;
      statusCode?: number;
      error: string;
    };

export type SafeFetchOptions = {
  timeoutMs?: number;
  maxRedirects?: number;
  accept?: string;
  signal?: AbortSignal;
  userAgent?: string;
  robots?: RobotsResult | null;
  validateUrl?: (raw: string) => Promise<string>;
  fetchImpl?: typeof fetch;
};

const DEFAULT_USER_AGENT = "OpenSEO-SAM-Research/3.0 (+https://openseo.so)";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_REDIRECTS = 3;

export async function safePublicFetch(
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const validateUrl = options.validateUrl ?? normalizeAndValidateStartUrl;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const startedAt = Date.now();

  let currentUrl: string;
  try {
    currentUrl = await validateUrl(rawUrl);
  } catch {
    return {
      ok: false,
      url: rawUrl,
      reason: "blocked_ssrf",
      error: "URL blocked by SSRF security policy or invalid URL.",
    };
  }

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (options.robots && !options.robots.isAllowed(currentUrl)) {
      return {
        ok: false,
        url: rawUrl,
        reason: "blocked_robots",
        error: "Disallowed by robots.txt.",
      };
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    let response: Response;
    try {
      response = await fetchImpl(currentUrl, {
        headers: {
          "user-agent": options.userAgent ?? DEFAULT_USER_AGENT,
          accept: options.accept ?? "text/html,application/xhtml+xml,*/*",
        },
        redirect: "manual",
        signal,
      });
    } catch (error) {
      const isTimeout =
        error instanceof Error &&
        (error.name === "TimeoutError" || /timed?\s*out/i.test(error.message));
      return {
        ok: false,
        url: rawUrl,
        reason: isTimeout ? "timeout" : "network_error",
        error: isTimeout
          ? `Request timed out after ${timeoutMs}ms.`
          : "Network request failed.",
      };
    }

    if (response.status >= 300 && response.status < 400) {
      if (hop === maxRedirects) {
        return {
          ok: false,
          url: rawUrl,
          reason: "too_many_redirects",
          statusCode: response.status,
          error: `Exceeded maximum redirects (${maxRedirects}).`,
        };
      }
      const location = response.headers.get("location");
      if (!location) {
        return {
          ok: false,
          url: rawUrl,
          reason: "http_error",
          statusCode: response.status,
          error: "Redirect response missing Location header.",
        };
      }
      try {
        const nextResolved = new URL(location, currentUrl).toString();
        currentUrl = await validateUrl(nextResolved);
      } catch {
        return {
          ok: false,
          url: rawUrl,
          reason: "blocked_ssrf",
          statusCode: response.status,
          error: "Redirect destination blocked by SSRF security policy.",
        };
      }
      continue;
    }

    if (!response.ok) {
      return {
        ok: false,
        url: rawUrl,
        reason: "http_error",
        statusCode: response.status,
        error: `HTTP ${response.status}`,
      };
    }

    const body = await readBoundedText(response);
    if (body === null) {
      return {
        ok: false,
        url: rawUrl,
        reason: "network_error",
        statusCode: response.status,
        error: "Response exceeded maximum allowed byte size.",
      };
    }

    return {
      ok: true,
      url: rawUrl,
      finalUrl: currentUrl,
      statusCode: response.status,
      contentType: response.headers.get("content-type"),
      body,
      responseTimeMs: Math.max(0, Date.now() - startedAt),
    };
  }

  return {
    ok: false,
    url: rawUrl,
    reason: "too_many_redirects",
    error: "Redirect limit reached.",
  };
}

export async function fetchRobotsPolicy(
  originUrl: string,
  options: SafeFetchOptions = {},
): Promise<{
  ok: boolean;
  origin: string;
  rawText: string | null;
  sitemapUrls: string[];
  policy: RobotsResult;
}> {
  const validateUrl = options.validateUrl ?? normalizeAndValidateStartUrl;
  let rootUrl: string;
  try {
    rootUrl = await validateUrl(originUrl);
  } catch {
    const empty = parseRobotsTxt("https://invalid.local", null);
    return {
      ok: false,
      origin: originUrl,
      rawText: null,
      sitemapUrls: [],
      policy: empty,
    };
  }
  const origin = new URL(rootUrl).origin;
  const fetched = await safePublicFetch(`${origin}/robots.txt`, {
    ...options,
    robots: null,
    accept: "text/plain,*/*",
  });
  const rawText = fetched.ok ? fetched.body : null;
  const policy = parseRobotsTxt(origin, rawText);
  return {
    ok: fetched.ok,
    origin,
    rawText,
    sitemapUrls: policy.sitemapUrls,
    policy,
  };
}
