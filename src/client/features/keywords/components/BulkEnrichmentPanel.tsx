import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import {
  executeSelectiveEnrichmentFn,
  previewSelectiveEnrichmentFn,
} from "@/serverFunctions/keyword-enrichment";
import { getStandardErrorMessage } from "@/client/lib/error-messages";
import type {
  SelectiveEnrichmentExecutionResult,
  SelectiveEnrichmentPreviewResult,
} from "@/server/features/keywords/services/research/selective-enrichment-types";
import type {
  SelectiveEnrichmentField,
  SelectiveEnrichmentProvider,
} from "@/server/features/keywords/services/research/selective-enrichment-store";
import { BulkEnrichmentPreviewCard } from "./BulkEnrichmentPreviewCard";

type Props = {
  projectId: string;
  locationCode: number;
  languageCode: string;
  seedKeyword: string;
  selectedKeywords: string[];
  onSelectHighRelevanceMissing: () => void;
  onSelectMissingAny: () => void;
  onClearSelection: () => void;
  onEnriched: () => void;
  /** Single-keyword enrich handoff from the unified table: selects the exact
   *  keyword and automatically runs the 0-credit preview (no credits spent;
   *  execution still requires an explicit user confirmation). */
  enrichRequest?: { keywords: string[]; nonce: number } | null;
  onEnrichRequestConsumed?: () => void;
};

const FIELD_OPTIONS: Array<{ key: SelectiveEnrichmentField; label: string }> = [
  { key: "searchVolume", label: "Search Volume" },
  { key: "cpc", label: "CPC" },
  { key: "keywordDifficulty", label: "KD" },
];

/**
 * Pure gate for the single-keyword enrich handoff: consume each request
 * nonce exactly once, and only for non-empty keyword lists.
 */
export function shouldConsumeEnrichRequest(
  request: { keywords: string[]; nonce: number },
  lastConsumedNonce: number,
): boolean {
  return request.keywords.length > 0 && lastConsumedNonce !== request.nonce;
}

function parseProviderOption(
  val: string,
): "auto" | SelectiveEnrichmentProvider {
  if (
    val === "mangools_kd" ||
    val === "seranking_export" ||
    val === "google_ads_keyword_planner"
  ) {
    return val;
  }
  return "auto";
}

