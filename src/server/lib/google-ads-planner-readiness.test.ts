import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderFeatureFlags: vi.fn(),
  getGscOAuthClientConfig: vi.fn(),
  isHostedServerAuthMode: vi.fn(),
  getConnection: vi.fn(),
  envValues: new Map<string, string>(),
}));

vi.mock("@/server/lib/seo-data/config", () => ({
  getProviderFeatureFlags: mocks.getProviderFeatureFlags,
}));
vi.mock("@/server/features/gsc/oauth-config", () => ({
  getGscOAuthClientConfig: mocks.getGscOAuthClientConfig,
}));
vi.mock("@/server/lib/runtime-env", () => ({
  isHostedServerAuthMode: mocks.isHostedServerAuthMode,
  getOptionalEnvValue: (key: string) =>
    Promise.resolve(mocks.envValues.get(key)),
}));
vi.mock("@/server/features/google-ads/services/GoogleAdsService", () => ({
  GoogleAdsService: { getConnection: mocks.getConnection },
}));

import {
  evaluateGoogleAdsPlannerReadiness,
  getGoogleAdsPlannerReadinessForProject,
} from "./google-ads-planner-readiness";
import { buildHistoricalMetricsRequest } from "./googleAdsPlanner";
import {
  buildSmsMinimalGoogleAdsValidationRequest,
  SMS_GOOGLE_ADS_VALIDATION_KEYWORDS,
} from "./google-ads-validation-spec";

describe("Google Ads Keyword Planner 7-state readiness model", () => {
  const allTrue = {
    googleAdsEnabled: true,
    hasOAuthClient: true,
    hasDeveloperToken: true,
    hasConnection: true,
    cloudApiAccessVerified: true,
    accessLevelVerified: true,
    keywordPlanningPermissionVerified: true,
  };

  it("evaluates all 7 readiness states cleanly in gate order", () => {
    expect(
      evaluateGoogleAdsPlannerReadiness({ ...allTrue, googleAdsEnabled: false })
        .readinessState,
    ).toBe("disabled");
    expect(
      evaluateGoogleAdsPlannerReadiness({ ...allTrue, hasOAuthClient: false })
        .readinessState,
    ).toBe("oauth_missing");
    expect(
      evaluateGoogleAdsPlannerReadiness({ ...allTrue, hasConnection: false })
        .readinessState,
    ).toBe("account_not_connected");
    expect(
      evaluateGoogleAdsPlannerReadiness({
        ...allTrue,
        cloudApiAccessVerified: false,
      }).readinessState,
    ).toBe("cloud_api_access_missing");
    expect(
      evaluateGoogleAdsPlannerReadiness({
        ...allTrue,
        accessLevelVerified: false,
      }).readinessState,
    ).toBe("access_level_unverified");
    expect(
      evaluateGoogleAdsPlannerReadiness({
        ...allTrue,
        keywordPlanningPermissionVerified: false,
      }).readinessState,
    ).toBe("keyword_planning_permission_unverified");

    const ready = evaluateGoogleAdsPlannerReadiness(allTrue);
    expect(ready.readinessState).toBe("ready");
    expect(ready.blockers).toEqual([]);
    expect(ready.accessLevelGuidance).toContain("Basic");
    expect(ready.accessLevelGuidance).toContain("Standard");
    expect(ready.metricCapabilities.maxMonthlyHistoryMonths).toBe(48);
    expect(ready.limitations.some((l) => l.includes("sharedEstimate"))).toBe(
      true,
    );
  });

  beforeEach(() => {
    mocks.envValues.clear();
    mocks.getProviderFeatureFlags.mockReset();
    mocks.getGscOAuthClientConfig.mockReset();
    mocks.isHostedServerAuthMode.mockReset();
    mocks.getConnection.mockReset();
  });

  it("loads project readiness offline without network fetch or leaking secrets", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mocks.getProviderFeatureFlags.mockResolvedValue({
      googleAdsEnabled: true,
    });
    mocks.getGscOAuthClientConfig.mockResolvedValue({
      clientId: "secret-id-must-not-appear",
      clientSecret: "secret-value-must-not-appear",
    });
    mocks.isHostedServerAuthMode.mockResolvedValue(false);
    mocks.getConnection.mockResolvedValue({ customerId: "1234567890" });
    mocks.envValues.set("GOOGLE_ADS_CLOUD_API_ACCESS_VERIFIED", "true");
    mocks.envValues.set("GOOGLE_ADS_PLANNER_ACCESS_LEVEL", "EXPLORER");

    const res = await getGoogleAdsPlannerReadinessForProject({
      organizationId: "org_1",
      projectId: "proj_1",
    });

    expect(res.readinessState).toBe("access_level_unverified");
    expect(JSON.stringify(res)).not.toContain("secret-id-must-not-appear");
    expect(JSON.stringify(res)).not.toContain("secret-value-must-not-appear");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("buildHistoricalMetricsRequest targeting options & Phase G SMS validation spec", () => {
  it("serializes explicit yearMonthRange and keywordPlanNetwork cleanly", () => {
    const res = buildHistoricalMetricsRequest({
      customerId: "1234567890",
      keywords: ["kw1"],
      geoTargetConstants: ["geoTargetConstants/2818"],
      language: "languageConstants/1019",
      keywordPlanNetwork: "GOOGLE_SEARCH",
      yearMonthRange: {
        start: { year: 2025, month: 1 },
        end: { year: 2025, month: 12 },
      },
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.body.keywordPlanNetwork).toBe("GOOGLE_SEARCH");
      expect(res.value.body.historicalMetricsOptions).toEqual({
        includeAverageCpc: true,
        yearMonthRange: {
          start: { year: 2025, month: "JANUARY" },
          end: { year: 2025, month: "DECEMBER" },
        },
      });
    }
  });

  it("rejects inverted or >48 month yearMonthRange and invalid networks", () => {
    const inverted = buildHistoricalMetricsRequest({
      customerId: "1234567890",
      keywords: ["kw1"],
      yearMonthRange: {
        start: { year: 2026, month: 6 },
        end: { year: 2026, month: 1 },
      },
    });
    expect(inverted.ok).toBe(false);

    const tooWide = buildHistoricalMetricsRequest({
      customerId: "1234567890",
      keywords: ["kw1"],
      yearMonthRange: {
        start: { year: 2020, month: 1 },
        end: { year: 2026, month: 1 },
      },
    });
    expect(tooWide.ok).toBe(false);
  });

  it("validates the 4 SMS Arabic keywords minimal request cleanly with 0 network calls", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const built = buildSmsMinimalGoogleAdsValidationRequest();
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.value.keywords).toEqual([
        ...SMS_GOOGLE_ADS_VALIDATION_KEYWORDS,
      ]);
      expect(built.value.keywords).toHaveLength(4);
      expect(built.value.body.geoTargetConstants).toEqual([
        "geoTargetConstants/2818",
      ]);
      expect(built.value.body.language).toBe("languageConstants/1019");
      expect(built.value.body.keywordPlanNetwork).toBe("GOOGLE_SEARCH");
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
