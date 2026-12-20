/**
 * Approved ADR-NKD-001 Candidate-Specific Engine C Activation Gates.
 *
 * Enforces candidate-specific activation semantics by authority mode:
 * - `serp_only` candidates (Native SERP v1/v2) are OPR-independent, so
 *   independent URL-authority source and authority licensing gates are
 *   explicitly NOT APPLICABLE (`applicable: false`, `verified: null`) rather
 *   than falsely reported as `false` or dishonestly marked `true`.
 * - Authority-enhanced candidates (`opr_enhanced_authorized`,
 *   `url_authority_enhanced`) MUST satisfy both URL-authority source
 *   verification and authority data licensing in addition to all five
 *   universal mandatory gates.
 *
 * Engine C remains unconditionally pinned `inactive_blocked`
 * (`activationAllowed: false`, `numericKd: null`, `isValidatedKd: false`).
 * Passing technical gates never activates Engine C automatically.
 */
import { z } from "zod";
import { MARKET_LEVEL_KD_ENGINE_C_PIN } from "./market-level-kd-contract";

export const CANDIDATE_ACTIVATION_GATE_ADR_ID = "ADR-NKD-001" as const;
export const CANDIDATE_ACTIVATION_GATE_CONTRACT_VERSION =
  "adr_nkd_001_approved_v1" as const;
/** Backward-compatible alias for pre-ADR-approval callers. */
export const CANDIDATE_ACTIVATION_GATE_PROPOSAL_VERSION =
  CANDIDATE_ACTIVATION_GATE_CONTRACT_VERSION;

export const CANDIDATE_AUTHORITY_MODES = [
  "serp_only",
  "opr_enhanced_authorized",
  "url_authority_enhanced",
] as const;

export type CandidateAuthorityMode = (typeof CANDIDATE_AUTHORITY_MODES)[number];

export const CANDIDATE_SCORING_BRANCHES = [
  "serp_only_opr_independent",
  "authority_enhanced_branch",
] as const;

export type CandidateScoringBranch =
  (typeof CANDIDATE_SCORING_BRANCHES)[number];

export class CandidateActivationGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CandidateActivationGateError";
  }
}

export type CandidateAuthorityRequirement = {
  requiredAuthorityMode: CandidateAuthorityMode;
  requiresIndependentUrlAuthoritySource: boolean;
};

/** Registered authority contract for every known KD candidate. */
export const CANDIDATE_AUTHORITY_REQUIREMENTS: Readonly<
  Record<string, CandidateAuthorityRequirement>
> = {
  native_serp_competition_v1: {
    requiredAuthorityMode: "serp_only",
    requiresIndependentUrlAuthoritySource: false,
  },
  native_serp_competition_v2: {
    requiredAuthorityMode: "serp_only",
    requiresIndependentUrlAuthoritySource: false,
  },
  opr_enhanced_competition_v1: {
    requiredAuthorityMode: "opr_enhanced_authorized",
    requiresIndependentUrlAuthoritySource: true,
  },
  native_opr_enhanced_v2: {
    requiredAuthorityMode: "opr_enhanced_authorized",
    requiresIndependentUrlAuthoritySource: true,
  },
  seranking_url_authority_v1: {
    requiredAuthorityMode: "url_authority_enhanced",
    requiresIndependentUrlAuthoritySource: true,
  },
};

export const candidateActivationGateInputSchema = z.strictObject({
  candidateId: z.string().trim().min(1),
  authorityMode: z.enum(CANDIDATE_AUTHORITY_MODES),
  requestedScoringBranch: z.enum(CANDIDATE_SCORING_BRANCHES).optional(),
  evidenceProvenanceAndSufficiencyVerified: z.boolean(),
  providerLicensingAndDerivedRightsVerified: z.boolean(),
  independentMarketValidationPassed: z.boolean(),
  externalCriterionValidityPassed: z.boolean(),
  ownerActivationAndCalibrationSignoffRecorded: z.boolean(),
  independentUrlAuthoritySourceVerified: z.boolean().optional(),
  authorityDataLicensingVerified: z.boolean().optional(),
  bypassAuthorityVerification: z.boolean().optional(),
});

export type CandidateActivationGateInput = z.input<
  typeof candidateActivationGateInputSchema
>;

type MandatoryUniversalGateKey =
  | "evidenceProvenanceAndSufficiencyVerified"
  | "providerLicensingAndDerivedRightsVerified"
  | "independentMarketValidationPassed"
  | "externalCriterionValidityPassed"
  | "ownerActivationAndCalibrationSignoffRecorded";

const MANDATORY_UNIVERSAL_GATE_KEYS: readonly MandatoryUniversalGateKey[] = [
  "evidenceProvenanceAndSufficiencyVerified",
  "providerLicensingAndDerivedRightsVerified",
  "independentMarketValidationPassed",
  "externalCriterionValidityPassed",
  "ownerActivationAndCalibrationSignoffRecorded",
];

