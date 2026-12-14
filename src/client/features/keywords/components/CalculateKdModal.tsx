/* eslint-disable eslint/max-lines, eslint/max-lines-per-function */
import { useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle,
  Clock,
  Coins,
  Info,
  Loader2,
  Sparkles,
  X,
} from "lucide-react";
import { DifficultyBadge } from "@/client/features/domain/components/DifficultyBadge";
import { getMangoolsDifficultyMeta } from "@/server/lib/mangools/difficulty";
import {
  analyzeCachedKeywordCompetitionFn,
  calculateOnDemandKeywordDifficulty,
  checkOnDemandKeywordDifficulty,
} from "@/serverFunctions/keywords";
import type { CachedCompetitionResult } from "@/server/features/keywords/services/research/cached-competition";
import type {
  MangoolsKdCalculationResult,
  MangoolsPlatform,
} from "@/server/lib/mangools/types";
import type { OnDemandKdStatusCheckResult } from "@/server/features/keywords/services/research/on-demand-kd";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  keyword: string | null;
  projectId: string;
  locationCode: number;
  languageCode?: string;
  onSuccess: (result: MangoolsKdCalculationResult) => void;
};

export function CalculateKdModal({
  isOpen,
  onClose,
  keyword,
  projectId,
  locationCode,
  languageCode = "ar",
  onSuccess,
}: Props) {
  const [platform, setPlatform] = useState<MangoolsPlatform>("desktop");
  const [statusCheck, setStatusCheck] =
    useState<OnDemandKdStatusCheckResult | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [userConfirmed, setUserConfirmed] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const [result, setResult] = useState<MangoolsKdCalculationResult | null>(
    null,
  );
  const [analyzingCompetition, setAnalyzingCompetition] = useState(false);
  const [competitionResult, setCompetitionResult] =
    useState<CachedCompetitionResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Run pre-flight check when modal opens or platform changes
  useEffect(() => {
    if (!isOpen || !keyword) {
      setStatusCheck(null);
      setUserConfirmed(false);
      setResult(null);
      setCompetitionResult(null);
      setError(null);
      return;
    }

    let isMounted = true;
    setCheckingStatus(true);
    setError(null);

    void checkOnDemandKeywordDifficulty({
      data: {
        projectId,
        keyword,
        locationCode,
        languageCode,
        platform,
      },
    })
      .then((status) => {
        if (!isMounted) return;
        setStatusCheck(status);
        if (status.isCached && status.cachedResult) {
          setResult(status.cachedResult);
        }
      })
      .catch((err) => {
        if (!isMounted) return;
        setError(err instanceof Error ? err.message : "Status check failed.");
      })
      .finally(() => {
        if (isMounted) setCheckingStatus(false);
      });

    return () => {
      isMounted = false;
    };
  }, [isOpen, keyword, projectId, locationCode, languageCode, platform]);

  if (!isOpen || !keyword) return null;

  const handleApplyCached = () => {
    if (statusCheck?.cachedResult) {
      onSuccess(statusCheck.cachedResult);
      onClose();
    }
  };

  const handleExecuteFreshLookup = async () => {
    if (!userConfirmed) return;
    setCalculating(true);
    setError(null);

    try {
      const calculationResult = await calculateOnDemandKeywordDifficulty({
        data: {
          projectId,
          keyword,
          locationCode,
          languageCode,
          platform,
          confirmedByUser: true,
          confirmationToken: statusCheck?.confirmationToken ?? undefined,
        },
      });

      setResult(calculationResult);
      onSuccess(calculationResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "KD calculation failed.");
    } finally {
      setCalculating(false);
    }
  };

  const handleAnalyzeCompetitionCacheOnly = async () => {
    setAnalyzingCompetition(true);
    setError(null);
    try {
      const comp = await analyzeCachedKeywordCompetitionFn({
        data: {
          projectId,
          keyword,
          locationCode,
          languageCode,
          platform,
        },
      });
      setCompetitionResult(comp);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Cache-only competition inspection failed.",
      );
    } finally {
      setAnalyzingCompetition(false);
    }
  };

  const marketName =
    locationCode === 2818
      ? "Egypt (2818)"
      : locationCode === 2682
        ? "Saudi Arabia (2682)"
        : `Location ${locationCode}`;

  return (
    <div
      className="modal modal-open"
      role="dialog"
      aria-modal="true"
      aria-labelledby="calculate-kd-title"
    >
      <div className="modal-box max-w-lg p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="size-5 text-primary" />
              <h3 id="calculate-kd-title" className="text-lg font-bold">
                Calculate Keyword Difficulty
              </h3>
            </div>
            <p className="text-xs text-base-content/70 mt-1">
              On-demand organic difficulty powered by Mangools KWFinder
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm btn-circle btn-ghost"
            onClick={onClose}
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Target Details */}
        <div className="rounded-xl border border-base-300 bg-base-200/50 p-3.5 space-y-2 text-sm">
          <div className="flex justify-between items-center gap-2">
            <span className="text-base-content/70 text-xs">
              Target Keyword:
            </span>
            <span className="font-semibold break-words" dir="auto">
              <bdi>{keyword}</bdi>
            </span>
          </div>
          <div className="flex justify-between items-center gap-2">
            <span className="text-base-content/70 text-xs">Market:</span>
            <span className="font-medium text-xs">{marketName} · Arabic</span>
          </div>
          <div className="flex justify-between items-center gap-2">
            <span className="text-base-content/70 text-xs">Platform:</span>
            <div className="join">
              <button
                type="button"
                className={`join-item btn btn-xs ${
                  platform === "desktop" ? "btn-primary" : "btn-ghost"
                }`}
                onClick={() => setPlatform("desktop")}
                disabled={calculating || checkingStatus}
              >
                Desktop
              </button>
              <button
                type="button"
                className={`join-item btn btn-xs ${
                  platform === "mobile" ? "btn-primary" : "btn-ghost"
                }`}
                onClick={() => setPlatform("mobile")}
                disabled={calculating || checkingStatus}
              >
                Mobile
              </button>
            </div>
          </div>
        </div>

        {/* Loading state for pre-flight check */}
        {checkingStatus ? (
          <div className="flex items-center justify-center gap-2.5 py-6 text-sm text-base-content/70">
            <Loader2 className="size-4 animate-spin text-primary" />
            <span>Checking cache and Mangools quota…</span>
          </div>
        ) : null}

        {/* Error message */}
        {error ? (
          <div
            className="rounded-lg border border-error/30 bg-error/10 p-3 text-xs text-error space-y-1"
            role="alert"
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertCircle className="size-4 shrink-0" />
              <span>Calculation Failed</span>
            </div>
            <p className="break-words">{error}</p>
            <p className="text-[11px] text-error/80">
              Automatic retries are disabled to protect your quota.
            </p>
          </div>
        ) : null}

        {/* Case 1: Result available (either cached or freshly calculated) */}
        {!checkingStatus && result ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-success/30 bg-success/10 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-success flex items-center gap-1.5">
                  <CheckCircle className="size-4" />
                  {result.fromCache
                    ? result.stale
                      ? "Cached Difficulty (Stale)"
                      : "Cached Difficulty"
                    : "Difficulty Calculated"}
                </span>
                <span className="badge badge-sm badge-outline">
                  {result.source.toUpperCase()}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <DifficultyBadge value={result.keywordDifficulty} />
                  <span className="text-2xl font-bold tabular-nums">
                    {result.keywordDifficulty != null
                      ? `${result.keywordDifficulty}/100`
                      : "Unavailable"}
                  </span>
                </div>
                {result.keywordDifficulty != null ? (
                  <span className="badge badge-sm badge-outline font-semibold">
                    {getMangoolsDifficultyMeta(result.keywordDifficulty).label}
                  </span>
                ) : (
                  <span className="text-xs text-warning">
                    Provider reported no difficulty score for this term.
                  </span>
                )}
              </div>

              <div className="text-xs text-base-content/70 space-y-1 pt-1 border-t border-success/20">
                {result.updatedAt ? (
                  <div className="flex items-center gap-1.5">
                    <Clock className="size-3.5 text-base-content/50" />
                    <span>
                      Observed:{" "}
                      {new Date(result.updatedAt).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </span>
                  </div>
                ) : null}
                <div className="flex items-center gap-1.5">
                  <Info className="size-3.5 text-base-content/50" />
                  <span>
                    Confidence:{" "}
                    {result.confidence === "observed"
                      ? "Observed SERP"
                      : "Provider estimate"}
                    {result.fromCache
                      ? " · Zero credit spent"
                      : " · 1 credit verified"}
                  </span>
                </div>
              </div>
            </div>

            {/* Competitor metrics breakdown if available */}
            {result.competitorMetrics.length > 0 ? (
              <details className="rounded-lg border border-base-300 bg-base-100 p-2 text-xs">
                <summary className="cursor-pointer font-semibold py-1 px-2 select-none">
                  Top SERP Competitors ({result.competitorMetrics.length})
                </summary>
                <div className="mt-2 space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {result.competitorMetrics.map((comp) => (
                    <div
                      key={comp.rank}
                      className="flex items-center justify-between gap-2 p-1.5 rounded bg-base-200/50"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-base-content/50 shrink-0">
                          #{comp.rank}
                        </span>
                        <span
                          className="truncate font-medium"
                          title={comp.title}
                        >
                          {comp.domain || comp.url}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] text-base-content/70">
                        {comp.da != null ? <span>DA:{comp.da}</span> : null}
                        {comp.lps != null ? <span>LPS:{comp.lps}</span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              </details>
            ) : null}

            <div className="modal-action">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={handleApplyCached}
              >
                Done
              </button>
            </div>
          </div>
        ) : null}

        {/* Case 2: Fresh calculation needed */}
        {!checkingStatus && !result ? (
          <div className="space-y-4">
            {/* Quota / Status information */}
            {statusCheck?.reason === "NOT_CONFIGURED" ? (
              <div className="alert alert-warning text-xs">
                <AlertCircle className="size-4 shrink-0" />
                <span>
                  Mangools API key is not configured for your organization.
                  Please configure it in Organization Settings.
                </span>
              </div>
            ) : null}

            {statusCheck?.reason === "DISABLED" ? (
              <div className="alert alert-warning text-xs">
                <AlertCircle className="size-4 shrink-0" />
                <span>
                  Mangools is currently disabled for your organization. You can
                  enable it in Settings.
                </span>
              </div>
            ) : null}

            {statusCheck?.reason === "QUOTA_EXHAUSTED" ? (
              <div className="alert alert-error text-xs">
                <AlertCircle className="size-4 shrink-0" />
                <span>
                  Mangools SERP lookup quota is exhausted (0 remaining).
                </span>
              </div>
            ) : null}

            {statusCheck?.canCalculate ? (
              <div className="rounded-xl border border-base-300 bg-base-100 p-3.5 space-y-3 text-xs">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-base-content/70 flex items-center gap-1.5">
                    <Coins className="size-4 text-warning" />
                    Expected Cost:
                  </span>
                  <span className="font-bold text-base-content">
                    1 SERP Lookup Credit
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-base-content/70">Available Quota:</span>
                  <span className="font-semibold text-success tabular-nums">
                    {statusCheck.remainingLookups} remaining
                  </span>
                </div>

                <div className="pt-2 border-t border-base-300">
                  <label className="flex items-start gap-2.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-primary checkbox-xs mt-0.5"
                      checked={userConfirmed}
                      onChange={(e) => setUserConfirmed(e.target.checked)}
                      disabled={calculating}
                    />
                    <span className="text-xs text-base-content">
                      I confirm spending{" "}
                      <strong>
                        1{" "}
                        {statusCheck.chargeSource === "welcome"
                          ? "welcome"
                          : "daily"}{" "}
                        SERP lookup
                      </strong>{" "}
                      to calculate the difficulty for this keyword.
                    </span>
                  </label>
                </div>
              </div>
            ) : null}

            {competitionResult ? (
              <ModalCacheCompetitionBox competitionResult={competitionResult} />
            ) : null}

            <div className="modal-action flex-wrap justify-between gap-2">
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={() => void handleAnalyzeCompetitionCacheOnly()}
                disabled={analyzingCompetition || calculating}
                data-testid="modal-analyze-competition-btn"
              >
                {analyzingCompetition
                  ? "Checking Cache…"
                  : "Analyze Competition (Cache Only)"}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={onClose}
                  disabled={calculating}
                >
                  Cancel
                </button>
                {statusCheck?.canCalculate ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={!userConfirmed || calculating}
                    onClick={() => void handleExecuteFreshLookup()}
                  >
                    {calculating ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        <span>Calculating…</span>
                      </>
                    ) : (
                      "Calculate Difficulty"
                    )}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ModalCacheCompetitionBox({
  competitionResult,
}: {
  competitionResult: CachedCompetitionResult;
}) {
  const assessment = competitionResult.resolution.competitionAssessment;
  const missing = competitionResult.resolution.missingEvidenceReasons;
  return (
    <div
      className="rounded-xl border border-base-300 bg-base-200/40 p-3 text-xs space-y-1.5"
      data-testid="modal-cache-only-competition"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">
          Cache-Only SERP Competition (0 credits)
        </span>
        <span className="badge badge-xs badge-outline">
          Coverage: {competitionResult.resolution.evidenceCoverage}
        </span>
      </div>
      {assessment ? (
        <p className="text-base-content/80">
          Organic: {assessment.organicResultCount} · Unique Domains:{" "}
          {assessment.uniqueDomainCount} · Freshness:{" "}
          {competitionResult.resolution.freshness}
        </p>
      ) : (
        <p className="text-warning">{competitionResult.message}</p>
      )}
      {missing.length > 0 ? (
        <p className="text-[11px] text-base-content/60">
          {missing.join(" · ")}
        </p>
      ) : null}
    </div>
  );
}
