/**
 * Open Page Rank HTTP client (`https://openpagerank.keywordseverywhere.com`).
 *
 * Security & correctness guarantees:
 * - Zero automatic retries (`maxRetries = 0`).
 * - Strict timeout + Zod validation; preserves `null` on missing domains (`found: false`)
 *   and distinguishes valid `0` metrics (`found: true`).
 * - Separates registered-domain metrics from subdomain `hosts[]` metrics.
 * - Extracts quota and rate-limit response headers.
 * - Never logs or leaks `apiKey` in errors or outputs.
 */
import { normalizePlanTier } from "./credits";
import {
  normalizeOpenPageRankTarget,
  planOpenPageRankBulkTargets,
} from "./normalize";
import {
  buildInvalidOprMetric,
  buildOprProvenance,
  extractOpenPageRankQuotaHeaders,
  mapOprHostMetric,
  openPageRankApiErrorBodySchema,
  openPageRankBulkResponseSchema,
  openPageRankHealthResponseSchema,
  openPageRankUsageResponseSchema,
  splitHistoryCounts,
  type OpenPageRankBulkResultEntry,
} from "./schemas";
import {
  OPEN_PAGE_RANK_BASE_URL,
  OPEN_PAGE_RANK_DEFAULT_TIMEOUT_MS,
  OPEN_PAGE_RANK_MAX_BULK_DOMAINS,
  OpenPageRankError,
  type OpenPageRankDomainMetric,
  type OpenPageRankHealthSnapshot,
  type OpenPageRankQuotaHeaders,
  type OpenPageRankUsageSnapshot,
} from "./types";

export { extractOpenPageRankQuotaHeaders };

export class OpenPageRankClient {
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly inFlightBulk = new Map<
    string,
    Promise<{
      asOf: string;
      retrievedAt: string;
      latencyMs: number;
      quotaHeaders: OpenPageRankQuotaHeaders;
      invalidInputs: string[];
      items: OpenPageRankDomainMetric[];
    }>
  >();

  constructor(options: {
    apiKey: string;
    fetchFn?: typeof fetch;
    timeoutMs?: number;
  }) {
    if (!options.apiKey.trim()) {
      throw new OpenPageRankError(
        "AUTH_FAILED",
        "Open Page Rank API key is missing.",
      );
    }
    this.apiKey = options.apiKey.trim();
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? OPEN_PAGE_RANK_DEFAULT_TIMEOUT_MS;
  }

