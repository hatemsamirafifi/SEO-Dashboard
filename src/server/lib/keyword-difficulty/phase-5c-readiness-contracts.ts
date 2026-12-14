/**
 * Phase 5C — Longitudinal Validation Protocol (30/90/180d), Licensing Matrix,
 * Future Bounded Live-Validation Cost Plan, and KR/SAM Result Contracts.
 *
 * Read-only specifications and guards only: never executes live requests,
 * never sets `writtenConfirmationReceived: true`, never mutates Rank Tracking
 * or GSC, and keeps production independent KD pinned to `null` (`inactive_blocked`).
 */
import { z } from "zod";
import {
  SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET,
  SERANKING_BACKLINKS_BATCH_MAX_TARGETS,
  SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET,
} from "@/server/lib/seranking/credits-pricing";
import {
  assessSeRankingPermissionMatrix,
  type SeRankingDeploymentMode,
} from "@/server/lib/seranking/internal-cache-licensing";

// 1. Prospective Longitudinal Validation Specification (Section 8)

export function createLongitudinalMonitoringProtocol() {
  return {
    protocolVersion: "phase-5c-longitudinal-v1" as const,
    observationWindowsDays: [30, 90, 180] as const,
    authorizedDataSources: [
      "existing_rank_tracking_after_approval",
      "existing_gsc_after_approval",
    ] as const,
    causalityClaimed: false as const,
    mutatesRankTrackingOrGsc: false as const,
    confoundersSeparatedFromGeneralSerpPressure: [
      "target_website_authority",
      "content_quality_and_depth",
      "content_publication_date",
      "technical_seo_health_and_crawlability",
      "search_intent_alignment",
      "explicit_seo_interventions",
      "target_backlink_acquisition_changes",
      "baseline_serp_ranking_volatility",
    ] as const,
    outcomeCensoringTaxonomy: [
      "observed_top10_entry",
      "observed_top20_progress_without_top10",
      "observed_non_entry_after_window",
      "right_censored_missing_tracking_window",
      "excluded_scope_or_url_changed",
    ] as const,
  };
}

// 2. Licensing Authorization States & Future Bounded Validation Cost Plan (Section 9)

export const PHASE_5C_LICENSING_GATES = [
  "internal_analytics",
  "bounded_internal_caching",
  "independent_derived_scoring",
  "private_model_calibration",
  "historical_derived_score_retention",
  "cross_project_data_reuse",
] as const;

export function buildPhase5cLicensingAuthorizationState(params?: {
  deploymentMode?: SeRankingDeploymentMode;
  isTrial?: boolean;
}) {
  const matrix = assessSeRankingPermissionMatrix({
    deploymentMode: params?.deploymentMode ?? "private_local_internal",
    isTrial: params?.isTrial ?? true,
    writtenConfirmationReceived: false,
  });
  return {
    writtenConfirmationReceived: false as const,
    technicalCachingEqualsLegalAuthorization: false as const,
    gates: PHASE_5C_LICENSING_GATES.map((gate) => ({
      gate,
      status:
        gate === "internal_analytics" ||
        gate === "bounded_internal_caching" ||
        gate === "cross_project_data_reuse"
          ? ("conditionally_permitted_subject_to_tos_and_policy" as const)
          : ("blocked_pending_written_confirmation_and_validation" as const),
      writtenConfirmationReceived: false as const,
    })),
    underlyingToSPermissionMatrix: matrix.permissions,
  };
}

export function planFutureBoundedLiveValidationCost(params: {
  keywordCount: number;
  positionsPerKeyword?: number;
  estimatedDeduplicationSavingsRatio?: number;
  protectiveBillingBlockActive: boolean;
  licensingWrittenConfirmationReceived?: boolean;
}) {
  const positions = params.positionsPerKeyword ?? 10;
  const worstCaseUniqueUrls = params.keywordCount * positions;
  const dedupRatio = Math.max(
    0,
    Math.min(0.8, params.estimatedDeduplicationSavingsRatio ?? 0.35),
  );
  const expectedUniqueUrlsAfterDedup = Math.ceil(
    worstCaseUniqueUrls * (1 - dedupRatio),
  );
  const perUrlCombined =
    SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET +
    SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET;
  const worstCaseCredits = worstCaseUniqueUrls * perUrlCombined;
  const expectedCreditsAfterDedup =
    expectedUniqueUrlsAfterDedup * perUrlCombined;

  return {
    dryRunOnly: true as const,
    executedRequests: 0 as const,
    creditsSpent: 0 as const,
    executionAllowed: false as const,
    preconditionsRequiredBeforeExecution: [
      "written_provider_confirmation_or_scope_clearance",
      "historical_528_credit_billing_reconciliation_cleared_by_operator",
      "trial_1_rps_rate_limit_or_paid_plan_verified",
      "scheduler_verified_stopped",
    ] as const,
    blockersCurrentlyActive: {
      protectiveBillingBlockActive: params.protectiveBillingBlockActive,
      writtenConfirmationReceived: false as const,
    },
    keywordCount: params.keywordCount,
    serperSearchRequestsEstimate: params.keywordCount,
    worstCaseUniqueUrls,
    expectedUniqueUrlsAfterDedup,
    maxTargetsPerSeRankingBatch: SERANKING_BACKLINKS_BATCH_MAX_TARGETS,
    worstCaseSeRankingHttpBatches:
      Math.ceil(worstCaseUniqueUrls / SERANKING_BACKLINKS_BATCH_MAX_TARGETS) *
      2,
    expectedSeRankingHttpBatches:
      Math.ceil(
        expectedUniqueUrlsAfterDedup / SERANKING_BACKLINKS_BATCH_MAX_TARGETS,
      ) * 2,
    worstCaseSeRankingCredits: worstCaseCredits,
    expectedSeRankingCreditsAfterDedup: expectedCreditsAfterDedup,
  };
}

