/* eslint-disable eslint/max-lines, eslint/max-lines-per-function */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  useKeywordControlsForm,
  type KeywordControlsValues,
} from "@/client/features/keywords/hooks/useKeywordControlsForm";
import { useKeywordFiltering } from "@/client/features/keywords/hooks/useKeywordFiltering";
import { useLocalKeywordFilters } from "@/client/features/keywords/hooks/useLocalKeywordFilters";
import { useKeywordResearchData } from "@/client/features/keywords/hooks/useKeywordResearchData";
import { useKeywordMarketMetrics } from "@/client/features/keywords/hooks/useKeywordMarketMetrics";
import { hasKeywordMarketMetrics } from "@/client/features/keywords/utils";
import { useKeywordSelection } from "@/client/features/keywords/hooks/useKeywordSelection";
import { useKeywordSerpAnalysis } from "@/client/features/keywords/hooks/useKeywordSerpAnalysis";
import { captureClientEvent } from "@/client/lib/posthog";
import { useSearchHistory } from "@/client/hooks/useSearchHistory";
import {
  type KeywordMode,
  type ResultLimit,
} from "@/client/features/keywords/keywordResearchTypes";
import type { KeywordResearchRow } from "@/types/keywords";
import { useOnDemandKd } from "@/client/features/keywords/hooks/useOnDemandKd";
import { useCachedMangoolsKd } from "@/client/features/keywords/hooks/useCachedMangoolsKd";
import {
  rowToKgrCandidate,
  useKgrEnrichment,
} from "@/client/features/keywords/hooks/useKgrEnrichment";
import {
  normalizeSupportedNativeKdLanguage,
  normalizeSupportedNativeKdMarket,
  useNativeKd,
} from "@/client/features/keywords/hooks/useNativeKd";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";
import type { SortDir, SortField } from "@/client/features/keywords/components";
import {
  buildKeywordSearchKey,
  getNextSortParams,
  useSaveAndExportActions,
} from "./keywordControllerActions";
import {
  useKeywordSaveMutation,
  useKeywordSearchParams,
  useKeywordUiState,
} from "./keywordControllerInternals";
import { useKeywordOverviewState } from "./useKeywordOverviewState";
import { getKeywordResearchCountry } from "@/shared/keyword-research-sources";
import { getLanguageCode, resolveMarket } from "@/shared/keyword-locations";
import { useProjectMarket } from "@/client/features/projects/useProjectMarket";

type OpenKeywordTabInput = {
  keyword: string;
  locationCode: number | undefined;
  resultLimit: ResultLimit;
  mode: KeywordMode;
  clickstream: boolean;
};

export type KeywordResearchControllerInput = {
  projectId: string;
  keywordInput: string;
  locationCode: number | undefined;
  displayedLocationCode: number;
  setPreferredLocationCode: (locationCode: number) => void;
  resultLimit: ResultLimit;
  keywordMode: KeywordMode;
  clickstream: boolean;
  sortField: SortField;
  sortDir: SortDir;
  getOpenKeywordTabs?: () => readonly OpenKeywordTabInput[];
  keywordTabsLimit?: number;
  /**
   * Called when the user submits the search form. Lets the caller decide
   * whether the submission opens tabs or just rewrites the URL — the
   * controller stays agnostic.
   */
  onFormSubmit: (value: KeywordControlsValues) => void;
};

