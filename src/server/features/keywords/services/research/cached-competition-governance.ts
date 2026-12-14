import type { ResolvedDirectKdContract } from "@/server/lib/keyword-difficulty";
import {
  buildKeywordResearchAuthorityPreview,
  buildSamReadOnlyKdEvidenceContract,
} from "@/server/lib/keyword-difficulty/phase-5a-integration-contracts";
import { buildPhase5cValidationResultContract } from "@/server/lib/keyword-difficulty/phase-5c-readiness-contracts";

export type CachedCompetitionKdGovernance = {
  engineCStatus: "inactive_blocked";
  activationAllowed: false;
  numericKd: null;
  writtenConfirmationReceived: false;
  measurementKind:
    | "direct_provider_kd"
    | "historical_provider_kd"
    | "cache_only_competition_intelligence"
    | "unavailable_or_stale";
  estimatedEnrichmentCost: {
    uniqueCompetitorUrls: number;
    authorityRequests: number;
    refdomainsRequests: number;
    estimatedCredits: number;
    explicitPaidConfirmationRequired: true;
    liveExecutionRouteExposed: false;
    automaticEnrichmentEnabled: false;
  };
  unavailableReasons: string[];
  previewContract: ReturnType<typeof buildKeywordResearchAuthorityPreview>;
  samEvidenceContract: ReturnType<typeof buildSamReadOnlyKdEvidenceContract>;
  validationResultContract: ReturnType<
    typeof buildPhase5cValidationResultContract
  >;
};

export function buildCachedCompetitionKdGovernance(input: {
  resolution: ResolvedDirectKdContract;
  serpFound: boolean;
  historicalProviderKd?: {
    available: boolean;
    numericKd: number | null;
    providerMeasuredAtUtc: string | null;
  };
  protectiveBillingBlockActive?: boolean;
}): CachedCompetitionKdGovernance {
  const { resolution, serpFound } = input;
  const comp = resolution.competitionAssessment;
  const uniqueUrls =
    comp?.evidenceQuality.uniqueOrganicUrlCount ??
    comp?.organicResultCount ??
    0;
  const missingUrls = comp?.missingLinkEvidence.length ?? uniqueUrls;
  const coveredUrls = Math.max(0, uniqueUrls - missingUrls);

  const providerLabel =
    resolution.kdSource ?? resolution.kdSourceLabel ?? "None observed";
  const previewContract = buildKeywordResearchAuthorityPreview({
    currentProviderKd: {
      available: resolution.keywordDifficulty != null,
      numericKd: resolution.keywordDifficulty,
      providerLabel,
    },
    serpAvailability: {
      serpSnapshotAvailable: serpFound,
      cacheOnlyEvidence: true,
    },
    uniqueCompetitorUrls: uniqueUrls,
    evidenceCoverage: {
      uniqueUrlsEligible: uniqueUrls,
      completeHitCount: coveredUrls,
      partialHitCount: 0,
    },
    missingEvidence: {
      missingUrlCount: missingUrls,
      authorityOnlyUrlCount: 0,
      refdomainsOnlyUrlCount: 0,
      expiredOrInvalidCount: 0,
    },
    refreshRequests: {
      authorityRequests: uniqueUrls,
      refdomainsRequests: uniqueUrls,
    },
    licensing: {
      allowed: false,
      reason: "written_provider_confirmation_pending",
    },
    billing: {
      allowed: false,
      protectiveBlockActive: input.protectiveBillingBlockActive ?? true,
      committedLocalSpend: 528,
    },
  });

  const historical = input.historicalProviderKd ?? {
    available:
      resolution.kdSource === "dataforseo_historical" &&
      resolution.keywordDifficulty != null,
    numericKd:
      resolution.kdSource === "dataforseo_historical"
        ? resolution.keywordDifficulty
        : null,
    providerMeasuredAtUtc:
      resolution.providerMeasuredAt ?? resolution.fetchedAt ?? null,
  };

  const samEvidenceContract = buildSamReadOnlyKdEvidenceContract({
    directProviderKd: {
      available: resolution.keywordDifficulty != null,
      numericKd: resolution.keywordDifficulty,
      providerLabel,
    },
    historicalProviderKd: historical,
    cacheOnlyCompetitionAvailable: serpFound && comp !== null,
    enrichmentRequests: {
      authorityRequests: uniqueUrls,
      refdomainsRequests: uniqueUrls,
    },
  });

  const validationResultContract = buildPhase5cValidationResultContract({
    modelVersion: "rank_aware_weak_adjusted_v1",
    syntheticExperimentalScore: null,
    organicPositionCoveragePct: uniqueUrls > 0 ? 100 : 0,
    verifiedPageAuthorityCoveragePct:
      uniqueUrls > 0 ? Math.round((coveredUrls / uniqueUrls) * 100) : 0,
    confidenceTier:
      resolution.evidenceCoverage === "high"
        ? "high"
        : resolution.evidenceCoverage === "partial"
          ? "moderate"
          : "abstain",
    abstentionReason: "independent_kd_engine_inactive_blocked",
    competitorStrengthExplanations: [],
    estimatedRefreshCost: {
      authorityRequests: previewContract.estimatedRefreshCost.authorityRequests,
      refdomainsRequests:
        previewContract.estimatedRefreshCost.refdomainsRequests,
      estimatedCredits: previewContract.estimatedRefreshCost.estimatedCredits,
    },
  });

  const measurementKind =
    resolution.keywordDifficulty != null
      ? resolution.kdSource === "dataforseo_historical"
        ? "historical_provider_kd"
        : "direct_provider_kd"
      : serpFound && comp !== null
        ? "cache_only_competition_intelligence"
        : "unavailable_or_stale";

  return {
    engineCStatus: "inactive_blocked",
    activationAllowed: false,
    numericKd: null,
    writtenConfirmationReceived: false,
    measurementKind,
    estimatedEnrichmentCost: {
      uniqueCompetitorUrls: uniqueUrls,
      authorityRequests: previewContract.estimatedRefreshCost.authorityRequests,
      refdomainsRequests:
        previewContract.estimatedRefreshCost.refdomainsRequests,
      estimatedCredits: previewContract.estimatedRefreshCost.estimatedCredits,
      explicitPaidConfirmationRequired: true,
      liveExecutionRouteExposed: false,
      automaticEnrichmentEnabled: false,
    },
    unavailableReasons: previewContract.userFacingUnavailableReasons,
    previewContract,
    samEvidenceContract,
    validationResultContract,
  };
}
