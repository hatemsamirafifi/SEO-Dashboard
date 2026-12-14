import { vi } from "vitest";

/** Shared mock wiring for the Brief 2 offline suite. Imported FIRST by each
 *  test file so every vi.mock registration (hoisted in this helper module)
 *  executes before any module under test evaluates. Factories close over the
 *  module-level `state` below, which is initialized deterministically before
 *  any SUT import triggers a factory. */

type PartialSettingsRow = { credentialsCiphertext: string | null };

const state = {
  env: {} as unknown,
  settingsDb: new Map<string, PartialSettingsRow>(),
  legacyConnectionsCalled: 0,
  serperSnapshots: [] as unknown[],
  seranking: {
    current: {
      provider: "seranking",
      configured: false,
      enabled: false,
      apiKey: null as string | null,
      baseUrl: "https://api4.seranking.com",
      maxRetries: 0,
    },
  },
  mangools: {
    current: {
      provider: "mangools",
      configured: false,
      enabled: false,
      apiKey: null as string | null,
      source: "organization",
      priority: 2,
      featureFlags: { masterEnabled: false, kdCalculation: false },
      creditSettings: {
        dailySpendLimit: 25,
        monthlySpendLimit: 250,
        serpDailyLimit: 25,
        serpMonthlyLimit: 250,
        cacheTtlSeconds: 86400,
      },
    },
  },
};

vi.mock("cloudflare:workers", () => ({
  get env() {
    return state.env;
  },
  waitUntil: vi.fn(),
}));

vi.mock(
  "@/server/features/settings/repositories/SeoProviderSettingsRepository",
  () => ({
    SeoProviderSettingsRepository: {
      getOrganizationProviderSettingsRow: vi.fn(
        async (organizationId: string, provider: string) =>
          state.settingsDb.get(`${provider}:${organizationId}`) ?? null,
      ),
      getProjectProviderSettingsRow: vi.fn(async () => null),
      upsertOrganizationProviderSettingsRow: vi.fn(
        async (
          organizationId: string,
          provider: string,
          update: { credentialsCiphertext: string | null },
        ) => {
          state.settingsDb.set(`${provider}:${organizationId}`, update);
        },
      ),
    },
  }),
);

vi.mock("@/server/features/settings/serpProviderCrypto", () => ({
  encryptSerpApiKey: vi.fn(
    async (provider: string, json: string) => `cipher:${provider}:${json}`,
  ),
  decryptSerpApiKey: vi.fn(async (provider: string, cipher: string | null) =>
    cipher?.startsWith(`cipher:${provider}:`)
      ? cipher.slice(`cipher:${provider}:`.length)
      : null,
  ),
}));

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => state.mangools.current),
}));

vi.mock("@/server/features/settings/services/SeRankingSettingsService", () => ({
  resolveEffectiveSeRankingConfig: vi.fn(async () => state.seranking.current),
}));

vi.mock(
  "@/server/features/google-ads/repositories/GoogleAdsConnectionRepository",
  () => ({
    GoogleAdsConnectionRepository: {
      getByProjectId: vi.fn(async () => {
        state.legacyConnectionsCalled += 1;
        return null;
      }),
    },
  }),
);

vi.mock(
  "@/server/features/keywords/services/research/serper-discovery",
  () => ({
    listCachedSerperAutocompleteForProject: vi.fn(
      async () => state.serperSnapshots,
    ),
  }),
);

vi.mock("@/server/mcp/project-auth", () => ({
  withMcpProjectAuth:
    (fn: (args: unknown, ctx: unknown) => Promise<unknown>) =>
    (args: unknown, ctx: unknown) =>
      fn(args, ctx),
}));

/** Live handles consumed by the test files (getter-backed so mutations and
 *  assignments in tests are always observed by the mock factories). */
export const envHolder = {
  get env(): unknown {
    return state.env;
  },
  set env(value: unknown) {
    state.env = value;
  },
};

export const mocks = {
  settingsDb: state.settingsDb,
  get legacyConnectionsCalled(): number {
    return state.legacyConnectionsCalled;
  },
  get serperSnapshots(): unknown[] {
    return state.serperSnapshots;
  },
  set serperSnapshots(value: unknown[]) {
    state.serperSnapshots = value;
  },
  get seranking() {
    return state.seranking;
  },
  get mangools() {
    return state.mangools;
  },
};

export function resetOfflineMockState(): void {
  state.settingsDb.clear();
  state.legacyConnectionsCalled = 0;
  state.serperSnapshots = [];
  delete process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED;
  delete process.env.GOOGLE_ADS_ENABLED;
}
