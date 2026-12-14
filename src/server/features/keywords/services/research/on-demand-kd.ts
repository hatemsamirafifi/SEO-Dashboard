/* eslint-disable eslint/max-lines */
import { AppError } from "@/server/lib/errors";
import {
  buildAccountHashFromKey,
  buildMangoolsCacheKey,
  computeMangoolsRequestHash,
  deduplicateMangoolsRequest,
  estimateMangoolsOperationBilling,
  getOrganizationMangoolsSpendAsync,
  issueMangoolsConfirmationToken,
  MANGOOLS_LOOKUP_COST,
  recordMangoolsCacheHitEvent,
  resolvePoolLimitsFromSettings,
  runBillableMangoolsLookup,
  verifyAndConsumeMangoolsConfirmationToken,
  type MangoolsBillingAccounting,
  type MangoolsPlanClass,
} from "@/server/lib/mangools/credits";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { MangoolsClient } from "@/server/lib/mangools/client";
import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import type {
  MangoolsChargeSource,
  MangoolsKdCalculationResult,
  MangoolsPlatform,
} from "@/server/lib/mangools/types";
import {
  MangoolsQuotaError,
  sanitizeMangoolsLog,
} from "@/server/lib/mangools/errors";
import { resolveMangoolsMarket } from "@/server/lib/mangools/markets";

export type OnDemandKdStatusCheckResult = {
  keyword: string;
  isCached: boolean;
  cachedResult?: MangoolsKdCalculationResult | null;
  stale?: boolean;
  cost: number;
  poolName: "serps";
  chargeSource?: MangoolsChargeSource;
  planClass?: MangoolsPlanClass;
  configured: boolean;
  enabled: boolean;
  canCalculate: boolean;
  remainingLookups?: number;
  welcomeRemaining?: number;
  dailyPoolRemaining?: number;
  confirmationToken?: string | null;
  reason?:
    | "CACHED"
    | "READY"
    | "NOT_CONFIGURED"
    | "DISABLED"
    | "QUOTA_EXHAUSTED"
    | "INVALID_CREDENTIALS"
    | "BILLING_UNVERIFIED"
    | "UNSUPPORTED_MARKET";
  message?: string;
};

export type CalculateOnDemandKdInput = {
  projectId: string;
  keyword: string;
  locationCode: number;
  languageCode?: string;
  platform?: MangoolsPlatform;
  confirmedByUser?: boolean;
  confirmationToken?: string;
};

function buildKdRequestHash(input: {
  keyword: string;
  locationCode: number;
  languageCode: string;
  platform: MangoolsPlatform;
}): string {
  return computeMangoolsRequestHash({
    keyword: input.keyword.trim().normalize("NFC").toLowerCase(),
    locationCode: input.locationCode,
    languageCode: input.languageCode.trim().toLowerCase(),
    platform: input.platform,
  });
}

/**
 * Pre-flight status check before KD calculation.
 * Never makes a billable call.
 */
