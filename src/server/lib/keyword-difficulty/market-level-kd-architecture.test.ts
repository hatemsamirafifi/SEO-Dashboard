import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/r2-cache", () => ({
  hasR2Binding: vi.fn(() => false),
  getCached: vi.fn(async () => null),
  setCached: vi.fn(async () => {}),
  deleteCached: vi.fn(async () => {}),
}));
vi.mock(
  "@/server/features/settings/repositories/SeoProviderSettingsRepository",
  () => ({
    SeoProviderSettingsRepository: {
      getOrganizationProviderSettingsRow: vi.fn(async () => null),
      getProjectProviderSettingsRow: vi.fn(async () => null),
      upsertOrganizationProviderSettingsRow: vi.fn(async () => undefined),
      upsertProjectProviderSettingsRow: vi.fn(async () => undefined),
    },
  }),
);

import * as serperSchema from "@/db/serper.schema";
import {
  buildSafeNativeKdAvailabilitySummary,
  sanitizeOutboundAiValue,
} from "@/server/features/ai/outbound-governance";
import { getExperimentalCompetitionPreview } from "@/server/features/keywords/services/experimental-competition-preview";
import {
  calculateNativeKdBatch,
  estimateNativeKdQuota,
} from "@/server/features/keywords/services/native-kd-calculation";
import {
  NativeKdEvidenceRepository,
  resetNativeKdMemoryStoreForTests,
} from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import { buildSamSystemPrompt } from "@/server/features/sam/samSystemPrompt";
import * as kdSettingsService from "@/server/features/settings/services/KeywordDifficultySettingsService";
import * as serpProviderSettingsService from "@/server/features/settings/services/SerpProviderSettingsService";
import { resetSerperCreditStateForTests } from "@/server/lib/serper/credits";
import { setSerperQuotaDbForTests } from "@/server/lib/serper/quotaRepository";
import { assembleSeparatedKdEngines } from "./kd-engines";
import { resolveDirectProviderKd } from "./direct-kd-resolver";
import {
  buildCanonicalMarketKdCacheKey,
  canonicalMarketKdInputSchema,
  MARKET_LEVEL_KD_CONTRACT_VERSION,
  MARKET_LEVEL_KD_ENGINE_C_PIN,
  normalizeMarketKdKeyword,
} from "./market-level-kd-contract";
import { isRetainedRecordUsable } from "./native-kd-governance";
import { makeSyntheticRetainedNativeKdRecord } from "./native-kd-synthetic-fixtures";
import {
  evaluateNativeKdV2,
  NATIVE_KD_LICENSING_DECISION,
} from "./native-kd-v2-models";
import {
  evaluateMarketLevelNativeSerpV1,
  evaluateStageANativeKdCandidates,
  marketLevelSerpV1InputSchema,
  NATIVE_KD_CANDIDATE_A_VERSION,
  type MarketLevelSerpV1Input,
} from "./stage-a-native-kd-models";

function makeMarketSerpItems(
  overrides?: Partial<MarketLevelSerpV1Input["items"][number]>,
): MarketLevelSerpV1Input["items"] {
  return Array.from({ length: 10 }, (_, idx) => ({
    rank: idx + 1,
    url: `https://competitor-${idx + 1}.example.com/guide/padel-${idx + 1}`,
    title:
      idx < 6 ? "تجهيز ملاعب بادل في الرياض" : "دليل تصميم الملاعب الرياضية",
    inferredResultIntent: "commercial" as const,
    pageStructure: {
      wordCount: 920 + idx * 40,
      h1Text: "تجهيز ملاعب بادل في الرياض",
      h1Count: 1,
      h2Count: 4,
      hasCanonical: true,
      hasStructuredData: true,
      internalLinkCount: 14,
      externalLinkCount: 2,
    },
    ...overrides,
  }));
}

function makeMarketInput(
  overrides?: Partial<MarketLevelSerpV1Input>,
): MarketLevelSerpV1Input {
  return {
    keyword: "تجهيز ملاعب بادل في الرياض",
    locationCode: 2682,
    languageCode: "ar",
    declaredIntent: "commercial",
    serpObservedAt: "2026-12-10T10:00:00Z",
    serperDeviceProvenance: "verified_desktop",
    serpFeatures: {
      hasAds: true,
      hasLocalPack: false,
      hasShopping: false,
      hasAiOverview: false,
      hasKnowledgeGraph: false,
      hasFeaturedSnippet: true,
    },
    items: makeMarketSerpItems(),
    ...overrides,
  };
}

