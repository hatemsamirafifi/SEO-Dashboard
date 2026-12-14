/**
 * Phase 4E — Future shared SE Ranking URL authority cache design contract and
 * conceptual Independent KD validation contracts.
 *
 * These are DESIGN DOCUMENTS AS CODE, not runtime behavior:
 * - The authorized shared URL authority cache is NOT implemented, NOT
 *   populated, and NOT licensed: `productionCacheEnabled: false`,
 *   `populated: false`, `writtenConfirmationReceived: false`, and
 *   `technicalTtlIsNotLicensingAuthorization: true` are hard guard flags that
 *   only an explicit contract revision with written provider confirmation
 *   can change.
 * - The conceptual Independent KD interface models all 8 evidence categories
 *   WITHOUT fitting weights and WITHOUT producing numeric KD scores.
 * - Mangools calibration is PROHIBITED: SE Ranking `seranking_inlink_rank`
 *   metrics are never equated with (or calibrated against) Moz PA/DA or
 *   Mangools LPS values.
 */
import { z } from "zod";

export const SERANKING_URL_AUTHORITY_METRIC_NAMES = [
  "seranking_inlink_rank",
  "seranking_domain_inlink_rank",
  "seranking_refdomains_url",
] as const;

export const SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO = [
  "moz_pa",
  "moz_da",
  "mangools_lps",
] as const;

/**
 * Provider-specific URL authority metric: a measured value, a numeric `0`
 * (measured zero), or `null` (not measured). Missing and numeric 0 are
 * DISTINCT and never coerced into each other.
 */
const serankingUrlMetricSchema = z.number().int().min(0).nullable();

/**
 * One authorized shared URL authority cache entry. `approvedRetentionSeconds`
 * is pinned to `null` while caching remains unauthorized; `expiresAtUtc` is
 * always the explicit technical expiry. `providerMeasuredAtUtc` stays `null`
 * whenever upstream omits it — never fabricated.
 */
export const authorizedSeRankingUrlCacheEntrySchema = z.object({
  organizationId: z.string().min(1),
  /** Projects permitted to read this entry; never cross-organization. */
  permittedProjectIds: z.array(z.string().min(1)).min(1),
  /** Credential fingerprint the evidence was measured under. */
  accountKey: z.string().min(1),
  /** Exact request string preserved verbatim (exact URL identity). */
  requestedUrl: z.string().min(1),
  /** Canonicalized URL identity (dedupe + conflict detection key). */
  canonicalUrl: z.string().min(1),
  /** The exact provider-specific metric set, in the fixed declaration order. */
  metricNames: z.tuple([
    z.literal("seranking_inlink_rank"),
    z.literal("seranking_domain_inlink_rank"),
    z.literal("seranking_refdomains_url"),
  ]),
  metrics: z.object({
    seranking_inlink_rank: serankingUrlMetricSchema,
    seranking_domain_inlink_rank: serankingUrlMetricSchema,
    seranking_refdomains_url: serankingUrlMetricSchema,
  }),
  /** The full explicit non-equivalence declaration, in the fixed order. */
  notEquivalentTo: z.tuple([
    z.literal("moz_pa"),
    z.literal("moz_da"),
    z.literal("mangools_lps"),
  ]),
  localFetchedAtUtc: z.string().min(1),
  authorityFetchedAtUtc: z.string().min(1).nullable(),
  refdomainsFetchedAtUtc: z.string().min(1).nullable(),
  providerMeasuredAtUtc: z.string().min(1).nullable(),
  /** `null` while the retention period is not licensed in writing. */
  approvedRetentionSeconds: z.null(),
  /** Explicit technical expiry (a TTL is not licensing authorization). */
  expiresAtUtc: z.string().min(1),
  /** Canonical URLs deduplicated against within the same batch. */
  batchDeduplicatedAgainst: z.array(z.string().min(1)),
});

export type AuthorizedSeRankingUrlCacheEntry = z.infer<
  typeof authorizedSeRankingUrlCacheEntrySchema
>;

export const SERANKING_URL_CACHE_INVALIDATION_TRIGGERS = [
  "credential_rotated_account_key_changed",
  "subscription_status_not_active",
  "concurrent_activity_conflict",
  "unexpected_over_consumption",
  "protective_block_activated",
  "canonical_url_recanonicalization_mismatch",
] as const;

/**
 * The authorized shared URL authority cache POLICY. Every hard guard flag is
 * pinned with `z.literal` so the disabled design cannot silently drift into
 * an enabled/populated/licensed one.
 */
