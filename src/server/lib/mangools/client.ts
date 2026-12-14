/* eslint-disable eslint/max-lines */
import { createHash } from "node:crypto";
import { getMangoolsDifficultyLabel } from "./difficulty";
import {
  MangoolsAuthError,
  MangoolsError,
  MangoolsQuotaError,
  MangoolsRateLimitError,
  MangoolsValidationError,
  sanitizeMangoolsLog,
} from "./errors";
import { resolveMangoolsMarket, resolveMangoolsPlatformId } from "./markets";
import {
  competitorKeywordsRawResponseSchema,
  keywordGapRawResponseSchema,
  linkMinerRawResponseSchema,
  mangoolsLimitsRawResponseSchema,
  mangoolsSerpRawResponseSchema,
  siteProfilerRawResponseSchema,
} from "./schemas";
import type {
  LinkMinerLinkItem,
  LinkMinerOverviewResult,
  MangoolsCompetitorKeywordItem,
  MangoolsCompetitorKeywordsResult,
  MangoolsCompetitorMetric,
  MangoolsJsonPrimitive,
  MangoolsKdCalculationResult,
  MangoolsKeywordGapItem,
  MangoolsKeywordGapResult,
  MangoolsLimitsRawResponse,
  MangoolsLimitsSummary,
  MangoolsNonOrganicSerpItem,
  MangoolsSerializableRecord,
  MangoolsSerpMetadataState,
  MangoolsSerpMetadataStatus,
  MangoolsNormalizedPoolStatus,
  MangoolsPlatform,
  MangoolsPoolDetail,
  MangoolsSerpRawItem,
  MangoolsSerpRawResponse,
  SiteProfilerAudienceSupplement,
  SiteProfilerCompetitor,
  SiteProfilerOverviewResult,
  SiteProfilerSupplementKey,
  SiteProfilerTopContent,
} from "./types";

/** Default HTTP timeout for non-SERP Mangools endpoints (limits, auth, SiteProfiler, LinkMiner). */
export const MANGOOLS_DEFAULT_TIMEOUT_MS = 15_000;
/** Endpoint-specific HTTP timeout for on-demand Mangools SERP/KD lookups (`/kwfinder/serps`). */
export const MANGOOLS_SERP_TIMEOUT_MS = 45_000;

function parseConfiguredSerpTimeoutMs(): number | undefined {
  const raw =
    typeof process !== "undefined"
      ? process.env?.MANGOOLS_SERP_TIMEOUT_MS?.trim()
      : undefined;
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 5_000 || parsed > 90_000) {
    return undefined;
  }
  return parsed;
}

export type MangoolsClientOptions = {
  apiKey: string;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  /** Default timeout for non-SERP endpoints (defaults to 15,000ms). */
  timeoutMs?: number;
  /** Endpoint-specific timeout for `/kwfinder/serps` on-demand KD lookups (defaults to 45,000ms). */
  serpTimeoutMs?: number;
};

export function hashMangoolsAccountKey(apiKey: string): string {
  return createHash("sha256").update(apiKey.trim()).digest("hex").slice(0, 32);
}

function parseOptionalResetSeconds(
  detail?: MangoolsPoolDetail | null,
): number | null {
  if (!detail) return null;
  if (
    typeof detail.reset_in_seconds === "number" &&
    Number.isFinite(detail.reset_in_seconds)
  ) {
    return detail.reset_in_seconds;
  }
  if (typeof detail.reset === "number" && Number.isFinite(detail.reset)) {
    return detail.reset;
  }
  if (typeof detail.reset === "string") {
    const asNum = Number(detail.reset);
    if (Number.isFinite(asNum)) return asNum;
  }
  return null;
}

function parsePermanentEntry(
  entry?: number | { limit?: number | null; remaining?: number | null } | null,
): { limit: number; remaining: number } {
  if (entry == null) return { limit: 0, remaining: 0 };
  if (typeof entry === "number" && Number.isFinite(entry)) {
    return { limit: entry, remaining: entry };
  }
  if (typeof entry === "object") {
    return {
      limit: Math.max(0, entry.limit ?? 0),
      remaining: Math.max(0, entry.remaining ?? 0),
    };
  }
  return { limit: 0, remaining: 0 };
}

function buildNormalizedPool(input: {
  welcome: { limit: number; remaining: number };
  dailyPool?: MangoolsPoolDetail | null;
  apiQuotaPool?: MangoolsPoolDetail | null;
  hasOfficialResources?: boolean;
}): MangoolsNormalizedPoolStatus {
  const dailySource = input.dailyPool ?? input.apiQuotaPool ?? null;
  const rawDailyLimit = Math.max(0, dailySource?.limit ?? 0);
  const rawDailyRemaining = Math.max(0, dailySource?.remaining ?? 0);
  const rawWelcomeLimit = Math.max(0, input.welcome.limit);
  const welcomeRemaining = Math.max(0, input.welcome.remaining);
  const isLegacyMirroredQuota =
    !input.hasOfficialResources &&
    welcomeRemaining > 0 &&
    rawDailyRemaining === welcomeRemaining &&
    rawDailyLimit >= rawWelcomeLimit;
  const welcomeLimit = isLegacyMirroredQuota
    ? Math.max(rawWelcomeLimit, rawDailyLimit)
    : rawWelcomeLimit;
  const dailyLimit = isLegacyMirroredQuota ? 0 : rawDailyLimit;
  const dailyRemaining = isLegacyMirroredQuota ? 0 : rawDailyRemaining;
  const resetInSeconds = parseOptionalResetSeconds(dailySource);

  const totalRemaining = welcomeRemaining + dailyRemaining;
  const totalLimit = welcomeLimit + dailyLimit;
  const chargeSource: MangoolsNormalizedPoolStatus["chargeSource"] =
    welcomeRemaining > 0
      ? "welcome"
      : dailyRemaining > 0
        ? "daily"
        : "exhausted";

  return {
    limit: totalLimit,
    remaining: totalRemaining,
    welcomeLimit,
    welcomeRemaining,
    dailyLimit,
    dailyRemaining,
    resetInSeconds,
    chargeSource,
  };
}

function parseUnixOrIsoTimestamp(
  rawValue: number | string | null | undefined,
): { rankUpdatedAt: number | null; updatedAt: string | null } {
  if (rawValue == null) return { rankUpdatedAt: null, updatedAt: null };
  if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
    const ms = rawValue > 1e11 ? rawValue : rawValue * 1000;
    const rankUpdatedAt = Math.trunc(
      rawValue > 1e11 ? rawValue / 1000 : rawValue,
    );
    return { rankUpdatedAt, updatedAt: new Date(ms).toISOString() };
  }
  if (typeof rawValue === "string") {
    const trimmed = rawValue.trim();
    if (!trimmed) return { rankUpdatedAt: null, updatedAt: null };
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) {
      const ms = asNum > 1e11 ? asNum : asNum * 1000;
      const rankUpdatedAt = Math.trunc(asNum > 1e11 ? asNum / 1000 : asNum);
      return { rankUpdatedAt, updatedAt: new Date(ms).toISOString() };
    }
    const parsedMs = Date.parse(trimmed);
    if (!Number.isNaN(parsedMs)) {
      return {
        rankUpdatedAt: Math.trunc(parsedMs / 1000),
        updatedAt: new Date(parsedMs).toISOString(),
      };
    }
  }
  return { rankUpdatedAt: null, updatedAt: null };
}

const LOOPBACK_OVERRIDE_REGEX =
  /^http:\/\/(127\.0\.0\.1|localhost|host\.docker\.internal)(:\d+)?(\/|$)/;

function isSafeLoopbackOverride(url?: string | null): url is string {
  return Boolean(url && LOOPBACK_OVERRIDE_REGEX.test(url.trim()));
}

