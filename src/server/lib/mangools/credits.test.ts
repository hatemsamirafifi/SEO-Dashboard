import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: vi.fn(),
}));

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async () => null),
  getStaleCached: vi.fn(async () => null),
  setCached: vi.fn(async () => {}),
}));
import {
  buildAccountHashFromKey,
  buildMangoolsCacheKey,
  computeMangoolsQuotaSnapshotDelta,
  deduplicateMangoolsRequest,
  getOrganizationMangoolsSpend,
  MANGOOLS_LOOKUP_COST,
  reconcileMangoolsReservationAfterRequest,
  reserveMangoolsCredits,
  resetMangoolsCreditGuardState,
} from "./credits";
import { MangoolsClient } from "./client";
import { MangoolsAuthError, MangoolsQuotaError } from "./errors";
import type { MangoolsNormalizedPoolStatus } from "./types";

function linksPoolFixture(
  overrides: Partial<MangoolsNormalizedPoolStatus> = {},
): MangoolsNormalizedPoolStatus {
  return {
    limit: 2000,
    remaining: 2000,
    welcomeLimit: 0,
    welcomeRemaining: 0,
    dailyLimit: 2000,
    dailyRemaining: 2000,
    resetInSeconds: null,
    chargeSource: "daily",
    ...overrides,
  };
}
import {
  EXHAUSTED_MANGOOLS_LIMITS_FIXTURE,
  UNAUTHENTICATED_MANGOOLS_LIMITS_FIXTURE,
  VERIFIED_MANGOOLS_LIMITS_FIXTURE,
} from "./fixtures/mangools-serp-fixture";

