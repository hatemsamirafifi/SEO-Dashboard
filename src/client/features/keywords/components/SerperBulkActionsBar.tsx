import { Loader2 } from "lucide-react";

export type SerperBulkActionsBarProps = {
  selectedCount: number;
  allVisibleSelected: boolean;
  isSaving: boolean;
  isTrackingPending: boolean;
  onToggleSelectAll: () => void;
  onSaveSelected: () => void;
  onTrackSelected: () => void;
  onClearSelection: () => void;
  /** undefined while configs are loading; false renders a hint to create one. */
  hasAnyActiveConfig: boolean | undefined;
  marketLabel: string;
};

/** Pure bulk-action bar for the unified table (responsive, RTL-safe flow). */
export function SerperBulkActionsBar({
  selectedCount,
  allVisibleSelected,
  isSaving,
  isTrackingPending,
  onToggleSelectAll,
  onSaveSelected,
  onTrackSelected,
  onClearSelection,
  hasAnyActiveConfig,
  marketLabel,
}: SerperBulkActionsBarProps) {
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2 text-xs"
      data-testid="serper-bulk-actions"
    >
      <span className="font-semibold">{selectedCount} selected</span>
      <button
        type="button"
        className="btn btn-ghost btn-xs"
        onClick={onToggleSelectAll}
        data-testid="serper-toggle-select-all"
      >
        {allVisibleSelected ? "Deselect all visible" : "Select all visible"}
      </button>
      {selectedCount > 0 && (
        <>
          <button
            type="button"
            className="btn btn-primary btn-xs gap-1"
            disabled={isSaving}
            onClick={onSaveSelected}
            data-testid="serper-bulk-save"
          >
            {isSaving && (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            )}
            Save Selected ({selectedCount})
          </button>
          <button
            type="button"
            className="btn btn-outline btn-xs gap-1"
            disabled={isTrackingPending}
            onClick={onTrackSelected}
            data-testid="serper-bulk-track"
          >
            {isTrackingPending && (
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
            )}
            Add Selected to Rank Tracking
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs text-base-content/60"
            onClick={onClearSelection}
            data-testid="serper-clear-selection"
          >
            Clear selection
          </button>
        </>
      )}
      {hasAnyActiveConfig === false && (
        <span
          className="inline-flex items-center gap-1 text-[11px] text-warning"
          data-testid="rank-tracking-no-config-notice"
        >
          No rank-tracking config exists for {marketLabel} — create one in Rank
          Tracking first (nothing was changed).
        </span>
      )}
    </div>
  );
}
