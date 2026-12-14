import { buildAccountHashFromKey } from "@/server/lib/mangools/credits";
import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";
import { listCachedSerperAutocompleteForProject } from "./serper-discovery";
import {
  extractCachedSerpFeaturesForSeed,
  type CachedPeopleAlsoAskItem,
  type CachedRelatedSearchItem,
  type SerpFeatureExtractionStatus,
} from "./serper-serp-features";
import {
  classifyProjectKeywordRelevance,
  loadProjectRelevanceContext,
  type ProjectRelevanceCategory,
} from "./project-relevance";
import { loadSelectiveEnrichedMap } from "./selective-enrichment-store";
import { mergeStoredGoogleAdsPlannerMetricsIntoMap } from "./unified-discovery-google-ads";
import { mergeIndependentGoogleAdsPlannerMetricsIntoMap } from "./google-ads-planner/hydration";
import {
  canonicalKeywordKey,
  hydrateSeedAndMissingKd,
  mergeMangoolsCachedDomainsIntoMap,
  mergeSeedRowsIntoMap,
  mergeSerperAndSerpFeaturesIntoMap,
} from "./unified-discovery-sources";
import type {
  KeywordGoogleAdsPlannerMetrics,
  KeywordResearchRow,
} from "@/types/keywords";

export type UnifiedCoverageStats = {
  totalUnique: number;
  relevantCount: number;
  withSearchVolume: number;
  withKd: number;
  withCpc: number;
  withProjectRank: number;
  byProjectCategory: Record<ProjectRelevanceCategory, number>;
};

export type UnifiedSeedEvidence = {
  keyword: string;
  foundInCache: boolean;
  keywordDifficulty: number | null;
  searchVolume: number | null;
  cpc: number | null;
  kdSource: string | null;
  kdUpdatedAt: string | null;
  kdStale: boolean;
  serpCompetitorsCount: number;
  discoveryModes: string[];
};

export type UnifiedKeywordItem = KeywordResearchRow & {
  canonicalKey: string;
  locationCode: number;
  languageCode: string;
  discoveryModes: string[];
  relevanceCategory:
    | "directly_relevant"
    | "broader_related"
    | "competitor_opportunity"
    | "low_confidence";
  projectRelevanceCategory: ProjectRelevanceCategory;
  relevanceExplanation: string;
  relevanceOverridden: boolean;
  matchedSignals: string[];
  mismatchSignals: string[];
  isSeedKeyword?: boolean;
  competitorBestPosition: number | null;
  projectPosition: number | null;
  metricSources: {
    searchVolume: string | null;
    keywordDifficulty: string | null;
    cpc: string | null;
  };
  /** First-party Google Ads Keyword Planner metrics read from stored
   *  (google_ads_planner_*) observations. Kept separate from the organic
   *  fields: an advertising estimate never overwrites or masquerades as an
   *  organic provider's value. */
  googleAdsMetrics: KeywordGoogleAdsPlannerMetrics | null;
};

export type UnifiedCachedDiscoveryResult = {
  items: UnifiedKeywordItem[];
  coverage: UnifiedCoverageStats;
  seedEvidence: UnifiedSeedEvidence | null;
  relatedSearches: CachedRelatedSearchItem[];
  peopleAlsoAsk: CachedPeopleAlsoAskItem[];
  serpFeaturesMeta: {
    hasCachedSerp: boolean;
    sourceProvider: string | null;
    observedAt: string | null;
    relatedSearchesStatus: SerpFeatureExtractionStatus;
    peopleAlsoAskStatus: SerpFeatureExtractionStatus;
    featureFlags: {
      relatedSearchesDiscovery: boolean;
      peopleAlsoAskDiscovery: boolean;
    };
  };
  creditsConsumed: 0;
};

async function resolveMangoolsScope(organizationId: string, projectId: string) {
  let accountFingerprint = "unconfigured";
  try {
    const mConfig = await resolveEffectiveMangoolsConfig({
      organizationId,
      projectId,
    });
    if (mConfig.apiKey) {
      accountFingerprint = buildAccountHashFromKey(mConfig.apiKey);
    }
  } catch {
    // best-effort cache scope resolution
  }
  return { organizationId, projectId, accountFingerprint };
}

function emptyCategoryCounts(): Record<ProjectRelevanceCategory, number> {
  return {
    direct_commercial: 0,
    transactional: 0,
    informational: 0,
    broader_topical: 0,
    low_relevance: 0,
    unknown: 0,
  };
}

/**
 * Cache-only Unified Keyword Discovery, Standalone Seed Hydration,
 * Cached SERP Discovery Extraction, and Project-Aware Relevance Intelligence.
 * Consumes 0 credits and NEVER triggers external HTTP requests.
 *
 * `includeStoredGoogleAdsPlanner` (default true) hydrates first-party Keyword
 * Planner metrics from the stored google_ads_planner_* observations of the
 * project's connected Ads account. The read is database-only — it never
 * causes a live Google request or token exchange regardless of the flag.
 */