export class MangoolsClient {
  private readonly apiKey: string;
  private readonly accountHash: string;
  private readonly baseUrl: string;
  private readonly hasExplicitBaseUrl: boolean;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly serpTimeoutMs: number;

  constructor(options: MangoolsClientOptions) {
    if (!options.apiKey?.trim()) {
      throw new MangoolsAuthError("Mangools API key is missing or empty.");
    }
    this.apiKey = options.apiKey.trim();
    this.accountHash = hashMangoolsAccountKey(this.apiKey);
    const envOverride =
      typeof process !== "undefined"
        ? process.env?.MANGOOLS_API_BASE_URL?.trim()
        : undefined;
    this.hasExplicitBaseUrl = Boolean(options.baseUrl);
    this.baseUrl = (
      options.baseUrl ??
      (isSafeLoopbackOverride(envOverride)
        ? envOverride
        : "https://api.mangools.com/v3")
    ).replace(/\/+$/, "");
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? MANGOOLS_DEFAULT_TIMEOUT_MS;
    this.serpTimeoutMs =
      options.serpTimeoutMs ??
      parseConfiguredSerpTimeoutMs() ??
      MANGOOLS_SERP_TIMEOUT_MS;
  }

  getDefaultTimeoutMs(): number {
    return this.timeoutMs;
  }

  getSerpTimeoutMs(): number {
    return this.serpTimeoutMs;
  }

  getAccountHash(): string {
    return this.accountHash;
  }

  /**
   * Verify API key using a documented authenticated NON-BILLABLE endpoint.
   * Per Mangools OpenAPI 3.0.0: do NOT use `/kwfinder/limits` to validate an
   * API key because it accepts unauthenticated requests with 200 & zeros.
   * `GET /kwfinder/requests` has `security: [{"ApiKeyAuth":[]}]` and returns 401 on invalid keys.
   */
  async verifyAuthentication(): Promise<{ ok: true; requestCount: number }> {
    const url = `${this.baseUrl}/kwfinder/requests`;
    const res = await this.executeRequest(url, "GET");

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (err) {
      throw new MangoolsValidationError(
        `Failed to parse Mangools authentication check response: ${err instanceof Error ? err.message : String(err)}`,
        { ambiguousBilling: false },
      );
    }

    if (!Array.isArray(rawJson)) {
      throw new MangoolsValidationError(
        "Unexpected response from authenticated Mangools requests endpoint.",
        { ambiguousBilling: false },
      );
    }

    return { ok: true, requestCount: rawJson.length };
  }

  /**
   * Retrieve recent request history (non-billable, authenticated) for reconciliation.
   */
  async getRequestHistory(
    scope: "kwfinder" | "linkminer" | "siteprofiler" = "kwfinder",
  ): Promise<unknown[]> {
    const url = `${this.baseUrl}/${scope}/requests`;
    const res = await this.executeRequest(url, "GET");
    const rawJson = await res.json();
    return Array.isArray(rawJson) ? rawJson : [];
  }

  /**
   * Verify authentication first via `/kwfinder/requests` (non-billable), then load limits.
   * Ensures exhausted accounts with a valid key are NOT misclassified as invalid credentials,
   * and invalid keys cannot spoof success via HTTP 200 on `/kwfinder/limits`.
   */
  async verifyAuthAndGetLimits(): Promise<MangoolsLimitsSummary> {
    await this.verifyAuthentication();
    const limits = await this.getLimits();
    return {
      ...limits,
      authenticated: true,
      verifiedViaAuthEndpoint: true,
    };
  }

  /**
   * Inspect Mangools limits across official `resources`, `api_quota`, `permanent_credits`,
   * and legacy `pools` shapes, separating welcome credits vs daily/monthly pools.
   */
  async getLimits(): Promise<MangoolsLimitsSummary> {
    const url = `${this.baseUrl}/kwfinder/limits`;
    const res = await this.executeRequest(url, "GET");

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (err) {
      throw new MangoolsValidationError(
        `Failed to parse Mangools limits response as JSON: ${err instanceof Error ? err.message : String(err)}`,
        { ambiguousBilling: false },
      );
    }

    const parsed = mangoolsLimitsRawResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new MangoolsValidationError(
        `Invalid limits response format: ${parsed.error.message}`,
        { ambiguousBilling: false },
      );
    }

