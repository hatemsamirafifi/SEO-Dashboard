import { BookmarkPlus, Crosshair, Sparkles, Wand2 } from "lucide-react";
import type { UnifiedKeywordItem } from "@/server/features/keywords/services/research/unified-discovery";
import type { KeywordResearchRow } from "@/types/keywords";
import type { SortDir, SortField } from "./DisplayPrimitives";
import type {
  KeywordSavedStatus,
  KeywordTrackedStatus,
} from "@/client/features/keywords/hooks/useKeywordSavedTrackedStatus";
import { trackedDeviceScopeLabel } from "@/client/features/keywords/hooks/useKeywordSavedTrackedStatus";

export type SerperSortField = SortField;
export type SerperSortDir = SortDir;

type SerperRow = UnifiedKeywordItem | KeywordResearchRow;

export function isUnifiedDiscoveryItem(
  row: SerperRow,
): row is UnifiedKeywordItem {
  return "projectRelevanceCategory" in row;
}

type SerperMetricField = Exclude<SerperSortField, "keyword" | "relevance">;

function serperMetricValue(
  row: SerperRow,
  field: SerperMetricField,
): number | null {
  if (field === "kgr" || field === "nativeKd") return null;
  const value =
    field === "searchVolume"
      ? row.searchVolume
      : field === "cpc"
        ? row.cpc
        : field === "competition"
          ? row.competition
          : row.keywordDifficulty;
  return value ?? null;
}

/** Unavailable (`null`/`undefined`) metrics ALWAYS sort last in both asc and
 *  desc; `0` stays a legitimate value in either direction. */
function compareSerperMetric(
  a: number | null,
  b: number | null,
  dir: SerperSortDir,
): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return dir === "asc" ? a - b : b - a;
}

function compareText(a: string, b: string, dir: SerperSortDir): number {
  if (dir === "asc") return a < b ? -1 : a > b ? 1 : 0;
  return a < b ? 1 : a > b ? -1 : 0;
}

/** Pure comparator: no keyword normalization — distinct Arabic spelling
 *  variants (e.g. إنشاء vs انشاء) remain separate, deterministically ordered
 *  rows with a plain-keyword tiebreak. */
export function compareSerperRows(
  a: SerperRow,
  b: SerperRow,
  field: SerperSortField,
  dir: SerperSortDir,
): number {
  if (field === "keyword") return compareText(a.keyword, b.keyword, dir);
  if (field === "relevance") {
    const diff = compareSerperMetric(
      a.relevanceScore ?? null,
      b.relevanceScore ?? null,
      dir,
    );
    return diff !== 0 ? diff : compareText(a.keyword, b.keyword, "asc");
  }
  const diff = compareSerperMetric(
    serperMetricValue(a, field),
    serperMetricValue(b, field),
    dir,
  );
  return diff !== 0 ? diff : compareText(a.keyword, b.keyword, "asc");
}

export function sortSerperRows(
  rows: ReadonlyArray<SerperRow>,
  field: SerperSortField,
  dir: SerperSortDir,
): Array<SerperRow> {
  return rows.toSorted((a, b) => compareSerperRows(a, b, field, dir));
}

/** Same toggle convention as the keyword research page (`getNextSortParams`):
 *  a fresh column starts `desc`, the active column flips direction. */
export function getNextSerperSort(
  currentField: SerperSortField,
  currentDir: SerperSortDir,
  targetField: SerperSortField,
): { field: SerperSortField; dir: SerperSortDir } {
  if (currentField !== targetField) {
    return { field: targetField, dir: "desc" };
  }
  return { field: currentField, dir: currentDir === "asc" ? "desc" : "asc" };
}

/** "0" vs "Unavailable" rendering (0 is a real observed metric). */
export function renderSerperMetricValue(value: number | null | undefined) {
  return value !== null && value !== undefined ? (
    <span className="tabular-nums">{value}</span>
  ) : (
    <span className="text-base-content/45">Unavailable</span>
  );
}

