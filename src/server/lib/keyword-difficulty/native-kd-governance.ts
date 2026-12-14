/**
 * Native KD — Provider-Governed Retention, Expiration & Access-Isolation Rules.
 *
 * Replaces permanent hardcoded production evidence with strict metadata-bearing
 * local retention policies. Applies the strictest source restriction to mixed
 * derived records, never invents provider-mandated TTLs, and fails closed on
 * unknown permissions or expired/revoked evidence.
 */
import { z } from "zod";
import type { SerpFeatureProvenanceState } from "./native-kd-v2-models";

export const NATIVE_KD_RETENTION_POLICIES = [
  "request_scoped_only",
  "bounded_local_24h",
  "bounded_local_7d",
  "bounded_local_30d",
  "prohibited",
] as const;

export type NativeKdRetentionPolicyId =
  (typeof NATIVE_KD_RETENTION_POLICIES)[number];

export type NativeKdProviderProvenance =
  | "serper_organic_and_public_html"
  | "serper_opr_and_public_html"
  | "synthetic_fixture";

export const RETENTION_POLICY_TTL_SECONDS: Record<
  NativeKdRetentionPolicyId,
  number
> = {
  request_scoped_only: 0,
  bounded_local_24h: 86_400,
  bounded_local_7d: 7 * 86_400,
  bounded_local_30d: 30 * 86_400,
  prohibited: 0,
};

const POLICY_RANK: Record<NativeKdRetentionPolicyId, number> = {
  prohibited: 0,
  request_scoped_only: 1,
  bounded_local_24h: 2,
  bounded_local_7d: 3,
  bounded_local_30d: 4,
};

export type ProviderRetentionCapability = {
  provider: string;
  permissionStatus:
    | "permitted_bounded_derived"
    | "unresolved_gated"
    | "prohibited"
    | "unknown";
  maxPolicyAllowed: NativeKdRetentionPolicyId;
  allowExternalAiTransmission: false;
  policySource: "openseo_engineering_default" | "provider_terms_restriction";
  note: string;
};

export const PROVIDER_RETENTION_CAPABILITIES: Record<
  string,
  ProviderRetentionCapability
> = {
  serper: {
    provider: "serper",
    permissionStatus: "permitted_bounded_derived",
    maxPolicyAllowed: "bounded_local_30d",
    allowExternalAiTransmission: false,
    policySource: "openseo_engineering_default",
    note: "Serper terms do not specify a fixed cache TTL; bounded local TTL is an OpenSEO engineering policy, never raw payload mirroring.",
  },
  public_html_structure: {
    provider: "public_html_structure",
    permissionStatus: "permitted_bounded_derived",
    maxPolicyAllowed: "bounded_local_30d",
    allowExternalAiTransmission: false,
    policySource: "openseo_engineering_default",
    note: "Derived numeric structural counts only; full competitor HTML is never archived.",
  },
  open_page_rank: {
    provider: "open_page_rank",
    permissionStatus: "unresolved_gated",
    maxPolicyAllowed: "request_scoped_only",
    allowExternalAiTransmission: false,
    policySource: "provider_terms_restriction",
    note: "Keywords Everywhere terms do not grant persistent derived-metric warehousing; OPR-derived records stay request_scoped_only unless explicitly authorized.",
  },
  seranking: {
    provider: "seranking",
    permissionStatus: "prohibited",
    maxPolicyAllowed: "prohibited",
    allowExternalAiTransmission: false,
    policySource: "provider_terms_restriction",
    note: "Independent derivative KD scoring from SE Ranking authority metrics remains blocked.",
  },
};

export function resolveMixedProviderRetentionPolicy(input: {
  providers: readonly string[];
  requestedPolicy: NativeKdRetentionPolicyId;
  oprDerivedPersistenceAuthorized?: boolean;
}): {
  effectivePolicy: NativeKdRetentionPolicyId;
  persistenceAllowed: boolean;
  ttlSeconds: number;
  strictestProvider: string | null;
  reason: string;
} {
  if (input.providers.length === 0 || input.requestedPolicy === "prohibited") {
    return {
      effectivePolicy: "prohibited",
      persistenceAllowed: false,
      ttlSeconds: 0,
      strictestProvider: null,
      reason: "Retention prohibited or no source providers declared.",
    };
  }

  let effective: NativeKdRetentionPolicyId = input.requestedPolicy;
  let strictestProvider: string | null = null;

  for (const provider of input.providers) {
    const cap = PROVIDER_RETENTION_CAPABILITIES[provider];
    if (!cap || cap.permissionStatus === "unknown") {
      // Fail closed whenever permission metadata for a source is unknown.
      return {
        effectivePolicy: "prohibited",
        persistenceAllowed: false,
        ttlSeconds: 0,
        strictestProvider: provider,
        reason: `Unknown retention permissions for provider "${provider}"; failing closed.`,
      };
    }
    const maxForProvider =
      provider === "open_page_rank" && input.oprDerivedPersistenceAuthorized
        ? "bounded_local_7d"
        : cap.maxPolicyAllowed;

    if (POLICY_RANK[maxForProvider] < POLICY_RANK[effective]) {
      effective = maxForProvider;
      strictestProvider = provider;
    }
  }

  const ttlSeconds = RETENTION_POLICY_TTL_SECONDS[effective];
  return {
    effectivePolicy: effective,
    persistenceAllowed: ttlSeconds > 0,
    ttlSeconds,
    strictestProvider,
    reason:
      strictestProvider !== null
        ? `Bounded by strictest source policy (${strictestProvider} -> ${effective}).`
        : `Governed by OpenSEO local retention policy (${effective}).`,
  };
}

