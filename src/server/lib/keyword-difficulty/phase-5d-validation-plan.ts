/**
 * Phase 5D — Staged Real-World Validation Plan (Stage A -> Stage B).
 *
 * Strictly a read-only readiness plan and cost breakdown (`dryRunOnly: true`,
 * `executedRequests: 0`, `creditsSpent: 0`). Never executes live API calls
 * and never enables production Engine C scoring.
 */
import { planFutureBoundedLiveValidationCost } from "./phase-5c-readiness-contracts";

export type StagedValidationStagePlan = {
  stageId: "stage_a" | "stage_b";
  label: string;
  keywordRange: { min: number; max: number };
  costPlan: ReturnType<typeof planFutureBoundedLiveValidationCost>;
  executionRateLimitPolicy: {
    trialAccountRpsAllowed: 1;
    honorRetryAfterOver60s: true;
  };
  serperDeviceTargetingCaveats: readonly string[];
  requiredApprovalGates: readonly string[];
};

export type StagedRealWorldValidationPlan = {
  dryRunOnly: true;
  executedRequests: 0;
  creditsSpent: 0;
  productionEngineCStatus: "inactive_blocked";
  primaryCandidateModel: "rank_aware_weak_adjusted_v1";
  stageA: StagedValidationStagePlan;
  stageB: StagedValidationStagePlan;
  progressionCriteriaFromAToB: readonly string[];
};

const SHARED_SERPER_CAVEATS = [
  "Verify Serper device parameter parity (`desktop` vs `mobile`) against expected target scope before trusting SERP rank comparability.",
  "Verify explicit `gl` market and `hl` language parameters on every Stage A/B Serper response (fail-closed abstention on market/device mismatch).",
  "Never treat Serper organic snippet positions as contemporaneous with cached backlink measurements beyond 24h skew.",
] as const;

export function buildStagedRealWorldValidationPlan(params?: {
  protectiveBillingBlockActive?: boolean;
  licensingWrittenConfirmationReceived?: boolean;
}): StagedRealWorldValidationPlan {
  const protectiveBlock = params?.protectiveBillingBlockActive ?? true;
  const licensingConfirmed =
    params?.licensingWrittenConfirmationReceived ?? false;

  const stageACost = planFutureBoundedLiveValidationCost({
    keywordCount: 30,
    positionsPerKeyword: 10,
    estimatedDeduplicationSavingsRatio: 0.35,
    protectiveBillingBlockActive: protectiveBlock,
    licensingWrittenConfirmationReceived: licensingConfirmed,
  });

  const stageBCost = planFutureBoundedLiveValidationCost({
    keywordCount: 300,
    positionsPerKeyword: 10,
    estimatedDeduplicationSavingsRatio: 0.35,
    protectiveBillingBlockActive: protectiveBlock,
    licensingWrittenConfirmationReceived: licensingConfirmed,
  });

  return {
    dryRunOnly: true,
    executedRequests: 0,
    creditsSpent: 0,
    productionEngineCStatus: "inactive_blocked",
    primaryCandidateModel: "rank_aware_weak_adjusted_v1",
    stageA: {
      stageId: "stage_a",
      label: "Stage A — Bounded Stratification Sample (20–30 diverse keywords)",
      keywordRange: { min: 20, max: 30 },
      costPlan: stageACost,
      executionRateLimitPolicy: {
        trialAccountRpsAllowed: 1,
        honorRetryAfterOver60s: true,
      },
      serperDeviceTargetingCaveats: [...SHARED_SERPER_CAVEATS],
      requiredApprovalGates: [
        "operator_explicit_stage_a_authorization",
        "billing_protective_block_cleared_or_explicit_waiver",
        "written_provider_confirmation_if_derived_scoring_enabled",
      ],
    },
    stageB: {
      stageId: "stage_b",
      label: "Stage B — Broader Calibration Cohort (300 keywords)",
      keywordRange: { min: 300, max: 300 },
      costPlan: stageBCost,
      executionRateLimitPolicy: {
        trialAccountRpsAllowed: 1,
        honorRetryAfterOver60s: true,
      },
      serperDeviceTargetingCaveats: [...SHARED_SERPER_CAVEATS],
      requiredApprovalGates: [
        "stage_a_progression_gate_passed",
        "written_provider_confirmation_received",
        "operator_explicit_stage_b_budget_approval",
        "billing_reconciliation_clean_zero_unresolved",
      ],
    },
    progressionCriteriaFromAToB: [
      "Stage A spearman_rank_correlation >= 0.55 against independent historical outcomes without boundary distortion around ILR 15->16.",
      "Abstention rate stays predictable (< 20%) under real Arabic & English Serper device-targeted snapshots.",
      "100% provider billing reconciliation match on Stage A spend (zero unattributed credit drift).",
      "Written SE Ranking confirmation covering derived internal KD calibration received prior to any Stage B activation.",
    ],
  };
}
