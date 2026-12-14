import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import type { PlatformProxy } from "wrangler";

// The r2-cache/cas-storage modules read `env` from "cloudflare:workers" at
// each call, so a live getter lets this suite swap in the real Miniflare
// proxy env — including a fresh proxy after a forced dispose ("worker
// restart") that persists to the SAME directory. No R2 mocks anywhere.
const envHolder = vi.hoisted(() => ({ env: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({
  get env() {
    return envHolder.env;
  },
  waitUntil: vi.fn(),
}));

import {
  getCachedWithEtag,
  putCachedIfMatch,
  setCached,
} from "@/server/lib/r2-cache";
import {
  buildKeywordPlannerLedgerKey,
  commitKeywordPlannerOperation,
  getKeywordPlannerSpendSummary,
  listKeywordPlannerUsageEvents,
  markKeywordPlannerOperationUncertain,
  releaseKeywordPlannerOperation,
  reserveKeywordPlannerOperation,
} from "./quota-repository";
import {
  issueKeywordPlannerConfirmationToken,
  verifyAndConsumeKeywordPlannerConfirmationToken,
  type KeywordPlannerConfirmationBounds,
} from "./confirmation";
import {
  getCachedKeywordPlannerObservation,
  listCachedKeywordPlannerObservationsForScope,
  saveKeywordPlannerObservations,
} from "./cache";
import { normalizeHistoricalMetricsResponse } from "./normalize";

let proxy: PlatformProxy | null = null;
let persistDir = "";

beforeAll(async () => {
  persistDir = mkdtempSync(join(tmpdir(), "openseo-planner-r2-real-"));
  const { getPlatformProxy } = await import("wrangler");
  proxy = await getPlatformProxy({
    persist: { path: persistDir },
    remoteBindings: false,
  });
  envHolder.env = proxy.env as unknown;
}, 180_000);

afterAll(async () => {
  envHolder.env = undefined;
  await proxy?.dispose();
  proxy = null;
  if (persistDir) {
    rmSync(persistDir, { recursive: true, force: true });
  }
});

async function restartProxy(): Promise<void> {
  envHolder.env = undefined;
  await proxy?.dispose();
  proxy = null;
  const { getPlatformProxy } = await import("wrangler");
  // Same persist directory: durable R2 state must survive the restart.
  proxy = await getPlatformProxy({
    persist: { path: persistDir },
    remoteBindings: false,
  });
  envHolder.env = proxy.env as unknown;
}

function tokenBounds(
  overrides: Partial<KeywordPlannerConfirmationBounds> = {},
): KeywordPlannerConfirmationBounds {
  return {
    organizationId: "org_planner_r2real",
    projectId: "proj_planner_r2real",
    customerId: "1234567890",
    loginCustomerId: null,
    grantAccountId: "grant-r2real-1",
    cloudProjectContext: "gcp-project:r2real",
    billingCurrencyCode: "AED",
    keywords: ["إنشاء ملاعب صناعية"],
    fields: ["historicalMetrics"],
    locationCode: 2818,
    languageCode: "ar",
    network: "GOOGLE_SEARCH",
    yearMonthRange: {
      start: { year: 2025, month: 11 },
      end: { year: 2026, month: 10 },
    },
    maxOperations: 1,
    ...overrides,
  };
}

async function reserve(input: {
  accountHash: string;
  projectId?: string | null;
  operations?: number;
  dailyLimit?: number;
  monthlyLimit?: number;
  spacingMs?: number;
  now?: Date;
  reservationTtlMs?: number;
}) {
  return reserveKeywordPlannerOperation({
    accountHash: input.accountHash,
    organizationId: "org_planner_r2real",
    projectId: input.projectId ?? "proj_A",
    operationType: "keyword_metrics_batch",
    operations: input.operations ?? 1,
    keywordCount: 4,
    dailyLimit: input.dailyLimit ?? 10,
    monthlyLimit: input.monthlyLimit ?? 100,
    rateLimitSpacingMs: input.spacingMs ?? 0,
    now: input.now,
    reservationTtlMs: input.reservationTtlMs,
  });
}

describe("Planner CAS protection on REAL Miniflare R2 (no mocks)", () => {
  it("lets exactly one concurrent worker grab the last daily operation", async () => {
    const accountHash = "hash:race-one";
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () => reserve({ accountHash, dailyLimit: 1 })),
    );
    const fulfilled = attempts.filter((s) => s.status === "fulfilled");
    const rejected = attempts.filter(
      (s): s is PromiseRejectedResult => s.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(7);
    for (const r of rejected) {
      expect(String(r.reason)).toMatch(/Daily operation limit reached/);
    }
    const summary = await getKeywordPlannerSpendSummary(
      accountHash,
      new Date(),
      { dailyLimit: 1, monthlyLimit: 10 },
    );
    expect(summary.dailyReserved).toBe(1);
    expect(summary.dailyRemaining).toBe(0);
  }, 60_000);

  it("enforces the physical cap across projects sharing the same account", async () => {
    const accountHash = "hash:shared-cap";
    const a1 = await reserve({
      accountHash,
      projectId: "proj_A",
      operations: 2,
      dailyLimit: 3,
    });
    const b1 = await reserve({
      accountHash,
      projectId: "proj_B",
      operations: 1,
      dailyLimit: 3,
    });
    expect(a1.operationsReserved).toBe(2);
    expect(b1.operationsReserved).toBe(1);
    await expect(
      reserve({
        accountHash,
        projectId: "proj_A",
        operations: 1,
        dailyLimit: 3,
      }),
    ).rejects.toThrow(/Daily operation limit reached/);
    await commitKeywordPlannerOperation({
      accountHash,
      reservationId: a1.reservationId,
    });
    await commitKeywordPlannerOperation({
      accountHash,
      reservationId: b1.reservationId,
    });
    const summary = await getKeywordPlannerSpendSummary(
      accountHash,
      new Date(),
      { dailyLimit: 3, monthlyLimit: 10 },
    );
    expect(summary.dailyUsed).toBe(3);
    expect(summary.dailyRemaining).toBe(0);
    // Even after commit, the shared physical cap stays enforced.
    await expect(
      reserve({
        accountHash,
        projectId: "proj_B",
        operations: 1,
        dailyLimit: 3,
      }),
    ).rejects.toThrow(/Daily operation limit reached/);
  }, 60_000);

  it("consumes a confirmation token exactly once: 1 of 8 concurrent consumers wins", async () => {
    const { token } = await issueKeywordPlannerConfirmationToken({
      bounds: tokenBounds(),
    });
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        verifyAndConsumeKeywordPlannerConfirmationToken({
          token,
          bounds: tokenBounds(),
        }),
      ),
    );
    const fulfilled = attempts.filter((s) => s.status === "fulfilled");
    const rejected = attempts.filter(
      (s): s is PromiseRejectedResult => s.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(7);
    for (const r of rejected) {
      expect(String(r.reason)).toMatch(
        /consumed concurrently|already been used/,
      );
    }
    // Any later consumer is rejected too.
    await expect(
      verifyAndConsumeKeywordPlannerConfirmationToken({
        token,
        bounds: tokenBounds(),
      }),
    ).rejects.toThrow(/already been used/);
  }, 60_000);

  it("rejects tokens whose bound fields do not match", async () => {
    const { token } = await issueKeywordPlannerConfirmationToken({
      bounds: tokenBounds(),
    });
    await expect(
      verifyAndConsumeKeywordPlannerConfirmationToken({
        token,
        bounds: tokenBounds({ keywords: ["شركة انشاء ملاعب صناعية"] }),
      }),
    ).rejects.toThrow(/mismatched: keywords/);
    await expect(
      verifyAndConsumeKeywordPlannerConfirmationToken({
        token,
        bounds: tokenBounds({ customerId: "1234567891" }),
      }),
    ).rejects.toThrow(/mismatched: customerId/);
    await expect(
      verifyAndConsumeKeywordPlannerConfirmationToken({
        token,
        bounds: tokenBounds({ locationCode: 2840 }),
      }),
    ).rejects.toThrow(/mismatched: locationCode/);
    // The mismatched consumers did NOT consume the token.
    await expect(
      verifyAndConsumeKeywordPlannerConfirmationToken({
        token,
        bounds: tokenBounds(),
      }),
    ).resolves.toMatchObject({ token, usedAt: null });
  }, 60_000);

  it("survives a worker restart: consumed tokens, in-flight spend and expired-reservation promotion", async () => {
    const accountHash = "hash:restart";
    // 1. In-flight reservation holds worst-case operations before restart.
    const r1 = await reserve({
      accountHash,
      operations: 3,
      reservationTtlMs: 600_000,
    });
    let summary = await getKeywordPlannerSpendSummary(accountHash, new Date(), {
      dailyLimit: 10,
      monthlyLimit: 100,
    });
    expect(summary.dailyReserved).toBe(3);
    expect(summary.dailyUsed).toBe(0);

    // 2. A consumed confirmation token is durably consumed.
    const { token } = await issueKeywordPlannerConfirmationToken({
      bounds: tokenBounds(),
    });
    await verifyAndConsumeKeywordPlannerConfirmationToken({
      token,
      bounds: tokenBounds(),
    });

    // 3. Implant a crashed worker's expired reservation into durable state.
    const ledgerKey = buildKeywordPlannerLedgerKey(accountHash);
    const read = await getCachedWithEtag(ledgerKey);
    expect(read.data).toBeTruthy();
    const ledger = read.data as {
      inFlight: Record<string, unknown>;
      daily: Record<
        string,
        { operations: number; uncertainOperations: number }
      >;
    };
    const nowMs = Date.now();
    ledger.inFlight["res-expired-crash"] = {
      reservationId: "res-expired-crash",
      organizationId: "org_planner_r2real",
      projectId: "proj_A",
      operationType: "keyword_metrics_batch",
      operationsReserved: 2,
      status: "reserved",
      keywordCount: 4,
      reservedAt: new Date(nowMs - 60_000).toISOString(),
      expiresAt: new Date(nowMs - 5_000).toISOString(),
    };
    expect(
      await putCachedIfMatch(ledgerKey, ledger, 100 * 24 * 60 * 60, read.etag),
    ).toBe(true);

    // 4. WORKER RESTART: same persist directory, fresh proxy.
    await restartProxy();

    // 4a. The consumed token replay is STILL rejected from durable R2 state.
    await expect(
      verifyAndConsumeKeywordPlannerConfirmationToken({
        token,
        bounds: tokenBounds(),
      }),
    ).rejects.toThrow(/already been used/);

    // 4b. The in-flight reservation survived with its worst-case units.
    summary = await getKeywordPlannerSpendSummary(accountHash, new Date(), {
      dailyLimit: 10,
      monthlyLimit: 100,
    });
    expect(summary.dailyReserved).toBe(3);

    // 4c. The expired crashed reservation was promoted to `uncertain` by the
    // first post-restart ledger touch (conservative worst-case accounting).
    expect(summary.dailyUncertain).toBe(2);
    expect(summary.dailyRemaining).toBe(5); // 10 - (0 used + 2 uncertain + 3 in flight)
    const usage = await listKeywordPlannerUsageEvents(accountHash, 20);
    expect(
      usage.some(
        (event) =>
          event.status === "promoted" && event.operationsReserved === 2,
      ),
    ).toBe(true);

    // 5. Commit still works after the restart for the surviving reservation.
    await commitKeywordPlannerOperation({
      accountHash,
      reservationId: r1.reservationId,
    });
    summary = await getKeywordPlannerSpendSummary(accountHash, new Date(), {
      dailyLimit: 10,
      monthlyLimit: 100,
    });
    expect(summary.dailyUsed).toBe(3);
    expect(summary.dailyReserved).toBe(0);
    expect(summary.dailyUncertain).toBe(2);
    // An already-promoted reservation can never be released or re-committed.
    await expect(
      releaseKeywordPlannerOperation({
        accountHash,
        reservationId: "res-expired-crash",
      }),
    ).resolves.toMatchObject({ ok: false });
  }, 120_000);

  it("holds worst-case operations on ambiguous failures and enforces dispatch spacing", async () => {
    const accountHash = "hash:ambiguous";
    const t0 = new Date("2026-11-29T12:00:00Z");
    const first = await reserve({ accountHash, dailyLimit: 2, now: t0 });
    await markKeywordPlannerOperationUncertain({
      accountHash,
      reservationId: first.reservationId,
      now: t0,
    });
    let summary = await getKeywordPlannerSpendSummary(accountHash, t0, {
      dailyLimit: 2,
      monthlyLimit: 10,
    });
    expect(summary.dailyUncertain).toBe(1);
    // Second operation still fits (2 = limit); third is refused.
    const second = await reserve({ accountHash, dailyLimit: 2, now: t0 });
    await expect(
      reserve({ accountHash, dailyLimit: 2, now: t0 }),
    ).rejects.toThrow(/Daily operation limit reached/);
    // Ambiguous outcome is never silently downgraded to released.
    await expect(
      releaseKeywordPlannerOperation({
        accountHash,
        reservationId: second.reservationId,
        now: t0,
      }),
    ).resolves.toMatchObject({ ok: true });

    // Dispatch spacing: a fresh ledger refuses back-to-back dispatch inside spacingMs.
    const spacingHash = "hash:spacing";
    const spaced = await reserve({
      accountHash: spacingHash,
      spacingMs: 5_000,
      now: t0,
    });
    await commitKeywordPlannerOperation({
      accountHash: spacingHash,
      reservationId: spaced.reservationId,
      now: t0,
    });
    await expect(
      reserve({
        accountHash: spacingHash,
        spacingMs: 5_000,
        now: new Date(t0.getTime() + 1_000),
      }),
    ).rejects.toThrow(/Rate-limit spacing/);
    await expect(
      reserve({
        accountHash: spacingHash,
        spacingMs: 5_000,
        now: new Date(t0.getTime() + 5_001),
      }),
    ).resolves.toMatchObject({ status: "reserved" });
  }, 60_000);

  it("keeps the google-ads-keyword-planner cache namespace isolated and hydratable", async () => {
    const now = new Date("2026-11-29T13:00:00Z");
    const raw = {
      results: [
        {
          text: "انشاء ملعب كرة قدم صناعي",
          closeVariants: ["إنشاء ملعب كرة قدم صناعي"],
          keywordMetrics: {
            avgMonthlySearches: "210",
            averageCpcMicros: "1750000",
            monthlySearchVolumes: [
              { year: "2025", month: "NOVEMBER", monthlySearches: "180" },
            ],
          },
        },
      ],
    };
    const identity = {
      organizationId: "org_cache_a",
      accountHash: "hash:cache",
      submittedKeyword: "إنشاء ملعب كرة قدم صناعي",
      locationCode: 2818,
      languageCode: "ar",
      network: "GOOGLE_SEARCH" as const,
      dateRangeKey: "2025-11..2026-10",
      currencyCode: "AED",
    };
    const result = await normalizeHistoricalMetricsResponse(raw, {
      submittedKeywords: ["إنشاء ملعب كرة قدم صناعي"],
      accountHash: identity.accountHash,
      network: "GOOGLE_SEARCH",
      locationCode: 2818,
      languageCode: "ar",
      dateRange: {
        start: { year: 2025, month: 11 },
        end: { year: 2026, month: 10 },
      },
      currencyCode: "AED",
      marketCurrencyCode: "EGP",
      providerTimestamp: now.toISOString(),
      fetchedAt: now.toISOString(),
    });
    await saveKeywordPlannerObservations({
      organizationId: identity.organizationId,
      accountHash: identity.accountHash,
      result,
      ttlSeconds: 60,
      now,
    });

    // Same identity hits the cache with everything preserved. The exact
    // submitted (hamza) variant joined the canonical row's group, so this
    // entry is the variant observation itself.
    const hit = await getCachedKeywordPlannerObservation({ ...identity, now });

    expect(hit?.cacheVersion).toBe(1);
    expect(hit?.submittedKeyword).toBe("إنشاء ملعب كرة قدم صناعي");
    expect(hit?.canonicalKeyword).toBe("انشاء ملعب كرة قدم صناعي");
    expect(hit?.wasReturnedByProvider).toBe(true);
    expect(hit?.closeVariants).toEqual([]);
    expect(hit?.sharedMeasurementId).toBe(
      result.groups[0]?.sharedMeasurementId,
    );
    expect(hit?.metrics.averageCpc).toBeCloseTo(1.75, 10);
    expect(hit?.metrics.monthlySearchVolumes[0]?.searches).toBe(180);
    expect(hit?.currencyCode).toBe("AED");
    expect(hit?.providerTimestamp).toBe(now.toISOString());
    expect(Date.parse(hit?.expiresAt ?? "")).toBeGreaterThan(now.getTime());

    // Identity dimensions are exhaustive: org, keyword, currency.
    expect(
      await getCachedKeywordPlannerObservation({
        ...identity,
        organizationId: "org_cache_b",
      }),
    ).toBeNull();
    expect(
      await getCachedKeywordPlannerObservation({
        ...identity,
        currencyCode: "EGP",
      }),
    ).toBeNull();
    expect(
      await getCachedKeywordPlannerObservation({
        ...identity,
        submittedKeyword: "شركة انشاء ملاعب صناعية",
      }),
    ).toBeNull();
    // Once expired it is a miss (soft-TTL metadata honoured by the cache).
    expect(
      await getCachedKeywordPlannerObservation({
        ...identity,
        now: new Date(now.getTime() + 120_000),
      }),
    ).toBeNull();

    // Scope index hydration: bounded list, ours only, no legacy namespace bleed.
    await setCached("google-ads-planner:legacy-marker", { legacy: true }, 120);
    const hydrated = await listCachedKeywordPlannerObservationsForScope({
      organizationId: "org_cache_a",
      locationCode: 2818,
      languageCode: "ar",
      now,
    });
    expect(hydrated.map((entry) => entry.submittedKeyword).toSorted()).toEqual(
      ["إنشاء ملعب كرة قدم صناعي", "انشاء ملعب كرة قدم صناعي"].toSorted(),
    );
    // The canonical entry is the one carrying the close-variant list.
    const canonicalEntry = hydrated.find(
      (entry) =>
        entry.canonicalKeyword === "انشاء ملعب كرة قدم صناعي" &&
        entry.submittedKeyword === "انشاء ملعب كرة قدم صناعي",
    );
    expect(canonicalEntry?.closeVariants).toEqual(["إنشاء ملعب كرة قدم صناعي"]);
    expect(
      new Set(hydrated.map((entry) => entry.sharedMeasurementId)).size,
    ).toBe(1);
    expect(
      await listCachedKeywordPlannerObservationsForScope({
        organizationId: "org_cache_b",
        locationCode: 2818,
        languageCode: "ar",
        now,
      }),
    ).toHaveLength(0);
  }, 90_000);
});