    const data = parsed.data as MangoolsLimitsRawResponse;
    return this.buildLimitsSummary(data);
  }

  private buildLimitsSummary(
    data: MangoolsLimitsRawResponse,
  ): MangoolsLimitsSummary {
    const permSerps = parsePermanentEntry(data.permanent_credits?.serps);
    const permKeywords = parsePermanentEntry(
      data.permanent_credits?.["related-keywords"] ??
        data.permanent_credits?.keywords,
    );

    const apiQuotaSerps =
      data.api_quota?.serps ??
      (data.api_quota?.limit != null || data.api_quota?.remaining != null
        ? {
            limit: data.api_quota?.limit ?? 0,
            remaining: data.api_quota?.remaining ?? 0,
            reset: data.api_quota?.reset ?? null,
          }
        : null);

    const hasOfficialResources = Boolean(data.resources);
    const serpsPool = buildNormalizedPool({
      welcome: permSerps,
      dailyPool: data.resources?.serps ?? data.pools?.serps,
      apiQuotaPool: apiQuotaSerps,
      hasOfficialResources,
    });
    const keywordsPool = buildNormalizedPool({
      welcome: permKeywords,
      dailyPool:
        data.resources?.["related-keywords"] ??
        data.pools?.["related-keywords"],
      apiQuotaPool: data.api_quota?.["related-keywords"] ?? null,
      hasOfficialResources,
    });
    const linksPool = buildNormalizedPool({
      welcome: { limit: 0, remaining: 0 },
      dailyPool: data.resources?.links ?? data.pools?.links,
      hasOfficialResources,
    });
    const sitesPool = buildNormalizedPool({
      welcome: { limit: 0, remaining: 0 },
      dailyPool:
        data.resources?.["sp-overview"] ??
        data.pools?.siteprofiler ??
        data.pools?.sites,
      hasOfficialResources,
    });

    const poolsList = [serpsPool, keywordsPool, linksPool, sitesPool];
    const authenticated = poolsList.some((p) => p.limit > 0 || p.remaining > 0);

    return {
      serpsRemaining: serpsPool.remaining,
      serpsLimit: serpsPool.limit,
      keywordsRemaining: keywordsPool.remaining,
      keywordsLimit: keywordsPool.limit,
      linksRemaining: linksPool.remaining,
      linksLimit: linksPool.limit,
      sitesRemaining: sitesPool.remaining,
      sitesLimit: sitesPool.limit,
      pools: {
        serps: serpsPool,
        keywords: keywordsPool,
        links: linksPool,
        sites: sitesPool,
      },
      reqsPerShortPeriod: Math.max(1, data["reqs-per-short-period"] ?? 3),
      competitorKeywordsRows: data["competitor-keywords-rows"] ?? null,
      relatedKeywordsRows: data["related-keywords-rows"] ?? null,
      highestPlan: data.highestPlan ?? null,
      platformPlan: data.platformPlan ?? null,
      upgradedAccount: data.upgraded_account ?? null,
      // Tri-state entitlement: true = verified 1x rate, null/false = unverified
      // (classification keeps the conservative 2x default until verified).
      verifiedReducedDailyBilling: data.verified_reduced_daily_billing ?? null,
      raw: data,
      authenticated,
    };
  }

  async getSerpDifficultyWithEvidence(input: {
    keyword: string;
    locationCode: number;
    languageCode?: string;
    platform?: MangoolsPlatform;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{
    result: MangoolsKdCalculationResult;
    rawResponse: unknown;
  }> {
    const keyword = input.keyword.trim();
    if (!keyword) {
      throw new MangoolsValidationError("Keyword cannot be empty.");
    }

    const market = resolveMangoolsMarket(
      input.locationCode,
      input.languageCode ?? "ar",
    );
    const platform = input.platform ?? "desktop";
    const platformId = resolveMangoolsPlatformId(platform);

    const query = new URLSearchParams({
      kw: keyword,
      location_id: String(market.locationId),
      language_id: String(market.languageId),
      platform_id: String(platformId),
      page: "0",
    });

    const url = `${this.baseUrl}/kwfinder/serps?${query.toString()}`;
    const res = await this.executeRequest(url, "GET", undefined, {
      timeoutMs: input.timeoutMs ?? this.serpTimeoutMs,
      signal: input.signal,
    });

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (err) {
      throw new MangoolsValidationError(
        `Failed to parse Mangools SERP response as JSON: ${err instanceof Error ? err.message : String(err)}`,
        { ambiguousBilling: true },
      );
    }

    const parsed = mangoolsSerpRawResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new MangoolsValidationError(
        `Invalid SERP response format from Mangools: ${parsed.error.message}`,
        { ambiguousBilling: true },
      );
    }

    return {
      result: this.parseSerpResponse(
        parsed.data as MangoolsSerpRawResponse,
        keyword,
        market.locationCode,
        market.languageCode,
        platform,
      ),
      rawResponse: rawJson,
    };
  }

  /**
   * Execute an on-demand SERP lookup (`GET /kwfinder/serps`).
   * Preserves numeric `0` KD, preserves `null`, converts `rank_updated_at`,
   * and parses both official OpenAPI `serp.items` and legacy `serp.results`.
   */
  async getSerpDifficulty(input: {
    keyword: string;
    locationCode: number;
    languageCode?: string;
    platform?: MangoolsPlatform;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<MangoolsKdCalculationResult> {
    const { result } = await this.getSerpDifficultyWithEvidence(input);
    return result;
  }

  /**
   * Normalize raw `/kwfinder/serps` provider payloads into KD + structured
   * SERP evidence. Stage A live inspection confirmed metadata keys sit at the
   * TOP LEVEL of the response JSON; nested `serp` / `data.serp` shapes remain
   * supported as lower-precedence fallbacks. Top-level keys ALWAYS win over
   * nested keys — including when the top-level value is explicit `null`, `0`,
   * `[]`, `{}`, or an unknown shape (which must never be silently coerced).
   */
  parseSerpResponse(
    response: MangoolsSerpRawResponse,
    keyword: string,
    locationCode: number,
    languageCode: string,
    platform: MangoolsPlatform,
  ): MangoolsKdCalculationResult {
    const serpData = response.serp ?? response.data?.serp;
    if (!serpData) {
      return {
        keyword,
        keywordDifficulty: null,
        difficultyLabel: null,
        source: "mangools",
        status: "unavailable",
        rankUpdatedAt: null,
        updatedAt: null,
        serpCreatedAt: null,
        rkId: resolveResponseRkId(response),
        totalResults: null,
        serpFeatures: null,
        serpFeaturesImpact: null,
        searchIntent: null,
        contentTypes: null,
        kwOpps: null,
        nonOrganicItems: [],
        platform,
        locationCode,
        languageCode,
        fromCache: false,
        confidence: "provider_estimate",
        competitorMetrics: [],
      };
    }

    const keywordDifficulty =
      typeof serpData.rank === "number" && Number.isFinite(serpData.rank)
        ? Math.max(0, Math.min(100, Math.round(serpData.rank)))
        : null;

    const { rankUpdatedAt, updatedAt } = parseUnixOrIsoTimestamp(
      serpData.rank_updated_at,
    );
    const { updatedAt: serpCreatedAt } = parseUnixOrIsoTimestamp(
      serpData.created_at,
    );

    let rawItems: MangoolsSerpRawItem[] = [];
    const nonOrganicItems: MangoolsNonOrganicSerpItem[] = [];
    if (Array.isArray(serpData.items) && serpData.items.length > 0) {
      for (const item of serpData.items) {
        if (!item) continue;
        if (!item.type || item.type.toUpperCase() === "ORGANIC") {
          rawItems.push(item);
        } else {
          nonOrganicItems.push({
            rank: typeof item.rank === "number" ? item.rank : null,
            type: item.type ?? null,
            title: item.title ?? null,
          });
        }
      }
    } else if (Array.isArray(serpData.results)) {
      rawItems = serpData.results;
    } else if (
      serpData.results &&
      typeof serpData.results === "object" &&
      Array.isArray(serpData.results.organic)
    ) {
      rawItems = serpData.results.organic;
    }

    const competitorMetrics = this.parseCompetitorMetrics(rawItems);

    // Deterministic top-level-first metadata resolution:
    // response (camel/snake) -> response.data (camel/snake) -> serp (camel/snake).
    const responseRecord = response as unknown as Record<string, unknown>;
    const dataRecord = isPlainRecord(response.data)
      ? (response.data as unknown as Record<string, unknown>)
      : null;
    const serpRecord = serpData as unknown as Record<string, unknown>;
    const metadataLevels: Array<Record<string, unknown> | null | undefined> = [
      responseRecord,
      dataRecord,
      serpRecord,
    ];

    const serpFeatures = lookupSerpMetadataValue(
      metadataLevels,
      "serpFeatures",
      "serp_features",
      normalizeSerpFeaturesMetadata,
    );
    const serpFeaturesImpact = lookupSerpMetadataValue(
      metadataLevels,
      "serpFeaturesImpact",
      "serp_features_impact",
      normalizeSerpFeaturesImpactMetadata,
    );
    const searchIntent = lookupSerpMetadataValue(
      metadataLevels,
      "searchIntent",
      "search_intent",
      normalizeSearchIntentMetadata,
    );
    const contentTypes = lookupSerpMetadataValue(
      metadataLevels,
      "contentTypes",
      "content_types",
      normalizeContentTypesMetadata,
    );
    const kwOpps = lookupSerpMetadataValue(
      metadataLevels,
      "kwOpps",
      "kw_opps",
      normalizeKwOppsMetadata,
    );
    const totalResults = resolveSerpTotalResultsMetadata(
      responseRecord,
      dataRecord,
      serpRecord,
    );

    const serpMetadataStatus: MangoolsSerpMetadataStatus = {
      searchIntent: searchIntent.state,
      serpFeatures: serpFeatures.state,
      serpFeaturesImpact: serpFeaturesImpact.state,
      contentTypes: contentTypes.state,
      kwOpps: kwOpps.state,
      totalResults: totalResults.state,
    };

    return {
      keyword,
      keywordDifficulty,
      difficultyLabel: getMangoolsDifficultyLabel(keywordDifficulty),
      source: "mangools",
      status: keywordDifficulty !== null ? "available" : "unavailable",
      rankUpdatedAt,
      updatedAt,
      serpCreatedAt,
      rkId: resolveResponseRkId(response),
      totalResults: totalResults.value,
      serpFeatures: serpFeatures.value,
      serpFeaturesImpact: serpFeaturesImpact.value,
      searchIntent: searchIntent.value,
      contentTypes: contentTypes.value,
      kwOpps: kwOpps.value,
      serpMetadataStatus,
      nonOrganicItems,
      platform,
      locationCode,
      languageCode,
      fromCache: false,
      confidence: "provider_estimate",
      competitorMetrics,
    };
  }

  private parseCompetitorMetrics(
    items: MangoolsSerpRawItem[],
  ): MangoolsCompetitorMetric[] {
    return items
      .filter((item): item is MangoolsSerpRawItem => Boolean(item))
      .map((item, idx) => this.mapSingleCompetitorMetric(item, idx));
  }

  private mapSingleCompetitorMetric(
    item: MangoolsSerpRawItem,
    index: number,
  ): MangoolsCompetitorMetric {
    const url = item.url ?? "";
    const authority = extractCompetitorAuthorityMetrics(item);

    return {
      rank: item.rank ?? index + 1,
      resultType: item.type ?? null,
      url,
      title: item.title ?? "",
      domain:
        firstDefined(item.domain, item.base_url) ?? this.extractDomain(url),
      description:
        firstDefined(item.description, item.desc, item.snippet) ?? "",
      ...authority,
      mId: item.mId ?? null,
    };
  }

  /**
   * LinkMiner backlinks lookup (`GET /linkminer/links`).
   * Official OpenAPI query params: `url`, `source` (0=all,1=new,2=lost),
   * `page` (0-indexed), `links_per_domain` (0=all,1=one per domain).
   */
  async getLinkMinerLinks(input: {
    target: string;
    scope?: "domain" | "url";
    page?: number;
    limit?: number;
    filter?: "all" | "dofollow" | "nofollow" | "new" | "lost";
    linksPerDomain?: 0 | 1;
  }): Promise<LinkMinerOverviewResult> {
    const target = input.target.trim();
    if (!target) {
      throw new MangoolsValidationError("Target cannot be empty.");
    }

    const sourceParam =
      input.filter === "new" ? "1" : input.filter === "lost" ? "2" : "0";
    const pageParam = Math.max(0, input.page ?? 0);
    const linksPerDomainParam = String(input.linksPerDomain ?? 0);

    const query = new URLSearchParams({
      url: target,
      source: sourceParam,
      page: String(pageParam),
      links_per_domain: linksPerDomainParam,
    });

    const url = `${this.baseUrl}/linkminer/links?${query.toString()}`;
    const res = await this.executeRequest(url, "GET");

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (err) {
      throw new MangoolsValidationError(
        `Failed to parse LinkMiner response: ${err instanceof Error ? err.message : String(err)}`,
        { ambiguousBilling: true },
      );
    }

    const parsed = linkMinerRawResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new MangoolsValidationError(
        `Invalid LinkMiner response format: ${parsed.error.message}`,
        { ambiguousBilling: true },
      );
    }

    const rawLinks = parsed.data.links ?? parsed.data.data?.links ?? [];
    const rawReturnedRows = rawLinks.length;
    const mappedLinks: LinkMinerLinkItem[] = rawLinks.map((link) => ({
      urlFrom: link.source ?? link.url_from ?? "",
      urlTo: link.target ?? link.url ?? link.url_to ?? "",
      anchor: link.anchor ?? "",
      nofollow: Boolean(link.no_follow ?? link.nofollow),
      isNew: Boolean(link.is_new ?? input.filter === "new"),
      isLost: Boolean(link.deleted ?? link.is_lost ?? input.filter === "lost"),
      da: link.da ?? null,
      pa: link.pa ?? null,
      cf: link.source_cf ?? link.cf ?? null,
      tf: link.source_tf ?? link.tf ?? null,
      ls: link.ls ?? null,
      elCount: link.external_links ?? link.el_count ?? null,
      firstSeen: link.first_seen ? String(link.first_seen) : null,
      lastSeen: link.last_seen ? String(link.last_seen) : null,
    }));

    const filteredLinks = mappedLinks.filter((link) => {
      if (input.filter === "dofollow") return !link.nofollow;
      if (input.filter === "nofollow") return link.nofollow;
      if (input.filter === "new") return link.isNew;
      if (input.filter === "lost") return link.isLost;
      return true;
    });

    const cap = Math.max(1, Math.min(input.limit ?? 500, 500));
    const displayLinks = filteredLinks.slice(0, cap);
    const data = parsed.data.data;

    const dofollowCount = mappedLinks.filter((l) => !l.nofollow).length;
    const computedDofollowRatio =
      mappedLinks.length > 0
        ? Number(((dofollowCount / mappedLinks.length) * 100).toFixed(1))
        : null;

    const distinctDomains = new Set(
      mappedLinks
        .map((l) => {
          try {
            return new URL(l.urlFrom).hostname
              .replace(/^www\./, "")
              .toLowerCase();
          } catch {
            return null;
          }
        })
        .filter((h): h is string => Boolean(h)),
    ).size;

    return {
      target,
      scope: input.scope ?? "domain",
      totalBacklinks:
        parsed.data.meta?.available_links ??
        data?.backlinks_count ??
        data?.total ??
        rawReturnedRows,
      referringDomains: data?.referring_domains_count ?? null,
      referringIps: data?.referring_ips_count ?? null,
      returnedPageDistinctDomains:
        mappedLinks.length > 0 ? distinctDomains : null,
      citationFlow: data?.citation_flow ?? displayLinks[0]?.cf ?? null,
      trustFlow: data?.trust_flow ?? displayLinks[0]?.tf ?? null,
      dofollowRatio: data?.dofollow_ratio ?? computedDofollowRatio,
      rawReturnedRows,
      links: displayLinks,
      fetchedAt: new Date().toISOString(),
      source: "mangools",
      fromCache: false,
    };
  }

  /**
   * SiteProfiler overview (`GET /siteprofiler/overview?url=...`).
   * Billable core call only: free supplement endpoints (`top-content`,
   * `competitors`, `backlink-profile`, `audience`) are fetched SEPARATELY via
   * `getSiteProfilerSupplement` and orchestrated (sequential, rate-limit
   * compliant, prerequisite-checked) by `MangoolsSiteProfilerService`.
   */
  async getSiteProfilerOverview(input: {
    domain: string;
  }): Promise<SiteProfilerOverviewResult> {
    const domain = input.domain.trim().toLowerCase();
    if (!domain) {
      throw new MangoolsValidationError("Domain cannot be empty.");
    }

    const query = new URLSearchParams({ url: domain });
    const url = `${this.baseUrl}/siteprofiler/overview?${query.toString()}`;
    const res = await this.executeRequest(url, "GET");

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (err) {
      throw new MangoolsValidationError(
        `Failed to parse SiteProfiler response: ${err instanceof Error ? err.message : String(err)}`,
        { ambiguousBilling: true },
      );
    }

    const parsed = siteProfilerRawResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new MangoolsValidationError(
        `Invalid SiteProfiler response format: ${parsed.error.message}`,
        { ambiguousBilling: true },
      );
    }

    return this.buildSiteProfilerOverviewResult(domain, parsed.data);
  }

  /**
   * Fetch ONE free, non-billable SiteProfiler supplement endpoint.
   * Never retries and never falls back: callers orchestrate sequencing and
   * rate-limit compliance. Transport errors are reported as a failed/disabled
   * outcome instead of throwing so a single supplement cannot fail the flow.
   */
  async getSiteProfilerSupplement(
    supplement: SiteProfilerSupplementKey,
    domain: string,
  ): Promise<MangoolsSiteProfilerSupplementOutcome> {
    const normalizedDomain = domain.trim().toLowerCase();
    if (!normalizedDomain) {
      throw new MangoolsValidationError("Domain cannot be empty.");
    }

    const query = new URLSearchParams({ url: normalizedDomain }).toString();
    const url = `${this.baseUrl}/siteprofiler/${supplement}?${query}`;

    let res: Response;
    try {
      res = await this.executeRequest(url, "GET");
    } catch (err) {
      const status = err instanceof MangoolsError ? err.status : undefined;
      return {
        ok: false,
        state:
          status != null && status >= 400 && status < 500
            ? "unavailable"
            : "failed",
        status: status ?? null,
        reason: sanitizeMangoolsLog(
          err instanceof Error ? err.message : String(err),
        ),
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = await res.json();
    } catch (err) {
      return {
        ok: false,
        state: "unavailable",
        status: res.status,
        reason: sanitizeMangoolsLog(
          `Failed to parse supplement payload: ${err instanceof Error ? err.message : String(err)}`,
        ),
      };
    }

    if (
      !parsedJson ||
      typeof parsedJson !== "object" ||
      Array.isArray(parsedJson)
    ) {
      return {
        ok: false,
        state: "unavailable",
        status: res.status,
        reason: "empty_payload",
      };
    }

    return { ok: true, payload: parsedJson as Record<string, unknown> };
  }

  private async buildSiteProfilerOverviewResult(
    domain: string,
    payload: ReturnType<typeof siteProfilerRawResponseSchema.parse>,
  ): Promise<SiteProfilerOverviewResult> {
    const legacyData = payload.data;
    const legacyCollections = mapLegacySiteProfilerCollections(legacyData);

    return buildMergedSiteProfilerOverview(
      domain,
      payload,
      legacyCollections,
      this.extractEtvFromRankDist(payload.rankDist),
    );
  }

  private extractEtvFromRankDist(
    rankDist?: Array<Record<string, unknown>> | null,
  ): number | null {
    if (!Array.isArray(rankDist) || rankDist.length === 0) return null;
    for (const entry of rankDist) {
      const visibility = entry.visibility as
        | Record<string, { organic?: { traffic?: number } }>
        | undefined;
      if (!visibility || typeof visibility !== "object") continue;
      const monthKeys = Object.keys(visibility).toSorted();
      const latest = monthKeys[monthKeys.length - 1];
      const traffic = latest ? visibility[latest]?.organic?.traffic : undefined;
      if (typeof traffic === "number" && Number.isFinite(traffic)) {
        return traffic;
      }
    }
    return null;
  }

  /**
   * Competitor Keywords (`GET /kwfinder/competitor-keywords?url=...&location_id=...`).
   */
  async getCompetitorKeywords(input: {
    domain: string;
    locationCode: number;
    languageCode?: string;
    page?: number;
  }): Promise<MangoolsCompetitorKeywordsResult> {
    const domain = input.domain.trim().toLowerCase();
    if (!domain) {
      throw new MangoolsValidationError("Domain cannot be empty.");
    }

    const market = resolveMangoolsMarket(
      input.locationCode,
      input.languageCode ?? "ar",
    );

    const query = new URLSearchParams({
      url: domain,
      location_id: String(market.locationId),
      page: String(Math.max(0, input.page ?? 0)),
    });

    const url = `${this.baseUrl}/kwfinder/competitor-keywords?${query.toString()}`;
    const res = await this.executeRequest(url, "GET");

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (err) {
      throw new MangoolsValidationError(
        `Failed to parse Competitor Keywords response: ${err instanceof Error ? err.message : String(err)}`,
        { ambiguousBilling: true },
      );
    }

    const parsed = competitorKeywordsRawResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new MangoolsValidationError(
        `Invalid Competitor Keywords response format: ${parsed.error.message}`,
        { ambiguousBilling: true },
      );
    }

    const rawKeywords =
      parsed.data.keywords ?? parsed.data.data?.keywords ?? [];

    const keywords: MangoolsCompetitorKeywordItem[] = rawKeywords.map((k) => {
      const kd = k.seo ?? k.rank ?? null;
      const competition =
        k.ppc != null
          ? Number((Math.min(100, Math.max(0, k.ppc)) / 100).toFixed(2))
          : (k.competition ?? null);
      return {
        keyword: k.kw ?? k.keyword ?? "",
        searchVolume: k.sv ?? k.svn ?? k.volume ?? null,
        cpc: k.cpc ?? null,
        competition,
        keywordDifficulty:
          kd != null && Number.isFinite(kd) ? Math.round(kd) : null,
        position: k.position ?? 1,
        url: k.url ?? "",
        etv: k.etv ?? null,
      };
    });

    return {
      domain,
      locationCode: market.locationCode,
      languageCode: market.languageCode,
      keywords,
      fetchedAt: new Date().toISOString(),
      source: "mangools",
      fromCache: false,
    };
  }

  /**
   * Keyword Gap Analysis (`POST /kwfinder/gap-analysis`).
   * Official OpenAPI body: `{ domain, competitors, location_id, page }`.
   * Cost: 1 keyword lookup per competitor (1..5).
   */
  async getGapAnalysis(input: {
    targetDomain: string;
    competitorDomains: string[];
    locationCode: number;
    languageCode?: string;
    page?: number;
  }): Promise<MangoolsKeywordGapResult> {
    const targetDomain = input.targetDomain.trim().toLowerCase();
    if (!targetDomain) {
      throw new MangoolsValidationError("Target domain cannot be empty.");
    }
    const competitorDomains = input.competitorDomains
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 5);

    if (competitorDomains.length === 0) {
      throw new MangoolsValidationError(
        "At least one competitor domain is required.",
      );
    }

    const market = resolveMangoolsMarket(
      input.locationCode,
      input.languageCode ?? "ar",
    );

    const body = JSON.stringify({
      domain: targetDomain,
      competitors: competitorDomains,
      location_id: market.locationId,
      page: input.page ?? 1,
    });

    const url = `${this.baseUrl}/kwfinder/gap-analysis`;
    const res = await this.executeRequest(url, "POST", body);

    let rawJson: unknown;
    try {
      rawJson = await res.json();
    } catch (err) {
      throw new MangoolsValidationError(
        `Failed to parse Keyword Gap response: ${err instanceof Error ? err.message : String(err)}`,
        { ambiguousBilling: true },
      );
    }

    const parsed = keywordGapRawResponseSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new MangoolsValidationError(
        `Invalid Keyword Gap response format: ${parsed.error.message}`,
        { ambiguousBilling: true },
      );
    }

    let keywords: MangoolsKeywordGapItem[] = [];

    if (Array.isArray(parsed.data.results) && parsed.data.results.length > 0) {
      const byKeyword = new Map<string, MangoolsKeywordGapItem>();
      for (const compBucket of parsed.data.results) {
        const compDomain = (compBucket.domain ?? "").trim().toLowerCase();
        for (const item of compBucket.keywords ?? []) {
          const kwText = (item.kw ?? item.keyword ?? "").trim();
          if (!kwText) continue;
          const normKey = kwText.toLowerCase();
          const existing = byKeyword.get(normKey) ?? {
            keyword: kwText,
            searchVolume: item.sv ?? item.volume ?? null,
            cpc: item.cpc ?? null,
            competition:
              item.ppc != null
                ? Number(
                    (Math.min(100, Math.max(0, item.ppc)) / 100).toFixed(2),
                  )
                : (item.competition ?? null),
            keywordDifficulty:
              item.seo != null
                ? Math.round(item.seo)
                : item.rank != null
                  ? Math.round(item.rank)
                  : null,
            targetPosition: item.target_position ?? null,
            competitorPositions: {},
            opportunityScore: item.opportunity_score ?? 0,
          };

          if (compDomain && typeof item.position === "number") {
            existing.competitorPositions[compDomain] = item.position;
          }
          if (existing.opportunityScore === 0) {
            const bestPos = Math.min(
              100,
              ...Object.values(existing.competitorPositions),
            );
            const vol = existing.searchVolume ?? 0;
            const kd = existing.keywordDifficulty ?? 50;
            existing.opportunityScore = Math.max(
              1,
              Math.min(
                100,
                Math.round(
                  (existing.targetPosition === null ? 40 : 15) +
                    Math.max(0, 30 - bestPos) +
                    Math.min(20, Math.floor(vol / 100)) +
                    Math.max(0, Math.round((50 - kd) / 5)),
                ),
              ),
            );
          }

          byKeyword.set(normKey, existing);
        }
      }
      keywords = [...byKeyword.values()];
    } else if (parsed.data.data?.keywords) {
      keywords = parsed.data.data.keywords.map((k) => ({
        keyword: k.kw ?? k.keyword ?? "",
        searchVolume: k.volume ?? k.sv ?? null,
        cpc: k.cpc ?? null,
        competition: k.competition ?? null,
        keywordDifficulty:
          k.rank != null
            ? Math.round(k.rank)
            : k.seo != null
              ? Math.round(k.seo)
              : null,
        targetPosition: k.target_position ?? null,
        competitorPositions: k.competitor_positions ?? {},
        opportunityScore: k.opportunity_score ?? 0,
      }));
    }

    return {
      targetDomain,
      competitorDomains,
      locationCode: market.locationCode,
      languageCode: market.languageCode,
      keywords,
      fetchedAt: new Date().toISOString(),
      source: "mangools",
      fromCache: false,
    };
  }

  private extractDomain(url: string): string {
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  }

  private async resolveEffectiveRequestUrl(url: string): Promise<string> {
    if (
      this.hasExplicitBaseUrl ||
      this.baseUrl !== "https://api.mangools.com/v3" ||
      !url.startsWith("https://api.mangools.com/v3")
    ) {
      return url;
    }
    try {
      const { getOptionalEnvValue } = await import("@/server/lib/runtime-env");
      const runtimeOverride = (
        await getOptionalEnvValue("MANGOOLS_API_BASE_URL")
      )?.trim();
      if (isSafeLoopbackOverride(runtimeOverride)) {
        return url.replace(
          "https://api.mangools.com/v3",
          runtimeOverride.replace(/\/+$/, ""),
        );
      }
    } catch {
      // Fallback to default baseUrl when runtime-env is unavailable
    }
    return url;
  }

  /**
   * Internal transport execution with strict rate limit and error policy:
   * ZERO automatic retries (including HTTP 429).
   * Explicitly tags deterministic pre-billing errors vs ambiguous timeout/5xx failures.
   */
  private async executeRequest(
    url: string,
    method: "GET" | "POST",
    body?: string,
    requestOptions?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<Response> {
    const resolvedUrl = await this.resolveEffectiveRequestUrl(url);
    const effectiveTimeoutMs = requestOptions?.timeoutMs ?? this.timeoutMs;
    const externalSignal = requestOptions?.signal;

    if (externalSignal?.aborted) {
      throw new MangoolsError(
        "Mangools request was cancelled before dispatch.",
        {
          code: "MANGOOLS_CANCELLED",
          retryable: false,
          ambiguousBilling: false,
        },
      );
    }

    const controller = new AbortController();
    let timedOut = false;
    let cancelledByCaller = false;
    const onExternalAbort = () => {
      cancelledByCaller = true;
      controller.abort();
    };
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeoutMs);

    let res: Response;
    try {
      const fetchFn = this.fetchFn;
      res = await fetchFn(resolvedUrl, {
        method,
        signal: controller.signal,
        headers: {
          "x-access-token": this.apiKey,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body } : {}),
      });
    } catch (networkError) {
      if (timedOut) {
        throw new MangoolsError(
          `Mangools request timed out after ${effectiveTimeoutMs}ms.`,
          {
            code: "MANGOOLS_TIMEOUT",
            retryable: false,
            ambiguousBilling: true,
          },
        );
      }
      if (cancelledByCaller || controller.signal.aborted) {
        throw new MangoolsError("Mangools request was cancelled in flight.", {
          code: "MANGOOLS_CANCELLED",
          retryable: false,
          ambiguousBilling: true,
        });
      }
      throw new MangoolsError(
        `Mangools transport network failure: ${sanitizeMangoolsLog(
          networkError instanceof Error
            ? networkError.message
            : String(networkError),
        )}`,
        { retryable: false, ambiguousBilling: true },
      );
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }

    if (res.status === 401 || res.status === 403) {
      throw new MangoolsAuthError(
        "Mangools authentication failed (HTTP 401/403). Please verify API key.",
      );
    }

    if (res.status === 400 || res.status === 422) {
      throw new MangoolsValidationError(
        `Mangools validation error (HTTP ${res.status}).`,
        { status: res.status, ambiguousBilling: false },
      );
    }

    if (res.status === 429) {
      const retryAfterHeader = res.headers.get("retry-after");
      const retryAfterSeconds = retryAfterHeader
        ? Number.parseInt(retryAfterHeader, 10)
        : undefined;

      let isCreditLimit = false;
      try {
        const parsedBody: unknown = await res.json();
        if (
          parsedBody &&
          typeof parsedBody === "object" &&
          "type" in parsedBody &&
          parsedBody.type === "CreditLimit"
        ) {
          isCreditLimit = true;
        }
      } catch {
        // ignore body parse failure
      }

      if (isCreditLimit) {
        throw new MangoolsQuotaError(
          "Mangools credit limit reached (HTTP 429 CreditLimit). Lookups for this pool are exhausted.",
        );
      }

      throw new MangoolsRateLimitError(
        "Mangools rate limit reached (HTTP 429). Automatic retries are disabled by policy.",
        {
          retryAfterSeconds: Number.isFinite(retryAfterSeconds)
            ? retryAfterSeconds
            : undefined,
        },
      );
    }

    if (!res.ok) {
      throw new MangoolsError(
        `Mangools API request failed with HTTP ${res.status}.`,
        {
          status: res.status,
          retryable: false,
          ambiguousBilling: res.status >= 500,
        },
      );
    }

    return res;
  }
}