// 3. Final Keyword Research & SAM Validation Result Contracts (Section 10)

export const phase5cValidationResultContractSchema = z.object({
  contractVersion: z.literal("phase-5c-validation-result-v1"),
  activeSamModified: z.literal(false),
  newPaidMcpRoutesExposed: z.literal(false),
  productionIndependentKd: z.null(),
  engineCStatus: z.literal("inactive_blocked"),
  modelVersion: z.string().min(1),
  validationStatus: z.enum([
    "unvalidated_synthetic_only",
    "blocked_pending_licensing",
    "abstained",
  ]),
  sourceProvenance: z.enum([
    "synthetic_fixture_only",
    "no_live_independent_source",
  ]),
  difficultyScore: z.object({
    productionNumericKd: z.null(),
    syntheticExperimentalScore: z.number().min(0).max(100).nullable(),
    syntheticOnly: z.literal(true),
  }),
  evidenceQuality: z.object({
    organicPositionCoveragePct: z.number().min(0).max(100),
    verifiedPageAuthorityCoveragePct: z.number().min(0).max(100),
    confidenceTier: z.enum(["high", "moderate", "low", "abstain"]),
  }),
  confidenceLimitations: z.array(z.string().min(1)).min(1),
  abstentionReason: z.string().nullable(),
  competitorStrengthExplanations: z.array(
    z.object({
      group: z.string().min(1),
      summary: z.string().min(1),
      contributionPoints: z.number(),
    }),
  ),
  estimatedRefreshCost: z.object({
    authorityRequests: z.number().int().min(0),
    refdomainsRequests: z.number().int().min(0),
    estimatedCredits: z.number().int().min(0),
  }),
});

export type Phase5cValidationResultContract = z.infer<
  typeof phase5cValidationResultContractSchema
>;

export function buildPhase5cValidationResultContract(params: {
  modelVersion: string;
  syntheticExperimentalScore: number | null;
  organicPositionCoveragePct: number;
  verifiedPageAuthorityCoveragePct: number;
  confidenceTier: "high" | "moderate" | "low" | "abstain";
  abstentionReason: string | null;
  competitorStrengthExplanations: Phase5cValidationResultContract["competitorStrengthExplanations"];
  estimatedRefreshCost: Phase5cValidationResultContract["estimatedRefreshCost"];
}): Phase5cValidationResultContract {
  return phase5cValidationResultContractSchema.parse({
    contractVersion: "phase-5c-validation-result-v1",
    activeSamModified: false,
    newPaidMcpRoutesExposed: false,
    productionIndependentKd: null,
    engineCStatus: "inactive_blocked",
    modelVersion: params.modelVersion,
    validationStatus: params.abstentionReason
      ? "abstained"
      : "blocked_pending_licensing",
    sourceProvenance: "synthetic_fixture_only",
    difficultyScore: {
      productionNumericKd: null,
      syntheticExperimentalScore: params.syntheticExperimentalScore,
      syntheticOnly: true,
    },
    evidenceQuality: {
      organicPositionCoveragePct: params.organicPositionCoveragePct,
      verifiedPageAuthorityCoveragePct: params.verifiedPageAuthorityCoveragePct,
      confidenceTier: params.confidenceTier,
    },
    confidenceLimitations: [
      "Experimental synthetic score only; NEVER exposed as a measured real-world keyword score.",
      "Evidence confidence is a reliability indicator, not a statistical probability of ranking.",
    ],
    abstentionReason: params.abstentionReason,
    competitorStrengthExplanations: params.competitorStrengthExplanations,
    estimatedRefreshCost: params.estimatedRefreshCost,
  });
}
