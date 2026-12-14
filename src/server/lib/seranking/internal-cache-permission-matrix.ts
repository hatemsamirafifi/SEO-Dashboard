/**
 * Phase 5A — SE Ranking API ToS permission matrix (design document as code).
 *
 * Encodes the March 3, 2026 SE Ranking API Terms of Service
 * (`https://seranking.com/legal/api-terms-of-service.html`) as an
 * 8-permission assessment that explicitly separates FOUR governance layers
 * on every entry:
 * 1. `generalContractualPermission` — what ToS Sections 2.1, 2.2(B)(i), 7.1,
 *    8.2, 11, and 14.6 grant/restrict generally.
 * 2. `accountSpecificConditions` — active Term vs trial, subscription expiry,
 *    and billing protection for the presenting account.
 * 3. `internalEngineeringPolicy` — OpenSEO's engineering TTL bounds,
 *    org/project/account isolation, and fail-closed checks.
 * 4. `writtenAuthorization` — account-specific written approval, with
 *    `received: false` by default until verified evidence is supplied.
 */
import { z } from "zod";

export const SERANKING_API_TOS_EFFECTIVE_DATE = "2026-03-03" as const;

export const deploymentModeSchema = z.enum([
  "private_local_internal",
  "commercial_saas_or_multitenant",
  "data_redistribution_or_feed",
  "direct_competitor",
]);
export type SeRankingDeploymentMode = z.infer<typeof deploymentModeSchema>;

export const intendedUseSchema = z.enum([
  "internal_seo_analytics",
  "temporary_local_caching",
  "persistent_time_limited_internal_caching",
  "cross_project_reuse_same_org",
  "retention_after_expiration",
  "independent_kd_scoring",
  "model_calibration",
  "competing_datasets_or_services",
]);
export type SeRankingIntendedUse = z.infer<typeof intendedUseSchema>;

export type SeRankingPermissionWrittenAuthorization = {
  requiredForCurrentContext: boolean;
  received: boolean;
  reference: string | null;
};

export type SeRankingPermissionAssessmentItem = {
  permission: SeRankingIntendedUse;
  allowed: boolean;
  conditional: boolean;
  status:
    | "PERMITTED_UNDER_GENERAL_TOS"
    | "CONDITIONAL_UNDER_GENERAL_TOS"
    | "PERMITTED_WITH_SCOPE_GUARDS"
    | "BLOCKED_FAIL_CLOSED"
    | "BLOCKED_PENDING_VALIDATION_AND_REVIEW"
    | "BLOCKED_REQUIRES_WRITTEN_CONSENT"
    | "PROHIBITED_WITHOUT_WRITTEN_CONSENT";
  authorityBasis:
    | "general_tos_contractual_permission"
    | "requires_prior_written_consent"
    | "blocked_post_term_survival"
    | "blocked_pending_validation_and_legal_review";
  writtenConfirmationReceived: boolean;
  tosSections: string[];
  rationale: string;
  generalContractualPermission: string;
  accountSpecificConditions: string;
  internalEngineeringPolicy: string;
  writtenAuthorization: SeRankingPermissionWrittenAuthorization;
};

export type SeRankingPermissionMatrixAssessment = {
  tosEffectiveDate: typeof SERANKING_API_TOS_EFFECTIVE_DATE;
  deploymentMode: SeRankingDeploymentMode;
  isTrial: boolean;
  writtenConfirmationReceived: boolean;
  recommendedDefaultRetentionTier: "24h";
  internalCachingVerdict: "CONDITIONAL_GO" | "BLOCKED";
  permissions: SeRankingPermissionAssessmentItem[];
};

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

type PermissionKind =
  | "permitted_general_tos"
  | "conditional_general_tos"
  | "scope_guarded"
  | "blocked_fail_closed"
  | "blocked_pending_review"
  | "blocked_written_consent"
  | "prohibited_written_consent";

type PermissionSpec = {
  permission: SeRankingIntendedUse;
  kind: PermissionKind;
  conditional: boolean;
  requiresWrittenAuthorizationByDefault: boolean;
  tosSections: string[];
  rationale: string;
  generalContractualPermission: string;
  accountSpecificConditions: string;
  internalEngineeringPolicy: string;
};

