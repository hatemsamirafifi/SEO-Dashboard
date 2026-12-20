import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const { r2Store } = vi.hoisted(() => ({
  r2Store: new Map<string, unknown>(),
}));

vi.mock("@/server/lib/r2-cache", () => ({
  hasR2Binding: vi.fn(() => true),
  getCached: vi.fn(async (key: string) => r2Store.get(key) ?? null),
  setCached: vi.fn(async (key: string, value: unknown) => {
    r2Store.set(key, value);
  }),
  deleteCached: vi.fn(async (key: string) => {
    r2Store.delete(key);
  }),
}));

vi.mock("@/server/lib/seo-data/providers/ssrf-guard", () => ({
  isCrawlTargetBlocked: vi.fn(async () => false),
}));

vi.mock(
  "@/server/features/settings/services/KeywordDifficultySettingsService",
  async (importOriginal) => {
    const actual = await importOriginal<typeof kdSettingsTypes>();
    return {
      ...actual,
      getKeywordDifficultySettingsView: vi.fn(),
    };
  },
);

vi.mock(
  "@/server/features/settings/services/SerpProviderSettingsService",
  async (importOriginal) => {
    const actual = await importOriginal<typeof serpProviderTypes>();
    return {
      ...actual,
      resolveEffectiveSerpProviderConfig: vi.fn(),
    };
  },
);

vi.mock("@/server/lib/serper/credits", async (importOriginal) => {
  const actual = await importOriginal<typeof serperCreditsTypes>();
  return {
    ...actual,
    enforceSerperRateSpacing: vi.fn(async () => {}),
  };
});

import type * as kdSettingsTypes from "@/server/features/settings/services/KeywordDifficultySettingsService";
import type * as serpProviderTypes from "@/server/features/settings/services/SerpProviderSettingsService";
import type * as serperCreditsTypes from "@/server/lib/serper/credits";
import * as serperSchema from "@/db/serper.schema";
import * as kdSettingsService from "@/server/features/settings/services/KeywordDifficultySettingsService";
import * as serpProviderSettingsService from "@/server/features/settings/services/SerpProviderSettingsService";
import {
  NativeKdEvidenceRepository,
  resetNativeKdMemoryStoreForTests,
} from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import {
  calculateNativeKdBatch,
  estimateNativeKdQuota,
} from "@/server/features/keywords/services/native-kd-calculation";
import {
  buildSerperAccountHash,
  getSerperAccountAndOrgSpendAsync,
  resetSerperCreditStateForTests,
} from "@/server/lib/serper/credits";
import { setSerperQuotaDbForTests } from "@/server/lib/serper/quotaRepository";
import { MARKET_LEVEL_KD_ENGINE_C_PIN } from "./market-level-kd-contract";
import {
  buildCanonicalMarketKdEvidenceIdentity,
  buildGovernedMarketCacheStorageKey,
  buildSingleFlightMarketKey,
  createMarketKdCacheEnvelope,
  MARKET_KD_EVIDENCE_SCHEMA_VERSION,
  MARKET_KD_PROVIDER_SHARING_CAPABILITIES,
  resolveMarketKdProviderSharingGate,
  validateMarketKdCacheEnvelope,
  type MarketKdAuthorizationIdentity,
} from "./market-level-cache-policy";
import {
  FORBIDDEN_MARKET_KD_AUTHORITY_FIELDS,
  MarketKdIsolationError,
  projectSafeMarketKdPublicPayload,
  runMarketLevelNativeSerpV1Guarded,
} from "./market-level-runtime-guard";
import type { NativeKdRetainedRecord } from "./native-kd-governance";
import { makeSyntheticRetainedNativeKdRecord } from "./native-kd-synthetic-fixtures";
import {
  evaluateMarketLevelNativeSerpV1,
  evaluateStageANativeKdCandidates,
  type MarketLevelSerpV1Input,
} from "./stage-a-native-kd-models";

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

function makeEvidenceInput(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    keyword: "padel court builders",
    countryCode: "EG",
    searchLocation: null,
    languageCode: "en",
    searchEngine: "google",
    device: "desktop",
    serpEvidenceTimestamp: "2026-12-10T10:00:00Z",
    modelVersion: "native_serp_competition_v1",
    providerCompatibilityId: "serper_html_v1",
    evidenceSchemaVersion: MARKET_KD_EVIDENCE_SCHEMA_VERSION,
    freshnessPolicyId: "bounded_local_7d",
    snapshotIdentity: "live_window",
    ...overrides,
  };
}

function makeIdentity(overrides: Record<string, unknown> = {}) {
  return buildCanonicalMarketKdEvidenceIdentity(makeEvidenceInput(overrides));
}

function makeRecord(
  overrides?: Partial<NativeKdRetainedRecord>,
): NativeKdRetainedRecord {
  return makeSyntheticRetainedNativeKdRecord({
    organizationId: "org-a",
    projectId: "proj-a",
    ...overrides,
  });
}

function organicSix() {
  return [
    { position: 1, link: "https://one.example/a", title: "One" },
    { position: 2, link: "https://two.example/b", title: "Two" },
    { position: 3, link: "https://three.example/c", title: "Three" },
    { position: 4, link: "https://four.example/d", title: "Four" },
    { position: 5, link: "https://five.example/e", title: "Five" },
    { position: 6, link: "https://six.example/f", title: "Six" },
  ];
}

