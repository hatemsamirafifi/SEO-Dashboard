/* eslint-disable eslint/max-lines */
/* eslint-disable @typescript-eslint/no-extraneous-class */
import { AppError } from "@/server/lib/errors";
import { MangoolsClient } from "@/server/lib/mangools/client";
import {
  buildAccountHashFromKey,
  buildLinkMinerCacheKey,
  computeMangoolsRequestHash,
  deduplicateMangoolsRequest,
  estimateMangoolsOperationBilling,
  getOrganizationMangoolsSpendAsync,
  issueMangoolsConfirmationToken,
  MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
  MANGOOLS_LINKMINER_WORST_CASE_UNVERIFIED_UNITS,
  recordMangoolsCacheHitEvent,
  resolvePoolLimitsFromSettings,
  runBillableMangoolsLookup,
  verifyAndConsumeMangoolsConfirmationToken,
  type MangoolsBillingAccounting,
  type MangoolsPlanClass,
} from "@/server/lib/mangools/credits";
import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import type { LinkMinerOverviewResult } from "@/server/lib/mangools/types";
import {
  MangoolsQuotaError,
  sanitizeMangoolsLog,
} from "@/server/lib/mangools/errors";

export type LinkMinerStatusCheckResult = {
  target: string;
  isCached: boolean;
  cachedResult?: LinkMinerOverviewResult | null;
  stale?: boolean;
  cost: number;
  planClass?: MangoolsPlanClass;
  displayRowsLimit: number;
  poolName: "links";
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

export type FetchLinkMinerBacklinksInput = {
  projectId: string;
  target: string;
  scope?: "domain" | "url";
  limit?: number;
  filter?: "all" | "dofollow" | "nofollow" | "new" | "lost";
  confirmedByUser?: boolean;
  confirmationToken?: string;
};

function buildLinkMinerRequestHash(input: {
  target: string;
  scope: "domain" | "url";
  limit: number;
  filter: string;
}): string {
  return computeMangoolsRequestHash({
    target: input.target.trim().toLowerCase(),
    scope: input.scope,
    limit: input.limit,
    filter: input.filter,
  });
}

function countDistinctDomains(
  links: LinkMinerOverviewResult["links"],
): number | null {
  if (!links.length) return null;
  const set = new Set<string>();
  for (const l of links) {
    try {
      const host = new URL(l.urlFrom).hostname
        .replace(/^www\./, "")
        .toLowerCase();
      if (host) set.add(host);
    } catch {
      // ignore malformed URLs
    }
  }
  return set.size;
}

/**
 * Normalizes missing LinkMiner referring-domain/IP counts (including legacy
 * cached payloads that stored `0` when the endpoint omitted them) and reuses
 * cached SiteProfiler domain-level counts (read-only, zero provider calls).
 */
async function enrichLinkMinerResultWithCachedSiteProfiler(
  result: LinkMinerOverviewResult,
  scopeIds: {
    organizationId: string;
    projectId?: string;
    accountFingerprint?: string;
  },
): Promise<LinkMinerOverviewResult> {
  const hasBacklinks = result.totalBacklinks > 0 || result.links.length > 0;
  const referringDomains =
    result.referringDomains === 0 && hasBacklinks
      ? null
      : result.referringDomains;
  const referringIps =
    result.referringIps === 0 && hasBacklinks ? null : result.referringIps;
  const returnedPageDistinctDomains =
    result.returnedPageDistinctDomains ?? countDistinctDomains(result.links);

  let siteProfilerFallback = result.siteProfilerFallback ?? null;
  if (
    (referringDomains === null || referringIps === null) &&
    !siteProfilerFallback
  ) {
    try {
      const sp = await MangoolsCacheService.getSiteProfilerResult({
        domain: result.target,
        organizationId: scopeIds.organizationId,
        projectId: scopeIds.projectId,
        accountFingerprint: scopeIds.accountFingerprint,
      });
      if (
        sp.data &&
        (sp.data.referringDomainsCount !== null ||
          sp.data.referringIpsCount !== null)
      ) {
        siteProfilerFallback = {
          referringDomains: sp.data.referringDomainsCount,
          referringIps: sp.data.referringIpsCount,
          source: "siteprofiler_cache",
          fetchedAt: sp.data.fetchedAt,
        };
      }
    } catch {
      // Cache lookup failure must never break LinkMiner display
    }
  }

  return {
    ...result,
    referringDomains,
    referringIps,
    returnedPageDistinctDomains,
    siteProfilerFallback,
  };
}

export class MangoolsLinkMinerService {
  /**
   * Pre-flight check before fetching LinkMiner backlinks.
   * Uses the account-aware worst-case page cost (backlink rows bill at the
   * account multiplier — live evidence 2026-11: 136 raw rows deducted 272
   * links units on a trial account): `500 rows * 2x = 1000` units before the
   * limits snapshot is classified, and `500` units only for explicitly
   * verified 1x reduced-billing entitlements. `displayRowsLimit` stays a
   * separate UI display-slicing cap and NEVER affects billing.
   */
  static async checkStatus(
    input: {
      projectId: string;
      target: string;
      scope?: "domain" | "url";
      limit?: number;
      filter?: "all" | "dofollow" | "nofollow" | "new" | "lost";
    },
    context: { organizationId: string },
  ): Promise<LinkMinerStatusCheckResult> {
    const target = input.target.trim().toLowerCase();
    const targetScope = input.scope ?? "domain";
    const filter = input.filter ?? "all";

    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: input.projectId,
    });

    const maxRows = config.creditSettings.maxBacklinkRowsPerRequest ?? 50;
    const displayRowsLimit = Math.max(
      1,
      Math.min(
        input.limit ?? maxRows,
        maxRows,
        MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
      ),
    );
    // Budget/token/cost use the account-aware worst-case units: GET
    // /v3/linkminer/links has NO server-side row-limit parameter and can
    // return up to 500 rows per page, EACH billed at the account multiplier
    // (1000 units on free/free+/trial/!upgradedAccount accounts). Before the
    // limits snapshot classifies the plan, the conservative unverified worst
    // case (500 * 2x = 1000) is reported. `displayRowsLimit` remains a UI
    // display-slicing cap only.
    const unverifiedWorstCaseCost =
      MANGOOLS_LINKMINER_WORST_CASE_UNVERIFIED_UNITS;

    const accountFingerprint = config.apiKey
      ? buildAccountHashFromKey(config.apiKey)
      : "unconfigured";

    const scopeIds = {
      organizationId: context.organizationId,
      projectId: input.projectId,
      accountFingerprint,
    };

    const cached = await MangoolsCacheService.getLinkMinerResult({
      target,
      scope: targetScope,
      limit: displayRowsLimit,
      filter,
      ...scopeIds,
    });

    if (cached.data && !cached.isStale) {
      const enriched = await enrichLinkMinerResultWithCachedSiteProfiler(
        cached.data,
        scopeIds,
      );
      return {
        target,
        isCached: true,
        cachedResult: enriched,
        stale: false,
        cost: 0,
        displayRowsLimit,
        poolName: "links",
        configured: config.configured,
        enabled: config.enabled && config.featureFlags.linkMinerBacklinks,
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
        config.featureFlags.linkMinerBacklinks
      ) {
        refreshToken = await issueMangoolsConfirmationToken({
          organizationId: context.organizationId,
          projectId: input.projectId,
          operationType: "backlink_rows",
          requestHash: buildLinkMinerRequestHash({
            target,
            scope: targetScope,
            limit: displayRowsLimit,
            filter,
          }),
          // Account multiplier is not classified yet: conservative unverified
          // worst case (500 rows * 2x = 1000 units).
          estimatedCost: unverifiedWorstCaseCost,
        });
      }

      const enriched = await enrichLinkMinerResultWithCachedSiteProfiler(
        cached.data,
        scopeIds,
      );

      return {
        target,
        isCached: true,
        cachedResult: enriched,
        stale: true,
        cost: 0,
        displayRowsLimit,
        poolName: "links",
        configured: config.configured,
        enabled: config.enabled && config.featureFlags.linkMinerBacklinks,
        canFetch: true,
        confirmationToken: refreshToken,
        reason: "CACHED",
        message: "Cached result available (stale).",
      };
    }

    if (!config.configured || !config.apiKey) {
      return {
        target,
        isCached: false,
        cost: unverifiedWorstCaseCost,
        displayRowsLimit,
        poolName: "links",
        configured: false,
        enabled: false,
        canFetch: false,
        reason: "NOT_CONFIGURED",
        message: "Mangools API key is not configured.",
      };
    }

    if (!config.enabled || !config.featureFlags.linkMinerBacklinks) {
      return {
        target,
        isCached: false,
        cost: unverifiedWorstCaseCost,
        displayRowsLimit,
        poolName: "links",
        configured: true,
        enabled: false,
        canFetch: false,
        reason: "DISABLED",
        message: !config.enabled
          ? "Mangools provider is currently disabled in settings."
          : "LinkMiner Backlinks feature is currently disabled in Mangools settings.",
      };
    }

    const spend = await getOrganizationMangoolsSpendAsync(
      context.organizationId,
    );
    const poolLimits = resolvePoolLimitsFromSettings(
      "links",
      config.creditSettings,
    );
    const dailyUsed =
      spend.byPool.links.dailySpent +
      spend.byPool.links.dailyReserved +
      spend.byPool.links.dailyUncertain;
    const monthlyUsed =
      spend.byPool.links.monthlySpent +
      spend.byPool.links.monthlyReserved +
      spend.byPool.links.monthlyUncertain;

    // Pre-snapshot local budget check against the conservative unverified
    // worst case (1000 units): any account bills at most 500 rows * 2x. No
    // provider call happens while the independent backlink budget clearly
    // cannot fit one worst-case page.
    if (
      dailyUsed + unverifiedWorstCaseCost > poolLimits.poolDailyLimit ||
      monthlyUsed + unverifiedWorstCaseCost > poolLimits.poolMonthlyLimit
    ) {
      return {
        target,
        isCached: false,
        cost: unverifiedWorstCaseCost,
        displayRowsLimit,
        poolName: "links",
        configured: true,
        enabled: true,
        canFetch: false,
        remainingQuota: Math.max(0, poolLimits.poolDailyLimit - dailyUsed),
        reason: "QUOTA_EXHAUSTED",
        message: `Local daily/monthly backlink rows budget reached (${dailyUsed}/${poolLimits.poolDailyLimit} row units today; unverified worst-case page cost: ${unverifiedWorstCaseCost}).`,
      };
    }

    const client = new MangoolsClient({ apiKey: config.apiKey });
    let limits;
    try {
      limits = await client.verifyAuthAndGetLimits();
    } catch (err) {
      return {
        target,
        isCached: false,
        cost: unverifiedWorstCaseCost,
        displayRowsLimit,
        poolName: "links",
        configured: true,
        enabled: true,
        canFetch: false,
        reason: "INVALID_CREDENTIALS",
        message: `Failed to verify quota: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    // Account-aware row-based billing: backlink rows bill at the ACCOUNT
    // rowMultiplier (live evidence 2026-11: 136 raw returned rows deducted
    // 272 units from the links pool on a trial account = 2x rows), so the
    // worst-case reservation is 500 * rowMultiplier (1000 units under the
    // conservative 2x default; 500 units ONLY with an explicitly verified
    // reduced-billing entitlement). The upstream /linkminer/links endpoint
    // has no server-side row-limit parameter and can return up to 500 rows
    // regardless of displayRowsLimit; `requestedLinkRows` /
    // `maxBacklinkRowsPerRequest` stay display-slicing hints the billing
    // policy ignores.
    let accounting: MangoolsBillingAccounting;
    try {
      accounting = estimateMangoolsOperationBilling({
        limits,
        operationType: "backlink_rows",
        requestedLinkRows: displayRowsLimit,
        maxBacklinkRowsPerRequest: maxRows,
      });
    } catch (billingErr) {
      if (
        billingErr instanceof MangoolsQuotaError &&
        billingErr.pool === "links"
      ) {
        return {
          target,
          isCached: false,
          cost: 0,
          displayRowsLimit,
          poolName: "links",
          configured: true,
          enabled: true,
          canFetch: false,
          remainingQuota: limits.linksRemaining,
          reason: "QUOTA_EXHAUSTED",
          message: sanitizeMangoolsLog(billingErr.message),
        };
      }
      return {
        target,
        isCached: false,
        cost: 0,
        displayRowsLimit,
        poolName: "links",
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

    if (limits.linksRemaining < accounting.reservedUnits) {
      return {
        target,
        isCached: false,
        cost: accounting.reservedUnits,
        displayRowsLimit,
        poolName: "links",
        configured: true,
        enabled: true,
        canFetch: false,
        remainingQuota: limits.linksRemaining,
        reason: "QUOTA_EXHAUSTED",
        message: `Mangools links quota insufficient for the worst-case page cost (${limits.linksRemaining} < ${accounting.reservedUnits} row units; ${MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST} rows x ${accounting.dailyLookupMultiplier}x account multiplier).`,
      };
    }

    const confirmationToken = await issueMangoolsConfirmationToken({
      organizationId: context.organizationId,
      projectId: input.projectId,
      operationType: "backlink_rows",
      requestHash: buildLinkMinerRequestHash({
        target,
        scope: targetScope,
        limit: displayRowsLimit,
        filter,
      }),
      // Account-aware worst-case page cost (e.g. 1000 under 2x).
      estimatedCost: accounting.reservedUnits,
    });

    return {
      target,
      isCached: false,
      cost: accounting.reservedUnits,
      planClass: accounting.planClass,
      displayRowsLimit,
      poolName: "links",
      configured: true,
      enabled: true,
      canFetch: true,
      remainingQuota: limits.linksRemaining,
      confirmationToken,
      reason: "READY",
    };
  }

  /**
   * Explicit user-triggered fetch of LinkMiner backlinks.
   * Requires BOTH `confirmedByUser: true` and single-use `confirmationToken`.
   */
  static async fetchBacklinks(
    input: FetchLinkMinerBacklinksInput,
    context: { organizationId: string },
  ): Promise<LinkMinerOverviewResult> {
    const target = input.target.trim().toLowerCase();
    const targetScope = input.scope ?? "domain";
    const filter = input.filter ?? "all";

    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: input.projectId,
    });

    const maxRows = config.creditSettings.maxBacklinkRowsPerRequest ?? 50;
    const displayRowsLimit = Math.max(
      1,
      Math.min(
        input.limit ?? maxRows,
        maxRows,
        MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
      ),
    );

    const accountFingerprint = config.apiKey
      ? buildAccountHashFromKey(config.apiKey)
      : "unconfigured";

    const scopeIds = {
      organizationId: context.organizationId,
      projectId: input.projectId,
      accountFingerprint,
    };

    const cached = await MangoolsCacheService.getLinkMinerResult({
      target,
      scope: targetScope,
      limit: displayRowsLimit,
      filter,
      ...scopeIds,
    });

    if (cached.data && !cached.isStale) {
      await recordMangoolsCacheHitEvent({
        organizationId: context.organizationId,
        accountHash: accountFingerprint,
        projectId: input.projectId,
        operationType: "backlink_rows",
        summary: `Cache read for LinkMiner "${target}" (0 rows consumed)`,
      });
      return cached.data;
    }

    if (!input.confirmedByUser) {
      if (cached.data && cached.isStale) {
        await recordMangoolsCacheHitEvent({
          organizationId: context.organizationId,
          accountHash: accountFingerprint,
          projectId: input.projectId,
          operationType: "backlink_rows",
          summary: `Stale cache read for LinkMiner "${target}" (0 rows consumed)`,
        });
        return cached.data;
      }
      throw new AppError(
        "VALIDATION_ERROR",
        "Explicit user confirmation is required before fetching LinkMiner backlinks rows.",
      );
    }

    if (!config.configured || !config.apiKey) {
      throw new AppError(
        "AUTH_CONFIG_MISSING",
        "Mangools API key is not configured.",
      );
    }

    if (!config.enabled || !config.featureFlags.linkMinerBacklinks) {
      throw new AppError(
        "FORBIDDEN",
        !config.enabled
          ? "Mangools provider is disabled. Please enable it in Settings."
          : "LinkMiner Backlinks is disabled. Please enable it in Settings.",
      );
    }

    const requestHash = buildLinkMinerRequestHash({
      target,
      scope: targetScope,
      limit: displayRowsLimit,
      filter,
    });

    try {
      await verifyAndConsumeMangoolsConfirmationToken({
        token: input.confirmationToken,
        organizationId: context.organizationId,
        projectId: input.projectId,
        operationType: "backlink_rows",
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
    const cacheKey = buildLinkMinerCacheKey({
      target,
      scope: targetScope,
      page: 0,
      limit: displayRowsLimit,
      filter,
      ...scopeIds,
    });

    return deduplicateMangoolsRequest(cacheKey, async () => {
      const { result, accounting } = await runBillableMangoolsLookup({
        organizationId: context.organizationId,
        projectId: input.projectId,
        accountHash: accountFingerprint,
        client,
        operationType: "backlink_rows",
        // Always reserve the account-aware worst-case page: /linkminer/links
        // cannot limit rows server-side, so the reservation is
        // `500 rows * accountMultiplier` (1000 units on 2x accounts) whether
        // or not a smaller displayRowsLimit slice is returned to the UI.
        requestedLinkRows: MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
        creditSettings: config.creditSettings,
        requestFingerprint: cacheKey,
        summary: `LinkMiner "${target}" (${displayRowsLimit} requested rows)`,
        execute: () =>
          client.getLinkMinerLinks({
            target,
            scope: targetScope,
            page: 0,
            limit: displayRowsLimit,
            filter: input.filter,
          }),
      });

      const actualSpentRows = Math.min(
        result.rawReturnedRows ?? result.links.length,
        accounting.reservedUnits,
      );

      await MangoolsCacheService.saveLinkMinerResult(result, {
        ...scopeIds,
        ttlSeconds: config.creditSettings.cacheTtlSeconds,
        actualCreditsSpent: accounting.actualUnits ?? actualSpentRows,
      });

      // Also store under exact display/filter cache key
      const exactKey = buildLinkMinerCacheKey({
        target,
        scope: targetScope,
        limit: displayRowsLimit,
        filter,
        ...scopeIds,
      });
      if (
        exactKey !==
        buildLinkMinerCacheKey({ target, scope: targetScope, ...scopeIds })
      ) {
        const { setCached } = await import("@/server/lib/r2-cache");
        await setCached(
          exactKey,
          { ...result, fromCache: true },
          config.creditSettings.cacheTtlSeconds,
        );
      }

      const enriched = await enrichLinkMinerResultWithCachedSiteProfiler(
        result,
        scopeIds,
      );
      return enriched;
    });
  }
}
