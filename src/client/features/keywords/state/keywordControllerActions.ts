import { useMemo } from "react";
import { toast } from "sonner";
import { buildCsv, type CsvValue, downloadCsv } from "@/client/lib/csv";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import { captureClientEvent } from "@/client/lib/posthog";
import type { KeywordResearchRow } from "@/types/keywords";
import type { SaveKeywordsInput } from "@/types/schemas/keywords";
import type { SortDir, SortField } from "@/client/features/keywords/components";
import type {
  KeywordMode,
  ResultLimit,
} from "@/client/features/keywords/keywordResearchTypes";
import type { KeywordResearchControllerInput } from "./useKeywordResearchController";

export const KEYWORD_RESEARCH_HEADERS = [
  "Keyword",
  "Volume",
  "CPC",
  "Competition",
  "Score",
  "Intent",
  "Sources",
  "CPC currency",
  "Original CPC",
  "Original currency",
  "Display currency",
  "Exchange rate",
  "FX source",
  "Conversion status",
  "KGR",
  "KGR Classification",
  "KGR Status",
  "Allintitle Count",
  "Count Provider",
  "Count Observed At",
  "Volume Provider",
  "Volume Observed At",
  "KGR Confidence",
  "KGR Outbound Query",
];

function extractKgrExportCells(row: KeywordResearchRow): CsvValue[] {
  const kgr = row.kgr ?? null;
  // Unrounded finite ratio only; an unavailable KGR stays "" (never 0) while
  // an explicit verified 0 (0 allintitle / positive volume) emits 0.
  const kgrValue = kgr?.kgr != null && Number.isFinite(kgr.kgr) ? kgr.kgr : "";
  const allintitleValue =
    kgr?.allintitleCount != null && Number.isFinite(kgr.allintitleCount)
      ? kgr.allintitleCount
      : "";
  return [
    kgrValue,
    kgr?.classification ?? "",
    kgr?.status ?? "",
    allintitleValue,
    kgr?.countProvenance?.provider ?? "",
    kgr?.countProvenance?.observedAt ?? "",
    kgr?.volumeProvenance?.source ?? row.attribution?.[0]?.source ?? "",
    kgr?.volumeProvenance?.observedAt ?? row.attribution?.[0]?.observedAt ?? "",
    kgr?.confidence ?? "",
    kgr?.countProvenance?.outboundQuery ?? "",
  ];
}

export function keywordResearchExportRow(row: KeywordResearchRow): CsvValue[] {
  const conversion = row.currencyConversion;
  const cpcProvenance = conversion?.metrics.averageCpc ?? null;
  // Original = the planner's provider-side amount. Backward compatible: the
  // 14 legacy/currency columns keep their positions, the 10 KGR provenance
  // columns are appended and stay empty for rows without KGR data.
  const originalCpc = row.averageCpcOriginal ?? "";
  const originalCurrency = row.sourceCurrencyCode ?? row.cpcCurrencyCode ?? "";
  const displayCurrency = row.displayCurrencyCode ?? "";
  const exchangeRate = cpcProvenance?.exchangeRate ?? "";
  const fxSource = cpcProvenance?.exchangeRateSource ?? "";
  const conversionStatus =
    cpcProvenance?.conversionStatus ??
    (originalCpc !== "" ? "unavailable" : "");
  return [
    row.keyword,
    row.searchVolume ?? "",
    row.cpc ?? "",
    row.competition ?? "",
    row.keywordDifficulty ?? "",
    row.intent,
    row.attribution?.map(({ source }) => source).join(", ") ?? "",
    row.cpcCurrencyCode ?? "",
    originalCpc,
    originalCurrency,
    displayCurrency,
    exchangeRate,
    fxSource,
    conversionStatus,
    ...extractKgrExportCells(row),
  ];
}

