import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const mockR2 = new Map<string, unknown>();
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  setCached: vi.fn(async (key: string, data: unknown) => {
    mockR2.set(key, data);
  }),
}));

const serperConfigState = {
  provider: "serper" as const,
  enabled: true,
  circuitBreakerEnabled: true,
  maxRetries: 0,
  configured: true,
  apiKey: "test-serper-api-key",
  source: "organization" as const,
  priority: 2,
  featureFlags: {
    googleSearch: true,
    autocompleteDiscovery: false,
    relatedSearchesDiscovery: false,
    peopleAlsoAskDiscovery: false,
  },
  creditSettings: {
    dailyLimit: 2,
    monthlyLimit: 10,
    maxRequestsPerAction: 1,
    cacheTtlSeconds: 86400,
  },
};

vi.mock(
  "@/server/features/settings/services/SerpProviderSettingsService",
  () => ({
    resolveEffectiveSerpProviderConfig: vi.fn(async () => ({
      ...serperConfigState,
      featureFlags: { ...serperConfigState.featureFlags },
      creditSettings: { ...serperConfigState.creditSettings },
    })),
  }),
);

import { resetSerperCreditStateForTests } from "@/server/lib/serper/credits";
import { EGYPT_ARABIC_AUTOCOMPLETE_FIXTURE_1 } from "@/server/lib/serper/fixtures";
import {
  checkSerperDiscoveryStatus,
  runSerperAutocompleteDiscovery,
} from "./serper-discovery";

describe("Serper discovery service", () => {
  beforeEach(() => {
    mockR2.clear();
    resetSerperCreditStateForTests();
    serperConfigState.enabled = true;
    serperConfigState.featureFlags.autocompleteDiscovery = false;
  });

  it("keeps Autocomplete Discovery disabled by default and never makes live calls on status check", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const status = await checkSerperDiscoveryStatus(
        {
          projectId: "proj_1",
          query: "إنشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
        },
        { organizationId: "org_1" },
      );
      expect(status.reason).toBe("DISABLED");
      expect(status.canFetch).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      await expect(
        runSerperAutocompleteDiscovery(
          {
            projectId: "proj_1",
            query: "إنشاء ملاعب صناعية",
            locationCode: 2818,
            languageCode: "ar",
            confirmedByUser: true,
          },
          { organizationId: "org_1" },
        ),
      ).rejects.toThrow(/disabled/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("requires explicit confirmation token, caches result, and never fabricates Volume/CPC/KD", async () => {
    serperConfigState.featureFlags.autocompleteDiscovery = true;
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify(EGYPT_ARABIC_AUTOCOMPLETE_FIXTURE_1), {
        status: 200,
      });
    });

    const preflight = await checkSerperDiscoveryStatus(
      {
        projectId: "proj_1",
        query: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
      },
      { organizationId: "org_1" },
    );
    expect(preflight.reason).toBe("READY");
    expect(preflight.cost).toBe(1);
    expect(preflight.confirmationToken).toBeTruthy();

    const live = await runSerperAutocompleteDiscovery(
      {
        projectId: "proj_1",
        query: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        confirmedByUser: true,
        confirmationToken: preflight.confirmationToken!,
        fetchFn: fetchMock as unknown as typeof fetch,
      },
      { organizationId: "org_1" },
    );
    expect(live.creditsConsumed).toBe(1);
    expect(live.rows).toHaveLength(4);
    for (const row of live.rows) {
      expect(row.searchVolume).toBeNull();
      expect(row.keywordDifficulty).toBeNull();
      expect(row.cpc).toBeNull();
      expect(row.attribution?.[0]?.source).toBe("serper");
    }

    // Re-running hits cache at 0 credits with zero additional fetch calls
    const cachedRun = await runSerperAutocompleteDiscovery(
      {
        projectId: "proj_1",
        query: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        fetchFn: fetchMock as unknown as typeof fetch,
      },
      { organizationId: "org_1" },
    );
    expect(cachedRun.creditsConsumed).toBe(0);
    expect(cachedRun.result.fromCache).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
