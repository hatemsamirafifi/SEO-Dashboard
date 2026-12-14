/**
 * Phase 5A — SE Ranking API internal cache licensing policy gate.
 *
 * Fail-closed retention policy evaluation for SE Ranking internal response
 * caching. IMPORTANT ATTRIBUTION: the 24h/7d/30d retention durations are
 * OpenSEO ENGINEERING policies, NOT provider-mandated retention periods.
 * The general ToS permission matrix (four governance layers per permission)
 * lives in `./internal-cache-permission-matrix` and is re-exported here for
 * a stable import surface.
 */
import { z } from "zod";
import {
  deploymentModeSchema,
  intendedUseSchema,
  type SeRankingIntendedUse,
} from "./internal-cache-permission-matrix";

export {
  SERANKING_API_TOS_EFFECTIVE_DATE,
  assessSeRankingPermissionMatrix,
  deploymentModeSchema,
  intendedUseSchema,
  type SeRankingDeploymentMode,
  type SeRankingIntendedUse,
  type SeRankingPermissionAssessmentItem,
  type SeRankingPermissionMatrixAssessment,
  type SeRankingPermissionWrittenAuthorization,
} from "./internal-cache-permission-matrix";

/** All retention tiers are OpenSEO engineering policies, not provider mandates. */
export const SERANKING_INTERNAL_CACHE_POLICY_SOURCE =
  "openseo_engineering_policy" as const;

export const SERANKING_INTERNAL_CACHE_RETENTION_POLICIES = {
  "24h": {
    tier: "24h" as const,
    ttlSeconds: 86_400,
    allowedOnTrial: true,
    requiresWrittenConfirmation: false,
    recommendation: "recommended_default" as const,
    policySource: SERANKING_INTERNAL_CACHE_POLICY_SOURCE,
  },
  "7d": {
    tier: "7d" as const,
    ttlSeconds: 604_800,
    allowedOnTrial: false,
    requiresWrittenConfirmation: false,
    recommendation: "optional_active_paid_internal" as const,
    policySource: SERANKING_INTERNAL_CACHE_POLICY_SOURCE,
  },
  "30d": {
    tier: "30d" as const,
    ttlSeconds: 2_592_000,
    allowedOnTrial: false,
    requiresWrittenConfirmation: false,
    recommendation:
      "optional_upper_bound_paid_internal_with_strict_non_mirroring" as const,
    policySource: SERANKING_INTERNAL_CACHE_POLICY_SOURCE,
  },
} as const;

export type SeRankingRetentionTier =
  keyof typeof SERANKING_INTERNAL_CACHE_RETENTION_POLICIES;

export const subscriptionStatusSchema = z.enum([
  "active",
  "expired",
  "disabled",
  "inactive",
  "unknown",
]);
export type SeRankingPolicySubscriptionStatus = z.infer<
  typeof subscriptionStatusSchema
>;

export const internalCachePolicyContextSchema = z.object({
  deploymentMode: deploymentModeSchema,
  intendedUse: intendedUseSchema,
  retentionTier: z.string().min(1),
  subscriptionStatus: subscriptionStatusSchema,
  isTrial: z.boolean().default(false),
  subscriptionExpiresAtUtc: z.string().min(1).nullable().optional(),
  now: z.date().optional(),
  writtenConfirmationReceived: z.boolean().optional(),
  writtenConfirmationReference: z.string().nullable().optional(),
});

export type SeRankingInternalCachePolicyContext = z.input<
  typeof internalCachePolicyContextSchema
>;

const BLOCKED_INTENDED_USES = new Set<SeRankingIntendedUse>([
  "retention_after_expiration",
  "independent_kd_scoring",
  "model_calibration",
  "competing_datasets_or_services",
]);

function hasVerifiedWrittenConfirmation(
  received: boolean | undefined,
  reference: string | null | undefined,
): boolean {
  return (
    received === true &&
    typeof reference === "string" &&
    reference.trim().length > 0
  );
}

export type SeRankingInternalCachePolicyDecision =
  | {
      allowed: true;
      reason: null;
      authorityBasis: "general_tos_section_8_2" | "written_confirmation";
      retentionTier: SeRankingRetentionTier;
      ttlSeconds: number;
      writtenConfirmationReceived: boolean;
      policySource: typeof SERANKING_INTERNAL_CACHE_POLICY_SOURCE;
    }
  | {
      allowed: false;
      reason: string;
      authorityBasis:
        | "general_tos_contractual_permission"
        | "requires_prior_written_consent"
        | "blocked_post_term_survival"
        | "blocked_pending_validation_and_legal_review";
      retentionTier: null;
      ttlSeconds: 0;
      writtenConfirmationReceived: boolean;
      policySource: typeof SERANKING_INTERNAL_CACHE_POLICY_SOURCE;
    };

