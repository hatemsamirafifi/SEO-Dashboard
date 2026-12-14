import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getMangoolsSettingsView,
  removeMangoolsSettings,
  resolveEffectiveMangoolsConfig,
  saveMangoolsSettings,
  testMangoolsConnection,
} from "./MangoolsSettingsService";
import {
  recordMangoolsCacheTelemetry,
  resetMangoolsCacheTelemetryForTests,
} from "@/server/lib/mangools/telemetry";
import { VERIFIED_MANGOOLS_LIMITS_FIXTURE } from "@/server/lib/mangools/fixtures/mangools-serp-fixture";

// In-memory repository mock for organization/project provider settings
const mockSettingsDb = new Map<string, any>();

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async () => null),
  setCached: vi.fn(async () => {}),
}));

vi.mock(
  "@/server/features/settings/repositories/SeoProviderSettingsRepository",
  () => ({
    SeoProviderSettingsRepository: {
      getOrganizationProviderSettingsRow: vi.fn(
        async (orgId: string, provider: string) => {
          return mockSettingsDb.get(`org:${orgId}:${provider}`) ?? null;
        },
      ),
      getProjectProviderSettingsRow: vi.fn(
        async (projId: string, provider: string) => {
          return mockSettingsDb.get(`proj:${projId}:${provider}`) ?? null;
        },
      ),
      upsertOrganizationProviderSettingsRow: vi.fn(
        async (orgId: string, provider: string, update: any) => {
          mockSettingsDb.set(`org:${orgId}:${provider}`, {
            organizationId: orgId,
            projectId: null,
            provider,
            ...update,
          });
        },
      ),
      upsertProjectProviderSettingsRow: vi.fn(
        async (projId: string, provider: string, update: any) => {
          mockSettingsDb.set(`proj:${projId}:${provider}`, {
            organizationId: null,
            projectId: projId,
            provider,
            ...update,
          });
        },
      ),
      deleteOrganizationProviderSettings: vi.fn(
        async (orgId: string, provider: string) => {
          mockSettingsDb.delete(`org:${orgId}:${provider}`);
        },
      ),
      deleteProjectProviderSettings: vi.fn(
        async (projId: string, provider: string) => {
          mockSettingsDb.delete(`proj:${projId}:${provider}`);
        },
      ),
    },
  }),
);

// Mock crypto functions
vi.mock("@/server/features/settings/serpProviderCrypto", () => ({
  encryptSerpApiKey: vi.fn(
    async (provider: string, key: string) => `cipher:${key}`,
  ),
  decryptSerpApiKey: vi.fn(async (provider: string, cipher: string | null) =>
    cipher?.startsWith("cipher:") ? cipher.replace("cipher:", "") : null,
  ),
  maskSerpApiKey: vi.fn((key: string | null | undefined) =>
    key ? `••••••••${key.slice(-4)}` : null,
  ),
}));

vi.mock("@/server/features/serp/circuitBreaker", () => ({
  closeProviderCircuit: vi.fn(),
  fingerprintProviderCredential: vi.fn(async () => "fingerprint_mangools"),
  getProviderCircuitView: vi.fn(() => ({ state: "closed" })),
}));

