import { z } from "zod";
import type { BillingCustomerContext } from "@/server/billing/subscription";
import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import type { SerpLiveItem } from "@/server/lib/dataforseo";
import {
  normalizeRawSerpItemsForCompetition,
  resolveDirectProviderKd,
  type ResolvedDirectKdContract,
} from "@/server/lib/keyword-difficulty";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { buildAccountHashFromKey } from "@/server/lib/mangools/credits";
import type { MangoolsPlatform } from "@/server/lib/mangools/types";
import { SeoCacheService } from "@/server/lib/seo-data/cache-service";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";
import { isMangoolsMarketSupported } from "@/shared/mangools-markets";
import {
  buildCachedCompetitionKdGovernance,
  type CachedCompetitionKdGovernance,
} from "./cached-competition-governance";

const looseSerpArraySchema = z.array(z.record(z.string(), z.unknown()));

export type CachedCompetitionResult = {
  found: boolean;
  creditsConsumed: 0;
  calibrationStatus: "calibration_blocked";
  resolution: ResolvedDirectKdContract;
  kdGovernance?: CachedCompetitionKdGovernance;
  message: string;
};

/**
 * Strictly cache-only KD + SERP Competition Assessment resolver.
 * Never calls Mangools `/kwfinder/serps`, `/limits`, Serper, or DataForSEO APIs.
 */
export async function analyzeCachedKeywordCompetition(
  input: {
    projectId: string;
    keyword: string;
    locationCode: number;
    languageCode?: string;
    platform?: MangoolsPlatform;
  },
  context: { organizationId: string },
): Promise<CachedCompetitionResult> {
  const keyword = input.keyword.trim();
  const languageCode = (input.languageCode ?? "ar").trim().toLowerCase();
  const platform: MangoolsPlatform = input.platform ?? "desktop";

  // 1. Check cached Mangools SERP/KD first (local settings read only -> 0 API calls)
  let accountFingerprint = "unconfigured";
  let serpCompetitorsEnabled = false;
  try {
    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: input.projectId,
    });
    if (config.apiKey) {
      accountFingerprint = buildAccountHashFromKey(config.apiKey);
      serpCompetitorsEnabled = config.featureFlags.serpCompetitors;
    }
  } catch {
    // Fallback cleanly to unconfigured cache scope
  }

  let mangoolsCached: Awaited<
    ReturnType<typeof MangoolsCacheService.getKdResult>
  > | null = null;
  if (isMangoolsMarketSupported(input.locationCode, languageCode)) {
    try {
      const res = await MangoolsCacheService.getKdResult({
        keyword,
        locationCode: input.locationCode,
        languageCode,
        platform,
        organizationId: context.organizationId,
        projectId: input.projectId,
        accountFingerprint,
      });
      if (res.data) {
        mangoolsCached = res;
      }
    } catch {
      // Fall through to cached Serper/DataForSEO SERPs
    }
  }

  if (mangoolsCached?.data) {
    const gated = serpCompetitorsEnabled
      ? mangoolsCached.data
      : { ...mangoolsCached.data, competitorMetrics: [] };
    const resolution = resolveDirectProviderKd({
      keyword,
      locationCode: input.locationCode,
      languageCode,
      device: platform,
      mangoolsResult: gated,
    });
    return {
      found: true,
      creditsConsumed: 0,
      calibrationStatus: "calibration_blocked",
      resolution,
      message:
        resolution.kdMode === "direct_provider"
          ? `Direct provider KD (${resolution.keywordDifficulty}/100) and cache-only SERP competition resolved with 0 external calls.`
          : "Cached Mangools SERP inspected for competition assessment (numeric KD unavailable; 0 external calls).",
    };
  }

  // 2. Check cached Serper / Historical DataForSEO SERP from R2 (0 API calls)
  const normalizedQuery = normalizeSerperQuery(keyword);
  const billingCustomer: BillingCustomerContext = {
    organizationId: context.organizationId,
    projectId: input.projectId,
    userId: "cache-only",
    userEmail: "cache-only@internal.invalid",
  };

  let cachedRawSerp: SerpLiveItem[] | null = null;
  if (normalizedQuery) {
    for (const excludeDataforseo of [true, false]) {
      try {
        const hit = await SeoCacheService.get<
          z.infer<typeof looseSerpArraySchema>
        >(
          {
            dataType: "serp",
            keyword: normalizedQuery,
            locationCode: input.locationCode,
            languageCode,
            excludeDataforseo,
            billingCustomer,
          },
          looseSerpArraySchema,
        );
        if (hit && hit.data.length > 0) {
          cachedRawSerp = hit.data as unknown as SerpLiveItem[];
          break;
        }
      } catch {
        // Ignore cache read error and check next scope
      }
    }
  }

  if (cachedRawSerp && cachedRawSerp.length > 0) {
    const normalizedSerp = normalizeRawSerpItemsForCompetition({
      keyword,
      items: cachedRawSerp,
      locationCode: input.locationCode,
      languageCode,
      device: platform,
    });
    const resolution = resolveDirectProviderKd({
      keyword,
      locationCode: input.locationCode,
      languageCode,
      device: platform,
      cachedSerp: normalizedSerp,
    });
    return {
      found: true,
      creditsConsumed: 0,
      calibrationStatus: "calibration_blocked",
      resolution,
      kdGovernance: buildCachedCompetitionKdGovernance({
        resolution,
        serpFound: true,
      }),
      message: `Cache-only SERP competition analyzed from ${normalizedSerp.provider} cache (0 external calls; link-level KD unavailable without link metrics).`,
    };
  }

  const unavailableResolution = resolveDirectProviderKd({
    keyword,
    locationCode: input.locationCode,
    languageCode,
    device: platform,
  });

  return {
    found: false,
    creditsConsumed: 0,
    calibrationStatus: "calibration_blocked",
    resolution: unavailableResolution,
    kdGovernance: buildCachedCompetitionKdGovernance({
      resolution: unavailableResolution,
      serpFound: false,
    }),
    message:
      "No compatible cached SERP snapshot exists for this keyword, market, language, and device.",
  };
}
