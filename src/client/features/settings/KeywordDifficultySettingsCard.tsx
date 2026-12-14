import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Lock, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type {
  KeywordDifficultySettingsView,
  SaveKeywordDifficultySettingsPatch,
} from "@/server/features/settings/services/KeywordDifficultySettingsService";
import {
  DEFAULT_CLIENT_NATIVE_KD_CONFIG,
  NativeKdGovernanceSection,
} from "./NativeKdGovernanceSection";
import {
  getKeywordDifficultySettingsFn,
  saveKeywordDifficultySettingsFn,
} from "@/serverFunctions/keywordDifficultySettings";

export function KeywordDifficultySettingsPanel({
  view,
  onSave,
  isSaving,
}: {
  view: KeywordDifficultySettingsView;
  onSave: (patch: SaveKeywordDifficultySettingsPatch) => void;
  isSaving: boolean;
}) {
  const [preferredKdSource, setPreferredKdSource] = useState(
    view.contract.preferredKdSource,
  );
  const [retentionTier, setRetentionTier] = useState<"24h" | "7d" | "30d">(
    view.contract.retentionPolicy.tier,
  );
  const [monthlyCreditBudget, setMonthlyCreditBudget] = useState(
    view.contract.monthlyCreditBudget,
  );
  const [maxUrlsPerOperation, setMaxUrlsPerOperation] = useState(
    view.contract.maxUrlsPerOperation,
  );
  const [maxKeywordsPerOperation, setMaxKeywordsPerOperation] = useState(
    view.contract.maxKeywordsPerOperation,
  );
  const [nativeKd, setNativeKd] = useState(
    view.nativeKd ?? DEFAULT_CLIENT_NATIVE_KD_CONFIG,
  );
  const [showPlan, setShowPlan] = useState(false);

  useEffect(() => {
    setPreferredKdSource(view.contract.preferredKdSource);
    setRetentionTier(view.contract.retentionPolicy.tier);
    setMonthlyCreditBudget(view.contract.monthlyCreditBudget);
    setMaxUrlsPerOperation(view.contract.maxUrlsPerOperation);
    setMaxKeywordsPerOperation(view.contract.maxKeywordsPerOperation);
    setNativeKd(view.nativeKd ?? DEFAULT_CLIENT_NATIVE_KD_CONFIG);
  }, [view]);

  const estimatedPerKeyword10Urls = 10 * 12;

  return (
    <div
      className="card bg-base-100 border border-base-300"
      data-testid="kd-settings-card"
    >
      <div className="card-body p-4 space-y-4 text-start">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="font-semibold text-sm flex flex-wrap items-center gap-2">
              <span>Keyword Difficulty Governance</span>
              <span
                className="badge badge-warning badge-outline badge-xs"
                data-testid="kd-settings-engine-c-badge"
              >
                Engine C: {view.engineCStatus}
              </span>
            </h3>
            <p className="text-xs text-base-content/65 mt-0.5">
              Controls Keyword Difficulty sourcing, OpenSEO retention policy,
              and proposed planning budgets without touching active provider
              budgets.
            </p>
          </div>
          <span className="badge badge-ghost badge-xs">
            Direct &amp; Cache-Only Active
          </span>
        </div>

        {/* Locked Status Gates (Read-Only) */}
        <div
          className="rounded-lg border border-warning/40 bg-warning/10 p-3 space-y-1.5 text-xs"
          data-testid="kd-settings-locked-status"
        >
          <div className="flex items-center gap-1.5 font-medium text-base-content">
            <Lock className="size-3.5 text-warning shrink-0" />
            <span>Locked Safeguards (Cannot Be Overridden Here)</span>
          </div>
          <p className="text-base-content/75">
            <strong>Licensing Gate:</strong>{" "}
            {view.licensingState.writtenConfirmationReceived
              ? "Written confirmation recorded"
              : "Written provider confirmation NOT received"}
            {" — "}
            {view.licensingState.summary}
          </p>
          <p className="text-base-content/75">
            <strong>Billing Protective Block:</strong>{" "}
            {view.billingExposureSummary.note}
          </p>
          <div className="flex flex-wrap gap-2 pt-1 text-[11px] text-base-content/70">
            <span className="badge badge-outline badge-xs">
              Independent KD: Disabled
            </span>
            <span className="badge badge-outline badge-xs">
              Auto-Refresh: Disabled
            </span>
            <span className="badge badge-outline badge-xs">
              Explicit Paid Confirmation: Required
            </span>
          </div>
        </div>

        {/* Configurable OpenSEO Preferences */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="form-control gap-1">
            <span className="font-medium text-base-content/80">
              Preferred Provider KD Source
            </span>
            <select
              className="select select-bordered select-sm"
              aria-label="Preferred provider KD source"
              data-testid="kd-settings-preferred-source"
              value={preferredKdSource}
              onChange={(e) => {
                const next = e.target.value;
                if (
                  next === "direct_provider" ||
                  next === "cache_only_competition"
                ) {
                  setPreferredKdSource(next);
                }
              }}
            >
              <option value="direct_provider">
                Direct Provider KD (Mangools / Historical / SERP)
              </option>
              <option value="cache_only_competition">
                Cache-Only Competition Intelligence (0 credits)
              </option>
            </select>
          </label>

          <label className="form-control gap-1">
            <span className="font-medium text-base-content/80">
              Planned Internal Cache Retention (OpenSEO Policy)
            </span>
            <select
              className="select select-bordered select-sm"
              aria-label="Planned internal cache retention policy"
              data-testid="kd-settings-retention-tier"
              value={retentionTier}
              onChange={(e) => {
                const next = e.target.value;
                if (next === "24h" || next === "7d" || next === "30d") {
                  setRetentionTier(next);
                }
              }}
            >
              <option value="24h">
                24 hours — Trial default (OpenSEO Policy)
              </option>
              <option value="7d">
                7 days — Paid short-horizon (OpenSEO Policy)
              </option>
              <option value="30d">
                30 days — Paid monthly cap (OpenSEO Policy)
              </option>
            </select>
            <span className="text-[11px] text-base-content/55">
              OpenSEO engineering policy only (not a provider mandate). Expiry
              clamps to subscription end; no post-expiration serving.
            </span>
          </label>

          <label className="form-control gap-1">
            <span className="font-medium text-base-content/80">
              Proposed Monthly Planning Credit Cap
            </span>
            <input
              type="number"
              min={0}
              max={100000}
              className="input input-bordered input-sm font-mono"
              aria-label="Proposed monthly planning credit cap"
              value={monthlyCreditBudget}
              onChange={(e) =>
                setMonthlyCreditBudget(Number(e.target.value) || 0)
              }
            />
            <span className="text-[11px] text-base-content/55">
              Planning cap only — does not modify active SE Ranking or Mangools
              budgets. ~{estimatedPerKeyword10Urls} credits / 10-URL SERP worst
              case.
            </span>
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label className="form-control gap-1">
              <span className="font-medium text-base-content/80">
                Max URLs / Op
              </span>
              <input
                type="number"
                min={1}
                max={100}
                className="input input-bordered input-sm font-mono"
                aria-label="Max URLs per operation"
                value={maxUrlsPerOperation}
                onChange={(e) =>
                  setMaxUrlsPerOperation(
                    Math.min(100, Math.max(1, Number(e.target.value) || 1)),
                  )
                }
              />
            </label>
            <label className="form-control gap-1">
              <span className="font-medium text-base-content/80">
                Max Keywords / Op
              </span>
              <input
                type="number"
                min={1}
                max={500}
                className="input input-bordered input-sm font-mono"
                aria-label="Max keywords per operation"
                value={maxKeywordsPerOperation}
                onChange={(e) =>
                  setMaxKeywordsPerOperation(
                    Math.min(500, Math.max(1, Number(e.target.value) || 1)),
                  )
                }
              />
            </label>
          </div>
        </div>

        <NativeKdGovernanceSection value={nativeKd} onChange={setNativeKd} />

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <button
            type="button"
            className="btn btn-ghost btn-xs gap-1"
            aria-expanded={showPlan}
            data-testid="kd-settings-validation-plan-toggle"
            onClick={() => setShowPlan((prev) => !prev)}
          >
            {showPlan ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            Staged Real-World Validation Plan (Stage A → Stage B)
          </button>

          <button
            type="button"
            className="btn btn-primary btn-xs"
            disabled={isSaving}
            data-testid="kd-settings-save-btn"
            onClick={() =>
              onSave({
                preferredKdSource,
                retentionTier,
                monthlyCreditBudget,
                maxUrlsPerOperation,
                maxKeywordsPerOperation,
                nativeKd: {
                  mode: nativeKd.mode,
                  candidateVersion: nativeKd.candidateVersion,
                  manualCalculationEnabled: nativeKd.manualCalculationEnabled,
                  maxKeywordsPerOperation: nativeKd.maxKeywordsPerOperation,
                  serperMonthlyBudget: nativeKd.serperMonthlyBudget,
                  oprMonthlyDomainBudget: nativeKd.oprMonthlyDomainBudget,
                  maxCrawlerUrlsPerOperation:
                    nativeKd.maxCrawlerUrlsPerOperation,
                  maxCrawlerRequestsPerOperation:
                    nativeKd.maxCrawlerRequestsPerOperation,
                  retentionPolicyId: nativeKd.retentionPolicyId,
                  evidenceFreshnessHours: nativeKd.evidenceFreshnessHours,
                  allowManualRefresh: nativeKd.allowManualRefresh,
                },
              })
            }
          >
            {isSaving ? "Saving..." : "Save KD Preferences"}
          </button>
        </div>

        {showPlan ? (
          <div
            className="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-2 text-[11px]"
            data-testid="kd-settings-validation-plan-panel"
          >
            <div className="flex items-center gap-1.5 font-semibold text-base-content">
              <ShieldAlert className="size-3.5 text-primary shrink-0" />
              <span>
                Dry-Run Validation Plan ({view.validationPlan.executedRequests}{" "}
                requests executed · {view.validationPlan.creditsSpent} credits
                spent)
              </span>
            </div>
            <div dir="auto" className="space-y-1 text-base-content/80">
              <p>
                <strong>{view.validationPlan.stageA.label}:</strong>{" "}
                {
                  view.validationPlan.stageA.costPlan
                    .expectedUniqueUrlsAfterDedup
                }{" "}
                expected dedup URLs ≈{" "}
                {
                  view.validationPlan.stageA.costPlan
                    .expectedSeRankingCreditsAfterDedup
                }{" "}
                credits (worst case{" "}
                {view.validationPlan.stageA.costPlan.worstCaseSeRankingCredits})
                · Trial pacing: 1 RPS allowed.
              </p>
              <p>
                <strong>{view.validationPlan.stageB.label}:</strong>{" "}
                {
                  view.validationPlan.stageB.costPlan
                    .expectedUniqueUrlsAfterDedup
                }{" "}
                expected dedup URLs ≈{" "}
                {
                  view.validationPlan.stageB.costPlan
                    .expectedSeRankingCreditsAfterDedup
                }{" "}
                credits (worst case{" "}
                {view.validationPlan.stageB.costPlan.worstCaseSeRankingCredits}
                ).
              </p>
              <p className="text-base-content/65">
                <strong>Serper Caveats:</strong>{" "}
                {view.validationPlan.stageA.serperDeviceTargetingCaveats.join(
                  " ",
                )}
              </p>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function KeywordDifficultySettingsCard() {
  const queryClient = useQueryClient();
  const { data: view, isLoading } = useQuery({
    queryKey: ["keyword-difficulty-settings"],
    queryFn: () => getKeywordDifficultySettingsFn({ data: {} }),
  });

  const saveMutation = useMutation({
    mutationFn: (patch: SaveKeywordDifficultySettingsPatch) =>
      saveKeywordDifficultySettingsFn({ data: { patch } }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["keyword-difficulty-settings"], updated);
      toast.success("Keyword Difficulty preferences saved.");
    },
    onError: (err) => {
      toast.error(
        err instanceof Error ? err.message : "Failed to save KD preferences.",
      );
    },
  });

  if (isLoading || !view) {
    return (
      <div className="card bg-base-100 border border-base-300 p-4 text-xs text-base-content/60">
        Loading Keyword Difficulty governance settings...
      </div>
    );
  }

  return (
    <KeywordDifficultySettingsPanel
      view={view}
      isSaving={saveMutation.isPending}
      onSave={(patch) => saveMutation.mutate(patch)}
    />
  );
}
