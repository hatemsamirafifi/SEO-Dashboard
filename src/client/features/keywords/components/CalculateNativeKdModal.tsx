import { useEffect, useState } from "react";
import {
  AlertTriangle,
  FlaskConical,
  Loader2,
  ShieldAlert,
  X,
} from "lucide-react";
import type {
  NativeKdKeywordOutcome,
  NativeKdQuotaEstimate,
} from "@/server/features/keywords/services/native-kd-calculation";
import type {
  NativeKdLangCode,
  NativeKdMarketCode,
} from "@/client/features/keywords/hooks/useNativeKd";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  keywords: string[];
  defaultLocationCode: NativeKdMarketCode;
  defaultLanguageCode: NativeKdLangCode;
  previewQuota: (input: {
    locationCode: NativeKdMarketCode;
    languageCode: NativeKdLangCode;
    items: Array<{ keyword: string }>;
    forceRefresh: boolean;
  }) => Promise<NativeKdQuotaEstimate>;
  onCalculate: (input: {
    locationCode: NativeKdMarketCode;
    languageCode: NativeKdLangCode;
    items: Array<{ keyword: string }>;
    forceRefresh: boolean;
    confirmQuotaSpend: boolean;
  }) => Promise<{
    estimate: NativeKdQuotaEstimate;
    outcomes: NativeKdKeywordOutcome[];
    crawlerRequestsUsed: number;
  }>;
};

