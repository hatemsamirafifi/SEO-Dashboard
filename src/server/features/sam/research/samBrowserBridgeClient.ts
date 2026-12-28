// Client for the isolated Chromium/Playwright browser bridge sidecar.
//
// The bridge is optional: when `SAM_BROWSER_BRIDGE_URL` or
// `SAM_BROWSER_BRIDGE_TOKEN` is missing, `web_browse` reports an honest
// unconfigured state and points the agent at `web_fetch` for static HTML.
// Start URLs are validated app-side before any bridge request is attempted.

import { z } from "zod";
import { normalizeAndValidateStartUrl } from "@/server/lib/audit/url-policy";

const DEFAULT_NAVIGATION_TIMEOUT_MS = 15_000;
const MIN_NAVIGATION_TIMEOUT_MS = 2_000;
const MAX_NAVIGATION_TIMEOUT_MS = 30_000;
const MIN_EXCERPT_CHARS = 500;
const MAX_EXCERPT_CHARS = 20_000;
const BRIDGE_REQUEST_OVERHEAD_MS = 10_000;
const COLD_START_RETRY_DELAY_MS = 250;
const UNCONFIGURED_ERROR =
  "Headless JS browser bridge is not configured in this environment. Use web_fetch for static HTML pages.";

import {
  bridgeFailureSchema,
  checkBrowserBridgeHealth,
  isRetryableColdStartFailure,
  resolveBrowserBridgeConfig,
  waitWithAbort,
  type BrowserBridgeConfig,
  type BrowserBridgeHealth,
} from "./samBrowserBridgeHealth";

export {
  checkBrowserBridgeHealth,
  resolveBrowserBridgeConfig,
  type BrowserBridgeConfig,
  type BrowserBridgeHealth,
};

export type BrowsePageWaitUntil =
  | "load"
  | "domcontentloaded"
  | "networkidle"
  | "commit";

export type BrowsePageOptions = {
  timeoutMs?: number;
  waitUntil?: BrowsePageWaitUntil;
  captureScreenshot?: boolean;
  maxExcerptChars?: number;
  signal?: AbortSignal;
  bridgeUrl?: string | null;
  bridgeToken?: string | null;
  fetchImpl?: typeof fetch;
  validateUrl?: (rawUrl: string) => Promise<string>;
};

export type BrowsePageErrorReason =
  | "browser_bridge_not_configured"
  | "blocked_ssrf"
  | "invalid_request"
  | "timeout"
  | "aborted"
  | "network_error"
  | "bridge_unauthorized"
  | "bridge_busy"
  | "browser_bridge_unavailable"
  | "bridge_http_error"
  | "invalid_response";

export type BrowsePageSuccess = {
  ok: true;
  available: true;
  url: string;
  finalUrl: string;
  statusCode: number;
  title: string;
  metaDescription: string;
  canonical: string | null;
  robotsMeta: string | null;
  isIndexable: boolean;
  headings: { h1: string[]; h2: string[]; h3: string[] };
  visibleText: string;
  wordCount: number;
  internalLinks: { href: string; anchor: string }[];
  externalLinks: { href: string; anchor: string }[];
  structuredDataTypes: string[];
  blockedSubrequestsCount: number;
  renderedWithJs: true;
  provenance: "public_rendered_web_observation";
  contentTrust: "untrusted_research_data";
  screenshotBase64: string | null;
};

export type BrowsePageFailure = {
  ok: false;
  available: boolean;
  url: string;
  reason: BrowsePageErrorReason;
  error: string;
  blockedSubrequestsCount?: number;
};

export type BrowsePageResult = BrowsePageSuccess | BrowsePageFailure;

const linkSchema = z.object({
  href: z.string(),
  anchor: z.string(),
});

const bridgeSuccessSchema = z.object({
  ok: z.literal(true),
  url: z.string(),
  finalUrl: z.string(),
  statusCode: z.number().int(),
  title: z.string(),
  metaDescription: z.string(),
  canonical: z.string().nullable(),
  robotsMeta: z.string().nullable(),
  isIndexable: z.boolean(),
  headings: z.object({
    h1: z.array(z.string()).max(100),
    h2: z.array(z.string()).max(100),
    h3: z.array(z.string()).max(100),
  }),
  visibleText: z.string(),
  wordCount: z.number().int().nonnegative(),
  internalLinks: z.array(linkSchema).max(100),
  externalLinks: z.array(linkSchema).max(100),
  structuredDataTypes: z.array(z.string()).max(100),
  blockedSubrequestsCount: z.number().int().nonnegative(),
  renderedWithJs: z.literal(true),
  provenance: z.literal("public_rendered_web_observation"),
  contentTrust: z.literal("untrusted_research_data"),
  screenshotBase64: z.string().nullable().optional(),
});

function clampNavigationTimeoutMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_NAVIGATION_TIMEOUT_MS;
  }
  return Math.min(
    MAX_NAVIGATION_TIMEOUT_MS,
    Math.max(MIN_NAVIGATION_TIMEOUT_MS, Math.round(value)),
  );
}

function clampExcerptChars(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  return Math.min(
    MAX_EXCERPT_CHARS,
    Math.max(MIN_EXCERPT_CHARS, Math.round(value)),
  );
}

function sanitizeErrorMessage(message: string, token: string | null): string {
  let safe = message;
  if (token) safe = safe.split(token).join("[redacted]");
  return safe.slice(0, 300);
}

function hasBlockedScheme(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    return false;
  }
  // Reject explicit non-http(s) schemes (file:, data:, javascript:, etc.)
  // while still letting bare host[:port] inputs be normalized to https by
  // normalizeAndValidateStartUrl.
  const scheme = /^([a-z][a-z0-9+.-]*):(.+)$/i.exec(raw);
  if (!scheme) return false;
  return !/^\d{1,5}(?:[/?#]|$)/.test(scheme[2]);
}

function failure(
  url: string,
  reason: BrowsePageErrorReason,
  error: string,
  available = true,
  blockedSubrequestsCount?: number,
): BrowsePageFailure {
  return blockedSubrequestsCount === undefined
    ? { ok: false, available, url, reason, error }
    : {
        ok: false,
        available,
        url,
        reason,
        error,
        blockedSubrequestsCount,
      };
}

function mapBridgeFailure(input: {
  rawUrl: string;
  status: number;
  decoded: unknown;
  token: string;
  timeoutMs: number;
}): BrowsePageFailure {
  const { rawUrl, status, decoded, token, timeoutMs } = input;
  const failureBody = bridgeFailureSchema.safeParse(decoded);
  const bodyReason = failureBody.success ? failureBody.data.reason : undefined;
  const bodyError = failureBody.success ? failureBody.data.error : undefined;
  const blockedCount = failureBody.success
    ? failureBody.data.blockedSubrequestsCount
    : undefined;
  const safeBodyError = bodyError
    ? sanitizeErrorMessage(bodyError, token)
    : undefined;

  if (status === 401) {
    return failure(
      rawUrl,
      "bridge_unauthorized",
      "Browser bridge rejected the request credentials.",
    );
  }
  if (status === 403) {
    return failure(
      rawUrl,
      "blocked_ssrf",
      safeBodyError ?? "URL was blocked by the browser bridge SSRF policy.",
      true,
      blockedCount,
    );
  }
  if (status === 429) {
    return failure(
      rawUrl,
      "bridge_busy",
      safeBodyError ??
        "Browser bridge is at capacity; retry the request shortly.",
    );
  }
  if (status === 503) {
    const unconfigured = bodyReason === "browser_bridge_not_configured";
    return failure(
      rawUrl,
      unconfigured
        ? "browser_bridge_not_configured"
        : "browser_bridge_unavailable",
      unconfigured
        ? UNCONFIGURED_ERROR
        : (safeBodyError ?? "Browser bridge is unavailable."),
      false,
    );
  }
  if (status === 504 || bodyReason === "timeout") {
    return failure(
      rawUrl,
      "timeout",
      safeBodyError ?? `Browser navigation timed out after ${timeoutMs}ms.`,
    );
  }
  if (status === 400 || status === 413) {
    return failure(
      rawUrl,
      "invalid_request",
      safeBodyError ?? "Browser bridge rejected the request parameters.",
    );
  }
  if (status === 502) {
    return failure(
      rawUrl,
      "network_error",
      safeBodyError ?? "Browser bridge could not load the page.",
    );
  }
  return failure(
    rawUrl,
    "bridge_http_error",
    safeBodyError ??
      sanitizeErrorMessage(`Browser bridge returned HTTP ${status}.`, token),
  );
}

export async function browsePublicPage(
  url: string,
  options: BrowsePageOptions = {},
): Promise<BrowsePageResult> {
  const rawUrl = url.trim();
  const bridgeUrl = options.bridgeUrl?.trim().replace(/\/+$/, "") ?? "";
  const bridgeToken = options.bridgeToken?.trim() ?? "";
  if (!bridgeUrl || !bridgeToken) {
    return failure(
      rawUrl,
      "browser_bridge_not_configured",
      UNCONFIGURED_ERROR,
      false,
    );
  }

  if (!rawUrl || hasBlockedScheme(rawUrl)) {
    return failure(
      rawUrl,
      "blocked_ssrf",
      "URL blocked by SSRF security policy or invalid URL.",
    );
  }

  const validateUrl = options.validateUrl ?? normalizeAndValidateStartUrl;
  let startUrl: string;
  try {
    startUrl = await validateUrl(rawUrl);
  } catch {
    return failure(
      rawUrl,
      "blocked_ssrf",
      "URL blocked by SSRF security policy or invalid URL.",
    );
  }

  const timeoutMs = clampNavigationTimeoutMs(options.timeoutMs);
  const maxExcerptChars = clampExcerptChars(options.maxExcerptChars);
  const requestTimeoutMs = timeoutMs + BRIDGE_REQUEST_OVERHEAD_MS;
  const body: Record<string, unknown> = {
    url: startUrl,
    timeoutMs,
    captureScreenshot: options.captureScreenshot === true,
  };
  if (options.waitUntil) body.waitUntil = options.waitUntil;
  if (maxExcerptChars !== undefined) body.maxExcerptChars = maxExcerptChars;

  const fetchImpl = options.fetchImpl ?? fetch;

  for (let attempt = 0; attempt <= 1; attempt += 1) {
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), requestTimeoutMs);
    const signals = options.signal
      ? [options.signal, timeoutController.signal]
      : [timeoutController.signal];

    let response: Response;
    let responseText: string;
    try {
      response = await fetchImpl(`${bridgeUrl}/v1/browse`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridgeToken}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any(signals),
      });
      responseText = await response.text();
    } catch {
      if (options.signal?.aborted) {
        return failure(rawUrl, "aborted", "Browser request was aborted.");
      }
      if (timeoutController.signal.aborted) {
        return failure(
          rawUrl,
          "timeout",
          `Browser bridge request timed out after ${requestTimeoutMs}ms.`,
        );
      }
      return failure(
        rawUrl,
        "network_error",
        "Browser bridge network request failed.",
      );
    } finally {
      clearTimeout(timer);
    }

    let decoded: unknown = null;
    try {
      decoded = responseText.trim() ? JSON.parse(responseText) : null;
    } catch {
      decoded = null;
    }
    if (!response.ok) {
      if (
        attempt === 0 &&
        isRetryableColdStartFailure(response.status, decoded)
      ) {
        const waited = await waitWithAbort(
          COLD_START_RETRY_DELAY_MS,
          options.signal,
        );
        if (!waited) {
          return failure(rawUrl, "aborted", "Browser request was aborted.");
        }
        continue;
      }
      return mapBridgeFailure({
        rawUrl,
        status: response.status,
        decoded,
        token: bridgeToken,
        timeoutMs,
      });
    }

    const parsed = bridgeSuccessSchema.safeParse(decoded);
    if (!parsed.success) {
      return failure(
        rawUrl,
        "invalid_response",
        "Browser bridge returned an unexpected response shape.",
      );
    }
    const page = parsed.data;
    return {
      ok: true,
      available: true,
      url: page.url,
      finalUrl: page.finalUrl,
      statusCode: page.statusCode,
      title: page.title,
      metaDescription: page.metaDescription,
      canonical: page.canonical,
      robotsMeta: page.robotsMeta,
      isIndexable: page.isIndexable,
      headings: page.headings,
      visibleText: page.visibleText,
      wordCount: page.wordCount,
      internalLinks: page.internalLinks,
      externalLinks: page.externalLinks,
      structuredDataTypes: page.structuredDataTypes,
      blockedSubrequestsCount: page.blockedSubrequestsCount,
      renderedWithJs: true,
      provenance: "public_rendered_web_observation",
      contentTrust: "untrusted_research_data",
      screenshotBase64: page.screenshotBase64 ?? null,
    };
  }
  return failure(rawUrl, "timeout", "Browser bridge retry budget exhausted.");
}
