/* eslint-disable eslint/max-lines */
/* eslint-disable @typescript-eslint/no-extraneous-class */
import { AppError } from "@/server/lib/errors";
import {
  MangoolsClient,
  normalizeCanonicalMangoolsDomain,
  parseSiteProfilerSupplementPayload,
  type MangoolsSiteProfilerSupplementOutcome,
  type MangoolsSiteProfilerSupplementParsed,
} from "@/server/lib/mangools/client";
import {
  buildAccountHashFromKey,
  buildSiteProfilerCacheKey,
  computeMangoolsRequestHash,
  deduplicateMangoolsRequest,
  estimateMangoolsOperationBilling,
  getOrganizationMangoolsSpendAsync,
  issueMangoolsConfirmationToken,
  MANGOOLS_WELCOME_LOOKUP_UNITS,
  recordMangoolsCacheHitEvent,
  resolvePoolLimitsFromSettings,
  runBillableMangoolsLookup,
  withAccountPoolRateLimit,
  verifyAndConsumeMangoolsConfirmationToken,
  type MangoolsBillingAccounting,
  type MangoolsPlanClass,
} from "@/server/lib/mangools/credits";
import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import {
  MangoolsQuotaError,
  sanitizeMangoolsLog,
} from "@/server/lib/mangools/errors";
import type {
  SiteProfilerOverviewResult,
  SiteProfilerSupplementKey,
  SiteProfilerSupplementStatus,
} from "@/server/lib/mangools/types";

export type SiteProfilerStatusCheckResult = {
  domain: string;
  isCached: boolean;
  cachedResult?: SiteProfilerOverviewResult | null;
  stale?: boolean;
  cost: number;
  planClass?: MangoolsPlanClass;
  poolName: "sites";
  configured: boolean;
  enabled: boolean;
  canFetch: boolean;
  remainingQuota?: number;
  confirmationToken?: string | null;
  reason?:
    | "CACHED"
    | "READY"
    | "NOT_CONFIGURED"
    | "DISABLED"
    | "QUOTA_EXHAUSTED"
    | "INVALID_CREDENTIALS"
    | "BILLING_UNVERIFIED";
  message?: string;
};

export type MangoolsSiteProfilerSupplementsResult = {
  domain: string;
  overviewFetchedAt: string | null;
  eligible: boolean;
  reason: string | null;
  supplements: SiteProfilerSupplementStatus[];
  overview: SiteProfilerOverviewResult | null;
};

const SITEPROFILER_SUPPLEMENT_KEYS: readonly SiteProfilerSupplementKey[] = [
  "top-content",
  "competitors",
  "backlink-profile",
  "audience",
];

const SITEPROFILER_SUPPLEMENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function buildSiteProfilerRequestHash(domain: string): string {
  return computeMangoolsRequestHash({ domain: domain.trim().toLowerCase() });
}

function isOverviewWithinSupplementWindow(
  overview: SiteProfilerOverviewResult,
): boolean {
  const fetchedAtMs = Date.parse(overview.fetchedAt);
  if (Number.isNaN(fetchedAtMs)) return false;
  return Date.now() - fetchedAtMs <= SITEPROFILER_SUPPLEMENT_MAX_AGE_MS;
}

function skippedSupplement(
  key: SiteProfilerSupplementKey,
  reason: string,
): SiteProfilerSupplementStatus {
  return { key, state: "skipped", fetchedAt: null, reason };
}

function mergeSupplementsIntoOverview(
  overview: SiteProfilerOverviewResult,
  parsedBySupplement: Map<
    SiteProfilerSupplementKey,
    MangoolsSiteProfilerSupplementParsed
  >,
  statuses: SiteProfilerSupplementStatus[],
): SiteProfilerOverviewResult {
  const top = parsedBySupplement.get("top-content");
  const competitors = parsedBySupplement.get("competitors");
  const backlinkProfile = parsedBySupplement.get("backlink-profile");
  const audience = parsedBySupplement.get("audience")?.audience ?? null;

  return {
    ...overview,
    topContent:
      top && top.topContent.length > 0 ? top.topContent : overview.topContent,
    competitors:
      competitors && competitors.competitors.length > 0
        ? competitors.competitors
        : overview.competitors,
    backlinksCount: backlinkProfile?.extBackLinks ?? overview.backlinksCount,
    referringDomainsCount:
      backlinkProfile?.refDomains ?? overview.referringDomainsCount,
    audience: audience ?? overview.audience ?? null,
    supplements: statuses,
  };
}

