import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock cloudflare:workers
vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: vi.fn(),
}));

let forceStale = false;
const inMemoryCache = new Map<string, string>();
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => {
    if (forceStale) return null;
    const raw = inMemoryCache.get(key);
    return raw ? JSON.parse(raw) : null;
  }),
  getStaleCached: vi.fn(async (key: string) => {
    const raw = inMemoryCache.get(key);
    return raw ? JSON.parse(raw) : null;
  }),
  setCached: vi.fn(async (key: string, value: unknown) => {
    inMemoryCache.set(key, JSON.stringify(value));
  }),
  deleteCached: vi.fn(async (key: string) => {
    inMemoryCache.delete(key);
  }),
}));

import { computeEvidenceIntegrityHash, MangoolsCacheService } from "./cache";
import {
  MANGOOLS_DERIVATIVE_MODEL_TRAINING_ALLOWED,
  MANGOOLS_EVIDENCE_TTL_SECONDS,
  MANGOOLS_EXTENDED_RETENTION_AUTHORIZED,
  buildMangoolsCacheKey,
  buildMangoolsSerpEvidenceKey,
} from "./credits";
import {
  PHASE2C_MISSING_METADATA_FIXTURE,
  PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
  VERIFIED_EGYPT_DESKTOP_FIXTURE,
} from "./fixtures/mangools-serp-fixture";
import { MangoolsClient } from "./client";
import type { MangoolsSerpEvidenceEnvelopeV1 } from "./types";

function mutateStoredEnvelope(
  key: string,
  mutation: (envelope: Record<string, unknown>) => void,
): void {
  const raw = inMemoryCache.get(key);
  if (!raw) return;
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  mutation(parsed);
  inMemoryCache.set(key, JSON.stringify(parsed));
}

