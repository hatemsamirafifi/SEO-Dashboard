/* eslint-disable eslint/max-lines */
/* eslint-disable @typescript-eslint/no-extraneous-class */
import { db } from "@/db";
import {
  rankTrackingConfigs,
  rankTrackingKeywords,
  savedKeywords,
} from "@/db/schema";
import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { MangoolsClient } from "@/server/lib/mangools/client";
import {
  buildAccountHashFromKey,
  buildCompetitorKeywordsCacheKey,
  buildKeywordGapCacheKey,
  computeMangoolsRequestHash,
  deduplicateMangoolsRequest,
  estimateMangoolsOperationBilling,
  getOrganizationMangoolsSpendAsync,
  issueMangoolsConfirmationToken,
  MANGOOLS_KEYWORD_COST,
  recordMangoolsCacheHitEvent,
  resolvePoolLimitsFromSettings,
  runBillableMangoolsLookup,
  verifyAndConsumeMangoolsConfirmationToken,
  type MangoolsBillingAccounting,
} from "@/server/lib/mangools/credits";
import { getProjectDomain } from "@/server/lib/seo-data/competitor-snapshot-repository";
import type {
  MangoolsCompetitorKeywordsResult,
  MangoolsKeywordGapItem,
  MangoolsKeywordGapResult,
} from "@/server/lib/mangools/types";
import { eq } from "drizzle-orm";

export type ProjectContext = {
  organizationId: string;
  projectId: string;
  [key: string]: unknown;
};

export interface EnrichedKeywordGapItem extends MangoolsKeywordGapItem {
  alreadySaved: boolean;
  inRankTracking: boolean;
  priority: "high" | "medium" | "low";
  difficultyStatus: "known" | "unknown";
  missingDifficultyReason: string | null;
}

/**
 * Classify keyword gap priority strictly from verified metrics without substituting
 * missing or invalid KD values (e.g., never treat null KD as 50).
 */
export function classifyKeywordGapOpportunity(kw: MangoolsKeywordGapItem): {
  priority: "high" | "medium" | "low";
  difficultyStatus: "known" | "unknown";
  missingDifficultyReason: string | null;
} {
  const compPositions = Object.values(kw.competitorPositions);
  const bestCompPos =
    compPositions.length > 0 ? Math.min(...compPositions) : 100;
  const volume = kw.searchVolume ?? 0;

  const rawKd = kw.keywordDifficulty;
  const hasValidKnownKd =
    typeof rawKd === "number" &&
    Number.isFinite(rawKd) &&
    rawKd >= 0 &&
    rawKd <= 100;

  if (!hasValidKnownKd) {
    const missingDifficultyReason =
      rawKd === null || rawKd === undefined
        ? "Keyword difficulty unavailable from provider"
        : `Invalid provider keyword difficulty (${String(rawKd)})`;
    // Opportunity relevance (competitor ranking + demand) may mark medium, never high without known low/medium KD.
    const priority = bestCompPos <= 20 && volume > 0 ? "medium" : "low";
    return {
      priority,
      difficultyStatus: "unknown",
      missingDifficultyReason,
    };
  }

  if (
    kw.targetPosition === null &&
    bestCompPos <= 10 &&
    volume >= 100 &&
    rawKd <= 45
  ) {
    return {
      priority: "high",
      difficultyStatus: "known",
      missingDifficultyReason: null,
    };
  }
  if (bestCompPos <= 20 && volume > 0) {
    return {
      priority: "medium",
      difficultyStatus: "known",
      missingDifficultyReason: null,
    };
  }
  return {
    priority: "low",
    difficultyStatus: "known",
    missingDifficultyReason: null,
  };
}

export interface EnrichedKeywordGapResult extends Omit<
  MangoolsKeywordGapResult,
  "keywords"
> {
  keywords: EnrichedKeywordGapItem[];
}

export interface EnrichedCompetitorKeywordsResult extends MangoolsCompetitorKeywordsResult {
  keywords: Array<
    MangoolsCompetitorKeywordsResult["keywords"][number] & {
      alreadySaved: boolean;
      inRankTracking: boolean;
    }
  >;
}

function buildGapRequestHash(input: {
  targetDomain: string;
  competitorDomains: string[];
  locationCode: number;
  languageCode: string;
}): string {
  return computeMangoolsRequestHash({
    targetDomain: input.targetDomain.trim().toLowerCase(),
    competitorDomains: [...input.competitorDomains]
      .map((d) => d.trim().toLowerCase())
      .toSorted(),
    locationCode: input.locationCode,
    languageCode: input.languageCode.trim().toLowerCase(),
  });
}

