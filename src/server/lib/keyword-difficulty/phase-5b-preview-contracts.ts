/**
 * Phase 5B — Extended Future Keyword Research & SAM Synthetic Preview Contracts.
 *
 * Strictly isolated synthetic preview adapters supporting all 11 future UI/SAM
 * inspection fields while pinning production independent KD to unavailable
 * (`status: "inactive_blocked"`, `numericKd: null`) and mutating zero active
 * SAM or Keyword Research routes.
 */
import { z } from "zod";
import {
  buildKeywordResearchAuthorityPreview,
  buildSamReadOnlyKdEvidenceContract,
  type keywordResearchAuthorityPreviewInputSchema,
} from "./phase-5a-integration-contracts";
import type { Phase5bExperimentalScoreResult } from "./phase-5b-types";

export const phase5bPresentationPreviewSchema = z.object({
  contractVersion: z.literal("phase-5b-preview-v1"),
  syntheticOnly: z.literal(true),
  calibrated: z.literal(false),
  originalProviderKd: z.object({
    available: z.boolean(),
    numericKd: z.number().min(0).max(100).nullable(),
    providerLabel: z.string().min(1),
  }),
  experimentalIndependentScore: z.number().min(0).max(100).nullable(),
  difficultyLabel: z.enum([
    "very_easy",
    "easy",
    "moderate",
    "hard",
    "very_hard",
    "abstained",
  ]),
  evidenceConfidence: z.number().min(0).max(1),
  keyCompetitionFactors: z.array(
    z.object({
      group: z.string().min(1),
      scoreContributionPoints: z.number(),
      directionNote: z.string().min(1),
    }),
  ),
  strongCompetitorObservations: z.array(
    z.object({
      canonicalUrl: z.string().min(1),
      rank: z.number().int().min(1),
      inlinkRank: z.number().min(0),
      domainInlinkRank: z.number().min(0),
      refDomains: z.number().int().min(0).nullable(),
    }),
  ),
  weakCompetitorOpportunities: z.array(
    z.object({
      canonicalUrl: z.string().min(1),
      bestRank: z.number().int().min(1),
      inlinkRank: z.number().min(0),
      domainInlinkRank: z.number().min(0),
      refDomains: z.number().int().min(0),
      reason: z.string().min(1),
    }),
  ),
  evidenceLimitations: z.array(z.string().min(1)).min(1),
  measurementTimestamp: z.string().min(1).nullable(),
  modelVersion: z.string().min(1),
  estimatedRefreshCost: z.object({
    authorityRequests: z.number().int().min(0),
    refdomainsRequests: z.number().int().min(0),
    estimatedCredits: z.number().int().min(0),
  }),
  productionEngineC: z.object({
    status: z.literal("inactive_blocked"),
    activationAllowed: z.literal(false),
    numericKd: z.null(),
  }),
});

export type Phase5bPresentationPreview = z.infer<
  typeof phase5bPresentationPreviewSchema
>;

export function buildPhase5bKeywordResearchPreviewExtension(params: {
  baseInput: z.input<typeof keywordResearchAuthorityPreviewInputSchema>;
  syntheticResult: Phase5bExperimentalScoreResult;
  measurementTimestampUtc: string | null;
}) {
  const basePreview = buildKeywordResearchAuthorityPreview(params.baseInput);
  const s = params.syntheticResult;
  const presentation = phase5bPresentationPreviewSchema.parse({
    contractVersion: "phase-5b-preview-v1",
    syntheticOnly: true,
    calibrated: false,
    originalProviderKd: basePreview.currentProviderKd,
    experimentalIndependentScore: s.experimentalKd,
    difficultyLabel: s.difficultyLabel,
    evidenceConfidence: s.evidenceConfidence,
    keyCompetitionFactors: s.featureContributions.map((entry) => ({
      group: entry.group,
      scoreContributionPoints: entry.scoreContributionPoints,
      directionNote: entry.directionNote,
    })),
    strongCompetitorObservations: s.strongCompetitorObservations,
    weakCompetitorOpportunities: s.weakCompetitorOpportunities,
    evidenceLimitations: [
      ...s.missingEvidenceReasons,
      "Experimental synthetic score only — production independent KD stays inactive_blocked (numericKd: null).",
    ],
    measurementTimestamp: params.measurementTimestampUtc,
    modelVersion: s.scoringModelVersion,
    estimatedRefreshCost: {
      authorityRequests: basePreview.estimatedRefreshCost.authorityRequests,
      refdomainsRequests: basePreview.estimatedRefreshCost.refdomainsRequests,
      estimatedCredits: basePreview.estimatedRefreshCost.estimatedCredits,
    },
    productionEngineC: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
  });

  return {
    basePreview,
    phase5bSyntheticPresentation: presentation,
  };
}

export function buildPhase5bSamReadOnlyPreviewExtension(params: {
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
  syntheticResult: Phase5bExperimentalScoreResult;
  measurementTimestampUtc: string | null;
}) {
  const baseSam = buildSamReadOnlyKdEvidenceContract({
    directProviderKd: params.directProviderKd,
    historicalProviderKd: params.historicalProviderKd,
    cacheOnlyCompetitionAvailable: params.cacheOnlyCompetitionAvailable,
    enrichmentRequests: params.enrichmentRequests,
  });
  const s = params.syntheticResult;
  const presentation = phase5bPresentationPreviewSchema.parse({
    contractVersion: "phase-5b-preview-v1",
    syntheticOnly: true,
    calibrated: false,
    originalProviderKd: baseSam.directProviderKd,
    experimentalIndependentScore: s.experimentalKd,
    difficultyLabel: s.difficultyLabel,
    evidenceConfidence: s.evidenceConfidence,
    keyCompetitionFactors: s.featureContributions.map((entry) => ({
      group: entry.group,
      scoreContributionPoints: entry.scoreContributionPoints,
      directionNote: entry.directionNote,
    })),
    strongCompetitorObservations: s.strongCompetitorObservations,
    weakCompetitorOpportunities: s.weakCompetitorOpportunities,
    evidenceLimitations: [
      ...baseSam.evidenceLimitations,
      ...s.missingEvidenceReasons,
    ],
    measurementTimestamp: params.measurementTimestampUtc,
    modelVersion: s.scoringModelVersion,
    estimatedRefreshCost: {
      authorityRequests: baseSam.estimatedEnrichmentCost.authorityRequests,
      refdomainsRequests: baseSam.estimatedEnrichmentCost.refdomainsRequests,
      estimatedCredits: baseSam.estimatedEnrichmentCost.estimatedCredits,
    },
    productionEngineC: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
  });

  return {
    baseSam,
    phase5bSyntheticPresentation: presentation,
  };
}