  private async requestJson(
    path: string,
    init: { method: "GET" | "POST"; body?: unknown; auth?: boolean },
  ): Promise<{
    json: unknown;
    headers: OpenPageRankQuotaHeaders;
    latencyMs: number;
  }> {
    const t0 = performance.now();
    let res: Response;
    const doFetch = this.fetchFn;
    try {
      res = await doFetch(`${OPEN_PAGE_RANK_BASE_URL}${path}`, {
        method: init.method,
        headers: {
          Accept: "application/json",
          ...(init.auth !== false
            ? { Authorization: `Bearer ${this.apiKey}` }
            : {}),
          ...(init.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new OpenPageRankError(
        "DEGRADED_METERING",
        `Open Page Rank request to ${path} failed or timed out without confirmed delivery (${err instanceof Error ? err.message : "network error"}).`,
      );
    }

    const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
    const quotaHeaders = extractOpenPageRankQuotaHeaders(res.headers);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      throw new OpenPageRankError(
        res.ok ? "DEGRADED_METERING" : "INVALID_RESPONSE",
        `Open Page Rank returned non-JSON response (HTTP ${res.status}).`,
        { httpStatus: res.status },
      );
    }

    if (!res.ok) {
      const parsedErr = openPageRankApiErrorBodySchema.safeParse(json);
      const errType = parsedErr.success
        ? (parsedErr.data.error.type ?? "")
        : "";
      const errMsg = parsedErr.success
        ? parsedErr.data.error.message
        : `Open Page Rank HTTP ${res.status}`;
      if (res.status === 401 || errType === "authentication_error") {
        throw new OpenPageRankError("AUTH_FAILED", errMsg, {
          httpStatus: res.status,
        });
      }
      if (res.status === 403 || errType === "address_error") {
        throw new OpenPageRankError(
          "IPV4_RESTRICTION",
          `${errMsg} (Free tier keys only work from the single IPv4 address bound on your Open Page Rank account page.)`,
          { httpStatus: res.status },
        );
      }
      if (res.status === 429) {
        throw new OpenPageRankError("RATE_LIMITED", errMsg, {
          httpStatus: res.status,
          retryAfterSeconds: quotaHeaders.retryAfterSeconds ?? 60,
        });
      }
      if (res.status === 402 || /limit|quota/i.test(errMsg)) {
        throw new OpenPageRankError("QUOTA_EXHAUSTED", errMsg, {
          httpStatus: res.status,
        });
      }
      throw new OpenPageRankError("DEGRADED_METERING", errMsg, {
        httpStatus: res.status,
      });
    }

    return { json, headers: quotaHeaders, latencyMs };
  }

  async getHealth(): Promise<OpenPageRankHealthSnapshot> {
    const { json, latencyMs } = await this.requestJson("/v1/health", {
      method: "GET",
      auth: false,
    });
    const parsed = openPageRankHealthResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OpenPageRankError(
        "INVALID_RESPONSE",
        "Open Page Rank /v1/health returned an unexpected payload shape.",
      );
    }
    return {
      status: parsed.data.status,
      asOf: parsed.data.as_of ?? null,
      redis: parsed.data.redis ?? null,
      checkedAt: new Date().toISOString(),
      latencyMs,
    };
  }

  async getUsage(): Promise<{
    usage: OpenPageRankUsageSnapshot;
    headers: OpenPageRankQuotaHeaders;
    latencyMs: number;
  }> {
    const { json, headers, latencyMs } = await this.requestJson("/v1/usage", {
      method: "GET",
      auth: true,
    });
    const parsed = openPageRankUsageResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new OpenPageRankError(
        "INVALID_RESPONSE",
        "Open Page Rank /v1/usage returned an unexpected payload shape.",
      );
    }
    return {
      usage: {
        tier: normalizePlanTier(parsed.data.tier),
        monthlyDomainLimit: parsed.data.monthly_domain_limit,
        domainsUsed: parsed.data.domains_used,
        domainsRemaining: parsed.data.domains_remaining,
        resetsAt: parsed.data.resets_at ?? null,
        requestsPerMinute: parsed.data.requests_per_minute,
        checkedAt: new Date().toISOString(),
      },
      headers,
      latencyMs,
    };
  }

  async lookupDomainsBulk(input: {
    domains: readonly string[];
    includeHistory?: boolean;
  }): Promise<{
    asOf: string;
    retrievedAt: string;
    latencyMs: number;
    quotaHeaders: OpenPageRankQuotaHeaders;
    invalidInputs: string[];
    items: OpenPageRankDomainMetric[];
  }> {
    const includeHistory = input.includeHistory ?? false;
    const plan = planOpenPageRankBulkTargets(input.domains);
    if (plan.queryTargets.length === 0) {
      return {
        asOf: "",
        retrievedAt: new Date().toISOString(),
        latencyMs: 0,
        quotaHeaders: {
          rateLimitLimit: null,
          rateLimitRemaining: null,
          rateLimitReset: null,
          domainsLimit: null,
          domainsRemaining: null,
          domainsReset: null,
          retryAfterSeconds: null,
        },
        invalidInputs: plan.invalidInputs,
        items: plan.normalizedTargets.map((t) =>
          buildInvalidOprMetric({
            requestedInput: t.requestedInput,
            normalizedHost: t.normalizedHost,
            registeredDomain: t.registeredDomain,
            authorityScope: t.isSubdomain
              ? "subdomain_host"
              : "registered_domain",
            asOf: null,
            retrievedAt: new Date().toISOString(),
          }),
        ),
      };
    }

    if (plan.queryTargets.length > OPEN_PAGE_RANK_MAX_BULK_DOMAINS) {
      throw new OpenPageRankError(
        "QUOTA_EXHAUSTED",
        `Open Page Rank supports at most ${OPEN_PAGE_RANK_MAX_BULK_DOMAINS} unique domains/hostnames per bulk call (got ${plan.queryTargets.length}).`,
      );
    }

    const dedupeKey = `${includeHistory ? "hist" : "curr"}:${plan.queryTargets.join(",")}`;
    const inFlight = this.inFlightBulk.get(dedupeKey);
    if (inFlight) return inFlight;

    const promise = (async () => {
      const { json, headers, latencyMs } = await this.requestJson(
        "/v1/domains/bulk",
        {
          method: "POST",
          auth: true,
          body: { domains: plan.queryTargets, include_history: includeHistory },
        },
      );
      const parsed = openPageRankBulkResponseSchema.safeParse(json);
      if (!parsed.success) {
        throw new OpenPageRankError(
          "DEGRADED_METERING",
          "Open Page Rank /v1/domains/bulk returned an unexpected response schema after dispatch.",
        );
      }
      const retrievedAt = new Date().toISOString();
      const byDomain = new Map<string, OpenPageRankBulkResultEntry>();
      for (const row of parsed.data.results) {
        byDomain.set(row.domain.toLowerCase(), row);
      }

      const items: OpenPageRankDomainMetric[] = input.domains.map((raw) => {
        const norm = normalizeOpenPageRankTarget(raw);
        if (!norm.valid || !norm.registeredDomain || !norm.normalizedHost) {
          return buildInvalidOprMetric({
            requestedInput: raw,
            normalizedHost: norm.normalizedHost,
            registeredDomain: norm.registeredDomain,
            authorityScope: "registered_domain",
            asOf: parsed.data.as_of,
            retrievedAt,
          });
        }

        const row = byDomain.get(norm.registeredDomain) ?? null;
        const domainHist = splitHistoryCounts(row?.history);
        const hostMetric = norm.isSubdomain
          ? mapOprHostMetric(row, norm.normalizedHost)
          : null;
        const useHostPrimary = norm.isSubdomain && hostMetric !== null;
        const found = useHostPrimary ? hostMetric.found : Boolean(row?.found);

        return {
          requestedInput: raw,
          normalizedHost: norm.normalizedHost,
          registeredDomain: norm.registeredDomain,
          authorityScope: useHostPrimary
            ? "subdomain_host"
            : "registered_domain",
          found,
          status: found ? "available" : "missing",
          openPageRank: useHostPrimary
            ? hostMetric.openPageRank
            : row?.found
              ? (row.open_page_rank ?? null)
              : null,
          globalRank: useHostPrimary
            ? hostMetric.globalRank
            : row?.found
              ? (row.rank ?? null)
              : null,
          authorityWeightedReferringDomains: useHostPrimary
            ? hostMetric.authorityWeightedReferringHosts
            : row?.found
              ? (row.referring_domains ?? null)
              : null,
          asOf: parsed.data.as_of,
          retrievedAt,
          monthlyHistory: useHostPrimary
            ? hostMetric.history
            : domainHist.monthlyHistory,
          measuredHistoryCount: useHostPrimary
            ? hostMetric.measuredHistoryCount
            : domainHist.measuredHistoryCount,
          estimatedHistoryCount: useHostPrimary
            ? hostMetric.estimatedHistoryCount
            : domainHist.estimatedHistoryCount,
          subdomainMetric: hostMetric,
          providerProvenance: buildOprProvenance(
            parsed.data.as_of,
            retrievedAt,
          ),
        };
      });

      return {
        asOf: parsed.data.as_of,
        retrievedAt,
        latencyMs,
        quotaHeaders: headers,
        invalidInputs: [...plan.invalidInputs, ...parsed.data.invalid],
        items,
      };
    })();

    this.inFlightBulk.set(dedupeKey, promise);
    try {
      return await promise;
    } finally {
      this.inFlightBulk.delete(dedupeKey);
    }
  }
}