export function BulkEnrichmentPanel({
  projectId,
  locationCode,
  languageCode,
  seedKeyword,
  selectedKeywords,
  onSelectHighRelevanceMissing,
  onSelectMissingAny,
  onClearSelection,
  onEnriched,
  enrichRequest = null,
  onEnrichRequestConsumed,
}: Props) {
  const [fields, setFields] = useState<SelectiveEnrichmentField[]>([
    "keywordDifficulty",
  ]);
  const [provider, setProvider] = useState<
    "auto" | SelectiveEnrichmentProvider
  >("auto");
  const [includeLowRelevance, setIncludeLowRelevance] = useState(false);
  const [preview, setPreview] =
    useState<SelectiveEnrichmentPreviewResult | null>(null);
  const [execResult, setExecResult] =
    useState<SelectiveEnrichmentExecutionResult | null>(null);
  const [showMatrix, setShowMatrix] = useState(false);
  const consumedEnrichNonceRef = useRef<number>(-1);

  const previewMutation = useMutation({
    mutationFn: (keywordsOverride?: string[]) =>
      previewSelectiveEnrichmentFn({
        data: {
          projectId,
          keywords: keywordsOverride ?? selectedKeywords,
          fields,
          provider,
          includeLowRelevance,
          locationCode,
          languageCode,
          seedKeyword: seedKeyword.trim() || undefined,
        },
      }),
    onSuccess: (res) => {
      setPreview(res);
      setExecResult(null);
      if (!res.canExecute && res.blockedReason) toast.info(res.blockedReason);
    },
    onError: (err) =>
      toast.error(
        getStandardErrorMessage(err, "Failed to preview selective enrichment"),
      ),
  });

  // Single-keyword enrich handoff: run the 0-credit preview exactly once per
  // request nonce. Execution never starts automatically.
  useEffect(() => {
    if (!enrichRequest) return;
    if (
      !shouldConsumeEnrichRequest(enrichRequest, consumedEnrichNonceRef.current)
    ) {
      return;
    }
    consumedEnrichNonceRef.current = enrichRequest.nonce;
    onEnrichRequestConsumed?.();
    previewMutation.mutate(enrichRequest.keywords);
  }, [enrichRequest, onEnrichRequestConsumed, previewMutation]);

  const executeMutation = useMutation({
    mutationFn: () => {
      if (!preview?.confirmationToken || !preview.canExecute) {
        throw new Error("Missing valid confirmation token.");
      }
      return executeSelectiveEnrichmentFn({
        data: {
          projectId,
          keywords: preview.eligibleKeywords,
          fields: preview.fields,
          provider: preview.selectedProvider,
          locationCode,
          languageCode,
          confirmedByUser: true,
          confirmationToken: preview.confirmationToken,
        },
      });
    },
    onSuccess: (res) => {
      setExecResult(res);
      setPreview(null);
      const unitNote =
        res.unitLabel === "api_operations"
          ? `API operation(s) committed: ${res.creditsCommitted}`
          : `Credits committed: ${res.creditsCommitted}`;
      toast.success(
        `Enrichment finished: ${res.succeededCount} updated, ${res.noDataCount} no provider data (${unitNote}).`,
      );
      onEnriched();
    },
    onError: (err) => {
      setPreview((prev) =>
        prev ? { ...prev, confirmationToken: null, canExecute: false } : null,
      );
      toast.error(
        getStandardErrorMessage(err, "Selective enrichment execution failed"),
      );
    },
  });

  const toggleField = (field: SelectiveEnrichmentField) => {
    setPreview(null);
    setFields((prev) => {
      const next = prev.includes(field)
        ? prev.filter((f) => f !== field)
        : [...prev, field];
      return next.length > 0 ? next : prev;
    });
  };

  return (
    <div
      className="rounded-lg border border-base-300 bg-base-200/30 p-3 space-y-3"
      data-testid="bulk-enrichment-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <ShieldCheck className="size-4 text-primary" />
          <span>Selective Metric Enrichment</span>
          <span className="badge badge-sm badge-ghost font-mono">
            {selectedKeywords.length} selected
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={onSelectHighRelevanceMissing}
          >
            Select High-Relevance Missing
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={onSelectMissingAny}
          >
            Select All Missing
          </button>
          {selectedKeywords.length > 0 && (
            <button
              type="button"
              className="btn btn-xs btn-ghost text-base-content/60"
              onClick={() => {
                setPreview(null);
                onClearSelection();
              }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-base-content/70">Metrics:</span>
          {FIELD_OPTIONS.map((opt) => (
            <label
              key={opt.key}
              className="flex items-center gap-1 cursor-pointer"
            >
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={fields.includes(opt.key)}
                onChange={() => toggleField(opt.key)}
              />
              <span>{opt.label}</span>
            </label>
          ))}
        </div>

        <select
          aria-label="Enrichment provider"
          className="select select-bordered select-xs"
          value={provider}
          onChange={(e) => {
            setProvider(parseProviderOption(e.target.value));
            setPreview(null);
          }}
        >
          <option value="auto">Auto (Independent Cache-First)</option>
          <option value="mangools_kd">Mangools SERP KD (KD only)</option>
          <option value="seranking_export">
            SE Ranking Export (Vol / CPC / KD)
          </option>
          <option value="google_ads_keyword_planner">
            Google Ads Keyword Planner (Vol / CPC / Trends)
          </option>
        </select>

        <label className="flex items-center gap-1 cursor-pointer">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={includeLowRelevance}
            onChange={(e) => {
              setIncludeLowRelevance(e.target.checked);
              setPreview(null);
            }}
          />
          <span className="text-base-content/70">Include low-relevance</span>
        </label>

        <button
          type="button"
          className="btn btn-primary btn-xs"
          disabled={selectedKeywords.length === 0 || previewMutation.isPending}
          onClick={() => previewMutation.mutate(undefined)}
        >
          {previewMutation.isPending && (
            <Loader2 className="size-3 animate-spin" />
          )}
          Preview Missing &amp; Cost (0u)
        </button>
      </div>

      {preview && (
        <BulkEnrichmentPreviewCard
          preview={preview}
          showMatrix={showMatrix}
          isExecuting={executeMutation.isPending}
          onToggleMatrix={() => setShowMatrix((v) => !v)}
          onExecute={() => executeMutation.mutate()}
        />
      )}

      {execResult && (
        <div
          className="rounded-md border border-success/40 bg-success/5 p-2.5 text-xs space-y-1"
          data-testid="bulk-enrichment-result"
        >
          <div className="font-semibold">
            Batch completed ({execResult.provider}): {execResult.succeededCount}{" "}
            enriched, {execResult.noDataCount} no_provider_data,{" "}
            {execResult.failedCount} failed, {execResult.uncertainCount}{" "}
            uncertain ·{" "}
            {execResult.unitLabel === "api_operations" ? (
              <span>
                API operation(s) committed: {execResult.creditsCommitted}
                {execResult.billingCurrencyCode
                  ? ` (monetary metrics in ${execResult.billingCurrencyCode})`
                  : ""}
              </span>
            ) : (
              <span>Credits committed: {execResult.creditsCommitted}</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
