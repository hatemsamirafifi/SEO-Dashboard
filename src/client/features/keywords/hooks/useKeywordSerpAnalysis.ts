import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  getErrorCorrelationId,
  getStandardErrorMessage,
} from "@/client/lib/error-messages";
import { getSerpAnalysis } from "@/serverFunctions/keywords";

export function useKeywordSerpAnalysis(
  projectId: string,
  locationCode: number | undefined,
  includeCompetitiveMetrics = true,
) {
  const [serpKeyword, setSerpKeyword] = useState<string | null>(null);
  const [serpPage, setSerpPage] = useState(0);
  const SERP_PAGE_SIZE = 10;

  const serpQuery = useQuery({
    // The analysis run is the explicit paid action (spec 007): base SERP
    // first, competitive enrichment fills in. Dashboards/reports never pass
    // this flag (G10).
    queryKey: [
      "serpAnalysis",
      projectId,
      serpKeyword,
      locationCode,
      includeCompetitiveMetrics,
    ],
    queryFn: ({ signal }) =>
      getSerpAnalysis({
        signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)]),
        data: {
          projectId,
          keyword: serpKeyword!,
          locationCode,
          includeCompetitiveMetrics,
        },
      }),
    enabled: !!serpKeyword,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const serpResults = serpQuery.data?.items ?? [];
  const serpFeatures = serpQuery.data?.features ?? null;
  const serpStatus = serpQuery.data?.status ?? null;
  const serpUnavailableReason = serpQuery.data?.unavailableReason ?? null;
  const serpProviderDiagnostics = serpQuery.data?.providerDiagnostics ?? null;
  const serpProvider = serpQuery.data?.provider ?? null;
  const serpFetchedAt = serpQuery.data?.fetchedAt ?? null;
  const serpFromCache = serpQuery.data?.fromCache ?? false;
  const serpLocationCode = serpQuery.data?.locationCode ?? locationCode ?? null;
  const serpLanguageCode = serpQuery.data?.languageCode ?? null;
  const serpEnrichmentAccountBlocked =
    serpQuery.data?.enrichmentAccountBlocked ?? null;
  const activeSerpKeyword =
    serpKeyword ?? serpQuery.data?.requestedKeyword ?? null;
  const serpLoading = !!serpKeyword && serpQuery.isLoading;
  const serpError = serpQuery.isError
    ? getStandardErrorMessage(serpQuery.error, "Failed to load SERP data.")
    : null;
  const serpErrorCorrelationId = serpQuery.isError
    ? getErrorCorrelationId(serpQuery.error)
    : null;

  return {
    serpKeyword,
    setSerpKeyword,
    serpPage,
    setSerpPage,
    SERP_PAGE_SIZE,
    serpQuery,
    serpResults,
    serpFeatures,
    serpStatus,
    serpUnavailableReason,
    serpProviderDiagnostics,
    serpProvider,
    serpFetchedAt,
    serpFromCache,
    serpLocationCode,
    serpLanguageCode,
    serpEnrichmentAccountBlocked,
    activeSerpKeyword,
    serpLoading,
    serpError,
    serpErrorCorrelationId,
  };
}