function denyPolicy(
  reason: string,
  authorityBasis:
    | "general_tos_contractual_permission"
    | "requires_prior_written_consent"
    | "blocked_post_term_survival"
    | "blocked_pending_validation_and_legal_review",
  writtenConfirmationReceived = false,
): SeRankingInternalCachePolicyDecision {
  return {
    allowed: false,
    reason,
    authorityBasis,
    retentionTier: null,
    ttlSeconds: 0,
    writtenConfirmationReceived,
    policySource: SERANKING_INTERNAL_CACHE_POLICY_SOURCE,
  };
}

/**
 * Fail-closed licensing policy gate for SE Ranking internal response caching.
 * Distinguishes general Section 8.2 / 7.1 internal permissions from
 * account-specific written confirmation (`writtenConfirmationReceived`).
 * Retention durations are OpenSEO engineering policies, never
 * provider-mandated retention periods.
 */
export function evaluateSeRankingInternalCachePolicy(
  input: SeRankingInternalCachePolicyContext,
): SeRankingInternalCachePolicyDecision {
  const parsed = internalCachePolicyContextSchema.safeParse(input);
  if (!parsed.success) {
    return denyPolicy(
      "invalid_licensing_policy_context",
      "general_tos_contractual_permission",
    );
  }
  const ctx = parsed.data;
  if (
    ctx.writtenConfirmationReceived === true &&
    !hasVerifiedWrittenConfirmation(true, ctx.writtenConfirmationReference)
  ) {
    return denyPolicy(
      "unverified_written_confirmation_claim",
      "requires_prior_written_consent",
      false,
    );
  }
  const confirmed = hasVerifiedWrittenConfirmation(
    ctx.writtenConfirmationReceived,
    ctx.writtenConfirmationReference,
  );
  if (ctx.deploymentMode !== "private_local_internal" && !confirmed) {
    return denyPolicy(
      "deployment_mode_requires_written_consent",
      "requires_prior_written_consent",
      confirmed,
    );
  }
  if (BLOCKED_INTENDED_USES.has(ctx.intendedUse)) {
    const basis =
      ctx.intendedUse === "retention_after_expiration"
        ? "blocked_post_term_survival"
        : ctx.intendedUse === "independent_kd_scoring"
          ? "blocked_pending_validation_and_legal_review"
          : "requires_prior_written_consent";
    return denyPolicy(
      `intended_use_blocked_by_licensing_policy:${ctx.intendedUse}`,
      basis,
      confirmed,
    );
  }
  if (ctx.subscriptionStatus !== "active") {
    return denyPolicy(
      `subscription_not_active:${ctx.subscriptionStatus}`,
      "blocked_post_term_survival",
      confirmed,
    );
  }
  const nowMs = (ctx.now ?? new Date()).getTime();
  if (
    ctx.subscriptionExpiresAtUtc !== undefined &&
    ctx.subscriptionExpiresAtUtc !== null
  ) {
    const expMs = Date.parse(ctx.subscriptionExpiresAtUtc);
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      return denyPolicy(
        "subscription_expired",
        "blocked_post_term_survival",
        confirmed,
      );
    }
  }
  if (
    ctx.retentionTier !== "24h" &&
    ctx.retentionTier !== "7d" &&
    ctx.retentionTier !== "30d"
  ) {
    return denyPolicy(
      `retention_policy_invalid_or_unlimited:${ctx.retentionTier}`,
      "general_tos_contractual_permission",
      confirmed,
    );
  }
  const policy = SERANKING_INTERNAL_CACHE_RETENTION_POLICIES[ctx.retentionTier];
  if (ctx.isTrial && !policy.allowedOnTrial && !confirmed) {
    return denyPolicy(
      `trial_retention_tier_not_authorized:${ctx.retentionTier}`,
      "general_tos_contractual_permission",
      confirmed,
    );
  }
  return {
    allowed: true,
    reason: null,
    authorityBasis: confirmed
      ? "written_confirmation"
      : "general_tos_section_8_2",
    retentionTier: policy.tier,
    ttlSeconds: policy.ttlSeconds,
    writtenConfirmationReceived: confirmed,
    policySource: SERANKING_INTERNAL_CACHE_POLICY_SOURCE,
  };
}
