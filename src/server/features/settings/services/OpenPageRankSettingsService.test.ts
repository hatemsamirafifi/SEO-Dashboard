import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const rows = new Map<
  string,
  {
    provider: string;
    enabled: boolean;
    circuitBreakerEnabled: boolean;
    maxRetries: number;
    priority: number | null;
    credentialsCiphertext: string | null;
    organizationId: string | null;
    projectId: string | null;
    updatedAt: string;
  }
>();

vi.mock(
  "@/server/features/settings/repositories/SeoProviderSettingsRepository",
  () => ({
    SeoProviderSettingsRepository: {
      getOrganizationProviderSettingsRow: vi.fn(
        async (orgId: string, provider: string) =>
          rows.get(`org:${orgId}:${provider}`) ?? null,
      ),
      getProjectProviderSettingsRow: vi.fn(
        async (projectId: string, provider: string) =>
          rows.get(`proj:${projectId}:${provider}`) ?? null,
      ),
      upsertOrganizationProviderSettingsRow: vi.fn(
        async (orgId: string, provider: string, input: any) => {
          rows.set(`org:${orgId}:${provider}`, {
            provider,
            enabled: Boolean(input.enabled),
            circuitBreakerEnabled: Boolean(input.circuitBreakerEnabled),
            maxRetries: input.maxRetries ?? 0,
            priority: input.priority ?? null,
            credentialsCiphertext: input.credentialsCiphertext ?? null,
            organizationId: orgId,
            projectId: null,
            updatedAt: new Date().toISOString(),
          });
        },
      ),
      upsertProjectProviderSettingsRow: vi.fn(
        async (projectId: string, provider: string, input: any) => {
          rows.set(`proj:${projectId}:${provider}`, {
            provider,
            enabled: Boolean(input.enabled),
            circuitBreakerEnabled: Boolean(input.circuitBreakerEnabled),
            maxRetries: input.maxRetries ?? 0,
            priority: input.priority ?? null,
            credentialsCiphertext: input.credentialsCiphertext ?? null,
            organizationId: null,
            projectId,
            updatedAt: new Date().toISOString(),
          });
        },
      ),
      deleteOrganizationProviderSettings: vi.fn(
        async (orgId: string, provider: string) => {
          rows.delete(`org:${orgId}:${provider}`);
        },
      ),
      deleteProjectProviderSettings: vi.fn(
        async (projectId: string, provider: string) => {
          rows.delete(`proj:${projectId}:${provider}`);
        },
      ),
    },
  }),
);

vi.mock("@/server/features/settings/serpProviderCrypto", () => ({
  encryptSerpApiKey: vi.fn(async (_p: string, data: string) => `enc:${data}`),
  decryptSerpApiKey: vi.fn(async (_p: string, cipher: string) =>
    cipher.startsWith("enc:") ? cipher.slice(4) : null,
  ),
  maskSerpApiKey: vi.fn((k: string | null | undefined) =>
    k ? `•••${k.slice(-4)}` : null,
  ),
}));

import {
  getOpenPageRankSettingsView,
  removeOpenPageRankSettings,
  saveOpenPageRankSettings,
  testOpenPageRankConnection,
} from "./OpenPageRankSettingsService";

describe("OpenPageRankSettingsService", () => {
  beforeEach(() => {
    rows.clear();
  });

  it("saves encrypted settings without exposing raw keys and tests /v1/health + /v1/usage with 0 bulk calls", async () => {
    const saved = await saveOpenPageRankSettings({
      organizationId: "org-test",
      patch: {
        apiKey: "opr_live_secret_9876",
        enabled: true,
        monthlyDomainBudget: 2500,
        maxDomainsPerOperation: 50,
        cachePolicy: "request_scoped",
      },
    });
    expect(saved.configured).toBe(true);
    expect(saved.maskedApiKey).toBe("•••9876");
    expect(JSON.stringify(saved)).not.toContain("opr_live_secret_9876");
    expect(saved.settings.automaticEnrichmentEnabled).toBe(false);
    expect(saved.settings.maxRetries).toBe(0);

    const mockFetch = vi.fn(async (url: string) => {
      if (url.endsWith("/v1/health")) {
        return new Response(
          JSON.stringify({ status: "ok", as_of: "2026-11-01", redis: "ok" }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/usage")) {
        return new Response(
          JSON.stringify({
            tier: "free",
            monthly_domain_limit: 30000,
            domains_used: 10,
            domains_remaining: 29990,
            resets_at: "2027-01-01T00:00:00+00:00",
            requests_per_minute: 60,
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL in connection test: ${url}`);
    });

    const conn = await testOpenPageRankConnection({
      organizationId: "org-test",
      fetchFn: mockFetch as unknown as typeof fetch,
    });
    expect(conn.ok).toBe(true);
    expect(conn.asOf).toBe("2026-11-01");
    expect(conn.usage?.domainsRemaining).toBe(29990);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    const viewAfter = await getOpenPageRankSettingsView({
      organizationId: "org-test",
    });
    expect(viewAfter.settings.lastUsageSnapshot?.domainsUsed).toBe(10);

    await removeOpenPageRankSettings({ organizationId: "org-test" });
    expect(rows.size).toBe(0);
  });
});
