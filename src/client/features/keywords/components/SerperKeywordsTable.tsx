import type { ProjectRelevanceCategory } from "@/server/features/keywords/services/research/project-relevance";
import type { UnifiedKeywordItem } from "@/server/features/keywords/services/research/unified-discovery";
import type { KeywordResearchRow } from "@/types/keywords";
import type {
  KeywordSavedStatus,
  KeywordTrackedStatus,
} from "@/client/features/keywords/hooks/useKeywordSavedTrackedStatus";
import { statusKeywordKey } from "@/client/features/keywords/hooks/useKeywordSavedTrackedStatus";
import { SortHeader } from "./DisplayPrimitives";
import {
  SerperProvenanceDetails,
  getRowProvenance,
} from "./SerperProvenanceDetails";
import { SerperKeywordsMobileCard } from "./SerperKeywordsMobileCard";
import {
  isUnifiedDiscoveryItem,
  KeywordStatusBadges,
  renderSerperMetricValue,
  SerperKeywordRowActions,
  sortSerperRows,
  type SerperSortDir,
  type SerperSortField,
} from "./SerperRowAtoms";
import {
  CATEGORY_BADGE_STYLE,
  CATEGORY_LABEL,
  parseCategoryOverride,
} from "./serperCategoryLabels";

export {
  isUnifiedDiscoveryItem,
  sortSerperRows,
  compareSerperRows,
  renderSerperMetricValue,
  KeywordStatusBadges,
  SerperKeywordRowActions,
} from "./SerperRowAtoms";
export type { SerperSortField, SerperSortDir } from "./SerperRowAtoms";

type UnifiedRow = UnifiedKeywordItem | KeywordResearchRow;

type Props = {
  rows: Array<UnifiedRow>;
  selectedKeywords: Set<string>;
  fromCache: boolean;
  fetchedAt: string | null;
  isOverriding: boolean;
  isSaving?: boolean;
  savedStatusByKeyword?: Map<string, KeywordSavedStatus>;
  trackedStatusByKeyword?: Map<string, KeywordTrackedStatus>;
  sortField: SerperSortField;
  sortDir: SerperSortDir;
  onToggleSort: (field: SerperSortField) => void;
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
  onToggleSelectAll: () => void;
  onToggleKeyword: (keyword: string) => void;
  onOverrideCategory: (
    keyword: string,
    category: ProjectRelevanceCategory | null,
  ) => void;
  onSaveKeyword: (keyword: string) => void;
  onCalculateKd: (keyword: string) => void;
  onAddToRankTracking: (keyword: string) => void;
  onEnrichKeyword: (keyword: string) => void;
};

function RelevanceCell({
  unified,
  cat,
  keyword,
  isOverriding,
  onOverrideCategory,
}: {
  unified: UnifiedKeywordItem | null;
  cat: ProjectRelevanceCategory;
  keyword: string;
  isOverriding: boolean;
  onOverrideCategory: Props["onOverrideCategory"];
}) {
  return (
    <div className="min-w-0 space-y-1">
      <span
        className={`badge badge-xs ${CATEGORY_BADGE_STYLE[cat]}`}
        title={unified?.relevanceExplanation ?? ""}
      >
        {CATEGORY_LABEL[cat]}
      </span>
      {unified && (
        <select
          aria-label={`Override relevance for ${keyword}`}
          className="select select-bordered select-xs h-6 min-h-6 max-w-32 text-[10px]"
          value={unified.relevanceOverridden ? cat : ""}
          disabled={isOverriding}
          onChange={(e) =>
            onOverrideCategory(keyword, parseCategoryOverride(e.target.value))
          }
        >
          <option value="">Auto</option>
          <option value="direct_commercial">Direct Commercial</option>
          <option value="transactional">Transactional</option>
          <option value="informational">Informational</option>
          <option value="broader_topical">Broader</option>
          <option value="low_relevance">Low Relevance</option>
        </select>
      )}
      {unified?.relevanceExplanation && (
        <div className="text-[10px] text-base-content/55 break-words">
          {unified.relevanceExplanation}
        </div>
      )}
    </div>
  );
}

const HEAD_CELL = "bg-base-200/60 text-base-content/70 align-top";

