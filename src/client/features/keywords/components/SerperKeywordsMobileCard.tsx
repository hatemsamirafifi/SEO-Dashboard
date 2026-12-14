import type { ProjectRelevanceCategory } from "@/server/features/keywords/services/research/project-relevance";
import type { UnifiedKeywordItem } from "@/server/features/keywords/services/research/unified-discovery";
import { resolveRowKdProvenance } from "@/shared/kd-provenance";
import type { KeywordResearchRow } from "@/types/keywords";
import type {
  KeywordSavedStatus,
  KeywordTrackedStatus,
} from "@/client/features/keywords/hooks/useKeywordSavedTrackedStatus";
import {
  SerperProvenanceDetails,
  getRowProvenance,
} from "./SerperProvenanceDetails";
import { SerperKeywordRowActions } from "./SerperRowAtoms";
import {
  CATEGORY_BADGE_STYLE,
  CATEGORY_LABEL,
  parseCategoryOverride,
} from "./serperCategoryLabels";
import {
  KeywordStatusBadges,
  renderSerperMetricValue,
  isUnifiedDiscoveryItem,
} from "./SerperRowAtoms";

type Props = {
  row: UnifiedKeywordItem | KeywordResearchRow;
  selectedKeywords: Set<string>;
  fromCache: boolean;
  fetchedAt: string | null;
  isOverriding: boolean;
  isSaving: boolean;
  savedStatus: KeywordSavedStatus | undefined;
  trackedStatus: KeywordTrackedStatus | undefined;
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

/** Overflow-free card replacement for the desktop table below the `sm` breakpoint. */
export function SerperKeywordsMobileCard({
  row,
  selectedKeywords,
  fromCache,
  fetchedAt,
  isOverriding,
  isSaving,
  savedStatus,
  trackedStatus,
  onToggleKeyword,
  onOverrideCategory,
  onSaveKeyword,
  onCalculateKd,
  onAddToRankTracking,
  onEnrichKeyword,
}: Props) {
  const unified = isUnifiedDiscoveryItem(row) ? row : null;
  const cat = unified?.projectRelevanceCategory ?? "unknown";
  return (
    <div
      className="rounded-lg border border-base-200 bg-base-100 p-2.5 space-y-2 min-w-0"
      data-testid={`serper-card-${row.keyword}`}
    >
      <div className="flex items-start justify-between gap-2 min-w-0">
        <label className="flex items-start gap-2 min-w-0 flex-1">
          <input
            type="checkbox"
            aria-label={`Select ${row.keyword}`}
            className="checkbox checkbox-xs mt-0.5"
            checked={selectedKeywords.has(row.keyword)}
            onChange={() => onToggleKeyword(row.keyword)}
          />
          <span
            dir="auto"
            className="font-medium text-sm break-words min-w-0 text-start"
          >
            <bdi>{row.keyword}</bdi>
            {unified?.isSeedKeyword && (
              <span className="badge badge-primary badge-outline badge-xs ms-1.5">
                Seed
              </span>
            )}
          </span>
        </label>
        <SerperProvenanceDetails
          keyword={row.keyword}
          data={getRowProvenance(row)}
          fromCache={fromCache}
          fetchedAt={fetchedAt}
        />
      </div>
      <KeywordStatusBadges
        keyword={row.keyword}
        savedStatus={savedStatus}
        trackedStatus={trackedStatus}
      />
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-base-content/70">
        <span className="text-start">
          Volume: {renderSerperMetricValue(row.searchVolume)}
        </span>
        <span className="text-start inline-flex items-center gap-1 flex-wrap">
          KD: {renderSerperMetricValue(row.keywordDifficulty)}
          {(() => {
            const kdRow = row as KeywordResearchRow;
            const resolved = resolveRowKdProvenance({
              keywordDifficulty: row.keywordDifficulty,
              metricSources: kdRow.metricSources,
              difficultySources: kdRow.difficultySources,
              selectedDifficultySource: kdRow.selectedDifficultySource,
              mangoolsDifficulty: kdRow.mangoolsDifficulty,
            });
            return resolved.difficulty !== null ? (
              <span className="badge badge-ghost badge-xs text-[9px]">
                {resolved.sourceLabel}
              </span>
            ) : (
              <span
                className="text-[10px] text-base-content/45"
                title="Difficulty unavailable — Engine C is inactive_blocked"
              >
                (Unavailable)
              </span>
            );
          })()}
        </span>
        <span className="text-start">
          CPC:{" "}
          {renderSerperMetricValue(
            row.cpc === null || row.cpc === undefined
              ? null
              : Number(row.cpc.toFixed(2)),
          )}
        </span>
      </div>
      <div className="min-w-0 space-y-1">
        <span className={`badge badge-xs ${CATEGORY_BADGE_STYLE[cat]}`}>
          {CATEGORY_LABEL[cat]}
        </span>
        {unified && (
          <select
            aria-label={`Override relevance for ${row.keyword}`}
            className="select select-bordered select-xs h-6 min-h-6 max-w-32 text-[10px]"
            value={unified.relevanceOverridden ? cat : ""}
            disabled={isOverriding}
            onChange={(e) =>
              onOverrideCategory(
                row.keyword,
                parseCategoryOverride(e.target.value),
              )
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
    </div>
  );
}
