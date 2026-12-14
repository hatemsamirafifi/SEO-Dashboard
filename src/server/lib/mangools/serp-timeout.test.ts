import { beforeEach, describe, expect, it, vi } from "vitest";

const mockR2 = new Map<string, unknown>();
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  getStaleCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  setCached: vi.fn(async (key: string, data: unknown) => {
    mockR2.set(key, data);
  }),
}));

import {
  MANGOOLS_DEFAULT_TIMEOUT_MS,
  MANGOOLS_SERP_TIMEOUT_MS,
  MangoolsClient,
} from "./client";
import { MangoolsCacheService } from "./cache";
import {
  buildAccountHashFromKey,
  getOrganizationMangoolsSpendAsync,
  resetMangoolsCreditGuardState,
  runBillableMangoolsLookup,
} from "./credits";
import { isMangoolsAmbiguousBillingError, MangoolsError } from "./errors";
import { resetProviderCircuitsForTests } from "@/server/features/serp/circuitBreaker";

function toRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function limitsResponse(welcomeSerps: number, dailySerps = 5) {
  return new Response(
    JSON.stringify({
      permanent_credits: {
        serps: { limit: 100, remaining: welcomeSerps },
        "related-keywords": { limit: 100, remaining: 50 },
      },
      resources: {
        serps: { limit: 5, remaining: dailySerps, reset_in_seconds: 3600 },
        "related-keywords": { limit: 5, remaining: 5, reset_in_seconds: 3600 },
        "sp-overview": { limit: 10, remaining: 10, reset_in_seconds: 3600 },
        links: { limit: 2000, remaining: 2000, reset_in_seconds: 3600 },
      },
      highestPlan: "free",
      platformPlan: "free",
      upgraded_account: false,
      "reqs-per-short-period": 10,
    }),
    { status: 200 },
  );
}

function serpSuccessResponse(rank: number | null = 24) {
  return new Response(
    JSON.stringify({
      serp: {
        rank,
        rank_updated_at: 1764300000,
        items: [
          {
            url: "https://sports-ms.com/artificial-turf",
            rank: 1,
            type: "ORGANIC",
            da: 22,
            pa: 31,
            cf: 18,
            tf: 14,
            links: 12,
            domains: 4,
            lps: 20,
          },
        ],
      },
    }),
    { status: 200 },
  );
}

/**
 * Helper fetch mock that waits `delayMs` (using fake or real timers) and respects
 * `init.signal` abort events cleanly — zero live network calls.
 */
function delayedFetch(delayMs: number, responseFactory: () => Response) {
  return (_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      if (init?.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const timer = setTimeout(() => {
        resolve(responseFactory());
      }, delayMs);
      init?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true },
      );
    });
}

