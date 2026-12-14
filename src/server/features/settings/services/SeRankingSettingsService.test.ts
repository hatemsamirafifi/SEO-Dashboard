import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  orgRow: null as null | {
    provider: string;
    enabled: boolean;
    circuitBreakerEnabled: boolean;
    maxRetries: number;
    priority: number | null;
    credentialsCiphertext: string | null;
    organizationId: string | null;
    projectId: string | null;
    updatedAt: string;
  },
  projectRow: null as null | {
    provider: string;
    enabled: boolean;
    circuitBreakerEnabled: boolean;
    maxRetries: number;
    priority: number | null;
    credentialsCiphertext: string | null;
    organizationId: string | null;
    projectId: string | null;
    updatedAt: string;
  },
  env: new Map<string, string>(),
  fetchResponse: {
    status: 200,
    ok: true,
    data: {
      status: "active",
      units_limit: 100000,
      units_left: 75000,
    },
  },
}));

vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: vi.fn(async (name: string) => state.env.get(name)),
}));

vi.mock(
  "@/server/features/settings/repositories/SeoProviderSettingsRepository",
  () => ({
    SeoProviderSettingsRepository: {
      getOrganizationProviderSettingsRow: vi.fn(
        async (_orgId: string, provider: string) =>
          state.orgRow?.provider === provider ? state.orgRow : null,
      ),
      getProjectProviderSettingsRow: vi.fn(
        async (_projId: string, provider: string) =>
          state.projectRow?.provider === provider ? state.projectRow : null,
      ),
      upsertOrganizationProviderSettingsRow: vi.fn(
        async (
          organizationId: string,
          provider: string,
          input: {
            enabled: boolean;
            circuitBreakerEnabled: boolean;
            maxRetries: number;
            priority: number;
            credentialsCiphertext: string | null;
          },
        ) => {
          state.orgRow = {
            provider,
            organizationId,
            projectId: null,
            updatedAt: new Date().toISOString(),
            ...input,
          };
        },
      ),
      upsertProjectProviderSettingsRow: vi.fn(
        async (
          projectId: string,
          provider: string,
          input: {
            enabled: boolean;
            circuitBreakerEnabled: boolean;
            maxRetries: number;
            priority: number;
            credentialsCiphertext: string | null;
          },
        ) => {
          state.projectRow = {
            provider,
            organizationId: null,
            projectId,
            updatedAt: new Date().toISOString(),
            ...input,
          };
        },
      ),
      deleteOrganizationProviderSettings: vi.fn(async () => {
        state.orgRow = null;
      }),
      deleteProjectProviderSettings: vi.fn(async () => {
        state.projectRow = null;
      }),
    },
  }),
);

vi.mock("@/server/features/settings/serankingCrypto", () => ({
  encryptSeRankingApiKey: vi.fn(async (key: string) => `encrypted:${key}`),
  decryptSeRankingApiKey: vi.fn(async (cipher: string) =>
    cipher.startsWith("encrypted:") ? cipher.slice("encrypted:".length) : null,
  ),
  maskSeRankingApiKey: vi.fn((key?: string | null) =>
    key && key.length > 4
      ? `••••••••••••${key.slice(-4)}`
      : key
        ? "••••••••"
        : null,
  ),
}));

