import { describe, expect, it } from "vitest";
import {
  buildKeywordResearchAuthorityPreview,
  buildSamReadOnlyKdEvidenceContract,
  createDisabledKdSettingsContract,
  type DisabledKdSettingsContractOverrides,
} from "./phase-5a-integration-contracts";

describe("Phase 5A Task 4 — future integration contracts (preview / read-only / disabled)", () => {
  it("1. builds the keyword research authority preview with exact credit math and pinned execution guards", () => {
    const preview = buildKeywordResearchAuthorityPreview({
      currentProviderKd: {
        available: true,
        numericKd: 47,
        providerLabel: "SE Ranking direct KD",
      },
      serpAvailability: {
        serpSnapshotAvailable: true,
        cacheOnlyEvidence: true,
      },
      uniqueCompetitorUrls: 120,
      evidenceCoverage: {
        uniqueUrlsEligible: 100,
        completeHitCount: 40,
        partialHitCount: 20,
      },
      missingEvidence: {
        missingUrlCount: 25,
        authorityOnlyUrlCount: 15,
        refdomainsOnlyUrlCount: 5,
        expiredOrInvalidCount: 5,
      },
      refreshRequests: { authorityRequests: 31, refdomainsRequests: 46 },
      licensing: { allowed: true, reason: null },
      billing: {
        allowed: false,
        protectiveBlockActive: true,
        committedLocalSpend: 528,
      },
    });

    expect(preview.previewOnly).toBe(true);
    expect(preview.estimatedRefreshCost.authorityCredits).toBe(310);
    expect(preview.estimatedRefreshCost.refdomainsCredits).toBe(92);
    expect(preview.estimatedRefreshCost.estimatedCredits).toBe(402);
    expect(preview.estimatedRefreshCost.baselineCreditsWithoutCache).toBe(
      100 * 12,
    );
    expect(preview.estimatedRefreshCost.avoidedCredits).toBe(1200 - 402);
    expect(preview.estimatedRefreshCost.savingsPercent).toBe(66.5);
    expect(preview.existingEvidenceCoverage.anyCoveragePct).toBe(60);
    expect(preview.requiredEndpointBatches).toEqual({
      authorityBatches: 1,
      refdomainsBatches: 1,
      maxTargetsPerBatch: 100,
    });
    expect(preview.licensingStatus.policySource).toBe(
      "openseo_engineering_policy",
    );
    expect(preview.billingProtectionStatus).toEqual({
      checked: true,
      allowed: false,
      protectiveBlockActive: true,
      committedLocalSpend: 528,
    });
    expect(preview.executionEligibility.liveExecutionRouteExposed).toBe(false);
    expect(preview.executionEligibility.automaticEnrichmentEnabled).toBe(false);
    expect(preview.executionEligibility.executionAllowed).toBe(false);
    expect(preview.userFacingUnavailableReasons).toContain(
      "billing_protective_block_active",
    );
    expect(preview.userFacingUnavailableReasons).toContain(
      "independent_kd_engine_inactive_blocked",
    );
    expect(preview.userFacingUnavailableReasons).not.toContain(
      "direct_provider_kd_unavailable",
    );

    const unavailable = buildKeywordResearchAuthorityPreview({
      currentProviderKd: {
        available: false,
        numericKd: null,
        providerLabel: "SE Ranking direct KD",
      },
      serpAvailability: {
        serpSnapshotAvailable: false,
        cacheOnlyEvidence: false,
      },
      uniqueCompetitorUrls: 0,
      evidenceCoverage: {
        uniqueUrlsEligible: 0,
        completeHitCount: 0,
        partialHitCount: 0,
      },
      missingEvidence: {
        missingUrlCount: 0,
        authorityOnlyUrlCount: 0,
        refdomainsOnlyUrlCount: 0,
        expiredOrInvalidCount: 0,
      },
      refreshRequests: { authorityRequests: 250, refdomainsRequests: 250 },
      licensing: { allowed: false, reason: "subscription_not_active:expired" },
      billing: {
        allowed: true,
        protectiveBlockActive: false,
        committedLocalSpend: 0,
      },
    });
    expect(unavailable.estimatedRefreshCost.estimatedCredits).toBe(
      250 * 10 + 250 * 2,
    );
    expect(unavailable.estimatedRefreshCost.savingsPercent).toBe(0);
    expect(unavailable.requiredEndpointBatches.authorityBatches).toBe(3);
    expect(unavailable.requiredEndpointBatches.refdomainsBatches).toBe(3);
    expect(unavailable.executionEligibility.executionAllowed).toBe(false);
    expect(unavailable.userFacingUnavailableReasons).toContain(
      "direct_provider_kd_unavailable",
    );
    expect(unavailable.userFacingUnavailableReasons).toContain(
      "licensing_blocked:subscription_not_active:expired",
    );
  });

  it("2. builds the read-only SAM KD evidence contract with zero proprietary transmission and Engine C blocked", () => {
    const contract = buildSamReadOnlyKdEvidenceContract({
      directProviderKd: {
        available: true,
        numericKd: 52,
        providerLabel: "SE Ranking direct KD",
      },
      historicalProviderKd: {
        available: true,
        numericKd: 49,
        providerMeasuredAtUtc: "2026-11-01T00:00:00.000Z",
      },
      cacheOnlyCompetitionAvailable: true,
      enrichmentRequests: { authorityRequests: 40, refdomainsRequests: 40 },
    });

    expect(contract.readOnly).toBe(true);
    expect(contract.externalAiProprietaryTransmissionAllowed).toBe(false);
    expect(contract.directProviderKd.numericKd).toBe(52);
    expect(contract.historicalProviderKd.providerMeasuredAtUtc).toBe(
      "2026-11-01T00:00:00.000Z",
    );
    expect(contract.cacheOnlyCompetitionEvidence.numericKdGenerated).toBe(
      false,
    );
    expect(contract.futureIndependentScoringEvidence).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
      writtenConfirmationReceived: false,
    });
    expect(contract.evidenceLimitations.length).toBeGreaterThan(0);
    expect(contract.evidenceLimitations.join(" ")).toContain("moz_pa");
    expect(contract.estimatedEnrichmentCost.estimatedCredits).toBe(
      40 * 10 + 40 * 2,
    );
    expect(
      contract.estimatedEnrichmentCost.explicitPaidConfirmationRequired,
    ).toBe(true);
  });

  it("3. builds the disabled KD settings contract with pinned hard guards and safe overrides only", () => {
    const defaults = createDisabledKdSettingsContract();
    expect(defaults.independentKdDisabled).toBe(true);
    expect(defaults.automaticRefreshDisabled).toBe(true);
    expect(defaults.explicitPaidConfirmationRequired).toBe(true);
    expect(defaults.productionSettingsMutated).toBe(false);
    expect(defaults.retentionPolicy).toEqual({
      tier: "24h",
      ttlSeconds: 86_400,
      policySource: "openseo_engineering_policy",
      clampedToSubscriptionExpiry: true,
      allowPostExpirationServing: false,
    });
    expect(defaults.licensingBlockReasons.length).toBeGreaterThan(0);
    expect(defaults.billingBlockReasons.length).toBeGreaterThan(0);

    const customized = createDisabledKdSettingsContract({
      preferredKdSource: "cache_only_competition",
      maxUrlsPerOperation: 50,
      maxKeywordsPerOperation: 100,
      monthlyCreditBudget: 500,
      retentionTier: "7d",
    });
    expect(customized.preferredKdSource).toBe("cache_only_competition");
    expect(customized.maxUrlsPerOperation).toBe(50);
    expect(customized.monthlyCreditBudget).toBe(500);
    expect(customized.retentionPolicy.ttlSeconds).toBe(604_800);
    expect(customized.independentKdDisabled).toBe(true);
    expect(customized.productionSettingsMutated).toBe(false);

    // Pinned guard flags cannot be overridden: the Zod literal fails closed.
    expect(() =>
      createDisabledKdSettingsContract({
        independentKdDisabled: false,
      } as unknown as DisabledKdSettingsContractOverrides),
    ).toThrow();
    expect(() =>
      createDisabledKdSettingsContract({
        maxUrlsPerOperation: 101,
      } as DisabledKdSettingsContractOverrides),
    ).toThrow();
  });
});