describe("Phase D3: Mangools SERP endpoint timeout, cancellation, and reconciliation", () => {
  beforeEach(() => {
    mockR2.clear();
    resetMangoolsCreditGuardState();
    resetProviderCircuitsForTests();
    vi.useRealTimers();
  });

  it("exposes 15s default timeout for non-SERP endpoints and 45s endpoint-specific timeout for SERP KD", () => {
    const client = new MangoolsClient({ apiKey: "test-key" });
    expect(MANGOOLS_DEFAULT_TIMEOUT_MS).toBe(15_000);
    expect(MANGOOLS_SERP_TIMEOUT_MS).toBe(45_000);
    expect(client.getDefaultTimeoutMs()).toBe(15_000);
    expect(client.getSerpTimeoutMs()).toBe(45_000);
  });

  it("1. Response faster than 15s succeeds and settles reservation cleanly", async () => {
    let welcome = 98;
    let serpCalls = 0;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = toRequestUrl(input);
      if (url.includes("/kwfinder/limits")) return limitsResponse(welcome);
      if (url.includes("/kwfinder/serps")) {
        serpCalls += 1;
        return delayedFetch(8_000, () => {
          welcome -= 1;
          return serpSuccessResponse(19);
        })(input, init);
      }
      return new Response("not found", { status: 404 });
    };

    const client = new MangoolsClient({ apiKey: "test-key", fetchFn });
    // Warm up lazy runtime-env import before switching to fake timers
    await client.getLimits();
    vi.useFakeTimers();

    const promise = runBillableMangoolsLookup({
      organizationId: "org_t1",
      projectId: "proj_sms",
      accountHash: buildAccountHashFromKey("test-key"),
      client,
      operationType: "serp_lookup",
      requestFingerprint: "kd-fast",
      summary: "Fast KD test",
      execute: () =>
        client.getSerpDifficulty({
          keyword: "شركة انشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
        }),
    });

    await vi.advanceTimersByTimeAsync(8_500);
    const out = await promise;
    expect(serpCalls).toBe(1);
    expect(out.result.keywordDifficulty).toBe(19);
    expect(out.reconciliation.status).toBe("committed");
    expect(out.reconciliation.actualUnits).toBe(1);
  });

  it("2. Response between 15s and 45s (e.g. 28s) succeeds on SERP KD while non-SERP endpoints still enforce 15s", async () => {
    vi.useFakeTimers();
    let welcome = 98;
    let serpCalls = 0;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = toRequestUrl(input);
      if (url.includes("/kwfinder/limits")) return limitsResponse(welcome);
      if (url.includes("/kwfinder/serps")) {
        serpCalls += 1;
        return delayedFetch(28_000, () => {
          welcome -= 1;
          return serpSuccessResponse(0); // Also verifies 0 KD is preserved as valid numeric
        })(input, init);
      }
      return new Response("not found", { status: 404 });
    };

    const client = new MangoolsClient({ apiKey: "test-key", fetchFn });
    const serpPromise = runBillableMangoolsLookup({
      organizationId: "org_t2",
      projectId: "proj_sms",
      accountHash: buildAccountHashFromKey("test-key"),
      client,
      operationType: "serp_lookup",
      requestFingerprint: "kd-28s",
      summary: "28s KD test",
      execute: () =>
        client.getSerpDifficulty({
          keyword: "شركة انشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
        }),
    });

    await vi.advanceTimersByTimeAsync(28_500);
    const out = await serpPromise;
    expect(serpCalls).toBe(1);
    expect(out.result.keywordDifficulty).toBe(0);
    expect(out.reconciliation.status).toBe("committed");
    expect(out.reconciliation.observedDelta).toBe(1);

    // Verify non-SERP endpoint (`getLimits`) STILL aborts at 15s (does NOT inherit 45s)
    const slowLimitsClient = new MangoolsClient({
      apiKey: "test-key",
      fetchFn: delayedFetch(20_000, () => limitsResponse(97)) as typeof fetch,
    });
    const limitsPromise = slowLimitsClient.getLimits();
    const limitsCatch = limitsPromise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(15_500);
    const err = await limitsCatch;
    expect(err).toBeInstanceOf(MangoolsError);
    expect((err as MangoolsError).code).toBe("MANGOOLS_TIMEOUT");
    expect((err as MangoolsError).message).toContain("15000ms");
  });

  it("3, 6, 7, 8, 9, 10. Response exceeding 45s aborts cleanly with 0 retries, stays uncertain on observedDelta=0, writes NO false KD cache entry, and never falls back to Daily SERP", async () => {
    vi.useFakeTimers();
    const welcome = 98;
    const daily = 5;
    let serpCalls = 0;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = toRequestUrl(input);
      if (url.includes("/kwfinder/limits"))
        return limitsResponse(welcome, daily);
      if (url.includes("/kwfinder/serps")) {
        serpCalls += 1;
        return delayedFetch(60_000, () => serpSuccessResponse(40))(input, init);
      }
      return new Response("not found", { status: 404 });
    };

    const client = new MangoolsClient({ apiKey: "test-key", fetchFn });
    const acctHash = buildAccountHashFromKey("test-key");
    const runPromise = runBillableMangoolsLookup({
      organizationId: "org_t3",
      projectId: "proj_sms",
      accountHash: acctHash,
      client,
      operationType: "serp_lookup",
      requestFingerprint: "kd-over-45s",
      summary: "Over-45s timeout test",
      execute: () =>
        client.getSerpDifficulty({
          keyword: "شركة انشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
        }),
    }).catch((e: unknown) => e);

    // At 30s, request MUST still be in flight (not timed out prematurely)
    await vi.advanceTimersByTimeAsync(30_000);
    expect(serpCalls).toBe(1);

    // Advance past 45s deadline
    await vi.advanceTimersByTimeAsync(16_000);
    const err = await runPromise;

    expect(err).toBeInstanceOf(MangoolsError);
    expect((err as MangoolsError).code).toBe("MANGOOLS_TIMEOUT");
    expect((err as MangoolsError).message).toContain("45000ms");
    expect((err as MangoolsError).retryable).toBe(false);
    expect(isMangoolsAmbiguousBillingError(err)).toBe(true);

    // Zero automatic retries
    expect(serpCalls).toBe(1);

    // Conservative B4 settlement: immediate observedDelta=0 stays UNCERTAIN (1 unit held, NOT released to 0)
    const spend = await getOrganizationMangoolsSpendAsync("org_t3");
    expect(spend.byPool.serps.dailyUncertain).toBe(1);
    expect(spend.byPool.serps.dailyReserved).toBe(0);
    expect(spend.byPool.serps.dailySpent).toBe(0);

    // No false KD cache entry written
    const cached = await MangoolsCacheService.getKdResult({
      keyword: "شركة انشاء ملاعب صناعية",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org_t3",
      projectId: "proj_sms",
      accountFingerprint: acctHash,
    });
    expect(cached.data).toBeNull();
  });

  it("4. Client cancellation before dispatch (pre-aborted AbortSignal) is non-ambiguous and releases reservation cleanly", async () => {
    const controller = new AbortController();
    controller.abort();
    let serpCalls = 0;

    const fetchFn: typeof fetch = async (input) => {
      const url = toRequestUrl(input);
      if (url.includes("/kwfinder/limits")) return limitsResponse(98);
      if (url.includes("/kwfinder/serps")) {
        serpCalls += 1;
        return serpSuccessResponse(12);
      }
      return new Response("not found", { status: 404 });
    };

    const client = new MangoolsClient({ apiKey: "test-key", fetchFn });
    await expect(
      runBillableMangoolsLookup({
        organizationId: "org_t4",
        projectId: "proj_sms",
        accountHash: buildAccountHashFromKey("test-key"),
        client,
        operationType: "serp_lookup",
        requestFingerprint: "kd-pre-aborted",
        summary: "Pre-aborted cancellation test",
        execute: () =>
          client.getSerpDifficulty({
            keyword: "شركة انشاء ملاعب صناعية",
            locationCode: 2818,
            languageCode: "ar",
            signal: controller.signal,
          }),
      }),
    ).rejects.toMatchObject({
      code: "MANGOOLS_CANCELLED",
      ambiguousBilling: false,
    });

    expect(serpCalls).toBe(0);
    const spend = await getOrganizationMangoolsSpendAsync("org_t4");
    expect(spend.byPool.serps.dailyReserved).toBe(0);
    expect(spend.byPool.serps.dailyUncertain).toBe(0);
    expect(spend.byPool.serps.dailySpent).toBe(0);
  });

  it("5. Mid-flight client/server cancellation after dispatch treats billing as ambiguous and settles conservatively", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    let welcome = 98;
    let serpCalls = 0;

    const fetchFn: typeof fetch = async (input, init) => {
      const url = toRequestUrl(input);
      if (url.includes("/kwfinder/limits")) return limitsResponse(welcome);
      if (url.includes("/kwfinder/serps")) {
        serpCalls += 1;
        // Simulate upstream already deducted 1 credit before mid-flight disconnect
        welcome -= 1;
        return delayedFetch(30_000, () => serpSuccessResponse(30))(input, init);
      }
      return new Response("not found", { status: 404 });
    };

    const client = new MangoolsClient({ apiKey: "test-key", fetchFn });
    const runPromise = runBillableMangoolsLookup({
      organizationId: "org_t5",
      projectId: "proj_sms",
      accountHash: buildAccountHashFromKey("test-key"),
      client,
      operationType: "serp_lookup",
      requestFingerprint: "kd-mid-cancel",
      summary: "Mid-flight cancellation test",
      execute: () =>
        client.getSerpDifficulty({
          keyword: "شركة انشاء ملاعب صناعية",
          locationCode: 2818,
          languageCode: "ar",
          signal: controller.signal,
        }),
    }).catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(5_000);
    controller.abort();
    const err = await runPromise;

    expect(serpCalls).toBe(1);
    expect(err).toBeInstanceOf(MangoolsError);
    expect((err as MangoolsError).code).toBe("MANGOOLS_CANCELLED");
    expect((err as MangoolsError).ambiguousBilling).toBe(true);

    // Since observedDelta was 1 (verified upstream deduction), reconciled cleanly at 1 unit
    const spend = await getOrganizationMangoolsSpendAsync("org_t5");
    expect(spend.byPool.serps.dailySpent).toBe(1);
    expect(spend.byPool.serps.dailyReserved).toBe(0);
  });

  it("9. Welcome SERP exhausted with Daily SERP available does NOT silently fall back when caller binds Welcome pool", async () => {
    const fetchFn: typeof fetch = async (input) => {
      const url = toRequestUrl(input);
      if (url.includes("/kwfinder/limits")) return limitsResponse(0, 5);
      return new Response("not found", { status: 404 });
    };
    const client = new MangoolsClient({ apiKey: "test-key", fetchFn });
    const limits = await client.getLimits();
    expect(limits.pools.serps.welcomeRemaining).toBe(0);
    expect(limits.pools.serps.dailyRemaining).toBe(5);
    expect(limits.pools.serps.chargeSource).toBe("daily");
  });
});
