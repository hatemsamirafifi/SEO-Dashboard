import { useMemo } from "react";
import {
  createColumnHelper,
  type ColumnDef,
  type RowSelectionState,
} from "@tanstack/react-table";
import {
  AppDataTable,
  makeSelectionColumn,
  useAppTable,
  useSelectionAnchor,
} from "@/client/components/table/AppDataTable";
import {
  IntentBadge,
  KeywordDifficultyCell,
  KgrCell,
  NativeKdCell,
  SortHeader,
  cpcConversionTooltip,
  type SortDir,
  type SortField,
} from "@/client/features/keywords/components";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";
import { formatNumber } from "@/client/features/keywords/utils";
import type { KeywordResearchRow } from "@/types/keywords";
import { EmptyFilterResults } from "./keywordResearchFilters";
import { KeywordRowSources } from "./KeywordResearchSources";

type Props = {
  activeFilterCount: number;
  filteredRows: KeywordResearchRow[];
  overviewKeyword: KeywordResearchRow | null;
  selectedRows: Set<string>;
  setSelectedRows: (rows: Set<string>) => void;
  sortDir: SortDir;
  sortField: SortField;
  toggleSort: (field: SortField) => void;
  resetFilters: () => void;
  handleRowClick: (row: KeywordResearchRow) => void;
  onCalculateKd?: (keyword: string) => void;
  onCheckKgr?: (row: KeywordResearchRow) => void;
  getNativeKdRecord?: (keyword: string) => NativeKdRetainedRecord | null;
  onCalculateNativeKd?: (keyword: string) => void;
  onInspectNativeKd?: (record: NativeKdRetainedRecord) => void;
};

const keywordColumnHelper = createColumnHelper<KeywordResearchRow>();

