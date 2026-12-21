import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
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
  KdLockedSafeguardsStatus,
  KdPreferencesFields,
  KdValidationPlanPanel,
} from "./KeywordDifficultySettingsParts";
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
        <KdLockedSafeguardsStatus view={view} />

        {/* Configurable OpenSEO Preferences */}
        <KdPreferencesFields
          preferredKdSource={preferredKdSource}
          onPreferredKdSourceChange={setPreferredKdSource}
          retentionTier={retentionTier}
          onRetentionTierChange={setRetentionTier}
          monthlyCreditBudget={monthlyCreditBudget}
          onMonthlyCreditBudgetChange={setMonthlyCreditBudget}
          maxUrlsPerOperation={maxUrlsPerOperation}
          onMaxUrlsPerOperationChange={setMaxUrlsPerOperation}
          maxKeywordsPerOperation={maxKeywordsPerOperation}
          onMaxKeywordsPerOperationChange={setMaxKeywordsPerOperation}
        />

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

        {showPlan ? <KdValidationPlanPanel view={view} /> : null}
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
