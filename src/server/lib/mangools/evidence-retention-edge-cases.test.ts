import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MangoolsSerpEvidenceEnvelopeV1 } from "./types";

vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: vi.fn(),
}));

type MockR2Entry = {
  rawJson: string;
  expiresAtMs: number;
};

const mockR2Store = new Map<string, MockR2Entry>();
let mockNowMs = Date.parse("2026-12-01T18:05:11.642Z");

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => {
    const entry = mockR2Store.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs < mockNowMs) return null;
    return JSON.parse(entry.rawJson);
  }),
  getStaleCached: vi.fn(async (key: string) => {
    const entry = mockR2Store.get(key);
    return entry ? JSON.parse(entry.rawJson) : null;
  }),
  setCached: vi.fn(async (key: string, data: unknown, ttlSeconds: number) => {
    mockR2Store.set(key, {
      rawJson: JSON.stringify(data),
      expiresAtMs: mockNowMs + ttlSeconds * 1000,
    });
  }),
  deleteCached: vi.fn(async (key: string) => {
    mockR2Store.delete(key);
  }),
}));

import {
  computeEffectiveEvidenceExpiryMs,
  computeEvidenceIntegrityHash,
  MangoolsCacheService,
} from "./cache";
import {
  buildMangoolsCacheKey,
  buildMangoolsSerpEvidenceKey,
  MANGOOLS_EVIDENCE_TTL_SECONDS,
} from "./credits";
import { MangoolsClient } from "./client";
import { PHASE2C_TOP_LEVEL_METADATA_FIXTURE } from "./fixtures/mangools-serp-fixture";

function buildLegacy30DayEvidenceEnvelope(fetchIso: string): {
  key: string;
  envelope: MangoolsSerpEvidenceEnvelopeV1;
  expiresAtIso: string;
} {
  const fetchMs = Date.parse(fetchIso);
  const ttlSeconds = 30 * 86_400;
  const expiresAtIso = new Date(fetchMs + ttlSeconds * 1000).toISOString();
  const scope = {
    organizationId: "org-disposable",
    projectId: "proj-disposable",
    accountFingerprint: "acct-disposable",
  };
  const base: Omit<MangoolsSerpEvidenceEnvelopeV1, "integrityHash"> = {
    schemaVersion: "v1",
    provider: "mangools",
    endpoint: "/kwfinder/serps",
    retentionPolicy: "bounded_structured_evidence",
    ttlSeconds,
    expiresAt: expiresAtIso,
    requestedKeyword: "عشب صناعي",
    normalizedKeyword: "عشب صناعي",
    countryCode: "EG",
    locationCode: 2818,
    languageCode: "ar",
    platform: "desktop",
    searchEngine: "google",
    requestTimestamp: fetchIso,
    providerMeasuredAt: fetchIso,
    serpCreatedAt: null,
    fetchTimestamp: fetchIso,
    originalProviderKd: 23,
    serpFeatures: [],
    serpFeaturesImpact: null,
    searchIntent: null,
    contentTypes: null,
    kwOpps: null,
    nonOrganicItems: [],
    normalizedUrlEvidence: [
      {
        rank: 1,
        url: "https://example-turf.test/artificial-grass",
        title: "عشب صناعي",
        domain: "example-turf.test",
        description: "Disposable fixture item",
        da: 18,
        pa: 26,
        cf: 14,
        tf: 11,
        lps: 12,
        ev: 100,
        links: 1,
        refDomains: 1,
        fbShares: 0,
      },
    ],
    sanitizedProviderSummary: {
      rawPayloadRetained: false,
      retentionNotice: "Disposable Stage A legacy 30-day fixture",
    },
    ...scope,
  };
  return {
    key: buildMangoolsSerpEvidenceKey({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      ...scope,
    }),
    envelope: {
      ...base,
      integrityHash: computeEvidenceIntegrityHash(base),
    },
    expiresAtIso,
  };
}

