import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MangoolsSerpRawResponse } from "./types";

vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: vi.fn(),
}));

const mockStore = new Map<string, { data: unknown; ttlSeconds: number }>();
let failEvidenceWrites = false;

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => {
    const item = mockStore.get(key);
    return item ? item.data : null;
  }),
  getStaleCached: vi.fn(async (key: string) => {
    const item = mockStore.get(key);
    return item ? item.data : null;
  }),
  setCached: vi.fn(async (key: string, data: unknown, ttlSeconds: number) => {
    if (failEvidenceWrites && key.startsWith("mangools:serp-evidence:v1:")) {
      throw new Error("Simulated R2 evidence write failure");
    }
    mockStore.set(key, { data, ttlSeconds });
  }),
  deleteCached: vi.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));

const mockSettings = {
  provider: "mangools" as const,
  enabled: true,
  circuitBreakerEnabled: true,
  maxRetries: 0 as const,
  configured: true,
  apiKey: "test-mangools-secret-key",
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
    dailySpendLimit: 50,
    monthlySpendLimit: 500,
    serpDailyLimit: 25,
    serpMonthlyLimit: 250,
    keywordDailyLimit: 25,
    keywordMonthlyLimit: 250,
    siteDailyLimit: 25,
    siteMonthlyLimit: 250,
    backlinkRowsDailyLimit: 500,
    backlinkRowsMonthlyLimit: 5000,
    maxBacklinkRowsPerRequest: 50,
    maxCompetitorsKeywordGap: 5,
    cacheTtlSeconds: 86400,
  },
};

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(async () => mockSettings),
}));

import { MangoolsClient } from "./client";
import {
  computeEvidenceIntegrityHash,
  MangoolsCacheService,
  sanitizeSerpProviderPayload,
} from "./cache";
import {
  MANGOOLS_EVIDENCE_TTL_SECONDS,
  resetMangoolsCreditGuardState,
} from "./credits";
import {
  VERIFIED_EGYPT_DESKTOP_FIXTURE,
  VERIFIED_MANGOOLS_LIMITS_FIXTURE,
} from "./fixtures/mangools-serp-fixture";
import {
  calculateOnDemandKd,
  checkOnDemandKdStatus,
} from "@/server/features/keywords/services/research/on-demand-kd";

function makeFullOfficialSerpRaw(): MangoolsSerpRawResponse {
  return {
    status: "success",
    serp: {
      kw: "عشب صناعي",
      location_id: 2818,
      language_id: 1019,
      platform_id: 1,
      rank: 0,
      rank_updated_at: 1795470925,
      created_at: 1795470900,
      results: 420000,
      serpFeatures: ["people_also_ask", "images"],
      serpFeaturesImpact: { people_also_ask: 3.5 },
      searchIntent: "commercial",
      contentTypes: { article: 6, product: 4 },
      kwOpps: { avg_da: 24 },
      items: [
        {
          rank: 1,
          type: "ORGANIC",
          url: "https://grassegypt.com/",
          domain: "grassegypt.com",
          title: "أفضل عشب صناعي في مصر",
          ctr: 28.5,
          topRank: 1,
          m: {
            moz: { v: { pda: 31, upa: 24 }, ts: 1795470100 },
            majestic: {
              v: {
                CitationFlow: 20,
                TrustFlow: 15,
                RefDomains: 0,
                RefIPs: 0,
                ExtBackLinks: 45,
              },
              ts: 1795470200,
            },
            rank: { v: { r: 27 }, ts: 1795470300 },
            fb: { v: { l: 0 }, ts: 1795470400 },
          },
        },
        {
          rank: 2,
          type: "PEOPLE_ALSO_ASK",
          url: "https://paa.example.com/",
          title: "ما هو سعر المتر؟",
        },
      ],
    },
  };
}