function createDisposableSerperDb() {
  const sqlite = new DatabaseSync(":memory:");
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), "drizzle/0083_serper_hardening.sql"),
    "utf8",
  );
  for (const stmt of migrationSql.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (trimmed) sqlite.exec(trimmed);
  }
  const db = drizzle(
    async (sqlStr, params, method) => {
      const prepared = sqlite.prepare(sqlStr);
      const args = params as Array<string | number | null>;
      if (method === "run") {
        prepared.run(...args);
        return { rows: [] };
      }
      if (method === "get") {
        const row = prepared.get(...args) as
          | Record<string, unknown>
          | undefined;
        return { rows: row ? Object.values(row) : [] };
      }
      const rows = prepared.all(...args) as Array<Record<string, unknown>>;
      return { rows: rows.map((r) => Object.values(r)) };
    },
    { schema: serperSchema },
  );
  return { sqlite, db };
}

describe("Market-Level Native KD Architecture & Safety Invariants", () => {
  beforeEach(() => {
    resetNativeKdMemoryStoreForTests();
    resetSerperCreditStateForTests();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setSerperQuotaDbForTests(null);
  });

  it("1-4: enforces scoring invariance across projects, users, target domains, and GSC contexts", () => {
    const baseInput = makeMarketInput();
    const scoreA = evaluateMarketLevelNativeSerpV1(baseInput);
    const scoreB = evaluateMarketLevelNativeSerpV1(makeMarketInput());

    expect(scoreA).toEqual(scoreB);
    expect(scoreA.construct).toBe("general_market_level_competition");
    expect(scoreA.projectIndependent).toBe(true);
    expect(scoreA.oprIndependent).toBe(true);
    expect(scoreA.score).not.toBeNull();

    // Canonical contract & strict model input reject project, user, targetDomain, domainOwnership, and GSC fields
    for (const forbidden of [
      { projectId: "proj-1" },
      { userId: "user-1" },
      { targetDomain: "mysite.com" },
      { domainOwnership: "verified" },
      { gscProperty: "sc-domain:mysite.com" },
    ]) {
      expect(() =>
        marketLevelSerpV1InputSchema.parse({ ...baseInput, ...forbidden }),
      ).toThrow();
      expect(() =>
        canonicalMarketKdInputSchema.parse({
          keyword: "padel court builders",
          countryCode: "SA",
          languageCode: "en",
          modelVersion: NATIVE_KD_CANDIDATE_A_VERSION,
          ...forbidden,
        }),
      ).toThrow();
    }
  });

  it("5: guarantees OPR independence and bit-for-bit parity with frozen Candidate A", () => {
    const marketInput = makeMarketInput();
    const isolated = evaluateMarketLevelNativeSerpV1(marketInput);

    const withSyntheticOpr = evaluateStageANativeKdCandidates({
      ...marketInput,
      oprAsOf: "2026-12-01",
      oprDerivedUseAuthorized: true,
      items: marketInput.items.map((item, idx) => ({
        ...item,
        opr: {
          found: true,
          openPageRank: (idx + 1) * 0.9,
          globalRank: 1000 * (idx + 1),
          authorityWeightedReferringDomains: 500 - idx * 20,
          authorityScope: "registered_domain",
        },
      })),
    });

    expect(isolated.version).toBe(NATIVE_KD_CANDIDATE_A_VERSION);
    expect(isolated.score).toBe(withSyntheticOpr.candidateA.score);
    expect(isolated.contributions).toEqual(
      withSyntheticOpr.candidateA.contributions,
    );
    expect(isolated.evidenceConfidence01).toBe(
      withSyntheticOpr.candidateA.evidenceConfidence01,
    );
    expect("candidateB" in isolated).toBe(false);
    expect("oprDomainAuthority" in isolated).toBe(false);

    // Rejects OPR fields on isolated market-level entrypoint
    expect(() =>
      marketLevelSerpV1InputSchema.parse({
        ...marketInput,
        oprAsOf: "2026-12-01",
      }),
    ).toThrow();
    expect(() =>
      marketLevelSerpV1InputSchema.parse({
        ...marketInput,
        oprDerivedUseAuthorized: true,
      }),
    ).toThrow();
    expect(() =>
      marketLevelSerpV1InputSchema.parse({
        ...marketInput,
        items: [
          {
            ...marketInput.items[0],
            opr: {
              found: true,
              openPageRank: 5,
              globalRank: 100,
              authorityWeightedReferringDomains: 10,
              authorityScope: "registered_domain",
            },
          },
        ],
      }),
    ).toThrow();
  });

  it("6 & 8: isolates country/language/device/location/model in canonical cache keys", () => {
    expect(normalizeMarketKdKeyword("  أفضل   شركة\tتنظيف  ")).toBe(
      normalizeMarketKdKeyword("افضل شركة تنظيف"),
    );

    const k1 = buildCanonicalMarketKdCacheKey({
      keyword: "  أفضل   شركة تنظيف ",
      countryCode: "eg",
      languageCode: "AR",
      searchEngine: "google",
      device: "desktop",
      modelVersion: NATIVE_KD_CANDIDATE_A_VERSION,
    });
    const k2 = buildCanonicalMarketKdCacheKey({
      keyword: "افضل شركة تنظيف",
      countryCode: "EG",
      languageCode: "ar",
      searchEngine: "google",
      device: "desktop",
      modelVersion: NATIVE_KD_CANDIDATE_A_VERSION,
    });
    expect(k1.cacheKey).toBe(k2.cacheKey);
    expect(k1.scopeHashSha256).toBe(k2.scopeHashSha256);
    expect(k1.cacheKey).toContain(MARKET_LEVEL_KD_CONTRACT_VERSION);

    const kSa = buildCanonicalMarketKdCacheKey({
      keyword: "افضل شركة تنظيف",
      countryCode: "SA",
      languageCode: "ar",
      device: "desktop",
      modelVersion: NATIVE_KD_CANDIDATE_A_VERSION,
    });
    const kEn = buildCanonicalMarketKdCacheKey({
      keyword: "افضل شركة تنظيف",
      countryCode: "EG",
      languageCode: "en",
      device: "desktop",
      modelVersion: NATIVE_KD_CANDIDATE_A_VERSION,
    });
    const kMobile = buildCanonicalMarketKdCacheKey({
      keyword: "افضل شركة تنظيف",
      countryCode: "EG",
      languageCode: "ar",
      device: "mobile",
      modelVersion: NATIVE_KD_CANDIDATE_A_VERSION,
    });
    const kRiyadh = buildCanonicalMarketKdCacheKey({
      keyword: "افضل شركة تنظيف",
      countryCode: "SA",
      searchLocation: "Riyadh, Saudi Arabia",
      languageCode: "ar",
      device: "desktop",
      modelVersion: NATIVE_KD_CANDIDATE_A_VERSION,
    });

    expect(
      new Set([
        k1.cacheKey,
        kSa.cacheKey,
        kEn.cacheKey,
        kMobile.cacheKey,
        kRiyadh.cacheKey,
      ]).size,
    ).toBe(5);
  });

  it("7: produces deterministic outputs for identical frozen SERP snapshots and responds to SERP changes", () => {
    const snap = makeMarketInput();
    const first = evaluateMarketLevelNativeSerpV1(snap);
    const second = evaluateMarketLevelNativeSerpV1(structuredClone(snap));
    expect(first).toEqual(second);

    const weakerSerp = makeMarketInput({
      items: makeMarketSerpItems({
        title: "مقال عام غير مطابق",
        inferredResultIntent: "informational",
        pageStructure: {
          wordCount: 180,
          h1Text: "عنوان عام",
          h1Count: 0,
          h2Count: 0,
          hasCanonical: false,
          hasStructuredData: false,
          internalLinkCount: 1,
          externalLinkCount: 8,
        },
      }),
    });
    const weaker = evaluateMarketLevelNativeSerpV1(weakerSerp);
    expect(first.score).not.toBeNull();
    expect(weaker.score).not.toBeNull();
    expect(first.score!).toBeGreaterThan(weaker.score!);
  });

  it("9: preserves strict tenant authorization and org/project record isolation", async () => {
    const rec = makeSyntheticRetainedNativeKdRecord({
      organizationId: "org-tenant-a",
      projectId: "proj-tenant-a",
      locationCode: 2818,
      countryCode: "EG",
      languageCode: "ar",
      keyword: "تجهيز ملاعب بادل",
    });
    await NativeKdEvidenceRepository.saveRecord(rec);

    expect(
      isRetainedRecordUsable(rec, {
        organizationId: "org-tenant-b",
        projectId: "proj-tenant-a",
      }),
    ).toEqual({ usable: false, reason: "scope_mismatch" });

    expect(
      await NativeKdEvidenceRepository.getRecord({
        organizationId: "org-tenant-b",
        projectId: "proj-tenant-a",
        locationCode: 2818,
        languageCode: "ar",
        keyword: "تجهيز ملاعب بادل",
      }),
    ).toEqual({ status: "missing", record: null });

    expect(
      await NativeKdEvidenceRepository.getRecord({
        organizationId: "org-tenant-a",
        projectId: "proj-tenant-b",
        locationCode: 2818,
        languageCode: "ar",
        keyword: "تجهيز ملاعب بادل",
      }),
    ).toEqual({ status: "missing", record: null });
  });

  it("10: fails closed on missing SERP or page evidence without fabricating scores", async () => {
    const sparse = evaluateMarketLevelNativeSerpV1(
      makeMarketInput({ items: makeMarketSerpItems().slice(0, 4) }),
    );
    expect(sparse.score).toBeNull();
    expect(sparse.abstained).toBe(true);
    expect(sparse.abstentionReason).toBe("ABSTAIN_INSUFFICIENT_SERP_POSITIONS");

    const v2NoPages = evaluateNativeKdV2({
      keyword: "تجهيز ملاعب بادل في الرياض",
      locationCode: 2682,
      languageCode: "ar",
      declaredIntent: "commercial",
      serpObservedAt: "2026-12-10T10:00:00Z",
      serperDeviceProvenance: "verified_desktop",
      serpFeatureProvenance: {
        ads: "unverified",
        aiOverview: "not_returned",
        localPack: "unverified",
        shopping: "unverified",
        featuredSnippet: "not_returned",
        knowledgeGraph: "unverified",
      },
      oprAsOf: null,
      oprDerivedUseAuthorized: false,
      items: makeMarketSerpItems().map(
        ({ pageStructure: _ps, url, ...rest }) => ({
          ...rest,
          url: url ?? "",
        }),
      ),
    });
    expect(v2NoPages.serpV2.experimentalScore).toBeNull();
    expect(v2NoPages.serpV2.abstained).toBe(true);
    expect(v2NoPages.serpV2.abstentionReason).toBe(
      "ABSTAIN_INSUFFICIENT_PAGE_EVIDENCE",
    );

    const preview = await getExperimentalCompetitionPreview({
      operatorAccessConfirmed: true,
      organizationId: "org-empty",
      projectId: "proj-empty",
      keyword: "untracked keyword",
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(preview.status).toBe("unavailable");
    expect(preview.snapshot).toBeNull();
    expect(preview.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
  });

  it("11: enforces paid fallback budget protection and explicit spend confirmation", async () => {
    const created = createDisposableSerperDb();
    setSerperQuotaDbForTests(created.db as never);
    try {
      vi.spyOn(
        kdSettingsService,
        "getKeywordDifficultySettingsView",
      ).mockResolvedValue({
        source: "default",
        contract: {} as never,
        engineCStatus: "inactive_blocked",
        activationAllowed: false,
        writtenConfirmationReceived: false,
        billingExposureSummary: {
          protectiveBlockActive: true,
          confirmedPilotSpend: 0,
          uncertainDispatchHold: 0,
          combinedConservativeExposure: 0,
          note: "test",
        },
        licensingState: {
          writtenConfirmationReceived: false,
          summary: "blocked",
          blockedGates: [],
        },
        validationPlan: {} as never,
        noteActiveProviderBudgetsUntouched: true,
        nativeKd: kdSettingsService.createDefaultNativeKdConfig(),
      });
      vi.spyOn(
        serpProviderSettingsService,
        "resolveEffectiveSerpProviderConfig",
      ).mockResolvedValue({
        provider: "serper",
        source: "project",
        enabled: true,
        configured: true,
        apiKey: "serper-test-key",
        creditSettings: {
          dailyLimit: 10,
          monthlyLimit: 100,
          maxRequestsPerAction: 5,
        },
      } as never);

      const serperFetch = vi.fn<typeof fetch>();
      const blockedResult = await calculateNativeKdBatch(
        {
          organizationId: "org-budget",
          projectId: "proj-budget",
          locationCode: 2818,
          languageCode: "ar",
          items: [{ keyword: "تجهيز ملاعب" }],
          confirmQuotaSpend: true,
        },
        { serperFetchFn: serperFetch },
      );
      expect(blockedResult.outcomes[0]?.status).toBe("blocked");
      expect(serperFetch).not.toHaveBeenCalled();

      vi.spyOn(
        kdSettingsService,
        "getKeywordDifficultySettingsView",
      ).mockResolvedValue({
        source: "project",
        contract: {} as never,
        engineCStatus: "inactive_blocked",
        activationAllowed: false,
        writtenConfirmationReceived: false,
        billingExposureSummary: {
          protectiveBlockActive: true,
          confirmedPilotSpend: 0,
          uncertainDispatchHold: 0,
          combinedConservativeExposure: 0,
          note: "test",
        },
        licensingState: {
          writtenConfirmationReceived: false,
          summary: "blocked",
          blockedGates: [],
        },
        validationPlan: {} as never,
        noteActiveProviderBudgetsUntouched: true,
        nativeKd: {
          ...kdSettingsService.createDefaultNativeKdConfig(),
          mode: "experimental_serp_only",
          manualCalculationEnabled: true,
        },
      });

      const est = await estimateNativeKdQuota({
        organizationId: "org-budget",
        projectId: "proj-budget",
        locationCode: 2818,
        languageCode: "ar",
        items: [{ keyword: "تجهيز ملاعب" }],
      });
      expect(est.requiresConfirmation).toBe(true);
      expect(est.estimatedMaxOprDomains).toBe(0);

      await expect(
        calculateNativeKdBatch(
          {
            organizationId: "org-budget",
            projectId: "proj-budget",
            locationCode: 2818,
            languageCode: "ar",
            items: [{ keyword: "تجهيز ملاعب" }],
            confirmQuotaSpend: false,
          },
          { serperFetchFn: serperFetch },
        ),
      ).rejects.toThrow(/Explicit operator confirmation required/);
      expect(serperFetch).not.toHaveBeenCalled();
    } finally {
      created.sqlite.close();
    }
  });

  it("12: isolates unauthorized scoring branches and blocks OPR-enhanced or validated activation", async () => {
    expect(
      NATIVE_KD_LICENSING_DECISION.openPageRank.oprDerivedScoringAllowed,
    ).toBe(false);
    await expect(
      kdSettingsService.saveKeywordDifficultySettings({
        organizationId: "org-1",
        patch: { nativeKd: { mode: "experimental_opr_enhanced" } },
      }),
    ).rejects.toThrow(/licensing_unresolved_derived_scoring_gated/);

    await expect(
      kdSettingsService.saveKeywordDifficultySettings({
        organizationId: "org-1",
        patch: { nativeKd: { mode: "validated" } },
      }),
    ).rejects.toThrow(/inactive_blocked/);
  });

  it("13: preserves SAM prompt guardrails and outbound AI redaction for restricted fields", () => {
    const prompt = buildSamSystemPrompt(
      {
        projectId: "proj-1",
        projectName: "Market Test",
        domain: "example.com",
        locationCode: 2818,
        languageCode: "ar",
      },
      { memoryIsEmpty: false },
    );
    expect(prompt).toContain("Engine C remains inactive_blocked");
    expect(prompt).toContain("activationAllowed: false");
    expect(prompt).toContain("numericKd: null");
    expect(prompt).toMatch(
      /never describe experimental competition scores as validated Keyword Difficulty/,
    );

    const safeSummary = buildSafeNativeKdAvailabilitySummary({
      available: true,
    });
    expect(safeSummary.engineCStatus).toBe("inactive_blocked");
    expect(safeSummary.numericKd).toBeNull();
    expect(safeSummary.externalAiTransmissionEligible).toBe(false);

    const sanitized = sanitizeOutboundAiValue({
      keyword: "padel court",
      experimentalScore: 71.25,
      oprScore: 6.4,
      contributions: [{ feature: "titleRelevance01", weightedPoints: 20 }],
      competitorBreakdown: [{ rank: 1, domain: "example.com" }],
    });
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain("71.25");
    expect(serialized).not.toContain("6.4");
    expect(serialized).not.toContain("weightedPoints");
  });

  it("14: enforces Engine C inactive_blocked across all resolution, scoring, and settings surfaces", async () => {
    const marketResult = evaluateMarketLevelNativeSerpV1(makeMarketInput());
    expect(marketResult.isValidatedKd).toBe(false);
    expect(marketResult.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });

    expect(MARKET_LEVEL_KD_ENGINE_C_PIN).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
      isValidatedKd: false,
    });

    const engines = assembleSeparatedKdEngines(
      resolveDirectProviderKd({
        keyword: "padel court",
        locationCode: 2818,
        languageCode: "en",
        device: "desktop",
      }),
    );
    expect(engines.engineC.status).toBe("inactive_blocked");
    expect(engines.engineC.activationAllowed).toBe(false);
    expect(engines.engineC.numericKd).toBeNull();

    const settingsView =
      await kdSettingsService.getKeywordDifficultySettingsView({
        organizationId: "org-gate",
      });
    expect(settingsView.engineCStatus).toBe("inactive_blocked");
    expect(settingsView.activationAllowed).toBe(false);
  });
});
