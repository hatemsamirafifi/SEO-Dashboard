import type { NativeKdGovernanceConfig } from "@/server/features/settings/services/KeywordDifficultySettingsService";
import { NATIVE_KD_RETENTION_POLICIES } from "@/server/lib/keyword-difficulty/native-kd-governance";

export const DEFAULT_CLIENT_NATIVE_KD_CONFIG: NativeKdGovernanceConfig = {
  mode: "disabled",
  candidateVersion: "native_serp_competition_v2",
  manualCalculationEnabled: false,
  automaticCalculationsEnabled: false,
  maxKeywordsPerOperation: 10,
  serperMonthlyBudget: 500,
  oprMonthlyDomainBudget: 30_000,
  maxCrawlerUrlsPerOperation: 60,
  maxCrawlerRequestsPerOperation: 180,
  retentionPolicyId: "bounded_local_7d",
  evidenceFreshnessHours: 168,
  allowManualRefresh: true,
  externalAiTransmissionPolicy: "deny_all_restricted",
  licensingStatus: {
    serper: "permitted_internal_ephemeral_and_bounded_derived",
    openPageRank: "licensing_unresolved_derived_scoring_gated",
    oprDerivedScoringAllowed: false,
  },
  validationStatuses: {
    stageAHumanReview: "validation_pending_human_review",
    independentCohort: "validation_pending_independent_cohort",
    longitudinal: "validation_pending_longitudinal",
  },
};

