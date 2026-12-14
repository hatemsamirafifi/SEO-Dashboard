import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { Dispatch, SetStateAction } from "react";
import { toast } from "sonner";
import {
  checkSerperDiscoveryStatusFn,
  getUnifiedCachedKeywordsFn,
  runSerperAutocompleteDiscoveryFn,
} from "@/serverFunctions/keywords";
import { saveKeywordRelevanceOverrideFn } from "@/serverFunctions/keyword-enrichment";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import type { ProjectRelevanceCategory } from "@/server/features/keywords/services/research/project-relevance";
import type {
  UnifiedCachedDiscoveryResult,
  UnifiedKeywordItem,
} from "@/server/features/keywords/services/research/unified-discovery";
import type { KeywordResearchRow } from "@/types/keywords";

export type UnifiedRow = UnifiedKeywordItem | KeywordResearchRow;

/**
 * Display-side discovery state for the unified Serper Autocomplete card:
 * cache-first assembly, autocomplete status check (+ credit confirmation),
 * fresh run, and relevance-override mutations, plus the rows/meta state they
 * populate. Pure behavior moved out of the card component.
 */
export function useSerperDiscovery(params: {
  projectId: string;
  query: string;
  locationCode: number;
  languageCode: "ar" | "en";
  pendingToken: string | null;
  setPendingToken: Dispatch<SetStateAction<string | null>>;
}) {
  const { projectId, query, locationCode, languageCode, pendingToken } = params;
  const setPendingToken = params.setPendingToken;

  const [rows, setRows] = useState<Array<UnifiedRow>>([]);
  const [unifiedMeta, setUnifiedMeta] =
    useState<UnifiedCachedDiscoveryResult | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [creditsConsumed, setCreditsConsumed] = useState<number | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const unifiedCachedMutation = useMutation({
    mutationFn: () =>
      getUnifiedCachedKeywordsFn({
        data: {
          projectId,
          query: query.trim() || "إنشاء ملاعب صناعية",
          locationCode,
          languageCode,
        },
      }),
    onSuccess: (res) => {
      setRows(res.items);
      setUnifiedMeta(res);
      setFromCache(true);
      setCreditsConsumed(0);
      setStatusMessage(
        `Assembled ${res.coverage.totalUnique} cached keywords across Serper & Mangools (0 credits).`,
      );
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to assemble cached keywords"),
      ),
  });

  const checkMutation = useMutation({
    mutationFn: () =>
      checkSerperDiscoveryStatusFn({
        data: { projectId, query: query.trim(), locationCode, languageCode },
      }),
    onSuccess: (res) => {
      setStatusMessage(res.message);
      if (res.isCached && res.cachedResult) {
        setRows(res.rows);
        setUnifiedMeta(null);
        setFetchedAt(res.cachedResult.fetchedAt);
        setFromCache(true);
        setCreditsConsumed(0);
        setPendingToken(null);
        toast.success(
          "Loaded cached Serper Autocomplete suggestions (0 credits)",
        );
      } else if (res.canFetch && res.confirmationToken) {
        setPendingToken(res.confirmationToken);
      } else {
        setPendingToken(null);
        toast.info(res.message);
      }
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to check Serper Autocomplete"),
      ),
  });

  const runMutation = useMutation({
    mutationFn: () =>
      runSerperAutocompleteDiscoveryFn({
        data: {
          projectId,
          query: query.trim(),
          locationCode,
          languageCode,
          confirmedByUser: true,
          confirmationToken: pendingToken ?? undefined,
        },
      }),
    onSuccess: (res) => {
      setRows(res.rows);
      setUnifiedMeta(null);
      setFetchedAt(res.result.fetchedAt);
      setFromCache(res.result.fromCache);
      setCreditsConsumed(res.creditsConsumed);
      setPendingToken(null);
      setStatusMessage(
        res.creditsConsumed === 0
          ? "Served from cache (0 query credits)."
          : `Retrieved ${res.rows.length} suggestions (${res.creditsConsumed} query credit).`,
      );
      toast.success(
        `Retrieved ${res.rows.length} Serper Autocomplete suggestions`,
      );
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to fetch Serper Autocomplete"),
      ),
  });

  const overrideMutation = useMutation({
    mutationFn: (payload: {
      keyword: string;
      category: ProjectRelevanceCategory | null;
    }) => saveKeywordRelevanceOverrideFn({ data: { projectId, ...payload } }),
    onSuccess: () => {
      toast.success("Relevance override saved (0 credits)");
      unifiedCachedMutation.mutate();
    },
    onError: (err) =>
      toast.error(getStandardErrorMessage(err, "Failed to save override")),
  });

  return {
    rows,
    unifiedMeta,
    fetchedAt,
    fromCache,
    creditsConsumed,
    statusMessage,
    unifiedCachedMutation,
    checkMutation,
    runMutation,
    overrideMutation,
  };
}
