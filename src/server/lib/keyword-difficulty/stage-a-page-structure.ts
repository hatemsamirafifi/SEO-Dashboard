/**
 * Stage A Lightweight Public Page Structural Analyzer.
 *
 * Collects minimal structural features (H1/H2, title alignment, bounded word count,
 * canonical/JSON-LD presence, internal vs external link counts) from public SERP pages:
 * - SSRF-guarded via `isCrawlableUrl` + `isCrawlTargetBlocked` on start URL & every redirect hop.
 * - Honors `robots.txt` per origin (`parseRobotsTxt`, cached per run).
 * - Enforces per-host spacing (`minHostSpacingMs`), `0` automatic retries, bounded redirects (`<= 3`),
 *   bounded timeout (`10s`), and streamed body byte cap (`<= 256 KiB`).
 * - Stops fail-closed on anti-bot/rate-limit signals via `classifyFetch` (no WAF/CAPTCHA bypass).
 * - Discards raw HTML immediately (`rawHtmlArchived: false`); keeps unavailable fields `null`.
 */
import { classifyFetch } from "@/server/lib/audit/classify-fetch";
import {
  parseRobotsTxt,
  type RobotsResult,
} from "@/server/lib/audit/discovery";
import { isCrawlableUrl } from "@/server/lib/audit/url-policy";
import { normalizeUrl } from "@/server/lib/audit/url-utils";
import { isCrawlTargetBlocked } from "@/server/lib/seo-data/providers/ssrf-guard";
import { scoreArabicTitleAlignment } from "./stage-a-native-kd-models";

const USER_AGENT = "OpenSEO-StageA-Structure/1.0";
const DEFAULT_MAX_BYTES = 262_144;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_ROBOTS_BYTES = 65_536;

export type SafePageStructureStatus =
  | "ok"
  | "ssrf_blocked"
  | "robots_disallowed"
  | "redirect_limit_exceeded"
  | "access_blocked"
  | "non_html"
  | "http_error"
  | "network_error";

export type SafePageStructureResult = {
  requestedUrl: string;
  finalUrl: string | null;
  status: SafePageStructureStatus;
  httpStatus: number | null;
  robotsAllowed: boolean | null;
  rawHtmlArchived: false;
  bytesRead: number;
  truncated: boolean;
  features: {
    title: string | null;
    h1Text: string | null;
    h1Count: number | null;
    h2Count: number | null;
    hasCanonical: boolean | null;
    hasStructuredData: boolean | null;
    wordCount: number | null;
    internalLinkCount: number | null;
    externalLinkCount: number | null;
    h1QueryAlignment01: number | null;
  };
};

function emptyResult(
  requestedUrl: string,
  status: SafePageStructureStatus,
  extra?: Partial<SafePageStructureResult>,
): SafePageStructureResult {
  return {
    requestedUrl,
    finalUrl: extra?.finalUrl ?? null,
    status,
    httpStatus: extra?.httpStatus ?? null,
    robotsAllowed: extra?.robotsAllowed ?? null,
    rawHtmlArchived: false,
    bytesRead: extra?.bytesRead ?? 0,
    truncated: extra?.truncated ?? false,
    features: {
      title: null,
      h1Text: null,
      h1Count: null,
      h2Count: null,
      hasCanonical: null,
      hasStructuredData: null,
      wordCount: null,
      internalLinkCount: null,
      externalLinkCount: null,
      h1QueryAlignment01: null,
    },
  };
}

async function isUrlSafePublic(url: string): Promise<boolean> {
  if (!isCrawlableUrl(url)) return false;
  return !(await isCrawlTargetBlocked(url));
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; bytes: number; truncated: boolean }> {
  if (!response.body) {
    const raw = await response.text();
    const truncated = raw.length > maxBytes;
    const text = truncated ? raw.slice(0, maxBytes) : raw;
    return { text, bytes: text.length, truncated };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      if (total + value.byteLength > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - total));
        total = maxBytes;
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return {
    text: new TextDecoder("utf-8", { fatal: false }).decode(merged),
    bytes: total,
    truncated,
  };
}

