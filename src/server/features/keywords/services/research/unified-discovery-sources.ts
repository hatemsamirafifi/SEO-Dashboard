import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";
import type {
  KeywordOpportunitySource,
  KeywordResearchAttribution,
  KeywordResearchRow,
} from "@/types/keywords";
import type { SerperAutocompleteResult } from "@/server/lib/serper/types";
import type { SelectiveCachedMetricEntry } from "./selective-enrichment-store";
import type { CachedSerpDiscoveryExtraction } from "./serper-serp-features";
import type {
  UnifiedKeywordItem,
  UnifiedSeedEvidence,
} from "./unified-discovery";

export function canonicalKeywordKey(keyword: string): string {
  return normalizeSerperQuery(keyword).toLowerCase();
}

export function addKeywordAttribution(
  item: UnifiedKeywordItem,
  attr: KeywordResearchAttribution,
  mode: string,
): void {
  const exists = (item.attribution ?? []).some(
    (a) => a.source === attr.source && a.observedAt === attr.observedAt,
  );
  if (!exists) {
    item.attribution = [...(item.attribution ?? []), attr];
  }
  if (!item.discoveryModes.includes(mode)) {
    item.discoveryModes.push(mode);
  }
}

export function ensureUnifiedItem(
  map: Map<string, UnifiedKeywordItem>,
  keyword: string,
  locationCode: number,
  languageCode: string,
): UnifiedKeywordItem {
  const key = canonicalKeywordKey(keyword);
  const existing = map.get(key);
  if (existing) return existing;
  const created: UnifiedKeywordItem = {
    keyword: normalizeSerperQuery(keyword),
    canonicalKey: key,
    locationCode,
    languageCode,
    searchVolume: null,
    trend: [],
    keywordDifficulty: null,
    cpc: null,
    competition: null,
    intent: null,
    googleAdsMetrics: null,
    attribution: [],
    discoveryModes: [],
    matchType: "related",
    relevanceScore: 0,
    relevanceTier: "low",
    isWeaklyRelated: true,
    relevanceCategory: "low_confidence",
    projectRelevanceCategory: "unknown",
    relevanceExplanation: "",
    relevanceOverridden: false,
    matchedSignals: [],
    mismatchSignals: [],
    competitorBestPosition: null,
    projectPosition: null,
    metricSources: {
      searchVolume: null,
      keywordDifficulty: null,
      cpc: null,
    },
  };
  map.set(key, created);
  return created;
}

export function mergeSeedRowsIntoMap(
  map: Map<string, UnifiedKeywordItem>,
  seedRows: KeywordResearchRow[],
  locationCode: number,
  lang: string,
): void {
  for (const row of seedRows) {
    const item = ensureUnifiedItem(map, row.keyword, locationCode, lang);
    const primarySource = row.attribution?.[0]?.source ?? "unknown";
    if (row.searchVolume !== null && item.searchVolume === null) {
      item.searchVolume = row.searchVolume;
      item.metricSources.searchVolume = primarySource;
    }
    if (row.keywordDifficulty !== null && item.keywordDifficulty === null) {
      item.keywordDifficulty = row.keywordDifficulty;
      item.metricSources.keywordDifficulty =
        row.metricSources?.keywordDifficulty ?? primarySource;
    }
    if (row.cpc !== null && item.cpc === null) {
      item.cpc = row.cpc;
      item.metricSources.cpc = primarySource;
    }
    if (row.competition !== null && item.competition === null) {
      item.competition = row.competition;
    }
    if (row.intent && (!item.intent || item.intent === "unknown")) {
      item.intent = row.intent;
    }
    for (const a of row.attribution ?? []) {
      addKeywordAttribution(item, a, a.source === "gsc" ? "gsc" : "similar");
    }
  }
}

function toOpportunitySource(raw: string): KeywordOpportunitySource {
  if (raw === "mangools_kd" || raw === "mangools_serp") return "mangools";
  if (
    raw === "serper" ||
    raw === "mangools" ||
    raw === "seranking" ||
    raw === "dataforseo" ||
    raw === "google_ads" ||
    raw === "google_ads_planner" ||
    raw === "gsc"
  ) {
    return raw;
  }
  return "internal";
}

