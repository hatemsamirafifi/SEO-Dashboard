import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { normalizeRawSerpItemsForCompetition } from "./competition-engine";
import { resolveDirectProviderKd } from "./direct-kd-resolver";
import { assembleSeparatedKdEngines } from "./kd-engines";
import {
  AUTHORITY_LICENSING_GATE_BLOCKER,
  AUTHORITY_SOURCE_GATE_BLOCKER,
  CANDIDATE_ACTIVATION_GATE_ADR_ID,
  CANDIDATE_ACTIVATION_GATE_CONTRACT_VERSION,
  CANDIDATE_AUTHORITY_REQUIREMENTS,
  CandidateActivationGateError,
  ENGINE_C_PRODUCTION_ACTIVATION_PIN_BLOCKER,
  candidateActivationGateInputSchema,
  evaluateCandidateActivationGates,
  evaluateProposedCandidateActivationGates,
  type CandidateActivationGateInput,
} from "./market-level-activation-gates";
import { marketReviewAdjudicationSchema } from "./market-level-human-review-tooling";

const PINNED_ENGINE_C_STATE = {
  status: "inactive_blocked",
  activationAllowed: false,
  numericKd: null,
  isValidatedKd: false,
} as const;

const ALL_GATES_TRUE = {
  evidenceProvenanceAndSufficiencyVerified: true,
  providerLicensingAndDerivedRightsVerified: true,
  independentMarketValidationPassed: true,
  externalCriterionValidityPassed: true,
  ownerActivationAndCalibrationSignoffRecorded: true,
};

function serpOnlyInput(
  overrides: Partial<CandidateActivationGateInput> = {},
): CandidateActivationGateInput {
  return {
    candidateId: "native_serp_competition_v1",
    authorityMode: "serp_only",
    ...ALL_GATES_TRUE,
    ...overrides,
  };
}

function authorityEnhancedInput(
  candidateId: string,
  overrides: Partial<CandidateActivationGateInput> = {},
): CandidateActivationGateInput {
  const requiredMode =
    CANDIDATE_AUTHORITY_REQUIREMENTS[candidateId]?.requiredAuthorityMode ??
    "url_authority_enhanced";
  return {
    candidateId,
    authorityMode: requiredMode,
    ...ALL_GATES_TRUE,
    independentUrlAuthoritySourceVerified: true,
    authorityDataLicensingVerified: true,
    ...overrides,
  };
}