type SaveExportActionParams = {
  selectedRows: Set<string>;
  rows: KeywordResearchRow[];
  filteredRows: KeywordResearchRow[];
  input: KeywordResearchControllerInput;
  saveKeywordsMutate: (
    variables: SaveKeywordsInput,
    options: {
      onSuccess: () => void;
      onError: (error: unknown) => void;
    },
  ) => void;
  setShowSaveDialog: (show: boolean) => void;
};

export function parseKeywordInput(value: string) {
  return value
    .split(/[\n,]/)
    .map((keyword) => keyword.trim())
    .filter(Boolean);
}

/**
 * Stable identity for a keyword-research request. Used to dedup the
 * URL-driven search trigger against the form-submit path so the same
 * params don't fire two requests back-to-back.
 */
export function buildKeywordSearchKey(params: {
  keyword: string;
  locationCode: number | undefined;
  resultLimit: ResultLimit;
  mode: KeywordMode;
  clickstream: boolean;
}) {
  return [
    parseKeywordInput(params.keyword).join(""),
    params.locationCode,
    params.resultLimit,
    params.mode,
    params.clickstream ? "cs" : "",
  ].join("|");
}

export function getNextSortParams(
  currentField: SortField,
  currentDirection: SortDir,
  targetField: SortField,
): { sort: SortField; order: SortDir } {
  if (currentField !== targetField) {
    return { sort: targetField, order: "desc" };
  }

  return {
    sort: currentField,
    order: currentDirection === "asc" ? "desc" : "asc",
  };
}

export function useSaveAndExportActions(params: SaveExportActionParams) {
  const {
    selectedRows,
    rows,
    filteredRows,
    input,
    saveKeywordsMutate,
    setShowSaveDialog,
  } = params;

  const handleSaveKeywords = () => {
    if (selectedRows.size === 0) {
      toast.error("Select at least one keyword first");
      return;
    }
    setShowSaveDialog(true);
  };

  const confirmSave = () => {
    const metrics = rows
      .filter(
        (row) =>
          selectedRows.has(row.keyword) &&
          (!row.attribution || row.attribution[0]?.source === "seranking"),
      )
      .map((row) => ({
        keyword: row.keyword,
        searchVolume: row.searchVolume,
        cpc: row.cpc,
        competition: row.competition,
        keywordDifficulty: row.keywordDifficulty,
        intent: row.intent,
        monthlySearches: row.trend,
      }));

    saveKeywordsMutate(
      {
        projectId: input.projectId,
        keywords: [...selectedRows],
        locationCode: input.locationCode,
        metrics,
      },
      {
        onSuccess: () => {
          captureClientEvent("keyword:save", {
            source_feature: "keyword_research",
            keyword_count: selectedRows.size,
          });
          toast.success(`Saved ${selectedRows.size} keywords`);
          setShowSaveDialog(false);
        },
        onError: (error: unknown) => {
          toast.error(getStandardErrorMessage(error, "Save failed."));
        },
      },
    );
  };

  const sheetsExportRows: CsvValue[][] = useMemo(
    () => filteredRows.map(keywordResearchExportRow),
    [filteredRows],
  );

  const exportCsv = () => {
    if (sheetsExportRows.length === 0) {
      toast.error("No data to export");
      return;
    }
    downloadKeywordResearchCsv(sheetsExportRows);
    captureClientEvent("data:export", {
      source_feature: "keyword_research",
      result_count: sheetsExportRows.length,
    });
  };

  return { handleSaveKeywords, confirmSave, exportCsv, sheetsExportRows };
}

export function downloadKeywordResearchCsv(rows: CsvValue[][]) {
  // CSV file keeps cents-formatted CPC/competition for human readability.
  const csvRows = rows.map((row) =>
    row.map((cell, idx) =>
      (idx === 2 || idx === 3) && typeof cell === "number"
        ? cell.toFixed(2)
        : cell,
    ),
  );
  downloadCsv(
    "keyword-research.csv",
    buildCsv(KEYWORD_RESEARCH_HEADERS, csvRows),
  );
}