export async function checkOnDemandKdStatus(
  input: {
    projectId: string;
    keyword: string;
    locationCode: number;
    languageCode?: string;
    platform?: MangoolsPlatform;
  },
  context: { organizationId: string },
): Promise<OnDemandKdStatusCheckResult> {
  const keyword = input.keyword.trim();
  const languageCode = (input.languageCode ?? "ar").trim().toLowerCase();
  const platform = input.platform ?? "desktop";

  try {
    resolveMangoolsMarket(input.locationCode, languageCode);
  } catch (marketErr) {
    return {
      keyword,
      isCached: false,
      cost: 0,
      poolName: "serps",
      configured: false,
      enabled: false,
      canCalculate: false,
      reason: "UNSUPPORTED_MARKET",
      message:
        marketErr instanceof Error ? marketErr.message : "Unsupported market.",
    };
  }

  const config = await resolveEffectiveMangoolsConfig({
    organizationId: context.organizationId,
    projectId: input.projectId,
  });

  const accountFingerprint = config.apiKey
    ? buildAccountHashFromKey(config.apiKey)
    : "unconfigured";

  const scope = {
    organizationId: context.organizationId,
    projectId: input.projectId,
    accountFingerprint,
  };

  // 1. Check scoped local cache first (0 consumption)
  const cached = await MangoolsCacheService.getKdResult({
    keyword,
    locationCode: input.locationCode,
    languageCode,
    platform,
    ...scope,
  });

  if (cached.data && !cached.isStale) {
    return {
      keyword,
      isCached: true,
      cachedResult: { ...cached.data, fromCache: true, stale: false },
      stale: false,
      cost: 0,
      poolName: "serps",
      chargeSource: "cache",
      configured: config.configured,
      enabled: config.enabled && config.featureFlags.kdCalculation,
      canCalculate: true,
      reason: "CACHED",
    };
  }

  if (cached.data && cached.isStale) {
    // Still issue a refresh token if enabled/configured in case user explicitly requests fresh recalculation
    let refreshToken: string | null = null;
    if (
      config.configured &&
      config.apiKey &&
      config.enabled &&
      config.featureFlags.kdCalculation
    ) {
      refreshToken = await issueMangoolsConfirmationToken({
        organizationId: context.organizationId,
        projectId: input.projectId,
        operationType: "serp_lookup",
        requestHash: buildKdRequestHash({
          keyword,
          locationCode: input.locationCode,
          languageCode,
          platform,
        }),
        estimatedCost: MANGOOLS_LOOKUP_COST,
      });
    }

    return {
      keyword,
      isCached: true,
      cachedResult: { ...cached.data, fromCache: true, stale: true },
      stale: true,
      cost: 0,
      poolName: "serps",
      chargeSource: "cache",
      configured: config.configured,
      enabled: config.enabled && config.featureFlags.kdCalculation,
      canCalculate: true,
      confirmationToken: refreshToken,
      reason: "CACHED",
      message: "Cached result available (stale).",
    };
  }

  // 2. Configuration & independent feature flag check
  if (!config.configured || !config.apiKey) {
    return {
      keyword,
      isCached: false,
      cost: MANGOOLS_LOOKUP_COST,
      poolName: "serps",
      configured: false,
      enabled: false,
      canCalculate: false,
      reason: "NOT_CONFIGURED",
      message: "Mangools API key is not configured for this organization.",
    };
  }

  if (!config.enabled || !config.featureFlags.kdCalculation) {
    return {
      keyword,
      isCached: false,
      cost: MANGOOLS_LOOKUP_COST,
      poolName: "serps",
      configured: true,
      enabled: false,
      canCalculate: false,
      reason: "DISABLED",
      message: !config.enabled
        ? "Mangools provider is currently disabled in settings."
        : "On-demand KD calculation is currently disabled in Mangools settings.",
    };
  }

  // 3. Check local organization SERP pool budget first before calling provider
  const spend = await getOrganizationMangoolsSpendAsync(context.organizationId);
  const limitsCfg = resolvePoolLimitsFromSettings(
    "serps",
    config.creditSettings,
  );
  const dailyUsed =
    spend.byPool.serps.dailySpent +
    spend.byPool.serps.dailyReserved +
    spend.byPool.serps.dailyUncertain;
  const monthlyUsed =
    spend.byPool.serps.monthlySpent +
    spend.byPool.serps.monthlyReserved +
    spend.byPool.serps.monthlyUncertain;
  // Lookup caps cover ONLY the lookup pools (serps/keywords/sites): LinkMiner
  // backlink-row units measure on an incompatible scale and must never block
  // or be counted against the combined lookup limit.
  const lookupDailyInUse =
    spend.byCategory.lookup.dailySpent +
    spend.byCategory.lookup.dailyReserved +
    spend.byCategory.lookup.dailyUncertain;
  const lookupMonthlyInUse =
    spend.byCategory.lookup.monthlySpent +
    spend.byCategory.lookup.monthlyReserved +
    spend.byCategory.lookup.monthlyUncertain;

  if (
    dailyUsed + MANGOOLS_LOOKUP_COST > limitsCfg.poolDailyLimit ||
    monthlyUsed + MANGOOLS_LOOKUP_COST > limitsCfg.poolMonthlyLimit ||
    lookupDailyInUse + MANGOOLS_LOOKUP_COST > limitsCfg.globalDailyLimit ||
    lookupMonthlyInUse + MANGOOLS_LOOKUP_COST > limitsCfg.globalMonthlyLimit
  ) {
    return {
      keyword,
      isCached: false,
      cost: MANGOOLS_LOOKUP_COST,
      poolName: "serps",
      configured: true,
      enabled: true,
      canCalculate: false,
      remainingLookups: 0,
      reason: "QUOTA_EXHAUSTED",
      message: "Organization daily or monthly SERP budget limit reached.",
    };
  }

  // 4. Verify credentials via non-billable authenticated endpoint + inspect limits
  const client = new MangoolsClient({ apiKey: config.apiKey });
  let limits;
  try {
    limits = await client.verifyAuthAndGetLimits();
  } catch (limitsErr) {
    return {
      keyword,
      isCached: false,
      cost: MANGOOLS_LOOKUP_COST,
      poolName: "serps",
      configured: true,
      enabled: true,
      canCalculate: false,
      reason: "INVALID_CREDENTIALS",
      message: `Failed to verify Mangools credentials/quota: ${limitsErr instanceof Error ? limitsErr.message : "Unknown error"}`,
    };
  }

  const serpsPool = limits.pools.serps;

  // 5. Account-aware billing policy: welcome lookups cost 1, daily lookups use
  // the account multiplier (fail closed when the plan cannot be verified).
  let accounting: MangoolsBillingAccounting;
  try {
    accounting = estimateMangoolsOperationBilling({
      limits,
      operationType: "serp_lookup",
    });
  } catch (billingErr) {
    if (
      billingErr instanceof MangoolsQuotaError &&
      billingErr.pool === "serps"
    ) {
      return {
        keyword,
        isCached: false,
        cost: 0,
        poolName: "serps",
        chargeSource:
          serpsPool.chargeSource === "welcome" ? "welcome" : "daily",
        configured: true,
        enabled: true,
        canCalculate: false,
        remainingLookups: serpsPool.remaining,
        welcomeRemaining: serpsPool.welcomeRemaining,
        dailyPoolRemaining: serpsPool.dailyRemaining,
        reason: "QUOTA_EXHAUSTED",
        message: sanitizeMangoolsLog(billingErr.message),
      };
    }
    return {
      keyword,
      isCached: false,
      cost: 0,
      poolName: "serps",
      configured: true,
      enabled: true,
      canCalculate: false,
      reason: "BILLING_UNVERIFIED",
      message: sanitizeMangoolsLog(
        billingErr instanceof Error
          ? billingErr.message
          : "Mangools billing policy could not be verified.",
      ),
    };
  }

  const confirmationToken = await issueMangoolsConfirmationToken({
    organizationId: context.organizationId,
    projectId: input.projectId,
    operationType: "serp_lookup",
    requestHash: buildKdRequestHash({
      keyword,
      locationCode: input.locationCode,
      languageCode,
      platform,
    }),
    estimatedCost: accounting.reservedUnits,
    chargeSource: accounting.chargeSource,
  });

  return {
    keyword,
    isCached: false,
    cost: accounting.reservedUnits,
    poolName: "serps",
    chargeSource: accounting.chargeSource,
    planClass: accounting.planClass,
    configured: true,
    enabled: true,
    canCalculate: true,
    remainingLookups: serpsPool.remaining,
    welcomeRemaining: serpsPool.welcomeRemaining,
    dailyPoolRemaining: serpsPool.dailyRemaining,
    confirmationToken,
    reason: "READY",
  };
}

