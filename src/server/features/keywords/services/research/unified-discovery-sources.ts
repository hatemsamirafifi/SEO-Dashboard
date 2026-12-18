import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import type { KeywordResearchRow } from "@/types/keywords";
import type { SerperAutocompleteResult } from "@/server/lib/serper/types";
import type { CachedSerpDiscoveryExtraction } from "./serper-serp-features";
import type { UnifiedKeywordItem } from "./unified-discovery";
import {
  addKeywordAttribution,
  canonicalKeywordKey,
  ensureUnifiedItem,
  hydrateSeedAndMissingKd,
  toOpportunitySource,
} from "./unified-discovery-hydration";

export {
  addKeywordAttribution,
  canonicalKeywordKey,
  ensureUnifiedItem,
  hydrateSeedAndMissingKd,
};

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
