import { getAuth } from "@/lib/auth";
import { GSC_OAUTH_PROVIDER_ID } from "@/shared/gsc";

const GSC_API_BASE = "https://www.googleapis.com/webmasters/v3";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const MAX_TRANSIENT_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 250;

const TRANSIENT_NETWORK_MARKERS = [
  "dns lookup failed",
  "temporary failure in name resolution",
  "eai_again",
  "eai_noname",
  "enotfound",
  "getaddrinfo",
  "econnreset",
  "etimedout",
  "econnrefused",
  "connect timeout",
  "und_err_connect_timeout",
  "connection timed out",
  "timed out",
  "fetch failed",
  "network error",
  "socket hang up",
  "internal error; reference",
];

function getErrorField(value: object, key: string): unknown {
  return key in value ? Reflect.get(value, key) : undefined;
}

export function isTransientGscNetworkError(error: unknown, depth = 0): boolean {
  if (depth > 4 || error == null) return false;
  if (typeof error === "string") {
    const lower = error.toLowerCase();
    return TRANSIENT_NETWORK_MARKERS.some((marker) => lower.includes(marker));
  }
  if (typeof error !== "object") return false;
  if (getErrorField(error, "name") === "GscNetworkError") return true;
  const msg = getErrorField(error, "message");
  const code = getErrorField(error, "code");
  const haystack = [
    typeof msg === "string" ? msg : "",
    typeof code === "string" ? code : "",
  ]
    .join(" ")
    .toLowerCase();
  if (
    haystack &&
    TRANSIENT_NETWORK_MARKERS.some((marker) => haystack.includes(marker))
  ) {
    return true;
  }
  for (const nestedKey of ["cause", "body", "error"] as const) {
    const nested = getErrorField(error, nestedKey);
    if (nested != null && isTransientGscNetworkError(nested, depth + 1)) {
      return true;
    }
  }
  return false;
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

async function withTransientRetry<T>(
  operation: () => Promise<T>,
  baseDelayMs: number,
  shouldRetryError: (error: unknown) => boolean,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_TRANSIENT_RETRIES + 1; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt > MAX_TRANSIENT_RETRIES || !shouldRetryError(error)) {
        throw error;
      }
      const delayMs = baseDelayMs * Math.pow(2, attempt - 1);
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

/** A GSC REST call returned a non-2xx status. `status` drives user-facing messaging. */
export class GscApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: string,
  ) {
    super(message);
    this.name = "GscApiError";
  }

  get apiDisabled(): boolean {
    return Boolean(
      this.status === 403 &&
      this.body &&
      (this.body.includes("SERVICE_DISABLED") ||
        this.body.includes("has not been used in project") ||
        this.body.includes("it is disabled")),
    );
  }
}

/** No fresh access token could be minted — the user revoked the grant, or the
 *  refresh token expired (e.g. weekly in Google's OAuth "Testing" mode). */
export class GscTokenError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = "GscTokenError";
  }
}

/** Transient network or DNS failure reaching Google OAuth or the Search Console API.
 *  Intentionally NOT a subclass of GscTokenError so callers do not prompt reconnect. */
export class GscNetworkError extends Error {
  public readonly retryable = true;
  constructor(
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = "GscNetworkError";
  }
}

export type GscSite = {
  siteUrl: string;
  permissionLevel: string;
};