export function KeywordResearchDesktopTable({
  activeFilterCount,
  filteredRows,
  overviewKeyword,
  selectedRows,
  setSelectedRows,
  sortDir,
  sortField,
  toggleSort,
  resetFilters,
  handleRowClick,
  onCalculateKd,
  onCheckKgr,
  getNativeKdRecord,
  onCalculateNativeKd,
  onInspectNativeKd,
}: Props) {
  const selectAnchorRef = useSelectionAnchor();
  const rowSelection = useMemo<RowSelectionState>(
    () =>
      Object.fromEntries(
        [...selectedRows].map((keyword) => [keyword, true]),
      ) as RowSelectionState,
    [selectedRows],
  );
  const columns = useMemo<ColumnDef<KeywordResearchRow>[]>(
    () => [
      makeSelectionColumn<KeywordResearchRow>(selectAnchorRef),
      keywordColumnHelper.accessor("keyword", {
        header: () => (
          <SortHeader
            label="Keyword"
            field="keyword"
            current={sortField}
            dir={sortDir}
            onToggle={toggleSort}
            className="min-w-48 md:min-w-0"
          />
        ),
        cell: ({ row }) => (
          <div className="min-w-48">
            <div className="flex items-center gap-1.5">
              <span
                dir="auto"
                className="whitespace-normal break-words font-medium"
                title={row.original.keyword}
              >
                {row.original.keyword}
              </span>
              {row.original.matchType === "exact" ? (
                <span className="badge badge-success badge-outline badge-xs shrink-0">
                  Exact
                </span>
              ) : row.original.isWeaklyRelated ? (
                <span
                  className="badge badge-warning badge-outline badge-xs shrink-0"
                  title="Weakly related cross-language keyword"
                >
                  Weak match
                </span>
              ) : null}
            </div>
            <KeywordRowSources row={row.original} />
          </div>
        ),
        meta: {
          headerClassName: "min-w-48 md:min-w-0",
          cellClassName: "min-w-48 md:min-w-0",
        },
      }),
      keywordColumnHelper.accessor("searchVolume", {
        header: () => (
          <SortHeader
            label="Volume"
            field="searchVolume"
            current={sortField}
            dir={sortDir}
            onToggle={toggleSort}
            className="justify-end"
          />
        ),
        cell: ({ getValue }) => formatNumber(getValue()),
        meta: {
          headerClassName: "text-right",
          cellClassName:
            "whitespace-nowrap text-right tabular-nums text-base-content/70",
        },
      }),
      keywordColumnHelper.accessor("cpc", {
        header: () => (
          <SortHeader
            label="CPC"
            helpText="Cost per click. Keyword Planner values are display-converted from the provider currency by the independent SEO currency engine (see provenance for the original)."
            field="cpc"
            current={sortField}
            dir={sortDir}
            onToggle={toggleSort}
            className="justify-end"
          />
        ),
        cell: ({ row }) => {
          const value = row.original.cpc;
          if (value == null) return "—";
          const text = [value.toFixed(2), row.original.cpcCurrencyCode]
            .filter(Boolean)
            .join(" ");
          return (
            <span title={cpcConversionTooltip(row.original) ?? undefined}>
              {text}
            </span>
          );
        },
        meta: {
          headerClassName: "text-right",
          cellClassName:
            "whitespace-nowrap text-right tabular-nums text-base-content/70",
        },
      }),
      keywordColumnHelper.accessor("competition", {
        header: () => (
          <SortHeader
            label="Comp."
            helpText="Paid-search competition (0–1). Higher values indicate more advertiser competition."
            field="competition"
            current={sortField}
            dir={sortDir}
            onToggle={toggleSort}
            className="justify-end"
          />
        ),
        cell: ({ getValue }) => {
          const value = getValue();
          return value == null ? "—" : value.toFixed(2);
        },
        meta: {
          headerClassName: "text-right",
          cellClassName:
            "whitespace-nowrap text-right tabular-nums text-base-content/70",
        },
      }),
      keywordColumnHelper.accessor("keywordDifficulty", {
        header: () => (
          <SortHeader
            label="KD"
            helpText="Organic ranking difficulty (0-100): higher means harder to reach Google's top 10."
            field="keywordDifficulty"
            current={sortField}
            dir={sortDir}
            onToggle={toggleSort}
            className="justify-end"
          />
        ),
        cell: ({ row }) => (
          <KeywordDifficultyCell
            row={row.original}
            onCalculateKd={onCalculateKd}
          />
        ),
        meta: { headerClassName: "text-right", cellClassName: "text-right" },
      }),
      keywordColumnHelper.accessor((row) => row.kgr?.kgr ?? null, {
        id: "kgr",
        header: () => (
          <SortHeader
            label="KGR"
            helpText="Keyword Golden Ratio: allintitle results divided by monthly search volume (volume 1–250). <= 0.25 Golden, <= 1.00 Moderate, > 1.00 High Competition. Estimated heuristic, not a Google ranking factor."
            field="kgr"
            current={sortField}
            dir={sortDir}
            onToggle={toggleSort}
            className="justify-end"
          />
        ),
        cell: ({ row }) => (
          <KgrCell
            kgr={row.original.kgr}
            keyword={row.original.keyword}
            onCheckKgr={onCheckKgr ? () => onCheckKgr(row.original) : undefined}
          />
        ),
        meta: { headerClassName: "text-right", cellClassName: "text-right" },
      }),
      keywordColumnHelper.display({
        id: "nativeKd",
        header: () => (
          <SortHeader
            label="Native KD"
            helpText="Experimental SERP Competition (unvalidated). Separate from Mangools KD, SE Ranking KD, and KGR. Manual calculation only; Engine C remains inactive_blocked."
            field="nativeKd"
            current={sortField}
            dir={sortDir}
            onToggle={toggleSort}
            className="justify-end"
          />
        ),
        cell: ({ row }) => (
          <NativeKdCell
            keyword={row.original.keyword}
            record={
              getNativeKdRecord ? getNativeKdRecord(row.original.keyword) : null
            }
            onCalculate={(kw) => onCalculateNativeKd?.(kw)}
            onInspect={(record) => onInspectNativeKd?.(record)}
          />
        ),
        meta: { headerClassName: "text-right", cellClassName: "text-right" },
      }),
      keywordColumnHelper.accessor("intent", {
        header: "Intent",
        cell: ({ getValue }) => <IntentBadge intent={getValue()} />,
        meta: {
          headerClassName: "text-center",
          cellClassName: "whitespace-nowrap text-center",
        },
      }),
    ],
    [
      getNativeKdRecord,
      onCalculateKd,
      onCalculateNativeKd,
      onCheckKgr,
      onInspectNativeKd,
      selectAnchorRef,
      sortDir,
      sortField,
      toggleSort,
    ],
  );
  const table = useAppTable({
    data: filteredRows,
    columns,
    state: { rowSelection },
    onRowSelectionChange: (updater) => {
      const next =
        typeof updater === "function" ? updater(rowSelection) : updater;
      setSelectedRows(
        new Set(
          Object.entries(next)
            .filter(([, selected]) => selected)
            .map(([keyword]) => keyword),
        ),
      );
    },
    getRowId: (row) => row.keyword,
    enableRowSelection: true,
  });

  return (
    <div className="flex-1 min-h-0">
      {filteredRows.length === 0 ? (
        <EmptyFilterResults
          activeFilterCount={activeFilterCount}
          resetFilters={resetFilters}
        />
      ) : (
        <AppDataTable
          table={table}
          className="table table-xs min-w-max md:w-full"
          wrapperClassName="h-full overflow-auto"
          getRowProps={(row) => ({
            className: `cursor-pointer border-b border-base-200 hover:bg-base-200/50 ${
              overviewKeyword?.keyword === row.original.keyword
                ? "bg-primary/5 border-l-2 border-l-primary"
                : ""
            }`,
            onClick: () => handleRowClick(row.original),
          })}
        />
      )}
    </div>
  );
}
