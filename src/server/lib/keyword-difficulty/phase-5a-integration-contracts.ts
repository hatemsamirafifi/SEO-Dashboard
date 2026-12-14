/**
 * Phase 5A Task 4 — Future integration contracts (preview / read-only / disabled only).
 *
 * Three design-contract builders, none of which mutates production state or
 * exposes live paid execution:
 * 1. `buildKeywordResearchAuthorityPreview` — preview-only keyword research
 *    authority enrichment plan (`liveExecutionRouteExposed: false`,
 *    `automaticEnrichmentEnabled: false` always).
 * 2. `buildSamReadOnlyKdEvidenceContract` — future read-only SAM KD evidence
 *    contract: `readOnly: true`, `externalAiProprietaryTransmissionAllowed: false`,
 *    Engine C pinned `inactive_blocked` with `numericKd: null`.
 * 3. `createDisabledKdSettingsContract` — extended disabled KD settings with
 *    `independentKdDisabled: true` pinned by `z.literal(true)`.
 *
 * Credit figures mirror `@/server/lib/seranking/credits-pricing` (authority 10 /
 * refdomains 2 / combined 12 per URL, batch cap 100); retention TTLs come from
 * `@/server/lib/seranking/internal-cache-licensing` (OpenSEO engineering
 * policies, not provider-mandated retention periods).
 */
import { z } from "zod";
import {
  SERANKING_INTERNAL_CACHE_POLICY_SOURCE,
  SERANKING_INTERNAL_CACHE_RETENTION_POLICIES,
  type SeRankingRetentionTier,
} from "@/server/lib/seranking/internal-cache-licensing";
import { SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO } from "./independent-kd-contracts";

const AUTHORITY_CREDITS_PER_TARGET = 10;
const REFDOMAINS_CREDITS_PER_TARGET = 2;
const COMBINED_CREDITS_PER_TARGET = 12;
const MAX_TARGETS_PER_BATCH = 100;

function pct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 100 * 100) / 100;
}

const providerKdSchema = z.object({
  available: z.boolean(),
  numericKd: z.number().min(0).max(100).nullable(),
  providerLabel: z.string().min(1),
});

// 1. Keyword Research preview-only authority enrichment contract

export const keywordResearchAuthorityPreviewSchema = z.object({
  contractVersion: z.literal("v1"),
  previewOnly: z.literal(true),
  currentProviderKd: providerKdSchema,
  serpAvailability: z.object({
    serpSnapshotAvailable: z.boolean(),
    cacheOnlyEvidence: z.boolean(),
  }),
  uniqueCompetitorUrls: z.number().int().min(0),
  existingEvidenceCoverage: z.object({
    uniqueUrlsEligible: z.number().int().min(0),
    completeHitCount: z.number().int().min(0),
    partialHitCount: z.number().int().min(0),
    anyCoveragePct: z.number().min(0).max(100),
  }),
  missingEvidence: z.object({
    missingUrlCount: z.number().int().min(0),
    authorityOnlyUrlCount: z.number().int().min(0),
    refdomainsOnlyUrlCount: z.number().int().min(0),
    expiredOrInvalidCount: z.number().int().min(0),
  }),
  estimatedRefreshCost: z.object({
    authorityRequests: z.number().int().min(0),
    refdomainsRequests: z.number().int().min(0),
    authorityCredits: z.number().int().min(0),
    refdomainsCredits: z.number().int().min(0),
    estimatedCredits: z.number().int().min(0),
    baselineCreditsWithoutCache: z.number().int().min(0),
    avoidedCredits: z.number().int().min(0),
    savingsPercent: z.number().min(0).max(100),
  }),
  requiredEndpointBatches: z.object({
    authorityBatches: z.number().int().min(0),
    refdomainsBatches: z.number().int().min(0),
    maxTargetsPerBatch: z.literal(MAX_TARGETS_PER_BATCH),
  }),
  licensingStatus: z.object({
    allowed: z.boolean(),
    reason: z.string().nullable(),
    policySource: z.literal("openseo_engineering_policy"),
  }),
  billingProtectionStatus: z.object({
    checked: z.literal(true),
    allowed: z.boolean(),
    protectiveBlockActive: z.boolean(),
    committedLocalSpend: z.number().int().min(0),
  }),
  executionEligibility: z.object({
    executionAllowed: z.boolean(),
    liveExecutionRouteExposed: z.literal(false),
    automaticEnrichmentEnabled: z.literal(false),
  }),
  userFacingUnavailableReasons: z.array(z.string().min(1)),
});

