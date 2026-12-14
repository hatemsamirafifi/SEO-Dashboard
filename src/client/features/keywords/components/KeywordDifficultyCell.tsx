import { useState } from "react";
import { Sparkles } from "lucide-react";
import { DifficultyBadge } from "@/client/features/domain/components/DifficultyBadge";
import { getMangoolsDifficultyMeta } from "@/server/lib/mangools/difficulty";
import { resolveRowKdProvenance } from "@/shared/kd-provenance";
import type { KeywordResearchRow } from "@/types/keywords";

type Props = {
  row: KeywordResearchRow;
  onCalculateKd?: (keyword: string) => void;
};

function formatObservedDateShort(iso?: string | null): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toLocaleDateString(undefined, {
    dateStyle: "medium",
  });
}

function buildTooltipText(
  resolved: ReturnType<typeof resolveRowKdProvenance>,
  kdValue: number,
): string {
  const parts: string[] = [];
  if (resolved.sourceId === "mangools") {
    parts.push(
      `Mangools on-demand KD (${getMangoolsDifficultyMeta(kdValue).label})`,
    );
  } else {
    parts.push(`${resolved.sourceLabel} KD`);
  }
  const dateText = formatObservedDateShort(resolved.updatedAt);
  if (dateText) parts.push(`Measured: ${dateText}`);
  parts.push(resolved.stale ? "Freshness: Stale" : "Freshness: Current");
  if (resolved.evidenceCoverage) {
    parts.push(`SERP Evidence: ${resolved.evidenceCoverage}`);
  }
  parts.push("Independent KD Engine C: inactive_blocked (numericKd: null)");
  if (resolved.missingEvidenceReasons.length > 0) {
    parts.push(
      `Missing evidence: ${resolved.missingEvidenceReasons.join(", ")}`,
    );
  }
  return parts.join(" · ");
}

export function KeywordDifficultyCell({ row, onCalculateKd }: Props) {
  const [selectedSourceKey, setSelectedSourceKey] = useState<string | null>(
    row.selectedDifficultySource ?? null,
  );

  const resolved = resolveRowKdProvenance(row, selectedSourceKey);
  const kdValue = resolved.difficulty;

  // If a numeric difficulty is present (including 0)
  if (kdValue !== null && kdValue !== undefined) {
    const isMangools = resolved.sourceId === "mangools";
    const tooltip = buildTooltipText(resolved, kdValue);

    return (
      <div className="inline-flex items-center gap-1.5 justify-end flex-wrap">
        <DifficultyBadge value={kdValue} />
        {resolved.hasMultipleSources && resolved.toggleSources.length > 1 ? (
          <button
            type="button"
            className="badge badge-ghost badge-xs text-[9px] px-1 hover:badge-primary transition-colors cursor-pointer"
            title={`Active KD source: ${resolved.sourceLabel}. Click to cycle. ${tooltip}`}
            data-testid="keyword-kd-source"
            onClick={(e) => {
              e.stopPropagation();
              const idx = resolved.toggleSources.findIndex(
                (entry) =>
                  entry.sourceId === resolved.sourceId ||
                  entry.key === selectedSourceKey,
              );
              const next =
                resolved.toggleSources[
                  (idx + 1) % resolved.toggleSources.length
                ];
              if (next) setSelectedSourceKey(next.key);
            }}
          >
            {resolved.sourceLabel}
          </button>
        ) : isMangools ? (
          <span
            className="badge badge-primary badge-outline badge-xs text-[9px] px-1"
            title={tooltip}
            data-testid="keyword-kd-source"
          >
            Mangools · {getMangoolsDifficultyMeta(kdValue).label}
          </span>
        ) : (
          <span
            className={`badge badge-xs text-[9px] px-1 ${
              resolved.sourceId === "unknown"
                ? "badge-warning badge-outline"
                : "badge-ghost"
            }`}
            title={tooltip}
            data-testid="keyword-kd-source"
          >
            {resolved.sourceLabel}
          </span>
        )}
        {resolved.stale ? (
          <span
            className="badge badge-warning badge-outline badge-xs text-[9px] px-1"
            data-testid="keyword-kd-freshness"
            title="Cached KD snapshot is past its freshness TTL"
          >
            Stale
          </span>
        ) : null}
        {resolved.evidenceCoverage ? (
          <span
            className="badge badge-ghost badge-xs text-[9px] px-1 opacity-75"
            data-testid="keyword-kd-evidence-badge"
            title={`Evidence availability: ${resolved.evidenceCoverage}`}
          >
            {resolved.evidenceCoverage === "high"
              ? "Ev: High"
              : resolved.evidenceCoverage === "partial"
                ? "Ev: Partial"
                : "Ev: Low"}
          </span>
        ) : null}
      </div>
    );
  }

  // If difficulty is null/missing -> Show on-demand "Calculate KD" trigger
  if (onCalculateKd) {
    return (
      <button
        type="button"
        className="btn btn-ghost btn-xs text-primary font-normal text-xs gap-1 px-1.5 h-6 min-h-0 hover:bg-primary/10"
        title="Calculate KD on-demand via Mangools (1 lookup). Engine C remains inactive_blocked."
        data-testid="calculate-kd-trigger"
        onClick={(e) => {
          e.stopPropagation();
          onCalculateKd(row.keyword);
        }}
      >
        <Sparkles className="size-3" />
        <span>Calculate</span>
      </button>
    );
  }

  return (
    <span
      className="text-xs text-base-content/50"
      data-testid="keyword-kd-unavailable"
      title="Difficulty unavailable — no direct provider KD score and Engine C is inactive_blocked (requires written confirmation and validation)"
    >
      Unavailable
    </span>
  );
}
