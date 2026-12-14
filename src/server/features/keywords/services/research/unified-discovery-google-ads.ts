import {
  googleAdsMicrosToAmount,
  GOOGLE_ADS_DEFAULT_PLANNER_NETWORK,
} from "@/server/lib/googleAdsPlanner";
import { GOOGLE_ADS_PLANNER_CACHE_CONTRACT } from "@/server/lib/seo-data/providers/google-ads-planner-fallback";
import { GoogleAdsConnectionRepository } from "@/server/features/google-ads/repositories/GoogleAdsConnectionRepository";
import {
  GoogleAdsPlannerKeywordRepository,
  type GoogleAdsPlannerStoredGroup,
} from "@/server/features/google-ads/repositories/GoogleAdsPlannerKeywordRepository";
import type { KeywordGoogleAdsPlannerMetrics } from "@/types/keywords";
import type { UnifiedKeywordItem } from "./unified-discovery";
import { addKeywordAttribution } from "./unified-discovery-sources";

function plannerMetricsFromStored(
  stored: GoogleAdsPlannerStoredGroup,
  sharedEstimate: boolean,
): KeywordGoogleAdsPlannerMetrics {
  const record = stored.record;
  return {
    avgMonthlySearches: record.avgMonthlySearches,
    competition: record.competition,
    competitionIndex: record.competitionIndex,
    lowTopOfPageBid: googleAdsMicrosToAmount(record.lowTopOfPageBidMicros),
    highTopOfPageBid: googleAdsMicrosToAmount(record.highTopOfPageBidMicros),
    observedAt: stored.sourceFetchedAt,
    sharedEstimate,
    canonicalConcept: record.keyword,
    currencyCode: stored.currencyCode,
  };
}

/**
 * Hydrates stored first-party Google Ads Keyword Planner observations
 * (0 network requests, 0 credits) without overwriting existing organic
 * SE Ranking / Mangools metrics. Preserves close-variant `sharedEstimate`
 * attribution and numeric 0 vs null.
 */
export async function mergeStoredGoogleAdsPlannerMetricsIntoMap(
  map: Map<string, UnifiedKeywordItem>,
  input: {
    organizationId: string;
    projectId: string;
    locationCode: number;
    lang: string;
  },
): Promise<void> {
  if (map.size === 0) return;

  let connection;
  try {
    connection = await GoogleAdsConnectionRepository.getByProjectId(
      input.projectId,
      input.organizationId,
    );
  } catch {
    return;
  }
  if (!connection) return;

  const keywords = [...map.values()].map((item) => item.keyword);
  let matches;
  try {
    matches = await GoogleAdsPlannerKeywordRepository.getKeywordGroupMatches(
      {
        projectId: input.projectId,
        customerId: connection.customerId,
        locationCode: input.locationCode,
        languageCode: input.lang,
        network: GOOGLE_ADS_DEFAULT_PLANNER_NETWORK,
        contractVersion: GOOGLE_ADS_PLANNER_CACHE_CONTRACT,
      },
      keywords,
    );
  } catch {
    return;
  }

  for (const item of map.values()) {
    const stored =
      matches.canonical.get(item.keyword) ??
      matches.canonical.get(item.canonicalKey);
    const isCanonical = stored !== undefined;
    const variantStored = isCanonical
      ? undefined
      : (matches.variants.get(item.keyword) ??
        matches.variants.get(item.canonicalKey));
    if (!isCanonical && !variantStored) continue;

    const group = isCanonical ? stored : variantStored;
    if (!group) continue;

    if (item.googleAdsMetrics === null) {
      item.googleAdsMetrics = plannerMetricsFromStored(group, !isCanonical);
    }
    const groupAvg = group.record.avgMonthlySearches;
    if (
      item.searchVolume === null &&
      typeof groupAvg === "number" &&
      groupAvg >= 0
    ) {
      item.searchVolume = groupAvg;
      item.metricSources.searchVolume = "google_ads_planner";
    }
    addKeywordAttribution(
      item,
      {
        source: "google_ads_planner",
        keyword: item.keyword,
        observedAt: group.sourceFetchedAt,
        cacheStatus: "stored",
        confidence: "provider_estimate",
      },
      "planner",
    );
  }
}