// Mock global fetch for subscription checks
const originalFetch = globalThis.fetch;
beforeEach(() => {
  state.orgRow = null;
  state.projectRow = null;
  state.env.clear();
  state.fetchResponse = {
    status: 200,
    ok: true,
    data: {
      status: "active",
      units_limit: 100000,
      units_left: 75000,
    },
  };
  globalThis.fetch = vi.fn(async () => ({
    status: state.fetchResponse.status,
    ok: state.fetchResponse.ok,
    json: async () => state.fetchResponse.data,
    headers: new Headers({ "content-type": "application/json" }),
  })) as unknown as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

import {
  resolveEffectiveSeRankingConfig,
  getSeRankingSettingsView,
  saveSeRankingSettings,
  removeSeRankingSettings,
  testSeRankingConnection,
} from "./SeRankingSettingsService";

describe("SeRankingSettingsService", () => {
  it("resolves unconfigured state when no settings or env vars exist", async () => {
    const config = await resolveEffectiveSeRankingConfig();
    expect(config.configured).toBe(false);
    expect(config.source).toBe("none");
    expect(config.apiKey).toBeUndefined();
  });

  it("resolves environment credentials when SERANKING_API_KEY is set", async () => {
    state.env.set("SERANKING_API_KEY", "env-api-token-1234");
    const config = await resolveEffectiveSeRankingConfig();
    expect(config.configured).toBe(true);
    expect(config.source).toBe("environment");
    expect(config.apiKey).toBe("env-api-token-1234");
  });

  it("persists and reads organization settings with masked API key", async () => {
    await saveSeRankingSettings({
      organizationId: "org-1",
      patch: {
        apiKey: "org-secret-token-9999",
        enabled: true,
        priority: 1,
      },
    });

    const view = await getSeRankingSettingsView({ organizationId: "org-1" });
    expect(view.configured).toBe(true);
    expect(view.source).toBe("organization");
    expect(view.apiKeyMasked).toBe("••••••••••••9999");
    expect(view.priority).toBe(1);
    expect(view.enabled).toBe(true);
  });

  it("project settings override organization settings", async () => {
    await saveSeRankingSettings({
      organizationId: "org-1",
      patch: {
        apiKey: "org-token-1111",
        enabled: true,
        priority: 1,
      },
    });

    await saveSeRankingSettings({
      organizationId: "org-1",
      projectId: "proj-1",
      patch: {
        apiKey: "proj-token-2222",
        enabled: true,
        priority: 2,
      },
    });

    const config = await resolveEffectiveSeRankingConfig({
      organizationId: "org-1",
      projectId: "proj-1",
    });

    expect(config.source).toBe("project");
    expect(config.apiKey).toBe("proj-token-2222");
    expect(config.priority).toBe(2);

    const view = await getSeRankingSettingsView({
      organizationId: "org-1",
      projectId: "proj-1",
    });
    expect(view.override).not.toBeNull();
    expect(view.override?.apiKeyMasked).toBe("••••••••••••2222");
  });

  it("removes project override and falls back to organization settings", async () => {
    await saveSeRankingSettings({
      organizationId: "org-1",
      patch: {
        apiKey: "org-token-1111",
        enabled: true,
      },
    });

    await saveSeRankingSettings({
      organizationId: "org-1",
      projectId: "proj-1",
      patch: {
        apiKey: "proj-token-2222",
        enabled: false,
      },
    });

    await removeSeRankingSettings({
      organizationId: "org-1",
      projectId: "proj-1",
    });

    const config = await resolveEffectiveSeRankingConfig({
      organizationId: "org-1",
      projectId: "proj-1",
    });
    expect(config.source).toBe("organization");
    expect(config.apiKey).toBe("org-token-1111");
    expect(config.enabled).toBe(true);
  });

  it("tests connection successfully via subscription endpoint", async () => {
    const result = await testSeRankingConnection({
      apiKey: "test-token-1234",
    });

    expect(result.ok).toBe(true);
    expect(result.reason).toBe("CONNECTED");
    expect(result.balance).toBe(75000);
    expect(result.unitsLimit).toBe(100000);
    expect(result.subscriptionStatus).toBe("active");
    // Phase 4B: nominal vs spendable balance + full entitlement evidence.
    expect(result.nominalBalance).toBe(75000);
    expect(result.subscriptionExpiration).toBeNull();
    expect(result.dataApiEntitlement?.subscriptionStatus).toBe("active");
    expect(result.dataApiEntitlement?.effectiveDataApiAccess).toBe(
      "authorized_subscription",
    );
    expect(result.dataApiEntitlement?.canAuthorizeBillableDataApiRequest).toBe(
      true,
    );
  });

  it("tests connection successfully with real upstream nested subscription_info response", async () => {
    state.fetchResponse = {
      status: 200,
      ok: true,
      data: {
        subscription_info: {
          status: "active",
          start_date: "2026-01-18 14:20:02",
          expiration_date: "2026-02-18 14:20:02",
          units_limit: 100000,
          units_left: 100000,
        },
      } as unknown as {
        status: string;
        units_limit: number;
        units_left: number;
      },
    };

    const result = await testSeRankingConnection({
      apiKey: "test-token-real-sub",
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.reason).toBe("CONNECTED");
    expect(result.balance).toBe(100000);
    expect(result.unitsLimit).toBe(100000);
    expect(result.subscriptionStatus).toBe("active");
    expect(result.subscriptionExpiration).toBe("2026-02-18 14:20:02");
    expect(result.dataApiEntitlement?.subscriptionExpirationEvidence).toEqual({
      expiration_date: "2026-02-18 14:20:02",
      expiraton_date: null,
      source: "expiration_date",
      conflict: false,
    });
  });

  it("reports invalid credentials when API returns 401", async () => {
    state.fetchResponse = {
      status: 401,
      ok: false,
      data: { message: "Unauthorized token" } as unknown as {
        status: string;
        units_limit: number;
        units_left: number;
      },
    };

    const result = await testSeRankingConnection({
      apiKey: "invalid-token",
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("INVALID_CREDENTIALS");
  });

  it("reports credits exhausted when subscription balance is 0 or 402", async () => {
    state.fetchResponse = {
      status: 200,
      ok: true,
      data: {
        status: "active",
        units_limit: 100000,
        units_left: 0,
      },
    };

    const result = await testSeRankingConnection({
      apiKey: "token-no-credits",
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("CREDITS_UNAVAILABLE");
  });

  it("fails closed on the LIVE expired-trial snapshot without opening the circuit or touching provider settings", async () => {
    const circuitBreakerModule =
      await import("@/server/features/serp/circuitBreaker");
    const settingsRepo = (
      await import("@/server/features/settings/repositories/SeoProviderSettingsRepository")
    ).SeoProviderSettingsRepository;
    const orgUpsertsBefore = vi.mocked(
      settingsRepo.upsertOrganizationProviderSettingsRow,
    ).mock.calls.length;
    const projUpsertsBefore = vi.mocked(
      settingsRepo.upsertProjectProviderSettingsRow,
    ).mock.calls.length;

    state.fetchResponse = {
      status: 200,
      ok: true,
      data: {
        subscription_info: {
          status: "expired",
          start_date: "2026-11-10 00:59:46",
          expiraton_date: "2026-11-24 00:59:46",
          units_limit: 100000,
          units_left: 85322,
        },
      } as unknown as {
        status: string;
        units_limit: number;
        units_left: number;
      },
    };

    const result = await testSeRankingConnection({
      apiKey: "token-expired-trial-2026-11",
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(200);
    expect(result.reason).toBe("CREDITS_UNAVAILABLE");
    // Nominal 85,322 unused trial credits are reported but NOT spendable.
    expect(result.subscriptionStatus).toBe("expired");
    expect(result.balance).toBe(0);
    expect(result.nominalBalance).toBe(85322);
    expect(result.unitsLimit).toBe(100000);
    // The misspelled upstream field is preserved as expiration evidence.
    expect(result.subscriptionExpiration).toBe("2026-11-24 00:59:46");
    expect(result.dataApiEntitlement?.effectiveDataApiAccess).toBe(
      "blocked_subscription_expired_wallet_unknown",
    );
    expect(result.dataApiEntitlement?.canAuthorizeBillableDataApiRequest).toBe(
      false,
    );
    expect(
      result.dataApiEntitlement?.subscriptionExpirationEvidence,
    ).toMatchObject({
      expiration_date: null,
      expiraton_date: "2026-11-24 00:59:46",
      source: "expiraton_date",
      conflict: false,
    });
    expect(result.dataApiEntitlement?.walletStatus).toBe("unknown");

    // Project API / Rank Tracking stays reportable and untouched; the
    // provider settings are NOT disabled (`enabled` never flipped off), and
    // the circuit breaker is NOT opened for a Data API entitlement failure.
    const circuitView = circuitBreakerModule.getProviderCircuitView({
      provider: "seranking",
      organizationId: null,
      projectId: null,
      credentialFingerprint:
        await circuitBreakerModule.fingerprintProviderCredential("seranking", [
          "token-expired-trial-2026-11",
        ]),
    });
    expect(circuitView.state).not.toBe("open");
    expect(
      vi.mocked(settingsRepo.upsertOrganizationProviderSettingsRow).mock.calls
        .length,
    ).toBe(orgUpsertsBefore);
    expect(
      vi.mocked(settingsRepo.upsertProjectProviderSettingsRow).mock.calls
        .length,
    ).toBe(projUpsertsBefore);
  });

  it("keeps Project API failures completely separate from the Data API entitlement verdict", async () => {
    const originalForThisTest = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/project-management")) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ message: "project api down" }),
          headers: new Headers({ "content-type": "application/json" }),
        } as unknown as Response;
      }
      return {
        status: 200,
        ok: true,
        json: async () => state.fetchResponse.data,
        headers: new Headers({ "content-type": "application/json" }),
      } as unknown as Response;
    }) as unknown as typeof fetch;

    try {
      state.fetchResponse = {
        status: 200,
        ok: true,
        data: {
          subscription_info: {
            status: "active",
            units_limit: 100000,
            units_left: 600,
          },
        } as unknown as {
          status: string;
          units_limit: number;
          units_left: number;
        },
      };

      const result = await testSeRankingConnection({
        apiKey: "token-project-api-down",
      });

      // Data API verdict is unaffected by the Project API failure...
      expect(result.ok).toBe(true);
      expect(result.reason).toBe("CONNECTED");
      expect(result.balance).toBe(600);
      // ...and Project API is honestly reported as not verified.
      expect(result.projectApi?.accessible).toBe(false);
      expect(result.projectApi?.detail).toContain("project api down");

      // Same separation on the fail-closed Data API path.
      state.fetchResponse = {
        status: 200,
        ok: true,
        data: {
          subscription_info: {
            status: "expired",
            expiraton_date: "2026-11-24 00:59:46",
            units_limit: 100000,
            units_left: 800,
          },
        } as unknown as {
          status: string;
          units_limit: number;
          units_left: number;
        },
      };
      const blocked = await testSeRankingConnection({
        apiKey: "token-project-api-down-expired",
      });
      expect(blocked.ok).toBe(false);
      expect(blocked.reason).toBe("CREDITS_UNAVAILABLE");
      expect(blocked.subscriptionStatus).toBe("expired");
      expect(blocked.balance).toBe(0);
      expect(blocked.nominalBalance).toBe(800);
      expect(blocked.subscriptionExpiration).toBe("2026-11-24 00:59:46");
      expect(blocked.projectApi?.accessible).toBe(false);
      expect(blocked.dataApiEntitlement?.effectiveDataApiAccess).toBe(
        "blocked_subscription_expired_wallet_unknown",
      );
    } finally {
      globalThis.fetch = originalForThisTest;
    }
  });

  it("invalidates cached entitlement per rotated credential fingerprint when saving a new API key", async () => {
    const creditsModule = await import("@/server/lib/seranking/credits");
    const invalidateSpy = vi.spyOn(
      creditsModule,
      "invalidateSeRankingAccountEntitlementCache",
    );
    const { getApiKeyFingerprint } =
      await import("@/server/lib/seranking/rateLimiter");

    await saveSeRankingSettings({
      organizationId: "org-rotate",
      patch: { apiKey: "old-expired-key-1111", enabled: true },
    });
    await saveSeRankingSettings({
      organizationId: "org-rotate",
      patch: { apiKey: "new-active-key-2222", enabled: true },
    });

    const oldFp = await getApiKeyFingerprint("old-expired-key-1111");
    const newFp = await getApiKeyFingerprint("new-active-key-2222");
    expect(invalidateSpy).toHaveBeenCalledWith(oldFp);
    expect(invalidateSpy).toHaveBeenCalledWith(newFp);
    invalidateSpy.mockRestore();
  });
});