describe("Mangools Credit & Quota Protection", () => {
  const organizationId = "org_test_mangools_001";

  beforeEach(() => {
    resetMangoolsCreditGuardState();
  });

  it("enforces strict per-request budget of 1 SERP lookup", () => {
    expect(MANGOOLS_LOOKUP_COST).toBe(1);
  });

  it("builds deterministic cache keys differentiating platform, market, language, and keyword", () => {
    const keyDesktopEg = buildMangoolsCacheKey({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
    });

    const keyMobileEg = buildMangoolsCacheKey({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "mobile",
    });

    const keyDesktopSa = buildMangoolsCacheKey({
      keyword: "إنشاء ملاعب صناعية",
      locationCode: 2682,
      languageCode: "ar",
      platform: "desktop",
    });

    expect(keyDesktopEg).not.toBe(keyMobileEg);
    expect(keyDesktopEg).not.toBe(keyDesktopSa);
    expect(keyDesktopEg).toContain("2818");
    expect(keyDesktopEg).toContain("desktop");
    expect(keyMobileEg).toContain("mobile");
  });

  it("deduplicates concurrent identical lookups into a single execution", async () => {
    let callCount = 0;
    const fetcher = async () => {
      callCount++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { kd: 18 };
    };

    const cacheKey = "mangools:kd:2818:ar:desktop:test";

    // Launch 5 simultaneous requests for the exact same key
    const results = await Promise.all([
      deduplicateMangoolsRequest(cacheKey, fetcher),
      deduplicateMangoolsRequest(cacheKey, fetcher),
      deduplicateMangoolsRequest(cacheKey, fetcher),
      deduplicateMangoolsRequest(cacheKey, fetcher),
      deduplicateMangoolsRequest(cacheKey, fetcher),
    ]);

    expect(results).toHaveLength(5);
    expect(results[0]).toEqual({ kd: 18 });
    // Exactly 1 execution occurred!
    expect(callCount).toBe(1);
  });

  it("atomically reserves credit and tracks estimated vs verified consumption", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify(VERIFIED_MANGOOLS_LIMITS_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey: "key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const reservation = await reserveMangoolsCredits({
      organizationId,
      client,
    });

    expect(reservation.estimatedCost).toBe(1);
    expect(reservation.reservedCost).toBe(1);
    expect(reservation.verifiedConsumption).toBe(0);

    // Initial state: 1 reserved, 0 spent
    const initialSpend = getOrganizationMangoolsSpend(organizationId);
    expect(initialSpend.reserved).toBe(1);
    expect(initialSpend.spent).toBe(0);

    // Commit 1 verified credit
    await reservation.commit(1);

    expect(reservation.verifiedConsumption).toBe(1);
    const finalSpend = getOrganizationMangoolsSpend(organizationId);
    expect(finalSpend.reserved).toBe(0);
    expect(finalSpend.spent).toBe(1);
  });

  it("releases reserved credits on failure without charging", async () => {
    const reservation = await reserveMangoolsCredits({
      organizationId,
      bypassQuotaCheck: true,
    });

    expect(getOrganizationMangoolsSpend(organizationId).reserved).toBe(1);

    await reservation.release();

    expect(getOrganizationMangoolsSpend(organizationId).reserved).toBe(0);
    expect(getOrganizationMangoolsSpend(organizationId).spent).toBe(0);
  });

  it("rejects lookups when Mangools quota is exhausted", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(JSON.stringify(EXHAUSTED_MANGOOLS_LIMITS_FIXTURE), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const client = new MangoolsClient({
      apiKey: "key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(
      reserveMangoolsCredits({
        organizationId,
        client,
      }),
    ).rejects.toThrow(MangoolsQuotaError);
  });

  it("fails safely when limits endpoint returns zero limits (unauthenticated)", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify(UNAUTHENTICATED_MANGOOLS_LIMITS_FIXTURE),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });

    const client = new MangoolsClient({
      apiKey: "unauth-key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    // Explicit requirement: Do not assume an HTTP 200 from limits endpoint proves valid authentication.
    await expect(
      reserveMangoolsCredits({
        organizationId,
        client,
      }),
    ).rejects.toThrow(MangoolsAuthError);
  });

  it("reserves credits for multi-unit backlink rows and checks daily budget", async () => {
    // Reserve 25 backlink rows
    const reservation = await reserveMangoolsCredits({
      organizationId,
      operationType: "backlink_rows",
      units: 25,
      bypassQuotaCheck: true,
      maxDailyBudget: 30,
    });

    expect(reservation.estimatedCost).toBe(25);
    expect(reservation.operationType).toBe("backlink_rows");

    const spend = getOrganizationMangoolsSpend(organizationId);
    expect(spend.dailyReserved).toBe(25);
    expect(spend.byOperation.backlink_rows.reserved).toBe(25);

    // Another 10 units should fail due to maxDailyBudget = 30 (25 + 10 > 30)
    await expect(
      reserveMangoolsCredits({
        organizationId,
        operationType: "backlink_rows",
        units: 10,
        bypassQuotaCheck: true,
        maxDailyBudget: 30,
      }),
    ).rejects.toThrow(MangoolsQuotaError);

    await reservation.commit(25);
    const postCommit = getOrganizationMangoolsSpend(organizationId);
    expect(postCommit.dailySpent).toBe(25);
    expect(postCommit.dailyReserved).toBe(0);
    expect(postCommit.byOperation.backlink_rows.spent).toBe(25);
  });

  it("handles pool burst protection serially", async () => {
    const { withPoolBurstProtection } = await import("./credits");
    const executionOrder: number[] = [];

    const task1 = withPoolBurstProtection("serps", async () => {
      executionOrder.push(1);
      await new Promise((r) => setTimeout(r, 20));
      executionOrder.push(2);
    });

    const task2 = withPoolBurstProtection("serps", async () => {
      executionOrder.push(3);
    });

    await Promise.all([task1, task2]);
    // Task 2 must wait until Task 1 completes
    expect(executionOrder).toEqual([1, 2, 3]);
  });

  it("fails closed when the account plan cannot be classified (no plan metadata)", async () => {
    const { MISSING_PLAN_MANGOOLS_LIMITS_FIXTURE } =
      await import("./fixtures/mangools-serp-fixture");
    const { MangoolsBillingPolicyError } = await import("./billing");
    const { resetProviderCircuitsForTests } =
      await import("@/server/features/serp/circuitBreaker");
    resetProviderCircuitsForTests();

    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify(MISSING_PLAN_MANGOOLS_LIMITS_FIXTURE),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    });

    const client = new MangoolsClient({
      apiKey: "key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(
      reserveMangoolsCredits({ organizationId, client }),
    ).rejects.toThrow(MangoolsBillingPolicyError);

    // Nothing was reserved for the unverified account.
    expect(getOrganizationMangoolsSpend(organizationId).reserved).toBe(0);
    resetProviderCircuitsForTests();
  });

  it("rejects a 2-unit SiteProfiler overview under siteDailyLimit 1 without raising the configured budget", async () => {
    const { resetProviderCircuitsForTests } =
      await import("@/server/features/serp/circuitBreaker");
    resetProviderCircuitsForTests();

    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          "reqs-per-short-period": 3,
          highestPlan: "trial",
          platformPlan: "trial",
          upgraded_account: false,
          resources: { "sp-overview": { limit: 100, remaining: 50 } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const client = new MangoolsClient({
      apiKey: "key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    // The organization configured a strict 1-unit daily site budget: the
    // trial-account 2-unit overview MUST be refused, never auto-raised.
    await expect(
      reserveMangoolsCredits({
        organizationId,
        operationType: "site_lookup",
        client,
        creditSettings: { siteDailyLimit: 1 },
      }),
    ).rejects.toThrow(MangoolsQuotaError);

    expect(
      getOrganizationMangoolsSpend(organizationId).byPool.sites.dailyReserved,
    ).toBe(0);
    resetProviderCircuitsForTests();
  });

  it("blocks billable reservations while the Mangools circuit breaker is open", async () => {
    const { openProviderCircuit, resetProviderCircuitsForTests } =
      await import("@/server/features/serp/circuitBreaker");
    const { VERIFIED_PAID_MANGOOLS_LIMITS_FIXTURE } =
      await import("./fixtures/mangools-serp-fixture");
    resetProviderCircuitsForTests();
    const accountHash = buildAccountHashFromKey("breaker-key");

    openProviderCircuit(
      {
        provider: "mangools",
        organizationId,
        credentialFingerprint: accountHash,
      },
      "Quota over-deduction pending inspection",
    );

    const mockFetch = vi.fn(async (url: string) => {
      if (String(url).includes("/kwfinder/limits")) {
        return new Response(
          JSON.stringify(VERIFIED_PAID_MANGOOLS_LIMITS_FIXTURE),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not found", { status: 404 });
    });

    const client = new MangoolsClient({
      apiKey: "breaker-key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    await expect(
      reserveMangoolsCredits({
        organizationId,
        accountHash,
        operationType: "serp_lookup",
        client,
      }),
    ).rejects.toThrow(/circuit breaker/i);

    // The open circuit guard fires BEFORE any provider call.
    expect(mockFetch).not.toHaveBeenCalled();
    resetProviderCircuitsForTests();
  });

  it("reconciles observed over-deduction as uncertain and trips the circuit breaker", async () => {
    const { getProviderCircuitView, resetProviderCircuitsForTests } =
      await import("@/server/features/serp/circuitBreaker");
    resetProviderCircuitsForTests();
    const accountHash = buildAccountHashFromKey("overdeduct-key");

    // Reserve against a reduced-rate-verified paid account (1-unit SERP lookup),
    // then observe the provider deducting MORE than reserved: uncertain +
    // breaker, no release.
    let limitsCall = 0;
    const mockFetch = vi.fn(async (url: string) => {
      if (String(url).includes("/kwfinder/limits")) {
        limitsCall += 1;
        return new Response(
          JSON.stringify({
            "reqs-per-short-period": 3,
            highestPlan: "professional",
            upgraded_account: true,
            verified_reduced_daily_billing: true,
            permanent_credits: { serps: 0 },
            resources: {
              serps: {
                limit: 1200,
                remaining: limitsCall <= 1 ? 1200 : 1197,
                reset: 3600,
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const client = new MangoolsClient({
      apiKey: "overdeduct-key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const reservation = await reserveMangoolsCredits({
      organizationId,
      accountHash,
      operationType: "serp_lookup",
      client,
    });
    expect(reservation.accounting.reservedUnits).toBe(1);

    // Simulate the reconciled success path observing an over-deduction of 3.
    const outcome = await reconcileMangoolsReservationAfterRequest({
      reservation,
      client,
      summary: "SERP KD lookup over-deduction test",
    });

    expect(outcome.status).toBe("uncertain");
    expect(outcome.discrepancy).toBe("over_deduction");
    expect(outcome.breakerTripped).toBe(true);
    expect(reservation.status).toBe("uncertain");

    const circuit = getProviderCircuitView({
      provider: "mangools",
      organizationId,
      credentialFingerprint: accountHash,
    });
    expect(circuit.state).toBe("open");
    expect(circuit.reason).toContain("over-deduction");

    resetProviderCircuitsForTests();
  });

  // ================= Monthly Quota Reset Detection (requirement regression) =================

  it("classifies the FIRST consumption initiating the monthly timer as normal consumption (captured 2000 -> 1728, resetInSeconds null -> 447399)", () => {
    // Live evidence (account 1225fbe2, trial account): the very first LinkMiner
    // consumption deducted 272 units (2000 -> 1728) and STARTED the monthly
    // pool timer (resetInSeconds null -> 447399). The old
    // `(after ?? 0) > (before ?? 0)` rule misclassified this as
    // quota_reset_detected; it is normal consumption.
    const before = linksPoolFixture();
    const after = linksPoolFixture({
      remaining: 1728,
      dailyRemaining: 1728,
      resetInSeconds: 447399,
    });

    const delta = computeMangoolsQuotaSnapshotDelta(before, after);
    expect(delta.observedDelta).toBe(272);
    expect(delta.welcomeDelta).toBe(0);
    expect(delta.dailyDelta).toBe(272);
    expect(delta.resetSecondsJump).toBe(false);
    expect(delta.remainingIncrease).toBe(false);
    expect(delta.discrepancy).toBeNull();
  });

  it("still flags a genuine quota reset when BOTH timers are non-null and the after timer jumped", () => {
    const before = linksPoolFixture({
      remaining: 500,
      dailyRemaining: 500,
      resetInSeconds: 3600,
    });
    const after = linksPoolFixture({
      remaining: 400,
      dailyRemaining: 400,
      resetInSeconds: 447399,
    });

    const delta = computeMangoolsQuotaSnapshotDelta(before, after);
    expect(delta.resetSecondsJump).toBe(true);
    expect(delta.discrepancy).toBe("quota_reset_detected");
  });

  it("flags external_quota_increase when the remaining balance grows (even with a newly initiated timer)", () => {
    const before = linksPoolFixture();
    const after = linksPoolFixture({
      remaining: 2100,
      dailyRemaining: 2100,
      limit: 2100,
      resetInSeconds: 447399,
    });

    const delta = computeMangoolsQuotaSnapshotDelta(before, after);
    expect(delta.remainingIncrease).toBe(true);
    expect(delta.discrepancy).toBe("external_quota_increase");
  });

  it("flags external_pool_activity on negative per-pool deltas (a sub-pool grew externally)", () => {
    const before = linksPoolFixture({
      remaining: 1728,
      dailyRemaining: 1728,
      resetInSeconds: 447399,
    });
    const after = linksPoolFixture({
      remaining: 1720,
      dailyRemaining: 1710,
      welcomeRemaining: 10,
      welcomeLimit: 10,
      limit: 2010,
      resetInSeconds: 441000,
    });

    const delta = computeMangoolsQuotaSnapshotDelta(before, after);
    expect(delta.welcomeDelta).toBe(-10);
    expect(delta.dailyDelta).toBe(18);
    expect(delta.resetSecondsJump).toBe(false);
    expect(delta.discrepancy).toBe("external_pool_activity");
  });

  it("reconciles the captured trial-account LinkMiner first consumption (2000 -> 1728 with timer initiation) cleanly end-to-end", async () => {
    const { resetProviderCircuitsForTests } =
      await import("@/server/features/serp/circuitBreaker");
    resetProviderCircuitsForTests();
    const accountHash = buildAccountHashFromKey("trial-linkminer-key");

    let limitsCall = 0;
    const mockFetch = vi.fn(async (url: string) => {
      if (String(url).includes("/kwfinder/limits")) {
        limitsCall += 1;
        return new Response(
          JSON.stringify({
            "reqs-per-short-period": 3,
            highestPlan: "trial",
            platformPlan: "trial",
            upgraded_account: false,
            resources: {
              links:
                limitsCall === 1
                  ? { limit: 2000, remaining: 2000, reset_in_seconds: null }
                  : { limit: 2000, remaining: 1728, reset_in_seconds: 447399 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const client = new MangoolsClient({
      apiKey: "trial-linkminer-key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    // Trial (2x) account: 500 rows * 2x account multiplier = 1000 reserved units.
    const reservation = await reserveMangoolsCredits({
      organizationId,
      accountHash,
      operationType: "backlink_rows",
      creditSettings: { backlinkRowsDailyLimit: 1000 },
      client,
    });
    expect(reservation.accounting.reservedUnits).toBe(1000);
    expect(reservation.accounting.dailyLookupMultiplier).toBe(2);

    // Post-request snapshot: 136-row equivalent deduction (2000 -> 1728) that
    // also STARTED the monthly timer (null -> 447399) — normal consumption.
    const outcome = await reconcileMangoolsReservationAfterRequest({
      reservation,
      client,
      summary: "LinkMiner first consumption initiating the monthly pool timer",
    });

    expect(outcome.status).toBe("committed");
    expect(outcome.discrepancy).toBeNull();
    expect(outcome.observedDelta).toBe(272);
    expect(reservation.verifiedConsumption).toBe(272);
    expect(reservation.accounting.actualUnits).toBe(272);

    resetProviderCircuitsForTests();
  });

  // ================= Lookup vs Backlink budget separation =================

  it("keeps lookup caps and backlink budgets category-separated: link units never block lookups and vice versa", async () => {
    // Consume 500 backlink-row units (the whole default backlink daily pool).
    const backlinkReserve = await reserveMangoolsCredits({
      organizationId,
      operationType: "backlink_rows",
      units: 500,
      bypassQuotaCheck: true,
    });
    expect(backlinkReserve.estimatedCost).toBe(500);
    const afterBacklink = getOrganizationMangoolsSpend(organizationId);
    expect(afterBacklink.byCategory.backlinks.dailyReserved).toBe(500);
    expect(afterBacklink.byCategory.lookup.dailyReserved).toBe(0);

    // A tiny lookup cap (2 lookup units/day): the 500 link units must NOT be
    // counted against it — the old mixed total made this fail with
    // "daily Mangools spend limit (500/2)".
    const serpReserve = await reserveMangoolsCredits({
      organizationId,
      operationType: "serp_lookup",
      units: 1,
      bypassQuotaCheck: true,
      creditSettings: { dailySpendLimit: 2, monthlySpendLimit: 10 },
    });
    expect(serpReserve.estimatedCost).toBe(1);
    const afterLookup = getOrganizationMangoolsSpend(organizationId);
    expect(afterLookup.byCategory.lookup.dailyReserved).toBe(1);
    expect(afterLookup.byCategory.backlinks.dailyReserved).toBe(500);

    // Symmetrically, further backlink rows are refused on their own
    // independent budget (pool budget exhausted) — even though the lookup
    // caps are still nearly empty.
    await expect(
      reserveMangoolsCredits({
        organizationId,
        operationType: "backlink_rows",
        units: 1,
        bypassQuotaCheck: true,
        creditSettings: { dailySpendLimit: 2, monthlySpendLimit: 10 },
      }),
    ).rejects.toThrow(MangoolsQuotaError);
  });
});
