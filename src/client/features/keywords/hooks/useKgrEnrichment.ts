import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCachedKgrHydrationFn } from "@/serverFunctions/kgr";
import type { KeywordKgrData } from "@/shared/kgr";
import type { KeywordResearchRow, SeedOverviewInfo } from "@/types/keywords";
import {
  rowToKgrCandidate,
  type KgrCheckCandidate,
} from "@/client/features/keywords/components/KgrOverviewCard";

const CACHED_KGR_HYDRATION_QUERY_KEY = "cachedKgrHydration";

export type { KgrCheckCandidate };
export { rowToKgrCandidate };

function normalizeKey(keyword: string): string {
  return keyword.trim().normalize("NFC").toLowerCase();
}

export function enrichRowsWithKgr(
  rawRows: KeywordResearchRow[],
  kgrMap: Map<string, KeywordKgrData>,
): KeywordResearchRow[] {
  if (kgrMap.size === 0) return rawRows;
  return rawRows.map((row) => {
    const kgr = kgrMap.get(normalizeKey(row.keyword));
    if (!kgr) return row;
    return { ...row, kgr };
  });
}

export function enrichSeedOverviewWithKgr(
  overview: SeedOverviewInfo | null | undefined,
  kgrMap: Map<string, KeywordKgrData>,
): SeedOverviewInfo | null | undefined {
  if (!overview?.row || kgrMap.size === 0) return overview;
  const kgr = kgrMap.get(normalizeKey(overview.row.keyword));
  if (!kgr) return overview;
  return {
    ...overview,
    row: { ...overview.row, kgr },
  };
}

export function useKgrEnrichment(params: {
  projectId: string;
  locationCode: number;
  languageCode: string;
  rawRows: KeywordResearchRow[];
  seedOverview?: SeedOverviewInfo | null;
  searchedKeyword?: string;
}) {
  const queryClient = useQueryClient();
  const [liveKgrMap, setLiveKgrMap] = useState<Map<string, KeywordKgrData>>(
    () => new Map(),
  );
  const [checkCandidates, setCheckCandidates] = useState<
    KgrCheckCandidate[] | null
  >(null);
  const [forceRefreshModal, setForceRefreshModal] = useState(false);

  const candidates = useMemo(() => {
    const byKey = new Map<string, KgrCheckCandidate>();
    for (const row of params.rawRows.slice(0, 200)) {
      const key = normalizeKey(row.keyword);
      if (key && !byKey.has(key)) {
        byKey.set(key, rowToKgrCandidate(row));
      }
    }
    if (params.seedOverview?.row && byKey.size < 200) {
      const key = normalizeKey(params.seedOverview.row.keyword);
      if (key) {
        byKey.set(key, rowToKgrCandidate(params.seedOverview.row));
      }
    } else if (params.searchedKeyword?.trim() && byKey.size < 200) {
      const seedKw = params.searchedKeyword.trim();
      const key = normalizeKey(seedKw);
      if (key && !byKey.has(key)) {
        byKey.set(key, {
          keyword: seedKw,
          searchVolume: null,
        });
      }
    }
    return Array.from(byKey.values());
  }, [params.rawRows, params.seedOverview, params.searchedKeyword]);

  const hydrationSignature = useMemo(
    () =>
      candidates
        .map((item) => `${item.keyword}:${item.searchVolume ?? "null"}`)
        .join("|"),
    [candidates],
  );

  // 0-credit cache-only KGR hydration. Dynamically recomputes KGR when
  // keyword volumes update (e.g. from SE Ranking or Google Ads) without
  // issuing any upstream Bright Data request.
  const cachedHydrationQuery = useQuery({
    queryKey: [
      CACHED_KGR_HYDRATION_QUERY_KEY,
      params.projectId,
      params.locationCode,
      params.languageCode,
      hydrationSignature,
    ],
    queryFn: () =>
      getCachedKgrHydrationFn({
        data: {
          projectId: params.projectId,
          locationCode: params.locationCode,
          languageCode: params.languageCode,
          items: candidates,
        },
      }),
    enabled: Boolean(params.projectId) && candidates.length > 0,
    staleTime: 60_000,
  });

  useEffect(() => {
    // Clear live overrides when switching market or search query context cleanly
    setLiveKgrMap(new Map());
  }, [params.projectId, params.locationCode, params.languageCode]);

  const mergedKgrMap = useMemo(() => {
    const next = new Map<string, KeywordKgrData>();
    for (const entry of cachedHydrationQuery.data ?? []) {
      next.set(normalizeKey(entry.keyword), entry.kgr);
    }
    for (const [key, value] of liveKgrMap) {
      next.set(key, value);
    }
    return next;
  }, [cachedHydrationQuery.data, liveKgrMap]);

  const openCheckKgr = useCallback(
    (items: KgrCheckCandidate[], options?: { forceRefresh?: boolean }) => {
      if (items.length === 0) return;
      setForceRefreshModal(Boolean(options?.forceRefresh));
      setCheckCandidates(items);
    },
    [],
  );

  const closeCheckKgr = useCallback(() => {
    setCheckCandidates(null);
    setForceRefreshModal(false);
  }, []);

  const handleCheckKgrSuccess = useCallback(
    (results: Array<{ keyword: string; kgr: KeywordKgrData }>) => {
      setLiveKgrMap((prev) => {
        const next = new Map(prev);
        for (const item of results) {
          next.set(normalizeKey(item.keyword), item.kgr);
        }
        return next;
      });
      void queryClient.invalidateQueries({
        queryKey: [CACHED_KGR_HYDRATION_QUERY_KEY, params.projectId],
      });
    },
    [params.projectId, queryClient],
  );

  const rows = useMemo(
    () => enrichRowsWithKgr(params.rawRows, mergedKgrMap),
    [params.rawRows, mergedKgrMap],
  );

  const seedOverview = useMemo(
    () => enrichSeedOverviewWithKgr(params.seedOverview, mergedKgrMap),
    [params.seedOverview, mergedKgrMap],
  );

  return {
    rows,
    seedOverview,
    mergedKgrMap,
    checkCandidates,
    forceRefreshModal,
    openCheckKgr,
    closeCheckKgr,
    handleCheckKgrSuccess,
    isHydratingKgr: cachedHydrationQuery.isFetching,
  };
}