export const keywordResearchAuthorityPreviewInputSchema = z.object({
  currentProviderKd: providerKdSchema,
  serpAvailability: z.object({
    serpSnapshotAvailable: z.boolean(),
    cacheOnlyEvidence: z.boolean(),
  }),
  uniqueCompetitorUrls: z.number().int().min(0),
  evidenceCoverage: z.object({
    uniqueUrlsEligible: z.number().int().min(0),
    completeHitCount: z.number().int().min(0),
    partialHitCount: z.number().int().min(0),
  }),
  missingEvidence: z.object({
    missingUrlCount: z.number().int().min(0),
    authorityOnlyUrlCount: z.number().int().min(0),
    refdomainsOnlyUrlCount: z.number().int().min(0),
    expiredOrInvalidCount: z.number().int().min(0),
  }),
  refreshRequests: z.object({
    authorityRequests: z.number().int().min(0),
    refdomainsRequests: z.number().int().min(0),
  }),
  licensing: z.object({ allowed: z.boolean(), reason: z.string().nullable() }),
  billing: z.object({
    allowed: z.boolean(),
    protectiveBlockActive: z.boolean(),
    committedLocalSpend: z.number().int().min(0),
  }),
});

/** Builds the preview-only keyword research authority enrichment contract. */
export function buildKeywordResearchAuthorityPreview(
  input: z.input<typeof keywordResearchAuthorityPreviewInputSchema>,
): z.infer<typeof keywordResearchAuthorityPreviewSchema> {
  const parsed = keywordResearchAuthorityPreviewInputSchema.parse(input);
  const authorityCredits =
    parsed.refreshRequests.authorityRequests * AUTHORITY_CREDITS_PER_TARGET;
  const refdomainsCredits =
    parsed.refreshRequests.refdomainsRequests * REFDOMAINS_CREDITS_PER_TARGET;
  const estimatedCredits = authorityCredits + refdomainsCredits;
  const baselineCreditsWithoutCache =
    parsed.evidenceCoverage.uniqueUrlsEligible * COMBINED_CREDITS_PER_TARGET;
  const avoidedCredits = Math.max(
    0,
    baselineCreditsWithoutCache - estimatedCredits,
  );
  const executionAllowed =
    parsed.licensing.allowed &&
    parsed.billing.allowed &&
    !parsed.billing.protectiveBlockActive;

  const userFacingUnavailableReasons = [
    "live_execution_route_not_exposed",
    "automatic_enrichment_disabled",
    "independent_kd_engine_inactive_blocked",
  ];
  if (!parsed.currentProviderKd.available)
    userFacingUnavailableReasons.push("direct_provider_kd_unavailable");
  if (!parsed.licensing.allowed) {
    userFacingUnavailableReasons.push(
      `licensing_blocked:${parsed.licensing.reason ?? "unknown_reason"}`,
    );
  }
  if (!parsed.billing.allowed || parsed.billing.protectiveBlockActive) {
    userFacingUnavailableReasons.push("billing_protective_block_active");
  }

  return {
    contractVersion: "v1",
    previewOnly: true,
    currentProviderKd: parsed.currentProviderKd,
    serpAvailability: parsed.serpAvailability,
    uniqueCompetitorUrls: parsed.uniqueCompetitorUrls,
    existingEvidenceCoverage: {
      uniqueUrlsEligible: parsed.evidenceCoverage.uniqueUrlsEligible,
      completeHitCount: parsed.evidenceCoverage.completeHitCount,
      partialHitCount: parsed.evidenceCoverage.partialHitCount,
      anyCoveragePct: pct(
        parsed.evidenceCoverage.completeHitCount +
          parsed.evidenceCoverage.partialHitCount,
        parsed.evidenceCoverage.uniqueUrlsEligible,
      ),
    },
    missingEvidence: parsed.missingEvidence,
    estimatedRefreshCost: {
      authorityRequests: parsed.refreshRequests.authorityRequests,
      refdomainsRequests: parsed.refreshRequests.refdomainsRequests,
      authorityCredits,
      refdomainsCredits,
      estimatedCredits,
      baselineCreditsWithoutCache,
      avoidedCredits,
      savingsPercent: pct(avoidedCredits, baselineCreditsWithoutCache),
    },
    requiredEndpointBatches: {
      authorityBatches: Math.ceil(
        parsed.refreshRequests.authorityRequests / MAX_TARGETS_PER_BATCH,
      ),
      refdomainsBatches: Math.ceil(
        parsed.refreshRequests.refdomainsRequests / MAX_TARGETS_PER_BATCH,
      ),
      maxTargetsPerBatch: MAX_TARGETS_PER_BATCH,
    },
    licensingStatus: {
      allowed: parsed.licensing.allowed,
      reason: parsed.licensing.reason,
      policySource: "openseo_engineering_policy",
    },
    billingProtectionStatus: {
      checked: true,
      allowed: parsed.billing.allowed,
      protectiveBlockActive: parsed.billing.protectiveBlockActive,
      committedLocalSpend: parsed.billing.committedLocalSpend,
    },
    executionEligibility: {
      executionAllowed,
      liveExecutionRouteExposed: false,
      automaticEnrichmentEnabled: false,
    },
    userFacingUnavailableReasons,
  };
}