describe("Mangools SERP Evidence Retention Edge Cases (disposable fixtures)", () => {
  const T0_ISO = "2026-12-01T18:05:11.642Z";
  const T0_MS = Date.parse(T0_ISO);

  beforeEach(() => {
    mockR2Store.clear();
    mockNowMs = T0_MS;
    vi.useFakeTimers();
    vi.setSystemTime(T0_MS);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("1-3. Enforces 24h effective expiration from fetchTimestamp on legacy 30-day envelopes and honors shorter stored expiry", async () => {
    const { key, envelope, expiresAtIso } =
      buildLegacy30DayEvidenceEnvelope(T0_ISO);
    // Simulate Stage A R2 customMetadata having a 30-day expiration
    mockR2Store.set(key, {
      rawJson: JSON.stringify(envelope),
      expiresAtMs: Date.parse(expiresAtIso),
    });

    // Effective expiration is min(T0 + 30d, T0 + 24h) = T0 + 24h
    expect(computeEffectiveEvidenceExpiryMs(envelope)).toBe(
      T0_MS + MANGOOLS_EVIDENCE_TTL_SECONDS * 1000,
    );

    // Shorter stored expiry (<24h) is still respected via Math.min
    const shorterExpiryMs = T0_MS + 3_600_000;
    expect(
      computeEffectiveEvidenceExpiryMs({
        fetchTimestamp: T0_ISO,
        expiresAt: new Date(shorterExpiryMs).toISOString(),
      }),
    ).toBe(shorterExpiryMs);

    // Missing/unparseable fetchTimestamp fails closed (null)
    expect(
      computeEffectiveEvidenceExpiryMs({
        fetchTimestamp: "invalid-date",
        expiresAt: expiresAtIso,
      }),
    ).toBeNull();

    // Within 24h (T0 + 12h): legacy 30-day envelope remains readable with intact hash
    const within24h = new Date(T0_MS + 12 * 3_600_000);
    mockNowMs = within24h.getTime();
    vi.setSystemTime(within24h);
    const read12h = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-disposable",
      projectId: "proj-disposable",
      accountFingerprint: "acct-disposable",
      now: within24h,
    });
    expect(read12h.envelope).not.toBeNull();
    expect(read12h.integrityValid).toBe(true);
    expect(read12h.isStale).toBe(false);
    expect(read12h.expiredAndDeleted).toBe(false);
    expect(mockR2Store.has(key)).toBe(true);

    // Past 24h (T0 + 24h + 1ms) — 29 days BEFORE stored expiresAt: rejected & physically deleted
    const past24h = new Date(T0_MS + MANGOOLS_EVIDENCE_TTL_SECONDS * 1000 + 1);
    mockNowMs = past24h.getTime();
    vi.setSystemTime(past24h);
    const readPast24h = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-disposable",
      projectId: "proj-disposable",
      accountFingerprint: "acct-disposable",
      now: past24h,
    });
    expect(readPast24h).toEqual({
      envelope: null,
      isStale: false,
      expiredAndDeleted: true,
      integrityValid: false,
      creditsConsumedOnRead: 0,
    });
    expect(mockR2Store.has(key)).toBe(false);

    const { deleteCached } = await import("@/server/lib/r2-cache");
    expect(vi.mocked(deleteCached)).toHaveBeenCalledWith(key);
  });

  it("4. Proves deletion-on-read does NOT physically delete expired objects that are never read again", async () => {
    const { key, envelope, expiresAtIso } =
      buildLegacy30DayEvidenceEnvelope(T0_ISO);
    mockR2Store.set(key, {
      rawJson: JSON.stringify(envelope),
      expiresAtMs: Date.parse(expiresAtIso),
    });

    // Advance time past BOTH 24h policy and 30-day stored TTL without calling getSerpEvidenceEnvelope
    const day35 = T0_MS + 35 * 86_400_000;
    mockNowMs = day35;
    vi.setSystemTime(day35);

    // Unread object still physically lingers in R2 storage until read or explicitly swept
    expect(mockR2Store.has(key)).toBe(true);
  });

  it("5-6. Distinguishes physical deletion of evidence envelopes vs stale-serving of duplicate normalized KD envelopes", async () => {
    const client = new MangoolsClient({ apiKey: "disposable-test-key" });
    const parsed = client.parseSerpResponse(
      PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
      "التسوق الإلكتروني العربي",
      2818,
      "ar",
      "desktop",
    );

    const scope = {
      organizationId: "org-dup",
      projectId: "proj-dup",
      accountFingerprint: "acct-dup",
    };

    const saved = await MangoolsCacheService.saveKdResultWithEvidence({
      normalizedResult: parsed,
      rawResponse: PHASE2C_TOP_LEVEL_METADATA_FIXTURE,
      ...scope,
    });

    const evidenceKey = saved.evidenceReference!;
    const kdKey = buildMangoolsCacheKey({
      keyword: "التسوق الإلكتروني العربي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      ...scope,
    });

    expect(mockR2Store.has(evidenceKey)).toBe(true);
    expect(mockR2Store.has(kdKey)).toBe(true);

    // Both envelopes hold competitor/URL authority records
    const rawKd = JSON.parse(mockR2Store.get(kdKey)!.rawJson) as {
      snapshot: { competitorMetrics: unknown[] };
    };
    const rawEv = JSON.parse(mockR2Store.get(evidenceKey)!.rawJson) as {
      ttlSeconds: number;
      normalizedUrlEvidence: unknown[];
    };
    expect(rawEv.ttlSeconds).toBe(86400);
    expect(rawEv.normalizedUrlEvidence.length).toBeGreaterThan(0);
    expect(rawKd.snapshot.competitorMetrics.length).toBe(
      rawEv.normalizedUrlEvidence.length,
    );

    // Advance past 24h R2 soft TTL
    const after25h = T0_MS + 25 * 3_600_000;
    mockNowMs = after25h;
    vi.setSystemTime(after25h);

    // Evidence envelope read -> physically deleted, never served stale
    const evRead = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "التسوق الإلكتروني العربي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      ...scope,
      now: new Date(after25h),
    });
    expect(evRead.envelope).toBeNull();
    expect(evRead.isStale).toBe(false);
    expect(evRead.expiredAndDeleted).toBe(true);
    expect(mockR2Store.has(evidenceKey)).toBe(false);

    // Normalized KD envelope read -> served as stale WITHOUT leaking expired duplicate competitorMetrics
    const kdRead = await MangoolsCacheService.getKdResult({
      keyword: "التسوق الإلكتروني العربي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      ...scope,
      now: new Date(after25h),
    });
    expect(kdRead.isStale).toBe(true);
    expect(kdRead.data).not.toBeNull();
    expect(kdRead.data?.keywordDifficulty).toBe(parsed.keywordDifficulty);
    expect(kdRead.data?.competitorMetrics).toEqual([]);
    expect(kdRead.envelope?.metricValues.competitorsCount).toBe(0);
    expect(mockR2Store.has(kdKey)).toBe(true);
  });

  it("7. Preserves integrityHash validation on legacy 30-day envelopes and deletes tampered expired envelopes", async () => {
    const { key, envelope, expiresAtIso } =
      buildLegacy30DayEvidenceEnvelope(T0_ISO);
    mockR2Store.set(key, {
      rawJson: JSON.stringify(envelope),
      expiresAtMs: Date.parse(expiresAtIso),
    });

    // Tamper within 24h -> integrityValid=false, object stays until expiry or explicit purge
    const parsed = JSON.parse(mockR2Store.get(key)!.rawJson) as Record<
      string,
      unknown
    >;
    parsed.originalProviderKd = 88;
    mockR2Store.set(key, {
      rawJson: JSON.stringify(parsed),
      expiresAtMs: Date.parse(expiresAtIso),
    });

    const within24h = new Date(T0_MS + 2 * 3_600_000);
    mockNowMs = within24h.getTime();
    vi.setSystemTime(within24h);
    const tamperedWithin = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-disposable",
      projectId: "proj-disposable",
      accountFingerprint: "acct-disposable",
      now: within24h,
    });
    expect(tamperedWithin.integrityValid).toBe(false);
    expect(tamperedWithin.expiredAndDeleted).toBe(false);

    // Past 24h -> even tampered legacy 30-day object is physically deleted on read
    const past24h = new Date(T0_MS + 25 * 3_600_000);
    mockNowMs = past24h.getTime();
    vi.setSystemTime(past24h);
    const tamperedExpired = await MangoolsCacheService.getSerpEvidenceEnvelope({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org-disposable",
      projectId: "proj-disposable",
      accountFingerprint: "acct-disposable",
      now: past24h,
    });
    expect(tamperedExpired.envelope).toBeNull();
    expect(tamperedExpired.expiredAndDeleted).toBe(true);
    expect(mockR2Store.has(key)).toBe(false);
  });
});
