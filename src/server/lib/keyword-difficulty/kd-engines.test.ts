import { describe, expect, it } from "vitest";
import { MangoolsClient } from "@/server/lib/mangools/client";
import { VERIFIED_EGYPT_DESKTOP_FIXTURE } from "@/server/lib/mangools/fixtures/mangools-serp-fixture";
import {
  assembleSeparatedKdEngines,
  ENGINE_C_PIPELINE_STAGES,
  normalizeRawSerpItemsForCompetition,
  resolveDirectProviderKd,
} from "./index";

describe("Three-Engine KD Separation Contract", () => {
  const fixedNow = new Date("2026-12-01T12:00:00Z");

  it("separates Engine A (Direct Provider), Engine B (Cache-Only Competition), and blocked Engine C when Mangools direct KD is present", () => {
    const client = new MangoolsClient({ apiKey: "test-key" });
    const parsed = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );
    const resolution = resolveDirectProviderKd({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      mangoolsResult: parsed,
      now: fixedNow,
    });

    const engines = assembleSeparatedKdEngines(resolution);

    expect(engines.engineA.engine).toBe("engine_a_direct_provider_kd");
    expect(engines.engineA.status).toBe("available");
    expect(engines.engineA.keywordDifficulty).toBe(18);
    expect(engines.engineA.provider).toBe("mangools");

    expect(engines.engineB.engine).toBe(
      "engine_b_serp_competition_intelligence",
    );
    expect(engines.engineB.status).toBe("available");
    expect(engines.engineB.cacheOnly).toBe(true);
    expect(engines.engineB.numericKdGenerated).toBe(false);
    expect(engines.engineB.assessment?.organicResultCount).toBe(10);

    expect(engines.engineC.engine).toBe("engine_c_independent_openseo_kd");
    expect(engines.engineC.status).toBe("inactive_blocked");
    expect(engines.engineC.activationAllowed).toBe(false);
    expect(engines.engineC.numericKd).toBeNull();
    expect(engines.engineC.isValidatedKd).toBe(false);
    expect(engines.engineC.mangoolsTrainingProhibited).toBe(true);
    expect(engines.engineC.pipelineStages).toEqual(ENGINE_C_PIPELINE_STAGES);
    expect(engines.engineC.requiredGates).toEqual({
      independentUrlAuthoritySourceVerified: null,
      authorityDataLicensingVerified: null,
      evidenceProvenanceAndSufficiencyVerified: false,
      dataUseAndDerivedModelRightsVerified: false,
      independentValidationPassed: false,
      externalCriterionValidityPassed: false,
      ownerActivationAndCalibrationSignoffRecorded: false,
    });
    expect(engines.engineC.candidateActivationGate.adrId).toBe("ADR-NKD-001");
    expect(engines.engineC.candidateActivationGate.adrStatus).toBe(
      "approved_enforced",
    );
    expect(
      engines.engineC.candidateActivationGate.independentUrlAuthoritySourceGate,
    ).toEqual({
      applicable: false,
      requiredForCandidate: false,
      status: "not_applicable_to_serp_only",
      verified: null,
    });
    expect(engines.engineC.blockers.length).toBeGreaterThan(0);
    expect(engines.engineC.licensingGate).toEqual({
      provider: "seranking",
      writtenConfirmationReceived: false,
      approvedCachingPeriodSeconds: null,
      permittedDerivedAnalysisScope: null,
      technicalTtlIsNotLicensingAuthorization: true,
      status: "blocked_pending_written_confirmation",
    });
  });

  it("keeps Engine A unavailable, Engine B active (numericKdGenerated: false), and Engine C blocked on cached Serper SERPs", () => {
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
      now: fixedNow,
    });

    const engines = assembleSeparatedKdEngines(resolution);

    expect(engines.engineA.status).toBe("unavailable");
    expect(engines.engineA.keywordDifficulty).toBeNull();
    expect(engines.engineA.provider).toBeNull();

    expect(engines.engineB.status).toBe("available");
    expect(engines.engineB.numericKdGenerated).toBe(false);
    expect(engines.engineB.assessment?.provider).toBe("serper");

    expect(engines.engineC.status).toBe("inactive_blocked");
    expect(engines.engineC.activationAllowed).toBe(false);
    expect(engines.engineC.numericKd).toBeNull();
    expect(engines.engineC.licensingGate.provider).toBe("seranking");
    expect(engines.engineC.licensingGate.writtenConfirmationReceived).toBe(
      false,
    );
    expect(engines.engineC.licensingGate.status).toBe(
      "blocked_pending_written_confirmation",
    );
  });

  it("keeps all three engines cleanly separated when no cached data is available", () => {
    const resolution = resolveDirectProviderKd({
      keyword: "كلمة غير موجودة",
      locationCode: 2682,
      languageCode: "ar",
      device: "desktop",
      now: fixedNow,
    });

    const engines = assembleSeparatedKdEngines(resolution);

    expect(engines.engineA.status).toBe("unavailable");
    expect(engines.engineA.keywordDifficulty).toBeNull();
    expect(engines.engineB.status).toBe("unavailable");
    expect(engines.engineB.assessment).toBeNull();
    expect(engines.engineC.status).toBe("inactive_blocked");
    expect(engines.engineC.numericKd).toBeNull();
    expect(engines.engineC.activationAllowed).toBe(false);
    expect(
      engines.engineC.licensingGate.approvedCachingPeriodSeconds,
    ).toBeNull();
    expect(
      engines.engineC.licensingGate.permittedDerivedAnalysisScope,
    ).toBeNull();
    expect(
      engines.engineC.licensingGate.technicalTtlIsNotLicensingAuthorization,
    ).toBe(true);
  });

  it("enforces mandatory authority source and licensing gates for authority-enhanced candidates and rejects spoofing", () => {
    const resolution = resolveDirectProviderKd({
      keyword: "كلمة اختبار",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      now: fixedNow,
    });

    const serankingEngines = assembleSeparatedKdEngines(resolution, {
      candidateId: "seranking_url_authority_v1",
      authorityMode: "url_authority_enhanced",
    });
    expect(serankingEngines.engineC.status).toBe("inactive_blocked");
    expect(serankingEngines.engineC.activationAllowed).toBe(false);
    expect(serankingEngines.engineC.numericKd).toBeNull();
    expect(serankingEngines.engineC.isValidatedKd).toBe(false);
    expect(
      serankingEngines.engineC.requiredGates
        .independentUrlAuthoritySourceVerified,
    ).toBe(false);
    expect(
      serankingEngines.engineC.requiredGates.authorityDataLicensingVerified,
    ).toBe(false);
    expect(serankingEngines.engineC.blockers).toEqual(
      expect.arrayContaining([
        "independent_url_authority_source_unverified",
        "authority_data_licensing_unverified",
        "engine_c_production_activation_hard_pinned_inactive",
      ]),
    );

    const oprEngines = assembleSeparatedKdEngines(resolution, {
      candidateId: "opr_enhanced_competition_v1",
      authorityMode: "opr_enhanced_authorized",
    });
    expect(
      oprEngines.engineC.requiredGates.independentUrlAuthoritySourceVerified,
    ).toBe(false);
    expect(
      oprEngines.engineC.requiredGates.authorityDataLicensingVerified,
    ).toBe(false);

    expect(() =>
      assembleSeparatedKdEngines(resolution, {
        candidateId: "opr_enhanced_competition_v1",
        authorityMode: "serp_only",
      }),
    ).toThrow(/cannot claim "serp_only"/i);
    expect(() =>
      assembleSeparatedKdEngines(resolution, {
        candidateId: "native_serp_competition_v1",
        authorityMode: "opr_enhanced_authorized",
      }),
    ).toThrow(/requires authorityMode "serp_only"/i);
  });
});