/**
 * Sequential, rate-limit compliant free-supplement pass.
 * Enforces strict prerequisites (same canonical domain, qualifying overview
 * within 24h, same account fingerprint via scoped cache keys) and NEVER
 * triggers another billable `/siteprofiler/overview` or a hidden billable
 * fallback: unavailable/failed supplements are reported per-supplement only.
 */
async function runSiteProfilerSupplementPass(input: {
  overview: SiteProfilerOverviewResult;
  requestedDomain: string;
  scopeIds: {
    organizationId: string;
    projectId: string;
    accountFingerprint: string;
  };
  client: MangoolsClient | null;
  allowFetch: boolean;
  ttlSeconds: number;
  requestedSupplements?: SiteProfilerSupplementKey[];
}): Promise<{
  statuses: SiteProfilerSupplementStatus[];
  parsedBySupplement: Map<
    SiteProfilerSupplementKey,
    MangoolsSiteProfilerSupplementParsed
  >;
}> {
  const { overview, requestedDomain, scopeIds } = input;
  const keys = input.requestedSupplements?.length
    ? SITEPROFILER_SUPPLEMENT_KEYS.filter((k) =>
        input.requestedSupplements?.includes(k),
      )
    : [...SITEPROFILER_SUPPLEMENT_KEYS];
  const parsedBySupplement = new Map<
    SiteProfilerSupplementKey,
    MangoolsSiteProfilerSupplementParsed
  >();

  const blockingReason = (() => {
    if (
      normalizeCanonicalMangoolsDomain(overview.domain) !==
      normalizeCanonicalMangoolsDomain(requestedDomain)
    ) {
      return "DOMAIN_MISMATCH";
    }
    if (!isOverviewWithinSupplementWindow(overview)) {
      return "OVERVIEW_TOO_OLD";
    }
    if (overview.payloadShape === "legacy") {
      return "LEGACY_PAYLOAD_EMBEDDED";
    }
    return null;
  })();

  if (blockingReason) {
    return {
      statuses: keys.map((key) => skippedSupplement(key, blockingReason)),
      parsedBySupplement,
    };
  }

  const statuses: SiteProfilerSupplementStatus[] = [];
  const supplementClient = input.client;
  for (const key of keys) {
    const cached = await MangoolsCacheService.getSiteProfilerSupplementResult({
      domain: requestedDomain,
      supplement: key,
      ...scopeIds,
    });

    if (cached.data) {
      const parsed = parseSiteProfilerSupplementPayload(
        key,
        cached.data.payload,
        cached.data.fetchedAt,
      );
      if (parsed) {
        parsedBySupplement.set(key, parsed);
      }
      statuses.push({
        key,
        state: "cached",
        fetchedAt: cached.data.fetchedAt,
        reason: null,
      });
      continue;
    }

    if (!input.allowFetch || !supplementClient) {
      statuses.push(skippedSupplement(key, "NO_CONFIGURED_ACCOUNT"));
      continue;
    }

    // Sequential (never concurrent) and rate-limit compliant per account/pool.
    // Rate-slot failures are reported per-supplement (state "failed") instead of
    // failing the whole request, and NEVER fall back to billable calls.
    let outcome: MangoolsSiteProfilerSupplementOutcome;
    try {
      outcome = await withAccountPoolRateLimit({
        accountHash: scopeIds.accountFingerprint,
        poolName: "sites",
        action: () =>
          supplementClient.getSiteProfilerSupplement(key, requestedDomain),
      });
    } catch (rateErr) {
      const message = sanitizeMangoolsLog(
        rateErr instanceof Error ? rateErr.message : String(rateErr),
      );
      statuses.push({
        key,
        state: "failed",
        fetchedAt: null,
        reason: message.includes("burst limit")
          ? "rate_limited_burst_window"
          : "slot_cooldown",
      });
      continue;
    }

    if (!outcome.ok) {
      statuses.push({
        key,
        state: outcome.state,
        fetchedAt: null,
        reason:
          outcome.status != null ? `http_${outcome.status}` : outcome.reason,
      });
      continue;
    }

    const fetchedAt = new Date().toISOString();
    const parsed = parseSiteProfilerSupplementPayload(
      key,
      outcome.payload,
      fetchedAt,
    );
    if (!parsed) {
      statuses.push({
        key,
        state: "unavailable",
        fetchedAt,
        reason: "empty_payload",
      });
      continue;
    }

    await MangoolsCacheService.saveSiteProfilerSupplementResult({
      domain: requestedDomain,
      supplement: key,
      payload: outcome.payload,
      fetchedAt,
      ttlSeconds: input.ttlSeconds,
      ...scopeIds,
    });
    parsedBySupplement.set(key, parsed);
    statuses.push({ key, state: "executed", fetchedAt, reason: null });
  }

  return { statuses, parsedBySupplement };
}