const PERMISSION_SPECS: readonly PermissionSpec[] = [
  {
    permission: "internal_seo_analytics",
    kind: "permitted_general_tos",
    conditional: false,
    requiresWrittenAuthorizationByDefault: false,
    tosSections: ["2.1", "2.2(B)(i)", "8.2"],
    rationale:
      "Sections 2.1, 2.2(B)(i), and 8.2 expressly allow internal analytics and internal storage/use of API Responses during an active Term when not offered as SaaS, redistributed, or used by a direct competitor.",
    generalContractualPermission:
      "Sections 2.1, 2.2(B)(i), 7.1, and 8.2 grant the Customer, during an active Term, the general contractual right to access the API and to use and internally store API Responses for its own internal business purposes; Section 11 conditions those rights on an active subscription, and Section 14.6 preserves provider IP protections after termination.",
    accountSpecificConditions:
      "Applies only while the presenting account's subscription is active and unexpired; trial accounts are capped at the 24h retention tier, and any durable billing protective block suspends paid execution for the account.",
    internalEngineeringPolicy:
      "OpenSEO engineering policy bounds this to private local internal use with organization/project/billing-account isolation and fail-closed checks; the retention durations applied are OpenSEO engineering policies, not provider-mandated retention periods.",
  },
  {
    permission: "temporary_local_caching",
    kind: "permitted_general_tos",
    conditional: false,
    requiresWrittenAuthorizationByDefault: false,
    tosSections: ["7.1", "8.2"],
    rationale:
      "Section 7.1 states Customer remains responsible for caching/storing API Responses for its own business purposes, and Section 8.2 allows caching reasonably necessary for permitted internal use (the 24h default TTL is an OpenSEO engineering policy, not a provider mandate).",
    generalContractualPermission:
      "Section 7.1 states the Customer remains responsible for caching/storing API Responses for its own business purposes, and Section 8.2 permits caching reasonably necessary to permitted internal use; Sections 2.1 and 11 condition API access on an active Term.",
    accountSpecificConditions:
      "Active Term required; trial accounts are capped to the 24h default tier, and serving cached responses after trial or subscription expiration is rejected.",
    internalEngineeringPolicy:
      "OpenSEO default TTL is 24h (86,400 seconds) — an OpenSEO engineering policy, not a provider-mandated retention period; every entry's expiry is clamped to subscriptionExpiresAtUtc and unlimited retention is rejected.",
  },
  {
    permission: "persistent_time_limited_internal_caching",
    kind: "conditional_general_tos",
    conditional: true,
    requiresWrittenAuthorizationByDefault: false,
    tosSections: ["2.1", "7.1", "8.2", "11.1"],
    rationale:
      "Time-bounded 7d/30d caching for active paid private internal use is permitted only while reasonably necessary and strictly bounded (no dataset mirroring; trial capped at 24h unless confirmed; unlimited retention prohibited); both tiers are OpenSEO engineering policies, not provider-mandated retention periods.",
    generalContractualPermission:
      "Sections 2.1, 7.1, 8.2, and 11.1 permit time-bounded internal caching while reasonably necessary during an active Term; the ToS mandates no specific retention period.",
    accountSpecificConditions:
      "Optional 7d/30d tiers are limited to active paid accounts; trial accounts stay capped at 24h unless verified written confirmation exists, and entries never outlive the subscription.",
    internalEngineeringPolicy:
      "OpenSEO engineering policy allows optional 7d (604,800s) or 30d (2,592,000s) tiers for paid internal use with strict non-mirroring bounds; these durations are OpenSEO engineering policies, not provider-mandated retention periods, and expiry is always clamped to subscriptionExpiresAtUtc.",
  },
  {
    permission: "cross_project_reuse_same_org",
    kind: "scope_guarded",
    conditional: true,
    requiresWrittenAuthorizationByDefault: false,
    tosSections: ["1.7", "2.1", "2.2(C)", "8.2"],
    rationale:
      "Permitted across projects within the same Customer organization and Authorized Users under the same billing account without sharing API Credentials or cross-org access.",
    generalContractualPermission:
      "Sections 1.7, 2.1, 2.2(C), and 8.2 permit use by the Customer and its Authorized Users within one Customer organization under the same account; sharing API Credentials or cross-organization access is not granted.",
    accountSpecificConditions:
      "Reuse stays within the same organization and billing account identity while the subscription is active; per-entry permittedProjectIds scope which projects may read each cached record.",
    internalEngineeringPolicy:
      "OpenSEO engineering policy enforces organizationId/billingAccountKey/permittedProjectIds isolation on every cache entry plus fail-closed scope checks on every read.",
  },
  {
    permission: "retention_after_expiration",
    kind: "blocked_fail_closed",
    conditional: true,
    requiresWrittenAuthorizationByDefault: true,
    tosSections: ["2.1", "11.1", "11.2", "14.6"],
    rationale:
      "Section 2.1 grants access/use solely during the Term, and Section 14.6 preserves Section 8 Provider IP protections post-termination; cached responses must not be served once trial or subscription expires.",
    generalContractualPermission:
      "Sections 2.1 and 11 restrict access to and use of the API and API Responses to the active Term, and Section 14.6 preserves Section 8 provider IP protections after termination or expiry.",
    accountSpecificConditions:
      "Once the trial or subscription expires, serving cached API Responses is prohibited regardless of the account's written-confirmation state.",
    internalEngineeringPolicy:
      "OpenSEO engineering policy rejects post-expiration serving and clamps every entry's expiresAtUtc to subscriptionExpiresAtUtc so expiry is enforced fail-closed.",
  },
  {
    permission: "independent_kd_scoring",
    kind: "blocked_pending_review",
    conditional: true,
    requiresWrittenAuthorizationByDefault: true,
    tosSections: ["2.2(A)(i)", "2.2(B)(ii)", "2.2(B)(iii)", "8.2"],
    rationale:
      "Derived KD scoring models remain blocked (Engine C inactive_blocked, numericKd null) pending independent multi-market validation and explicit legal/licensing clearance.",
    generalContractualPermission:
      "Sections 2.2(A)(i), 2.2(B)(ii)-(iii), and 8.2 restrict derivative works, model-training restrictions, and competing use of API Responses; nothing in the ToS expressly authorizes an independent derived KD scoring model.",
    accountSpecificConditions:
      "No account context currently authorizes derived independent KD scoring; activation additionally requires independent multi-market validation and explicit legal/licensing clearance, neither of which has been received.",
    internalEngineeringPolicy:
      "OpenSEO engineering policy keeps Engine C inactive_blocked with numericKd: null and activationAllowed: false; no weights are fitted and no numeric keyword difficulty is produced.",
  },
  {
    permission: "model_calibration",
    kind: "blocked_written_consent",
    conditional: true,
    requiresWrittenAuthorizationByDefault: true,
    tosSections: ["2.2(B)(iii)(3)", "8.2"],
    rationale:
      "Section 2.2(B)(iii)(3) restricts training PUBLIC machine learning or language models and does NOT by itself state an express ban on private internal calibration; private model calibration stays blocked by OpenSEO internal policy, derivative/competing-service caution (Sections 2.2(A)(i), 8.2), and OpenSEO's Mangools non-calibration rule until validated and legally cleared.",
    generalContractualPermission:
      "Section 2.2(B)(iii)(3) restricts training PUBLIC machine learning or language models and does NOT by itself state an express ban on private internal calibration; derivative/competing-service caution remains under Sections 2.2(A)(i) and 8.2, so no general permission for calibration is granted.",
    accountSpecificConditions:
      "No written authorization for private model calibration has been received for the active account, and cross-provider calibration against Mangools labels is separately prohibited by OpenSEO policy.",
    internalEngineeringPolicy:
      "OpenSEO internal policy keeps private model calibration blocked — including OpenSEO's Mangools non-calibration rule (seranking_inlink_rank is never equated with or calibrated against moz_pa, moz_da, or mangools_lps) — until independently validated and legally cleared.",
  },
  {
    permission: "competing_datasets_or_services",
    kind: "prohibited_written_consent",
    conditional: true,
    requiresWrittenAuthorizationByDefault: true,
    tosSections: [
      "2.2(B)(ii)",
      "2.2(B)(iii)(1)",
      "2.2(B)(iii)(2)",
      "8.2",
      "14.6",
    ],
    rationale:
      "Embedding raw/similar metrics into SaaS/multi-tenant products, reselling, data feeds, dataset mirroring, or offering competing services strictly requires prior written consent.",
    generalContractualPermission:
      "Sections 2.2(B)(ii), 2.2(B)(iii)(1)-(2), 8.2, and 14.6 prohibit reselling, redistributing, data feeds, dataset mirroring, and offering competing services that use API Responses without prior written consent.",
    accountSpecificConditions:
      "Strictly requires prior written consent in any account context; no such written consent has been received.",
    internalEngineeringPolicy:
      "OpenSEO engineering policy never embeds raw or similar metrics into SaaS/multi-tenant products, feeds, or mirrored datasets; the production shared cache stays disabled and unpopulated.",
  },
];