const HTML_ENTITY_VALUES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function htmlCodePointToString(codePoint: number): string {
  const isSurrogate = codePoint >= 0xd8_00 && codePoint <= 0xdf_ff;
  if (
    !Number.isInteger(codePoint) ||
    codePoint <= 0 ||
    codePoint > 0x10_ff_ff ||
    isSurrogate
  ) {
    return "�";
  }
  return String.fromCodePoint(codePoint);
}

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#X[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/gu,
    (match, body: string) => {
      if (body.startsWith("#x") || body.startsWith("#X")) {
        return htmlCodePointToString(Number.parseInt(body.slice(2), 16));
      }
      if (body.startsWith("#")) {
        return htmlCodePointToString(Number.parseInt(body.slice(1), 10));
      }
      return HTML_ENTITY_VALUES[body.toLowerCase()] ?? match;
    },
  );
}

function stripTags(raw: string): string {
  const withoutTags = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/giu, " ")
    .replace(/<[^>]+>/gu, " ");
  return decodeHtmlEntities(withoutTags).replace(/\s+/gu, " ").trim();
}

function extractLightweightFeatures(
  html: string,
  finalUrl: string,
  keyword: string,
): SafePageStructureResult["features"] {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/iu.exec(html);
  const title = titleMatch
    ? stripTags(titleMatch[1]).slice(0, 300) || null
    : null;

  const h1Matches = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/giu)];
  const h1Text = h1Matches[0]
    ? stripTags(h1Matches[0][1]).slice(0, 300) || null
    : null;
  const h1Count = h1Matches.length;
  const h2Count = [...html.matchAll(/<h2\b[^>]*>/giu)].length;
  const hasCanonical = /<link\b[^>]*rel\s*=\s*["']?canonical["']?[^>]*>/iu.test(
    html,
  );
  const hasStructuredData = /application\/ld\+json|itemscope|itemtype/iu.test(
    html,
  );

  const visibleText = stripTags(html);
  const wordCount = visibleText
    ? visibleText.split(/\s+/u).filter(Boolean).length
    : 0;

  let originHost = "";
  try {
    originHost = new URL(finalUrl).hostname.toLowerCase();
  } catch {
    originHost = "";
  }
  let internalLinkCount = 0;
  let externalLinkCount = 0;
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["']/giu)) {
    const href = (m[1] ?? "").trim();
    if (!href || /^(mailto:|tel:|javascript:)/iu.test(href)) continue;
    try {
      const target = new URL(href, finalUrl);
      if (target.hostname.toLowerCase() === originHost) internalLinkCount += 1;
      else externalLinkCount += 1;
    } catch {
      internalLinkCount += 1;
    }
  }

  return {
    title,
    h1Text,
    h1Count,
    h2Count,
    hasCanonical,
    hasStructuredData,
    wordCount,
    internalLinkCount,
    externalLinkCount,
    h1QueryAlignment01: h1Text
      ? scoreArabicTitleAlignment(keyword, h1Text).alignment01
      : null,
  };
}

