import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { Dispatch, SetStateAction } from "react";
import { toast } from "sonner";
import { saveKeywords } from "@/serverFunctions/keywords";
import {
  addTrackingKeywords,
  getRankTrackingConfigs,
} from "@/serverFunctions/rank-tracking";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import {
  statusKeywordKey,
  useInvalidateKeywordSavedTrackedStatus,
  type KeywordSavedStatus,
} from "@/client/features/keywords/hooks/useKeywordSavedTrackedStatus";
import {
  getNextSerperSort,
  isUnifiedDiscoveryItem,
  sortSerperRows,
  type SerperSortDir,
  type SerperSortField,
} from "../components/SerperRowAtoms";
import {
  resolveRankTrackingTarget,
  sanitizeTrackingKeywords,
} from "../components/SerperRankTracking";
import type { RelevanceFilterValue } from "../components/SerperCardControls";
import type { UnifiedRow } from "./useSerperDiscovery";

export type EnrichRequest = { keywords: string[]; nonce: number };

/**
 * Action-side state for the unified Serper card: sorting, selection,
 * save/rank-tracking mutations, single-keyword enrich handoff, and the
 * modal states (Calculate KD + multi-config chooser). Pure behavior moved
 * out of the card component.
 */
export function useSerperCardActions(params: {
  projectId: string;
  locationCode: number;
  languageCode: "ar" | "en";
  marketLabel: string;
  rows: ReadonlyArray<UnifiedRow>;
  relevanceFilter: RelevanceFilterValue;
  selectedKeywords: ReadonlySet<string>;
  setSelectedKeywords: Dispatch<SetStateAction<Set<string>>>;
  savedStatusByKeyword: ReadonlyMap<string, KeywordSavedStatus>;
}) {
  const {
    projectId,
    locationCode,
    languageCode,
    marketLabel,
    rows,
    relevanceFilter,
    selectedKeywords,
    setSelectedKeywords,
    savedStatusByKeyword,
  } = params;

  const invalidateSavedTracked = useInvalidateKeywordSavedTrackedStatus();
  const [sortField, setSortField] = useState<SerperSortField>("relevance");
  const [sortDir, setSortDir] = useState<SerperSortDir>("desc");
  const [calculateKdKeyword, setCalculateKdKeyword] = useState<string | null>(
    null,
  );
  const [enrichRequest, setEnrichRequest] = useState<EnrichRequest | null>(
    null,
  );
  const [pendingTracking, setPendingTracking] = useState<{
    keywords: string[];
  } | null>(null);

  const rowByKeyword = useMemo(
    () => new Map(rows.map((row) => [row.keyword, row])),
    [rows],
  );

  const saveMutation = useMutation({
    mutationFn: (keywords: string[]) => {
      const metrics = keywords
        .map((keyword) => rowByKeyword.get(keyword))
        .map((row) => {
          if (!row) return null;
          return {
            keyword: row.keyword,
            searchVolume: row.searchVolume ?? null,
            cpc: row.cpc ?? null,
            competition: row.competition ?? null,
            keywordDifficulty: row.keywordDifficulty ?? null,
            intent: row.intent ?? null,
          };
        })
        .filter((entry) => entry !== null);
      return saveKeywords({
        data: {
          projectId,
          keywords,
          metrics,
          locationCode,
          languageCode,
        },
      });
    },
    onSuccess: (_res, keywords) => {
      toast.success(
        `Saved ${keywords.length} keyword${keywords.length === 1 ? "" : "s"} (duplicates ignored server-side, 0 credits).`,
      );
      void invalidateSavedTracked(projectId);
    },
    onError: (err) =>
      toast.error(getStandardErrorMessage(err, "Failed to save keywords")),
  });

  const configsQuery = useQuery({
    queryKey: ["rankTrackingConfigs", projectId],
    queryFn: () => getRankTrackingConfigs({ data: { projectId } }),
    enabled: rows.length > 0,
    staleTime: 60_000,
    retry: false,
  });

  const configSummaries = useMemo(
    () =>
      (configsQuery.data ?? []).map((config) => ({
        configId: config.id,
        domain: config.domain,
        devices: config.devices,
        locationCode: config.locationCode,
        languageCode: config.languageCode,
      })),
    [configsQuery.data],
  );

  const addTrackingMutation = useMutation({
    mutationFn: (config: {
      configId: string;
      domain: string;
      keywords: string[];
    }) =>
      addTrackingKeywords({
        data: {
          projectId,
          configId: config.configId,
          keywords: config.keywords,
        },
      }),
    onSuccess: (res, config) => {
      toast.success(
        `Added ${res.added} keyword${res.added === 1 ? "" : "s"} to rank tracking for ${config.domain}.`,
      );
      void invalidateSavedTracked(projectId);
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to add keywords to rank tracking"),
      ),
  });

  const visibleRows = useMemo(() => {
    if (relevanceFilter === "all") return rows;
    return rows.filter((row) => {
      if (!isUnifiedDiscoveryItem(row)) {
        return relevanceFilter === "high_relevant"
          ? row.relevanceTier !== "low"
          : true;
      }
      if (relevanceFilter === "high_relevant") {
        return (
          row.projectRelevanceCategory === "direct_commercial" ||
          row.projectRelevanceCategory === "transactional" ||
          row.projectRelevanceCategory === "informational"
        );
      }
      return row.projectRelevanceCategory === relevanceFilter;
    });
  }, [rows, relevanceFilter]);

  const sortedVisibleRows = useMemo(
    () => sortSerperRows(visibleRows, sortField, sortDir),
    [visibleRows, sortField, sortDir],
  );

  const handleToggleSort = (field: SerperSortField) => {
    const next = getNextSerperSort(sortField, sortDir, field);
    setSortField(next.field);
    setSortDir(next.dir);
  };

  const visibleKeywords = useMemo(
    () => sortedVisibleRows.map((row) => row.keyword),
    [sortedVisibleRows],
  );
  const allVisibleSelected =
    visibleKeywords.length > 0 &&
    visibleKeywords.every((keyword) => selectedKeywords.has(keyword));
  const someVisibleSelected = visibleKeywords.some((keyword) =>
    selectedKeywords.has(keyword),
  );

  const handleToggleSelectAll = () => {
    setSelectedKeywords(
      allVisibleSelected
        ? new Set()
        : new Set([...selectedKeywords, ...visibleKeywords]),
    );
  };

  const handleSaveKeywords = (keywords: readonly string[]) => {
    const pending = [...keywords].filter(
      (keyword) =>
        savedStatusByKeyword.get(statusKeywordKey(keyword))?.isSaved !== true,
    );
    if (pending.length === 0) {
      toast.info(
        "All selected keywords are already saved (duplicates are enforced server-side).",
      );
      return;
    }
    saveMutation.mutate(pending);
  };

  const handleAddToRankTracking = (keywords: readonly string[]) => {
    const resolution = resolveRankTrackingTarget(
      configSummaries,
      locationCode,
      languageCode,
    );
    if (resolution.kind === "none") {
      toast.info(
        `No active rank-tracking config matches ${marketLabel}. Nothing was changed — create one under Rank Tracking first.`,
      );
      return;
    }
    const { usable, skipped } = sanitizeTrackingKeywords([...keywords]);
    if (skipped > 0) {
      toast.info(
        `${skipped} keyword${skipped === 1 ? "" : "s"} skipped: longer than 200 characters.`,
      );
    }
    if (usable.length === 0) return;
    if (resolution.kind === "multiple") {
      setPendingTracking({ keywords: usable });
      return;
    }
    addTrackingMutation.mutate({
      configId: resolution.configId,
      domain: resolution.domain,
      keywords: usable,
    });
  };

  const handleEnrichKeyword = useCallback(
    (keyword: string) => {
      setSelectedKeywords(new Set([keyword]));
      setEnrichRequest((current) => ({
        keywords: [keyword],
        nonce: (current?.nonce ?? 0) + 1,
      }));
    },
    [setSelectedKeywords],
  );

  const toggleKeyword = (keyword: string) => {
    setSelectedKeywords((prev: ReadonlySet<string>) => {
      const next = new Set(prev);
      if (next.has(keyword)) next.delete(keyword);
      else next.add(keyword);
      return next;
    });
  };

  const selectHighRelevanceMissing = () => {
    setSelectedKeywords(
      new Set(
        rows
          .filter((r) => {
            const high = isUnifiedDiscoveryItem(r)
              ? r.projectRelevanceCategory !== "low_relevance" &&
                r.projectRelevanceCategory !== "unknown"
              : r.relevanceTier !== "low";
            const missing =
              r.searchVolume === null ||
              r.cpc === null ||
              r.keywordDifficulty === null;
            return high && missing;
          })
          .map((r) => r.keyword),
      ),
    );
  };

  const selectAllMissing = () => {
    setSelectedKeywords(
      new Set(
        rows
          .filter(
            (r) =>
              r.searchVolume === null ||
              r.cpc === null ||
              r.keywordDifficulty === null,
          )
          .map((r) => r.keyword),
      ),
    );
  };

  return {
    sortedVisibleRows,
    visibleKeywords,
    allVisibleSelected,
    someVisibleSelected,
    handleToggleSort,
    handleToggleSelectAll,
    handleSaveKeywords,
    handleAddToRankTracking,
    handleEnrichKeyword,
    toggleKeyword,
    selectHighRelevanceMissing,
    selectAllMissing,
    saveMutation,
    addTrackingMutation,
    configsQuery,
    configSummaries,
    sortField,
    sortDir,
    calculateKdKeyword,
    setCalculateKdKeyword,
    enrichRequest,
    setEnrichRequest,
    pendingTracking,
    setPendingTracking,
  };
}