// 2. Future read-only SAM KD evidence contract

const SAM_EVIDENCE_LIMITATIONS = [
  "read_only_contract_no_mutation_no_persisted_provider_kd_writes",
  "external_ai_proprietary_transmission_prohibited",
  `seranking_metrics_not_equivalent_to:${SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO.join(",")}`,
  "historical_serp_snapshots_are_not_contemporaneous_with_backlink_measurements",
  "provider_document_index_freshness_lag_and_arabic_non_indexation_tracked",
  "future_independent_scoring_stays_inactive_blocked_no_numeric_kd",
] as const;

export const samReadOnlyKdEvidenceContractSchema = z.object({
  contractVersion: z.literal("v1"),
  readOnly: z.literal(true),
  externalAiProprietaryTransmissionAllowed: z.literal(false),
  directProviderKd: providerKdSchema,
  historicalProviderKd: z.object({
    available: z.boolean(),
    numericKd: z.number().min(0).max(100).nullable(),
    providerMeasuredAtUtc: z.string().min(1).nullable(),
  }),
  cacheOnlyCompetitionEvidence: z.object({
    available: z.boolean(),
    numericKdGenerated: z.literal(false),
  }),
  futureIndependentScoringEvidence: z.object({
    status: z.literal("inactive_blocked"),
    activationAllowed: z.literal(false),
    numericKd: z.null(),
    writtenConfirmationReceived: z.literal(false),
  }),
  evidenceLimitations: z.array(z.string().min(1)).min(1),
  estimatedEnrichmentCost: z.object({
    authorityRequests: z.number().int().min(0),
    refdomainsRequests: z.number().int().min(0),
    estimatedCredits: z.number().int().min(0),
    explicitPaidConfirmationRequired: z.literal(true),
  }),
});

/** Builds the read-only SAM KD evidence contract (no proprietary transmission). */
export function buildSamReadOnlyKdEvidenceContract(input: {
  directProviderKd: {
    available: boolean;
    numericKd: number | null;
    providerLabel: string;
  };
  historicalProviderKd: {
    available: boolean;
    numericKd: number | null;
    providerMeasuredAtUtc: string | null;
  };
  cacheOnlyCompetitionAvailable: boolean;
  enrichmentRequests: { authorityRequests: number; refdomainsRequests: number };
}): z.infer<typeof samReadOnlyKdEvidenceContractSchema> {
  const parsed = z
    .object({
      directProviderKd: providerKdSchema,
      historicalProviderKd: z.object({
        available: z.boolean(),
        numericKd: z.number().min(0).max(100).nullable(),
        providerMeasuredAtUtc: z.string().min(1).nullable(),
      }),
      cacheOnlyCompetitionAvailable: z.boolean(),
      enrichmentRequests: z.object({
        authorityRequests: z.number().int().min(0),
        refdomainsRequests: z.number().int().min(0),
      }),
    })
    .parse(input);
  return {
    contractVersion: "v1",
    readOnly: true,
    externalAiProprietaryTransmissionAllowed: false,
    directProviderKd: parsed.directProviderKd,
    historicalProviderKd: parsed.historicalProviderKd,
    cacheOnlyCompetitionEvidence: {
      available: parsed.cacheOnlyCompetitionAvailable,
      numericKdGenerated: false,
    },
    futureIndependentScoringEvidence: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
      writtenConfirmationReceived: false,
    },
    evidenceLimitations: [...SAM_EVIDENCE_LIMITATIONS],
    estimatedEnrichmentCost: {
      authorityRequests: parsed.enrichmentRequests.authorityRequests,
      refdomainsRequests: parsed.enrichmentRequests.refdomainsRequests,
      estimatedCredits:
        parsed.enrichmentRequests.authorityRequests *
          AUTHORITY_CREDITS_PER_TARGET +
        parsed.enrichmentRequests.refdomainsRequests *
          REFDOMAINS_CREDITS_PER_TARGET,
      explicitPaidConfirmationRequired: true,
    },
  };
}

