import {
  classifySeRankingHttpError,
  sanitizeSeRankingErrorSnippet,
  SeRankingError,
} from "./errors";
import {
  extractSanitizedRateLimitHeaders,
  getApiKeyFingerprint,
  getRateLimiterCoordinator,
  parseRetryAfterMs,
  type RateLimiterCoordinator,
  type RateLimiterLease,
  type SeRankingAccountPlanClass,
} from "./rateLimiter";
import { seRankingSubscriptionSchema } from "./schemas";
import type { SeRankingConfig, SeRankingSubscription } from "./types";

export type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  params?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  /**
   * Disables the generic 429/5xx retry loop for non-idempotent writes whose
   * commit state is ambiguous after a failure (e.g. keyword POSTs). Callers
   * must reconcile fresh provider state instead of replaying the request.
   */
  noRetry?: boolean;
};

const PRE_DISPATCH_DNS_MARKERS = [
  "dns lookup failed",
  "temporary failure in name resolution",
  "eai_again",
  "enotfound",
  "getaddrinfo",
  "eai_noname",
];

function getErrorField(value: object, key: string): unknown {
  return key in value ? Reflect.get(value, key) : undefined;
}

export function isPreDispatchDnsError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth <= 3 && current != null; depth++) {
    if (typeof current === "object") {
      const msg = getErrorField(current, "message");
      const code = getErrorField(current, "code");
      const haystack = [
        typeof msg === "string" ? msg : "",
        typeof code === "string" ? code : "",
      ]
        .join(" ")
        .toLowerCase();
      if (
        haystack &&
        PRE_DISPATCH_DNS_MARKERS.some((marker) => haystack.includes(marker))
      ) {
        return true;
      }
      current = getErrorField(current, "cause");
      continue;
    }
    if (typeof current === "string") {
      const lower = current.toLowerCase();
      if (PRE_DISPATCH_DNS_MARKERS.some((marker) => lower.includes(marker))) {
        return true;
      }
    }
    break;
  }
  return false;
}