const MANDATORY_UNIVERSAL_GATE_BLOCKERS: Record<
  MandatoryUniversalGateKey,
  string
> = {
  evidenceProvenanceAndSufficiencyVerified:
    "evidence_provenance_and_sufficiency_unverified",
  providerLicensingAndDerivedRightsVerified:
    "provider_licensing_and_derived_rights_unverified",
  independentMarketValidationPassed: "independent_market_validation_not_passed",
  externalCriterionValidityPassed: "external_criterion_validity_not_passed",
  ownerActivationAndCalibrationSignoffRecorded:
    "owner_activation_and_calibration_signoff_missing",
};

const AUTHORITY_ENHANCED_CANDIDATE_ID_PATTERN =
  /(opr|authority|seranking|backlink|domain_rating|page_rank)/i;

export const AUTHORITY_SOURCE_GATE_BLOCKER =
  "independent_url_authority_source_unverified";
export const AUTHORITY_LICENSING_GATE_BLOCKER =
  "authority_data_licensing_unverified";
export const ENGINE_C_PRODUCTION_ACTIVATION_PIN_BLOCKER =
  "engine_c_production_activation_hard_pinned_inactive";

export type ConditionalAuthorityGateResult = {
  applicable: boolean;
  requiredForCandidate: boolean;
  status:
    | "not_applicable_to_serp_only"
    | "verified"
    | "blocked_unverified_authority_source"
    | "blocked_unverified_authority_licensing";
  verified: boolean | null;
};

export type CandidateActivationGateEvaluation = {
  adrId: typeof CANDIDATE_ACTIVATION_GATE_ADR_ID;
  adrStatus: "approved_enforced";
  contractVersion: typeof CANDIDATE_ACTIVATION_GATE_CONTRACT_VERSION;
  candidateId: string;
  authorityMode: CandidateAuthorityMode;
  selectedScoringBranch: CandidateScoringBranch;
  oprIndependenceIsNotProofOfAccuracy: true;
  humanAgreementAloneInsufficient: true;
  engineCState: typeof MARKET_LEVEL_KD_ENGINE_C_PIN;
  mandatoryUniversalGates: Record<MandatoryUniversalGateKey, boolean>;
  independentUrlAuthoritySourceGate: ConditionalAuthorityGateResult;
  authorityLicensingGate: ConditionalAuthorityGateResult;
  allApplicableTechnicalGatesSatisfied: boolean;
  blockers: string[];
};

const CANONICAL_CANDIDATE_IDS_BY_LOWER: ReadonlyMap<string, string> = new Map(
  Object.keys(CANDIDATE_AUTHORITY_REQUIREMENTS).map((id) => [
    id.toLowerCase(),
    id,
  ]),
);

function resolveCanonicalCandidateRequirement(candidateId: string): {
  canonicalId: string | null;
  requirement: CandidateAuthorityRequirement | null;
} {
  const canonicalId =
    CANONICAL_CANDIDATE_IDS_BY_LOWER.get(candidateId.toLowerCase()) ?? null;
  if (canonicalId === null) {
    return { canonicalId: null, requirement: null };
  }
  if (canonicalId !== candidateId) {
    throw new CandidateActivationGateError(
      `Candidate "${candidateId}" must use canonical registered identifier "${canonicalId}".`,
    );
  }
  return {
    canonicalId,
    requirement: CANDIDATE_AUTHORITY_REQUIREMENTS[canonicalId],
  };
}

function resolveScoringBranch(
  authorityMode: CandidateAuthorityMode,
): CandidateScoringBranch {
  return authorityMode === "serp_only"
    ? "serp_only_opr_independent"
    : "authority_enhanced_branch";
}

function assertNoSpoofingOrUnauthorizedBranch(
  input: z.output<typeof candidateActivationGateInputSchema>,
): CandidateScoringBranch {
  if (input.bypassAuthorityVerification === true) {
    throw new CandidateActivationGateError(
      "Authority verification bypass is prohibited.",
    );
  }
  const { requirement } = resolveCanonicalCandidateRequirement(
    input.candidateId,
  );
  if (requirement !== null) {
    if (requirement.requiredAuthorityMode !== input.authorityMode) {
      throw new CandidateActivationGateError(
        `Candidate "${input.candidateId}" requires authorityMode "${requirement.requiredAuthorityMode}" and cannot claim "${input.authorityMode}".`,
      );
    }
  } else if (
    input.authorityMode === "serp_only" &&
    AUTHORITY_ENHANCED_CANDIDATE_ID_PATTERN.test(input.candidateId)
  ) {
    throw new CandidateActivationGateError(
      `Candidate "${input.candidateId}" requires an authority-enhanced mode and cannot claim authorityMode "serp_only".`,
    );
  }
  const selectedBranch = resolveScoringBranch(input.authorityMode);
  if (
    input.requestedScoringBranch !== undefined &&
    input.requestedScoringBranch !== selectedBranch
  ) {
    throw new CandidateActivationGateError(
      `Candidate "${input.candidateId}" (${input.authorityMode}) cannot enter scoring branch "${input.requestedScoringBranch}".`,
    );
  }
  return selectedBranch;
}

