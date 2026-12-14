import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Coins,
  Loader2,
  Scale,
  ShieldAlert,
  X,
} from "lucide-react";
import type { KgrEnrichmentPreview } from "@/server/features/keywords/services/research/kgr";
import {
  executeKgrEnrichmentFn,
  previewKgrEnrichmentFn,
} from "@/serverFunctions/kgr";
import type { KeywordKgrData } from "@/shared/kgr";
import type { KgrCheckCandidate } from "@/client/features/keywords/hooks/useKgrEnrichment";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  locationCode: number;
  languageCode: string;
  items: KgrCheckCandidate[];
  initialForceRefresh?: boolean;
  onSuccess: (results: Array<{ keyword: string; kgr: KeywordKgrData }>) => void;
};

export function CheckKgrModal({
  isOpen,
  onClose,
  projectId,
  locationCode,
  languageCode,
  items,
  initialForceRefresh = false,
  onSuccess,
}: Props) {
  const [forceRefresh, setForceRefresh] = useState(initialForceRefresh);
  const [preview, setPreview] = useState<KgrEnrichmentPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [executionSummary, setExecutionSummary] = useState<{
    creditsConsumed: number;
    cacheHits: number;
    upstreamAttempts: number;
    blockedReason: string | null;
  } | null>(null);

  useEffect(() => {
    setForceRefresh(initialForceRefresh);
  }, [initialForceRefresh, isOpen]);

  useEffect(() => {
    if (!isOpen || items.length === 0) {
      setPreview(null);
      setError(null);
      setExecutionSummary(null);
      return;
    }

    let mounted = true;
    setLoadingPreview(true);
    setError(null);
    setExecutionSummary(null);

    void previewKgrEnrichmentFn({
      data: {
        projectId,
        locationCode,
        languageCode,
        items,
        forceRefresh,
      },
    })
      .then((res) => {
        if (!mounted) return;
        setPreview(res);
      })
      .catch((err) => {
        if (!mounted) return;
        setError(
          err instanceof Error ? err.message : "Failed to preview KGR check.",
        );
      })
      .finally(() => {
        if (mounted) setLoadingPreview(false);
      });

    return () => {
      mounted = false;
    };
  }, [isOpen, items, projectId, locationCode, languageCode, forceRefresh]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleConfirm = async () => {
    if (!preview || executing) return;
    setExecuting(true);
    setError(null);
    try {
      const res = await executeKgrEnrichmentFn({
        data: {
          projectId,
          locationCode,
          languageCode,
          items,
          forceRefresh,
          confirmedByUser: true,
          confirmationToken: preview.confirmationToken ?? undefined,
        },
      });
      setExecutionSummary({
        creditsConsumed: res.creditsConsumed,
        cacheHits: res.cacheHits,
        upstreamAttempts: res.upstreamAttempts,
        blockedReason: res.blockedReason,
      });
      if (res.results.length > 0) {
        onSuccess(res.results);
      }
      if (!res.blockedReason) {
        onClose();
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "KGR enrichment request failed.",
      );
    } finally {
      setExecuting(false);
    }
  };

  const canConfirm = Boolean(
    preview &&
    !loadingPreview &&
    !executing &&
    (preview.estimatedUpstreamAttempts === 0
      ? preview.cacheHits > 0
      : preview.canExecute && preview.confirmationToken),
  );

  return (
    <div
      className="modal modal-open"
      role="dialog"
      aria-modal="true"
      aria-labelledby="check-kgr-modal-title"
    >
      <div className="modal-box max-w-xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <Scale className="size-5 text-primary shrink-0" />
            <div>
              <h3 id="check-kgr-modal-title" className="text-base font-bold">
                Check Keyword Golden Ratio (KGR)
              </h3>
              <p className="text-xs text-base-content/65">
                Traditional KGR (`allintitle / volume`) applies to keywords with
                monthly volume 1–250. Estimated heuristic, not a ranking factor.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs btn-square"
            aria-label="Close KGR check dialog"
            onClick={onClose}
          >
            <X className="size-4" />
          </button>
        </div>

        {loadingPreview ? (
          <div
            className="flex items-center gap-2 py-6 justify-center text-sm text-base-content/70"
            data-testid="kgr-preview-loading"
          >
            <Loader2 className="size-4 animate-spin" />
            <span>Previewing eligibility, cache hits, and quota gates…</span>
          </div>
        ) : null}

        {error ? (
          <div className="alert alert-error text-xs" role="alert">
            <AlertTriangle className="size-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {preview && !loadingPreview ? (
          <div className="space-y-3" data-testid="kgr-preview-summary">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div className="rounded-lg border border-base-300 bg-base-200/40 p-2">
                <div className="text-base-content/60">Selected</div>
                <div className="text-sm font-semibold tabular-nums">
                  {preview.selectedCount}
                </div>
              </div>
              <div className="rounded-lg border border-base-300 bg-base-200/40 p-2">
                <div className="text-base-content/60">Cached hits</div>
                <div className="text-sm font-semibold tabular-nums text-success">
                  {preview.cacheHits}
                </div>
              </div>
              <div className="rounded-lg border border-base-300 bg-base-200/40 p-2">
                <div className="text-base-content/60">Eligible fetches</div>
                <div className="text-sm font-semibold tabular-nums">
                  {preview.estimatedUpstreamAttempts}
                </div>
              </div>
              <div className="rounded-lg border border-base-300 bg-base-200/40 p-2">
                <div className="text-base-content/60">Excluded</div>
                <div className="text-sm font-semibold tabular-nums">
                  {preview.missingVolumeExclusions +
                    preview.outsideRangeExclusions}
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-base-300 bg-base-100 p-3 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Coins className="size-3.5 text-warning" />
                  Estimated Bright Data requests
                </span>
                <bdi dir="ltr" className="font-semibold tabular-nums">
                  {preview.maxPossibleCreditConsumption}
                </bdi>
              </div>
              <div className="flex items-center justify-between gap-2 text-base-content/70">
                <span>Remaining daily / monthly budget</span>
                <bdi dir="ltr" className="tabular-nums">
                  {preview.availableDailyBudget} /{" "}
                  {preview.availableMonthlyBudget}
                </bdi>
              </div>
              {(preview.missingVolumeExclusions > 0 ||
                preview.outsideRangeExclusions > 0) && (
                <p className="text-base-content/65 pt-1">
                  Auto-excluded before lookup: {preview.missingVolumeExclusions}{" "}
                  missing/zero volume, {preview.outsideRangeExclusions} volume
                  &gt; 250.
                </p>
              )}
            </div>

            {!preview.canExecute && preview.blockedReason ? (
              <div
                className="alert alert-warning text-xs"
                role="status"
                data-testid="kgr-preview-blocked"
              >
                <ShieldAlert className="size-4 shrink-0" />
                <div>
                  <p className="font-semibold">
                    Live Bright Data lookup blocked ({preview.blockedStatus})
                  </p>
                  <p>{preview.blockedReason}</p>
                </div>
              </div>
            ) : null}

            {preview.items.length > 0 ? (
              <div className="max-h-40 overflow-y-auto rounded-lg border border-base-300 divide-y divide-base-200 text-xs">
                {preview.items.slice(0, 12).map((item) => (
                  <div
                    key={item.keyword}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5"
                  >
                    <span dir="auto" className="truncate font-medium">
                      {item.keyword}
                    </span>
                    <span className="badge badge-xs badge-ghost shrink-0">
                      {item.action}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

            <label className="label cursor-pointer justify-start gap-2 py-0">
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={forceRefresh}
                onChange={(e) => setForceRefresh(e.target.checked)}
              />
              <span className="label-text text-xs">
                Force refresh cached counts (uses quota when enabled)
              </span>
            </label>
          </div>
        ) : null}

        {executionSummary ? (
          <div className="alert alert-info text-xs" role="status">
            <CheckCircle2 className="size-4 shrink-0" />
            <span>
              Cache hits: {executionSummary.cacheHits}, Live attempts:{" "}
              {executionSummary.upstreamAttempts}, Credits used:{" "}
              {executionSummary.creditsConsumed}.{" "}
              {executionSummary.blockedReason ?? ""}
            </span>
          </div>
        ) : null}

        <div className="modal-action mt-2">
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!canConfirm}
            onClick={() => void handleConfirm()}
            data-testid="confirm-kgr-check-button"
          >
            {executing ? (
              <>
                <Loader2 className="size-3.5 animate-spin" />
                Running…
              </>
            ) : preview?.estimatedUpstreamAttempts === 0 &&
              preview.cacheHits > 0 ? (
              "Apply Cached KGR (0 credits)"
            ) : (
              `Confirm KGR Check (${preview?.maxPossibleCreditConsumption ?? 0} req)`
            )}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}