function firstDefined<T>(...values: Array<T | null | undefined>): T | null {
  for (const val of values) {
    if (val !== null && val !== undefined) return val;
  }
  return null;
}

function extractMetricTimestamps(officialM: MangoolsSerpRawItem["m"]) {
  if (!officialM) return null;
  const mozTs = officialM.moz?.ts ?? null;
  const majesticTs = officialM.majestic?.ts ?? null;
  const rankTs = officialM.rank?.ts ?? null;
  const fbTs = officialM.fb?.ts ?? null;
  if (
    mozTs === null &&
    majesticTs === null &&
    rankTs === null &&
    fbTs === null
  ) {
    return null;
  }
  return { mozTs, majesticTs, rankTs, fbTs };
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function extractCompetitorAuthorityMetrics(item: MangoolsSerpRawItem) {
  const m = item.metrics;
  const officialM = item.m;
  const moz = officialM?.moz?.v;
  const maj = officialM?.majestic?.v;

  return {
    da: firstDefined(item.da, m?.da, moz?.pda),
    pa: firstDefined(item.pa, m?.pa, moz?.upa),
    cf: firstDefined(item.cf, m?.cf, maj?.CitationFlow),
    tf: firstDefined(item.tf, m?.tf, maj?.TrustFlow),
    // `m.rank.v.r` is verified as Mangools Link Profile Strength (LPS 0-100), distinct from SERP position `rank`.
    lps: firstDefined(item.lps, m?.lps, officialM?.rank?.v?.r),
    ev: firstDefined(item.ev, m?.ev),
    ctr: finiteOrNull(item.ctr),
    links: firstDefined(item.links, item.external_links, maj?.ExtBackLinks),
    refDomains: firstDefined(
      item.ref_domains,
      item.referring_domains,
      maj?.RefDomains,
    ),
    refIps: firstDefined(item.ref_ips, item.referring_ips, maj?.RefIPs),
    topRank: finiteOrNull(item.topRank),
    fbShares: firstDefined(item.fb_shares, officialM?.fb?.v?.l),
    metricTimestamps: extractMetricTimestamps(officialM),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toJsonPrimitive(
  value: unknown,
): string | number | boolean | null | undefined {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function toSerializableRecord(
  record: Record<string, unknown>,
): MangoolsSerializableRecord {
  const out: MangoolsSerializableRecord = {};
  for (const [k, v] of Object.entries(record)) {
    const prim = toJsonPrimitive(v);
    if (prim !== undefined) {
      out[k] = prim;
    } else if (Array.isArray(v)) {
      const arr = v
        .map((item) => toJsonPrimitive(item))
        .filter(
          (item): item is string | number | boolean | null =>
            item !== undefined,
        );
      out[k] = arr;
    } else if (isPlainRecord(v)) {
      const nested: Record<
        string,
        MangoolsJsonPrimitive | MangoolsJsonPrimitive[]
      > = {};
      for (const [nk, nv] of Object.entries(v)) {
        const nprim = toJsonPrimitive(nv);
        if (nprim !== undefined) nested[nk] = nprim;
      }
      out[k] = nested;
    }
  }
  return out;
}

/**
 * Deterministic per-field metadata normalization result. `value` is
 * `undefined` ONLY in the `"missing"` state (key absent at every precedence
 * level); explicit provider `null`, `0`, `[]`, `{}` and unknown shapes all
 * carry their own distinct value/state.
 */
type MetadataParse<T> = {
  value: T | null | undefined;
  state: MangoolsSerpMetadataState;
};

const METADATA_MISSING: MetadataParse<never> = {
  value: undefined,
  state: "missing",
};

/**
 * Deterministic metadata field lookup across precedence levels. Precedence per
 * field: response[camel] -> response[snake] -> response.data?[camel] ->
 * response.data?[snake] -> serp[camel] -> serp[snake]. Uses `Object.hasOwn` so
 * `undefined` values (omitted keys) fall through while explicit `null`, `0`,
 * `[]` and `{}` are captured verbatim — a present-but-null top-level key must
 * ALWAYS win over a non-null nested key.
 */
function lookupMetadataRawValue(
  levels: Array<Record<string, unknown> | null | undefined>,
  camelKey: string,
  snakeKey: string,
): { found: boolean; value: unknown } {
  for (const level of levels) {
    if (!level || typeof level !== "object") continue;
    for (const key of [camelKey, snakeKey]) {
      if (Object.hasOwn(level, key)) {
        const value = level[key];
        if (value !== undefined) {
          return { found: true, value };
        }
      }
    }
  }
  return { found: false, value: undefined };
}

function lookupSerpMetadataValue<T>(
  levels: Array<Record<string, unknown> | null | undefined>,
  camelKey: string,
  snakeKey: string,
  normalize: (raw: unknown) => MetadataParse<T>,
): MetadataParse<T> {
  const lookup = lookupMetadataRawValue(levels, camelKey, snakeKey);
  if (!lookup.found) {
    return METADATA_MISSING;
  }
  // Explicit provider null is its own lifecycle state — captured verbatim at
  // EVERY precedence level (a present-but-null top-level key always wins over
  // a non-null nested key) and never re-shaped by the per-field normalizers.
  if (lookup.value === null) {
    return { value: null, state: "null" };
  }
  return normalize(lookup.value);
}

/**
 * `totalResults` precedence: response.totalResults/total_results ->
 * response.data?.totalResults/total_results -> serp.totalResults/total_results
 * -> numeric legacy `serp.results` (OpenAPI total-result count, numbers only).
 */
function resolveSerpTotalResultsMetadata(
  responseRecord: Record<string, unknown>,
  dataRecord: Record<string, unknown> | null,
  serpRecord: Record<string, unknown>,
): MetadataParse<number> {
  const lookup = lookupMetadataRawValue(
    [responseRecord, dataRecord, serpRecord],
    "totalResults",
    "total_results",
  );
  if (!lookup.found) {
    // Legacy fallback: OpenAPI numeric `serp.results` total-result count.
    if (typeof serpRecord.results === "number") {
      return normalizeTotalResultsMetadata(serpRecord.results);
    }
    return METADATA_MISSING;
  }
  // Explicit top-level/serp null wins over every nested value and the legacy
  // numeric `results` fallback.
  if (lookup.value === null) {
    return { value: null, state: "null" };
  }
  return normalizeTotalResultsMetadata(lookup.value);
}

/**
 * `rkID` lives at the TOP LEVEL of the SERP response (Stage A live evidence).
 * Returns the string when present, `null` when a non-string key exists
 * (explicit null/number), and `undefined` when the key is entirely absent.
 */
function resolveResponseRkId(
  response: MangoolsSerpRawResponse,
): string | null | undefined {
  if (!Object.hasOwn(response, "rkID")) return undefined;
  const raw = response.rkID;
  return typeof raw === "string" ? raw : null;
}

/** Arrays of strings; mixed-type or scalar inputs are unknown shapes. */
function normalizeSerpFeaturesMetadata(raw: unknown): MetadataParse<string[]> {
  if (!Array.isArray(raw)) {
    return { value: null, state: "unknown_shape" };
  }
  if (raw.length === 0) {
    return { value: [], state: "empty" };
  }
  if (!raw.every((entry) => typeof entry === "string")) {
    return { value: null, state: "unknown_shape" };
  }
  const normalized = raw
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (normalized.length === 0) {
    return { value: [], state: "empty" };
  }
  return { value: normalized, state: "present" };
}

/** Finite numbers (0 included) or serializable records; everything else unknown. */
function normalizeSerpFeaturesImpactMetadata(
  raw: unknown,
): MetadataParse<number | MangoolsSerializableRecord> {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { value: raw, state: "present" };
  }
  if (isPlainRecord(raw)) {
    if (Object.keys(raw).length === 0) {
      return { value: {}, state: "empty" };
    }
    return { value: toSerializableRecord(raw), state: "present" };
  }
  return { value: null, state: "unknown_shape" };
}

/**
 * Strings (trimmed; whitespace-only => empty), string arrays, or serializable
 * records; everything else unknown.
 */
function normalizeSearchIntentMetadata(
  raw: unknown,
): MetadataParse<string | string[] | MangoolsSerializableRecord> {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { value: null, state: "empty" };
    }
    return { value: trimmed, state: "present" };
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      return { value: [], state: "empty" };
    }
    if (!raw.every((entry) => typeof entry === "string")) {
      return { value: null, state: "unknown_shape" };
    }
    const normalized = raw
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (normalized.length === 0) {
      return { value: [], state: "empty" };
    }
    return { value: normalized, state: "present" };
  }
  if (isPlainRecord(raw)) {
    if (Object.keys(raw).length === 0) {
      return { value: {}, state: "empty" };
    }
    return { value: toSerializableRecord(raw), state: "present" };
  }
  return { value: null, state: "unknown_shape" };
}