export function NativeKdGovernanceSection({
  value,
  onChange,
}: {
  value: NativeKdGovernanceConfig;
  onChange: (next: NativeKdGovernanceConfig) => void;
}) {
  const update = (patch: Partial<NativeKdGovernanceConfig>) =>
    onChange({ ...value, ...patch });

  return (
    <div
      className="rounded-lg border border-base-300 bg-base-200/30 p-3 space-y-3 text-xs"
      data-testid="kd-settings-native-kd-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-semibold text-base-content">
            Native KD Experimental Governance
          </h4>
          <p className="text-[11px] text-base-content/65">
            Controls on-demand Native SERP Competition (v2). Separate from
            Mangools KD, SE Ranking KD, and KGR.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <span className="badge badge-outline badge-xs font-mono">
            AI Outbound: {value.externalAiTransmissionPolicy}
          </span>
          <span className="badge badge-warning badge-outline badge-xs font-mono">
            OPR Derived:{" "}
            {value.licensingStatus.oprDerivedScoringAllowed
              ? "allowed"
              : "gated"}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="form-control gap-1">
          <span className="font-medium text-base-content/80">
            Native KD Mode
          </span>
          <select
            className="select select-bordered select-sm"
            data-testid="native-kd-mode-select"
            value={value.mode}
            onChange={(e) => {
              const mode =
                e.target.value === "experimental_serp_only"
                  ? "experimental_serp_only"
                  : "disabled";
              update({
                mode,
                manualCalculationEnabled: mode === "experimental_serp_only",
              });
            }}
          >
            <option value="disabled">Disabled</option>
            <option value="experimental_serp_only">
              Experimental SERP-only (v2 / v1)
            </option>
            <option value="experimental_opr_enhanced" disabled>
              Experimental OPR-enhanced (Licensing-gated)
            </option>
            <option value="validated" disabled>
              Validated Production KD (Validation-gated)
            </option>
          </select>
        </label>

        <label className="form-control gap-1">
          <span className="font-medium text-base-content/80">
            Candidate Model
          </span>
          <select
            className="select select-bordered select-sm"
            value={value.candidateVersion}
            onChange={(e) =>
              update({
                candidateVersion:
                  e.target.value === "native_serp_competition_v1"
                    ? "native_serp_competition_v1"
                    : "native_serp_competition_v2",
              })
            }
          >
            <option value="native_serp_competition_v2">
              native_serp_competition_v2 (Recommended)
            </option>
            <option value="native_serp_competition_v1">
              native_serp_competition_v1 (Stage A legacy)
            </option>
            <option value="native_opr_enhanced_v2" disabled>
              native_opr_enhanced_v2 (OPR Gated)
            </option>
          </select>
        </label>

        <label className="form-control gap-1">
          <span className="font-medium text-base-content/80">
            Governed Local Retention Policy
          </span>
          <select
            className="select select-bordered select-sm"
            value={value.retentionPolicyId}
            onChange={(e) => {
              const v = NATIVE_KD_RETENTION_POLICIES.find(
                (p) => p === e.target.value,
              );
              if (v) update({ retentionPolicyId: v });
            }}
          >
            <option value="request_scoped_only">
              request_scoped_only (No persistence)
            </option>
            <option value="bounded_local_24h">bounded_local_24h</option>
            <option value="bounded_local_7d">bounded_local_7d</option>
            <option value="bounded_local_30d">bounded_local_30d</option>
            <option value="prohibited">prohibited (Block persistence)</option>
          </select>
        </label>

        <label className="form-control gap-1">
          <span className="font-medium text-base-content/80">
            Freshness Horizon (Hours)
          </span>
          <input
            type="number"
            min={1}
            max={720}
            className="input input-bordered input-sm font-mono"
            value={value.evidenceFreshnessHours}
            onChange={(e) =>
              update({
                evidenceFreshnessHours: Math.min(
                  720,
                  Math.max(1, Number(e.target.value) || 24),
                ),
              })
            }
          />
        </label>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <label className="form-control gap-1">
          <span className="text-[11px] text-base-content/75">Max Kw / Op</span>
          <input
            type="number"
            min={1}
            max={50}
            className="input input-bordered input-xs font-mono"
            value={value.maxKeywordsPerOperation}
            onChange={(e) =>
              update({
                maxKeywordsPerOperation: Math.min(
                  50,
                  Math.max(1, Number(e.target.value) || 1),
                ),
              })
            }
          />
        </label>
        <label className="form-control gap-1">
          <span className="text-[11px] text-base-content/75">
            Serper Mo. Cap
          </span>
          <input
            type="number"
            min={0}
            max={5000}
            className="input input-bordered input-xs font-mono"
            value={value.serperMonthlyBudget}
            onChange={(e) =>
              update({
                serperMonthlyBudget: Math.min(
                  5000,
                  Math.max(0, Number(e.target.value) || 0),
                ),
              })
            }
          />
        </label>
        <label className="form-control gap-1">
          <span className="text-[11px] text-base-content/75">
            Max Crawl URLs
          </span>
          <input
            type="number"
            min={5}
            max={100}
            className="input input-bordered input-xs font-mono"
            value={value.maxCrawlerUrlsPerOperation}
            onChange={(e) =>
              update({
                maxCrawlerUrlsPerOperation: Math.min(
                  100,
                  Math.max(5, Number(e.target.value) || 5),
                ),
              })
            }
          />
        </label>
        <label className="form-control gap-1">
          <span className="text-[11px] text-base-content/75">
            Max Crawl Reqs
          </span>
          <input
            type="number"
            min={10}
            max={300}
            className="input input-bordered input-xs font-mono"
            value={value.maxCrawlerRequestsPerOperation}
            onChange={(e) =>
              update({
                maxCrawlerRequestsPerOperation: Math.min(
                  300,
                  Math.max(10, Number(e.target.value) || 10),
                ),
              })
            }
          />
        </label>
      </div>

      <div className="flex flex-wrap gap-4 pt-1">
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={value.manualCalculationEnabled}
            disabled={value.mode === "disabled"}
            onChange={(e) =>
              update({ manualCalculationEnabled: e.target.checked })
            }
          />
          <span>Manual Calculation Enabled</span>
        </label>
        <label className="flex items-center gap-1.5 opacity-60 cursor-not-allowed">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={false}
            disabled
          />
          <span>Automatic Calculations (Locked Off)</span>
        </label>
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={value.allowManualRefresh}
            onChange={(e) => update({ allowManualRefresh: e.target.checked })}
          />
          <span>Allow Manual Refresh</span>
        </label>
      </div>

      <div className="flex flex-wrap gap-2 text-[11px] text-base-content/65 font-mono">
        <span>Serper: {value.licensingStatus.serper}</span>
        <span>· OPR: {value.licensingStatus.openPageRank}</span>
        <span>· Stage A: {value.validationStatuses.stageAHumanReview}</span>
        <span>· Cohort: {value.validationStatuses.independentCohort}</span>
      </div>
    </div>
  );
}
