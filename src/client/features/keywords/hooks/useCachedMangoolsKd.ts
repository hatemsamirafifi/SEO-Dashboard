import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { getCachedMangoolsKdHydration } from "@/serverFunctions/keywords";
import type { MangoolsKdCalculationResult } from "@/server/lib/mangools/types";
import type { KeywordResearchRow } from "@/types/keywords";
import {
  isMangoolsMarketSupported,
  MANGOOLS_DEFAULT_LANGUAGE,
  MANGOOLS_DEFAULT_PLATFORM,
} from "@/shared/mangools-markets";

/** Upper bound on keywords hydrated per call (cache-only, 0 credits). */
export const CACHED_KD_HYDRATION_LIMIT = 50;

export function normalizeKeywordKey(keyword: string): string {
  return keyword.trim().normalize("NFC").toLowerCase();
}

/**
 * Keywords eligible for cache-only KD hydration: rows whose preferred
 * (SE Ranking) difficulty is missing (`keywordDifficulty === null`) and that
 * were not already hydrated, plus explicit extras (e.g. the seed keyword).
 * Rows with a non-null SE Ranking KD — including numeric `0` — are never
 * candidates, so a cached Mangools value can never silently overwrite one.
 */
export function cachedKdHydrationCandidates(
  rows: KeywordResearchRow[],
  extraKeywords: readonly string[],
): string[] {
  const seen = new Set<string>();
  const candidates: string[] = [];
  const push = (raw: string) => {
    const keyword = raw.trim();
    const key = normalizeKeywordKey(keyword);
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push(keyword);
  };
  for (const row of rows) {
    if (row.keywordDifficulty != null) continue;
    if (row.mangoolsDifficulty) continue;
    push(row.keyword);
  }
  for (const keyword of extraKeywords) {
    if (keyword) push(keyword);
  }
  return candidates.slice(0, CACHED_KD_HYDRATION_LIMIT);
}

export type CachedMangoolsKdMap = Map<string, MangoolsKdCalculationResult>;

/**
 * 0-credit cache-only hydration of cached Mangools KD for the exact
 * (keyword, locationCode, languageCode, platform) scope. Returns a
 * normalized-key map of cached results, or undefined when nothing is cached
 * or the market is not supported by Mangools.
 */
export function useCachedMangoolsKd({
  projectId,
  locationCode,
  languageCode = MANGOOLS_DEFAULT_LANGUAGE,
  rows,
  extraKeywords = [],
  enabled = true,
}: {
  projectId: string;
  locationCode: number;
  languageCode?: string;
  rows: KeywordResearchRow[];
  extraKeywords?: readonly string[];
  enabled?: boolean;
}): CachedMangoolsKdMap | undefined {
  const normalizedLanguage = languageCode.trim().toLowerCase();
  const candidates = useMemo(
    () => cachedKdHydrationCandidates(rows, extraKeywords),
    [rows, extraKeywords],
  );
  const candidatesKey = candidates.map(normalizeKeywordKey).join("\u0000");

  const query = useQuery({
    queryKey: [
      "cachedMangoolsKdHydration",
      projectId,
      locationCode,
      normalizedLanguage,
      MANGOOLS_DEFAULT_PLATFORM,
      candidatesKey,
    ],
    queryFn: async () => {
      const result = await getCachedMangoolsKdHydration({
        data: {
          projectId,
          keywords: candidates,
          locationCode,
          languageCode: normalizedLanguage,
          platform: MANGOOLS_DEFAULT_PLATFORM,
        },
      });
      return result?.entries ?? [];
    },
    enabled:
      enabled &&
      isMangoolsMarketSupported(locationCode, normalizedLanguage) &&
      candidates.length > 0,
    staleTime: 60_000,
    retry: false,
  });

  return useMemo(() => {
    const map: CachedMangoolsKdMap = new Map();
    for (const entry of query.data ?? []) {
      if (!entry.cachedResult) continue;
      map.set(normalizeKeywordKey(entry.keyword), entry.cachedResult);
    }
    return map.size > 0 ? map : undefined;
  }, [query.data]);
}