describe("Approved ADR-NKD-001 candidate-specific Engine C activation gates", () => {
  it("reports the approved and enforced ADR-NKD-001 contract and registry", () => {
    expect(CANDIDATE_ACTIVATION_GATE_ADR_ID).toBe("ADR-NKD-001");
    expect(CANDIDATE_ACTIVATION_GATE_CONTRACT_VERSION).toBe(
      "adr_nkd_001_approved_v1",
    );
    expect(evaluateProposedCandidateActivationGates).toBe(
      evaluateCandidateActivationGates,
    );
    expect(CANDIDATE_AUTHORITY_REQUIREMENTS).toEqual({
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
    });
  });

  describe("native_serp_competition_v1 (serp_only)", () => {
    it.each([
      [
        "evidenceProvenanceAndSufficiencyVerified",
        "evidence_provenance_and_sufficiency_unverified",
      ],
      [
        "providerLicensingAndDerivedRightsVerified",
        "provider_licensing_and_derived_rights_unverified",
      ],
      [
        "independentMarketValidationPassed",
        "independent_market_validation_not_passed",
      ],
      [
        "externalCriterionValidityPassed",
        "external_criterion_validity_not_passed",
      ],
      [
        "ownerActivationAndCalibrationSignoffRecorded",
        "owner_activation_and_calibration_signoff_missing",
      ],
    ] as const)(
      "blocks when universal gate %s is false",
      (gateKey, blocker) => {
        const result = evaluateCandidateActivationGates(
          serpOnlyInput({ [gateKey]: false }),
        );

        expect(result.allApplicableTechnicalGatesSatisfied).toBe(false);
        expect(result.selectedScoringBranch).toBe("serp_only_opr_independent");
        expect(result.engineCState).toEqual(PINNED_ENGINE_C_STATE);
        expect(result.mandatoryUniversalGates).toEqual({
          ...ALL_GATES_TRUE,
          [gateKey]: false,
        });
        expect(result.blockers).toEqual(
          expect.arrayContaining([
            blocker,
            ENGINE_C_PRODUCTION_ACTIVATION_PIN_BLOCKER,
          ]),
        );
      },
    );

    it("explicitly marks authority source and licensing gates not applicable (null, never true or false)", () => {
      const result = evaluateCandidateActivationGates(
        serpOnlyInput({
          independentUrlAuthoritySourceVerified: true,
          authorityDataLicensingVerified: true,
          independentMarketValidationPassed: false,
          externalCriterionValidityPassed: false,
        }),
      );

      expect(result.allApplicableTechnicalGatesSatisfied).toBe(false);
      expect(result.engineCState).toEqual(PINNED_ENGINE_C_STATE);
      expect(result.oprIndependenceIsNotProofOfAccuracy).toBe(true);
      expect(result.humanAgreementAloneInsufficient).toBe(true);
      expect(result.independentUrlAuthoritySourceGate).toEqual({
        applicable: false,
        requiredForCandidate: false,
        status: "not_applicable_to_serp_only",
        verified: null,
      });
      expect(result.authorityLicensingGate).toEqual({
        applicable: false,
        requiredForCandidate: false,
        status: "not_applicable_to_serp_only",
        verified: null,
      });
    });

    it("keeps Engine C unconditionally pinned inactive even when all five universal gates are true", () => {
      const result = evaluateCandidateActivationGates(serpOnlyInput());

      expect(result.allApplicableTechnicalGatesSatisfied).toBe(true);
      expect(result.adrId).toBe("ADR-NKD-001");
      expect(result.adrStatus).toBe("approved_enforced");
      expect(result.selectedScoringBranch).toBe("serp_only_opr_independent");
      expect(result.engineCState).toEqual(PINNED_ENGINE_C_STATE);
      expect(result.blockers).toEqual([
        ENGINE_C_PRODUCTION_ACTIVATION_PIN_BLOCKER,
      ]);
    });
  });

  describe("authority-enhanced candidates", () => {
    const KNOWN_AUTHORITY_ENHANCED_CANDIDATES = [
      "opr_enhanced_competition_v1",
      "native_opr_enhanced_v2",
      "seranking_url_authority_v1",
    ] as const;

    it.each(KNOWN_AUTHORITY_ENHANCED_CANDIDATES)(
      "rejects %s claiming authorityMode serp_only",
      (candidateId) => {
        expect(() =>
          evaluateCandidateActivationGates(
            authorityEnhancedInput(candidateId, {
              authorityMode: "serp_only",
            }),
          ),
        ).toThrow(CandidateActivationGateError);
        expect(() =>
          evaluateCandidateActivationGates(
            authorityEnhancedInput(candidateId, {
              authorityMode: "serp_only",
            }),
          ),
        ).toThrow(/cannot claim "serp_only"/i);
      },
    );

    it("rejects cross-authority mode spoofing and canonical casing spoofing", () => {
      expect(() =>
        evaluateCandidateActivationGates({
          candidateId: "seranking_url_authority_v1",
          authorityMode: "opr_enhanced_authorized",
          ...ALL_GATES_TRUE,
          independentUrlAuthoritySourceVerified: true,
          authorityDataLicensingVerified: true,
        }),
      ).toThrow(/requires authorityMode "url_authority_enhanced"/i);

      expect(() =>
        evaluateCandidateActivationGates({
          candidateId: "OPR_Enhanced_Competition_V1",
          authorityMode: "opr_enhanced_authorized",
          ...ALL_GATES_TRUE,
          independentUrlAuthoritySourceVerified: true,
          authorityDataLicensingVerified: true,
        }),
      ).toThrow(/must use canonical registered identifier/i);

      expect(() =>
        evaluateCandidateActivationGates({
          candidateId: "Native_Serp_Competition_V1",
          authorityMode: "serp_only",
          ...ALL_GATES_TRUE,
        }),
      ).toThrow(/must use canonical registered identifier/i);
    });

    it("rejects unauthorized scoring-branch selection", () => {
      expect(() =>
        evaluateCandidateActivationGates(
          serpOnlyInput({
            requestedScoringBranch: "authority_enhanced_branch",
          }),
        ),
      ).toThrow(/cannot enter scoring branch "authority_enhanced_branch"/i);

      expect(() =>
        evaluateCandidateActivationGates(
          authorityEnhancedInput("opr_enhanced_competition_v1", {
            requestedScoringBranch: "serp_only_opr_independent",
          }),
        ),
      ).toThrow(/cannot enter scoring branch "serp_only_opr_independent"/i);

      const allowed = evaluateCandidateActivationGates(
        serpOnlyInput({
          requestedScoringBranch: "serp_only_opr_independent",
        }),
      );
      expect(allowed.selectedScoringBranch).toBe("serp_only_opr_independent");
    });

    it.each([
      "opr_enhanced_competition_v1",
      "native_opr_enhanced_v2",
      "seranking_url_authority_v1",
      "experimental_url_authority_v3",
    ] as const)(
      "rejects %s bypassing authority verification or spoofing serp_only",
      (candidateId) => {
        expect(() =>
          evaluateCandidateActivationGates(
            authorityEnhancedInput(candidateId, {
              bypassAuthorityVerification: true,
            }),
          ),
        ).toThrow("Authority verification bypass is prohibited.");

        expect(() =>
          evaluateCandidateActivationGates(
            authorityEnhancedInput(candidateId, {
              authorityMode: "serp_only",
            }),
          ),
        ).toThrow(CandidateActivationGateError);
      },
    );

    it("rejects unrecognized authority-like candidate IDs claiming serp_only", () => {
      for (const id of [
        "my_custom_seranking_blend_v9",
        "custom_backlink_score_v1",
        "page_rank_proxy_v1",
        "domain_rating_blend_v1",
      ]) {
        expect(() =>
          evaluateCandidateActivationGates({
            candidateId: id,
            authorityMode: "serp_only",
            ...ALL_GATES_TRUE,
          }),
        ).toThrow(/requires an authority-enhanced mode/i);
      }
    });

    it("rejects a registered serp_only candidate claiming an authority-enhanced mode", () => {
      expect(() =>
        evaluateCandidateActivationGates(
          serpOnlyInput({
            authorityMode: "opr_enhanced_authorized",
            independentUrlAuthoritySourceVerified: true,
            authorityDataLicensingVerified: true,
          }),
        ),
      ).toThrow(/requires authorityMode "serp_only"/i);
    });

    it.each([
      "opr_enhanced_competition_v1",
      "native_opr_enhanced_v2",
      "seranking_url_authority_v1",
      "experimental_url_authority_v3",
    ] as const)(
      "blocks %s when either authority source or authority licensing is unverified",
      (candidateId) => {
        const missingSource = evaluateCandidateActivationGates(
          authorityEnhancedInput(candidateId, {
            independentUrlAuthoritySourceVerified: false,
            authorityDataLicensingVerified: true,
          }),
        );
        expect(missingSource.allApplicableTechnicalGatesSatisfied).toBe(false);
        expect(missingSource.independentUrlAuthoritySourceGate).toEqual({
          applicable: true,
          requiredForCandidate: true,
          status: "blocked_unverified_authority_source",
          verified: false,
        });
        expect(missingSource.blockers).toContain(AUTHORITY_SOURCE_GATE_BLOCKER);
        expect(missingSource.blockers).not.toContain(
          AUTHORITY_LICENSING_GATE_BLOCKER,
        );

        const missingLicensing = evaluateCandidateActivationGates(
          authorityEnhancedInput(candidateId, {
            independentUrlAuthoritySourceVerified: true,
            authorityDataLicensingVerified: undefined,
          }),
        );
        expect(missingLicensing.allApplicableTechnicalGatesSatisfied).toBe(
          false,
        );
        expect(missingLicensing.authorityLicensingGate).toEqual({
          applicable: true,
          requiredForCandidate: true,
          status: "blocked_unverified_authority_licensing",
          verified: false,
        });
        expect(missingLicensing.blockers).toContain(
          AUTHORITY_LICENSING_GATE_BLOCKER,
        );
        expect(missingLicensing.blockers).not.toContain(
          AUTHORITY_SOURCE_GATE_BLOCKER,
        );
      },
    );

    it("keeps Engine C pinned inactive even when all authority and universal gates are true", () => {
      const result = evaluateCandidateActivationGates(
        authorityEnhancedInput("opr_enhanced_competition_v1"),
      );

      expect(result.allApplicableTechnicalGatesSatisfied).toBe(true);
      expect(result.selectedScoringBranch).toBe("authority_enhanced_branch");
      expect(result.engineCState).toEqual(PINNED_ENGINE_C_STATE);
      expect(result.independentUrlAuthoritySourceGate).toEqual({
        applicable: true,
        requiredForCandidate: true,
        status: "verified",
        verified: true,
      });
      expect(result.authorityLicensingGate).toEqual({
        applicable: true,
        requiredForCandidate: true,
        status: "verified",
        verified: true,
      });
      expect(result.blockers).toEqual([
        ENGINE_C_PRODUCTION_ACTIVATION_PIN_BLOCKER,
      ]);
    });
  });

  it("rejects unknown fields through the strict schema", () => {
    const base = serpOnlyInput();
    for (const extraField of [
      "experimentalScore",
      "oprScore",
      "numericKd",
      "authorityScore",
    ]) {
      expect(
        candidateActivationGateInputSchema.safeParse({
          ...base,
          [extraField]: 42,
        }).success,
      ).toBe(false);
    }

    const withExtraField: Record<string, unknown> = {
      ...base,
      unknownField: true,
    };
    expect(() =>
      evaluateCandidateActivationGates(
        withExtraField as unknown as CandidateActivationGateInput,
      ),
    ).toThrowError(ZodError);
  });

  it("enforces ADR-NKD-001 inside assembleSeparatedKdEngines while keeping Engine C pinned", () => {
    const cachedSerp = normalizeRawSerpItemsForCompetition({
      keyword: "عشب صناعي",
      providerHint: "serper",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      fetchedAt: "2026-12-01T10:00:00Z",
      items: [
        {
          rank: 1,
          type: "organic",
          title: "أفضل عشب صناعي",
          url: "https://turf-eg.example/products/artificial-grass",
          domain: "turf-eg.example",
        },
        {
          rank: 2,
          type: "organic",
          title: "أسعار العشب الصناعي",
          url: "https://garden-eg.example/prices",
          domain: "garden-eg.example",
        },
      ],
    });
    const resolution = resolveDirectProviderKd({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      cachedSerp,
      now: new Date("2026-12-01T12:00:00Z"),
    });

    const engines = assembleSeparatedKdEngines(resolution);

    expect(engines.engineC.status).toBe("inactive_blocked");
    expect(engines.engineC.activationAllowed).toBe(false);
    expect(engines.engineC.numericKd).toBeNull();
    expect(engines.engineC.isValidatedKd).toBe(false);
    expect(
      engines.engineC.requiredGates.independentUrlAuthoritySourceVerified,
    ).toBeNull();
    expect(
      engines.engineC.requiredGates.authorityDataLicensingVerified,
    ).toBeNull();
    expect(
      engines.engineC.requiredGates.dataUseAndDerivedModelRightsVerified,
    ).toBe(false);
    expect(engines.engineC.requiredGates.independentValidationPassed).toBe(
      false,
    );
    expect(engines.engineC.requiredGates.externalCriterionValidityPassed).toBe(
      false,
    );
    expect(
      engines.engineC.requiredGates
        .ownerActivationAndCalibrationSignoffRecorded,
    ).toBe(false);
    expect(engines.engineC.candidateActivationGate.adrId).toBe("ADR-NKD-001");
    expect(engines.engineC.candidateActivationGate.adrStatus).toBe(
      "approved_enforced",
    );
  });
});