function buildCompKwRequestHash(input: {
  domain: string;
  locationCode: number;
  languageCode: string;
}): string {
  return computeMangoolsRequestHash({
    domain: input.domain.trim().toLowerCase(),
    locationCode: input.locationCode,
    languageCode: input.languageCode.trim().toLowerCase(),
  });
}

export class MangoolsCompetitorResearchService {
  /**
   * Preflight status check before running Keyword Gap Analysis.
   */
  static async checkStatus(
    input: {
      projectId: string;
      targetDomain?: string;
      competitorDomains: string[];
      locationId?: number;
      languageId?: number;
    },
    context: { organizationId: string; projectId: string },
  ) {
    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: context.projectId,
    });
    const featureEnabled =
      Boolean(config.enabled) && Boolean(config.featureFlags.keywordGap);

    const targetDomain = (
      input.targetDomain ||
      (await getProjectDomain(context.projectId)) ||
      ""
    )
      .trim()
      .toLowerCase();
    const maxComps = config.creditSettings.maxCompetitorsKeywordGap ?? 5;
    // Billing is computed per UNIQUE competitor domain (duplicates are not
    // distinct competitor-keyword lookups).
    const competitorDomains = [
      ...new Set(
        (input.competitorDomains || [])
          .map((d) => d.trim().toLowerCase())
          .filter((d) => d && d !== targetDomain),
      ),
    ].slice(0, maxComps);

    const locationCode = input.locationId ?? 2818;
    const languageCode = "ar";
    const accountFingerprint = config.apiKey
      ? buildAccountHashFromKey(config.apiKey)
      : "unconfigured";
    const scopeIds = {
      organizationId: context.organizationId,
      projectId: context.projectId,
      accountFingerprint,
    };

    const cached =
      targetDomain && competitorDomains.length > 0
        ? await MangoolsCacheService.getKeywordGapResult({
            targetDomain,
            competitorDomains,
            locationCode,
            languageCode,
            ...scopeIds,
          })
        : { data: null, isStale: false };

    // Logical floor: 1 lookup per unique competitor (account multiplier is
    // applied by the policy once limits are verified below).
    let estimatedCredits = Math.max(1, competitorDomains.length);
    const spend = await getOrganizationMangoolsSpendAsync(
      context.organizationId,
    );
    const poolLimits = resolvePoolLimitsFromSettings(
      "keywords",
      config.creditSettings,
    );
    const localDailyUsed =
      spend.byPool.keywords.dailySpent +
      spend.byPool.keywords.dailyReserved +
      spend.byPool.keywords.dailyUncertain;
    const localMonthlyUsed =
      spend.byPool.keywords.monthlySpent +
      spend.byPool.keywords.monthlyReserved +
      spend.byPool.keywords.monthlyUncertain;
    const localRemaining = Math.max(
      0,
      Math.min(
        poolLimits.poolDailyLimit - localDailyUsed,
        poolLimits.poolMonthlyLimit - localMonthlyUsed,
      ),
    );

    let upstreamRemaining = localRemaining;
    let authenticated = Boolean(config.configured && config.apiKey);

    if (!cached.data && config.configured && config.apiKey && featureEnabled) {
      try {
        const client = new MangoolsClient({ apiKey: config.apiKey });
        const limits = await client.verifyAuthAndGetLimits();
        authenticated = limits.authenticated;
        upstreamRemaining = Math.min(localRemaining, limits.keywordsRemaining);
        // Account-aware mixed-batch estimate (welcome 1x -> daily multiplier).
        try {
          const accounting: MangoolsBillingAccounting =
            estimateMangoolsOperationBilling({
              limits,
              operationType: "keyword_lookup",
              uniqueCompetitorCount: competitorDomains.length,
            });
          estimatedCredits = accounting.reservedUnits;
        } catch {
          // Fall back to the unique-competitor logical floor for display only;
          // the reserved run re-verifies the policy before billing.
        }
      } catch {
        authenticated = false;
        upstreamRemaining = 0;
      }
    }

    const remainingCredits = cached.data
      ? upstreamRemaining
      : Math.min(localRemaining, upstreamRemaining);
    const hasSufficientCredits =
      Boolean(cached.data) ||
      (authenticated && remainingCredits >= estimatedCredits);

    let confirmationToken: string | null = null;
    if (
      !cached.data &&
      targetDomain &&
      competitorDomains.length > 0 &&
      config.configured &&
      config.apiKey &&
      featureEnabled &&
      hasSufficientCredits
    ) {
      confirmationToken = await issueMangoolsConfirmationToken({
        organizationId: context.organizationId,
        projectId: context.projectId,
        operationType: "keyword_lookup",
        requestHash: buildGapRequestHash({
          targetDomain,
          competitorDomains,
          locationCode,
          languageCode,
        }),
        estimatedCost: estimatedCredits,
      });
    }

    return {
      configured: Boolean(config.configured && config.apiKey),
      enabled: Boolean(config.enabled),
      featureEnabled,
      estimatedCredits: cached.data ? 0 : estimatedCredits,
      remainingCredits,
      hasSufficientCredits,
      cachedAvailable: Boolean(cached.data),
      isStale: cached.isStale,
      targetDomain,
      maxCompetitorsAllowed: maxComps,
      confirmationToken,
    };
  }

  /**
   * Run Keyword Gap Analysis across target and configured max competitors (1..5).
   * Requires `confirmedByUser: true` + single-use `confirmationToken`.
   */
  static async fetchGapAnalysis(
    input: {
      projectId: string;
      targetDomain?: string;
      competitorDomains: string[];
      locationId?: number;
      languageId?: number;
      confirmedByUser?: boolean;
      confirmationToken?: string;
    },
    context: { organizationId: string; projectId: string },
  ): Promise<{
    ok: boolean;
    data?: EnrichedKeywordGapResult;
    confirmationRequired?: boolean;
    estimatedCredits?: number;
    error?: string;
    isFromCache?: boolean;
    isStale?: boolean;
  }> {
    const rawTarget =
      input.targetDomain || (await getProjectDomain(context.projectId));
    const targetDomain = rawTarget?.trim().toLowerCase() ?? "";
    if (!targetDomain) {
      return { ok: false, error: "TARGET_DOMAIN_REQUIRED" };
    }

    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: context.projectId,
    });
    const maxComps = config.creditSettings.maxCompetitorsKeywordGap ?? 5;

    const cleanedComps = (input.competitorDomains || [])
      .map((d) => d.trim().toLowerCase())
      .filter((d) => d && d !== targetDomain);

    if (cleanedComps.length > maxComps) {
      return {
        ok: false,
        error: `Exceeds configured maximum competitors (${cleanedComps.length}/${maxComps}).`,
      };
    }

    const competitorDomains = [
      ...new Set(
        cleanedComps
          .map((d) => d.trim().toLowerCase())
          .filter((d) => d !== targetDomain),
      ),
    ].slice(0, maxComps);
    if (competitorDomains.length === 0) {
      return { ok: false, error: "COMPETITOR_DOMAINS_REQUIRED" };
    }

    const locationCode = input.locationId ?? 2818;
    const languageCode = "ar";
    const accountFingerprint = config.apiKey
      ? buildAccountHashFromKey(config.apiKey)
      : "unconfigured";
    const scopeIds = {
      organizationId: context.organizationId,
      projectId: context.projectId,
      accountFingerprint,
    };

    // 1. Check scoped cache first (0 consumption)
    const cached = await MangoolsCacheService.getKeywordGapResult({
      targetDomain,
      competitorDomains,
      locationCode,
      languageCode,
      ...scopeIds,
    });

    if (cached.data && !cached.isStale) {
      await recordMangoolsCacheHitEvent({
        organizationId: context.organizationId,
        accountHash: accountFingerprint,
        projectId: context.projectId,
        operationType: "keyword_lookup",
        summary: `Cache read for Keyword Gap "${targetDomain}" (0 lookups consumed)`,
      });
      const enriched = await this.enrichGapResult(
        context.projectId,
        cached.data,
      );
      return {
        ok: true,
        data: enriched,
        isFromCache: true,
        isStale: false,
      };
    }

    const estimatedCredits = competitorDomains.length;
    if (!input.confirmedByUser) {
      if (cached.data && cached.isStale) {
        const enriched = await this.enrichGapResult(
          context.projectId,
          cached.data,
        );
        return {
          ok: true,
          data: enriched,
          isFromCache: true,
          isStale: true,
        };
      }
      return {
        ok: false,
        confirmationRequired: true,
        estimatedCredits,
      };
    }

    if (!config.enabled || !config.featureFlags.keywordGap) {
      return { ok: false, error: "MANGOOLS_KEYWORD_GAP_DISABLED" };
    }

    if (!config.configured || !config.apiKey) {
      return { ok: false, error: "MISSING_API_CREDENTIALS" };
    }

    try {
      await verifyAndConsumeMangoolsConfirmationToken({
        token: input.confirmationToken,
        organizationId: context.organizationId,
        projectId: context.projectId,
        operationType: "keyword_lookup",
        requestHash: buildGapRequestHash({
          targetDomain,
          competitorDomains,
          locationCode,
          languageCode,
        }),
      });
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "CONFIRMATION_TOKEN_REQUIRED_OR_INVALID",
      };
    }

    const client = new MangoolsClient({ apiKey: config.apiKey });
    const cacheKey = buildKeywordGapCacheKey({
      targetDomain,
      competitorDomains,
      locationCode,
      languageCode,
      ...scopeIds,
    });

    return deduplicateMangoolsRequest(cacheKey, async () => {
      try {
        const { result: rawResult, accounting } =
          await runBillableMangoolsLookup({
            organizationId: context.organizationId,
            projectId: context.projectId,
            accountHash: accountFingerprint,
            client,
            operationType: "keyword_lookup",
            uniqueCompetitorCount: competitorDomains.length,
            creditSettings: config.creditSettings,
            requestFingerprint: cacheKey,
            summary: `Keyword Gap "${targetDomain}" vs [${competitorDomains.join(", ")}]`,
            execute: () =>
              client.getGapAnalysis({
                targetDomain,
                competitorDomains,
                locationCode,
                languageCode,
              }),
          });

        await MangoolsCacheService.saveKeywordGapResult(rawResult, {
          ...scopeIds,
          ttlSeconds: config.creditSettings.cacheTtlSeconds,
          actualCreditsSpent:
            accounting.actualUnits ?? accounting.expectedUnits,
        });

        const enriched = await this.enrichGapResult(
          context.projectId,
          rawResult,
        );
        return {
          ok: true,
          data: enriched,
          isFromCache: false,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    });
  }

  /**
   * Preflight status check before fetching Competitor Keywords (1 keyword lookup).
   */
  static async checkCompetitorKeywordsStatus(
    input: {
      projectId: string;
      domain: string;
      locationId?: number;
      languageId?: number;
    },
    context: { organizationId: string; projectId: string },
  ) {
    const domain = input.domain.trim().toLowerCase();
    const locationCode = input.locationId ?? 2818;
    const languageCode = "ar";

    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: context.projectId,
    });

    const featureEnabled =
      Boolean(config.enabled) &&
      Boolean(config.featureFlags.competitorKeywords);
    const accountFingerprint = config.apiKey
      ? buildAccountHashFromKey(config.apiKey)
      : "unconfigured";
    const scopeIds = {
      organizationId: context.organizationId,
      projectId: context.projectId,
      accountFingerprint,
    };

    const cached = domain
      ? await MangoolsCacheService.getCompetitorKeywordsResult({
          domain,
          locationCode,
          languageCode,
          ...scopeIds,
        })
      : { data: null, isStale: false };

    const spend = await getOrganizationMangoolsSpendAsync(
      context.organizationId,
    );
    const poolLimits = resolvePoolLimitsFromSettings(
      "keywords",
      config.creditSettings,
    );
    const localDailyUsed =
      spend.byPool.keywords.dailySpent +
      spend.byPool.keywords.dailyReserved +
      spend.byPool.keywords.dailyUncertain;
    const localMonthlyUsed =
      spend.byPool.keywords.monthlySpent +
      spend.byPool.keywords.monthlyReserved +
      spend.byPool.keywords.monthlyUncertain;
    const localRemaining = Math.max(
      0,
      Math.min(
        poolLimits.poolDailyLimit - localDailyUsed,
        poolLimits.poolMonthlyLimit - localMonthlyUsed,
      ),
    );

    let upstreamRemaining = localRemaining;
    let authenticated = Boolean(config.configured && config.apiKey);
    // Account-aware single keyword lookup cost (welcome 1x / daily multiplier),
    // falling back to the welcome-unit floor when limits cannot be verified.
    let estimatedKeywordCost = MANGOOLS_KEYWORD_COST;

    if (!cached.data && config.configured && config.apiKey && featureEnabled) {
      try {
        const client = new MangoolsClient({ apiKey: config.apiKey });
        const limits = await client.verifyAuthAndGetLimits();
        authenticated = limits.authenticated;
        upstreamRemaining = Math.min(localRemaining, limits.keywordsRemaining);
        try {
          const accounting: MangoolsBillingAccounting =
            estimateMangoolsOperationBilling({
              limits,
              operationType: "keyword_lookup",
            });
          estimatedKeywordCost = accounting.reservedUnits;
        } catch {
          // Reserved run re-verifies the billing policy; keep the floor estimate.
        }
      } catch {
        authenticated = false;
        upstreamRemaining = 0;
      }
    }

    const remainingCredits = cached.data
      ? upstreamRemaining
      : Math.min(localRemaining, upstreamRemaining);
    const hasSufficientCredits =
      Boolean(cached.data) ||
      (authenticated && remainingCredits >= estimatedKeywordCost);

    let confirmationToken: string | null = null;
    if (
      !cached.data &&
      domain &&
      config.configured &&
      config.apiKey &&
      featureEnabled &&
      hasSufficientCredits
    ) {
      confirmationToken = await issueMangoolsConfirmationToken({
        organizationId: context.organizationId,
        projectId: context.projectId,
        operationType: "keyword_lookup",
        requestHash: buildCompKwRequestHash({
          domain,
          locationCode,
          languageCode,
        }),
        estimatedCost: estimatedKeywordCost,
      });
    }

    return {
      configured: Boolean(config.configured && config.apiKey),
      enabled: Boolean(config.enabled),
      featureEnabled,
      estimatedCredits: cached.data ? 0 : estimatedKeywordCost,
      remainingCredits,
      hasSufficientCredits,
      cachedAvailable: Boolean(cached.data),
      isStale: cached.isStale,
      domain,
      confirmationToken,
    };
  }

  /**
   * Discover organic ranking keywords for a competitor domain.
   * Requires `confirmedByUser: true` + valid single-use `confirmationToken`.
   */
  static async fetchCompetitorKeywords(
    input: {
      projectId: string;
      domain: string;
      locationId?: number;
      languageId?: number;
      confirmedByUser?: boolean;
      confirmationToken?: string;
    },
    context: { organizationId: string; projectId: string },
  ): Promise<{
    ok: boolean;
    data?: EnrichedCompetitorKeywordsResult;
    confirmationRequired?: boolean;
    estimatedCredits?: number;
    error?: string;
    isFromCache?: boolean;
    isStale?: boolean;
  }> {
    const domain = input.domain.trim().toLowerCase();
    if (!domain) {
      return { ok: false, error: "DOMAIN_REQUIRED" };
    }

    const locationCode = input.locationId ?? 2818;
    const languageCode = "ar";
    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: context.projectId,
    });

    const accountFingerprint = config.apiKey
      ? buildAccountHashFromKey(config.apiKey)
      : "unconfigured";
    const scopeIds = {
      organizationId: context.organizationId,
      projectId: context.projectId,
      accountFingerprint,
    };

    const cached = await MangoolsCacheService.getCompetitorKeywordsResult({
      domain,
      locationCode,
      languageCode,
      ...scopeIds,
    });

    if (cached.data && !cached.isStale) {
      await recordMangoolsCacheHitEvent({
        organizationId: context.organizationId,
        accountHash: accountFingerprint,
        projectId: context.projectId,
        operationType: "keyword_lookup",
        summary: `Cache read for Competitor Keywords "${domain}" (0 lookups consumed)`,
      });
      const enriched = await this.enrichCompetitorKeywords(
        context.projectId,
        cached.data,
      );
      return {
        ok: true,
        data: enriched,
        isFromCache: true,
        isStale: false,
      };
    }

    if (!input.confirmedByUser) {
      if (cached.data && cached.isStale) {
        const enriched = await this.enrichCompetitorKeywords(
          context.projectId,
          cached.data,
        );
        return {
          ok: true,
          data: enriched,
          isFromCache: true,
          isStale: true,
        };
      }
      return {
        ok: false,
        confirmationRequired: true,
        estimatedCredits: MANGOOLS_KEYWORD_COST,
      };
    }

    if (!config.enabled || !config.featureFlags.competitorKeywords) {
      return { ok: false, error: "MANGOOLS_COMPETITOR_KEYWORDS_DISABLED" };
    }

    if (!config.configured || !config.apiKey) {
      return { ok: false, error: "MISSING_API_CREDENTIALS" };
    }

    try {
      await verifyAndConsumeMangoolsConfirmationToken({
        token: input.confirmationToken,
        organizationId: context.organizationId,
        projectId: context.projectId,
        operationType: "keyword_lookup",
        requestHash: buildCompKwRequestHash({
          domain,
          locationCode,
          languageCode,
        }),
      });
    } catch (err) {
      return {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : "CONFIRMATION_TOKEN_REQUIRED_OR_INVALID",
      };
    }

    const client = new MangoolsClient({ apiKey: config.apiKey });
    const cacheKey = buildCompetitorKeywordsCacheKey({
      domain,
      locationCode,
      languageCode,
      ...scopeIds,
    });

    return deduplicateMangoolsRequest(cacheKey, async () => {
      try {
        const { result: rawResult, accounting } =
          await runBillableMangoolsLookup({
            organizationId: context.organizationId,
            projectId: context.projectId,
            accountHash: accountFingerprint,
            client,
            operationType: "keyword_lookup",
            creditSettings: config.creditSettings,
            requestFingerprint: cacheKey,
            summary: `Competitor Keywords "${domain}" (${locationCode})`,
            execute: () =>
              client.getCompetitorKeywords({
                domain,
                locationCode,
                languageCode,
              }),
          });

        await MangoolsCacheService.saveCompetitorKeywordsResult(rawResult, {
          ...scopeIds,
          ttlSeconds: config.creditSettings.cacheTtlSeconds,
          actualCreditsSpent:
            accounting.actualUnits ?? accounting.expectedUnits,
        });

        const enriched = await this.enrichCompetitorKeywords(
          context.projectId,
          rawResult,
        );
        return {
          ok: true,
          data: enriched,
          isFromCache: false,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    });
  }

  private static async enrichGapResult(
    projectId: string,
    result: MangoolsKeywordGapResult,
  ): Promise<EnrichedKeywordGapResult> {
    const { savedSet, trackedSet } =
      await this.getProjectKeywordSets(projectId);

    const enrichedKeywords: EnrichedKeywordGapItem[] = result.keywords.map(
      (kw) => {
        const lower = kw.keyword.trim().toLowerCase();
        const alreadySaved = savedSet.has(lower);
        const inRankTracking = trackedSet.has(lower);

        const classification = classifyKeywordGapOpportunity(kw);

        return {
          ...kw,
          alreadySaved,
          inRankTracking,
          priority: classification.priority,
          difficultyStatus: classification.difficultyStatus,
          missingDifficultyReason: classification.missingDifficultyReason,
        };
      },
    );

    return {
      ...result,
      keywords: enrichedKeywords,
    };
  }

  private static async enrichCompetitorKeywords(
    projectId: string,
    result: MangoolsCompetitorKeywordsResult,
  ): Promise<EnrichedCompetitorKeywordsResult> {
    const { savedSet, trackedSet } =
      await this.getProjectKeywordSets(projectId);

    const enriched = result.keywords.map((kw) => {
      const lower = kw.keyword.trim().toLowerCase();
      return {
        ...kw,
        alreadySaved: savedSet.has(lower),
        inRankTracking: trackedSet.has(lower),
      };
    });

    return {
      ...result,
      keywords: enriched,
    };
  }

  private static async getProjectKeywordSets(projectId: string) {
    const savedSet = new Set<string>();
    const trackedSet = new Set<string>();

    try {
      const savedRows = await db
        .select({ keyword: savedKeywords.keyword })
        .from(savedKeywords)
        .where(eq(savedKeywords.projectId, projectId));
      for (const r of savedRows) {
        if (r.keyword) savedSet.add(r.keyword.trim().toLowerCase());
      }

      const configs = await db
        .select({ id: rankTrackingConfigs.id })
        .from(rankTrackingConfigs)
        .where(eq(rankTrackingConfigs.projectId, projectId));

      for (const c of configs) {
        const trackedRows = await db
          .select({ keyword: rankTrackingKeywords.keyword })
          .from(rankTrackingKeywords)
          .where(eq(rankTrackingKeywords.configId, c.id));
        for (const r of trackedRows) {
          if (r.keyword) trackedSet.add(r.keyword.trim().toLowerCase());
        }
      }
    } catch {
      // ignore if rank tracking tables empty
    }

    return { savedSet, trackedSet };
  }
}