export function KeywordStatusBadges({
  keyword,
  savedStatus,
  trackedStatus,
}: {
  keyword: string;
  savedStatus: KeywordSavedStatus | undefined;
  trackedStatus: KeywordTrackedStatus | undefined;
}) {
  if (savedStatus === undefined && trackedStatus === undefined) return null;
  return (
    <span
      className="flex flex-wrap items-center gap-1"
      data-testid={`serper-status-badges-${keyword}`}
    >
      {savedStatus !== undefined &&
        (savedStatus.isSaved ? (
          <span
            className="badge badge-success badge-outline badge-xs"
            title={
              savedStatus.duplicateCount > 1
                ? `${savedStatus.duplicateCount} saved copies match this keyword.`
                : "Already saved for this project & market."
            }
          >
            Already Saved
          </span>
        ) : (
          <span className="badge badge-ghost badge-xs opacity-70">
            Not Saved
          </span>
        ))}
      {trackedStatus !== undefined &&
        (trackedStatus.isTracked ? (
          <span
            className="badge badge-info badge-outline badge-xs"
            title={`Rank tracked for: ${trackedDeviceScopeLabel(trackedStatus.devices)} (exact match)`}
          >
            Already Tracked · {trackedDeviceScopeLabel(trackedStatus.devices)}
          </span>
        ) : (
          <span className="badge badge-ghost badge-xs opacity-70">
            Not Tracked
          </span>
        ))}
    </span>
  );
}

export type SerperRowActionProps = {
  keyword: string;
  savedStatus: KeywordSavedStatus | undefined;
  trackedStatus: KeywordTrackedStatus | undefined;
  isSaving: boolean;
  onSave: (keyword: string) => void;
  onCalculateKd: (keyword: string) => void;
  onAddToRankTracking: (keyword: string) => void;
  onEnrich: (keyword: string) => void;
};

const FOCUS_VISIBLE =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";

export function SerperKeywordRowActions({
  keyword,
  savedStatus,
  trackedStatus,
  isSaving,
  onSave,
  onCalculateKd,
  onAddToRankTracking,
  onEnrich,
}: SerperRowActionProps) {
  const alreadySaved = savedStatus?.isSaved === true;
  return (
    <div
      className="flex flex-wrap items-center gap-1"
      data-testid={`serper-row-actions-${keyword}`}
    >
      {alreadySaved ? (
        <span
          className="btn btn-disabled btn-xs h-6 min-h-6 gap-1 px-1.5"
          aria-label={`Already saved: ${keyword}`}
          title="Already saved for this project & market."
          data-testid={`serper-already-saved-${keyword}`}
        >
          <BookmarkPlus className="size-3" aria-hidden="true" />
          Already Saved
        </span>
      ) : (
        <button
          type="button"
          className={`btn btn-ghost btn-xs h-6 min-h-6 gap-1 px-1.5 ${FOCUS_VISIBLE}`}
          aria-label={`Save ${keyword} to saved keywords`}
          title="Save keyword (free, no credits)"
          disabled={isSaving}
          onClick={() => onSave(keyword)}
          data-testid={`serper-save-${keyword}`}
        >
          <BookmarkPlus className="size-3" aria-hidden="true" />
          Save
        </button>
      )}
      <button
        type="button"
        className={`btn btn-ghost btn-xs h-6 min-h-6 gap-1 px-1.5 ${FOCUS_VISIBLE}`}
        aria-label={`Calculate KD for ${keyword}`}
        title="Calculate KD on-demand via Mangools (1 lookup, opt-in)"
        onClick={() => onCalculateKd(keyword)}
        data-testid={`serper-kd-${keyword}`}
      >
        <Sparkles className="size-3" aria-hidden="true" />
        KD
      </button>
      <button
        type="button"
        className={`btn btn-ghost btn-xs h-6 min-h-6 gap-1 px-1.5 ${FOCUS_VISIBLE}`}
        aria-label={`Add ${keyword} to rank tracking`}
        title={`Add to rank tracking${trackedStatus?.isTracked ? ` (already tracked: ${trackedDeviceScopeLabel(trackedStatus.devices)})` : ""}`}
        onClick={() => onAddToRankTracking(keyword)}
        data-testid={`serper-track-${keyword}`}
      >
        <Crosshair className="size-3" aria-hidden="true" />
        Track
      </button>
      <button
        type="button"
        className={`btn btn-ghost btn-xs h-6 min-h-6 gap-1 px-1.5 ${FOCUS_VISIBLE}`}
        aria-label={`Enrich metrics for ${keyword}`}
        title="Preview selective enrichment for this keyword (0-credit preview)"
        onClick={() => onEnrich(keyword)}
        data-testid={`serper-enrich-${keyword}`}
      >
        <Wand2 className="size-3" aria-hidden="true" />
        Enrich
      </button>
    </div>
  );
}
