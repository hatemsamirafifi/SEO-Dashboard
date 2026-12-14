import type { SerpCompetitionAssessment } from "./competition-engine";
import type { ResolvedDirectKdContract } from "./direct-kd-resolver";

export type DirectProviderKdEngineOutput = {
  engine: "engine_a_direct_provider_kd";
  status: "available" | "unavailable";
  keywordDifficulty: number | null;
  provider: string | null;
  providerLabel: string;
  providerMeasuredAt: string | null;
  fetchedAt: string | null;
  freshness: "fresh" | "stale" | "unknown";
  scope: {
    market: number;
    language: string;
    device: "desktop" | "mobile";
  };
  evidenceReference: string | null;
};

export type SerpCompetitionEngineOutput = {
  engine: "engine_b_serp_competition_intelligence";
  status: "available" | "unavailable";
  cacheOnly: true;
  numericKdGenerated: false;
  assessment: SerpCompetitionAssessment | null;
};

export const ENGINE_C_PIPELINE_STAGES = [
  "serper_organic_serp",
  "exact_url_extraction",
  "independent_authority_evidence",
  "shared_evidence_resolver",
  "evidence_quality_gate",
  "validated_openseo_kd",
] as const;

export type EngineCLicensingGate = {
  provider: "seranking";
  /** No written provider confirmation of caching/derived-use rights yet. */
  writtenConfirmationReceived: false;
  approvedCachingPeriodSeconds: null;
  permittedDerivedAnalysisScope: null;
  /** A technical cache TTL is never a substitute for licensing authorization. */
  technicalTtlIsNotLicensingAuthorization: true;
  status: "blocked_pending_written_confirmation";
};

export type IndependentOpenSeoKdEngineOutput = {
  engine: "engine_c_independent_openseo_kd";
  status: "inactive_blocked";
  activationAllowed: false;
  numericKd: null;
  mangoolsTrainingProhibited: true;
  pipelineStages: typeof ENGINE_C_PIPELINE_STAGES;
  requiredGates: {
    independentUrlAuthoritySourceVerified: boolean;
    dataUseAndDerivedModelRightsVerified: boolean;
    independentValidationPassed: boolean;
  };
  blockers: string[];
  licensingGate: EngineCLicensingGate;
};

export type SeparatedKdEnginesResult = {
  engineA: DirectProviderKdEngineOutput;
  engineB: SerpCompetitionEngineOutput;
  engineC: IndependentOpenSeoKdEngineOutput;
};

const ENGINE_C_LICENSING_GATE: EngineCLicensingGate = {
  provider: "seranking",
  writtenConfirmationReceived: false,
  approvedCachingPeriodSeconds: null,
  permittedDerivedAnalysisScope: null,
  technicalTtlIsNotLicensingAuthorization: true,
  status: "blocked_pending_written_confirmation",
};

const DEFAULT_ENGINE_C_BLOCKERS: readonly string[] = [
  "Independent URL-level authority provider ToS and derived-model permissions not yet confirmed",
  "Arabic Egypt/KSA exact-URL authority coverage not yet empirically verified in bounded pilot",
  "Independent outcome/benchmark validation dataset not yet collected or passed",
];

/**
 * Explicitly separate Engine A (Direct Provider KD), Engine B (Cache-Only SERP
 * Competition Intelligence), and Engine C (Independent OpenSEO KD).
 *
 * Engine C remains unconditionally `inactive_blocked` (`numericKd: null`) until
 * an independent URL-level authority source, clear data-use/derived-model rights,
 * and independent validation exist. Mangools data is never used to train Engine C.
 * The `licensingGate` records that no written SE Ranking confirmation of caching
 * periods or derived-analysis rights exists yet: a technical cache TTL is never
 * licensing authorization, and Engine C stays blocked pending written
 * confirmation.
 */
export function assembleSeparatedKdEngines(
  resolution: ResolvedDirectKdContract,
): SeparatedKdEnginesResult {
  const isDirectAvailable = resolution.kdMode === "direct_provider";

  const engineA: DirectProviderKdEngineOutput = {
    engine: "engine_a_direct_provider_kd",
    status: isDirectAvailable ? "available" : "unavailable",
    keywordDifficulty: isDirectAvailable ? resolution.keywordDifficulty : null,
    provider: isDirectAvailable ? resolution.kdSource : null,
    providerLabel: resolution.kdSourceLabel,
    providerMeasuredAt: isDirectAvailable
      ? resolution.providerMeasuredAt
      : null,
    fetchedAt: isDirectAvailable ? resolution.fetchedAt : null,
    freshness: resolution.freshness,
    scope: {
      market: resolution.market,
      language: resolution.language,
      device: resolution.device,
    },
    evidenceReference: resolution.evidenceReference,
  };

  const engineB: SerpCompetitionEngineOutput = {
    engine: "engine_b_serp_competition_intelligence",
    status: resolution.competitionAssessment ? "available" : "unavailable",
    cacheOnly: true,
    numericKdGenerated: false,
    assessment: resolution.competitionAssessment,
  };

  const engineC: IndependentOpenSeoKdEngineOutput = {
    engine: "engine_c_independent_openseo_kd",
    status: "inactive_blocked",
    activationAllowed: false,
    numericKd: null,
    mangoolsTrainingProhibited: true,
    pipelineStages: ENGINE_C_PIPELINE_STAGES,
    requiredGates: {
      independentUrlAuthoritySourceVerified: false,
      dataUseAndDerivedModelRightsVerified: false,
      independentValidationPassed: false,
    },
    blockers: [...DEFAULT_ENGINE_C_BLOCKERS],
    licensingGate: { ...ENGINE_C_LICENSING_GATE },
  };

  return { engineA, engineB, engineC };
}
