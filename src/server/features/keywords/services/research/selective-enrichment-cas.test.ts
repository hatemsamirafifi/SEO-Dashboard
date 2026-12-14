import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

let casSeq = 0;
let injectNextTokenPutConflict = false;
const mockR2Cas = new Map<string, { data: unknown; etag: string }>();

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockR2Cas.get(key)?.data ?? null),
  getStaleCached: vi.fn(
    async (key: string) => mockR2Cas.get(key)?.data ?? null,
  ),
  setCached: vi.fn(async (key: string, data: unknown) => {
    mockR2Cas.set(key, { data, etag: `etag_${++casSeq}` });
  }),
  getCachedWithEtag: vi.fn(async (key: string) => {
    const entry = mockR2Cas.get(key);
    return { data: entry?.data ?? null, etag: entry?.etag ?? null };
  }),
  putCachedIfMatch: vi.fn(
    async (
      key: string,
      data: unknown,
      _ttlSeconds: number,
      expectedEtag: string | null,
    ) => {
      if (injectNextTokenPutConflict && key.startsWith("selective:confirm:")) {
        injectNextTokenPutConflict = false;
        return false;
      }
      const existing = mockR2Cas.get(key);
      if (expectedEtag === null) {
        if (existing) return false;
      } else if (!existing || existing.etag !== expectedEtag) {
        return false;
      }
      mockR2Cas.set(key, { data, etag: `etag_${++casSeq}` });
      return true;
    },
  ),
}));

let activeMangoolsApiKey = "test-mangools-key-v1";
let mockBillingMultiplier: "welcome" | "daily_double" | "daily_single" =
  "welcome";

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => ({
    provider: "mangools" as const,
    enabled: true,
    circuitBreakerEnabled: true,
    maxRetries: 0 as const,
    configured: true,
    apiKey: activeMangoolsApiKey,
    source: "organization" as const,
    priority: 2,
    featureFlags: {
      masterEnabled: true,
      kdCalculation: true,
      serpCompetitors: true,
      linkMinerBacklinks: true,
      siteProfilerDomainOverview: true,
      competitorKeywords: true,
      keywordGap: true,
    },
    creditSettings: {
      dailySpendLimit: 4,
      monthlySpendLimit: 100,
      serpDailyLimit: 4,
      serpMonthlyLimit: 100,
      keywordDailyLimit: 25,
      keywordMonthlyLimit: 100,
      siteDailyLimit: 25,
      siteMonthlyLimit: 100,
      backlinkRowsDailyLimit: 500,
      backlinkRowsMonthlyLimit: 5000,
      maxBacklinkRowsPerRequest: 50,
      maxCompetitorsKeywordGap: 5,
      cacheTtlSeconds: 86400,
    },
  })),
}));

vi.mock("@/server/features/settings/services/SeRankingSettingsService", () => ({
  resolveEffectiveSeRankingConfig: vi.fn(async () => ({
    provider: "seranking" as const,
    configured: true,
    enabled: true,
    apiKey: "test-seranking-key-v1",
    baseUrl: "https://api4.seranking.com",
    maxRetries: 0 as const,
  })),
}));

import {
  resetMangoolsCreditGuardState,
  reserveMangoolsCredits,
} from "@/server/lib/mangools/credits";
import { resetCreditGuardState } from "@/server/lib/seranking/credits";
import {
  executeSelectiveMetricEnrichment,
  previewSelectiveMetricEnrichment,
} from "./selective-enrichment";
import {
  acquireSelectiveMangoolsBatchReservation,
  getActiveMangoolsBatchHoldUnits,
  settleMangoolsBatchHoldUnits,
} from "./selective-enrichment-ledger";
import {
  issueSelectiveConfirmationToken,
  resetSelectiveEnrichmentState,
  verifyAndConsumeSelectiveConfirmationToken,
  SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
  type SelectiveEnrichmentField,
} from "./selective-enrichment-store";