export async function assembleUnifiedCachedKeywords(
  input: {
    projectId: string;
    seedKeyword?: string;
    locationCode: number;
    languageCode: string;
    competitorDomains?: string[];
    targetDomain?: string;
    seedRows?: KeywordResearchRow[];
    includeStoredGoogleAdsPlanner?: boolean;
  },
  context: { organizationId: string },
): Promise<UnifiedCachedDiscoveryResult> {
  const seed = normalizeSerperQuery(input.seedKeyword ?? "");
  const lang = input.languageCode.trim().toLowerCase();
  const map = new Map<string, UnifiedKeywordItem>();

  mergeSeedRowsIntoMap(map, input.seedRows ?? [], input.locationCode, lang);

  const [
    serperSnapshots,
    serpFeatures,
    relevanceContext,
    mScope,
    selectiveEnriched,
  ] = await Promise.all([
    listCachedSerperAutocompleteForProject({
      organizationId: context.organizationId,
      projectId: input.projectId,
    }),
    extractCachedSerpFeaturesForSeed({
      organizationId: context.organizationId,
      projectId: input.projectId,
      keyword: seed,
      locationCode: input.locationCode,
      languageCode: lang,
    }),
    loadProjectRelevanceContext({
      projectId: input.projectId,
      organizationId: context.organizationId,
    }),
    resolveMangoolsScope(context.organizationId, input.projectId),
    loadSelectiveEnrichedMap({
      organizationId: context.organizationId,
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode: lang,
    }),
  ]);

  mergeSerperAndSerpFeaturesIntoMap(
    map,
    serperSnapshots,
    serpFeatures,
    input.locationCode,
    lang,
  );

  await mergeMangoolsCachedDomainsIntoMap(map, {
    competitorDomains: input.competitorDomains ?? [],
    targetDomain: input.targetDomain,
    locationCode: input.locationCode,
    lang,
    mScope,
  });

  const seedEvidence = await hydrateSeedAndMissingKd(map, {
    seed,
    locationCode: input.locationCode,
    lang,
    mScope,
    selectiveEnriched,
  });

  // Optional first-party planner annotation (stored rows only, 0 network).
  // It runs AFTER the organic providers so an organic metric always wins its
  // field; the Ads estimate only backfills genuinely missing search volumes.
  if (input.includeStoredGoogleAdsPlanner !== false) {
    await mergeStoredGoogleAdsPlannerMetricsIntoMap(map, {
      organizationId: context.organizationId,
      projectId: input.projectId,
      locationCode: input.locationCode,
      lang,
    });
    // SHARED org-level Keyword Planner observations (independent R2 cache
    // only): 0 external calls, 0 OAuth calls, no google_ads_connections read.
    await mergeIndependentGoogleAdsPlannerMetricsIntoMap(map, {
      organizationId: context.organizationId,
      locationCode: input.locationCode,
      lang,
    });
  }

  const items = [...map.values()];
  const byProjectCategory = emptyCategoryCounts();
  for (const item of items) {
    if (seed && item.canonicalKey === canonicalKeywordKey(seed)) {
      item.isSeedKeyword = true;
    }
    const hasCompetitorSource = item.discoveryModes.some(
      (m) => m === "competitor" || m === "gap",
    );
    const pr = classifyProjectKeywordRelevance({
      keyword: item.keyword,
      seedKeyword: seed,
      languageCode: lang,
      hasCompetitorSource,
      context: relevanceContext,
    });
    item.relevanceCategory = pr.legacyCategory;
    item.projectRelevanceCategory = pr.category;
    item.relevanceExplanation = pr.explanation;
    item.relevanceOverridden = pr.overridden;
    item.matchedSignals = pr.matchedSignals;
    item.mismatchSignals = pr.mismatchSignals;
    item.matchType = pr.matchType;
    item.relevanceScore = pr.relevanceScore;
    item.relevanceTier = pr.relevanceTier;
    item.isWeaklyRelated = pr.relevanceTier === "low";
    if (
      (!item.intent || item.intent === "unknown") &&
      pr.intent !== "unknown"
    ) {
      item.intent = pr.intent;
    }
    byProjectCategory[pr.category] += 1;
  }

  if (seedEvidence?.foundInCache) {
    const seedItem = map.get(canonicalKeywordKey(seed));
    if (seedItem) seedEvidence.discoveryModes = [...seedItem.discoveryModes];
  }

  const sortedItems = items.toSorted((a, b) => {
    if (a.isSeedKeyword !== b.isSeedKeyword) return a.isSeedKeyword ? -1 : 1;
    const scoreDiff = (b.relevanceScore ?? 0) - (a.relevanceScore ?? 0);
    if (scoreDiff !== 0) return scoreDiff;
    return (b.searchVolume ?? -1) - (a.searchVolume ?? -1);
  });

  return {
    items: sortedItems,
    coverage: {
      totalUnique: sortedItems.length,
      relevantCount: sortedItems.filter(
        (i) => i.relevanceCategory === "directly_relevant",
      ).length,
      withSearchVolume: sortedItems.filter((i) => i.searchVolume !== null)
        .length,
      withKd: sortedItems.filter((i) => i.keywordDifficulty !== null).length,
      withCpc: sortedItems.filter((i) => i.cpc !== null).length,
      withProjectRank: sortedItems.filter((i) => i.projectPosition !== null)
        .length,
      byProjectCategory,
    },
    seedEvidence,
    relatedSearches: serpFeatures.relatedSearches,
    peopleAlsoAsk: serpFeatures.peopleAlsoAsk,
    serpFeaturesMeta: {
      hasCachedSerp: serpFeatures.hasCachedSerp,
      sourceProvider: serpFeatures.sourceProvider,
      observedAt: serpFeatures.observedAt,
      relatedSearchesStatus: serpFeatures.relatedSearchesStatus,
      peopleAlsoAskStatus: serpFeatures.peopleAlsoAskStatus,
      featureFlags: serpFeatures.featureFlags,
    },
    creditsConsumed: 0,
  };
}