/**
 * Evaluate the approved ADR-NKD-001 candidate-specific activation gates.
 * Throws `CandidateActivationGateError` on candidate identity/casing spoofing,
 * authority-mode spoofing, unauthorized scoring-branch selection, or any
 * bypass attempt. Engine C stays unconditionally pinned inactive regardless.
 */
export function evaluateCandidateActivationGates(
  rawInput: CandidateActivationGateInput,
): CandidateActivationGateEvaluation {
  const input = candidateActivationGateInputSchema.parse(rawInput);
  const selectedScoringBranch = assertNoSpoofingOrUnauthorizedBranch(input);

  const mandatoryUniversalGates: Record<MandatoryUniversalGateKey, boolean> = {
    evidenceProvenanceAndSufficiencyVerified:
      input.evidenceProvenanceAndSufficiencyVerified,
    providerLicensingAndDerivedRightsVerified:
      input.providerLicensingAndDerivedRightsVerified,
    independentMarketValidationPassed: input.independentMarketValidationPassed,
    externalCriterionValidityPassed: input.externalCriterionValidityPassed,
    ownerActivationAndCalibrationSignoffRecorded:
      input.ownerActivationAndCalibrationSignoffRecorded,
  };

  const blockers: string[] = [];
  for (const gateKey of MANDATORY_UNIVERSAL_GATE_KEYS) {
    if (!mandatoryUniversalGates[gateKey]) {
      blockers.push(MANDATORY_UNIVERSAL_GATE_BLOCKERS[gateKey]);
    }
  }

  const requiresAuthority = input.authorityMode !== "serp_only";
  const authoritySourceVerified = requiresAuthority
    ? input.independentUrlAuthoritySourceVerified === true
    : null;
  const authorityLicensingVerified = requiresAuthority
    ? input.authorityDataLicensingVerified === true
    : null;

  if (requiresAuthority && authoritySourceVerified !== true) {
    blockers.push(AUTHORITY_SOURCE_GATE_BLOCKER);
  }
  if (requiresAuthority && authorityLicensingVerified !== true) {
    blockers.push(AUTHORITY_LICENSING_GATE_BLOCKER);
  }
  blockers.push(ENGINE_C_PRODUCTION_ACTIVATION_PIN_BLOCKER);

  const independentUrlAuthoritySourceGate: ConditionalAuthorityGateResult =
    requiresAuthority
      ? {
          applicable: true,
          requiredForCandidate: true,
          status:
            authoritySourceVerified === true
              ? "verified"
              : "blocked_unverified_authority_source",
          verified: authoritySourceVerified,
        }
      : {
          applicable: false,
          requiredForCandidate: false,
          status: "not_applicable_to_serp_only",
          verified: null,
        };

  const authorityLicensingGate: ConditionalAuthorityGateResult =
    requiresAuthority
      ? {
          applicable: true,
          requiredForCandidate: true,
          status:
            authorityLicensingVerified === true
              ? "verified"
              : "blocked_unverified_authority_licensing",
          verified: authorityLicensingVerified,
        }
      : {
          applicable: false,
          requiredForCandidate: false,
          status: "not_applicable_to_serp_only",
          verified: null,
        };

  const allUniversalSatisfied = MANDATORY_UNIVERSAL_GATE_KEYS.every(
    (gateKey) => mandatoryUniversalGates[gateKey],
  );
  const allApplicableTechnicalGatesSatisfied =
    allUniversalSatisfied &&
    (!requiresAuthority ||
      (authoritySourceVerified === true &&
        authorityLicensingVerified === true));

  return {
    adrId: CANDIDATE_ACTIVATION_GATE_ADR_ID,
    adrStatus: "approved_enforced",
    contractVersion: CANDIDATE_ACTIVATION_GATE_CONTRACT_VERSION,
    candidateId: input.candidateId,
    authorityMode: input.authorityMode,
    selectedScoringBranch,
    oprIndependenceIsNotProofOfAccuracy: true,
    humanAgreementAloneInsufficient: true,
    engineCState: MARKET_LEVEL_KD_ENGINE_C_PIN,
    mandatoryUniversalGates,
    independentUrlAuthoritySourceGate,
    authorityLicensingGate,
    allApplicableTechnicalGatesSatisfied,
    blockers,
  };
}

/** Backward-compatible alias for callers written before ADR-NKD-001 approval. */
export const evaluateProposedCandidateActivationGates =
  evaluateCandidateActivationGates;