describe("Selective Enrichment R2 ETag CAS Durability & Anti-Double-Spend", () => {
  const organizationId = "org_cas";
  const projectId = "proj_cas";

  beforeEach(() => {
    mockR2Cas.clear();
    casSeq = 0;
    injectNextTokenPutConflict = false;
    activeMangoolsApiKey = "test-mangools-key-v1";
    mockBillingMultiplier = "welcome";
    resetMangoolsCreditGuardState();
    resetCreditGuardState();
    resetSelectiveEnrichmentState();
  });

  function makeMangoolsClient(remaining = 10) {
    const buildLimits = () => {
      const dailyBilling = mockBillingMultiplier !== "welcome";
      return {
        authenticated: true,
        highestPlan:
          mockBillingMultiplier === "daily_single" ? "basic" : "trial",
        platformPlan:
          mockBillingMultiplier === "daily_single" ? "basic" : "trial",
        upgradedAccount: mockBillingMultiplier === "daily_single",
        verifiedReducedDailyBilling: mockBillingMultiplier === "daily_single",
        planClass:
          mockBillingMultiplier === "daily_double"
            ? ("free" as const)
            : mockBillingMultiplier === "daily_single"
              ? ("paid" as const)
              : ("trial" as const),
        pools: {
          serps: {
            remaining,
            welcomeRemaining: dailyBilling ? 0 : remaining,
            dailyRemaining: dailyBilling ? remaining : 0,
            dailyTotal: dailyBilling ? remaining : 0,
            chargeSource: dailyBilling
              ? ("daily" as const)
              : ("welcome" as const),
            resetSeconds: 3600,
          },
          keywords: {
            remaining: 10,
            welcomeRemaining: 10,
            dailyRemaining: 0,
            dailyTotal: 0,
            chargeSource: "welcome" as const,
            resetSeconds: 3600,
          },
          sites: {
            remaining: 10,
            welcomeRemaining: 10,
            dailyRemaining: 0,
            dailyTotal: 0,
            chargeSource: "welcome" as const,
            resetSeconds: 3600,
          },
          links: {
            remaining: 500,
            welcomeRemaining: 500,
            dailyRemaining: 0,
            dailyTotal: 0,
            chargeSource: "welcome" as const,
            resetSeconds: 3600,
          },
        },
      };
    };
    return {
      getAccountHash: () => "acct_cas",
      verifyAuthAndGetLimits: vi.fn(async () => buildLimits()),
      getLimits: vi.fn(async () => buildLimits()),
      getSerpDifficulty: vi.fn(async ({ keyword }: { keyword: string }) => ({
        keyword,
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop" as const,
        keywordDifficulty: 24,
        competitorMetrics: [],
        updatedAt: "2026-11-27T12:00:00.000Z",
        rankUpdatedAt: 1700000000,
        source: "mangools" as const,
        status: "available" as const,
        confidence: "provider_estimate" as const,
        fromCache: false,
      })),
    };
  }

  it("persists single-use confirmation tokens across worker restarts and rejects replay or concurrent CAS conflict", async () => {
    const client = makeMangoolsClient(10);
    const preview = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب صناعية",
        keywords: ["شركة انشاء ملاعب صناعية"],
        fields: ["keywordDifficulty"],
        provider: "mangools_kd",
      },
      { organizationId },
      { mangoolsClient: client as never },
    );

    const token = preview.confirmationToken!;
    // Simulate a worker restart: clear all in-memory Maps while R2 persists!
    resetSelectiveEnrichmentState();
    resetMangoolsCreditGuardState();

    // First execute across restart succeeds and consumes token in R2 CAS.
    const res = await executeSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        provider: "mangools_kd",
        fields: ["keywordDifficulty"],
        keywords: preview.eligibleKeywords,
        confirmedByUser: true,
        confirmationToken: token,
      },
      { organizationId },
      { mangoolsClient: client as never },
    );
    expect(res.succeededCount).toBe(1);

    // Another worker restart: replay must STILL be rejected via R2!
    resetSelectiveEnrichmentState();
    await expect(
      executeSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          provider: "mangools_kd",
          fields: ["keywordDifficulty"],
          keywords: preview.eligibleKeywords,
          confirmedByUser: true,
          confirmationToken: token,
        },
        { organizationId },
        { mangoolsClient: client as never },
      ),
    ).rejects.toThrow("already been used");

    // Simulate concurrent CAS race on consume: no provider calls made!
    const preview2 = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب صناعية",
        keywords: ["انشاء ملعب كرة قدم صناعي"],
        fields: ["keywordDifficulty"],
        provider: "mangools_kd",
      },
      { organizationId },
      { mangoolsClient: client as never },
    );
    injectNextTokenPutConflict = true;
    await expect(
      executeSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          provider: "mangools_kd",
          fields: ["keywordDifficulty"],
          keywords: preview2.eligibleKeywords,
          confirmedByUser: true,
          confirmationToken: preview2.confirmationToken!,
        },
        { organizationId },
        { mangoolsClient: client as never },
      ),
    ).rejects.toThrow("consumed concurrently");
    expect(client.getSerpDifficulty).toHaveBeenCalledTimes(1);
  });

  it("rejects rotated accountHash, tampered bindings, or live cost exceeding maxAuthorizedCost before spending credits", async () => {
    const client = makeMangoolsClient(10);
    const preview = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب صناعية",
        keywords: ["شركة انشاء ملاعب صناعية"],
        fields: ["keywordDifficulty"],
        provider: "mangools_kd",
      },
      { organizationId },
      { mangoolsClient: client as never },
    );
    const token = preview.confirmationToken!;

    // Case 1: API key rotated -> accountHash mismatch
    activeMangoolsApiKey = "rotated-mangools-key-v2";
    await expect(
      executeSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          provider: "mangools_kd",
          fields: ["keywordDifficulty"],
          keywords: preview.eligibleKeywords,
          confirmedByUser: true,
          confirmationToken: token,
        },
        { organizationId },
        { mangoolsClient: client as never },
      ),
    ).rejects.toThrow("does not match");

    // Case 2: restore key, but switch pool from welcome (1u) to unverified 2x daily (2u > maxAuthorizedCost=1)
    activeMangoolsApiKey = "test-mangools-key-v1";
    mockBillingMultiplier = "daily_double";
    await expect(
      executeSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          provider: "mangools_kd",
          fields: ["keywordDifficulty"],
          keywords: preview.eligibleKeywords,
          confirmedByUser: true,
          confirmationToken: token,
        },
        { organizationId },
        { mangoolsClient: client as never },
      ),
    ).rejects.toThrow("exceeds the authorized maximum");

    expect(client.getSerpDifficulty).not.toHaveBeenCalled();
  });

  it("persists SE Ranking uncertain settlements across worker restarts with 0 retries and blocks budget overrun", async () => {
    const seClient = {
      getSubscription: vi.fn(async () => ({
        status: "active",
        units_limit: 10000,
        units_left: 5000,
      })),
      request: vi.fn(async () => {
        throw new Error("ETIMEDOUT waiting for api4.seranking.com");
      }),
    };

    const preview = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب صناعية",
        keywords: ["شركة انشاء ملاعب صناعية"],
        fields: ["searchVolume", "cpc", "keywordDifficulty"],
        provider: "seranking_export",
      },
      { organizationId },
      {
        seRankingClient: seClient as never,
        customSeRankingMonthlyCap: 150,
        customSeRankingRequestCap: 100,
      },
    );

    expect(preview.canExecute).toBe(true);
    const execRes = await executeSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        provider: "seranking_export",
        fields: ["searchVolume", "cpc", "keywordDifficulty"],
        keywords: preview.eligibleKeywords,
        confirmedByUser: true,
        confirmationToken: preview.confirmationToken!,
      },
      { organizationId },
      {
        seRankingClient: seClient as never,
        customSeRankingMonthlyCap: 150,
        customSeRankingRequestCap: 100,
      },
    );

    expect(seClient.request).toHaveBeenCalledTimes(1);
    expect(execRes.failedCount).toBe(1);
    expect(execRes.uncertainCount).toBe(1);
    expect(execRes.items[0]?.uncertain).toBe(true);

    // Wipe all in-memory state (worker restart): R2 ledger MUST still hold the 100u uncertain charge!
    resetSelectiveEnrichmentState();
    resetCreditGuardState();

    const postRestartPreview = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب صناعية",
        keywords: ["انشاء ملعب كرة قدم صناعي"],
        fields: ["searchVolume", "cpc", "keywordDifficulty"],
        provider: "seranking_export",
      },
      { organizationId },
      {
        seRankingClient: seClient as never,
        customSeRankingMonthlyCap: 150,
        customSeRankingRequestCap: 100,
      },
    );

    expect(postRestartPreview.canExecute).toBe(false);
    expect(
      postRestartPreview.providerAssessments.seranking_export
        .remainingMonthlyBudget,
    ).toBe(50);
    expect(postRestartPreview.blockedReason).toContain(
      "exceeds remaining monthly budget",
    );
  });

  it("refuses welcome→daily chargeSource drift through preview-issued tokens with no units consumed", async () => {
    const client = makeMangoolsClient(10);
    const preview = await previewSelectiveMetricEnrichment(
      {
        projectId,
        locationCode: 2818,
        languageCode: "ar",
        seedKeyword: "إنشاء ملاعب صناعية",
        keywords: ["توكن استرحيبي واحد"],
        fields: ["keywordDifficulty"],
        provider: "mangools_kd",
      },
      { organizationId },
      { mangoolsClient: client as never },
    );

    // Pool changed welcome → daily (same 1x cost) after confirmation.
    mockBillingMultiplier = "daily_single";
    await expect(
      executeSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          provider: "mangools_kd",
          fields: ["keywordDifficulty"],
          keywords: preview.eligibleKeywords,
          confirmedByUser: true,
          confirmationToken: preview.confirmationToken!,
        },
        { organizationId },
        { mangoolsClient: client as never },
      ),
    ).rejects.toThrow("no longer matches the live Mangools billing pool");
    expect(client.getSerpDifficulty).not.toHaveBeenCalled();
  });

  it("binds preview token scope: a single-unit welcome token cannot cover extra/reordered keyword sets, other scopes, or daily fallback", async () => {
    const baseBindings = {
      organizationId,
      projectId,
      accountHash: "acct_scope",
      provider: "mangools_kd" as const,
      locationCode: 2840,
      languageCode: "en",
      device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
      fields: ["keywordDifficulty"] as SelectiveEnrichmentField[],
      keywords: ["alpha turf", "beta lawn"],
      maxAuthorizedCost: 2,
      budgetPool: "mangools:serps",
      estimatedCost: 2,
      chargeSource: "welcome" as const,
    };
    const token = await issueSelectiveConfirmationToken(baseBindings);

    const consume = (overrides: Record<string, unknown>) =>
      verifyAndConsumeSelectiveConfirmationToken({
        token,
        organizationId: organizationId,
        projectId: projectId,
        accountHash: "acct_scope",
        provider: "mangools_kd",
        locationCode: 2840,
        languageCode: "en",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields: ["keywordDifficulty"],
        keywords: ["alpha turf", "beta lawn"],
        liveCost: 2,
        expectedChargeSource: "welcome",
        ...overrides,
      });

    // Reordered/normalized equivalents stay authorized (deterministic hash).
    await expect(
      consume({ keywords: ["BETA LAWN", "alpha  turf"] }),
    ).resolves.toMatchObject({ provider: "mangools_kd" });

    // Re-issue a fresh token for the negative-scope matrix (single use).
    const token2 = await issueSelectiveConfirmationToken(baseBindings);
    const consume2 = (overrides: Record<string, unknown>) =>
      verifyAndConsumeSelectiveConfirmationToken({
        token: token2,
        organizationId: organizationId,
        projectId: projectId,
        accountHash: "acct_scope",
        provider: "mangools_kd",
        locationCode: 2840,
        languageCode: "en",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields: ["keywordDifficulty"],
        keywords: ["alpha turf", "beta lawn"],
        liveCost: 2,
        expectedChargeSource: "welcome",
        ...overrides,
      });

    await expect(consume2({ organizationId: "org_other" })).rejects.toThrow(
      "does not match",
    );
    await expect(consume2({ projectId: "proj_other" })).rejects.toThrow(
      "does not match",
    );
    await expect(consume2({ accountHash: "acct_rotated" })).rejects.toThrow(
      "does not match",
    );
    await expect(consume2({ keywords: ["alpha turf"] })).rejects.toThrow(
      "does not match",
    );
    await expect(
      consume2({ keywords: ["alpha turf", "beta lawn", "gamma grass"] }),
    ).rejects.toThrow("does not match");
    await expect(consume2({ locationCode: 2818 })).rejects.toThrow(
      "does not match",
    );
    await expect(consume2({ languageCode: "fr" })).rejects.toThrow(
      "does not match",
    );
    await expect(consume2({ device: "mobile" })).rejects.toThrow(
      "does not match",
    );
    await expect(consume2({ provider: "seranking_export" })).rejects.toThrow(
      "does not match",
    );
    await expect(
      consume2({
        fields: [
          "keywordDifficulty",
          "searchVolume",
        ] as SelectiveEnrichmentField[],
      }),
    ).rejects.toThrow("does not match");
    // Daily fallback with the same cost must be refused at equal cost.
    await expect(consume2({ expectedChargeSource: "daily" })).rejects.toThrow(
      "no longer matches the live Mangools billing pool",
    );
    // Tokens issued without a bound pool are rejected outright.
    const unbound = await issueSelectiveConfirmationToken({
      ...baseBindings,
      chargeSource: null,
    });
    await expect(
      verifyAndConsumeSelectiveConfirmationToken({
        token: unbound,
        organizationId: organizationId,
        projectId: projectId,
        accountHash: "acct_scope",
        provider: "mangools_kd",
        locationCode: 2840,
        languageCode: "en",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields: ["keywordDifficulty"],
        keywords: ["alpha turf", "beta lawn"],
        liveCost: 2,
      }),
    ).rejects.toThrow("does not bind a Mangools billing pool");
  });

  it("expires and replays single-use tokens deterministically without consuming any provider units", async () => {
    const client = makeMangoolsClient(10);
    const token = await issueSelectiveConfirmationToken({
      organizationId,
      projectId,
      accountHash: "acct_exp",
      provider: "mangools_kd",
      locationCode: 2840,
      languageCode: "en",
      device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
      fields: ["keywordDifficulty"],
      keywords: ["expiry turf"],
      maxAuthorizedCost: 1,
      budgetPool: "mangools:serps",
      estimatedCost: 1,
      chargeSource: "welcome",
      ttlMs: 60,
    });
    await new Promise((resolve) => setTimeout(resolve, 140));
    const expiredInput = {
      token,
      organizationId,
      projectId,
      accountHash: "acct_exp",
      provider: "mangools_kd" as const,
      locationCode: 2840,
      languageCode: "en",
      device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
      fields: ["keywordDifficulty"] as SelectiveEnrichmentField[],
      keywords: ["expiry turf"],
      liveCost: 1,
      expectedChargeSource: "welcome" as const,
    };
    await expect(
      verifyAndConsumeSelectiveConfirmationToken(expiredInput),
    ).rejects.toThrow("has expired");

    const fresh = await issueSelectiveConfirmationToken({
      organizationId,
      projectId,
      accountHash: "acct_exp",
      provider: "mangools_kd",
      locationCode: 2840,
      languageCode: "en",
      device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
      fields: ["keywordDifficulty"],
      keywords: ["expiry turf"],
      maxAuthorizedCost: 1,
      budgetPool: "mangools:serps",
      estimatedCost: 1,
      chargeSource: "welcome",
    });
    const freshInput = { ...expiredInput, token: fresh };
    await expect(
      verifyAndConsumeSelectiveConfirmationToken(freshInput),
    ).resolves.toMatchObject({ maxAuthorizedCost: 1 });
    await expect(
      verifyAndConsumeSelectiveConfirmationToken(freshInput),
    ).rejects.toThrow("already been used");
    expect(client.getSerpDifficulty).not.toHaveBeenCalled();
  });

  it("counts active batch holds against single-shot reserves and de-duplicates batch steps via hold settlement", async () => {
    const client = makeMangoolsClient(10);
    const hold = await acquireSelectiveMangoolsBatchReservation(
      organizationId,
      "acct_cas",
      3,
      3,
    );
    expect(
      await getActiveMangoolsBatchHoldUnits({
        organizationId,
        accountHash: "acct_cas",
      }),
    ).toBe(3);

    const reserveSingle = (overrides: Record<string, unknown> = {}) =>
      reserveMangoolsCredits({
        organizationId,
        accountHash: "acct_cas",
        units: 1,
        poolDailyLimit: 3,
        poolMonthlyLimit: 100,
        maxDailyBudget: 3,
        maxMonthlyBudget: 100,
        requestFingerprint: `single:${Math.random()}`,
        client: client as never,
        ...overrides,
      });

    // Concurrent single Calculate KD is blocked by the outstanding batch hold.
    await expect(reserveSingle()).rejects.toThrow(
      "pending in active Mangools selective-batch holds",
    );
    // The batch's own step excludes its hold (no double-count) and proceeds.
    const stepReservation = await reserveSingle({
      excludeSelectiveBatchHoldId: hold.holdId,
    });
    await stepReservation.release("test cleanup");
    // The batch hold still reserves the full worst case for external callers.
    expect(
      await getActiveMangoolsBatchHoldUnits({
        organizationId,
        accountHash: "acct_cas",
      }),
    ).toBe(3);

    // Batch step settles committed units out of the hold into D1 accounting.
    await settleMangoolsBatchHoldUnits({
      organizationId,
      accountHash: "acct_cas",
      holdId: hold.holdId,
      units: 3,
    });
    expect(
      await getActiveMangoolsBatchHoldUnits({
        organizationId,
        accountHash: "acct_cas",
      }),
    ).toBe(0);
    // Now a single lookup fits again (settled holds no longer over-block).
    const allowed = await reserveSingle();
    expect(allowed.reservedCost).toBe(1);
    await allowed.release("test cleanup");
    await hold.release();
    expect(
      await getActiveMangoolsBatchHoldUnits({
        organizationId,
        accountHash: "acct_cas",
      }),
    ).toBe(0);
    expect(client.getSerpDifficulty).not.toHaveBeenCalled();
  });

  it("caps concurrent SE Ranking exports via the durable ledger so only one of two racing batches can spend", async () => {
    const seClient = {
      getSubscription: vi.fn(async () => ({
        status: "active",
        units_limit: 10000,
        units_left: 5000,
      })),
      request: vi.fn(async () => [
        {
          keyword: "توكن متزامن",
          is_data_found: true,
          volume: 10,
          cpc: 0.2,
          difficulty: 5,
        },
      ]),
    };
    const seDeps = {
      seRankingClient: seClient as never,
      customSeRankingMonthlyCap: 150,
      customSeRankingRequestCap: 100,
    };

    const previews = await Promise.all([
      previewSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          seedKeyword: "إنشاء ملاعب صناعية",
          keywords: ["تنفيذ متزامن أ"],
          fields: ["searchVolume", "cpc", "keywordDifficulty"],
          provider: "seranking_export",
        },
        { organizationId },
        seDeps,
      ),
      previewSelectiveMetricEnrichment(
        {
          projectId,
          locationCode: 2818,
          languageCode: "ar",
          seedKeyword: "إنشاء ملاعب صناعية",
          keywords: ["تنفيذ متزامن ب"],
          fields: ["searchVolume", "cpc", "keywordDifficulty"],
          provider: "seranking_export",
        },
        { organizationId },
        seDeps,
      ),
    ]);

    const outcomes = await Promise.allSettled(
      previews.map((preview) =>
        executeSelectiveMetricEnrichment(
          {
            projectId,
            locationCode: 2818,
            languageCode: "ar",
            provider: "seranking_export",
            fields: ["searchVolume", "cpc", "keywordDifficulty"],
            keywords: preview.eligibleKeywords,
            confirmedByUser: true,
            confirmationToken: preview.confirmationToken!,
          },
          { organizationId },
          seDeps,
        ),
      ),
    );
    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejectedReasons: unknown[] = [];
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") rejectedReasons.push(outcome.reason);
    }
    expect(fulfilled).toHaveLength(1);
    expect(rejectedReasons).toHaveLength(1);
    expect(String(rejectedReasons[0])).toContain(
      "would exceed remaining monthly budget",
    );
    // The losing batch never reached the provider.
    expect(seClient.request).toHaveBeenCalledTimes(1);
  });
});