describe("MangoolsSettingsService", () => {
  const organizationId = "org_mangools_test_01";
  const otherOrgId = "org_mangools_test_02";

  beforeEach(() => {
    mockSettingsDb.clear();
  });

  it("is disabled by default when no configuration exists", async () => {
    const config = await resolveEffectiveMangoolsConfig({ organizationId });
    expect(config.configured).toBe(false);
    expect(config.enabled).toBe(false); // Explicit requirement: Disabled by default!
    expect(config.source).toBe("none");
  });

  it("saves and isolates organization credentials", async () => {
    await saveMangoolsSettings({
      organizationId,
      patch: {
        apiKey: "mangools-secret-token-9999",
        enabled: true,
      },
    });

    const view = await getMangoolsSettingsView({ organizationId });
    expect(view.configured).toBe(true);
    expect(view.enabled).toBe(true);
    expect(view.apiKeyMasked).toBe("••••••••9999");
    expect(view.scope).toBe("organization");

    // Other organization cannot access these credentials
    const otherView = await getMangoolsSettingsView({
      organizationId: otherOrgId,
    });
    expect(otherView.configured).toBe(false);
    expect(otherView.enabled).toBe(false);
    expect(otherView.apiKeyMasked).toBeNull();
  });

  it("removes organization credentials cleanly", async () => {
    await saveMangoolsSettings({
      organizationId,
      patch: { apiKey: "token-to-delete", enabled: true },
    });

    await removeMangoolsSettings({ organizationId });

    const view = await getMangoolsSettingsView({ organizationId });
    expect(view.configured).toBe(false);
    expect(view.enabled).toBe(false);
  });

  it("tests connection: verifies auth via /kwfinder/requests before limits", async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes("/kwfinder/requests")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(VERIFIED_MANGOOLS_LIMITS_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const result = await testMangoolsConnection({
      organizationId,
      apiKey: "valid-mangools-token",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(result.ok).toBe(true);
    expect(result.reason).toBe("CONNECTED");
    expect(result.serpsRemaining).toBe(99);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("tests connection: rejects invalid credentials even when limits returns HTTP 200", async () => {
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes("/kwfinder/requests")) {
        return new Response("Unauthorized", { status: 401 });
      }
      return new Response(JSON.stringify(VERIFIED_MANGOOLS_LIMITS_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const result = await testMangoolsConnection({
      organizationId,
      apiKey: "invalid-token",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("INVALID_CREDENTIALS");
  });

  it("saves and loads independent feature switches, per-pool limits, cache TTL, and forces maxRetries = 0", async () => {
    await saveMangoolsSettings({
      organizationId,
      patch: {
        apiKey: "valid-mangools-token",
        enabled: true,
        maxRetries: 4,
        featureFlags: {
          masterEnabled: true,
          kdCalculation: true,
          serpCompetitors: true,
          linkMinerBacklinks: false,
          siteProfilerDomainOverview: true,
          competitorKeywords: false,
          keywordGap: true,
        },
        creditSettings: {
          dailySpendLimit: 75,
          monthlySpendLimit: 800,
          serpDailyLimit: 20,
          serpMonthlyLimit: 150,
          backlinkRowsDailyLimit: 1000,
          maxBacklinkRowsPerRequest: 60,
          maxCompetitorsKeywordGap: 4,
          cacheTtlSeconds: 172800,
        },
      },
    });

    const view = await getMangoolsSettingsView({ organizationId });
    expect(view.configured).toBe(true);
    expect(view.enabled).toBe(true);
    expect(view.maxRetries).toBe(0);
    expect(view.featureFlags.kdCalculation).toBe(true);
    expect(view.featureFlags.serpCompetitors).toBe(true);
    expect(view.featureFlags.linkMinerBacklinks).toBe(false);
    expect(view.featureFlags.siteProfilerDomainOverview).toBe(true);
    expect(view.featureFlags.competitorKeywords).toBe(false);
    expect(view.featureFlags.keywordGap).toBe(true);

    expect(view.creditSettings.dailySpendLimit).toBe(75);
    expect(view.creditSettings.monthlySpendLimit).toBe(800);
    expect(view.creditSettings.serpDailyLimit).toBe(20);
    expect(view.creditSettings.serpMonthlyLimit).toBe(150);
    expect(view.creditSettings.backlinkRowsDailyLimit).toBe(1000);
    expect(view.creditSettings.maxBacklinkRowsPerRequest).toBe(60);
    expect(view.creditSettings.maxCompetitorsKeywordGap).toBe(4);
    expect(view.creditSettings.cacheTtlSeconds).toBe(172800);
  });

  it("surfaces bounded cache telemetry with reservation-ledger cross-checks", async () => {
    resetMangoolsCacheTelemetryForTests();
    await recordMangoolsCacheTelemetry("org_mangools_test_01", {
      upstreamRequests: 3,
      billableRequests: 3,
      logicalLookups: 11,
      cacheHits: 8,
      avoidedProviderRequests: 8,
      estimatedUnits: 4,
      observedUnits: 3,
      actualQuotaUnits: 3,
    });

    const view = await getMangoolsSettingsView({ organizationId });

    expect(view.cacheTelemetry.upstreamRequests).toBe(3);
    expect(view.cacheTelemetry.billableRequests).toBe(3);
    expect(view.cacheTelemetry.logicalLookups).toBe(11);
    expect(view.cacheTelemetry.cacheHits).toBe(8);
    expect(view.cacheTelemetry.avoidedProviderRequests).toBe(8);
    expect(view.cacheTelemetry.estimatedUnits).toBe(4);
    expect(view.cacheTelemetry.observedUnits).toBe(3);
    expect(view.cacheTelemetry.actualQuotaUnits).toBe(3);
    // Ledger cross-checks aggregate the same day: no billable spend was booked
    // in this fresh test org, so units today stay 0.
    expect(view.cacheTelemetry.ledgerUnitsToday).toBe(0);
    expect(view.cacheTelemetry.dayKey).toBe(
      new Date().toISOString().slice(0, 10),
    );
    expect(view.cacheTelemetry.ledgerBillableEvents).toBeGreaterThanOrEqual(0);
    expect(view.cacheTelemetry.ledgerCacheHitEvents).toBeGreaterThanOrEqual(0);

    resetMangoolsCacheTelemetryForTests();
  });
});
