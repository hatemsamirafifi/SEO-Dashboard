import { AlertTriangle, Calculator, FlaskConical } from "lucide-react";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";

type Props = {
  keyword: string;
  record: NativeKdRetainedRecord | null;
  onCalculate: (keyword: string) => void;
  onInspect: (record: NativeKdRetainedRecord) => void;
};

function isRecordExpired(record: NativeKdRetainedRecord): boolean {
  const exp = Date.parse(record.expiresAt);
  return Number.isNaN(exp) || exp <= Date.now() || Boolean(record.revokedAt);
}

function bandStyle(score: number): string {
  if (score >= 70) return "badge-error badge-outline";
  if (score >= 40) return "badge-warning badge-outline";
  return "badge-info badge-outline";
}

export function NativeKdCell({
  keyword,
  record,
  onCalculate,
  onInspect,
}: Props) {
  if (!record) {
    return (
      <button
        type="button"
        className="btn btn-ghost btn-xs h-6 min-h-0 px-2 gap-1 text-[11px] text-base-content/70 hover:text-primary"
        data-testid="native-kd-calculate-cell-btn"
        title="Calculate experimental Native SERP Competition (separate from provider KD and KGR)"
        onClick={(e) => {
          e.stopPropagation();
          onCalculate(keyword);
        }}
      >
        <Calculator className="size-3" />
        <span>Calc</span>
      </button>
    );
  }

  const expired = isRecordExpired(record);
  const confidencePct = Math.round(record.evidenceConfidence01 * 100);
  const authorityTag =
    record.authorityMode === "opr_enhanced_authorized" ? "OPR+" : "SERP";

  return (
    <div className="inline-flex items-center justify-end gap-1 flex-wrap">
      <button
        type="button"
        className="inline-flex items-center gap-1 cursor-pointer hover:opacity-85 transition-opacity"
        data-testid="native-kd-score-btn"
        title={`Experimental ${record.modelVersion} (${authorityTag}) · Evidence confidence ${confidencePct}% (completeness only, NOT accuracy) · Engine C: inactive_blocked`}
        onClick={(e) => {
          e.stopPropagation();
          onInspect(record);
        }}
      >
        {record.abstained || record.experimentalScore === null ? (
          <span className="badge badge-ghost badge-xs gap-1 font-mono text-[10px]">
            <AlertTriangle className="size-2.5 text-warning" />
            Abstained
          </span>
        ) : (
          <span
            className={`badge badge-xs font-mono tabular-nums gap-1 ${bandStyle(record.experimentalScore)}`}
          >
            <FlaskConical className="size-2.5" />
            {Math.round(record.experimentalScore)}
          </span>
        )}
        <span className="badge badge-ghost badge-xs text-[9px] px-1">
          Exp·{confidencePct}%
        </span>
      </button>

      {expired ? (
        <button
          type="button"
          className="badge badge-warning badge-xs text-[9px] px-1 cursor-pointer"
          title="Retained evidence expired — click to manually refresh"
          onClick={(e) => {
            e.stopPropagation();
            onCalculate(keyword);
          }}
        >
          Stale
        </button>
      ) : null}
    </div>
  );
}
