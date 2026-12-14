import { beforeEach, describe, expect, it, vi } from "vitest";

const { getOrgMock, getProjMock, upsertOrgMock, upsertProjMock } = vi.hoisted(
  () => ({
    getOrgMock: vi.fn(),
    getProjMock: vi.fn(),
    upsertOrgMock: vi.fn(),
    upsertProjMock: vi.fn(),
  }),
);

vi.mock(
  "@/server/features/settings/repositories/SeoProviderSettingsRepository",
  () => ({
    SeoProviderSettingsRepository: {
      getOrganizationProviderSettingsRow: getOrgMock,
      getProjectProviderSettingsRow: getProjMock,
      upsertOrganizationProviderSettingsRow: upsertOrgMock,
      upsertProjectProviderSettingsRow: upsertProjMock,
    },
  }),
);

import {
  getKeywordDifficultySettingsView,
  saveKeywordDifficultySettings,
} from "./KeywordDifficultySettingsService";

describe("KeywordDifficultySettingsService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getOrgMock.mockResolvedValue(null);
    getProjMock.mockResolvedValue(null);
    upsertOrgMock.mockResolvedValue(undefined);
    upsertProjMock.mockResolvedValue(undefined);
  });

  it("returns locked Engine C inactive_blocked, 628 conservative billing block, and OpenSEO policy defaults", async () => {
    const view = await getKeywordDifficultySettingsView({
      organizationId: "org-1",
    });

    expect(view.source).toBe("default");
    expect(view.engineCStatus).toBe("inactive_blocked");
    expect(view.activationAllowed).toBe(false);
    expect(view.writtenConfirmationReceived).toBe(false);
    expect(view.contract.independentKdDisabled).toBe(true);
    expect(view.contract.automaticRefreshDisabled).toBe(true);
    expect(view.contract.explicitPaidConfirmationRequired).toBe(true);
    expect(view.contract.retentionPolicy.policySource).toBe(
      "openseo_engineering_policy",
    );
    expect(view.billingExposureSummary.protectiveBlockActive).toBe(true);
    expect(view.billingExposureSummary.combinedConservativeExposure).toBe(628);
    expect(view.validationPlan.dryRunOnly).toBe(true);
    expect(view.validationPlan.stageA.keywordRange).toEqual({
      min: 20,
      max: 30,
    });
    expect(view.validationPlan.stageB.keywordRange).toEqual({
      min: 300,
      max: 300,
    });
    expect(
      view.validationPlan.stageA.executionRateLimitPolicy
        .trialAccountRpsAllowed,
    ).toBe(1);
    expect(view.noteActiveProviderBudgetsUntouched).toBe(true);
  });

  it("persists safe KD preferences under provider=keyword_difficulty without ever enabling Engine C", async () => {
    getOrgMock.mockResolvedValueOnce(null).mockResolvedValueOnce({
      credentialsCiphertext: JSON.stringify({
        preferredKdSource: "cache_only_competition",
        retentionTier: "7d",
        monthlyCreditBudget: 1500,
        maxUrlsPerOperation: 50,
        maxKeywordsPerOperation: 100,
      }),
    });

    const saved = await saveKeywordDifficultySettings({
      organizationId: "org-1",
      patch: {
        preferredKdSource: "cache_only_competition",
        retentionTier: "7d",
        monthlyCreditBudget: 1500,
        maxUrlsPerOperation: 50,
        maxKeywordsPerOperation: 100,
      },
    });

    expect(upsertOrgMock).toHaveBeenCalledWith(
      "org-1",
      "keyword_difficulty",
      expect.objectContaining({
        enabled: true,
        maxRetries: 0,
      }),
    );
    expect(saved.contract.preferredKdSource).toBe("cache_only_competition");
    expect(saved.contract.retentionPolicy.tier).toBe("7d");
    expect(saved.contract.retentionPolicy.clampedToSubscriptionExpiry).toBe(
      true,
    );
    expect(saved.contract.retentionPolicy.allowPostExpirationServing).toBe(
      false,
    );
    expect(saved.contract.independentKdDisabled).toBe(true);
    expect(saved.engineCStatus).toBe("inactive_blocked");
  });
});