export class SeRankingClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly rps: number;
  private readonly planClass?: SeRankingAccountPlanClass;
  private readonly minPostCompletionMs?: number;
  private readonly explicitRateLimiter?: RateLimiterCoordinator;
  private readonly inFlightRequests = new Map<string, Promise<unknown>>();
  private rateLimiterPromise: Promise<RateLimiterCoordinator> | null = null;
  private apiKeyFingerprintPromise: Promise<string> | null = null;

  constructor(config: SeRankingConfig) {
    if (!config.apiKey || config.apiKey.trim().length === 0) {
      throw new SeRankingError("SE Ranking API key is required");
    }
    this.apiKey = config.apiKey.trim();
    const rawBaseUrl = config.baseUrl?.trim() || "https://api.seranking.com";
    this.baseUrl = rawBaseUrl.replace(/\/+$/, "");
    this.timeoutMs = config.timeoutMs ?? 30000;
    this.maxRetries = config.maxRetries ?? 2;
    this.rps = config.rps && config.rps > 0 ? config.rps : 1;
    this.planClass = config.planClass;
    this.minPostCompletionMs = config.minPostCompletionMs;
    this.explicitRateLimiter = config.rateLimiter;
  }

  private resolveRateLimiter(): Promise<RateLimiterCoordinator> {
    if (this.explicitRateLimiter) {
      return Promise.resolve(this.explicitRateLimiter);
    }
    if (!this.rateLimiterPromise) {
      this.rateLimiterPromise = (async () => {
        try {
          const workersModule = await import("cloudflare:workers");
          return getRateLimiterCoordinator(workersModule.env);
        } catch {
          return getRateLimiterCoordinator();
        }
      })();
    }
    return this.rateLimiterPromise;
  }

  private async acquireSlotLease(
    keyFingerprint: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<RateLimiterLease> {
    const rateLimiter =
      this.explicitRateLimiter ?? (await this.resolveRateLimiter());
    if (typeof rateLimiter.acquireLease === "function") {
      return rateLimiter.acquireLease(keyFingerprint, {
        rps: this.rps,
        planClass: this.planClass,
        minPostCompletionMs: this.minPostCompletionMs,
        timeoutMs,
        signal,
      });
    }
    await rateLimiter.acquire(keyFingerprint, {
      rps: this.rps,
      planClass: this.planClass,
      minPostCompletionMs: this.minPostCompletionMs,
      timeoutMs,
      signal,
    });
    return {
      acquiredAtMonotonicMs: Date.now(),
      waitedMs: 0,
      release: () => {},
    };
  }

  private getFingerprint(): Promise<string> {
    if (!this.apiKeyFingerprintPromise) {
      this.apiKeyFingerprintPromise = getApiKeyFingerprint(this.apiKey);
    }
    return this.apiKeyFingerprintPromise;
  }

  private buildUrl(
    path: string,
    params?: Record<string, string | number | boolean | undefined | null>,
  ): string {
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    // If path does not start with /v1, prefix it (official SE Ranking endpoints are /v1/...)
    const fullPath = cleanPath.startsWith("/v1")
      ? cleanPath
      : `/v1${cleanPath}`;
    const url = new URL(`${this.baseUrl}${fullPath}`);

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value));
        }
      }
    }
    return url.toString();
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    if (import.meta.env.MODE === "e2e") {
      throw new SeRankingError(
        "SE Ranking transport is disabled in browser tests.",
        503,
      );
    }
    const method = options.method ?? "GET";
    const url = this.buildUrl(path, options.params);
    const bodyStr = options.body ? JSON.stringify(options.body) : undefined;

    // Deduplication key for concurrent identical in-flight reads. The
    // credential fingerprint isolates accounts: without it, two clients with
    // different API keys issuing the same GET could share each other's
    // responses, leaking data across tenant accounts.
    const credentialFingerprint = await this.getFingerprint();
    const flightKey = `${credentialFingerprint}:${method}:${url}:${bodyStr ?? ""}`;
    if (method === "GET" && this.inFlightRequests.has(flightKey)) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      return this.inFlightRequests.get(flightKey) as Promise<T>;
    }

    const executionPromise = (async () => {
      let attempt = 0;
      let lastError: unknown;
      const effectiveTimeoutMs = options.timeoutMs ?? this.timeoutMs;

      while (attempt <= this.maxRetries) {
        attempt++;
        const lease = await this.acquireSlotLease(
          credentialFingerprint,
          effectiveTimeoutMs,
          options.signal,
        );

        const controller = new AbortController();
        const timeoutId = setTimeout(
          () => controller.abort(),
          effectiveTimeoutMs,
        );
        if (options.signal) {
          options.signal.addEventListener("abort", () => controller.abort(), {
            once: true,
          });
        }

        let retryAfterMs: number | null = null;
        let pendingRetryDelayMs: number | null = null;
        try {
          const headers: Record<string, string> = {
            Authorization: `Token ${this.apiKey}`,
            Accept: "application/json",
          };
          if (bodyStr) {
            headers["Content-Type"] = "application/json";
          }

          const response = await fetch(url, {
            method,
            headers,
            body: bodyStr,
            signal: controller.signal,
          });

          clearTimeout(timeoutId);
          retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
          const rateLimitHeaders = extractSanitizedRateLimitHeaders(
            response.headers,
          );

          let parsedBody: unknown;
          const contentType = response.headers.get("content-type") ?? "";
          if (contentType.includes("application/json")) {
            parsedBody = await response.json().catch(() => null);
          } else {
            parsedBody = await response.text().catch(() => null);
          }

          if (!response.ok) {
            const classified = classifySeRankingHttpError(
              response.status,
              parsedBody,
              {
                retryAfterMs,
                rateLimitHeaders,
                sanitizedBodySnippet: sanitizeSeRankingErrorSnippet(parsedBody),
              },
            );
            // Retry on 429 or 5xx if attempts remain. Non-idempotent writes
            // opted into noRetry surface immediately so the caller can
            // reconcile fresh state instead of replaying a possibly
            // committed request.
            if (
              !options.noRetry &&
              (response.status === 429 || response.status >= 500) &&
              attempt <= this.maxRetries
            ) {
              const backoff = Math.min(
                1000 * Math.pow(2, attempt - 1) + Math.random() * 200,
                5000,
              );
              pendingRetryDelayMs = Math.max(backoff, retryAfterMs ?? 0);
            } else {
              throw classified;
            }
          } else {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion
            return parsedBody as T;
          }
        } catch (error) {
          clearTimeout(timeoutId);
          lastError = error;

          if (controller.signal.aborted && !options.signal?.aborted) {
            lastError = new SeRankingError(
              `SE Ranking request timed out after ${effectiveTimeoutMs}ms`,
              504,
            );
          }

          if (
            !options.noRetry &&
            lastError instanceof SeRankingError &&
            (lastError.statusCode === 429 ||
              (lastError.statusCode && lastError.statusCode >= 500)) &&
            attempt <= this.maxRetries
          ) {
            const backoff = Math.min(
              1000 * Math.pow(2, attempt - 1) + Math.random() * 200,
              5000,
            );
            pendingRetryDelayMs = Math.max(backoff, retryAfterMs ?? 0);
          } else if (
            // DNS resolution fails before any TCP socket or HTTP request is
            // sent, so zero upstream credits can be billed even when
            // noRetry is true. Respect maxRetries === 0 to keep retries opt-out.
            isPreDispatchDnsError(lastError) &&
            attempt <= Math.min(this.maxRetries, 2)
          ) {
            pendingRetryDelayMs = Math.min(
              300 * Math.pow(2, attempt - 1),
              1500,
            );
          } else {
            throw lastError;
          }
        } finally {
          lease.release({
            retryAfterMs,
            minPostCompletionMs: this.minPostCompletionMs,
          });
        }

        if (pendingRetryDelayMs !== null) {
          await new Promise((r) => setTimeout(r, pendingRetryDelayMs));
        }
      }

      throw lastError;
    })();

    if (method === "GET") {
      this.inFlightRequests.set(flightKey, executionPromise);
      executionPromise
        .catch(() => {})
        .finally(() => {
          this.inFlightRequests.delete(flightKey);
        });
    }

    return executionPromise;
  }

  async getSubscription(): Promise<SeRankingSubscription> {
    const raw = await this.request<unknown>("/account/subscription", {
      method: "GET",
    });
    return seRankingSubscriptionSchema.parse(raw);
  }
}