/** String arrays (mirrors searchIntent trimming) or serializable records. */
function normalizeContentTypesMetadata(
  raw: unknown,
): MetadataParse<string[] | MangoolsSerializableRecord> {
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      return { value: [], state: "empty" };
    }
    if (!raw.every((entry) => typeof entry === "string")) {
      return { value: null, state: "unknown_shape" };
    }
    const normalized = raw
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    if (normalized.length === 0) {
      return { value: [], state: "empty" };
    }
    return { value: normalized, state: "present" };
  }
  if (isPlainRecord(raw)) {
    if (Object.keys(raw).length === 0) {
      return { value: {}, state: "empty" };
    }
    return { value: toSerializableRecord(raw), state: "present" };
  }
  return { value: null, state: "unknown_shape" };
}

/**
 * Serializable primitive/record arrays or records. A NON-empty input array
 * whose items are all unserializable (nested arrays, functions, ...) is an
 * unknown shape rather than an empty result — emptiness must never be invented.
 */
function normalizeKwOppsMetadata(
  raw: unknown,
): MetadataParse<
  | Array<MangoolsJsonPrimitive | MangoolsSerializableRecord>
  | MangoolsSerializableRecord
> {
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      return { value: [], state: "empty" };
    }
    const out: Array<MangoolsJsonPrimitive | MangoolsSerializableRecord> = [];
    for (const item of raw) {
      const prim = toJsonPrimitive(item);
      if (prim !== undefined) {
        out.push(prim);
      } else if (isPlainRecord(item)) {
        out.push(toSerializableRecord(item));
      }
    }
    if (out.length === 0) {
      return { value: null, state: "unknown_shape" };
    }
    return { value: out, state: "present" };
  }
  if (isPlainRecord(raw)) {
    if (Object.keys(raw).length === 0) {
      return { value: {}, state: "empty" };
    }
    return { value: toSerializableRecord(raw), state: "present" };
  }
  return { value: null, state: "unknown_shape" };
}