/**
 * Execute an on-demand KD calculation for a single keyword.
 * Confirmation cannot be bypassed: requires BOTH `confirmedByUser: true`
 * and a valid single-use `confirmationToken` issued by `checkOnDemandKdStatus`.
 */
export async function calculateOnDemandKd(
  input: CalculateOnDemandKdInput,
  context: { organizationId: string },
): Promise<MangoolsKdCalculationResult> {
  const keyword = input.keyword.trim();
  const languageCode = (input.languageCode ?? "ar").trim().toLowerCase();
  const platform = input.platform ?? "desktop";

  resolveMangoolsMarket(input.locationCode, languageCode);

  const config = await resolveEffectiveMangoolsConfig({
    organizationId: context.organizationId,
    projectId: input.projectId,
  });

  const accountFingerprint = config.apiKey
    ? buildAccountHashFromKey(config.apiKey)
    : "unconfigured";

  const scope = {
    organizationId: context.organizationId,
    projectId: input.projectId,
    accountFingerprint,
  };

  // 1. Check scoped cache first
  const cached = await MangoolsCacheService.getKdResult({
    keyword,
    locationCode: input.locationCode,
    languageCode,
    platform,
    ...scope,
  });

  if (cached.data && !cached.isStale) {
    await recordMangoolsCacheHitEvent({
      organizationId: context.organizationId,
      accountHash: accountFingerprint,
      projectId: input.projectId,
      operationType: "serp_lookup",
      summary: `Cache read for KD "${keyword}" (0 credits consumed)`,
    });
    return {
      ...cached.data,
      competitorMetrics: config.featureFlags.serpCompetitors
        ? cached.data.competitorMetrics
        : [],
      fromCache: true,
      stale: false,
    };
  }

  // 2. Require explicit confirmation + valid server-issued confirmation token
  if (!input.confirmedByUser) {
    if (cached.data && cached.isStale) {
      await recordMangoolsCacheHitEvent({
        organizationId: context.organizationId,
        accountHash: accountFingerprint,
        projectId: input.projectId,
        operationType: "serp_lookup",
        summary: `Stale cache read for KD "${keyword}" (0 credits consumed)`,
      });
      return {
        ...cached.data,
        competitorMetrics: config.featureFlags.serpCompetitors
          ? cached.data.competitorMetrics
          : [],
        fromCache: true,
        stale: true,
      };
    }

    throw new AppError(
      "VALIDATION_ERROR",
      "User confirmation is required before spending a fresh Mangools SERP lookup credit.",
    );
  }

  // 3. Enforce master + feature flags before consuming token/credits
  if (!config.configured || !config.apiKey) {
    throw new AppError(
      "AUTH_CONFIG_MISSING",
      "Mangools API key is not configured for this organization.",
    );
  }

  if (!config.enabled || !config.featureFlags.kdCalculation) {
    throw new AppError(
      "FORBIDDEN",
      !config.enabled
        ? "Mangools provider is disabled. Please enable it in Settings."
        : "On-demand KD calculation is disabled in Mangools Settings.",
    );
  }

  const requestHash = buildKdRequestHash({
    keyword,
    locationCode: input.locationCode,
    languageCode,
    platform,
  });

  try {
    await verifyAndConsumeMangoolsConfirmationToken({
      token: input.confirmationToken,
      organizationId: context.organizationId,
      projectId: input.projectId,
      operationType: "serp_lookup",
      requestHash,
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
  const cacheKey = buildMangoolsCacheKey({
    keyword,
    locationCode: input.locationCode,
    languageCode,
    platform,
    ...scope,
  });

  return deduplicateMangoolsRequest(cacheKey, async () => {
    const requestTimestamp = new Date().toISOString();
    const { result: captured, accounting } = await runBillableMangoolsLookup({
      organizationId: context.organizationId,
      projectId: input.projectId,
      accountHash: accountFingerprint,
      client,
      operationType: "serp_lookup",
      creditSettings: config.creditSettings,
      requestFingerprint: cacheKey,
      summary: `SERP KD lookup "${keyword}" (${input.locationCode}/${platform})`,
      execute: async () => {
        if (typeof client.getSerpDifficultyWithEvidence === "function") {
          return client.getSerpDifficultyWithEvidence({
            keyword,
            locationCode: input.locationCode,
            languageCode,
            platform,
          });
        }
        return {
          result: await client.getSerpDifficulty({
            keyword,
            locationCode: input.locationCode,
            languageCode,
            platform,
          }),
          rawResponse: null,
        };
      },
    });

    const rawResult = captured.result;
    const savedResult = await MangoolsCacheService.saveKdResultWithEvidence({
      normalizedResult: rawResult,
      rawResponse: captured.rawResponse,
      requestTimestamp,
      cacheTtlSeconds: config.creditSettings.cacheTtlSeconds,
      actualCreditsSpent: accounting.actualUnits ?? accounting.expectedUnits,
      ...scope,
    });

    return config.featureFlags.serpCompetitors
      ? savedResult
      : { ...savedResult, competitorMetrics: [] };
  });
}