export function useKeywordResearchController(
  input: KeywordResearchControllerInput,
) {
  const { displayedLocationCode, locationCode, setPreferredLocationCode } =
    input;
  const projectMarket = useProjectMarket(input.projectId);
  const marketLanguage = projectMarket
    ? resolveMarket({ locationCode: displayedLocationCode }, projectMarket)
        .languageCode
    : getLanguageCode(displayedLocationCode);
  const separateMarketMetrics = Boolean(
    getKeywordResearchCountry(displayedLocationCode, marketLanguage),
  );
  const [measuredOnly, setMeasuredOnly] = useState(false);
  const nativeKd = useNativeKd({ projectId: input.projectId });
  const [nativeKdModalKeywords, setNativeKdModalKeywords] = useState<
    string[] | null
  >(null);
  const [nativeKdInspectRecord, setNativeKdInspectRecord] =
    useState<NativeKdRetainedRecord | null>(null);
  const nativeKdMarket = normalizeSupportedNativeKdMarket(
    displayedLocationCode,
  );
  const nativeKdLanguage = normalizeSupportedNativeKdLanguage(marketLanguage);
  const getNativeKdRecord = useCallback(
    (keyword: string) =>
      nativeKd.getRecordFor(keyword, nativeKdMarket, nativeKdLanguage),
    [nativeKd, nativeKdLanguage, nativeKdMarket],
  );
  const getNativeKdScore = useCallback(
    (keyword: string) => getNativeKdRecord(keyword)?.experimentalScore ?? null,
    [getNativeKdRecord],
  );
  const {
    filtersForm,
    values: filterValues,
    resetFilters: resetLocalFilters,
  } = useLocalKeywordFilters();
  const uiState = useKeywordUiState(
    Object.values(filterValues).some((v) => v.trim() !== ""),
  );
  const {
    selectedRows,
    setSelectedRows,
    clearSelection,
    toggleRowSelection,
    toggleAllRows,
  } = useKeywordSelection();
  const {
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
  } = useKeywordSerpAnalysis(
    input.projectId,
    locationCode,
    !separateMarketMetrics,
  );

  const {
    history,
    isLoaded: historyLoaded,
    addSearch,
    removeHistoryItem,
  } = useSearchHistory(input.projectId);

  const {
    rows: discoveryRows,
    hasSearched,
    lastSearchError,
    lastResultSource,
    lastUsedFallback,
    lastSearchKeyword,
    lastSearchLocationCode,
    researchError,
    researchMutationError,
    researchQuery,
    searchedKeyword,
    isLoading,
    retryResearch,
  } = useKeywordResearchData(
    {
      projectId: input.projectId,
      keywordInput: input.keywordInput,
      locationCode,
      displayedLocationCode,
      resultLimit: input.resultLimit,
      mode: input.keywordMode,
      clickstream: input.clickstream,
    },
    addSearch,
  );
  const setSearchParams = useKeywordSearchParams();
  const saveMutation = useKeywordSaveMutation(input.projectId);

  const activeSearchKey = input.keywordInput.trim()
    ? buildKeywordSearchKey({
        keyword: input.keywordInput,
        locationCode,
        resultLimit: input.resultLimit,
        mode: input.keywordMode,
        clickstream: input.clickstream,
      })
    : null;
  const marketMetrics = useKeywordMarketMetrics({
    projectId: input.projectId,
    locationCode: displayedLocationCode,
    keyword: searchedKeyword,
    searchKey: activeSearchKey,
    discoveryRows,
  });
  const rawRows = separateMarketMetrics ? marketMetrics.rows : discoveryRows;

  // 0-credit cache-only Mangools KD hydration (exact market scope). Runs
  // after the initial research / on reload for rows whose preferred SE
  // Ranking difficulty is missing, plus the searched seed keyword. It never
  // contacts the Mangools API and never overwrites a non-null SE Ranking KD.
  const cachedMangoolsKd = useCachedMangoolsKd({
    projectId: input.projectId,
    locationCode: displayedLocationCode,
    languageCode: marketLanguage,
    rows: rawRows,
    extraKeywords: searchedKeyword ? [searchedKeyword] : [],
    enabled: Boolean(searchedKeyword),
  });

  const {
    calculateKdKeyword,
    setCalculateKdKeyword,
    handleCalculateKdSuccess,
    onCalculateKd,
    rows: kdRows,
    seedOverview: onDemandSeedOverview,
    onDemandKdMap,
  } = useOnDemandKd(rawRows, {
    hydratedFromCache: cachedMangoolsKd ?? null,
    seedOverview: separateMarketMetrics
      ? (marketMetrics.seedQuery.data ?? null)
      : null,
  });
  // Hydrated exact-keyword overview; falls back to the raw seed payload
  // when no Mangools cache entry exists for the searched keyword.
  const kdSeedOverview =
    onDemandSeedOverview ?? marketMetrics.seedQuery.data ?? null;

  const {
    rows,
    seedOverview,
    mergedKgrMap,
    checkCandidates: kgrCheckCandidates,
    forceRefreshModal: kgrForceRefresh,
    openCheckKgr,
    closeCheckKgr,
    handleCheckKgrSuccess,
  } = useKgrEnrichment({
    projectId: input.projectId,
    locationCode: displayedLocationCode,
    languageCode: marketLanguage,
    rawRows: kdRows,
    seedOverview: kdSeedOverview,
    searchedKeyword,
  });

  const previousSearchKeyRef = useRef<string | null>(null);
  const handledSerpSearchKeyRef = useRef<string | null>(null);

  const clearActiveKeywordResult = useCallback(() => {
    clearSelection();
    uiState.setSelectedKeyword(null);
    setSerpKeyword(null);
    setSerpPage(0);
  }, [clearSelection, setSerpKeyword, setSerpPage, uiState]);

  const onFormSubmit = input.onFormSubmit;
  const controlsForm = useKeywordControlsForm(
    {
      ...input,
      locationCode: displayedLocationCode,
      getOpenKeywordTabs: input.getOpenKeywordTabs,
      keywordTabsLimit: input.keywordTabsLimit,
    },
    (value) => {
      setPreferredLocationCode(value.locationCode);
      onFormSubmit(value);
    },
  );

  // The URL is the source of truth for paid keyword research queries. This
  // effect only resets UI state around a new query key; TanStack Query owns the
  // actual fetch, cache, dedupe, and error lifecycle.
  useEffect(() => {
    if (activeSearchKey === previousSearchKeyRef.current) return;
    previousSearchKeyRef.current = activeSearchKey;
    handledSerpSearchKeyRef.current = null;

    clearActiveKeywordResult();
  }, [activeSearchKey, clearActiveKeywordResult]);

  useEffect(() => {
    if (separateMarketMetrics || !activeSearchKey || !researchQuery.isSuccess)
      return;
    if (handledSerpSearchKeyRef.current === activeSearchKey) return;

    handledSerpSearchKeyRef.current = activeSearchKey;
    setSerpKeyword(rows.length > 0 ? searchedKeyword : null);
    setSerpPage(0);
  }, [
    activeSearchKey,
    researchQuery.isSuccess,
    separateMarketMetrics,
    rows.length,
    searchedKeyword,
    setSerpKeyword,
    setSerpPage,
  ]);

  const { filteredRows, activeFilterCount } = useKeywordFiltering({
    rows,
    filters: filterValues,
    sortField: input.sortField,
    sortDir: input.sortDir,
    preferMarketMetrics: separateMarketMetrics,
    measuredOnly: separateMarketMetrics && measuredOnly,
    getNativeKdScore,
  });

  const { showApproximateMatchNotice, overviewKeyword } =
    useKeywordOverviewState({
      rows,
      searchedKeyword,
      selectedKeyword: uiState.selectedKeyword,
      hasSearched,
      isLoading,
      lastSearchError,
      keywordMode: input.keywordMode,
    });

  const retrySearch = useCallback(() => {
    void retryResearch();
  }, [retryResearch]);

  const resetFilters = () => {
    resetLocalFilters();
    setMeasuredOnly(false);
  };

  const handleSearchSubmit = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      void controlsForm.handleSubmit();
    },
    [controlsForm],
  );

  const toggleSort = useCallback(
    (field: SortField) => {
      setSearchParams(getNextSortParams(input.sortField, input.sortDir, field));
    },
    [input.sortDir, input.sortField, setSearchParams],
  );

  const { handleSaveKeywords, confirmSave, exportCsv, sheetsExportRows } =
    useSaveAndExportActions({
      selectedRows,
      rows,
      filteredRows,
      input,
      saveKeywordsMutate: saveMutation.mutate,
      setShowSaveDialog: uiState.setShowSaveDialog,
    });

  const handleToggleAllRows = () => {
    toggleAllRows(filteredRows.map((row) => row.keyword));
  };

  const openCheckKgrSelected = useCallback(() => {
    const selected = filteredRows.filter((row) =>
      selectedRows.has(row.keyword),
    );
    const items = (selected.length > 0 ? selected : filteredRows).map(
      rowToKgrCandidate,
    );
    openCheckKgr(items);
  }, [filteredRows, openCheckKgr, selectedRows]);

  const openNativeKdSingle = useCallback((keyword: string) => {
    const trimmed = keyword.trim();
    if (trimmed) setNativeKdModalKeywords([trimmed]);
  }, []);

  const openNativeKdSelected = useCallback(() => {
    const selected = filteredRows.filter((row) =>
      selectedRows.has(row.keyword),
    );
    const kws = (
      selected.length > 0 ? selected : filteredRows.slice(0, 10)
    ).map((row) => row.keyword);
    if (kws.length > 0) setNativeKdModalKeywords(kws);
  }, [filteredRows, selectedRows]);

  const analyzeSerp = (keyword: string) => {
    setSerpKeyword(keyword);
    setSerpPage(0);
    uiState.setMobileTab("serp");
  };

  const handleRowClick = (row: KeywordResearchRow) => {
    captureClientEvent("keyword_research:serp_open");
    uiState.setSelectedKeyword(row);
    setSerpKeyword(row.keyword);
    setSerpPage(0);
  };

  return {
    projectId: input.projectId,
    activeFilterCount,
    activeSerpKeyword,
    analyzeSerp,
    confirmSave,
    controlsForm,
    exportCsv,
    sheetsExportRows,
    filteredRows,
    filtersForm,
    handleRowClick,
    handleSaveKeywords,
    handleSearchSubmit,
    hasSearched,
    history,
    historyLoaded,
    isLoading,
    lastResultSource,
    lastSearchError,
    lastSearchKeyword,
    lastSearchLocationCode,
    lastUsedFallback,
    marketLanguage,
    marketMetrics,
    seedOverview,
    measuredCount: separateMarketMetrics
      ? rows.filter(hasKeywordMarketMetrics).length
      : 0,
    measuredOnly,
    mobileTab: uiState.mobileTab,
    overviewKeyword,
    removeHistoryItem,
    researchError,
    researchMutationError,
    retrySearch,
    researchDiagnostics: researchQuery.data?.diagnostics,
    resetFilters,
    rows,
    searchedKeyword,
    selectedRows,
    separateMarketMetrics,
    serpError,
    serpErrorCorrelationId,
    serpLoading,
    serpPage,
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
    setMobileTab: uiState.setMobileTab,
    setMeasuredOnly,
    setSelectedRows,
    setSerpPage,
    setShowFilters: uiState.setShowFilters,
    setShowSaveDialog: uiState.setShowSaveDialog,
    showApproximateMatchNotice,
    showFilters: uiState.showFilters,
    showSaveDialog: uiState.showSaveDialog,
    sortDir: input.sortDir,
    sortField: input.sortField,
    toggleAllRows: handleToggleAllRows,
    toggleRowSelection,
    toggleSort,
    calculateKdKeyword,
    setCalculateKdKeyword,
    onCalculateKd,
    handleCalculateKdSuccess,
    onDemandKdMap,
    mergedKgrMap,
    kgrCheckCandidates,
    kgrForceRefresh,
    openCheckKgr,
    openCheckKgrSelected,
    closeCheckKgr,
    handleCheckKgrSuccess,
    nativeKd,
    nativeKdMarket,
    nativeKdLanguage,
    nativeKdModalKeywords,
    setNativeKdModalKeywords,
    nativeKdInspectRecord,
    setNativeKdInspectRecord,
    getNativeKdRecord,
    openNativeKdSingle,
    openNativeKdSelected,
    SERP_PAGE_SIZE,
  };
}