describe("MangoolsCacheService", () => {
  const client = new MangoolsClient({ apiKey: "test-token" });

  beforeEach(() => {
    inMemoryCache.clear();
    forceStale = false;
    vi.clearAllMocks();
  });

  it("saves and retrieves KD and SERP competitors snapshot", async () => {
    const normalized = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );

    await MangoolsCacheService.saveKdResult(normalized);

    const lookup = await MangoolsCacheService.getKdResult({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
    });

    expect(lookup.data).not.toBeNull();
    expect(lookup.envelope?.provider).toBe("mangools");
    expect(lookup.envelope?.metricValues.kd).toBe(18);
    expect(lookup.data?.keywordDifficulty).toBe(18);
    expect(lookup.data?.competitorMetrics).toHaveLength(10);
  });

  it("separates cache keys by platform (desktop vs mobile)", async () => {
    const normalized = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );

    await MangoolsCacheService.saveKdResult(normalized);

    const mobileLookup = await MangoolsCacheService.getKdResult({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "mobile",
    });

    expect(mobileLookup.data).toBeNull();
    expect(mobileLookup.envelope).toBeNull();
  });

  it("returns stale cache without making billable upstream request", async () => {
    const normalized = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );

    await MangoolsCacheService.saveKdResult(normalized);

    forceStale = true;

    const lookup = await MangoolsCacheService.getKdResult({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
    });

    expect(lookup.data).not.toBeNull();
    expect(lookup.isStale).toBe(true);
    expect(lookup.data?.keywordDifficulty).toBe(18);
  });

  describe("SerpEvidenceEnvelope retention & licensing hardening", () => {
    it("caps evidence retention at the documented 24h cache window and records licensing blocks", async () => {
      expect(MANGOOLS_EXTENDED_RETENTION_AUTHORIZED).toBe(false);
      expect(MANGOOLS_DERIVATIVE_MODEL_TRAINING_ALLOWED).toBe(false);
      expect(MANGOOLS_EVIDENCE_TTL_SECONDS).toBe(86400);

      const parsed = client.parseSerpResponse(
        PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
        "التسوق الإلكتروني العربي",
        2818,
        "ar",
        "desktop",
      );

      const { envelope } = await MangoolsCacheService.saveSerpEvidenceEnvelope({
        result: parsed,
        rawResponse: PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
        organizationId: "org-cap",
        projectId: "proj-cap",
        // Demand the former 30-day retention: must be capped, not extended.
        ttlSeconds: 30 * 86400,
      });

      // Cap enforced in BOTH the envelope metadata and the R2 TTL.
      expect(envelope.ttlSeconds).toBe(MANGOOLS_EVIDENCE_TTL_SECONDS);
      expect(envelope.ttlSeconds).toBe(86400);
      const stored = inMemoryCache.get(
        buildMangoolsSerpEvidenceKey({
          keyword: "التسوق الإلكتروني العربي",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          organizationId: "org-cap",
          projectId: "proj-cap",
        }),
      );
      expect(stored).toBeTruthy();

      expect(envelope.sanitizedProviderSummary?.rawPayloadRetained).toBe(false);
      expect(envelope.sanitizedProviderSummary?.extendedRetentionBlocked).toBe(
        true,
      );
      expect(
        envelope.sanitizedProviderSummary?.derivativeModelTrainingBlocked,
      ).toBe(true);
      expect(envelope.sanitizedProviderSummary?.permittedMaxTtlSeconds).toBe(
        86400,
      );
    });

    it("does NOT coerce missing serpFeatures to [] on new writes and preserves serpMetadataStatus", async () => {
      const parsed = client.parseSerpResponse(
        PHASE2C_MISSING_METADATA_FIXTURE,
        "مجارف حديقة يدوية",
        2818,
        "ar",
        "desktop",
      );
      // Parser contract: fully absent metadata stays undefined + "missing".
      expect(parsed.serpFeatures).toBeUndefined();
      expect(parsed.serpMetadataStatus?.serpFeatures).toBe("missing");

      const { envelope } = await MangoolsCacheService.saveSerpEvidenceEnvelope({
        result: parsed,
        rawResponse: PHASE2C_MISSING_METADATA_FIXTURE,
        organizationId: "org-null-features",
        projectId: "proj-null-features",
      });

      // Null is preserved verbatim — never coerced into an invented [] value.
      expect(envelope.serpFeatures).toBeNull();
      expect(envelope.serpMetadataStatus).toEqual(parsed.serpMetadataStatus);
      expect(envelope.serpMetadataStatus?.totalResults).toBe("present");
      // Numeric serp.results fallback is captured on the normalized result.
      expect(parsed.totalResults).toBe(42000);

      const loaded = await MangoolsCacheService.getSerpEvidenceEnvelope({
        keyword: "مجارف حديقة يدوية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        organizationId: "org-null-features",
        projectId: "proj-null-features",
      });
      expect(loaded.envelope?.serpFeatures).toBeNull();
      expect(loaded.integrityValid).toBe(true);
    });

    it("keeps serpMetadataStatus for present/empty/null/unknown_shape writes", async () => {
      const missing = client.parseSerpResponse(
        PHASE2C_MISSING_METADATA_FIXTURE,
        "مجارف حديقة يدوية",
        2818,
        "ar",
        "desktop",
      );
      const topLevel = client.parseSerpResponse(
        PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
        "التسوق الإلكتروني العربي",
        2818,
        "ar",
        "desktop",
      );

      const savedTopLevel = await MangoolsCacheService.saveSerpEvidenceEnvelope(
        {
          result: topLevel,
          rawResponse: PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
          organizationId: "org-status",
          projectId: "proj-status-a",
        },
      );
      expect(savedTopLevel.envelope.serpMetadataStatus).toEqual(
        topLevel.serpMetadataStatus,
      );
      expect(savedTopLevel.envelope.serpMetadataStatus?.kwOpps).toBe("present");

      const { evidenceReference, envelope: savedMissing } =
        await MangoolsCacheService.saveSerpEvidenceEnvelope({
          result: missing,
          rawResponse: PHASE2C_MISSING_METADATA_FIXTURE,
          organizationId: "org-status",
          projectId: "proj-status-b",
        });
      const roundTripped = await MangoolsCacheService.getSerpEvidenceEnvelope({
        keyword: "مجارف حديقة يدوية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        organizationId: "org-status",
        projectId: "proj-status-b",
      });
      expect(roundTripped.envelope?.serpMetadataStatus).toEqual(
        savedMissing.serpMetadataStatus,
      );
      expect(roundTripped.integrityValid).toBe(true);
      expect(evidenceReference).toMatch(/^mangools:serp-evidence:v1:/);
    });

    it("physically deletes expired envelopes on read (deleteCached invoked and object gone)", async () => {
      const parsed = client.parseSerpResponse(
        PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
        "التسوق الإلكتروني العربي",
        2818,
        "ar",
        "desktop",
      );
      const { evidenceReference } =
        await MangoolsCacheService.saveSerpEvidenceEnvelope({
          result: parsed,
          rawResponse: PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
          organizationId: "org-expired",
          projectId: "proj-expired",
        });

      // Force the envelope expiry into the past without touching its integrity hash.
      mutateStoredEnvelope(evidenceReference, (envelope) => {
        envelope.expiresAt = "2020-01-01T00:00:00.000Z";
      });

      const read = await MangoolsCacheService.getSerpEvidenceEnvelope({
        keyword: "التسوق الإلكتروني العربي",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        organizationId: "org-expired",
        projectId: "proj-expired",
      });

      expect(read.envelope).toBeNull();
      expect(read.isStale).toBe(false);
      expect(read.expiredAndDeleted).toBe(true);
      expect(read.integrityValid).toBe(false);
      expect(read.creditsConsumedOnRead).toBe(0);

      // Physical deletion: deleteCached invoked with the exact key AND the
      // object no longer exists in storage.
      const { deleteCached } = await import("@/server/lib/r2-cache");
      expect(vi.mocked(deleteCached)).toHaveBeenCalledWith(evidenceReference);
      expect(inMemoryCache.has(evidenceReference)).toBe(false);
    });

    it("physically deletes stale-beyond-TTL leftovers on read", async () => {
      const parsed = client.parseSerpResponse(
        PHASE2C_MISSING_METADATA_FIXTURE,
        "مجارف حديقة يدوية",
        2818,
        "ar",
        "desktop",
      );
      const { evidenceReference } =
        await MangoolsCacheService.saveSerpEvidenceEnvelope({
          result: parsed,
          rawResponse: PHASE2C_MISSING_METADATA_FIXTURE,
          organizationId: "org-stale-leftover",
          projectId: "proj-stale-leftover",
        });

      forceStale = true; // fresh read misses; only the soft-TTL leftover remains

      const read = await MangoolsCacheService.getSerpEvidenceEnvelope({
        keyword: "مجارف حديقة يدوية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        organizationId: "org-stale-leftover",
        projectId: "proj-stale-leftover",
      });

      expect(read.envelope).toBeNull();
      expect(read.isStale).toBe(false);
      expect(read.expiredAndDeleted).toBe(true);
      const { deleteCached } = await import("@/server/lib/r2-cache");
      expect(vi.mocked(deleteCached)).toHaveBeenCalledWith(evidenceReference);
      expect(inMemoryCache.has(evidenceReference)).toBe(false);
    });

    it("returns nothing for scopes with no stored envelope (no deletion)", async () => {
      const read = await MangoolsCacheService.getSerpEvidenceEnvelope({
        keyword: "كلمة غير مخزنة إطلاقاً",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
      });
      expect(read).toEqual({
        envelope: null,
        isStale: false,
        expiredAndDeleted: false,
        integrityValid: false,
        creditsConsumedOnRead: 0,
      });
      const { deleteCached } = await import("@/server/lib/r2-cache");
      expect(vi.mocked(deleteCached)).not.toHaveBeenCalled();
    });

    it("reads backward-compatible Stage A v1 envelopes ([] features, no serpMetadataStatus) with valid integrity", async () => {
      const recentFetchIso = new Date(Date.now() - 3_600_000).toISOString();
      const stageABase: Omit<MangoolsSerpEvidenceEnvelopeV1, "integrityHash"> =
        {
          schemaVersion: "v1",
          provider: "mangools",
          endpoint: "/kwfinder/serps",
          retentionPolicy: "bounded_structured_evidence",
          // Stage A wrote the (then-permitted) 30-day TTL; within the effective
          // 24h window from fetchTimestamp, the envelope remains readable.
          ttlSeconds: 30 * 86400,
          expiresAt: new Date(Date.now() + 29 * 86_400_000).toISOString(),
          requestedKeyword: "إنشاء ملاعب صناعية",
          normalizedKeyword: "إنشاء ملاعب صناعية",
          countryCode: "EG",
          locationCode: 2818,
          languageCode: "ar",
          platform: "desktop",
          searchEngine: "google",
          requestTimestamp: recentFetchIso,
          providerMeasuredAt: new Date(1795470925 * 1000).toISOString() as
            | string
            | null,
          serpCreatedAt: null,
          fetchTimestamp: recentFetchIso,
          originalProviderKd: 18,
          serpFeatures: [], // Stage A stored [] for absent features
          serpFeaturesImpact: null,
          searchIntent: null,
          contentTypes: null,
          kwOpps: null,
          nonOrganicItems: [],
          normalizedUrlEvidence: [],
          sanitizedProviderSummary: {
            rawPayloadRetained: false,
            retentionNotice: "Stage A summary",
          },
        };
      const stageAEnvelope: MangoolsSerpEvidenceEnvelopeV1 = {
        ...stageABase,
        integrityHash: computeEvidenceIntegrityHash(stageABase),
      };

      const evidenceKey = buildMangoolsSerpEvidenceKey({
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        organizationId: "org-stage-a",
        projectId: "proj-stage-a",
      });
      inMemoryCache.set(evidenceKey, JSON.stringify(stageAEnvelope));

      const read = await MangoolsCacheService.getSerpEvidenceEnvelope({
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        organizationId: "org-stage-a",
        projectId: "proj-stage-a",
      });

      expect(read.envelope).not.toBeNull();
      expect(read.expiredAndDeleted).toBe(false);
      expect(read.integrityValid).toBe(true);
      // Legacy [] values stay readable (backward compatibility, not coerced).
      expect(read.envelope?.serpFeatures).toEqual([]);
      expect(read.envelope?.serpMetadataStatus).toBeUndefined();
      expect(read.envelope?.originalProviderKd).toBe(18);
      expect(inMemoryCache.has(evidenceKey)).toBe(true);

      // A tampered legacy envelope is detected and NOT served as valid.
      mutateStoredEnvelope(evidenceKey, (envelope) => {
        envelope.originalProviderKd = 99;
      });
      const tampered = await MangoolsCacheService.getSerpEvidenceEnvelope({
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        organizationId: "org-stage-a",
        projectId: "proj-stage-a",
      });
      expect(tampered.integrityValid).toBe(false);
      expect(tampered.envelope).not.toBeNull();
      expect(tampered.expiredAndDeleted).toBe(false);
    });

    it("strips expired competitorMetrics on stale-cache fallback and legacy 30-day soft-TTL reads while preserving KD", async () => {
      const normalized = client.parseSerpResponse(
        VERIFIED_EGYPT_DESKTOP_FIXTURE,
        "إنشاء ملاعب صناعية",
        2818,
        "ar",
        "desktop",
      );
      const kdKey = buildMangoolsCacheKey({
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
      });
      const fetchedAt = "2026-12-01T00:00:00.000Z";
      const legacy30dExpiresAt = "2026-12-31T00:00:00.000Z";
      inMemoryCache.set(
        kdKey,
        JSON.stringify({
          provider: "mangools",
          intelligenceType: "kd_serp",
          entityKey: "إنشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
          device: "desktop",
          metricValues: {
            kd: normalized.keywordDifficulty,
            competitorsCount: normalized.competitorMetrics.length,
          },
          snapshot: { ...normalized, fromCache: true },
          fetchedAt,
          providerUpdatedAt: normalized.updatedAt,
          expiresAt: legacy30dExpiresAt,
          isStale: false,
          creditsConsumed: 1,
          lastReadConsumption: 0,
        }),
      );

      // Even before a 30-day soft-TTL expires, reading past 24h from fetchedAt
      // must strip competitorMetrics while preserving provider KD and provenance.
      const after25h = new Date("2026-12-02T01:00:00.000Z");
      const legacyRead = await MangoolsCacheService.getKdResult({
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        now: after25h,
      });
      expect(legacyRead.data?.keywordDifficulty).toBe(18);
      expect(legacyRead.data?.competitorMetrics).toEqual([]);
      expect(legacyRead.envelope?.metricValues.competitorsCount).toBe(0);

      // Explicit stale-cache fallback path (`forceStale = true`) also never serves competitorMetrics.
      forceStale = true;
      const staleRead = await MangoolsCacheService.getKdResult({
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        platform: "desktop",
        now: after25h,
      });
      expect(staleRead.isStale).toBe(true);
      expect(staleRead.data?.keywordDifficulty).toBe(18);
      expect(staleRead.data?.competitorMetrics).toEqual([]);
      expect(staleRead.envelope?.metricValues.competitorsCount).toBe(0);
    });
  });
});
