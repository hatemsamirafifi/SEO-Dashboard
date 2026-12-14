import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@/server/lib/errors";
import { KeywordPlannerError } from "@/server/lib/google-ads-keyword-planner/types";
import {
  getGoogleAdsKeywordPlannerSettingsView,
  resolveEffectiveKeywordPlannerConfig,
  saveGoogleAdsKeywordPlannerSettings,
} from "./GoogleAdsKeywordPlannerSettingsService";
import { verifyKeywordPlannerConnection } from "./GoogleAdsKeywordPlannerConnection";

// In-memory repository for org/provider settings rows.
const settingsDb = new Map<string, any>();

vi.mock(
  "@/server/features/settings/repositories/SeoProviderSettingsRepository",
  () => ({
    SeoProviderSettingsRepository: {
      getOrganizationProviderSettingsRow: vi.fn(
        async (orgId: string, provider: string) => {
          return settingsDb.get(`${orgId}:${provider}`) ?? null;
        },
      ),
      upsertOrganizationProviderSettingsRow: vi.fn(
        async (orgId: string, provider: string, update: any) => {
          settingsDb.set(`${orgId}:${provider}`, {
            organizationId: orgId,
            projectId: null,
            provider,
            ...update,
          });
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

const authMock = vi.hoisted(() => ({
  grants: [] as any[],
  listCalls: [] as string[],
  mintCalls: [] as Array<{ userId: string; grantAccountId: string }>,
}));

vi.mock("@/server/lib/google-ads-keyword-planner/auth", () => ({
  listAvailableGoogleAdsGrantsReadOnly: vi.fn(
    async (input: { userId: string }) => {
      authMock.listCalls.push(input.userId);
      // Same shape as the real module: masked metadata only, never tokens.
      return authMock.grants
        .filter((grant) => grant.userId === input.userId)
        .map((grant) => ({ ...grant }));
    },
  ),
  mintReadOnlyPlannerAccessToken: vi.fn(
    async (input: {
      userId: string;
      grantAccountId: string;
      tokenProvider?: () => Promise<string>;
    }) => {
      authMock.mintCalls.push({
        userId: input.userId,
        grantAccountId: input.grantAccountId,
      });
      if (input.tokenProvider)
        return { accessToken: await input.tokenProvider(), expiresAt: null };
      return { accessToken: "minted-token", expiresAt: null };
    },
  ),
  // The config store derives the deployment-local Cloud project context from
  // the real module; tests pin it to the deterministic unconfigured value.
  resolveCloudProjectContext: vi.fn(async () => "gcp-project:unconfigured"),
}));

const quotaMock = vi.hoisted(() => ({
  reserves: [] as any[],
  commits: [] as string[],
  uncertain: [] as string[],
  releases: [] as string[],
}));

vi.mock("@/server/lib/google-ads-keyword-planner/quota-repository", () => ({
  reserveKeywordPlannerOperation: vi.fn(async (input: any) => {
    quotaMock.reserves.push(input);
    return {
      reservationId: `res-${quotaMock.reserves.length}`,
      accountHash: input.accountHash,
      organizationId: input.organizationId,
      projectId: input.projectId,
      operationType: input.operationType,
      operationsReserved: input.operations,
      status: "reserved",
      reservedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    };
  }),
  commitKeywordPlannerOperation: vi.fn(async (input: any) => {
    quotaMock.commits.push(input.reservationId);
    return { ok: true };
  }),
  markKeywordPlannerOperationUncertain: vi.fn(async (input: any) => {
    quotaMock.uncertain.push(input.reservationId);
    return { ok: true };
  }),
  releaseKeywordPlannerOperation: vi.fn(async (input: any) => {
    quotaMock.releases.push(input.reservationId);
    return { ok: true };
  }),
  getKeywordPlannerSpendSummary: vi.fn(async (accountHash: string) => ({
    accountHash,
    dayKey: "2026-11-29",
    monthKey: "2026-11",
    dailyUsed: 3,
    dailyUncertain: 1,
    dailyReserved: 0,
    dailyRemaining: 6,
    monthlyUsed: 12,
    monthlyUncertain: 1,
    monthlyReserved: 0,
    monthlyRemaining: 87,
    lastDispatchedAt: null,
    updatedAt: null,
  })),
  getKeywordPlannerCloudProjectSpendSummary: vi.fn(
    async (cloudProjectQuotaKey: string) => ({
      accountHash: cloudProjectQuotaKey,
      dayKey: "2026-11-29",
      monthKey: "2026-11",
      dailyUsed: 4,
      dailyUncertain: 1,
      dailyReserved: 0,
      dailyRemaining: 5,
      monthlyUsed: 14,
      monthlyUncertain: 1,
      monthlyReserved: 0,
      monthlyRemaining: 85,
      lastDispatchedAt: null,
      updatedAt: null,
    }),
  ),
  listKeywordPlannerUsageEvents: vi.fn(async () => [
    {
      timestamp: "2026-11-29T12:00:00.000Z",
      organizationId: "org_a",
      projectId: "proj_a",
      operationType: "keyword_metrics_batch",
      status: "committed",
      operationsReserved: 1,
      operationsCommitted: 1,
      keywordCount: 4,
      summary: "Committed",
    },
  ]),
}));

function addGrant(grant: {
  userId: string;
  grantAccountId: string;
  hasAdwordsScope: boolean;
  hasRefreshToken?: boolean;
}) {
  authMock.grants.push({
    grantAccountId: grant.grantAccountId,
    maskedGrantAccountId: `${grant.grantAccountId.slice(0, 4)}••••${grant.grantAccountId.slice(-4)}`,
    userId: grant.userId,
    hasAdwordsScope: grant.hasAdwordsScope,
    hasRefreshToken: grant.hasRefreshToken ?? true,
    updatedAt: "2026-11-28T00:00:00.000Z",
    hasAccessToken: false,
    accessTokenExpiresAt: null,
    isAccessTokenExpired: true,
  });
}

describe("GoogleAdsKeywordPlannerSettingsService", () => {
  beforeEach(() => {
    settingsDb.clear();
    authMock.grants = [];
    authMock.listCalls = [];
    authMock.mintCalls = [];
    quotaMock.reserves = [];
    quotaMock.commits = [];
    quotaMock.uncertain = [];
    quotaMock.releases = [];
  });

  afterEach(() => {
    delete process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED;
    delete process.env.GOOGLE_ADS_ENABLED;
  });

  it("is disabled by default: env flag unset and no configuration stored", async () => {
    const resolved = await resolveEffectiveKeywordPlannerConfig({
      organizationId: "org_default",
    });
    expect(resolved.envEnabled).toBe(false);
    expect(resolved.config.enabled).toBe(false);
    expect(resolved.effectiveEnabled).toBe(false);
    expect(resolved.accountHash).toBeNull();
    const view = await getGoogleAdsKeywordPlannerSettingsView({
      organizationId: "org_default",
      userId: "user_1",
    });
    expect(view.effectiveEnabled).toBe(false);
    expect(view.spend).toBeNull();
    expect(view.readinessBlockers.map((blocker) => blocker.code)).toContain(
      "ENV_DISABLED",
    );
  });

  it("is independent of GOOGLE_ADS_ENABLED (legacy flag is never read)", async () => {
    process.env.GOOGLE_ADS_ENABLED = "true";
    const resolved = await resolveEffectiveKeywordPlannerConfig({
      organizationId: "org_legacy",
    });
    expect(resolved.envEnabled).toBe(false);
    expect(resolved.effectiveEnabled).toBe(false);

    // Even with the provider's own env flag set, config.enabled still gates.
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    const still = await resolveEffectiveKeywordPlannerConfig({
      organizationId: "org_legacy",
    });
    expect(still.effectiveEnabled).toBe(false); // config.enabled false by default
  });

  it("lists grants strictly read-only and masked (no tokens, no minting)", async () => {
    addGrant({
      userId: "user_1",
      grantAccountId: "grant-account-1",
      hasAdwordsScope: true,
    });
    const view = await getGoogleAdsKeywordPlannerSettingsView({
      organizationId: "org_grants",
      userId: "user_1",
    });
    expect(authMock.listCalls).toEqual(["user_1"]);
    expect(authMock.mintCalls).toHaveLength(0);
    expect(view.grants).toHaveLength(1);
    const grant = view.grants[0] as Record<string, unknown>;
    expect(grant.maskedGrantAccountId).toBe("gran••••nt-1");
    expect(grant.hasAdwordsScope).toBe(true);
    expect(grant.hasRefreshToken).toBe(true);
    expect("accessToken" in grant).toBe(false);
    expect("refreshToken" in grant).toBe(false);
    // Strictly read-only offline token metadata (tokens themselves never exposed).
    expect(grant.hasAccessToken).toBe(false);
    expect(grant.accessTokenExpiresAt).toBeNull();
    expect(grant.isAccessTokenExpired).toBe(true);
  });

  it("keeps organizations isolated (shared provider, per-org config and spend)", async () => {
    addGrant({
      userId: "user_1",
      grantAccountId: "grant-account-2",
      hasAdwordsScope: true,
    });
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await saveGoogleAdsKeywordPlannerSettings({
      organizationId: "org_iso_a",
      userId: "user_1",
      patch: {
        enabled: true,
        customerId: "1234567890",
        loginCustomerId: "9876543210",
        grantAccountId: "grant-account-2",
        billingCurrencyCode: "AED",
        cloudApiReadyRecorded: true,
        accessLevelRecorded: "BASIC",
        keywordPlanningPermissionRecorded: true,
      },
    });
    const viewA = await getGoogleAdsKeywordPlannerSettingsView({
      organizationId: "org_iso_a",
      userId: "user_1",
    });
    expect(viewA.effectiveEnabled).toBe(true);
    expect(viewA.config.customerIdMasked).toBe("123••••890");
    expect(viewA.config.loginCustomerIdMasked).toBe("987••••210");
    expect(viewA.config.grantAccountIdMasked).toBe("gran••••nt-2");
    expect(viewA.config.billingCurrencyCode).toBe("AED");
    expect(viewA.spend?.dailyUsed).toBe(3);
    expect(viewA.cloudProjectSpend?.dailyUsed).toBe(4);
    expect(viewA.cloudProjectQuotaNote).toContain(
      "tracks only this independent provider",
    );
    expect(viewA.readinessBlockers).toHaveLength(0);

    // Org B shares nothing: default-disabled config, no account hash, no spend.
    const viewB = await getGoogleAdsKeywordPlannerSettingsView({
      organizationId: "org_iso_b",
      userId: "user_1",
    });
    expect(viewB.effectiveEnabled).toBe(false);
    expect(viewB.spend).toBeNull();
    expect(viewB.cloudProjectSpend).toBeNull();
    expect(viewB.config.customerIdMasked).toBeNull();
    const resolvedB = await resolveEffectiveKeywordPlannerConfig({
      organizationId: "org_iso_b",
    });
    expect(resolvedB.accountHash).toBeNull();
    expect(resolvedB.authContextHash).toBeNull();
    expect(resolvedB.cloudProjectContext).toBeNull();
  });

  it("refuses settings whose grant does not belong to the user or lacks the adwords scope", async () => {
    addGrant({
      userId: "user_1",
      grantAccountId: "grant-no-scope",
      hasAdwordsScope: false,
    });
    addGrant({
      userId: "user_2",
      grantAccountId: "grant-of-other-user",
      hasAdwordsScope: true,
    });
    await expect(
      saveGoogleAdsKeywordPlannerSettings({
        organizationId: "org_grant_check",
        userId: "user_1",
        patch: { grantAccountId: "grant-no-scope" },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      saveGoogleAdsKeywordPlannerSettings({
        organizationId: "org_grant_check",
        userId: "user_1",
        patch: { grantAccountId: "grant-of-other-user" },
      }),
    ).rejects.toBeInstanceOf(AppError);
    // A user other than the requester can never be referenced as owner.
    await expect(
      saveGoogleAdsKeywordPlannerSettings({
        organizationId: "org_grant_check",
        userId: "user_1",
        patch: { grantUserId: "user_2" },
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("records the chosen grant owner and persists an encrypted config", async () => {
    addGrant({
      userId: "user_1",
      grantAccountId: "grant-account-3",
      hasAdwordsScope: true,
    });
    await saveGoogleAdsKeywordPlannerSettings({
      organizationId: "org_save",
      userId: "user_1",
      patch: { grantAccountId: "grant-account-3", enabled: true },
    });
    const row = settingsDb.get("org_save:google_ads_keyword_planner");
    expect(row.credentialsCiphertext).toMatch(
      /^cipher:google_ads_keyword_planner:/,
    );
    const stored = JSON.parse(
      String(row.credentialsCiphertext).replace(
        "cipher:google_ads_keyword_planner:",
        "",
      ),
    );
    expect(stored.enabled).toBe(true);
    expect(stored.grantAccountId).toBe("grant-account-3");
    expect(stored.grantUserId).toBe("user_1");
    expect(stored.customerId).toBeNull(); // NEVER auto-populated
    expect(stored.billingCurrencyCode).toBeNull(); // NEVER auto-populated
  });

  it("fails closed for connection verification when disabled", async () => {
    const result = await verifyKeywordPlannerConnection({
      organizationId: "org_disabled",
      userId: "user_1",
    });
    expect(result).toMatchObject({ ok: false, reason: "DISABLED" });
    expect(quotaMock.reserves).toHaveLength(0);
  });

  it("rejects manager (MCC) and test accounts while committing the consumed upstream operation", async () => {
    addGrant({
      userId: "user_1",
      grantAccountId: "grant-account-4",
      hasAdwordsScope: true,
    });
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await saveGoogleAdsKeywordPlannerSettings({
      organizationId: "org_manager",
      userId: "user_1",
      patch: {
        enabled: true,
        customerId: "1234567890",
        grantAccountId: "grant-account-4",
      },
    });
    const result = await verifyKeywordPlannerConnection({
      organizationId: "org_manager",
      userId: "user_1",
      deps: {
        tokenProvider: async () => "injected-token",
        client: {
          verifyCustomerAccount: async () => ({
            id: "1234567890",
            descriptiveName: "MCC Manager",
            currencyCode: "AED",
            timeZone: "Asia/Dubai",
            testAccount: false,
            manager: true,
          }),
        },
        now: new Date("2026-11-29T12:00:00Z"),
      },
    });
    expect(result).toMatchObject({
      ok: false,
      reason: "MANAGER_ACCOUNT",
      status: 400,
    });
    expect(quotaMock.reserves[0]).toMatchObject({
      operationType: "connection_verify",
      operations: 1,
      accountHash: expect.any(String),
    });
    expect(quotaMock.commits).toHaveLength(1);
    expect(quotaMock.releases).toHaveLength(0);
    // Validation state unchanged on failure.
    const resolved = await resolveEffectiveKeywordPlannerConfig({
      organizationId: "org_manager",
    });
    expect(resolved.config.lastValidationStatus).toBe("never");
    expect(resolved.config.lastValidatedAt).toBeNull();

    // Test accounts are rejected too, and auth failures keep the auth reason.
    const testResult = await verifyKeywordPlannerConnection({
      organizationId: "org_manager",
      userId: "user_1",
      deps: {
        tokenProvider: async () => "injected-token",
        client: {
          verifyCustomerAccount: async () => ({
            id: "1234567890",
            descriptiveName: "Sandbox",
            currencyCode: "AED",
            timeZone: "Asia/Dubai",
            testAccount: true,
            manager: false,
          }),
        },
      },
    });
    expect(testResult).toMatchObject({ ok: false, reason: "TEST_ACCOUNT" });
  });

  it("commits the operation and records validation state on a successful verification", async () => {
    addGrant({
      userId: "user_1",
      grantAccountId: "grant-account-5",
      hasAdwordsScope: true,
    });
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await saveGoogleAdsKeywordPlannerSettings({
      organizationId: "org_ok",
      userId: "user_1",
      patch: {
        enabled: true,
        customerId: "1234567890",
        grantAccountId: "grant-account-5",
      },
    });
    const result = await verifyKeywordPlannerConnection({
      organizationId: "org_ok",
      userId: "user_1",
      deps: {
        tokenProvider: async () => "injected-token",
        client: {
          verifyCustomerAccount: async () => ({
            id: "1234567890",
            descriptiveName: "Research Account",
            currencyCode: "EGP",
            timeZone: "Africa/Cairo",
            testAccount: false,
            manager: false,
          }),
        },
        now: new Date("2026-11-29T12:00:00Z"),
      },
    });
    expect(result).toMatchObject({
      ok: true,
      reason: "CONNECTED",
      observedCurrencyCode: "EGP",
      currencyMismatch: false,
    });
    expect(result.customer?.descriptiveName).toBe("Research Account");
    expect(quotaMock.commits).toHaveLength(1);
    expect(authMock.mintCalls[0]).toMatchObject({
      userId: "user_1",
      grantAccountId: "grant-account-5",
    });

    // Observed currency fills the unset operator field; validation state recorded.
    const resolved = await resolveEffectiveKeywordPlannerConfig({
      organizationId: "org_ok",
    });
    expect(resolved.config.billingCurrencyCode).toBe("EGP");
    expect(resolved.config.lastValidationStatus).toBe("verified");
    expect(resolved.config.lastValidatedAt).toBe("2026-11-29T12:00:00.000Z");
    expect(resolved.config.lastValidationSummary).toContain("Research Account");
    expect(resolved.config.lastValidationSummary).toContain("EGP");
  });

  it("reports (never overwrites) a currency mismatch against the operator-declared currency", async () => {
    addGrant({
      userId: "user_1",
      grantAccountId: "grant-account-6",
      hasAdwordsScope: true,
    });
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await saveGoogleAdsKeywordPlannerSettings({
      organizationId: "org_mismatch",
      userId: "user_1",
      patch: {
        enabled: true,
        customerId: "1234567890",
        grantAccountId: "grant-account-6",
        billingCurrencyCode: "AED",
      },
    });
    const result = await verifyKeywordPlannerConnection({
      organizationId: "org_mismatch",
      userId: "user_1",
      deps: {
        tokenProvider: async () => "injected-token",
        client: {
          verifyCustomerAccount: async () => ({
            id: "1234567890",
            descriptiveName: "Egypt Research",
            currencyCode: "EGP",
            timeZone: "Africa/Cairo",
            testAccount: false,
            manager: false,
          }),
        },
      },
    });
    expect(result.currencyMismatch).toBe(true);
    const resolved = await resolveEffectiveKeywordPlannerConfig({
      organizationId: "org_mismatch",
    });
    expect(resolved.config.billingCurrencyCode).toBe("AED"); // operator value kept
    expect(resolved.config.lastValidationSummary).toContain(
      "differs from configured billing currency AED",
    );
    expect(resolved.config.lastValidationStatus).toBe("verified");
  });

  it("holds the worst-case operation on ambiguous upstream outcomes instead of releasing", async () => {
    addGrant({
      userId: "user_1",
      grantAccountId: "grant-account-7",
      hasAdwordsScope: true,
    });
    process.env.GOOGLE_ADS_KEYWORD_PLANNER_ENABLED = "true";
    await saveGoogleAdsKeywordPlannerSettings({
      organizationId: "org_amb",
      userId: "user_1",
      patch: {
        enabled: true,
        customerId: "1234567890",
        grantAccountId: "grant-account-7",
      },
    });
    const result = await verifyKeywordPlannerConnection({
      organizationId: "org_amb",
      userId: "user_1",
      deps: {
        tokenProvider: async () => "injected-token",
        client: {
          verifyCustomerAccount: async () => {
            throw new KeywordPlannerError(
              "Keyword Planner request timed out; the upstream outcome is unknown.",
              { ambiguousBilling: true },
            );
          },
        },
      },
    });
    expect(result).toMatchObject({ ok: false, reason: "AMBIGUOUS_UPSTREAM" });
    expect(quotaMock.uncertain).toHaveLength(1);
    expect(quotaMock.releases).toHaveLength(0);
    expect(quotaMock.commits).toHaveLength(0);
  });
});