/** Finite numbers >= 0 (0 included); anything else is an unknown shape. */
function normalizeTotalResultsMetadata(raw: unknown): MetadataParse<number> {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return { value: raw, state: "present" };
  }
  return { value: null, state: "unknown_shape" };
}

type SiteProfilerParsedPayload = ReturnType<
  typeof siteProfilerRawResponseSchema.parse
>;

function mapLegacySiteProfilerCollections(
  legacyData: SiteProfilerParsedPayload["data"],
): {
  topContent: SiteProfilerTopContent[];
  competitors: SiteProfilerCompetitor[];
} {
  const topContent: SiteProfilerTopContent[] = (
    legacyData?.top_content ?? []
  ).map((c) => ({
    url: c.url ?? "",
    title: c.title ?? "",
    fbShares: c.fb_shares ?? null,
    referringDomains: c.referring_domains ?? null,
  }));

  const competitors: SiteProfilerCompetitor[] = (
    legacyData?.competitors ?? []
  ).map((c) => ({
    domain: c.domain ?? "",
    similarity: c.similarity ?? 0,
    intersection: c.intersection ?? 0,
  }));

  return { topContent, competitors };
}

function buildMergedSiteProfilerOverview(
  domain: string,
  payload: SiteProfilerParsedPayload,
  legacyCollections: {
    topContent: SiteProfilerTopContent[];
    competitors: SiteProfilerCompetitor[];
  },
  extractedEtv: number | null,
): SiteProfilerOverviewResult {
  const legacyData = payload.data;
  const topContent = legacyCollections.topContent;
  const competitors = legacyCollections.competitors;

  return {
    domain: firstDefined(payload.domain, legacyData?.domain) ?? domain,
    da: firstDefined(legacyData?.da, payload.moz?.pda),
    pa: firstDefined(legacyData?.pa, payload.moz?.upa),
    citationFlow: firstDefined(
      legacyData?.citation_flow,
      payload.majestic?.CitationFlow,
    ),
    trustFlow: firstDefined(
      legacyData?.trust_flow,
      payload.majestic?.TrustFlow,
    ),
    alexaRank: firstDefined(
      legacyData?.alexa_rank,
      typeof payload.topRank === "number" ? payload.topRank : null,
    ),
    backlinksCount: firstDefined(
      legacyData?.backlinks_count,
      payload.majestic?.ExtBackLinks,
    ),
    referringDomainsCount: firstDefined(
      legacyData?.referring_domains_count,
      payload.majestic?.RefDomains,
    ),
    referringIpsCount: firstDefined(
      legacyData?.referring_ips_count,
      payload.majestic?.RefIPs,
    ),
    estimatedMonthlyVisits: firstDefined(
      legacyData?.estimated_monthly_visits,
      extractedEtv,
    ),
    topContent,
    competitors,
    payloadShape: legacyData ? "legacy" : "official",
    fetchedAt: new Date().toISOString(),
    source: "mangools",
    fromCache: false,
  };
}

