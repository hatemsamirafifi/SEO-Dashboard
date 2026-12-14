import {
  AlertTriangle,
  FlaskConical,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";

type Props = {
  record: NativeKdRetainedRecord | null;
  onClose: () => void;
  onRefresh: (record: NativeKdRetainedRecord) => void;
  onPurge: (record: NativeKdRetainedRecord) => Promise<void>;
  isPurging?: boolean;
};

export function NativeKdDetailDrawer({
  record,
  onClose,
  onRefresh,
  onPurge,
  isPurging = false,
}: Props) {
  if (!record) return null;

  const confidencePct = Math.round(record.evidenceConfidence01 * 100);
  const completenessPct = Math.round(record.evidenceCompleteness01 * 100);
  const expired = Date.parse(record.expiresAt) <= Date.now();

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40"
      data-testid="native-kd-detail-drawer"
      onClick={onClose}
    >
      <aside
        className="h-full w-full max-w-xl overflow-y-auto bg-base-100 p-5 shadow-2xl border-s border-base-300 space-y-4 text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-base-300 pb-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <FlaskConical className="size-4 text-primary shrink-0" />
              <span className="font-bold text-sm truncate" dir="auto">
                {record.keyword}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <span className="badge badge-warning badge-outline badge-xs">
                Experimental — Unvalidated
              </span>
              <span className="badge badge-ghost badge-xs font-mono">
                {record.modelVersion}
              </span>
              <span className="badge badge-ghost badge-xs font-mono">
                Engine C: {record.engineCState.status}
              </span>
              <span className="badge badge-ghost badge-xs font-mono">
                {record.authorityMode === "opr_enhanced_authorized"
                  ? "OPR-Enhanced"
                  : "SERP-Only Provenance"}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs btn-circle"
            aria-label="Close detail drawer"
            onClick={onClose}
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="rounded-lg border border-base-300 p-2.5">
            <div className="text-[10px] uppercase text-base-content/55">
              Exp. Score
            </div>
            <div className="text-lg font-bold font-mono tabular-nums">
              {record.abstained || record.experimentalScore === null
                ? "Abstained"
                : Math.round(record.experimentalScore)}
            </div>
          </div>
          <div className="rounded-lg border border-base-300 p-2.5">
            <div className="text-[10px] uppercase text-base-content/55">
              Confidence
            </div>
            <div className="text-lg font-bold font-mono tabular-nums">
              {confidencePct}%
            </div>
          </div>
          <div className="rounded-lg border border-base-300 p-2.5">
            <div className="text-[10px] uppercase text-base-content/55">
              Completeness
            </div>
            <div className="text-lg font-bold font-mono tabular-nums">
              {completenessPct}%
            </div>
          </div>
          <div className="rounded-lg border border-base-300 p-2.5">
            <div className="text-[10px] uppercase text-base-content/55">
              SERP / Pages
            </div>
            <div className="text-lg font-bold font-mono tabular-nums">
              {record.organicResultCount} / {record.pageStructureParsedCount}
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 space-y-1">
          <div className="font-semibold flex items-center gap-1.5 text-base-content">
            <ShieldAlert className="size-3.5 text-warning shrink-0" />
            <span>Provenance &amp; Validation Caveats</span>
          </div>
          <p className="text-base-content/80">{record.confidenceExplanation}</p>
          <p className="font-mono text-[11px] text-base-content/70">
            Market: {record.countryCode} ({record.locationCode}) · Lang:{" "}
            {record.languageCode} · Device: {record.deviceProvenance} · Policy:{" "}
            {record.retentionPolicyId} {expired ? "(EXPIRED)" : ""}
          </p>
          <p className="font-mono text-[11px] text-base-content/70">
            Collected: {record.collectedAt.slice(0, 16).replace("T", " ")} UTC ·
            Expires: {record.expiresAt.slice(0, 16).replace("T", " ")} UTC ·
            Validation: {record.validationStatus}
          </p>
        </div>

        <div className="rounded-lg border border-base-300 p-3 space-y-1">
          <div className="font-semibold">
            SERP Click-Opportunity Pressure (Separate from Organic Score)
          </div>
          <p className="text-base-content/70">
            Status:{" "}
            <strong className="font-mono">
              {record.serpClickOpportunityPressure.status}
            </strong>{" "}
            · Unknown/unreturned SERP features remain unverified (never coerced
            to absent).
          </p>
        </div>

        {record.missingEvidenceDiagnostics.length > 0 ? (
          <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="size-3.5 text-warning" />
              <span>Missing Evidence Diagnostics</span>
            </div>
            <ul className="list-disc ps-4 text-base-content/75 space-y-0.5">
              {record.missingEvidenceDiagnostics.map((msg) => (
                <li key={msg}>{msg}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="font-semibold">Feature Contribution Breakdown</div>
          <div className="overflow-x-auto border border-base-300 rounded-lg">
            <table className="table table-xs">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>Norm</th>
                  <th>Eff. Wt</th>
                  <th>Points</th>
                </tr>
              </thead>
              <tbody>
                {record.contributions.map((c) => (
                  <tr key={c.feature}>
                    <td className="font-mono">{c.feature}</td>
                    <td className="font-mono">
                      {c.normalized01 === null
                        ? "—"
                        : c.normalized01.toFixed(2)}
                    </td>
                    <td className="font-mono">
                      {c.effectiveWeight.toFixed(2)}
                    </td>
                    <td className="font-mono">{c.weightedPoints.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-2">
          <div className="font-semibold">Competitor Breakdown</div>
          <div className="overflow-x-auto border border-base-300 rounded-lg">
            <table className="table table-xs">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Domain</th>
                  <th>Struct</th>
                  <th>Words</th>
                  <th>OPR</th>
                </tr>
              </thead>
              <tbody>
                {record.competitorBreakdown.map((item) => (
                  <tr key={`${item.rank}-${item.domain}`}>
                    <td className="font-mono">{item.rank}</td>
                    <td
                      className="max-w-44 truncate"
                      title={item.title ?? item.domain}
                    >
                      {item.domain}
                    </td>
                    <td className="font-mono">{item.pageStructureStatus}</td>
                    <td className="font-mono">{item.wordCount ?? "—"}</td>
                    <td className="font-mono">
                      {item.oprScore === null
                        ? "Gated/—"
                        : item.oprScore.toFixed(1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-300 pt-3">
          <button
            type="button"
            className="btn btn-outline btn-error btn-xs gap-1"
            data-testid="native-kd-purge-btn"
            disabled={isPurging}
            onClick={() => void onPurge(record)}
          >
            <Trash2 className="size-3.5" />
            Purge Retained Record
          </button>
          <button
            type="button"
            className="btn btn-primary btn-xs gap-1"
            data-testid="native-kd-refresh-btn"
            onClick={() => onRefresh(record)}
          >
            <RefreshCw className="size-3.5" />
            Manual Refresh
          </button>
        </div>
      </aside>
    </div>
  );
}