export const authorizedSeRankingUrlCachePolicySchema = z.object({
  cacheName: z.literal("seranking_shared_url_authority"),
  policyVersion: z.literal("v1"),
  status: z.literal("disabled_pending_written_authorization"),
  guard: z.object({
    productionCacheEnabled: z.literal(false),
    populated: z.literal(false),
    writtenConfirmationReceived: z.literal(false),
    technicalTtlIsNotLicensingAuthorization: z.literal(true),
  }),
  scope: z.object({
    organizationIdRequired: z.literal(true),
    permittedProjectIdsRequired: z.literal(true),
    accountKeyRequired: z.literal(true),
    crossOrganizationSharingAllowed: z.literal(false),
  }),
  identity: z.object({
    requestedUrl: z.literal("exact_request_string_preserved"),
    canonicalUrl: z.literal("canonicalized_exact_url_identity"),
    batchDeduplication: z.literal("deduplicate_by_canonical_url_per_batch"),
  }),
  metrics: z.object({
    names: z.array(z.enum(SERANKING_URL_AUTHORITY_METRIC_NAMES)),
    notEquivalentTo: z.array(z.enum(SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO)),
    missingVersusNumericZero: z.literal("distinct_never_coerced"),
  }),
  timestamps: z.object({
    localFetchedAtUtc: z.literal("required_post_response_completion"),
    authorityFetchedAtUtc: z.literal(
      "post_response_authority_completion_or_null",
    ),
    refdomainsFetchedAtUtc: z.literal(
      "post_response_refdomains_completion_or_null",
    ),
    providerMeasuredAtUtc: z.literal(
      "upstream_timestamp_or_null_never_fabricated",
    ),
  }),
  retention: z.object({
    approvedRetentionSeconds: z.null(),
    expiresAtUtc: z.literal("explicit_technical_expiry_per_entry"),
    allowExpiredServing: z.literal(false),
    failClosedOnExpiredEvidence: z.literal(true),
  }),
  invalidationTriggers: z.array(
    z.enum(SERANKING_URL_CACHE_INVALIDATION_TRIGGERS),
  ),
  conflictDetection: z.object({
    semantics: z.literal("resolveSharedUrlAuthorityEvidence"),
    conflictingMetricValues: z.literal(
      "surfaced_explicitly_never_silently_overwritten",
    ),
  }),
  creditEstimation: z.object({
    backlinksAuthorityPerUrl: z.literal(10),
    backlinksRefdomainsCountPerUrl: z.literal(2),
    combinedPerUrl: z.literal(12),
  }),
  refresh: z.object({
    explicitRefreshConfirmationRequired: z.literal(true),
    automaticRefreshEnabled: z.literal(false),
  }),
});

export type AuthorizedSeRankingUrlCachePolicy = z.infer<
  typeof authorizedSeRankingUrlCachePolicySchema
>;

/**
 * The CURRENT design: a disabled, unpopulated, unlicensed cache. This object
 * is the machine-checkable contract — serving from, writing to, or treating a
 * technical TTL as licensing authorization for the cache is prohibited until
 * the guard flags change through an explicit revision with written
 * confirmation.
 */
export function createDisabledSeRankingUrlCacheDesign(): AuthorizedSeRankingUrlCachePolicy {
  return {
    cacheName: "seranking_shared_url_authority",
    policyVersion: "v1",
    status: "disabled_pending_written_authorization",
    guard: {
      productionCacheEnabled: false,
      populated: false,
      writtenConfirmationReceived: false,
      technicalTtlIsNotLicensingAuthorization: true,
    },
    scope: {
      organizationIdRequired: true,
      permittedProjectIdsRequired: true,
      accountKeyRequired: true,
      crossOrganizationSharingAllowed: false,
    },
    identity: {
      requestedUrl: "exact_request_string_preserved",
      canonicalUrl: "canonicalized_exact_url_identity",
      batchDeduplication: "deduplicate_by_canonical_url_per_batch",
    },
    metrics: {
      names: [...SERANKING_URL_AUTHORITY_METRIC_NAMES],
      notEquivalentTo: [...SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO],
      missingVersusNumericZero: "distinct_never_coerced",
    },
    timestamps: {
      localFetchedAtUtc: "required_post_response_completion",
      authorityFetchedAtUtc: "post_response_authority_completion_or_null",
      refdomainsFetchedAtUtc: "post_response_refdomains_completion_or_null",
      providerMeasuredAtUtc: "upstream_timestamp_or_null_never_fabricated",
    },
    retention: {
      approvedRetentionSeconds: null,
      expiresAtUtc: "explicit_technical_expiry_per_entry",
      allowExpiredServing: false,
      failClosedOnExpiredEvidence: true,
    },
    invalidationTriggers: [...SERANKING_URL_CACHE_INVALIDATION_TRIGGERS],
    conflictDetection: {
      semantics: "resolveSharedUrlAuthorityEvidence",
      conflictingMetricValues: "surfaced_explicitly_never_silently_overwritten",
    },
    creditEstimation: {
      backlinksAuthorityPerUrl: 10,
      backlinksRefdomainsCountPerUrl: 2,
      combinedPerUrl: 12,
    },
    refresh: {
      explicitRefreshConfirmationRequired: true,
      automaticRefreshEnabled: false,
    },
  };
}