type PermissionKindSemantics = Pick<
  SeRankingPermissionAssessmentItem,
  "status" | "allowed" | "authorityBasis"
>;

function resolvePermissionKindSemantics(
  kind: PermissionKind,
  contextPermitted: boolean,
): PermissionKindSemantics {
  if (kind === "blocked_fail_closed") {
    return {
      status: "BLOCKED_FAIL_CLOSED",
      allowed: false,
      authorityBasis: "blocked_post_term_survival",
    };
  }
  if (kind === "blocked_pending_review") {
    return {
      status: "BLOCKED_PENDING_VALIDATION_AND_REVIEW",
      allowed: false,
      authorityBasis: "blocked_pending_validation_and_legal_review",
    };
  }
  if (
    kind === "blocked_written_consent" ||
    kind === "prohibited_written_consent"
  ) {
    return {
      status:
        kind === "blocked_written_consent"
          ? "BLOCKED_REQUIRES_WRITTEN_CONSENT"
          : "PROHIBITED_WITHOUT_WRITTEN_CONSENT",
      allowed: false,
      authorityBasis: "requires_prior_written_consent",
    };
  }
  const status =
    kind === "permitted_general_tos"
      ? "PERMITTED_UNDER_GENERAL_TOS"
      : kind === "conditional_general_tos"
        ? "CONDITIONAL_UNDER_GENERAL_TOS"
        : "PERMITTED_WITH_SCOPE_GUARDS";
  return {
    status: contextPermitted ? status : "PROHIBITED_WITHOUT_WRITTEN_CONSENT",
    allowed: contextPermitted,
    authorityBasis: contextPermitted
      ? "general_tos_contractual_permission"
      : "requires_prior_written_consent",
  };
}