export function CalculateNativeKdModal({
  isOpen,
  onClose,
  keywords,
  defaultLocationCode,
  defaultLanguageCode,
  previewQuota,
  onCalculate,
}: Props) {
  const [locationCode, setLocationCode] =
    useState<NativeKdMarketCode>(defaultLocationCode);
  const [languageCode, setLanguageCode] =
    useState<NativeKdLangCode>(defaultLanguageCode);
  const [forceRefresh, setForceRefresh] = useState(false);
  const [confirmedSpend, setConfirmedSpend] = useState(false);
  const [estimate, setEstimate] = useState<NativeKdQuotaEstimate | null>(null);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{
    outcomes: NativeKdKeywordOutcome[];
    crawlerRequestsUsed: number;
  } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLocationCode(defaultLocationCode);
    setLanguageCode(defaultLanguageCode);
    setForceRefresh(false);
    setConfirmedSpend(false);
    setResult(null);
    setRunError(null);
  }, [defaultLanguageCode, defaultLocationCode, isOpen]);

  useEffect(() => {
    if (!isOpen || keywords.length === 0) return;
    let cancelled = false;
    setEstimating(true);
    setEstimateError(null);
    void previewQuota({
      locationCode,
      languageCode,
      items: keywords.map((keyword) => ({ keyword })),
      forceRefresh,
    })
      .then((est) => {
        if (!cancelled) setEstimate(est);
      })
      .catch((err) => {
        if (!cancelled) {
          setEstimateError(
            err instanceof Error
              ? err.message
              : "Failed to estimate Native KD quota.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setEstimating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    forceRefresh,
    isOpen,
    keywords,
    languageCode,
    locationCode,
    previewQuota,
  ]);

  if (!isOpen) return null;

  const liveNeeded = estimate?.liveSerperSearchesRequired ?? 0;
  const blockedReason = estimate?.blockedReason ?? null;
  const canExecute =
    !running &&
    !estimating &&
    Boolean(estimate) &&
    blockedReason === null &&
    (liveNeeded === 0 || confirmedSpend);

  const handleRun = async () => {
    if (!canExecute) return;
    setRunning(true);
    setRunError(null);
    try {
      const res = await onCalculate({
        locationCode,
        languageCode,
        items: keywords.map((keyword) => ({ keyword })),
        forceRefresh,
        confirmQuotaSpend: confirmedSpend || liveNeeded === 0,
      });
      setResult({
        outcomes: res.outcomes,
        crawlerRequestsUsed: res.crawlerRequestsUsed,
      });
    } catch (err) {
      setRunError(
        err instanceof Error ? err.message : "Native KD calculation failed.",
      );
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="modal modal-open" data-testid="calculate-native-kd-modal">
      <div className="modal-box max-w-xl space-y-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-bold text-base flex items-center gap-2">
              <FlaskConical className="size-4 text-primary" />
              Calculate Native KD ({keywords.length}{" "}
              {keywords.length === 1 ? "keyword" : "keywords"})
            </h3>
            <p className="text-xs text-base-content/65 mt-0.5">
              Experimental SERP competition analysis — separate from Mangools
              KD, SE Ranking KD, and KGR. Engine C remains inactive_blocked.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs btn-circle"
            aria-label="Close modal"
            onClick={onClose}
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="form-control gap-1">
            <span className="font-medium text-base-content/80">
              Target Market
            </span>
            <select
              className="select select-bordered select-sm"
              data-testid="native-kd-modal-market"
              value={locationCode}
              onChange={(e) =>
                setLocationCode(Number(e.target.value) === 2682 ? 2682 : 2818)
              }
            >
              <option value={2818}>Egypt (2818)</option>
              <option value={2682}>Saudi Arabia (2682)</option>
            </select>
          </label>
          <label className="form-control gap-1">
            <span className="font-medium text-base-content/80">Language</span>
            <select
              className="select select-bordered select-sm"
              data-testid="native-kd-modal-language"
              value={languageCode}
              onChange={(e) =>
                setLanguageCode(e.target.value === "en" ? "en" : "ar")
              }
            >
              <option value="ar">Arabic (ar)</option>
              <option value="en">English (en)</option>
            </select>
          </label>
        </div>

        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={forceRefresh}
            onChange={(e) => setForceRefresh(e.target.checked)}
          />
          <span>Bypass retained cache and run manual live refresh</span>
        </label>

        {estimating ? (
          <div className="flex items-center gap-2 rounded-lg border border-base-300 p-3 text-xs text-base-content/70">
            <Loader2 className="size-4 animate-spin" />
            <span>
              Estimating Serper &amp; crawler quota (0 credits spent)...
            </span>
          </div>
        ) : estimateError ? (
          <div className="alert alert-error alert-soft text-xs">
            {estimateError}
          </div>
        ) : estimate ? (
          <div
            className="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-2 text-xs"
            data-testid="native-kd-quota-estimate"
          >
            <div className="grid grid-cols-2 gap-2 font-mono">
              <div>Unique scopes: {estimate.uniqueKeywordCount}</div>
              <div>Reusable cached: {estimate.reusableRetainedCount}</div>
              <div>
                Live Serper calls: {estimate.liveSerperSearchesRequired}
              </div>
              <div>Max URLs to analyze: {estimate.estimatedMaxUrlsToCrawl}</div>
              <div>OPR domains: {estimate.estimatedMaxOprDomains} (gated)</div>
              <div>Device: default_unverified</div>
            </div>
            {!estimate.oprDerivedScoringAllowed ? (
              <p className="text-[11px] text-base-content/65">
                OPR-enhanced scoring stays licensing-gated (0 OPR requests).
                Running in SERP-only experimental mode.
              </p>
            ) : null}
          </div>
        ) : null}

        {blockedReason ? (
          <div
            className="alert alert-warning alert-soft text-xs flex items-start gap-2"
            data-testid="native-kd-modal-blocked"
          >
            <ShieldAlert className="size-4 shrink-0 mt-0.5" />
            <span>{blockedReason}</span>
          </div>
        ) : null}

        {liveNeeded > 0 && !blockedReason ? (
          <label className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs cursor-pointer">
            <input
              type="checkbox"
              className="checkbox checkbox-warning checkbox-xs mt-0.5"
              data-testid="native-kd-confirm-spend-checkbox"
              checked={confirmedSpend}
              onChange={(e) => setConfirmedSpend(e.target.checked)}
            />
            <span>
              I explicitly authorize up to{" "}
              <strong className="font-mono">{liveNeeded}</strong> Serper search
              credit(s) and bounded public page analysis for this experimental
              calculation.
            </span>
          </label>
        ) : null}

        {runError ? (
          <div className="alert alert-error alert-soft text-xs">{runError}</div>
        ) : null}

        {result ? (
          <div className="space-y-2 rounded-lg border border-base-300 p-3 text-xs">
            <div className="font-semibold">
              Completed ({result.outcomes.length} scope(s) ·{" "}
              {result.crawlerRequestsUsed} crawler HTTP requests)
            </div>
            <ul className="max-h-40 overflow-y-auto space-y-1">
              {result.outcomes.map((item) => (
                <li
                  key={item.normalizedScopeKey}
                  className="flex items-center justify-between gap-2 border-b border-base-200 pb-1 last:border-b-0"
                >
                  <span dir="auto" className="truncate font-medium">
                    {item.keyword}
                  </span>
                  <span className="font-mono shrink-0">
                    {item.status}
                    {item.record?.experimentalScore !== null &&
                    item.record?.experimentalScore !== undefined
                      ? ` (${Math.round(item.record.experimentalScore)})`
                      : ""}
                    {item.errorMessage ? ` — ${item.errorMessage}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="modal-action">
          <button type="button" className="btn btn-sm" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm gap-1.5"
            data-testid="native-kd-modal-submit"
            disabled={!canExecute}
            onClick={() => void handleRun()}
          >
            {running ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <AlertTriangle className="size-3.5" />
            )}
            {running ? "Calculating..." : "Run Experimental Calculation"}
          </button>
        </div>
      </div>
      <div className="modal-backdrop" onClick={onClose} />
    </div>
  );
}