export function mergeSerperAndSerpFeaturesIntoMap(
  map: Map<string, UnifiedKeywordItem>,
  serperSnapshots: SerperAutocompleteResult[],
  serpFeatures: CachedSerpDiscoveryExtraction,
  locationCode: number,
  lang: string,
): void {
  for (const snap of serperSnapshots) {
    if (
      snap.locationCode !== locationCode ||
      snap.hl.trim().toLowerCase() !== lang
    ) {
      continue;
    }
    for (const s of snap.suggestions) {
      const item = ensureUnifiedItem(map, s.value, locationCode, lang);
      addKeywordAttribution(
        item,
        {
          source: "serper",
          keyword: s.value,
          observedAt: snap.fetchedAt,
          cacheStatus: "hit",
          confidence: "observed",
        },
        "autocomplete",
      );
    }
  }

  for (const rel of serpFeatures.relatedSearches) {
    const item = ensureUnifiedItem(map, rel.keyword, locationCode, lang);
    addKeywordAttribution(
      item,
      {
        source: toOpportunitySource(rel.source),
        keyword: rel.keyword,
        observedAt: rel.observedAt,
        cacheStatus: "hit",
        confidence: "observed",
      },
      "related_search",
    );
  }
}

function applyMangoolsMetrics(
  item: UnifiedKeywordItem,
  kw: {
    keyword: string;
    searchVolume: number | null;
    cpc: number | null;
    keywordDifficulty: number | null;
  },
  sourceTag: string,
  observedAt: string,
  mode: string,
): void {
  if (item.searchVolume === null && kw.searchVolume !== null) {
    item.searchVolume = kw.searchVolume;
    item.metricSources.searchVolume = sourceTag;
  }
  if (item.cpc === null && kw.cpc !== null) {
    item.cpc = kw.cpc;
    item.metricSources.cpc = sourceTag;
  }
  if (item.keywordDifficulty === null && kw.keywordDifficulty !== null) {
    item.keywordDifficulty = kw.keywordDifficulty;
    item.metricSources.keywordDifficulty = sourceTag;
  }
  addKeywordAttribution(
    item,
    {
      source: "mangools",
      keyword: kw.keyword,
      observedAt,
      cacheStatus: "hit",
      confidence: "provider_estimate",
    },
    mode,
  );
}

export async function mergeMangoolsCachedDomainsIntoMap(
  map: Map<string, UnifiedKeywordItem>,
  input: {
    competitorDomains: string[];
    targetDomain?: string;
    locationCode: number;
    lang: string;
    mScope: {
      organizationId: string;
      projectId: string;
      accountFingerprint: string;
    };
  },
): Promise<void> {
  for (const compDomain of input.competitorDomains) {
    const ck = await MangoolsCacheService.getCompetitorKeywordsResult({
      domain: compDomain,
      locationCode: input.locationCode,
      languageCode: input.lang,
      ...input.mScope,
    });
    if (
      !ck.data ||
      ck.data.locationCode !== input.locationCode ||
      ck.data.languageCode.trim().toLowerCase() !== input.lang
    ) {
      continue;
    }
    for (const kw of ck.data.keywords) {
      const item = ensureUnifiedItem(
        map,
        kw.keyword,
        input.locationCode,
        input.lang,
      );
      applyMangoolsMetrics(
        item,
        kw,
        "mangools_competitor_keywords",
        ck.data.fetchedAt,
        "competitor",
      );
      if (
        kw.position !== null &&
        (item.competitorBestPosition === null ||
          kw.position < item.competitorBestPosition)
      ) {
        item.competitorBestPosition = kw.position;
      }
    }
  }

  if (!input.targetDomain || input.competitorDomains.length === 0) return;

  const gap = await MangoolsCacheService.getKeywordGapResult({
    targetDomain: input.targetDomain,
    competitorDomains: input.competitorDomains,
    locationCode: input.locationCode,
    languageCode: input.lang,
    ...input.mScope,
  });
  if (
    !gap.data ||
    gap.data.locationCode !== input.locationCode ||
    gap.data.languageCode.trim().toLowerCase() !== input.lang
  ) {
    return;
  }
  for (const kw of gap.data.keywords) {
    const item = ensureUnifiedItem(
      map,
      kw.keyword,
      input.locationCode,
      input.lang,
    );
    applyMangoolsMetrics(
      item,
      kw,
      "mangools_keyword_gap",
      gap.data.fetchedAt,
      "gap",
    );
    if (kw.targetPosition !== null && item.projectPosition === null) {
      item.projectPosition = kw.targetPosition;
    }
    const compPositions = Object.values(kw.competitorPositions).filter(
      (v): v is number => typeof v === "number",
    );
    if (compPositions.length > 0) {
      const best = Math.min(...compPositions);
      item.competitorBestPosition =
        item.competitorBestPosition === null
          ? best
          : Math.min(item.competitorBestPosition, best);
    }
  }
}

