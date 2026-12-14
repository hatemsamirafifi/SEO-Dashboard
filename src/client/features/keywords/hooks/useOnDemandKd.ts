import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MangoolsKdCalculationResult } from "@/server/lib/mangools/types";
import { resolveRowKdProvenance } from "@/shared/kd-provenance";
import type { KeywordResearchRow, SeedOverviewInfo } from "@/types/keywords";

const CACHED_KD_HYDRATION_QUERY_KEY = "cachedMangoolsKdHydration";

export function enrichRowsWithOnDemandKd(
  rawRows: KeywordResearchRow[],
  onDemandKdMap: Map<string, MangoolsKdCalculationResult>,
): KeywordResearchRow[] {
  if (onDemandKdMap.size === 0) return rawRows;

  return rawRows.map((r) => {
    const key = r.keyword.trim().normalize("NFC").toLowerCase();
    const mangools = onDemandKdMap.get(key);
    if (!mangools) return r;

    const existingKd = r.keywordDifficulty;
    const hasExistingKd = existingKd !== null && existingKd !== undefined;
    const existingProvenance = hasExistingKd ? resolveRowKdProvenance(r) : null;

    return {
      ...r,
      // NEVER silently overwrite an existing non-null provider KD
      // (including numeric 0): it stays the displayed value and Mangools is
      // attached as an additional source.
      keywordDifficulty: hasExistingKd
        ? existingKd
        : mangools.keywordDifficulty,
      mangoolsDifficulty: {
        difficulty: mangools.keywordDifficulty,
        updatedAt: mangools.updatedAt,
        rankUpdatedAt: mangools.rankUpdatedAt,
        platform: mangools.platform,
        status: mangools.status,
        stale: mangools.stale,
        evidenceCoverage: r.mangoolsDifficulty?.evidenceCoverage ?? null,
        missingEvidenceReasons:
          r.mangoolsDifficulty?.missingEvidenceReasons ?? [],
      },
      difficultySources: {
        ...(hasExistingKd && existingProvenance
          ? {
              [existingProvenance.sourceId]: {
                provider: existingProvenance.sourceId,
                difficulty: existingKd,
                updatedAt: existingProvenance.updatedAt,
                isPrimary: true,
              },
            }
          : {}),
        mangools: {
          provider: "mangools" as const,
          difficulty: mangools.keywordDifficulty,
          updatedAt: mangools.updatedAt,
          rankUpdatedAt: mangools.rankUpdatedAt,
          platform: mangools.platform,
          isPrimary: !hasExistingKd,
        },
      },
      attribution: [
        ...(r.attribution ?? []),
        {
          source: "mangools" as const,
          keyword: r.keyword,
          observedAt: mangools.updatedAt,
          cacheStatus: mangools.fromCache
            ? ("hit" as const)
            : ("miss" as const),
          confidence: "observed" as const,
        },
      ],
    };
  });
}

/**
 * Hydrate the exact-keyword seed overview with cached Mangools KD using the
 * same merge rules as discovery rows: a non-null SE Ranking KD (including 0)
 * is preserved and only annotated with Mangools attribution; a null SE
 * Ranking KD is filled from the cached Mangools value.
 */
export function enrichSeedOverviewWithOnDemandKd(
  overview: SeedOverviewInfo | null | undefined,
  onDemandKdMap: Map<string, MangoolsKdCalculationResult>,
): SeedOverviewInfo | null | undefined {
  if (!overview?.row || onDemandKdMap.size === 0) return overview;
  const existingKd = overview.row.keywordDifficulty;
  const existingSources = overview.row.difficultySources;
  const alreadyHydrated =
    Boolean(overview.row.mangoolsDifficulty) &&
    (existingKd != null ? Boolean(existingSources?.mangools) : true);
  if (alreadyHydrated) return overview;
  const hasExplicitRowSource =
    Boolean(overview.row.selectedDifficultySource) ||
    Boolean(overview.row.metricSources?.keywordDifficulty) ||
    Boolean(overview.row.attribution && overview.row.attribution.length > 0);
  const seedRowInput: KeywordResearchRow =
    existingKd != null && !hasExplicitRowSource && overview.provider
      ? { ...overview.row, selectedDifficultySource: overview.provider }
      : overview.row;
  const [hydratedRow] = enrichRowsWithOnDemandKd([seedRowInput], onDemandKdMap);
  if (!hydratedRow || hydratedRow === overview.row) return overview;
  return { ...overview, row: hydratedRow };
}

export function useOnDemandKd(
  rawRows: KeywordResearchRow[],
  options?: {
    /** 0-credit cached Mangools KD map (exact scope) from the hydration query. */
    hydratedFromCache?: Map<string, MangoolsKdCalculationResult> | null;
    /** Exact-keyword seed overview to hydrate alongside discovery rows. */
    seedOverview?: SeedOverviewInfo | null;
  },
) {
  const queryClient = useQueryClient();
  const [calculateKdKeyword, setCalculateKdKeyword] = useState<string | null>(
    null,
  );
  const [onDemandKdMap, setOnDemandKdMap] = useState<
    Map<string, MangoolsKdCalculationResult>
  >(() => new Map());

  const hydratedFromCache = options?.hydratedFromCache ?? null;

  // Merge completed 0-credit hydrations once per map identity. Entries already
  // known (e.g. from a CalculateKdModal result) are never replaced.
  useEffect(() => {
    if (!hydratedFromCache?.size) return;
    setOnDemandKdMap((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const [key, value] of hydratedFromCache) {
        if (next.has(key)) continue;
        next.set(key, value);
        changed = true;
      }
      return changed ? next : prev;
    });
  }, [hydratedFromCache]);

  const handleCalculateKdSuccess = useCallback(
    (result: MangoolsKdCalculationResult) => {
      const key = result.keyword.trim().normalize("NFC").toLowerCase();
      setOnDemandKdMap((prev) => {
        const next = new Map(prev);
        next.set(key, result);
        return next;
      });
      // The freshly persisted snapshot is now readable via the cache-only
      // hydration query: invalidate so later searches/reloads pick it up.
      void queryClient.invalidateQueries({
        queryKey: [CACHED_KD_HYDRATION_QUERY_KEY],
      });
    },
    [queryClient],
  );

  const onCalculateKd = useCallback((kw: string) => {
    setCalculateKdKeyword(kw);
  }, []);

  const rows = useMemo(
    () => enrichRowsWithOnDemandKd(rawRows, onDemandKdMap),
    [rawRows, onDemandKdMap],
  );

  const seedOverview = useMemo(
    () =>
      enrichSeedOverviewWithOnDemandKd(options?.seedOverview, onDemandKdMap),
    [options?.seedOverview, onDemandKdMap],
  );

  return {
    calculateKdKeyword,
    setCalculateKdKeyword,
    handleCalculateKdSuccess,
    onCalculateKd,
    rows,
    seedOverview,
    onDemandKdMap,
  };
}