function buildSiteProfilerScopeIds(
  config: Awaited<ReturnType<typeof resolveEffectiveMangoolsConfig>>,
  projectId: string,
  context: { organizationId: string },
) {
  const accountFingerprint = config.apiKey
    ? buildAccountHashFromKey(config.apiKey)
    : "unconfigured";
  return {
    organizationId: context.organizationId,
    projectId,
    accountFingerprint,
  };
}

export class MangoolsSiteProfilerService {
  /**
   * Pre-flight status check before fetching SiteProfiler overview.
   * Never makes a billable call; cost reflects the account-aware policy (1
   * welcome-unit lookups are impossible here: the sites pool has no welcome
   * pool, so trial/free accounts reserve 2 daily units, verified paid accounts 1).
   */
  static async checkStatus(
    input: { projectId: string; domain: string },
    context: { organizationId: string },
  ): Promise<SiteProfilerStatusCheckResult> {
    const domain = input.domain.trim().toLowerCase();

    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: input.projectId,
    });

    const scopeIds = buildSiteProfilerScopeIds(
      config,
      input.projectId,
      context,
    );

    const cached = await MangoolsCacheService.getSiteProfilerResult({
      domain,
      ...scopeIds,
    });

    if (cached.data && !cached.isStale) {
      return {
        domain,
        isCached: true,
        cachedResult: cached.data,
        stale: false,
        cost: 0,
        poolName: "sites",
        configured: config.configured,
        enabled:
          config.enabled && config.featureFlags.siteProfilerDomainOverview,
        canFetch: true,
        reason: "CACHED",
        message: "Cached result available.",
      };
    }

    if (cached.data && cached.isStale) {
      let refreshToken: string | null = null;
      if (
        config.configured &&
        config.apiKey &&
        config.enabled &&
        config.featureFlags.siteProfilerDomainOverview
      ) {
        refreshToken = await issueMangoolsConfirmationToken({
          organizationId: context.organizationId,
          projectId: input.projectId,
          operationType: "site_lookup",
          requestHash: buildSiteProfilerRequestHash(domain),
          estimatedCost: MANGOOLS_WELCOME_LOOKUP_UNITS,
        });
      }

      return {
        domain,
        isCached: true,
        cachedResult: cached.data,
        stale: true,
        cost: 0,
        poolName: "sites",
        configured: config.configured,
        enabled:
          config.enabled && config.featureFlags.siteProfilerDomainOverview,
        canFetch: true,
        confirmationToken: refreshToken,
        reason: "CACHED",
        message: "Cached result available (stale).",
      };
    }

    if (!config.configured || !config.apiKey) {
      return {
        domain,
        isCached: false,
        cost: MANGOOLS_WELCOME_LOOKUP_UNITS,
        poolName: "sites",
        configured: false,
        enabled: false,
        canFetch: false,
        reason: "NOT_CONFIGURED",
        message: "Mangools API key is not configured.",
      };
    }

    if (!config.enabled || !config.featureFlags.siteProfilerDomainOverview) {
      return {
        domain,
        isCached: false,
        cost: MANGOOLS_WELCOME_LOOKUP_UNITS,
        poolName: "sites",
        configured: true,
        enabled: false,
        canFetch: false,
        reason: "DISABLED",
        message: !config.enabled
          ? "Mangools provider is currently disabled in settings."
          : "SiteProfiler Domain Overview is currently disabled in Mangools settings.",
      };
    }

    // Local org budgets first: fail closed against the unverified floor unit.
    const spend = await getOrganizationMangoolsSpendAsync(
      context.organizationId,
    );
    const poolLimits = resolvePoolLimitsFromSettings(
      "sites",
      config.creditSettings,
    );
    const dailyUsed =
      spend.byPool.sites.dailySpent +
      spend.byPool.sites.dailyReserved +
      spend.byPool.sites.dailyUncertain;
    const monthlyUsed =
      spend.byPool.sites.monthlySpent +
      spend.byPool.sites.monthlyReserved +
      spend.byPool.sites.monthlyUncertain;

    if (
      dailyUsed + MANGOOLS_WELCOME_LOOKUP_UNITS > poolLimits.poolDailyLimit ||
      monthlyUsed + MANGOOLS_WELCOME_LOOKUP_UNITS > poolLimits.poolMonthlyLimit
    ) {
      return {
        domain,
        isCached: false,
        cost: 0,
        poolName: "sites",
        configured: true,
        enabled: true,
        canFetch: false,
        remainingQuota: 0,
        reason: "QUOTA_EXHAUSTED",
        message: "Organization daily or monthly SiteProfiler budget reached.",
      };
    }

    const client = new MangoolsClient({ apiKey: config.apiKey });
    let limits;
    try {
      limits = await client.verifyAuthAndGetLimits();
    } catch (err) {
      return {
        domain,
        isCached: false,
        cost: MANGOOLS_WELCOME_LOOKUP_UNITS,
        poolName: "sites",
        configured: true,
        enabled: true,
        canFetch: false,
        reason: "INVALID_CREDENTIALS",
        message: `Failed to verify quota: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    let accounting: MangoolsBillingAccounting;
    try {
      accounting = estimateMangoolsOperationBilling({
        limits,
        operationType: "site_lookup",
      });
    } catch (billingErr) {
      if (
        billingErr instanceof MangoolsQuotaError &&
        billingErr.pool === "sites"
      ) {
        return {
          domain,
          isCached: false,
          cost: 0,
          poolName: "sites",
          configured: true,
          enabled: true,
          canFetch: false,
          remainingQuota: limits.sitesRemaining,
          reason: "QUOTA_EXHAUSTED",
          message: sanitizeMangoolsLog(billingErr.message),
        };
      }
      return {
        domain,
        isCached: false,
        cost: 0,
        poolName: "sites",
        configured: true,
        enabled: true,
        canFetch: false,
        reason: "BILLING_UNVERIFIED",
        message: sanitizeMangoolsLog(
          billingErr instanceof Error
            ? billingErr.message
            : "Mangools billing policy could not be verified.",
        ),
      };
    }

    // Budget enforcement uses the AUTHORITATIVE reserved units (never auto-raised):
    // e.g. siteDailyLimit: 1 rejects the 2-unit trial/free SiteProfiler overview.
    if (
      dailyUsed + accounting.reservedUnits > poolLimits.poolDailyLimit ||
      monthlyUsed + accounting.reservedUnits > poolLimits.poolMonthlyLimit
    ) {
      return {
        domain,
        isCached: false,
        cost: accounting.reservedUnits,
        poolName: "sites",
        configured: true,
        enabled: true,
        canFetch: false,
        remainingQuota: limits.sitesRemaining,
        reason: "QUOTA_EXHAUSTED",
        message: `Organization daily or monthly SiteProfiler budget cannot cover the ${accounting.reservedUnits}-unit overview (${dailyUsed}/${poolLimits.poolDailyLimit} daily).`,
      };
    }

    if (limits.sitesRemaining < accounting.reservedUnits) {
      return {
        domain,
        isCached: false,
        cost: accounting.reservedUnits,
        poolName: "sites",
        configured: true,
        enabled: true,
        canFetch: false,
        remainingQuota: limits.sitesRemaining,
        reason: "QUOTA_EXHAUSTED",
        message: `Mangools site lookups quota exhausted (${limits.sitesRemaining} remaining < ${accounting.reservedUnits} needed).`,
      };
    }

    const confirmationToken = await issueMangoolsConfirmationToken({
      organizationId: context.organizationId,
      projectId: input.projectId,
      operationType: "site_lookup",
      requestHash: buildSiteProfilerRequestHash(domain),
      estimatedCost: accounting.reservedUnits,
    });

    return {
      domain,
      isCached: false,
      cost: accounting.reservedUnits,
      planClass: accounting.planClass,
      poolName: "sites",
      configured: true,
      enabled: true,
      canFetch: true,
      remainingQuota: limits.sitesRemaining,
      confirmationToken,
      reason: "READY",
    };
  }

  /**
   * Fetch SiteProfiler domain overview on demand.
   * Requires BOTH `confirmedByUser: true` and valid single-use `confirmationToken`.
   * Free supplements run sequentially afterwards (rate-limit compliant) and are
   * cached independently; prerequisite failures only mark them skipped/failed.
   */
  static async fetchDomainOverview(
    input: {
      projectId: string;
      domain: string;
      confirmedByUser?: boolean;
      confirmationToken?: string;
    },
    context: { organizationId: string },
  ): Promise<SiteProfilerOverviewResult> {
    const domain = input.domain.trim().toLowerCase();

    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: input.projectId,
    });

    const scopeIds = buildSiteProfilerScopeIds(
      config,
      input.projectId,
      context,
    );

    const cached = await MangoolsCacheService.getSiteProfilerResult({
      domain,
      ...scopeIds,
    });

    if (cached.data && !cached.isStale) {
      await recordMangoolsCacheHitEvent({
        organizationId: context.organizationId,
        accountHash: scopeIds.accountFingerprint,
        projectId: input.projectId,
        operationType: "site_lookup",
        summary: `Cache read for SiteProfiler "${domain}" (0 lookups consumed)`,
      });
      return cached.data;
    }

    if (!input.confirmedByUser) {
      if (cached.data && cached.isStale) {
        await recordMangoolsCacheHitEvent({
          organizationId: context.organizationId,
          accountHash: scopeIds.accountFingerprint,
          projectId: input.projectId,
          operationType: "site_lookup",
          summary: `Stale cache read for SiteProfiler "${domain}" (0 lookups consumed)`,
        });
        return cached.data;
      }
      throw new AppError(
        "VALIDATION_ERROR",
        "Explicit user confirmation is required before spending a Mangools SiteProfiler lookup credit.",
      );
    }

    if (!config.configured || !config.apiKey) {
      throw new AppError(
        "AUTH_CONFIG_MISSING",
        "Mangools API key is not configured.",
      );
    }

    if (!config.enabled || !config.featureFlags.siteProfilerDomainOverview) {
      throw new AppError(
        "FORBIDDEN",
        !config.enabled
          ? "Mangools provider is disabled. Please enable it in Settings."
          : "SiteProfiler Domain Overview is disabled. Please enable it in Settings.",
      );
    }

    try {
      await verifyAndConsumeMangoolsConfirmationToken({
        token: input.confirmationToken,
        organizationId: context.organizationId,
        projectId: input.projectId,
        operationType: "site_lookup",
        requestHash: buildSiteProfilerRequestHash(domain),
      });
    } catch (err) {
      throw new AppError(
        "VALIDATION_ERROR",
        err instanceof Error
          ? err.message
          : "Confirmation token verification failed.",
      );
    }

    const client = new MangoolsClient({ apiKey: config.apiKey });
    const cacheKey = buildSiteProfilerCacheKey({ domain, ...scopeIds });

    return deduplicateMangoolsRequest(cacheKey, async () => {
      const { result: overview, accounting } = await runBillableMangoolsLookup({
        organizationId: context.organizationId,
        projectId: input.projectId,
        accountHash: scopeIds.accountFingerprint,
        client,
        operationType: "site_lookup",
        creditSettings: config.creditSettings,
        requestFingerprint: cacheKey,
        summary: `SiteProfiler overview "${domain}"`,
        execute: () => client.getSiteProfilerOverview({ domain }),
      });

      const { statuses, parsedBySupplement } =
        await runSiteProfilerSupplementPass({
          overview,
          requestedDomain: domain,
          scopeIds,
          client,
          allowFetch: true,
          ttlSeconds: config.creditSettings.cacheTtlSeconds,
        });
      const merged = mergeSupplementsIntoOverview(
        overview,
        parsedBySupplement,
        statuses,
      );

      await MangoolsCacheService.saveSiteProfilerResult(merged, {
        ...scopeIds,
        ttlSeconds: config.creditSettings.cacheTtlSeconds,
        actualCreditsSpent: accounting.actualUnits ?? accounting.expectedUnits,
      });

      return merged;
    });
  }

  /**
   * Fetch free SiteProfiler supplements for a CACHED overview.
   * Strict prerequisites: cached qualifying overview (<=24h), same canonical
   * domain, same account fingerprint (via scoped cache keys). NEVER performs a
   * billable `/siteprofiler/overview` and NEVER falls back to billable calls.
   */
  static async fetchSupplements(
    input: {
      projectId: string;
      domain: string;
      supplements?: SiteProfilerSupplementKey[];
    },
    context: { organizationId: string },
  ): Promise<MangoolsSiteProfilerSupplementsResult> {
    const domain = input.domain.trim().toLowerCase();

    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: input.projectId,
    });

    const scopeIds = buildSiteProfilerScopeIds(
      config,
      input.projectId,
      context,
    );
    const keys = input.supplements?.length
      ? SITEPROFILER_SUPPLEMENT_KEYS.filter((k) =>
          input.supplements?.includes(k),
        )
      : [...SITEPROFILER_SUPPLEMENT_KEYS];

    const cached = await MangoolsCacheService.getSiteProfilerResult({
      domain,
      ...scopeIds,
    });

    const skipAll = (
      reason: string,
    ): MangoolsSiteProfilerSupplementsResult => ({
      domain,
      overviewFetchedAt: cached.data?.fetchedAt ?? null,
      eligible: false,
      reason,
      supplements: keys.map((key) => skippedSupplement(key, reason)),
      overview: cached.data,
    });

    if (!cached.data) {
      return skipAll("NO_CACHED_OVERVIEW");
    }
    if (cached.isStale) {
      return skipAll("OVERVIEW_STALE");
    }
    if (!isOverviewWithinSupplementWindow(cached.data)) {
      return skipAll("OVERVIEW_TOO_OLD");
    }
    if (
      normalizeCanonicalMangoolsDomain(cached.data.domain) !==
      normalizeCanonicalMangoolsDomain(domain)
    ) {
      return skipAll("DOMAIN_MISMATCH");
    }
    if (!config.configured || !config.apiKey) {
      return skipAll("NOT_CONFIGURED");
    }
    if (!config.enabled || !config.featureFlags.siteProfilerDomainOverview) {
      return skipAll("FEATURE_DISABLED");
    }

    const client = new MangoolsClient({ apiKey: config.apiKey });
    const { statuses, parsedBySupplement } =
      await runSiteProfilerSupplementPass({
        overview: cached.data,
        requestedDomain: domain,
        scopeIds,
        client,
        allowFetch: true,
        ttlSeconds: config.creditSettings.cacheTtlSeconds,
        requestedSupplements: keys,
      });

    const merged = mergeSupplementsIntoOverview(
      cached.data,
      parsedBySupplement,
      statuses,
    );

    if (statuses.some((s) => s.state === "executed")) {
      await MangoolsCacheService.saveSiteProfilerResult(merged, {
        ...scopeIds,
        ttlSeconds: config.creditSettings.cacheTtlSeconds,
        actualCreditsSpent: 0,
      });
    }

    return {
      domain,
      overviewFetchedAt: cached.data.fetchedAt,
      eligible: true,
      reason: null,
      supplements: statuses,
      overview: merged,
    };
  }
}