export const nativeKdContributionSchema = z.object({
  feature: z.string().min(1),
  normalized01: z.number().min(0).max(1).nullable(),
  baseWeight: z.number().min(0).max(1),
  effectiveWeight: z.number().min(0).max(1),
  weightedPoints: z.number().min(0).max(100),
  provenanceNote: z.string().min(1),
});

export const nativeKdCompetitorItemSchema = z.object({
  rank: z.number().int().min(1).max(20),
  domain: z.string().min(1),
  title: z.string().nullable(),
  inferredIntent: z
    .enum(["informational", "commercial", "transactional", "mixed"])
    .nullable(),
  pageStructureStatus: z.enum([
    "ok",
    "missing",
    "robots_disallowed",
    "access_blocked",
    "http_error",
    "network_error",
    "ssrf_blocked",
    "non_html",
    "redirect_limit_exceeded",
  ]),
  wordCount: z.number().int().min(0).nullable(),
  h1Matched: z.boolean().nullable(),
  oprScore: z.number().min(0).max(10).nullable(),
  oprScope: z.enum(["registered_domain", "subdomain_host", "unavailable"]),
  oprGlobalRank: z.number().int().min(1).nullable(),
});

export const nativeKdRetainedRecordSchema = z.object({
  schemaVersion: z.literal("native_kd_retained_v1"),
  keyword: z.string().min(1),
  normalizedScopeKey: z.string().min(1),
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  countryCode: z.enum(["EG", "SA"]),
  locationCode: z.union([z.literal(2818), z.literal(2682)]),
  languageCode: z.enum(["ar", "en"]),
  declaredIntent: z.enum(["informational", "commercial", "transactional"]),
  deviceProvenance: z.enum([
    "default_unverified_no_device_param",
    "verified_desktop",
    "verified_mobile",
  ]),
  modelVersion: z.enum([
    "native_serp_competition_v2",
    "native_opr_enhanced_v2",
    "native_serp_competition_v1",
  ]),
  providerProvenance: z.enum([
    "serper_organic_and_public_html",
    "serper_opr_and_public_html",
    "synthetic_fixture",
  ]),
  authorityMode: z.enum(["serp_only", "opr_enhanced_authorized"]),
  collectedAt: z.string().min(1),
  providerDatasetReleaseDate: z.string().nullable(),
  expiresAt: z.string().min(1),
  retentionPolicyId: z.enum(NATIVE_KD_RETENTION_POLICIES),
  permittedUses: z.array(
    z.enum([
      "internal_operator_display",
      "internal_project_comparison",
      "manual_refresh_reuse",
    ]),
  ),
  externalAiTransmissionEligible: z.literal(false),
  validationStatus: z.enum([
    "implementation_complete",
    "live_pipeline_verified",
    "experimental_available",
    "validation_pending_human_review",
    "validation_pending_independent_cohort",
    "validation_pending_longitudinal",
    "validated",
  ]),
  isValidatedKd: z.literal(false),
  experimentalScore: z.number().min(0).max(100).nullable(),
  abstained: z.boolean(),
  abstentionReason: z.string().nullable(),
  evidenceConfidence01: z.number().min(0).max(1),
  evidenceCompleteness01: z.number().min(0).max(1),
  confidenceExplanation: z.string().min(1),
  rankWeightedSerpCoverage01: z.number().min(0).max(1),
  rankWeightedPageCoverage01: z.number().min(0).max(1),
  organicResultCount: z.number().int().min(0),
  pageStructureParsedCount: z.number().int().min(0),
  serpClickOpportunityPressure: z.object({
    status: z.enum(["measured", "partial", "unverified"]),
    score0To100: z.number().min(0).max(100),
    featureStates: z.record(
      z.string(),
      z.enum([
        "detected",
        "explicitly_absent",
        "not_returned",
        "unsupported",
        "unverified",
      ] satisfies readonly SerpFeatureProvenanceState[]),
    ),
  }),
  contributions: z.array(nativeKdContributionSchema),
  competitorBreakdown: z.array(nativeKdCompetitorItemSchema),
  missingEvidenceDiagnostics: z.array(z.string()),
  rawHtmlArchived: z.literal(false),
  rawProviderPayloadArchived: z.literal(false),
  revokedAt: z.string().nullable().default(null),
  engineCState: z.object({
    status: z.literal("inactive_blocked"),
    activationAllowed: z.literal(false),
    numericKd: z.null(),
  }),
});

export type NativeKdRetainedRecord = z.infer<
  typeof nativeKdRetainedRecordSchema
>;

export function isRetainedRecordUsable(
  record: NativeKdRetainedRecord,
  options?: {
    organizationId?: string;
    projectId?: string;
    now?: Date;
  },
): {
  usable: boolean;
  reason: "fresh" | "expired" | "revoked" | "scope_mismatch" | "prohibited";
} {
  if (
    options?.organizationId &&
    record.organizationId !== options.organizationId
  ) {
    return { usable: false, reason: "scope_mismatch" };
  }
  if (options?.projectId && record.projectId !== options.projectId) {
    return { usable: false, reason: "scope_mismatch" };
  }
  if (record.retentionPolicyId === "prohibited") {
    return { usable: false, reason: "prohibited" };
  }
  if (record.revokedAt !== null) {
    return { usable: false, reason: "revoked" };
  }
  const nowMs = (options?.now ?? new Date()).getTime();
  const expMs = Date.parse(record.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    return { usable: false, reason: "expired" };
  }
  return { usable: true, reason: "fresh" };
}
