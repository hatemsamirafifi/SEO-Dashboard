import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock cloudflare:workers
vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: vi.fn(),
}));

const r2State = vi.hoisted(() => ({
  store: new Map<string, string>(),
  failWrites: false,
  failReads: false,
}));

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => {
    if (r2State.failReads) throw new Error("R2 read outage");
    const raw = r2State.store.get(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  }),
  setCached: vi.fn(async (key: string, value: unknown) => {
    if (r2State.failWrites) throw new Error("R2 write outage");
    r2State.store.set(key, JSON.stringify(value));
  }),
}));

import { MangoolsCacheService } from "./cache";
import {
  getMangoolsCacheTelemetry,
  MANGOOLS_CACHE_HIT_TELEMETRY_DELTA,
  recordMangoolsCacheTelemetry,
  resetMangoolsCacheTelemetryForTests,
} from "./telemetry";

describe("Mangools bounded cache telemetry", () => {
  beforeEach(() => {
    resetMangoolsCacheTelemetryForTests();
    r2State.store.clear();
    r2State.failWrites = false;
    r2State.failReads = false;
  });

  it("accumulates deltas under one bounded key", async () => {
    await recordMangoolsCacheTelemetry("org_telemetry_01", {
      upstreamRequests: 2,
      billableRequests: 2,
      estimatedUnits: 3,
      observedUnits: 1,
      actualQuotaUnits: 1,
    });
    await recordMangoolsCacheTelemetry("org_telemetry_01", {
      logicalLookups: 4,
      cacheHits: 3,
      avoidedProviderRequests: 3,
    });

    const telemetry = await getMangoolsCacheTelemetry("org_telemetry_01");
    expect(telemetry.upstreamRequests).toBe(2);
    expect(telemetry.billableRequests).toBe(2);
    expect(telemetry.estimatedUnits).toBe(3);
    expect(telemetry.observedUnits).toBe(1);
    expect(telemetry.actualQuotaUnits).toBe(1);
    expect(telemetry.logicalLookups).toBe(4);
    expect(telemetry.cacheHits).toBe(3);
    expect(telemetry.avoidedProviderRequests).toBe(3);
    expect(telemetry.dayKey).toBe(new Date().toISOString().slice(0, 10));
  });

  it("isolates organizations and leaves unsupported lookups at zero", async () => {
    await recordMangoolsCacheTelemetry("org_telemetry_01", { cacheHits: 5 });
    const other = await getMangoolsCacheTelemetry("org_other");
    expect(other.cacheHits).toBe(0);

    // A miss (nothing cached) must not count as a cache hit.
    await MangoolsCacheService.getKdResult({
      keyword: "never-cached-key",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org_other",
      projectId: "proj",
      accountFingerprint: "fp",
    });
    expect((await getMangoolsCacheTelemetry("org_other")).cacheHits).toBe(0);
  });

  it("survives R2 read and write outages via the memory fallback", async () => {
    r2State.failReads = true;
    await recordMangoolsCacheTelemetry("org_telemetry_01", { cacheHits: 2 });
    r2State.failReads = false;

    expect(
      (await getMangoolsCacheTelemetry("org_telemetry_01")).cacheHits,
    ).toBe(2);

    r2State.failWrites = true;
    await expect(
      recordMangoolsCacheTelemetry("org_telemetry_01", { cacheHits: 1 }),
    ).resolves.toMatchObject({ cacheHits: 3 });
    r2State.failWrites = false;
    expect(
      (await getMangoolsCacheTelemetry("org_telemetry_01")).cacheHits,
    ).toBe(3);
  });

  it("keeps previous-day counters out of the current-day view", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await recordMangoolsCacheTelemetry(
      "org_telemetry_01",
      { cacheHits: 7 },
      yesterday,
    );
    const today = await getMangoolsCacheTelemetry("org_telemetry_01");
    expect(today.cacheHits).toBe(0);
    expect(today.dayKey).toBe(new Date().toISOString().slice(0, 10));
  });

  it("increments cacheHits and avoidedProviderRequests on cache hits from MangoolsCacheService", async () => {
    await MangoolsCacheService.saveKdResult(
      {
        keyword: "إنشاء ملاعب صناعية",
        keywordDifficulty: 18,
        source: "mangools",
        status: "available",
        rankUpdatedAt: null,
        updatedAt: "2026-11-23T21:55:25.000Z",
        platform: "desktop",
        locationCode: 2818,
        languageCode: "ar",
        fromCache: false,
        confidence: "observed",
        competitorMetrics: [],
      },
      {
        organizationId: "cache-org-01",
        projectId: "proj",
        accountFingerprint: "fp",
      },
    );

    const scope = {
      organizationId: "cache-org-01",
      projectId: "proj",
      accountFingerprint: "fp",
    };
    const before = await getMangoolsCacheTelemetry("cache-org-01");
    const lookup = await MangoolsCacheService.getKdResult({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      ...scope,
    });
    const after = await getMangoolsCacheTelemetry("cache-org-01");

    expect(lookup.data?.keywordDifficulty).toBe(18);
    expect(after.cacheHits).toBe(before.cacheHits + 1);
    expect(after.avoidedProviderRequests).toBe(
      before.avoidedProviderRequests + 1,
    );
    expect(after.logicalLookups).toBe(before.logicalLookups + 1);
    expect(MANGOOLS_CACHE_HIT_TELEMETRY_DELTA.cacheHits).toBe(1);
  });
});