export const INDEPENDENT_KD_EVIDENCE_CATEGORIES = [
  "page_level_link_strength",
  "domain_level_link_strength",
  "referring_domain_distribution",
  "ranking_competitor_concentration",
  "search_intent",
  "title_relevance",
  "evidence_freshness",
  "evidence_coverage",
] as const;

export type IndependentKdEvidenceCategory =
  (typeof INDEPENDENT_KD_EVIDENCE_CATEGORIES)[number];

const independentKdMetricEvidenceSchema = z
  .object({
    metricName: z.enum(SERANKING_URL_AUTHORITY_METRIC_NAMES),
    requestedCount: z.number().int().min(0),
    measuredCount: z.number().int().min(0),
    numericZeroCount: z.number().int().min(0),
  })
  .refine((metric) => metric.measuredCount <= metric.requestedCount, {
    message: "measuredCount cannot exceed requestedCount",
  })
  .refine((metric) => metric.numericZeroCount <= metric.measuredCount, {
    message: "numericZeroCount cannot exceed measuredCount",
  });

/**
 * Conceptual Independent KD evidence input: raw per-category evidence
 * summaries ONLY. No weights, no fitted coefficients, no numeric score
 * inputs — the contract is descriptive, never a model.
 */
export const independentKdEvidenceInputSchema = z.object({
  organizationId: z.string().min(1),
  keyword: z.string().min(1),
  locationCode: z.number().int().min(0).nullable().optional(),
  languageCode: z.string().min(1).nullable().optional(),
  serpSnapshotAgeDays: z.number().min(0).nullable(),
  authorityFetchedAtUtc: z.string().min(1).nullable(),
  pageLevelLinkStrength: independentKdMetricEvidenceSchema.nullable(),
  domainLevelLinkStrength: independentKdMetricEvidenceSchema.nullable(),
  referringDomainDistribution: independentKdMetricEvidenceSchema.nullable(),
  rankingCompetitorConcentration: z
    .object({
      serpPositionsEvaluated: z.number().int().min(0),
      distinctCompetitorDomains: z.number().int().min(0).nullable(),
    })
    .nullable(),
  searchIntent: z
    .object({ intentLabels: z.array(z.string().min(1)) })
    .nullable(),
  titleRelevance: z
    .object({
      evaluatedTitleCount: z.number().int().min(0),
      exactTargetMatchCount: z.number().int().min(0),
    })
    .refine(
      (title) => title.exactTargetMatchCount <= title.evaluatedTitleCount,
      {
        message: "exactTargetMatchCount cannot exceed evaluatedTitleCount",
      },
    )
    .nullable(),
  evidenceCoverage: z.object({
    completeEvidencePct: z.number().min(0).max(100).nullable(),
    exactTargetMatchPct: z.number().min(0).max(100).nullable(),
  }),
});

export type IndependentKdEvidenceInput = z.infer<
  typeof independentKdEvidenceInputSchema
>;

export type IndependentKdEvidenceCategoryAssessment = {
  category: IndependentKdEvidenceCategory;
  evidenceStatus: "evidence_present" | "evidence_missing";
  /** Always null: the conceptual contract NEVER produces numeric scores. */
  numericScore: null;
  /** Always null: weights are NEVER fitted. */
  fittedWeight: null;
  notes: string;
};

export type IndependentKdValidationContract = {
  status: "inactive_blocked";
  activationAllowed: false;
  numericKd: null;
  weightsFitted: false;
  modelTrained: false;
  mangoolsCalibrationProhibited: true;
  licensingGate: {
    status: "blocked_pending_written_confirmation";
    writtenConfirmationReceived: false;
  };
  categories: IndependentKdEvidenceCategoryAssessment[];
};