/** Outcome of a single free SiteProfiler supplement endpoint fetch. */
export type MangoolsSiteProfilerSupplementOutcome =
  | { ok: true; payload: Record<string, unknown> }
  | {
      ok: false;
      /** `unavailable` = deterministic 4xx/empty/unsupported; `failed` = transport/5xx. */
      state: "unavailable" | "failed";
      status: number | null;
      reason: string;
    };

export type MangoolsSiteProfilerSupplementParsed = {
  topContent: SiteProfilerTopContent[];
  competitors: SiteProfilerCompetitor[];
  extBackLinks: number | null;
  refDomains: number | null;
  audience: SiteProfilerAudienceSupplement | null;
};

/** Canonicalize a Mangools target domain (lowercase, no scheme/www/trailing dot). */
export function normalizeCanonicalMangoolsDomain(domain: string): string {
  const trimmed = domain.trim().toLowerCase();
  const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const hostOnly = withoutScheme.split("/")[0] ?? "";
  return hostOnly.replace(/^www\./, "").replace(/\.+$/, "");
}

/**
 * Map one free supplement payload onto normalized pieces. Returns null when the
 * payload carries no usable data for the requested supplement (empty result),
 * so callers can classify it as `unavailable` instead of silently blending.
 */
export function parseSiteProfilerSupplementPayload(
  supplement: SiteProfilerSupplementKey,
  payload: Record<string, unknown> | null,
  fetchedAt: string = new Date().toISOString(),
): MangoolsSiteProfilerSupplementParsed | null {
  if (!payload) return null;

  if (supplement === "audience") {
    return {
      topContent: [],
      competitors: [],
      extBackLinks: null,
      refDomains: null,
      audience: {
        domain: normalizeCanonicalMangoolsDomain(
          typeof payload.domain === "string" ? payload.domain : "",
        ),
        fetchedAt,
        rawJson: JSON.stringify(payload),
      },
    };
  }

  const parsed: MangoolsSiteProfilerSupplementParsed = {
    topContent: [],
    competitors: [],
    extBackLinks: null,
    refDomains: null,
    audience: null,
  };

  if (supplement === "top-content" && Array.isArray(payload.topContent)) {
    parsed.topContent = (payload.topContent as Array<Record<string, unknown>>)
      .slice(0, 10)
      .map((row) => ({
        url: typeof row.url === "string" ? row.url : "",
        title: typeof row.url === "string" ? row.url : "",
        fbShares:
          row.fb && typeof (row.fb as { total?: unknown }).total === "number"
            ? ((row.fb as { total: number }).total ?? null)
            : null,
        referringDomains:
          typeof row.refDomains === "number" ? row.refDomains : null,
      }));
  }

  if (supplement === "competitors" && Array.isArray(payload.competitors)) {
    parsed.competitors = (payload.competitors as Array<Record<string, unknown>>)
      .slice(0, 10)
      .map((row) => ({
        domain: typeof row.domain === "string" ? row.domain : "",
        similarity: typeof row.score === "number" ? row.score : 0,
        intersection: typeof row.refIps === "number" ? row.refIps : 0,
      }))
      .filter((c) => Boolean(c.domain));
  }

  if (supplement === "backlink-profile") {
    const majestic = payload.majestic;
    if (majestic && typeof majestic === "object") {
      const maj = majestic as Record<string, unknown>;
      if (typeof maj.ExtBackLinks === "number")
        parsed.extBackLinks = maj.ExtBackLinks;
      if (typeof maj.RefDomains === "number")
        parsed.refDomains = maj.RefDomains;
    }
  }

  const isTopContentEmpty =
    supplement === "top-content" && parsed.topContent.length === 0;
  const isCompetitorsEmpty =
    supplement === "competitors" && parsed.competitors.length === 0;
  const isBacklinkProfileEmpty =
    supplement === "backlink-profile" &&
    parsed.extBackLinks === null &&
    parsed.refDomains === null;

  if (isTopContentEmpty || isCompetitorsEmpty || isBacklinkProfileEmpty) {
    return null;
  }
  return parsed;
}