function successSerperResponse(): Response {
  return new Response(JSON.stringify({ organic: organicSix(), credits: 1 }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function buildMockSerperFetch() {
  return vi.fn<typeof fetch>(async () => successSerperResponse());
}

function buildRawSerperFetch(payload: unknown, status = 200) {
  return vi.fn<typeof fetch>(async () => {
    const body =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    return new Response(body, {
      status,
      headers: { "content-type": "application/json" },
    });
  });
}

function buildMockCrawlFetch() {
  return vi.fn<typeof fetch>(async (url) => {
    const target =
      typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (target.endsWith("/robots.txt")) {
      return new Response("User-agent: *\nAllow: /\n", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }
    return new Response(
      `<!doctype html><html><head><title>Synthetic Turf Contractors Comparison</title><link rel="canonical" href="${target}"><script type="application/ld+json">{"@type":"WebPage"}</script></head><body><h1>Synthetic Turf Contractors Guide</h1><h2>Cost Factors</h2><p>${" turf installation details ".repeat(80)}</p><a href="/about">About</a><a href="https://external-ref.example/guide">Ref</a></body></html>`,
      {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      },
    );
  });
}

describe("Market-Level KD Cache Architecture, Safe Migration, and OPR Runtime Isolation", () => {
  let sqlite: DatabaseSync;
  const ORG_KEY = "serper-org-key-0001";
  const PROJ_A_KEY = "serper-proj-a-key-0002";
  const PROJ_B_KEY = "serper-proj-b-key-0003";

  function setupDefaultSettings() {
    vi.mocked(
      kdSettingsService.getKeywordDifficultySettingsView,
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
        note: "Test stub",
      },
      licensingState: {
        writtenConfirmationReceived: false,
        summary: "Test stub",
        blockedGates: [],
      },
      validationPlan: {} as never,
      noteActiveProviderBudgetsUntouched: true,
      nativeKd: {
        ...kdSettingsService.createDefaultNativeKdConfig(),
        mode: "experimental_serp_only",
        manualCalculationEnabled: true,
        retentionPolicyId: "bounded_local_7d",
        evidenceFreshnessHours: 168,
      },
    });
  }

  function setupSerperConfig(overrides: Record<string, unknown> = {}) {
    vi.mocked(
      serpProviderSettingsService.resolveEffectiveSerpProviderConfig,
    ).mockResolvedValue({
      provider: "serper",
      source: "organization",
      enabled: true,
      configured: true,
      apiKey: ORG_KEY,
      creditSettings: {
        dailyLimit: 50,
        monthlyLimit: 500,
        maxRequestsPerAction: 20,
      },
      ...overrides,
    } as never);
  }

  beforeEach(() => {
    r2Store.clear();
    vi.clearAllMocks();
    resetNativeKdMemoryStoreForTests();
    resetSerperCreditStateForTests();
    const created = createDisposableSerperDb();
    sqlite = created.sqlite;
    setSerperQuotaDbForTests(created.db as never);
    setupDefaultSettings();
    setupSerperConfig();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setSerperQuotaDbForTests(null);
    sqlite.close();
  });

  it("1) preserves cross-project and cross-user score invariance through the guarded evaluator", () => {
    const input = makeMarketInput();
    const direct = evaluateMarketLevelNativeSerpV1(input);
    const guardedA = runMarketLevelNativeSerpV1Guarded(input, {
      authorityMode: "serp_only",
    });
    const guardedB = runMarketLevelNativeSerpV1Guarded(structuredClone(input), {
      authorityMode: "serp_only",
    });

    expect(guardedA).toEqual(guardedB);
    expect(guardedA).toEqual(direct);
    expect(guardedA.score).not.toBeNull();
    expect(guardedA.oprIndependent).toBe(true);
    expect(guardedA.projectIndependent).toBe(true);
    expect(guardedA.construct).toBe("general_market_level_competition");
  });

  it("2) isolates market, language, device, and search location dimensions", () => {
    const egArDesktop = makeIdentity({
      countryCode: "EG",
      languageCode: "ar",
      device: "desktop",
      searchLocation: null,
    });
    const saArDesktop = makeIdentity({
      countryCode: "SA",
      languageCode: "ar",
      device: "desktop",
      searchLocation: null,
    });
    const egEnDesktop = makeIdentity({
      countryCode: "EG",
      languageCode: "en",
      device: "desktop",
      searchLocation: null,
    });
    const egArMobile = makeIdentity({
      countryCode: "EG",
      languageCode: "ar",
      device: "mobile",
      searchLocation: null,
    });
    const egArRiyadh = makeIdentity({
      countryCode: "EG",
      languageCode: "ar",
      device: "desktop",
      searchLocation: "Riyadh, Saudi Arabia",
    });

    const identities = [
      egArDesktop,
      saArDesktop,
      egEnDesktop,
      egArMobile,
      egArRiyadh,
    ];
    expect(new Set(identities.map((i) => i.evidenceHashSha256)).size).toBe(5);
    expect(new Set(identities.map((i) => i.canonicalMarketCacheKey)).size).toBe(
      5,
    );

    const arabic = evaluateMarketLevelNativeSerpV1(makeMarketInput());
    const english = evaluateMarketLevelNativeSerpV1(
      makeMarketInput({
        keyword: "padel court builders",
        languageCode: "en",
        locationCode: 2818,
      }),
    );
    expect(arabic.locationCode).toBe(2682);
    expect(arabic.languageCode).toBe("ar");
    expect(english.locationCode).toBe(2818);
    expect(english.languageCode).toBe("en");
    expect(arabic.version).toBe(english.version);
  });

  it("3) prevents cache-key collisions across every identity dimension", () => {
    const base = makeIdentity();
    const normalizedEquivalent = makeIdentity({
      keyword: "  PADEL   COURT BUILDERS ",
    });
    expect(normalizedEquivalent.evidenceHashSha256).toBe(
      base.evidenceHashSha256,
    );

    const variations: Record<string, unknown>[] = [
      { keyword: "padel court builder" },
      { countryCode: "SA" },
      { searchLocation: "Riyadh, Saudi Arabia" },
      { languageCode: "ar" },
      { device: "mobile" },
      { serpEvidenceTimestamp: "2026-12-11T10:00:00Z" },
      { modelVersion: "native_serp_competition_v2" },
      { providerCompatibilityId: "serper_opr_html_v1" },
      { freshnessPolicyId: "bounded_local_30d" },
      { snapshotIdentity: "cached_snapshot_v1" },
    ];
    for (const variation of variations) {
      const variant = makeIdentity(variation);
      expect(variant.evidenceHashSha256).not.toBe(base.evidenceHashSha256);
      expect(variant.evidenceIdentityKey).not.toBe(base.evidenceIdentityKey);
    }

    // searchEngine and evidenceSchemaVersion are strict literals: alternative
    // values are rejected fail-closed rather than colliding.
    expect(() => makeIdentity({ searchEngine: "bing" })).toThrow();
    expect(() =>
      makeIdentity({ evidenceSchemaVersion: "market_kd_evidence_v1" }),
    ).toThrow();
    expect(() => makeIdentity({ projectId: "proj-a" })).toThrow(
      /forbidden fields/i,
    );
  });

  it("4) enforces tenant authorization and cross-organization isolation on tenant_scoped cache entries", async () => {
    const identity = makeIdentity();
    const authA: MarketKdAuthorizationIdentity = {
      organizationId: "org-a",
      projectId: "proj-a",
      credentialAccountHash: buildSerperAccountHash(ORG_KEY),
    };
    const recordA = makeRecord({
      organizationId: "org-a",
      projectId: "proj-a",
      keyword: identity.normalizedKeyword,
    });
    const saved = await NativeKdEvidenceRepository.saveMarketCacheRecord({
      evidenceIdentity: identity,
      authorization: authA,
      providers: ["serper", "public_html_structure"],
      storageScope: "tenant_scoped",
      credentialSource: "organization",
      record: recordA,
      writeLegacyShadow: true,
    });
    expect(saved.persisted).toBe(true);
    expect(saved.storageScope).toBe("tenant_scoped");
    expect(saved.cacheKey).not.toBeNull();

    const envelope = r2Store.get(saved.cacheKey as string) as Record<
      string,
      unknown
    >;
    const authB: MarketKdAuthorizationIdentity = {
      organizationId: "org-b",
      projectId: "proj-b",
      credentialAccountHash: buildSerperAccountHash(ORG_KEY),
    };
    const crossOrgValidation = validateMarketKdCacheEnvelope(envelope, {
      evidenceIdentity: identity,
      authorization: authB,
      providers: ["serper", "public_html_structure"],
      credentialSource: "organization",
    });
    expect(crossOrgValidation.ok).toBe(false);
    if (!crossOrgValidation.ok) {
      expect(crossOrgValidation.rejectionReason).toContain(
        "Tenant/credential authorization mismatch",
      );
    }

    const wrongCredentialValidation = validateMarketKdCacheEnvelope(envelope, {
      evidenceIdentity: identity,
      authorization: {
        ...authA,
        credentialAccountHash: buildSerperAccountHash(PROJ_A_KEY),
      },
      providers: ["serper", "public_html_structure"],
      credentialSource: "organization",
    });
    expect(wrongCredentialValidation.ok).toBe(false);

    const legacyScopeForB = {
      organizationId: "org-b",
      projectId: "proj-b",
      locationCode: 2818 as const,
      languageCode: "en" as const,
      keyword: identity.normalizedKeyword,
    };
    const crossOrgRead = await NativeKdEvidenceRepository.getMarketCacheRecord({
      evidenceIdentity: identity,
      authorization: authB,
      providers: ["serper", "public_html_structure"],
      storageScope: "tenant_scoped",
      credentialSource: "organization",
      legacyScope: legacyScopeForB,
    });
    expect(crossOrgRead.status).toBe("missing");
    expect(crossOrgRead.record).toBeNull();

    const ownRead = await NativeKdEvidenceRepository.getMarketCacheRecord({
      evidenceIdentity: identity,
      authorization: authA,
      providers: ["serper", "public_html_structure"],
      storageScope: "tenant_scoped",
      credentialSource: "organization",
      legacyScope: {
        organizationId: "org-a",
        projectId: "proj-a",
        locationCode: 2818,
        languageCode: "en",
        keyword: identity.normalizedKeyword,
      },
    });
    expect(ownRead.status).toBe("fresh");
    expect(ownRead.source).toBe("market_v2_cache");
    expect(ownRead.record?.organizationId).toBe("org-a");
  });

  it("5) isolates project-scoped credentials into project_scoped keys and separate flight keys", () => {
    const identity = makeIdentity();
    const projectGate = resolveMarketKdProviderSharingGate({
      providers: ["serper", "public_html_structure"],
      credentialSource: "project",
      requestedScope: "tenant_scoped",
    });
    const orgGate = resolveMarketKdProviderSharingGate({
      providers: ["serper", "public_html_structure"],
      credentialSource: "organization",
      requestedScope: "tenant_scoped",
    });
    expect(projectGate.cacheAllowed).toBe(true);
    expect(projectGate.effectiveScope).toBe("project_scoped");
    expect(projectGate.maxAllowedScope).toBe("project_scoped");
    expect(orgGate.cacheAllowed).toBe(true);
    expect(orgGate.effectiveScope).toBe("tenant_scoped");
    expect(orgGate.maxAllowedScope).toBe("tenant_scoped");

    const baseAuth = {
      organizationId: "org-a",
      projectId: "proj-a",
      credentialAccountHash: buildSerperAccountHash(ORG_KEY),
    };
    const orgKey = buildGovernedMarketCacheStorageKey({
      evidenceIdentity: identity,
      authorization: baseAuth,
      storageScope: orgGate.effectiveScope,
    });
    const projectKey = buildGovernedMarketCacheStorageKey({
      evidenceIdentity: identity,
      authorization: {
        ...baseAuth,
        credentialAccountHash: buildSerperAccountHash(PROJ_A_KEY),
      },
      storageScope: projectGate.effectiveScope,
    });
    expect(projectKey).not.toBe(orgKey);
    expect(projectKey).toContain(":proj=");
    expect(orgKey).toContain(":tenant:org=");

    const orgFlight = buildSingleFlightMarketKey({
      evidenceIdentity: identity,
      authorization: baseAuth,
      storageScope: orgGate.effectiveScope,
    });
    const projectFlight = buildSingleFlightMarketKey({
      evidenceIdentity: identity,
      authorization: {
        ...baseAuth,
        credentialAccountHash: buildSerperAccountHash(PROJ_A_KEY),
      },
      storageScope: projectGate.effectiveScope,
    });
    expect(projectFlight).not.toBe(orgFlight);
    expect(orgFlight.startsWith("market-kd:v2:flight:")).toBe(true);
    expect(projectFlight.startsWith("market-kd:v2:flight:")).toBe(true);
  });

  it("6) hard-blocks global sharing and fails closed for unapproved provider capabilities", () => {
    expect(
      MARKET_KD_PROVIDER_SHARING_CAPABILITIES.serper
        ?.crossTenantGlobalSharingAllowed,
    ).toBe(false);
    expect(
      MARKET_KD_PROVIDER_SHARING_CAPABILITIES.serper
        ?.writtenLicensingConfirmationReceived,
    ).toBe(false);
    expect(
      MARKET_KD_PROVIDER_SHARING_CAPABILITIES.serper?.maxStorageScope,
    ).toBe("tenant_scoped");

    const serperGlobal = resolveMarketKdProviderSharingGate({
      providers: ["serper"],
      credentialSource: "organization",
      requestedScope: "global_shared",
    });
    expect(serperGlobal.cacheAllowed).toBe(false);
    expect(serperGlobal.effectiveScope).toBe("prohibited");
    expect(serperGlobal.globalSharingPermitted).toBe(false);
    expect(serperGlobal.maxAllowedScope).toBe("prohibited");
    expect(serperGlobal.globalSharingBlockedReason).toContain("serper");

    const fallbackTenant = resolveMarketKdProviderSharingGate({
      providers: ["serper", "public_html_structure"],
      credentialSource: "organization",
      requestedScope: "global_shared",
      allowFallbackToTenantScope: true,
    });
    expect(fallbackTenant.cacheAllowed).toBe(true);
    expect(fallbackTenant.effectiveScope).toBe("tenant_scoped");
    expect(fallbackTenant.globalSharingPermitted).toBe(false);
    expect(fallbackTenant.maxAllowedScope).toBe("tenant_scoped");

    const fallbackProject = resolveMarketKdProviderSharingGate({
      providers: ["serper", "public_html_structure"],
      credentialSource: "project",
      requestedScope: "global_shared",
      allowFallbackToTenantScope: true,
    });
    expect(fallbackProject.cacheAllowed).toBe(true);
    expect(fallbackProject.effectiveScope).toBe("project_scoped");
    expect(fallbackProject.maxAllowedScope).toBe("project_scoped");

    const fallbackCappedByStrictest = resolveMarketKdProviderSharingGate({
      providers: ["serper", "dataforseo"],
      credentialSource: "organization",
      requestedScope: "global_shared",
      allowFallbackToTenantScope: true,
    });
    expect(fallbackCappedByStrictest.cacheAllowed).toBe(true);
    expect(fallbackCappedByStrictest.maxAllowedScope).toBe("project_scoped");
    expect(fallbackCappedByStrictest.effectiveScope).toBe("project_scoped");

    const failClosedInputs: string[][] = [
      [],
      ["unknown_provider"],
      ["open_page_rank"],
      ["seranking"],
      ["mangools"],
      ["google_ads"],
    ];
    for (const providers of failClosedInputs) {
      const gate = resolveMarketKdProviderSharingGate({
        providers,
        credentialSource: "organization",
        requestedScope: "tenant_scoped",
        allowFallbackToTenantScope: true,
      });
      expect(gate.cacheAllowed).toBe(false);
      expect(gate.effectiveScope).toBe("prohibited");
      expect(gate.maxAllowedScope).toBe("prohibited");
      expect(gate.globalSharingPermitted).toBe(false);
    }

    expect(
      MARKET_KD_PROVIDER_SHARING_CAPABILITIES.dataforseo
        ?.paidFallbackRequiresExplicitBudgetAuth,
    ).toBe(true);
  });

  it("7a) dual-writes v2 plus legacy shadow, falls back non-destructively, and honors rollbackToLegacyOnly", async () => {
    const identity = makeIdentity();
    const authorization: MarketKdAuthorizationIdentity = {
      organizationId: "org-a",
      projectId: "proj-a",
      credentialAccountHash: buildSerperAccountHash(ORG_KEY),
    };
    const record = makeRecord({
      keyword: identity.normalizedKeyword,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const legacyScope = {
      organizationId: "org-a",
      projectId: "proj-a",
      locationCode: 2818 as const,
      languageCode: "en" as const,
      keyword: identity.normalizedKeyword,
    };
    const common = {
      evidenceIdentity: identity,
      authorization,
      providers: ["serper", "public_html_structure"],
      storageScope: "tenant_scoped" as const,
      credentialSource: "organization" as const,
      legacyScope,
    };
    const saved = await NativeKdEvidenceRepository.saveMarketCacheRecord({
      ...common,
      record,
      writeLegacyShadow: true,
    });
    expect(saved.persisted).toBe(true);
    expect(saved.reason).toContain("legacy shadow retained");
    expect(saved.cacheKey).not.toBeNull();

    const v2Hit = await NativeKdEvidenceRepository.getMarketCacheRecord(common);
    expect(v2Hit.status).toBe("fresh");
    expect(v2Hit.source).toBe("market_v2_cache");
    expect(v2Hit.storageScope).toBe("tenant_scoped");
    expect(v2Hit.record?.keyword).toBe(identity.normalizedKeyword);

    const rollbackHit = await NativeKdEvidenceRepository.getMarketCacheRecord({
      ...common,
      rollbackToLegacyOnly: true,
    });
    expect(rollbackHit.status).toBe("fresh");
    expect(rollbackHit.source).toBe("legacy_project_cache");
    expect(rollbackHit.storageScope).toBe("project_scoped");
    expect(rollbackHit.cacheKey).toBeNull();
    expect(rollbackHit.record?.projectId).toBe("proj-a");

    // Legacy-only record (not yet migrated): v2 miss falls back to legacy
    // project_scoped without promoting to global_shared or across projects.
    const legacyIdentity = makeIdentity({ keyword: "legacy only keyword" });
    const legacyRecord = makeRecord({
      keyword: "legacy only keyword",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const savedLegacy =
      await NativeKdEvidenceRepository.saveRecord(legacyRecord);
    expect(savedLegacy.persisted).toBe(true);
    const legacyRequest = {
      evidenceIdentity: legacyIdentity,
      authorization,
      providers: ["serper", "public_html_structure"] as const,
      storageScope: "tenant_scoped" as const,
      credentialSource: "organization" as const,
      legacyScope: {
        organizationId: "org-a",
        projectId: "proj-a",
        locationCode: 2818 as const,
        languageCode: "en" as const,
        keyword: "legacy only keyword",
      },
    };
    const fallback =
      await NativeKdEvidenceRepository.getMarketCacheRecord(legacyRequest);
    expect(fallback.status).toBe("fresh");
    expect(fallback.source).toBe("legacy_project_cache");
    expect(fallback.storageScope).toBe("project_scoped");
    expect(fallback.storageScope).not.toBe("global_shared");

    const secondFallback =
      await NativeKdEvidenceRepository.getMarketCacheRecord(legacyRequest);
    expect(secondFallback.source).toBe("legacy_project_cache");
    expect(secondFallback.storageScope).toBe("project_scoped");

    const crossProjectLegacy =
      await NativeKdEvidenceRepository.getMarketCacheRecord({
        ...legacyRequest,
        authorization: {
          ...authorization,
          projectId: "proj-other",
        },
        legacyScope: {
          ...legacyRequest.legacyScope,
          projectId: "proj-other",
        },
      });
    expect(crossProjectLegacy.status).toBe("missing");
    expect(crossProjectLegacy.record).toBeNull();

    // writeLegacyShadow: false writes v2 only; rollback path finds nothing.
    const v2OnlyIdentity = makeIdentity({ keyword: "v2 only keyword" });
    const v2OnlyRecord = makeRecord({
      keyword: "v2 only keyword",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const v2OnlyCommon = {
      ...common,
      evidenceIdentity: v2OnlyIdentity,
      legacyScope: {
        ...common.legacyScope,
        keyword: "v2 only keyword",
      },
    };
    const v2Only = await NativeKdEvidenceRepository.saveMarketCacheRecord({
      ...v2OnlyCommon,
      record: v2OnlyRecord,
      writeLegacyShadow: false,
    });
    expect(v2Only.persisted).toBe(true);
    expect(v2Only.reason).toContain("governed market v2 cache");
    const v2OnlyMatch =
      await NativeKdEvidenceRepository.getMarketCacheRecord(v2OnlyCommon);
    expect(v2OnlyMatch.source).toBe("market_v2_cache");
    const v2OnlyRollback =
      await NativeKdEvidenceRepository.getMarketCacheRecord({
        ...v2OnlyCommon,
        rollbackToLegacyOnly: true,
      });
    expect(v2OnlyRollback.status).toBe("missing");
    expect(v2OnlyRollback.record).toBeNull();
  });

  it("7b) rejects tampered, mismatched, expired, revoked, and invalid-Engine-C envelopes", () => {
    const identity = makeIdentity();
    const authorization: MarketKdAuthorizationIdentity = {
      organizationId: "org-a",
      projectId: "proj-a",
      credentialAccountHash: buildSerperAccountHash(ORG_KEY),
    };
    const record = makeRecord({
      keyword: identity.normalizedKeyword,
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const envelope = createMarketKdCacheEnvelope({
      evidenceIdentity: identity,
      authorization,
      storageScope: "tenant_scoped",
      providers: ["serper", "public_html_structure"],
      record,
    });
    const expected = {
      evidenceIdentity: identity,
      authorization,
      providers: ["serper", "public_html_structure"] as const,
      credentialSource: "organization" as const,
    };
    expect(validateMarketKdCacheEnvelope(envelope, expected).ok).toBe(true);

    const tamperedDigest = validateMarketKdCacheEnvelope(
      { ...envelope, provenanceDigestSha256: "0".repeat(64) },
      expected,
    );
    expect(tamperedDigest.ok).toBe(false);
    if (!tamperedDigest.ok) {
      expect(tamperedDigest.rejectionReason).toContain(
        "Provenance digest mismatch",
      );
    }

    const tamperedRecord = validateMarketKdCacheEnvelope(
      {
        ...envelope,
        record: { ...envelope.record, experimentalScore: 99.99 },
      },
      expected,
    );
    expect(tamperedRecord.ok).toBe(false);
    if (!tamperedRecord.ok) {
      expect(tamperedRecord.rejectionReason).toContain(
        "Provenance digest mismatch",
      );
    }

    const mismatchedIdentity = validateMarketKdCacheEnvelope(envelope, {
      ...expected,
      evidenceIdentity: makeIdentity({ keyword: "different keyword" }),
    });
    expect(mismatchedIdentity.ok).toBe(false);
    if (!mismatchedIdentity.ok) {
      expect(mismatchedIdentity.rejectionReason).toContain(
        "Evidence identity mismatch",
      );
    }

    const expiredRecord = makeRecord({
      keyword: identity.normalizedKeyword,
      expiresAt: "2026-12-10T10:00:00.000Z",
    });
    const expiredEnvelope = createMarketKdCacheEnvelope({
      evidenceIdentity: identity,
      authorization,
      storageScope: "tenant_scoped",
      providers: ["serper", "public_html_structure"],
      record: expiredRecord,
      now: new Date("2026-12-10T09:00:00Z"),
    });
    const expired = validateMarketKdCacheEnvelope(expiredEnvelope, {
      ...expected,
      now: new Date("2026-12-10T11:00:00Z"),
    });
    expect(expired.ok).toBe(false);
    if (!expired.ok) {
      expect(expired.rejectionReason).toContain("Envelope has expired");
    }

    const revoked = validateMarketKdCacheEnvelope(
      { ...envelope, revokedAt: "2026-12-10T09:00:00.000Z" },
      expected,
    );
    expect(revoked.ok).toBe(false);
    if (!revoked.ok) {
      expect(revoked.rejectionReason).toContain("Envelope has been revoked");
    }

    const invalidEngineC = validateMarketKdCacheEnvelope(
      {
        ...envelope,
        record: {
          ...envelope.record,
          engineCState: {
            status: "active",
            activationAllowed: true,
            numericKd: 72,
          },
        },
      },
      expected,
    );
    expect(invalidEngineC.ok).toBe(false);
  });

  it("7c) revokes and purges both the v2 envelope and legacy shadow", async () => {
    const authorization: MarketKdAuthorizationIdentity = {
      organizationId: "org-a",
      projectId: "proj-a",
      credentialAccountHash: buildSerperAccountHash(ORG_KEY),
    };
    const makeInput = async (keyword: string) => {
      const identity = makeIdentity({ keyword });
      const record = makeRecord({
        keyword,
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
      const input = {
        evidenceIdentity: identity,
        authorization,
        providers: ["serper", "public_html_structure"] as const,
        storageScope: "tenant_scoped" as const,
        credentialSource: "organization" as const,
        legacyScope: {
          organizationId: "org-a",
          projectId: "proj-a",
          locationCode: 2818 as const,
          languageCode: "en" as const,
          keyword,
        },
      };
      const saved = await NativeKdEvidenceRepository.saveMarketCacheRecord({
        ...input,
        record,
        writeLegacyShadow: true,
      });
      return { input, saved };
    };

    const revokeTarget = await makeInput("revoke both layers keyword");
    const revoked = await NativeKdEvidenceRepository.revokeMarketCacheRecord(
      revokeTarget.input,
    );
    expect(revoked.revoked).toBe(true);
    const afterRevoke = await NativeKdEvidenceRepository.getMarketCacheRecord(
      revokeTarget.input,
    );
    expect(afterRevoke.status).toBe("rejected");
    expect(afterRevoke.source).toBe("market_v2_cache");
    expect(afterRevoke.record).toBeNull();
    if (afterRevoke.rejectionReason) {
      expect(afterRevoke.rejectionReason).toContain("revoked");
    }
    const legacyAfterRevoke =
      await NativeKdEvidenceRepository.getMarketCacheRecord({
        ...revokeTarget.input,
        rollbackToLegacyOnly: true,
      });
    expect(legacyAfterRevoke.status).toBe("revoked");
    expect(legacyAfterRevoke.record).toBeNull();

    const purgeTarget = await makeInput("purge both layers keyword");
    const purged = await NativeKdEvidenceRepository.purgeMarketCacheRecord(
      purgeTarget.input,
    );
    expect(purged.purged).toBe(true);
    expect(r2Store.has(purgeTarget.saved.cacheKey as string)).toBe(false);
    const afterPurge = await NativeKdEvidenceRepository.getMarketCacheRecord(
      purgeTarget.input,
    );
    expect(afterPurge.status).toBe("missing");
    expect(afterPurge.record).toBeNull();
    const legacyAfterPurge =
      await NativeKdEvidenceRepository.getMarketCacheRecord({
        ...purgeTarget.input,
        rollbackToLegacyOnly: true,
      });
    expect(legacyAfterPurge.status).toBe("missing");
    expect(legacyAfterPurge.record).toBeNull();
  });

  it("8a) shares a single flight across projects in the same org sharing an org API key without mutating stored records", async () => {
    const crawlFetch = buildMockCrawlFetch();
    let resolveFetch: ((res: Response) => void) | undefined;
    const fetchGate = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const serperFetch = vi.fn<typeof fetch>(async () => fetchGate);

    const keyword = "shared org flight keyword";
    const basePayload = {
      organizationId: "org-a",
      locationCode: 2818 as const,
      languageCode: "en" as const,
      items: [{ keyword, declaredIntent: "commercial" as const }],
      confirmQuotaSpend: true,
    };
    const runA = calculateNativeKdBatch(
      { ...basePayload, projectId: "proj-one" },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );
    const runB = calculateNativeKdBatch(
      { ...basePayload, projectId: "proj-two" },
      { serperFetchFn: serperFetch, crawlFetchFn: crawlFetch },
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    resolveFetch?.(successSerperResponse());
    const [resA, resB] = await Promise.all([runA, runB]);

    expect(serperFetch).toHaveBeenCalledTimes(1);
    expect(resA.outcomes[0]?.status).toBe("calculated_live");
    expect(resB.outcomes[0]?.status).toBe("calculated_live");
    expect(resA.outcomes[0]?.record?.projectId).toBe("proj-one");
    expect(resB.outcomes[0]?.record?.projectId).toBe("proj-two");
    expect(resA.outcomes[0]?.record).not.toBe(resB.outcomes[0]?.record);

    const identity = buildCanonicalMarketKdEvidenceIdentity({
      keyword,
      countryCode: "EG",
      languageCode: "en",
      modelVersion: "native_serp_competition_v2",
      providerCompatibilityId: "serper_html_v1",
      freshnessPolicyId: "bounded_local_7d",
    });
    const storedKey = buildGovernedMarketCacheStorageKey({
      evidenceIdentity: identity,
      authorization: {
        organizationId: "org-a",
        projectId: "proj-one",
        credentialAccountHash: buildSerperAccountHash(ORG_KEY),
      },
      storageScope: "tenant_scoped",
    });
    const storedEnvelope = r2Store.get(storedKey) as {
      record: NativeKdRetainedRecord;
    };
    expect(storedEnvelope).toBeDefined();
    expect(["proj-one", "proj-two"]).toContain(storedEnvelope.record.projectId);
    const storedProjectBefore = storedEnvelope.record.projectId;
    const reread = await NativeKdEvidenceRepository.getMarketCacheRecord({
      evidenceIdentity: identity,
      authorization: {
        organizationId: "org-a",
        projectId: "proj-two",
        credentialAccountHash: buildSerperAccountHash(ORG_KEY),
      },
      providers: ["serper", "public_html_structure"],
      storageScope: "tenant_scoped",
      credentialSource: "organization",
      legacyScope: {
        organizationId: "org-a",
        projectId: "proj-two",
        locationCode: 2818,
        languageCode: "en",
        keyword,
      },
    });
    expect(reread.status).toBe("fresh");
    expect(reread.record?.projectId).toBe("proj-two");
    expect(
      (r2Store.get(storedKey) as { record: NativeKdRetainedRecord }).record
        .projectId,
    ).toBe(storedProjectBefore);
  });

  it("8b) does not share flights across different organizations or project-scoped credentials", async () => {
    const crawlFetch = buildMockCrawlFetch();
    const sameOrgKeyword = "different org flight keyword";
    const crossOrgFetch = buildMockSerperFetch();
    const orgPayload = {
      projectId: "proj-one",
      locationCode: 2818 as const,
      languageCode: "en" as const,
      items: [
        { keyword: sameOrgKeyword, declaredIntent: "commercial" as const },
      ],
      confirmQuotaSpend: true,
    };
    const [orgARes, orgBRes] = await Promise.all([
      calculateNativeKdBatch(
        { ...orgPayload, organizationId: "org-a" },
        { serperFetchFn: crossOrgFetch, crawlFetchFn: crawlFetch },
      ),
      calculateNativeKdBatch(
        { ...orgPayload, organizationId: "org-b", projectId: "proj-one" },
        { serperFetchFn: crossOrgFetch, crawlFetchFn: crawlFetch },
      ),
    ]);
    expect(crossOrgFetch).toHaveBeenCalledTimes(2);
    expect(orgARes.outcomes[0]?.record?.organizationId).toBe("org-a");
    expect(orgBRes.outcomes[0]?.record?.organizationId).toBe("org-b");

    r2Store.clear();
    resetSerperCreditStateForTests();
    const projectScopedFetch = buildMockSerperFetch();
    vi.mocked(
      serpProviderSettingsService.resolveEffectiveSerpProviderConfig,
    ).mockImplementation(async (input) => {
      const apiKey = input.projectId === "proj-one" ? PROJ_A_KEY : PROJ_B_KEY;
      return {
        provider: "serper",
        source: "project",
        enabled: true,
        configured: true,
        apiKey,
        creditSettings: {
          dailyLimit: 50,
          monthlyLimit: 500,
          maxRequestsPerAction: 20,
        },
      } as never;
    });
    const projKeyword = "project credential flight keyword";
    const baseProjectPayload = {
      organizationId: "org-a",
      locationCode: 2818 as const,
      languageCode: "en" as const,
      items: [{ keyword: projKeyword, declaredIntent: "commercial" as const }],
      confirmQuotaSpend: true,
    };
    const [projARes, projBRes] = await Promise.all([
      calculateNativeKdBatch(
        { ...baseProjectPayload, projectId: "proj-one" },
        { serperFetchFn: projectScopedFetch, crawlFetchFn: crawlFetch },
      ),
      calculateNativeKdBatch(
        { ...baseProjectPayload, projectId: "proj-two" },
        { serperFetchFn: projectScopedFetch, crawlFetchFn: crawlFetch },
      ),
    ]);
    expect(projectScopedFetch).toHaveBeenCalledTimes(2);
    expect(projARes.outcomes[0]?.record?.projectId).toBe("proj-one");
    expect(projBRes.outcomes[0]?.record?.projectId).toBe("proj-two");
  });

  it("8c) cleans up inFlightScopes after a failed attempt so the retry succeeds", async () => {
    const crawlFetch = buildMockCrawlFetch();
    let attempt = 0;
    const flakyFetch = vi.fn<typeof fetch>(async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response(JSON.stringify({ message: "Invalid API key" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      return successSerperResponse();
    });
    const payload = {
      organizationId: "org-a",
      projectId: "proj-a",
      locationCode: 2818 as const,
      languageCode: "en" as const,
      items: [
        {
          keyword: "retry cleanup keyword",
          declaredIntent: "commercial" as const,
        },
      ],
      confirmQuotaSpend: true,
    };
    const first = await calculateNativeKdBatch(payload, {
      serperFetchFn: flakyFetch,
      crawlFetchFn: crawlFetch,
    });
    expect(first.outcomes[0]?.status).toBe("failed");
    expect(first.outcomes[0]?.persisted).toBe(false);

    const retry = await calculateNativeKdBatch(payload, {
      serperFetchFn: flakyFetch,
      crawlFetchFn: crawlFetch,
    });
    expect(retry.outcomes[0]?.status).toBe("calculated_live");
    expect(retry.outcomes[0]?.persisted).toBe(true);
    expect(flakyFetch).toHaveBeenCalledTimes(2);
  });

  it("9a) throws before fetch without confirmQuotaSpend and blocks daily cap before fetch", async () => {
    const crawlFetch = buildMockCrawlFetch();
    const unconfirmedFetch = buildMockSerperFetch();
    await expect(
      calculateNativeKdBatch(
        {
          organizationId: "org-a",
          projectId: "proj-a",
          locationCode: 2818,
          languageCode: "en",
          items: [{ keyword: "unconfirmed spend keyword" }],
          confirmQuotaSpend: false,
        },
        { serperFetchFn: unconfirmedFetch, crawlFetchFn: crawlFetch },
      ),
    ).rejects.toThrow(/Explicit operator confirmation required/);
    expect(unconfirmedFetch).not.toHaveBeenCalled();

    setupSerperConfig({
      creditSettings: {
        dailyLimit: 1,
        monthlyLimit: 100,
        maxRequestsPerAction: 20,
      },
    });
    const dailyFetch = buildMockSerperFetch();
    const dailyPayload = {
      organizationId: "org-a",
      projectId: "proj-a",
      locationCode: 2818 as const,
      languageCode: "en" as const,
      confirmQuotaSpend: true,
    };
    const first = await calculateNativeKdBatch(
      { ...dailyPayload, items: [{ keyword: "daily cap first keyword" }] },
      { serperFetchFn: dailyFetch, crawlFetchFn: crawlFetch },
    );
    expect(first.outcomes[0]?.status).toBe("calculated_live");
    expect(dailyFetch).toHaveBeenCalledTimes(1);

    const second = await calculateNativeKdBatch(
      { ...dailyPayload, items: [{ keyword: "daily cap second keyword" }] },
      { serperFetchFn: dailyFetch, crawlFetchFn: crawlFetch },
    );
    expect(second.outcomes[0]?.status).toBe("failed");
    expect(second.outcomes[0]?.errorMessage).toContain("exceeded daily cap");
    expect(dailyFetch).toHaveBeenCalledTimes(1);
  });

  it("9b) blocks monthly cap before fetch", async () => {
    setupSerperConfig({
      creditSettings: {
        dailyLimit: 100,
        monthlyLimit: 1,
        maxRequestsPerAction: 20,
      },
    });
    const crawlFetch = buildMockCrawlFetch();
    const monthlyFetch = buildMockSerperFetch();
    const payload = {
      organizationId: "org-a",
      projectId: "proj-a",
      locationCode: 2818 as const,
      languageCode: "en" as const,
      confirmQuotaSpend: true,
    };
    const first = await calculateNativeKdBatch(
      { ...payload, items: [{ keyword: "monthly cap first keyword" }] },
      { serperFetchFn: monthlyFetch, crawlFetchFn: crawlFetch },
    );
    expect(first.outcomes[0]?.status).toBe("calculated_live");

    const second = await calculateNativeKdBatch(
      { ...payload, items: [{ keyword: "monthly cap second keyword" }] },
      { serperFetchFn: monthlyFetch, crawlFetchFn: crawlFetch },
    );
    expect(second.outcomes[0]?.status).toBe("failed");
    expect(second.outcomes[0]?.errorMessage).toContain("exceeded monthly cap");
    expect(monthlyFetch).toHaveBeenCalledTimes(1);
  });

  it("9c) releases reservations on HTTP 401 and marks HTTP 500 uncertain", async () => {
    const crawlFetch = buildMockCrawlFetch();
    const accountHash = buildSerperAccountHash(ORG_KEY);
    const unauthorizedFetch = buildRawSerperFetch(
      JSON.stringify({ message: "Invalid API key" }),
      401,
    );
    const unauthorized = await calculateNativeKdBatch(
      {
        organizationId: "org-a",
        projectId: "proj-a",
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "unauthorized reservation keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: unauthorizedFetch, crawlFetchFn: crawlFetch },
    );
    expect(unauthorized.outcomes[0]?.status).toBe("failed");
    const spendAfter401 = await getSerperAccountAndOrgSpendAsync({
      organizationId: "org-a",
      accountHash,
    });
    expect(spendAfter401.account.dailySpent).toBe(0);
    expect(spendAfter401.account.dailyReserved).toBe(0);
    expect(spendAfter401.account.dailyUncertain).toBe(0);

    const serverErrorFetch = buildRawSerperFetch(
      JSON.stringify({ message: "upstream boom" }),
      500,
    );
    const serverError = await calculateNativeKdBatch(
      {
        organizationId: "org-a",
        projectId: "proj-a",
        locationCode: 2818,
        languageCode: "en",
        items: [{ keyword: "server error reservation keyword" }],
        confirmQuotaSpend: true,
      },
      { serperFetchFn: serverErrorFetch, crawlFetchFn: crawlFetch },
    );
    expect(serverError.outcomes[0]?.status).toBe("failed");
    const spendAfter500 = await getSerperAccountAndOrgSpendAsync({
      organizationId: "org-a",
      accountHash,
    });
    expect(spendAfter500.account.dailySpent).toBe(0);
    expect(spendAfter500.account.dailyUncertain).toBeGreaterThanOrEqual(1);
  });

  it("10) rejects forbidden OPR/tenant fields, non-serp_only modes, and unauthorized paid fallbacks while matching Candidate A", () => {
    const baseInput = makeMarketInput();
    const requiredGuardContext = { authorityMode: "serp_only" };

    for (const field of FORBIDDEN_MARKET_KD_AUTHORITY_FIELDS) {
      const nested = {
        ...baseInput,
        items: baseInput.items.map((item, idx) =>
          idx === 0 ? { ...item, [field]: "forbidden" } : item,
        ),
      };
      expect(() =>
        runMarketLevelNativeSerpV1Guarded(nested, requiredGuardContext),
      ).toThrow(MarketKdIsolationError);
    }
    for (const field of [
      "opr",
      "oprScore",
      "oprAsOf",
      "oprDerivedUseAuthorized",
      "projectId",
      "targetDomain",
      "gscProperty",
      "inlinkRank",
      "refDomains",
      "serankingAuthority",
      "mangoolsKd",
    ]) {
      const deeplyNested = {
        ...baseInput,
        items: baseInput.items.map((item, idx) =>
          idx === 0
            ? {
                ...item,
                pageStructure: { ...item.pageStructure, [field]: "forbidden" },
              }
            : item,
        ),
      };
      expect(() =>
        runMarketLevelNativeSerpV1Guarded(deeplyNested, requiredGuardContext),
      ).toThrow(MarketKdIsolationError);
    }
    const mapNested = { ...baseInput, extra: new Map([["opr", 5]]) };
    expect(() =>
      runMarketLevelNativeSerpV1Guarded(mapNested, requiredGuardContext),
    ).toThrow(MarketKdIsolationError);

    expect(() =>
      runMarketLevelNativeSerpV1Guarded(baseInput, {
        authorityMode: "opr_enhanced_authorized",
      }),
    ).toThrow(/authorityMode/);

    expect(() =>
      runMarketLevelNativeSerpV1Guarded(baseInput, {
        authorityMode: "serp_only",
        paidFallbackRequested: true,
      }),
    ).toThrow(MarketKdIsolationError);
    expect(() =>
      runMarketLevelNativeSerpV1Guarded(baseInput, {
        authorityMode: "serp_only",
        paidFallbackRequested: true,
        explicitBudgetAuthorized: true,
      }),
    ).toThrow(MarketKdIsolationError);
    expect(() =>
      runMarketLevelNativeSerpV1Guarded(baseInput, {
        authorityMode: "serp_only",
        paidFallbackRequested: true,
        confirmQuotaSpend: true,
      }),
    ).toThrow(MarketKdIsolationError);

    const guarded = runMarketLevelNativeSerpV1Guarded(baseInput, {
      authorityMode: "serp_only",
      paidFallbackRequested: true,
      explicitBudgetAuthorized: true,
      confirmQuotaSpend: true,
    });
    const stageA = evaluateStageANativeKdCandidates({
      ...baseInput,
      oprAsOf: null,
      oprDerivedUseAuthorized: false,
    });
    expect(guarded.score).not.toBeNull();
    expect(guarded.score).toBe(stageA.candidateA.score);
    expect(guarded.contributions).toEqual(stageA.candidateA.contributions);
  });

  it("11) abstains fail-closed with fewer than five valid organic SERP items", () => {
    const fourItems = makeMarketInput({
      items: makeMarketSerpItems().slice(0, 4),
    });
    const direct = evaluateMarketLevelNativeSerpV1(fourItems);
    expect(direct.abstained).toBe(true);
    expect(direct.score).toBeNull();
    expect(direct.abstentionReason).toBe("ABSTAIN_INSUFFICIENT_SERP_POSITIONS");

    const invalidUrls = makeMarketInput({
      items: makeMarketSerpItems()
        .slice(0, 6)
        .map((item, idx) => (idx < 2 ? { ...item, url: null } : item)),
    });
    const guarded = runMarketLevelNativeSerpV1Guarded(invalidUrls, {
      authorityMode: "serp_only",
    });
    expect(guarded.abstained).toBe(true);
    expect(guarded.score).toBeNull();
    expect(guarded.abstentionReason).toBe(
      "ABSTAIN_INSUFFICIENT_SERP_POSITIONS",
    );
  });

  it("12) enforces public/SAM output governance and redacts external AI payloads", () => {
    const result = evaluateMarketLevelNativeSerpV1(makeMarketInput());
    expect(result.score).not.toBeNull();

    for (const audience of ["internal_api", "internal_ui", "sam"] as const) {
      const payload = projectSafeMarketKdPublicPayload(result, { audience });
      expect(payload.numericKd).toBeNull();
      expect(payload.difficultyCategory).toBeNull();
      expect(payload.isValidatedKd).toBe(false);
      expect(payload.isRankingProbability).toBe(false);
      expect(payload.externalAiTransmissionEligible).toBe(false);
      expect(payload.rawSerpPayloadIncluded).toBe(false);
      expect(payload.rawPagePayloadIncluded).toBe(false);
      expect(payload.experimentalScoreIsNotValidatedKd).toBe(true);
      expect(payload.experimentalCompetitionScore).toBe(result.score);
    }

    const externalAi = projectSafeMarketKdPublicPayload(result, {
      audience: "external_ai",
    });
    expect(externalAi.numericKd).toBeNull();
    expect(externalAi.difficultyCategory).toBeNull();
    expect(externalAi.isValidatedKd).toBe(false);
    expect(externalAi.isRankingProbability).toBe(false);
    expect(externalAi.externalAiTransmissionEligible).toBe(false);
    expect(externalAi.experimentalCompetitionScore).toBeNull();
    expect(externalAi.rawSerpPayloadIncluded).toBe(false);
  });

  it("13) keeps Engine C pinned inactive_blocked across evaluation, payload, and estimate surfaces", async () => {
    const result = evaluateMarketLevelNativeSerpV1(makeMarketInput());
    expect(result.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(result.isValidatedKd).toBe(false);
    expect(MARKET_LEVEL_KD_ENGINE_C_PIN).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
      isValidatedKd: false,
    });

    const guarded = runMarketLevelNativeSerpV1Guarded(makeMarketInput(), {
      authorityMode: "serp_only",
    });
    expect(guarded.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(guarded.isValidatedKd).toBe(false);

    const payload = projectSafeMarketKdPublicPayload(result, {
      audience: "sam",
    });
    expect(payload.engineCState).toEqual(MARKET_LEVEL_KD_ENGINE_C_PIN);
    expect(payload.validationStatus).toBe(
      "inactive_blocked_pending_validation",
    );

    const estimate = await estimateNativeKdQuota({
      organizationId: "org-a",
      projectId: "proj-a",
      locationCode: 2818,
      languageCode: "en",
      items: [{ keyword: "engine c gate keyword" }],
    });
    expect(estimate.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
  });
});