export function SerperKeywordsTable({
  rows,
  selectedKeywords,
  fromCache,
  fetchedAt,
  isOverriding,
  isSaving = false,
  savedStatusByKeyword,
  trackedStatusByKeyword,
  sortField,
  sortDir,
  onToggleSort,
  allVisibleSelected,
  someVisibleSelected,
  onToggleSelectAll,
  onToggleKeyword,
  onOverrideCategory,
  onSaveKeyword,
  onCalculateKd,
  onAddToRankTracking,
  onEnrichKeyword,
}: Props) {
  if (rows.length === 0) return null;

  const renderRow = (row: UnifiedRow) => {
    const unified = isUnifiedDiscoveryItem(row) ? row : null;
    const cat = unified?.projectRelevanceCategory ?? "unknown";
    const savedStatus = savedStatusByKeyword?.get(
      statusKeywordKey(row.keyword),
    );
    const trackedStatus = trackedStatusByKeyword?.get(
      statusKeywordKey(row.keyword),
    );
    return (
      <>
        <td>
          <input
            type="checkbox"
            aria-label={`Select ${row.keyword}`}
            className="checkbox checkbox-xs"
            checked={selectedKeywords.has(row.keyword)}
            onChange={() => onToggleKeyword(row.keyword)}
          />
        </td>
        <td dir="auto" className="font-medium min-w-0 max-w-72">
          <bdi className="break-words">{row.keyword}</bdi>
          {unified?.isSeedKeyword && (
            <span className="badge badge-primary badge-outline badge-xs ms-1.5">
              Seed
            </span>
          )}
          <div className="mt-1">
            <KeywordStatusBadges
              keyword={row.keyword}
              savedStatus={savedStatus}
              trackedStatus={trackedStatus}
            />
          </div>
        </td>
        <td className="min-w-0">
          <RelevanceCell
            unified={unified}
            cat={cat}
            keyword={row.keyword}
            isOverriding={isOverriding}
            onOverrideCategory={onOverrideCategory}
          />
        </td>
        <td className="text-end text-base-content/70">
          {renderSerperMetricValue(row.searchVolume)}
        </td>
        <td className="text-end text-base-content/70">
          {renderSerperMetricValue(row.keywordDifficulty)}
        </td>
        <td className="text-end text-base-content/70">
          {renderSerperMetricValue(
            row.cpc === null || row.cpc === undefined
              ? null
              : Number(row.cpc.toFixed(2)),
          )}
        </td>
        <td className="text-[11px] text-base-content/60 min-w-0">
          <SerperProvenanceDetails
            keyword={row.keyword}
            data={getRowProvenance(row)}
            fromCache={fromCache}
            fetchedAt={fetchedAt}
          />
        </td>
        <td className="min-w-0">
          <SerperKeywordRowActions
            keyword={row.keyword}
            savedStatus={savedStatus}
            trackedStatus={trackedStatus}
            isSaving={isSaving}
            onSave={onSaveKeyword}
            onCalculateKd={onCalculateKd}
            onAddToRankTracking={onAddToRankTracking}
            onEnrich={onEnrichKeyword}
          />
        </td>
      </>
    );
  };

  return (
    <div data-testid="serper-keywords-table">
      {/* Desktop table (>=sm): horizontally scrollable, never overflows page. */}
      <div className="hidden sm:block min-w-0 overflow-x-auto rounded-lg border border-base-200">
        <table className="table table-xs w-full">
          <thead>
            <tr className={HEAD_CELL}>
              <th>
                <input
                  type="checkbox"
                  aria-label="Select all visible keywords"
                  className="checkbox checkbox-xs"
                  checked={allVisibleSelected}
                  ref={(el) => {
                    if (el) {
                      el.indeterminate =
                        someVisibleSelected && !allVisibleSelected;
                    }
                  }}
                  onChange={onToggleSelectAll}
                  data-testid="serper-select-all"
                />
              </th>
              <th>
                <SortHeader
                  label="Keyword"
                  field="keyword"
                  current={sortField}
                  dir={sortDir}
                  onToggle={onToggleSort}
                />
              </th>
              <th>
                <SortHeader
                  label="Relevance / Override"
                  field="relevance"
                  current={sortField}
                  dir={sortDir}
                  onToggle={onToggleSort}
                />
              </th>
              <th className="text-end">
                <SortHeader
                  label="Volume"
                  field="searchVolume"
                  current={sortField}
                  dir={sortDir}
                  onToggle={onToggleSort}
                />
              </th>
              <th className="text-end">
                <SortHeader
                  label="KD"
                  field="keywordDifficulty"
                  current={sortField}
                  dir={sortDir}
                  onToggle={onToggleSort}
                />
              </th>
              <th className="text-end">
                <SortHeader
                  label="CPC"
                  field="cpc"
                  current={sortField}
                  dir={sortDir}
                  onToggle={onToggleSort}
                />
              </th>
              <th>Provenance</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.keyword}
                className="hover:bg-base-200/30 align-top"
                data-testid={`serper-row-${row.keyword}`}
              >
                {renderRow(row)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile cards (<sm) */}
      <div className="sm:hidden flex flex-col gap-2">
        {rows.map((row) => (
          <SerperKeywordsMobileCard
            key={row.keyword}
            row={row}
            selectedKeywords={selectedKeywords}
            fromCache={fromCache}
            fetchedAt={fetchedAt}
            isOverriding={isOverriding}
            isSaving={isSaving}
            savedStatus={savedStatusByKeyword?.get(
              statusKeywordKey(row.keyword),
            )}
            trackedStatus={trackedStatusByKeyword?.get(
              statusKeywordKey(row.keyword),
            )}
            onToggleKeyword={onToggleKeyword}
            onOverrideCategory={onOverrideCategory}
            onSaveKeyword={onSaveKeyword}
            onCalculateKd={onCalculateKd}
            onAddToRankTracking={onAddToRankTracking}
            onEnrichKeyword={onEnrichKeyword}
          />
        ))}
      </div>
    </div>
  );
}