export async function hydrateSeedAndMissingKd(
  map: Map<string, UnifiedKeywordItem>,
  input: {
    seed: string;
    locationCode: number;
    lang: string;
    mScope: {
      organizationId: string;
      projectId: string;
      accountFingerprint: string;
    };
    selectiveEnriched: Map<string, SelectiveCachedMetricEntry>;
  },
): Promise<UnifiedSeedEvidence | null> {
  let seedEvidence: UnifiedSeedEvidence | null = null;
  if (input.seed) {
    const seedKey = canonicalKeywordKey(input.seed);
    const seedKd = await MangoolsCacheService.getKdResult({
      keyword: input.seed,
      locationCode: input.locationCode,
      languageCode: input.lang,
      platform: "desktop",
      ...input.mScope,
    });
    const hasSeedKd = Boolean(
      seedKd.data && seedKd.data.keywordDifficulty !== null,
    );
    if (map.has(seedKey) || hasSeedKd) {
      const seedItem = ensureUnifiedItem(
        map,
        input.seed,
        input.locationCode,
        input.lang,
      );
      seedItem.isSeedKeyword = true;
      if (seedKd.data && seedKd.data.keywordDifficulty !== null) {
        if (seedItem.keywordDifficulty === null) {
          seedItem.keywordDifficulty = seedKd.data.keywordDifficulty;
          seedItem.metricSources.keywordDifficulty = "mangools_kd";
        }
        seedItem.mangoolsDifficulty = {
          difficulty: seedKd.data.keywordDifficulty,
          updatedAt: seedKd.data.updatedAt,
          rankUpdatedAt: seedKd.data.rankUpdatedAt ?? null,
          platform: seedKd.data.platform,
          status: "available",
          stale: seedKd.isStale,
        };
        addKeywordAttribution(
          seedItem,
          {
            source: "mangools",
            keyword: seedItem.keyword,
            observedAt: seedKd.data.updatedAt,
            cacheStatus: "hit",
            confidence: "provider_estimate",
          },
          "kd",
        );
      }
      seedEvidence = {
        keyword: seedItem.keyword,
        foundInCache: true,
        keywordDifficulty: seedItem.keywordDifficulty,
        searchVolume: seedItem.searchVolume,
        cpc: seedItem.cpc,
        kdSource: seedItem.metricSources.keywordDifficulty,
        kdUpdatedAt: seedKd.data?.updatedAt ?? null,
        kdStale: seedKd.isStale,
        serpCompetitorsCount: seedKd.data?.competitorMetrics?.length ?? 0,
        discoveryModes: [...seedItem.discoveryModes],
      };
    } else {
      seedEvidence = {
        keyword: input.seed,
        foundInCache: false,
        keywordDifficulty: null,
        searchVolume: null,
        cpc: null,
        kdSource: null,
        kdUpdatedAt: null,
        kdStale: false,
        serpCompetitorsCount: 0,
        discoveryModes: [],
      };
    }
  }

  const items = [...map.values()];
  const missingKd = items.filter((item) => item.keywordDifficulty === null);
  for (let i = 0; i < missingKd.length; i += 25) {
    await Promise.all(
      missingKd.slice(i, i + 25).map(async (item) => {
        const kd = await MangoolsCacheService.getKdResult({
          keyword: item.keyword,
          locationCode: input.locationCode,
          languageCode: input.lang,
          platform: "desktop",
          ...input.mScope,
        });
        if (!kd.data || kd.data.keywordDifficulty === null) return;
        item.keywordDifficulty = kd.data.keywordDifficulty;
        item.metricSources.keywordDifficulty = "mangools_kd";
        item.mangoolsDifficulty = {
          difficulty: kd.data.keywordDifficulty,
          updatedAt: kd.data.updatedAt,
          rankUpdatedAt: kd.data.rankUpdatedAt ?? null,
          platform: kd.data.platform,
          status: "available",
          stale: kd.isStale,
        };
        addKeywordAttribution(
          item,
          {
            source: "mangools",
            keyword: item.keyword,
            observedAt: kd.data.updatedAt,
            cacheStatus: "hit",
            confidence: "provider_estimate",
          },
          "kd",
        );
      }),
    );
  }

  for (const item of items) {
    const ce = input.selectiveEnriched.get(item.canonicalKey);
    if (!ce || ce.noProviderData) continue;
    if (item.searchVolume === null && ce.searchVolume !== null) {
      item.searchVolume = ce.searchVolume;
      item.metricSources.searchVolume = ce.provider;
    }
    if (item.cpc === null && ce.cpc !== null) {
      item.cpc = ce.cpc;
      item.metricSources.cpc = ce.provider;
    }
    if (item.keywordDifficulty === null && ce.keywordDifficulty !== null) {
      item.keywordDifficulty = ce.keywordDifficulty;
      item.metricSources.keywordDifficulty = ce.provider;
    }
    addKeywordAttribution(
      item,
      {
        source: toOpportunitySource(ce.provider),
        keyword: item.keyword,
        observedAt: ce.updatedAt,
        cacheStatus: "hit",
        confidence: "provider_estimate",
      },
      ce.provider,
    );
  }

  return seedEvidence;
}