export type GscSearchAnalyticsRow = {
  keys?: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

export type GscDimensionFilter = {
  dimension: string;
  operator: string;
  expression: string;
};

export type GscSearchAnalyticsRequest = {
  startDate: string;
  endDate: string;
  dimensions?: string[];
  dimensionFilterGroups?: Array<{
    groupType: "and" | "or";
    filters: GscDimensionFilter[];
  }>;
  rowLimit?: number;
  startRow?: number;
  type?: string;
  dataState?: string;
  aggregationType?: string;
};

/** Subset of the URL Inspection API `inspectionResult` we surface. The wire
 *  shape is richer; extra fields are ignored. */
export type UrlInspectionResult = {
  indexStatusResult?: {
    verdict?: string;
    coverageState?: string;
    robotsTxtState?: string;
    indexingState?: string;
    lastCrawlTime?: string;
    pageFetchState?: string;
    googleCanonical?: string;
    userCanonical?: string;
    crawledAs?: string;
    sitemap?: string[];
    referringUrls?: string[];
  };
  mobileUsabilityResult?: { verdict?: string };
  richResultsResult?: { verdict?: string };
  inspectionResultLink?: string;
};

function messageForStatus(status: number, body: string): string {
  if (status === 401 || status === 403) {
    return "Search Console denied access to this property (no verified permission, or the connection was revoked).";
  }
  if (status === 429) {
    return "Search Console rate limit reached. Retry shortly.";
  }
  if (status === 404) {
    return "Search Console property not found. It may have been removed in Search Console.";
  }
  return `Search Console API error (${status}): ${body.slice(0, 300)}`;
}

/** Free Google Search Console client. Unlike the DataForSEO client it does NOT
 *  meter credits — GSC is first-party data with no per-call cost. Access tokens
 *  are minted (and auto-refreshed) by Better Auth from the connector's stored
 *  google-search-console grant. */
export function createGscClient(opts: {
  userId: string;
  gscAccountId?: string;
  retryDelayMs?: number;
}) {
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

  async function getToken(): Promise<string> {
    let result: { accessToken?: string } | undefined;
    try {
      // Headerless call: getAccessToken trusts body.userId when no request
      // session is present, and auto-refreshes via the genericOAuth provider.
      // Works in every auth mode — self-hosted builds the same Better Auth
      // instance once BETTER_AUTH_SECRET is set.
      result = await withTransientRetry(
        () =>
          getAuth().api.getAccessToken({
            body: {
              providerId: GSC_OAUTH_PROVIDER_ID,
              userId: opts.userId,
              ...(opts.gscAccountId ? { accountId: opts.gscAccountId } : {}),
            },
          }),
        retryDelayMs,
        isTransientGscNetworkError,
      );
    } catch (error) {
      if (isTransientGscNetworkError(error)) {
        throw new GscNetworkError(
          "Could not reach Google OAuth to refresh Search Console access token (network or DNS failure). Retry shortly.",
          error,
        );
      }
      throw new GscTokenError(
        "Could not mint a Search Console access token (grant revoked or expired).",
        error,
      );
    }
    if (!result?.accessToken) {
      throw new GscTokenError(
        "Search Console returned no access token (grant revoked or expired).",
      );
    }
    return result.accessToken;
  }

  async function request<T>(
    url: string,
    init?: { method?: string; body?: unknown },
  ): Promise<T> {
    const token = await getToken();
    const hasBody = init?.body !== undefined;
    let response: Response;
    try {
      response = await withTransientRetry(
        async () => {
          const res = await fetch(url, {
            method: init?.method ?? "GET",
            headers: {
              Authorization: `Bearer ${token}`,
              ...(hasBody ? { "Content-Type": "application/json" } : {}),
            },
            body: hasBody ? JSON.stringify(init?.body) : undefined,
          });
          if (isRetryableStatus(res.status)) {
            const body = await res.text().catch(() => "");
            throw new GscApiError(
              res.status,
              messageForStatus(res.status, body),
              body,
            );
          }
          return res;
        },
        retryDelayMs,
        (error) =>
          (error instanceof GscApiError && isRetryableStatus(error.status)) ||
          isTransientGscNetworkError(error),
      );
    } catch (error) {
      if (error instanceof GscApiError) throw error;
      if (isTransientGscNetworkError(error)) {
        throw new GscNetworkError(
          "Could not reach Google Search Console API (network or DNS failure). Retry shortly.",
          error,
        );
      }
      throw error;
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new GscApiError(
        response.status,
        messageForStatus(response.status, body),
        body,
      );
    }
    return (await response.json()) as T;
  }

  return {
    async getUserInfoEmail(): Promise<string | null> {
      const data = await request<{ email?: unknown }>(GOOGLE_USERINFO_URL);
      return typeof data.email === "string" ? data.email : null;
    },

    /** Webmasters API `sites.list` — the verified properties on the grant. */
    async listSites(): Promise<GscSite[]> {
      const data = await request<{ siteEntry?: GscSite[] }>(
        `${GSC_API_BASE}/sites`,
      );
      return data.siteEntry ?? [];
    },

    /** Webmasters API `searchAnalytics.query`. siteUrl is used verbatim. */
    async querySearchAnalytics(
      siteUrl: string,
      body: GscSearchAnalyticsRequest,
    ): Promise<GscSearchAnalyticsRow[]> {
      const data = await request<{ rows?: GscSearchAnalyticsRow[] }>(
        `${GSC_API_BASE}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
        { method: "POST", body },
      );
      return data.rows ?? [];
    },

    /** URL Inspection API `urlInspection.index.inspect`. This lives on a
     *  different host than the Webmasters v3 base, so the full URL is passed to
     *  the request helper. Same `webmasters.readonly` scope. */
    async inspectUrl(
      siteUrl: string,
      inspectionUrl: string,
      languageCode?: string,
    ): Promise<UrlInspectionResult | null> {
      const data = await request<{ inspectionResult?: UrlInspectionResult }>(
        "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
        {
          method: "POST",
          body: {
            siteUrl,
            inspectionUrl,
            ...(languageCode ? { languageCode } : {}),
          },
        },
      );
      return data.inspectionResult ?? null;
    },
  };
}