// 3. Extended disabled KD settings contract

export const disabledKdSettingsContractSchema = z.object({
  contractVersion: z.literal("v1"),
  preferredKdSource: z.enum(["direct_provider", "cache_only_competition"]),
  directProviderKdEnabled: z.boolean(),
  cacheOnlyCompetitionEnabled: z.boolean(),
  independentKdDisabled: z.literal(true),
  maxUrlsPerOperation: z.number().int().min(1).max(MAX_TARGETS_PER_BATCH),
  maxKeywordsPerOperation: z.number().int().min(1),
  monthlyCreditBudget: z.number().int().min(0),
  retentionPolicy: z.object({
    tier: z.enum(["24h", "7d", "30d"]),
    ttlSeconds: z.number().int().positive(),
    policySource: z.literal("openseo_engineering_policy"),
    clampedToSubscriptionExpiry: z.literal(true),
    allowPostExpirationServing: z.literal(false),
  }),
  automaticRefreshDisabled: z.literal(true),
  explicitPaidConfirmationRequired: z.literal(true),
  licensingBlockReasons: z.array(z.string().min(1)).min(1),
  billingBlockReasons: z.array(z.string().min(1)),
  productionSettingsMutated: z.literal(false),
});

export type DisabledKdSettingsContract = z.infer<
  typeof disabledKdSettingsContractSchema
>;

/** Overridable settings; every hard guard flag is pinned and NOT overridable. */
export type DisabledKdSettingsContractOverrides = {
  preferredKdSource?: "direct_provider" | "cache_only_competition";
  maxUrlsPerOperation?: number;
  maxKeywordsPerOperation?: number;
  monthlyCreditBudget?: number;
  retentionTier?: SeRankingRetentionTier;
};

/** Builds the extended disabled KD settings contract (Engine C stays disabled). */
export function createDisabledKdSettingsContract(
  overrides?: DisabledKdSettingsContractOverrides,
): DisabledKdSettingsContract {
  const tier = overrides?.retentionTier ?? "24h";
  return disabledKdSettingsContractSchema.parse({
    contractVersion: "v1",
    preferredKdSource: "direct_provider",
    directProviderKdEnabled: true,
    cacheOnlyCompetitionEnabled: true,
    independentKdDisabled: true,
    maxUrlsPerOperation: MAX_TARGETS_PER_BATCH,
    maxKeywordsPerOperation: 200,
    monthlyCreditBudget: 2000,
    retentionPolicy: {
      tier,
      ttlSeconds: SERANKING_INTERNAL_CACHE_RETENTION_POLICIES[tier].ttlSeconds,
      policySource: SERANKING_INTERNAL_CACHE_POLICY_SOURCE,
      clampedToSubscriptionExpiry: true,
      allowPostExpirationServing: false,
    },
    automaticRefreshDisabled: true,
    explicitPaidConfirmationRequired: true,
    licensingBlockReasons: [
      "independent_kd_engine_inactive_blocked",
      "derived_scoring_pending_written_provider_confirmation",
      "mangools_calibration_prohibited",
    ],
    billingBlockReasons: [
      "explicit_paid_confirmation_required_before_any_enrichment",
      "durable_billing_reconciliation_protective_block_enforced",
    ],
    productionSettingsMutated: false,
    // Overrides are spread into the parse so the pinned Zod literals fail
    // closed on any attempt to weaken a hard guard flag.
    ...overrides,
  });
}