const PRESENT = "evidence_present" as const;
const MISSING = "evidence_missing" as const;

function metricEvidencePresent(
  metric: { measuredCount: number } | null,
): "evidence_present" | "evidence_missing" {
  return metric !== null && metric.measuredCount > 0 ? PRESENT : MISSING;
}

/**
 * Evaluate the conceptual Independent KD contract for one keyword's evidence.
 * Descriptive ONLY: it records which of the 8 evidence categories have
 * evidence and never fits weights, never trains, never emits a numeric KD,
 * and never calibrates against Mangools. Engine C stays `inactive_blocked`.
 */
export function evaluateConceptualIndependentKdContract(
  input: IndependentKdEvidenceInput,
): IndependentKdValidationContract {
  const evidence = independentKdEvidenceInputSchema.parse(input);

  const categories: IndependentKdEvidenceCategoryAssessment[] = [
    {
      category: "page_level_link_strength",
      evidenceStatus: metricEvidencePresent(evidence.pageLevelLinkStrength),
      numericScore: null,
      fittedWeight: null,
      notes:
        "seranking_inlink_rank page-level evidence; never inferred from seranking_domain_inlink_rank. Numeric 0 is a measured value and never proves a page is easy to outrank.",
    },
    {
      category: "domain_level_link_strength",
      evidenceStatus: metricEvidencePresent(evidence.domainLevelLinkStrength),
      numericScore: null,
      fittedWeight: null,
      notes:
        "seranking_domain_inlink_rank domain-level evidence; a domain-level value never substitutes for missing page-level inlink_rank.",
    },
    {
      category: "referring_domain_distribution",
      evidenceStatus: metricEvidencePresent(
        evidence.referringDomainDistribution,
      ),
      numericScore: null,
      fittedWeight: null,
      notes:
        "seranking_refdomains_url referring-domain counts per exact URL; numeric 0 is a measured value.",
    },
    {
      category: "ranking_competitor_concentration",
      evidenceStatus:
        evidence.rankingCompetitorConcentration !== null &&
        evidence.rankingCompetitorConcentration.serpPositionsEvaluated > 0
          ? PRESENT
          : MISSING,
      numericScore: null,
      fittedWeight: null,
      notes:
        "Distinct competitor domains across evaluated SERP positions; concentration is descriptive evidence only.",
    },
    {
      category: "search_intent",
      evidenceStatus:
        evidence.searchIntent !== null &&
        evidence.searchIntent.intentLabels.length > 0
          ? PRESENT
          : MISSING,
      numericScore: null,
      fittedWeight: null,
      notes:
        "Observed intent labels for the keyword; intent is qualitative evidence and is never scored numerically here.",
    },
    {
      category: "title_relevance",
      evidenceStatus:
        evidence.titleRelevance !== null &&
        evidence.titleRelevance.evaluatedTitleCount > 0
          ? PRESENT
          : MISSING,
      numericScore: null,
      fittedWeight: null,
      notes:
        "Title relevance measured as evaluated titles vs exact target matches; descriptive only.",
    },
    {
      category: "evidence_freshness",
      evidenceStatus:
        evidence.serpSnapshotAgeDays !== null ||
        evidence.authorityFetchedAtUtc !== null
          ? PRESENT
          : MISSING,
      numericScore: null,
      fittedWeight: null,
      notes:
        "serpSnapshotAgeDays and authorityFetchedAtUtc describe evidence age; historical SERP snapshots are not contemporaneous with backlink measurements and imply no ranking causality.",
    },
    {
      category: "evidence_coverage",
      evidenceStatus:
        evidence.evidenceCoverage.completeEvidencePct !== null ||
        evidence.evidenceCoverage.exactTargetMatchPct !== null
          ? PRESENT
          : MISSING,
      numericScore: null,
      fittedWeight: null,
      notes:
        "Coverage = complete-evidence percentage and exact accepted target-match percentage of the requested URLs; coverage gaps never default to optimistic values.",
    },
  ];

  return {
    status: "inactive_blocked",
    activationAllowed: false,
    numericKd: null,
    weightsFitted: false,
    modelTrained: false,
    mangoolsCalibrationProhibited: true,
    licensingGate: {
      status: "blocked_pending_written_confirmation",
      writtenConfirmationReceived: false,
    },
    categories,
  };
}
