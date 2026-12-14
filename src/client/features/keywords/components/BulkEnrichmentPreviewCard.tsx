import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Coins,
  Globe,
  Loader2,
} from "lucide-react";
import type { SelectiveEnrichmentPreviewResult } from "@/server/features/keywords/services/research/selective-enrichment-types";

type PreviewCardProps = {
  preview: SelectiveEnrichmentPreviewResult;
  showMatrix: boolean;
  isExecuting: boolean;
  onToggleMatrix: () => void;
  onExecute: () => void;
};

/** The selected provider bills in shared Google Ads API operations, not
 *  credits/units. */
function isSelectedProviderPlanner(
  preview: SelectiveEnrichmentPreviewResult,
): boolean {
  return (
    preview.providerAssessments[preview.selectedProvider]?.unitLabel ===
    "api_operations"
  );
}

export function BulkEnrichmentPreviewCard({
  preview,
  showMatrix,
  isExecuting,
  onToggleMatrix,
  onExecute,
}: PreviewCardProps) {
  const isPlanner = isSelectedProviderPlanner(preview);
  const selected = preview.providerAssessments[preview.selectedProvider];
  const unitWord = isPlanner
    ? preview.estimatedCost === 1
      ? "API operation"
      : "API operation(s)"
    : preview.estimatedCost === 1
      ? "unit"
      : "unit(s)";
  return (
    <div
      className="rounded-md border border-base-300 bg-base-100 p-3 space-y-2 text-xs"
      data-testid="bulk-enrichment-preview"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-semibold">
            Provider:{" "}
            {preview.providerAssessments[preview.selectedProvider].label}
          </span>{" "}
          · Pool: <code>{preview.budgetPool}</code> · Estimated:{" "}
          <strong>{preview.estimatedCost}</strong> {unitWord} for{" "}
          <strong>{preview.eligibleKeywords.length}</strong> keyword(s)
        </div>
        {preview.canExecute && preview.confirmationToken ? (
          <button
            type="button"
            className="btn btn-xs bg-amber-600 hover:bg-amber-700 text-white border-amber-600 gap-1"
            disabled={isExecuting}
            onClick={onExecute}
          >
            {isExecuting ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <Coins className="size-3" />
            )}
            {isPlanner
              ? `Confirm & Enrich (${preview.estimatedCost} op${preview.estimatedCost === 1 ? "" : "s"})`
              : `Confirm & Enrich (${preview.estimatedCost}u)`}
          </button>
        ) : (
          <span className="badge badge-outline badge-xs">
            Preview only · 0 credits
          </span>
        )}
      </div>

      {isPlanner && selected && (
        <div className="rounded border border-info/30 bg-info/5 px-2.5 py-1.5 flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-1">
            <Globe className="size-3 text-info" />
            Network: <strong>{selected.network ?? "GOOGLE_SEARCH"}</strong>
          </span>
          {selected.billingCurrencyCode && (
            <span>
              Billing currency: <strong>{selected.billingCurrencyCode}</strong>
            </span>
          )}
          {selected.dateRangeKey && (
            <span>
              Historical window: <strong>{selected.dateRangeKey}</strong>
            </span>
          )}
          <span className="text-warning">
            Organic KD unsupported (advertising competition reported separately)
          </span>
        </div>
      )}

      {isPlanner && selected?.currencyPreview && (
        <div
          className="rounded border border-base-200 bg-base-200/40 px-2.5 py-1.5 flex flex-wrap items-center gap-3 text-[11px]"
          data-testid="gakp-currency-preview"
        >
          <span className="flex items-center gap-1">
            Source currency:{" "}
            <strong>{selected.currencyPreview.sourceCurrencyCode}</strong>
          </span>
          <span className="flex items-center gap-1">
            Market currency:{" "}
            <strong>
              {selected.currencyPreview.marketCurrencyCode ?? "—"}
            </strong>
          </span>
          <span className="flex items-center gap-1">
            Display currency:{" "}
            <strong>
              {selected.currencyPreview.displayCurrencyCode ??
                selected.currencyPreview.sourceCurrencyCode}
            </strong>
          </span>
          <span className="text-base-content/70">
            {selected.currencyPreview.conversionNote}
          </span>
        </div>
      )}

      {preview.blockedReason && (
        <div className="text-warning flex items-center gap-1.5">
          <AlertTriangle className="size-3.5 shrink-0" />
          <span>{preview.blockedReason}</span>
        </div>
      )}

      {preview.warnings.map((w) => (
        <div
          key={w}
          className="rounded border border-warning/30 bg-warning/15 text-base-content px-2.5 py-1.5 text-[11px] flex items-start gap-1.5"
        >
          <AlertTriangle className="size-3.5 shrink-0 mt-0.5 text-warning" />
          <span>{w}</span>
        </div>
      ))}

      <div className="grid gap-2 sm:grid-cols-2">
        {Object.values(preview.providerAssessments).map((pa) => (
          <div
            key={pa.provider}
            className="rounded border border-base-200 p-2 text-[11px] space-y-0.5"
          >
            <div className="font-semibold flex items-center justify-between">
              <span>{pa.label}</span>
              <span
                className={`badge badge-xs ${pa.eligible ? "badge-success" : "badge-ghost"}`}
              >
                {pa.eligible
                  ? `${pa.estimatedUnits}${pa.unitLabel === "api_operations" ? " op(s) ready" : "u ready"}`
                  : "Blocked/N/A"}
              </span>
            </div>
            <div className="text-base-content/70">
              Supported: {pa.supportedFields.join(", ")}
              {pa.unsupportedFields.length > 0
                ? ` · Unsupported: ${pa.unsupportedFields.join(", ")}`
                : ""}
            </div>
            {pa.unitLabel === "api_operations" && (
              <div className="text-[10px] text-base-content/60">
                1 Google Ads API operation per batch (shared organization
                research account; not credit-billed; Organic KD unsupported).
              </div>
            )}
            {pa.provider === "seranking_export" && pa.estimatedUnits > 0 && (
              <div className="text-[10px] text-base-content/60">
                Flat /v1/keywords/export fee: 100 credits/request (1–5,000
                keywords, independent of keyword count or selected metrics;
                billed even on no_provider_data).
              </div>
            )}
            {pa.blockedReason && (
              <div className="text-warning">{pa.blockedReason}</div>
            )}
          </div>
        ))}
      </div>

      <button
        type="button"
        className="btn btn-ghost btn-xs gap-1 px-1"
        onClick={onToggleMatrix}
      >
        {showMatrix ? (
          <ChevronUp className="size-3" />
        ) : (
          <ChevronDown className="size-3" />
        )}
        Provider Capability Matrix
      </button>

      {showMatrix && (
        <div className="overflow-x-auto">
          <table className="table table-xs w-full text-[11px]">
            <thead>
              <tr>
                <th>Provider</th>
                <th>Volume</th>
                <th>CPC</th>
                <th>KD</th>
                <th>Egypt Arabic</th>
              </tr>
            </thead>
            <tbody>
              {preview.capabilityMatrix.map((row) => (
                <tr key={row.provider}>
                  <td className="font-mono">{row.provider}</td>
                  <td>{row.exactSearchVolume}</td>
                  <td>{row.cpc}</td>
                  <td>{row.organicKd}</td>
                  <td>{row.egyptArabicCoverage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