async function resolveOriginRobots(input: {
  origin: string;
  doFetch: typeof fetch;
  robotsCache: Map<string, RobotsResult>;
  timeoutMs: number;
}): Promise<RobotsResult> {
  const hit = input.robotsCache.get(input.origin);
  if (hit) return hit;

  let current = `${input.origin}/robots.txt`;
  let robotsText: string | null = null;
  for (let hop = 0; hop <= 2; hop += 1) {
    if (!(await isUrlSafePublic(current))) break;
    try {
      const res = await input.doFetch(current, {
        headers: { "User-Agent": USER_AGENT },
        redirect: "manual",
        signal: AbortSignal.timeout(Math.min(5_000, input.timeoutMs)),
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        const nextUrl = loc ? normalizeUrl(loc, current) : null;
        if (!nextUrl) break;
        current = nextUrl;
        continue;
      }
      if (res.ok) {
        robotsText = (await readBoundedText(res, DEFAULT_ROBOTS_BYTES)).text;
      }
      break;
    } catch {
      break;
    }
  }
  const parsed = parseRobotsTxt(input.origin, robotsText);
  input.robotsCache.set(input.origin, parsed);
  return parsed;
}

export async function analyzePublicPageStructureSafely(input: {
  url: string;
  keyword: string;
  fetchFn?: typeof fetch;
  robotsCache?: Map<string, RobotsResult>;
  hostLastFetchMs?: Map<string, number>;
  minHostSpacingMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  timeoutMs?: number;
}): Promise<SafePageStructureResult> {
  const doFetch =
    input.fetchFn ??
    ((u: RequestInfo | URL, init?: RequestInit) => fetch(u, init));
  const robotsCache = input.robotsCache ?? new Map<string, RobotsResult>();
  const hostLastFetchMs = input.hostLastFetchMs ?? new Map<string, number>();
  const minSpacing = input.minHostSpacingMs ?? 1_500;
  const maxRedirects = input.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxBytes = input.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = input.timeoutMs ?? 10_000;

  let currentUrl = normalizeUrl(input.url);
  if (!currentUrl || !(await isUrlSafePublic(currentUrl))) {
    return emptyResult(input.url, "ssrf_blocked");
  }

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (!(await isUrlSafePublic(currentUrl))) {
      return emptyResult(input.url, "ssrf_blocked", { finalUrl: currentUrl });
    }
    const parsed = new URL(currentUrl);
    const robots = await resolveOriginRobots({
      origin: parsed.origin,
      doFetch,
      robotsCache,
      timeoutMs,
    });
    if (!robots.isAllowed(currentUrl)) {
      return emptyResult(input.url, "robots_disallowed", {
        finalUrl: currentUrl,
        robotsAllowed: false,
      });
    }

    const host = parsed.hostname.toLowerCase();
    const prevMs = hostLastFetchMs.get(host) ?? 0;
    const waitMs = minSpacing - (Date.now() - prevMs);
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    hostLastFetchMs.set(host, Date.now());

    let res: Response;
    try {
      res = await doFetch(currentUrl, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml",
        },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return emptyResult(input.url, "network_error", {
        finalUrl: currentUrl,
        robotsAllowed: true,
      });
    }

    if (res.status >= 300 && res.status < 400) {
      if (hop === maxRedirects) {
        return emptyResult(input.url, "redirect_limit_exceeded", {
          finalUrl: currentUrl,
          httpStatus: res.status,
          robotsAllowed: true,
        });
      }
      const loc = res.headers.get("location");
      const nextUrl: string | null = loc ? normalizeUrl(loc, currentUrl) : null;
      if (typeof nextUrl !== "string") {
        return emptyResult(input.url, "ssrf_blocked", {
          finalUrl: currentUrl,
          httpStatus: res.status,
          robotsAllowed: true,
        });
      }
      currentUrl = nextUrl;
      continue;
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml")
    ) {
      return emptyResult(input.url, "non_html", {
        finalUrl: currentUrl,
        httpStatus: res.status,
        robotsAllowed: true,
      });
    }

    const body = await readBoundedText(res, maxBytes);
    const fetchClass = classifyFetch(
      res.status,
      Boolean(res.headers.get("cf-mitigated")),
      body.text.slice(0, 4_000),
    );
    if (fetchClass === "blocked" || fetchClass === "rate_limited") {
      return emptyResult(input.url, "access_blocked", {
        finalUrl: currentUrl,
        httpStatus: res.status,
        robotsAllowed: true,
        bytesRead: body.bytes,
        truncated: body.truncated,
      });
    }
    if (!res.ok) {
      return emptyResult(input.url, "http_error", {
        finalUrl: currentUrl,
        httpStatus: res.status,
        robotsAllowed: true,
        bytesRead: body.bytes,
        truncated: body.truncated,
      });
    }

    return {
      requestedUrl: input.url,
      finalUrl: currentUrl,
      status: "ok",
      httpStatus: res.status,
      robotsAllowed: true,
      rawHtmlArchived: false,
      bytesRead: body.bytes,
      truncated: body.truncated,
      features: extractLightweightFeatures(
        body.text,
        currentUrl,
        input.keyword,
      ),
    };
  }

  return emptyResult(input.url, "redirect_limit_exceeded", {
    finalUrl: currentUrl,
    robotsAllowed: true,
  });
}