function buildPermissionItem(
  spec: PermissionSpec,
  isPrivateInternal: boolean,
  confirmed: boolean,
  reference: string | null,
): SeRankingPermissionAssessmentItem {
  return {
    permission: spec.permission,
    ...resolvePermissionKindSemantics(
      spec.kind,
      isPrivateInternal || confirmed,
    ),
    conditional: spec.conditional,
    writtenConfirmationReceived: confirmed,
    tosSections: [...spec.tosSections],
    rationale: spec.rationale,
    generalContractualPermission: spec.generalContractualPermission,
    accountSpecificConditions: spec.accountSpecificConditions,
    internalEngineeringPolicy: spec.internalEngineeringPolicy,
    writtenAuthorization: {
      requiredForCurrentContext:
        spec.requiresWrittenAuthorizationByDefault || !isPrivateInternal,
      received: confirmed,
      reference: confirmed ? reference : null,
    },
  };
}

/**
 * Produce the clause-by-clause 8-permission assessment separating the four
 * governance layers (general ToS permission, account-specific conditions,
 * OpenSEO internal engineering policy, and written authorization).
 */
export function assessSeRankingPermissionMatrix(
  context: {
    deploymentMode?: SeRankingDeploymentMode;
    isTrial?: boolean;
    writtenConfirmationReceived?: boolean;
    writtenConfirmationReference?: string | null;
  } = {},
): SeRankingPermissionMatrixAssessment {
  const deploymentMode = deploymentModeSchema.parse(
    context.deploymentMode ?? "private_local_internal",
  );
  const isTrial = context.isTrial === true;
  const confirmed = hasVerifiedWrittenConfirmation(
    context.writtenConfirmationReceived,
    context.writtenConfirmationReference,
  );
  const reference =
    typeof context.writtenConfirmationReference === "string" &&
    context.writtenConfirmationReference.trim().length > 0
      ? context.writtenConfirmationReference
      : null;
  const isPrivateInternal = deploymentMode === "private_local_internal";
  return {
    tosEffectiveDate: SERANKING_API_TOS_EFFECTIVE_DATE,
    deploymentMode,
    isTrial,
    writtenConfirmationReceived: confirmed,
    recommendedDefaultRetentionTier: "24h",
    internalCachingVerdict: isPrivateInternal ? "CONDITIONAL_GO" : "BLOCKED",
    permissions: PERMISSION_SPECS.map((spec) =>
      buildPermissionItem(spec, isPrivateInternal, confirmed, reference),
    ),
  };
}
