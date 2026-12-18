import { Lock, ShieldAlert } from "lucide-react";
import type { KeywordDifficultySettingsView } from "@/server/features/settings/services/KeywordDifficultySettingsService";

export function KdLockedSafeguardsStatus({
  view,
}: {
  view: KeywordDifficultySettingsView;
}) {
  return (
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
  );
}

export function KdPreferencesFields(props: {
  preferredKdSource: "direct_provider" | "cache_only_competition";
  onPreferredKdSourceChange: (
    value: "direct_provider" | "cache_only_competition",
  ) => void;
  retentionTier: "24h" | "7d" | "30d";
  onRetentionTierChange: (value: "24h" | "7d" | "30d") => void;
  monthlyCreditBudget: number;
  onMonthlyCreditBudgetChange: (value: number) => void;
  maxUrlsPerOperation: number;
  onMaxUrlsPerOperationChange: (value: number) => void;
  maxKeywordsPerOperation: number;
  onMaxKeywordsPerOperationChange: (value: number) => void;
}) {
  const estimatedPerKeyword10Urls = 10 * 12;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
      <label className="form-control gap-1">
        <span className="font-medium text-base-content/80">
          Preferred Provider KD Source
        </span>
        <select
          className="select select-bordered select-sm"
          aria-label="Preferred provider KD source"
          data-testid="kd-settings-preferred-source"
          value={props.preferredKdSource}
          onChange={(e) => {
            const next = e.target.value;
            if (
              next === "direct_provider" ||
              next === "cache_only_competition"
            ) {
              props.onPreferredKdSourceChange(next);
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
          value={props.retentionTier}
          onChange={(e) => {
            const next = e.target.value;
            if (next === "24h" || next === "7d" || next === "30d") {
              props.onRetentionTierChange(next);
            }
          }}
        >
          <option value="24h">24 hours — Trial default (OpenSEO Policy)</option>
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
          value={props.monthlyCreditBudget}
          onChange={(e) =>
            props.onMonthlyCreditBudgetChange(Number(e.target.value) || 0)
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
            value={props.maxUrlsPerOperation}
            onChange={(e) =>
              props.onMaxUrlsPerOperationChange(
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
            value={props.maxKeywordsPerOperation}
            onChange={(e) =>
              props.onMaxKeywordsPerOperationChange(
                Math.min(500, Math.max(1, Number(e.target.value) || 1)),
              )
            }
          />
        </label>
      </div>
    </div>
  );
}

export function KdValidationPlanPanel({
  view,
}: {
  view: KeywordDifficultySettingsView;
}) {
  return (
    <div
      className="rounded-lg border border-base-300 bg-base-200/40 p-3 space-y-2 text-[11px]"
      data-testid="kd-settings-validation-plan-panel"
    >
      <div className="flex items-center gap-1.5 font-semibold text-base-content">
        <ShieldAlert className="size-3.5 text-primary shrink-0" />
        <span>
          Dry-Run Validation Plan ({view.validationPlan.executedRequests}{" "}
          requests executed · {view.validationPlan.creditsSpent} credits spent)
        </span>
      </div>
      <div dir="auto" className="space-y-1 text-base-content/80">
        <p>
          <strong>{view.validationPlan.stageA.label}:</strong>{" "}
          {view.validationPlan.stageA.costPlan.expectedUniqueUrlsAfterDedup}{" "}
          expected dedup URLs ≈{" "}
          {
            view.validationPlan.stageA.costPlan
              .expectedSeRankingCreditsAfterDedup
          }{" "}
          credits (worst case{" "}
          {view.validationPlan.stageA.costPlan.worstCaseSeRankingCredits}) ·
          Trial pacing: 1 RPS allowed.
        </p>
        <p>
          <strong>{view.validationPlan.stageB.label}:</strong>{" "}
          {view.validationPlan.stageB.costPlan.expectedUniqueUrlsAfterDedup}{" "}
          expected dedup URLs ≈{" "}
          {
            view.validationPlan.stageB.costPlan
              .expectedSeRankingCreditsAfterDedup
          }{" "}
          credits (worst case{" "}
          {view.validationPlan.stageB.costPlan.worstCaseSeRankingCredits}).
        </p>
        <p className="text-base-content/65">
          <strong>Serper Caveats:</strong>{" "}
          {view.validationPlan.stageA.serperDeviceTargetingCaveats.join(" ")}
        </p>
      </div>
    </div>
  );
}