describe("Market review adjudication blinding strictness", () => {
  const validAdjudication = {
    adjudicatorId: "adjudicator-1",
    humanOnlyAttestation: true,
    noAiAssistanceAttestation: true,
    blindedToModelAndProviderScores: true,
    decisions: [{ anonymousCaseId: "case-1", finalOrdinal: 3 }],
  };

  it("accepts a fully blinded human-only adjudication", () => {
    expect(
      marketReviewAdjudicationSchema.safeParse(validAdjudication).success,
    ).toBe(true);
  });

  it.each(["experimentalScore", "score", "numericKd", "oprScore"] as const)(
    "rejects the extra model-score key %s at the adjudication root",
    (scoreKey) => {
      expect(
        marketReviewAdjudicationSchema.safeParse({
          ...validAdjudication,
          [scoreKey]: 73,
        }).success,
      ).toBe(false);
    },
  );

  it.each(["experimentalScore", "score", "numericKd", "oprScore"] as const)(
    "rejects the extra model-score key %s inside an adjudication decision",
    (scoreKey) => {
      expect(
        marketReviewAdjudicationSchema.safeParse({
          ...validAdjudication,
          decisions: [
            {
              anonymousCaseId: "case-1",
              finalOrdinal: 3,
              [scoreKey]: 73,
            },
          ],
        }).success,
      ).toBe(false);
    },
  );

  it("rejects blinding and human-only attestation opt-outs", () => {
    expect(
      marketReviewAdjudicationSchema.safeParse({
        ...validAdjudication,
        blindedToModelAndProviderScores: false,
      }).success,
    ).toBe(false);
    expect(
      marketReviewAdjudicationSchema.safeParse({
        ...validAdjudication,
        humanOnlyAttestation: false,
      }).success,
    ).toBe(false);
    expect(
      marketReviewAdjudicationSchema.safeParse({
        ...validAdjudication,
        noAiAssistanceAttestation: false,
      }).success,
    ).toBe(false);
  });
});