describe("Mangools SERP Evidence Retention, Sanitization, Backward Compatibility & Lifecycle", () => {
  beforeEach(() => {
    mockStore.clear();
    failEvidenceWrites = false;
    resetMangoolsCreditGuardState();
    vi.restoreAllMocks();
  });

  it("extracts RefDomains, RefIPs, timestamps, SERP intelligence, maps m.rank.v.r strictly to LPS, separates non-organic, and preserves 0 vs null", () => {
    const client = new MangoolsClient({ apiKey: "test" });
    const raw = makeFullOfficialSerpRaw();
    const parsed = client.parseSerpResponse(
      raw,
      "عشب صناعي",
      2818,
      "ar",
      "desktop",
    );

    // Direct KD = 0 preserved
    expect(parsed.keywordDifficulty).toBe(0);
    expect(parsed.totalResults).toBe(420000);
    expect(parsed.serpFeatures).toEqual(["people_also_ask", "images"]);
    expect(parsed.serpFeaturesImpact).toEqual({ people_also_ask: 3.5 });
    expect(parsed.searchIntent).toBe("commercial");
    expect(parsed.contentTypes).toEqual({ article: 6, product: 4 });
    expect(parsed.kwOpps).toEqual({ avg_da: 24 });
    expect(parsed.serpCreatedAt).toBeTruthy();

    // Organic item separated from PEOPLE_ALSO_ASK nonOrganicItems
    expect(parsed.competitorMetrics).toHaveLength(1);
    expect(parsed.nonOrganicItems).toEqual([
      { rank: 2, type: "PEOPLE_ALSO_ASK", title: "ما هو سعر المتر؟" },
    ]);

    const first = parsed.competitorMetrics[0];
    // rank stays organic position 1; m.rank.v.r (27) stays strictly mapped to lps
    expect(first.rank).toBe(1);
    expect(first.lps).toBe(27);
    expect(first.da).toBe(31);
    expect(first.pa).toBe(24);
    expect(first.cf).toBe(20);
    expect(first.tf).toBe(15);
    // RefDomains = 0 must NOT be overwritten by ExtBackLinks = 45
    expect(first.refDomains).toBe(0);
    expect(first.refIps).toBe(0);
    expect(first.links).toBe(45);
    expect(first.fbShares).toBe(0);
    expect(first.topRank).toBe(1);
    expect(first.ctr).toBe(28.5);
    expect(first.metricTimestamps).toEqual({
      mozTs: 1795470100,
      majesticTs: 1795470200,
      rankTs: 1795470300,
      fbTs: 1795470400,
    });

    // Phase 2C: nested-only metadata resolves through the legacy serp.* levels;
    // totalResults falls back to the numeric serp.results count, and the
    // absent rkID key stays undefined (never invented as null).
    expect(parsed.serpMetadataStatus).toEqual({
      searchIntent: "present",
      serpFeatures: "present",
      serpFeaturesImpact: "present",
      contentTypes: "present",
      kwOpps: "present",
      totalResults: "present",
    });
    expect(parsed.rkId).toBeUndefined();
  });

  it("strips credentials from raw payload, persists 24h-bounded envelope with valid integrityHash, and detects tampering", async () => {
    const client = new MangoolsClient({ apiKey: "test" });
    const rawWithSecrets = {
      ...makeFullOfficialSerpRaw(),
      headers: {
        "x-access-token": "secret-token",
        authorization: "Bearer abc",
      },
      apiKey: "should-not-persist",
      cookie: "session=xyz",
    };
    const parsed = client.parseSerpResponse(
      rawWithSecrets,
      "عشب صناعي",
      2818,
      "ar",
      "desktop",
    );

    const saved = await MangoolsCacheService.saveKdResultWithEvidence({
      normalizedResult: parsed,
      rawResponse: rawWithSecrets,
      organizationId: "org-1",
      projectId: "proj-1",
    });

    expect(saved.evidencePersistenceStatus).toBe("stored");
    expect(saved.evidenceReference).toMatch(/^mangools:serp-evidence:v1:/);

    const evidenceEntry = mockStore.get(saved.evidenceReference!);
    // Licensing hardening: evidence retention is capped at the documented
    // 24h Mangools cache window (no 30-day retention authorization).
    expect(evidenceEntry?.ttlSeconds).toBe(MANGOOLS_EVIDENCE_TTL_SECONDS);
    expect(evidenceEntry?.ttlSeconds).toBe(86400);
    const serialized = JSON.stringify(evidenceEntry?.data);
    expect(serialized).not.toContain("secret-token");
    expect(serialized).not.toContain("should-not-persist");
    expect(serialized).not.toContain("session=xyz");

    const loaded = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-1",
      projectId: "proj-1",
    });
    expect(loaded.creditsConsumedOnRead).toBe(0);
    expect(loaded.integrityValid).toBe(true);
    expect(loaded.envelope?.originalProviderKd).toBe(0);

    // Tamper envelope and confirm hash mismatch detection
    const storedEnvelope = mockStore.get(saved.evidenceReference!)!
      .data as Record<string, unknown>;
    storedEnvelope.originalProviderKd = 99;
    const tampered = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-1",
      projectId: "proj-1",
    });
    expect(tampered.integrityValid).toBe(false);
  });

  it("deeply scrubs nested secrets, URL query params, and inline Bearer/Basic tokens, omits raw payload, detects expiry, computes key-order-independent hashes, and supports deletion", async () => {
    const scrubbed = sanitizeSerpProviderPayload({
      clientSecret: "top-secret",
      nested: {
        authToken: "nested-tok",
        deepList: [["Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig"]],
        debugUrl:
          "https://api.example.com/serp?kw=turf&api_key=MYKEY123&token=TOK456&page=1",
      },
      safeNote: "Basic dXNlcjpwYXNz ok",
    });
    const scrubbedJson = JSON.stringify(scrubbed);
    expect(scrubbedJson).not.toContain("top-secret");
    expect(scrubbedJson).not.toContain("nested-tok");
    expect(scrubbedJson).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(scrubbedJson).not.toContain("MYKEY123");
    expect(scrubbedJson).not.toContain("TOK456");
    expect(scrubbedJson).not.toContain("dXNlcjpwYXNz");
    expect(scrubbedJson).toContain("kw=turf");
    expect(scrubbedJson).toContain("page=1");

    const client = new MangoolsClient({ apiKey: "test" });
    const parsed = client.parseSerpResponse(
      makeFullOfficialSerpRaw(),
      "عشب صناعي",
      2818,
      "ar",
      "desktop",
    );
    const { evidenceReference, envelope } =
      await MangoolsCacheService.saveSerpEvidenceEnvelope({
        result: parsed,
        rawResponse: makeFullOfficialSerpRaw(),
        organizationId: "org-ret",
        projectId: "proj-ret",
      });

    // Conservative retention: full raw provider response is NOT stored verbatim
    expect(envelope.sanitizedProviderSummary?.rawPayloadRetained).toBe(false);
    expect(envelope.providerMeasuredAt).toBe(parsed.updatedAt);

    // Deterministic hash independent of object property insertion order
    const { integrityHash, ...baseA } = envelope;
    const reversedBase = Object.fromEntries(
      Object.entries(baseA).toReversed(),
    ) as typeof baseA;
    expect(computeEvidenceIntegrityHash(reversedBase)).toBe(integrityHash);

    // Expired envelope is physically deleted on read — never served, never
    // even marked stale, and no longer lingering in storage afterwards.
    const entry = mockStore.get(evidenceReference)!;
    const expiredEnvelope = {
      ...(entry.data as Record<string, unknown>),
      expiresAt: "2020-01-01T00:00:00.000Z",
    };
    mockStore.set(evidenceReference, { data: expiredEnvelope, ttlSeconds: 60 });
    const expiredRead = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-ret",
      projectId: "proj-ret",
    });
    expect(expiredRead.envelope).toBeNull();
    expect(expiredRead.isStale).toBe(false);
    expect(expiredRead.expiredAndDeleted).toBe(true);
    expect(expiredRead.integrityValid).toBe(false);
    expect(mockStore.has(evidenceReference)).toBe(false);

    // Explicit cache deletion removes envelope cleanly
    await MangoolsCacheService.deleteSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-ret",
      projectId: "proj-ret",
    });
    const afterDelete = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-ret",
      projectId: "proj-ret",
    });
    expect(afterDelete.envelope).toBeNull();
  });

  it("reads legacy mangools:kd snapshots cleanly without throwing (refDomains=null, no timestamps)", async () => {
    const client = new MangoolsClient({ apiKey: "test" });
    const legacyNormalized = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );
    await MangoolsCacheService.saveKdResult(legacyNormalized, {
      organizationId: "org-1",
      projectId: "proj-1",
    });

    const loaded = await MangoolsCacheService.getKdResult({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-1",
      projectId: "proj-1",
    });
    expect(loaded.creditsConsumedOnRead).toBe(0);
    expect(loaded.data?.keywordDifficulty).toBe(18);
    expect(loaded.data?.competitorMetrics[0]?.refDomains).toBeNull();
    expect(loaded.data?.competitorMetrics[0]?.metricTimestamps).toBeNull();
  });

  it("isolates partial evidence write failure without repeating upstream /kwfinder/serps call and keeps org scopes isolated", async () => {
    failEvidenceWrites = true;
    const serpsCalls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.includes("/kwfinder/limits")) {
          return new Response(
            JSON.stringify(VERIFIED_MANGOOLS_LIMITS_FIXTURE),
            {
              status: 200,
            },
          );
        }
        if (url.includes("/kwfinder/requests")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.includes("/kwfinder/serps")) {
          serpsCalls.push(url);
          return new Response(JSON.stringify(makeFullOfficialSerpRaw()), {
            status: 200,
          });
        }
        throw new Error(`Unexpected external fetch URL: ${url}`);
      }),
    );

    const status = await checkOnDemandKdStatus(
      {
        projectId: "proj-1",
        keyword: "عشب صناعي",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
      },
      { organizationId: "org-alpha" },
    );

    const calc = await calculateOnDemandKd(
      {
        projectId: "proj-1",
        keyword: "عشب صناعي",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        confirmedByUser: true,
        confirmationToken: status.confirmationToken!,
      },
      { organizationId: "org-alpha" },
    );

    expect(serpsCalls).toHaveLength(1);
    expect(calc.keywordDifficulty).toBe(0);
    expect(calc.evidencePersistenceStatus).toBe("partial_failed");
    expect(calc.evidencePersistenceWarning).toContain(
      "Evidence envelope persistence failed",
    );

    // Normalized KD must still be cached for org-alpha (0 credits on repeat) while isolated from org-beta
    const cachedAlpha = await MangoolsCacheService.getKdResult({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-alpha",
      projectId: "proj-1",
      accountFingerprint: await import("./credits").then((m) =>
        m.buildAccountHashFromKey("test-mangools-secret-key"),
      ),
    });
    expect(cachedAlpha.data?.keywordDifficulty).toBe(0);

    const cachedBeta = await MangoolsCacheService.getKdResult({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-beta",
      projectId: "proj-1",
      accountFingerprint: await import("./credits").then((m) =>
        m.buildAccountHashFromKey("test-mangools-secret-key"),
      ),
    });
    expect(cachedBeta.data).toBeNull();
  });
});
