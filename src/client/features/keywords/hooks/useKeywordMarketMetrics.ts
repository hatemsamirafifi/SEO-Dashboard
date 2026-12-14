import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  enrichKeywordResearchCandidates,
  getKeywordResearchSeedMetrics,
} from "@/serverFunctions/keywords";
import type { KeywordResearchRow } from "@/types/keywords";
import { hasKeywordMarketMetrics } from "@/client/features/keywords/utils";

type CachedCandidates = {
  rows: KeywordResearchRow[];
  checked: string[];
};

type CandidateRequest = {
  projectId: string;
  locationCode: number;
  searchKey: string | null;
  keywords: string[];
};

function candidateMetricsKey({
  projectId,
  locationCode,
  searchKey,
}: Omit<CandidateRequest, "keywords">) {
  return [
    "keywordResearchCandidateMetrics",
    projectId,
    locationCode,
    searchKey,
  ];
}

export function useKeywordMarketMetrics({
  projectId,
  locationCode,
  keyword,
  discoveryRows,
  searchKey,
}: {
  projectId: string;
  locationCode: number;
  keyword: string;
  discoveryRows: KeywordResearchRow[];
  searchKey: string | null;
}) {
  const market = { projectId, locationCode };
  const queryClient = useQueryClient();
  const scope = { ...market, searchKey };
  const candidateKey = candidateMetricsKey(scope);
  // The candidate cache is populated imperatively by `enrichment.onSuccess`
  // via `setQueryData`; this observer only reads it. `enabled: false` means the
  // queryFn never runs, but TanStack Query still requires one to avoid a
  // missing-queryFn error, so read straight from the cache if ever invoked.
  const cached = useQuery<CachedCandidates | null>({
    queryKey: candidateKey,
    queryFn: () =>
      queryClient.getQueryData<CachedCandidates>(candidateKey) ?? null,
    enabled: false,
  }).data;
  const seedQuery = useQuery({
    queryKey: ["keywordResearchSeedMetrics", projectId, locationCode, keyword],
    queryFn: () =>
      getKeywordResearchSeedMetrics({ data: { ...market, keyword } }),
    enabled: false,
    retry: false,
  });
  const enrichment = useMutation({
    mutationFn: ({
      projectId: candidateProjectId,
      locationCode: candidateLocationCode,
      keywords,
    }: CandidateRequest) =>
      enrichKeywordResearchCandidates({
        data: {
          projectId: candidateProjectId,
          locationCode: candidateLocationCode,
          keywords,
        },
      }),
    onSuccess: (data, variables) => {
      if (
        data.status !== "available" &&
        data.status !== "missing_from_provider"
      )
        return;
      queryClient.setQueryData<CachedCandidates>(
        candidateMetricsKey(variables),
        (previous) => ({
          rows: [...(previous?.rows ?? []), ...data.rows],
          checked: [...(previous?.checked ?? []), ...data.checkedKeywords],
        }),
      );
    },
    retry: false,
  });
  const matchingEnrichment =
    enrichment.variables?.projectId === projectId &&
    enrichment.variables.locationCode === locationCode &&
    enrichment.variables.searchKey === searchKey;
  const enrichmentData = matchingEnrichment ? enrichment.data : undefined;
  const rows = useMemo(() => {
    if (!cached?.rows.length) return discoveryRows;
    const enriched = new Map(cached.rows.map((row) => [row.keyword, row]));
    return discoveryRows.map((candidate) => {
      const match = enriched.get(candidate.keyword);
      if (!match || !hasKeywordMarketMetrics(match)) return candidate;
      const metricSources = match.attribution ?? [];
      return {
        ...candidate,
        ...match,
        attribution: [
          ...metricSources,
          ...(candidate.attribution ?? []).filter(
            (entry) =>
              !metricSources.some(({ source }) => source === entry.source),
          ),
        ],
      };
    });
  }, [discoveryRows, cached]);

  const checked = new Set(cached?.checked);
  const candidates = rows
    .filter((row) => !checked.has(row.keyword) && !hasKeywordMarketMetrics(row))
    .slice(0, 100)
    .map((row) => row.keyword);

  return {
    seedQuery,
    rows,
    candidateCount: candidates.length,
    enrich: () => enrichment.mutate({ ...scope, keywords: candidates }),
    enrichmentData,
    enriching: matchingEnrichment && enrichment.isPending,
    enrichmentFailed: matchingEnrichment && enrichment.isError,
  };
}
