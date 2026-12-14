import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { drizzle } from "drizzle-orm/d1";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { PlatformProxy } from "wrangler";
import * as mangoolsSchema from "@/db/mangools.schema";

type WorkerContext = {
  env: Record<string, unknown>;
  db: ReturnType<typeof drizzle<typeof mangoolsSchema>>;
};

const workerAls = new AsyncLocalStorage<WorkerContext>();
const defaultCtx = vi.hoisted(() => ({
  env: undefined as Record<string, unknown> | undefined,
  db: undefined as
    | ReturnType<typeof drizzle<typeof mangoolsSchema>>
    | undefined,
}));

vi.mock("cloudflare:workers", () => ({
  get env() {
    return workerAls.getStore()?.env ?? defaultCtx.env;
  },
  waitUntil: vi.fn(),
}));

const mangoolsConfigOverrides = new Map<
  string,
  {
    apiKey: string;
    dailySpendLimit: number;
    monthlySpendLimit: number;
    serpDailyLimit: number;
    serpMonthlyLimit: number;
  }
>();

vi.mock("@/server/features/settings/services/MangoolsSettingsService", () => ({
  resolveEffectiveMangoolsConfig: vi.fn(
    async (input: { organizationId: string; projectId?: string }) => {
      const cfg = mangoolsConfigOverrides.get(input.organizationId) ?? {
        apiKey: "test-shared-mangools-key",
        dailySpendLimit: 10,
        monthlySpendLimit: 50,
        serpDailyLimit: 10,
        serpMonthlyLimit: 50,
      };
      return {
        provider: "mangools" as const,
        enabled: true,
        configured: true,
        apiKey: cfg.apiKey,
        source: "organization" as const,
        featureFlags: {
          kdCalculation: true,
          competitorKeywords: true,
          keywordGap: true,
          linkMiner: true,
          siteProfiler: true,
        },
        creditSettings: {
          dailySpendLimit: cfg.dailySpendLimit,
          monthlySpendLimit: cfg.monthlySpendLimit,
          serpDailyLimit: cfg.serpDailyLimit,
          serpMonthlyLimit: cfg.serpMonthlyLimit,
          keywordDailyLimit: cfg.dailySpendLimit,
          keywordMonthlyLimit: cfg.monthlySpendLimit,
          siteDailyLimit: cfg.dailySpendLimit,
          siteMonthlyLimit: cfg.monthlySpendLimit,
          backlinkRowsDailyLimit: 500,
          backlinkRowsMonthlyLimit: 5000,
          maxBacklinkRowsPerRequest: 100,
          cacheTtlSeconds: 604800,
        },
      };
    },
  ),
}));

import { MangoolsClient } from "@/server/lib/mangools/client";
import {
  acquireMangoolsD1BatchHold,
  buildAccountHashFromKey,
  getOrganizationMangoolsSpendAsync,
  reserveMangoolsCredits,
  runBillableMangoolsLookup,
} from "@/server/lib/mangools/credits";
import {
  getAccountSpendSummaryFromStore,
  insertReservationRow,
  resetMangoolsMemoryFallbackState,
  setMangoolsQuotaDbForTests,
  tryAcquireRateSlot,
  releaseRateSlot,
} from "@/server/lib/mangools/quotaRepository";
import { resetProviderCircuitsForTests } from "@/server/features/serp/circuitBreaker";
import { executeMangoolsKdBatch } from "./selective-enrichment-mangools";
import {
  issueSelectiveConfirmationToken,
  resetSelectiveEnrichmentState,
  SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
  verifyAndConsumeSelectiveConfirmationToken,
} from "./selective-enrichment-store";

type TestPlatformProxy = PlatformProxy<{ DB: D1Database; R2: R2Bucket }>;

let persistDir = "";
let proxyA: TestPlatformProxy | null = null;
let proxyB: TestPlatformProxy | null = null;
let dbA: ReturnType<typeof drizzle<typeof mangoolsSchema>> | null = null;
let dbB: ReturnType<typeof drizzle<typeof mangoolsSchema>> | null = null;

function createContextAwareDbProxy() {
  return new Proxy({} as ReturnType<typeof drizzle<typeof mangoolsSchema>>, {
    get(_target, prop) {
      const active = workerAls.getStore()?.db ?? defaultCtx.db;
      if (!active) {
        throw new Error("D1 binding unavailable (simulated D1 outage)");
      }
      const value = Reflect.get(active as object, prop, active);
      return typeof value === "function" ? value.bind(active) : value;
    },
  });
}

async function applyMangoolsMigration(d1: D1Database): Promise<void> {
  const sqlPath = resolve(process.cwd(), "drizzle/0082_mangools_hardening.sql");
  const rawSql = readFileSync(sqlPath, "utf8");
  const statements = rawSql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await d1.prepare(stmt).run();
  }
}

async function clearMangoolsTables(d1: D1Database): Promise<void> {
  await d1.prepare("DELETE FROM mangools_quota_reservations").run();
  await d1.prepare("DELETE FROM mangools_usage_events").run();
  await d1.prepare("DELETE FROM mangools_confirmation_tokens").run();
  await d1.prepare("DELETE FROM mangools_account_rate_slots").run();
}

function createBarrier(count: number) {
  let arrived = 0;
  let release!: () => void;
  const done = new Promise<void>((res) => {
    release = res;
  });
  return async () => {
    arrived += 1;
    if (arrived >= count) {
      release();
    }
    await done;
  };
}

function toRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function makeMockMangoolsClient(options: {
  apiKey?: string;
  initialWelcomeSerps: number;
  initialDailySerps?: number;
  initialDailySites?: number;
  onLimits?: () => Promise<void> | void;
  onSerp?: (
    kw: string,
  ) => Promise<{ status: number; body?: unknown; throwError?: Error }>;
  onSite?: () => Promise<{ status: number; body?: unknown }>;
  serpTimeoutMs?: number;
}) {
  let welcomeSerps = options.initialWelcomeSerps;
  let dailySerps = options.initialDailySerps ?? 5;
  let dailySites = options.initialDailySites ?? 10;
  let upstreamSerpDispatches = 0;
  let upstreamSiteDispatches = 0;

  const fetchFn: typeof fetch = async (input) => {
    const url = toRequestUrl(input);
    if (url.includes("/kwfinder/requests")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.includes("/kwfinder/limits")) {
      await options.onLimits?.();
      return new Response(
        JSON.stringify({
          permanent_credits: {
            serps: { limit: 100, remaining: welcomeSerps },
            "related-keywords": { limit: 100, remaining: 50 },
          },
          resources: {
            serps: { limit: 5, remaining: dailySerps, reset_in_seconds: 3600 },
            "related-keywords": {
              limit: 5,
              remaining: 5,
              reset_in_seconds: 3600,
            },
            "sp-overview": {
              limit: 10,
              remaining: dailySites,
              reset_in_seconds: 3600,
            },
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
    if (url.includes("/kwfinder/serps")) {
      upstreamSerpDispatches += 1;
      const kw = new URL(url).searchParams.get("kw") ?? "";
      if (options.onSerp) {
        const res = await options.onSerp(kw);
        if (res.throwError) throw res.throwError;
        if (res.status >= 200 && res.status < 300) {
          if (welcomeSerps > 0) welcomeSerps -= 1;
          else if (dailySerps > 0) dailySerps -= 1;
        }
        return new Response(JSON.stringify(res.body ?? {}), {
          status: res.status,
        });
      }
      if (welcomeSerps > 0) welcomeSerps -= 1;
      else if (dailySerps > 0) dailySerps -= 1;
      return new Response(
        JSON.stringify({
          serp: {
            rank: 18,
            rank_updated_at: Math.floor(Date.now() / 1000),
            items: [{ url: "https://example.com", rank: 1, type: "ORGANIC" }],
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes("/siteprofiler/overview")) {
      upstreamSiteDispatches += 1;
      if (options.onSite) {
        const res = await options.onSite();
        if (res.status >= 200 && res.status < 300 && dailySites > 0) {
          dailySites -= 1;
        }
        return new Response(JSON.stringify(res.body ?? {}), {
          status: res.status,
        });
      }
      if (dailySites > 0) dailySites -= 1;
      return new Response(JSON.stringify({ domain: "example.com" }), {
        status: 200,
      });
    }
    return new Response("not found", { status: 404 });
  };

  const client = new MangoolsClient({
    apiKey: options.apiKey ?? "test-shared-mangools-key",
    fetchFn,
    serpTimeoutMs: options.serpTimeoutMs,
  });

  return {
    client,
    getUpstreamSerpDispatches: () => upstreamSerpDispatches,
    getUpstreamSiteDispatches: () => upstreamSiteDispatches,
    getWelcomeSerps: () => welcomeSerps,
    getDailySerps: () => dailySerps,
  };
}

function runOnWorkerA<T>(fn: () => Promise<T>): Promise<T> {
  return workerAls.run(
    { env: proxyA!.env as unknown as Record<string, unknown>, db: dbA! },
    fn,
  );
}

function runOnWorkerB<T>(fn: () => Promise<T>): Promise<T> {
  return workerAls.run(
    { env: proxyB!.env as unknown as Record<string, unknown>, db: dbB! },
    fn,
  );
}

beforeAll(async () => {
  persistDir = mkdtempSync(join(tmpdir(), "openseo-cross-storage-real-"));
  const { getPlatformProxy } = await import("wrangler");
  proxyA = await getPlatformProxy<{ DB: D1Database; R2: R2Bucket }>({
    persist: { path: persistDir },
    remoteBindings: false,
  });
  proxyB = await getPlatformProxy<{ DB: D1Database; R2: R2Bucket }>({
    persist: { path: persistDir },
    remoteBindings: false,
  });
  await applyMangoolsMigration(proxyA.env.DB);
  dbA = drizzle(proxyA.env.DB, { schema: mangoolsSchema });
  dbB = drizzle(proxyB.env.DB, { schema: mangoolsSchema });
  defaultCtx.env = proxyA.env as unknown as Record<string, unknown>;
  defaultCtx.db = dbA;
  setMangoolsQuotaDbForTests(createContextAwareDbProxy() as never);
}, 120_000);

afterAll(async () => {
  setMangoolsQuotaDbForTests(null);
  defaultCtx.env = undefined;
  defaultCtx.db = undefined;
  await proxyB?.dispose();
  await proxyA?.dispose();
  proxyB = null;
  proxyA = null;
  if (persistDir) {
    rmSync(persistDir, { recursive: true, force: true });
  }
});

beforeEach(async () => {
  mangoolsConfigOverrides.clear();
  resetSelectiveEnrichmentState();
  resetMangoolsMemoryFallbackState();
  resetProviderCircuitsForTests();
  if (proxyA) {
    await clearMangoolsTables(proxyA.env.DB);
  }
});

describe("Phase B2: Real Miniflare D1 + R2 cross-storage & multi-worker credit safety", () => {
  it("1. Two single KD requests racing across two worker instances with only 1 remaining unit: exactly 1 succeeds", async () => {
    const barrier = createBarrier(2);
    const mock = makeMockMangoolsClient({
      initialWelcomeSerps: 1,
      initialDailySerps: 5,
      onLimits: barrier,
    });
    const acctHash = buildAccountHashFromKey("test-shared-mangools-key");
    const creditSettings = {
      dailySpendLimit: 10,
      monthlySpendLimit: 50,
      serpDailyLimit: 10,
      serpMonthlyLimit: 50,
    };

    const [resA, resB] = await Promise.allSettled([
      runOnWorkerA(() =>
        reserveMangoolsCredits({
          organizationId: "org_a",
          projectId: "proj_1",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
      runOnWorkerB(() =>
        reserveMangoolsCredits({
          organizationId: "org_a",
          projectId: "proj_1",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
    ]);

    const fulfilled = [resA, resB].filter((r) => r.status === "fulfilled");
    const rejected = [resA, resB].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const acctSpend = await getAccountSpendSummaryFromStore(acctHash);
    expect(acctSpend.byPool.serps.dailyReserved).toBe(1);
  });

  it("2. Two batch requests racing with insufficient combined capacity (budget=3, each wants 2): exactly 1 wins", async () => {
    const apiKey = "test-shared-mangools-key";
    const acctHash = buildAccountHashFromKey(apiKey);
    mangoolsConfigOverrides.set("org_batch", {
      apiKey,
      dailySpendLimit: 3,
      monthlySpendLimit: 10,
      serpDailyLimit: 3,
      serpMonthlyLimit: 10,
    });

    const barrier = createBarrier(2);
    const mock = makeMockMangoolsClient({
      apiKey,
      initialWelcomeSerps: 10,
      onLimits: barrier,
    });

    const token1 = await runOnWorkerA(() =>
      issueSelectiveConfirmationToken({
        organizationId: "org_batch",
        projectId: "proj_1",
        accountHash: acctHash,
        provider: "mangools_kd",
        locationCode: 2818,
        languageCode: "ar",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields: ["keywordDifficulty"],
        keywords: ["كلمة اولى", "كلمة ثانية"],
        budgetPool: "mangools:serps",
        estimatedCost: 2,
        maxAuthorizedCost: 2,
        chargeSource: "welcome",
      }),
    );
    const token2 = await runOnWorkerB(() =>
      issueSelectiveConfirmationToken({
        organizationId: "org_batch",
        projectId: "proj_1",
        accountHash: acctHash,
        provider: "mangools_kd",
        locationCode: 2818,
        languageCode: "ar",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields: ["keywordDifficulty"],
        keywords: ["كلمة ثالثة", "كلمة رابعة"],
        budgetPool: "mangools:serps",
        estimatedCost: 2,
        maxAuthorizedCost: 2,
        chargeSource: "welcome",
      }),
    );

    const [b1, b2] = await Promise.allSettled([
      runOnWorkerA(() =>
        executeMangoolsKdBatch(
          {
            projectId: "proj_1",
            locationCode: 2818,
            languageCode: "ar",
            fields: ["keywordDifficulty"],
            keywords: ["كلمة اولى", "كلمة ثانية"],
            confirmationToken: token1,
          },
          { organizationId: "org_batch" },
          { mangoolsClient: mock.client },
        ),
      ),
      runOnWorkerB(() =>
        executeMangoolsKdBatch(
          {
            projectId: "proj_1",
            locationCode: 2818,
            languageCode: "ar",
            fields: ["keywordDifficulty"],
            keywords: ["كلمة ثالثة", "كلمة رابعة"],
            confirmationToken: token2,
          },
          { organizationId: "org_batch" },
          { mangoolsClient: mock.client },
        ),
      ),
    ]);

    const fulfilled = [b1, b2].filter((r) => r.status === "fulfilled");
    const rejected = [b1, b2].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(mock.getUpstreamSerpDispatches()).toBe(2);
    const spend = await getOrganizationMangoolsSpendAsync("org_batch");
    expect(spend.byPool.serps.dailySpent).toBe(2);
    expect(spend.byPool.serps.dailyReserved).toBe(0);
  });

  it("3. Batch request racing a single KD request with remaining=2 (batch needs 2, single needs 1): never exceeds 2", async () => {
    const apiKey = "test-shared-mangools-key";
    const acctHash = buildAccountHashFromKey(apiKey);
    const creditSettings = {
      dailySpendLimit: 2,
      monthlySpendLimit: 10,
      serpDailyLimit: 2,
      serpMonthlyLimit: 10,
    };

    // Hold 2 units for the batch on Worker A; single KD on Worker B must be blocked
    const hold = await runOnWorkerA(() =>
      acquireMangoolsD1BatchHold({
        organizationId: "org_race",
        projectId: "proj_1",
        accountHash: acctHash,
        units: 2,
        chargeSource: "welcome",
        creditSettings,
        providerPoolRemaining: 10,
      }),
    );

    const mock = makeMockMangoolsClient({ apiKey, initialWelcomeSerps: 10 });
    await expect(
      runOnWorkerB(() =>
        reserveMangoolsCredits({
          organizationId: "org_race",
          projectId: "proj_1",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
    ).rejects.toThrow(/exceeded its daily serps budget/i);

    // Child step belonging to the batch hold transfers 1 unit cleanly without double-counting
    const childRes = await runOnWorkerA(() =>
      reserveMangoolsCredits({
        organizationId: "org_race",
        projectId: "proj_1",
        accountHash: acctHash,
        operationType: "serp_lookup",
        creditSettings,
        excludeSelectiveBatchHoldId: hold.holdId,
        client: mock.client,
      }),
    );
    expect(childRes.reservedCost).toBe(1);
    // Total reserved in D1 must stay exactly 2 (1 on hold + 1 on child), NEVER 3!
    const spend = await getOrganizationMangoolsSpendAsync("org_race");
    expect(spend.byPool.serps.dailyReserved).toBe(2);

    await hold.release();
    // After hold releases remaining 1 unit, only child's 1 unit remains
    const spendAfterRelease =
      await getOrganizationMangoolsSpendAsync("org_race");
    expect(spendAfterRelease.byPool.serps.dailyReserved).toBe(1);
  });

  it("4. Batch request racing another global lookup operation (site_lookup) enforces global lookup cap", async () => {
    const apiKey = "test-shared-mangools-key";
    const acctHash = buildAccountHashFromKey(apiKey);
    const creditSettings = {
      dailySpendLimit: 2, // global lookup cap = 2
      monthlySpendLimit: 10,
      serpDailyLimit: 5,
      serpMonthlyLimit: 10,
      siteDailyLimit: 5,
      siteMonthlyLimit: 10,
    };

    const hold = await runOnWorkerA(() =>
      acquireMangoolsD1BatchHold({
        organizationId: "org_global",
        projectId: "proj_1",
        accountHash: acctHash,
        units: 2,
        chargeSource: "welcome",
        creditSettings,
        providerPoolRemaining: 10,
      }),
    );

    const mock = makeMockMangoolsClient({
      apiKey,
      initialWelcomeSerps: 10,
      initialDailySites: 10,
    });
    await expect(
      runOnWorkerB(() =>
        reserveMangoolsCredits({
          organizationId: "org_global",
          projectId: "proj_1",
          accountHash: acctHash,
          operationType: "site_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
    ).rejects.toThrow(/daily Mangools lookup spend limit/i);

    await hold.release();
  });

  it("5. Same physical provider account across multiple projects enforces combined cap", async () => {
    const apiKey = "shared-physical-key-projects";
    const acctHash = buildAccountHashFromKey(apiKey);
    const creditSettings = {
      dailySpendLimit: 1,
      monthlySpendLimit: 5,
      serpDailyLimit: 1,
      serpMonthlyLimit: 5,
    };
    const barrier = createBarrier(2);
    const mock = makeMockMangoolsClient({
      apiKey,
      initialWelcomeSerps: 5,
      onLimits: barrier,
    });

    const [p1, p2] = await Promise.allSettled([
      runOnWorkerA(() =>
        reserveMangoolsCredits({
          organizationId: "org_multi_proj",
          projectId: "proj_sms",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
      runOnWorkerB(() =>
        reserveMangoolsCredits({
          organizationId: "org_multi_proj",
          projectId: "proj_other",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
    ]);

    expect([p1, p2].filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect([p1, p2].filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("6. Same physical provider account across two different organizations enforces physical-account protection", async () => {
    const apiKey = "shared-physical-key-orgs";
    const acctHash = buildAccountHashFromKey(apiKey);
    const creditSettings = {
      dailySpendLimit: 10,
      monthlySpendLimit: 50,
      serpDailyLimit: 10,
      serpMonthlyLimit: 50,
    };
    const barrier = createBarrier(2);
    // Physical account has only 1 Welcome SERP unit left even though both orgs have cap=10
    const mock = makeMockMangoolsClient({
      apiKey,
      initialWelcomeSerps: 1,
      initialDailySerps: 5,
      onLimits: barrier,
    });

    const [o1, o2] = await Promise.allSettled([
      runOnWorkerA(() =>
        reserveMangoolsCredits({
          organizationId: "org_alpha",
          projectId: "proj_a",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
      runOnWorkerB(() =>
        reserveMangoolsCredits({
          organizationId: "org_beta",
          projectId: "proj_b",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
    ]);

    expect([o1, o2].filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect([o1, o2].filter((r) => r.status === "rejected")).toHaveLength(1);
    // Also prove D1 budget-lock slot serializes independent workers directly on D1
    const lockSlotKey = `mangools:budget-lock:${acctHash}`;
    const lease = await runOnWorkerA(() =>
      tryAcquireRateSlot({
        slotKey: lockSlotKey,
        accountHash: acctHash,
        poolName: "__budget_lock__",
        nowIso: new Date().toISOString(),
        leaseUntilIso: new Date(Date.now() + 5000).toISOString(),
      }),
    );
    expect(lease).not.toBeNull();
    const secondLease = await runOnWorkerB(() =>
      tryAcquireRateSlot({
        slotKey: lockSlotKey,
        accountHash: acctHash,
        poolName: "__budget_lock__",
        nowIso: new Date().toISOString(),
        leaseUntilIso: new Date(Date.now() + 5000).toISOString(),
      }),
    );
    expect(secondLease).toBeNull();
    await runOnWorkerA(() =>
      releaseRateSlot({
        slotKey: lockSlotKey,
        epoch: lease!.epoch,
        freeAtIso: new Date(Date.now() - 1000).toISOString(),
        windowStartedAt: lease!.windowStartedAt,
        windowCount: lease!.windowCount,
      }),
    );
  });

  it("7. Application interruption after token consumption prevents replay across worker restart", async () => {
    const acctHash = buildAccountHashFromKey("test-shared-mangools-key");
    const token = await runOnWorkerA(() =>
      issueSelectiveConfirmationToken({
        organizationId: "org_int",
        projectId: "proj_1",
        accountHash: acctHash,
        provider: "mangools_kd",
        locationCode: 2818,
        languageCode: "ar",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields: ["keywordDifficulty"],
        keywords: ["شركة انشاء ملاعب صناعية"],
        budgetPool: "mangools:serps",
        estimatedCost: 1,
        maxAuthorizedCost: 1,
        chargeSource: "welcome",
      }),
    );

    await runOnWorkerA(() =>
      verifyAndConsumeSelectiveConfirmationToken({
        token,
        organizationId: "org_int",
        projectId: "proj_1",
        accountHash: acctHash,
        provider: "mangools_kd",
        locationCode: 2818,
        languageCode: "ar",
        device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
        fields: ["keywordDifficulty"],
        keywords: ["شركة انشاء ملاعب صناعية"],
        liveCost: 1,
        expectedChargeSource: "welcome",
      }),
    );

    // Simulate process interruption / memory wipe
    resetSelectiveEnrichmentState();

    // Replay on Worker B must be rejected from durable R2 state
    await expect(
      runOnWorkerB(() =>
        verifyAndConsumeSelectiveConfirmationToken({
          token,
          organizationId: "org_int",
          projectId: "proj_1",
          accountHash: acctHash,
          provider: "mangools_kd",
          locationCode: 2818,
          languageCode: "ar",
          device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
          fields: ["keywordDifficulty"],
          keywords: ["شركة انشاء ملاعب صناعية"],
          liveCost: 1,
          expectedChargeSource: "welcome",
        }),
      ),
    ).rejects.toThrow(/already been used/i);
  });

  it("8 & 9 & 11. Interruption after batch hold / D1 reservation + restart with unresolved reservations preserves conservative accounting", async () => {
    const acctHash = buildAccountHashFromKey("test-shared-mangools-key");
    const creditSettings = {
      dailySpendLimit: 2,
      monthlySpendLimit: 10,
      serpDailyLimit: 2,
      serpMonthlyLimit: 10,
    };

    // 8. Batch hold created then process crashes before release (not released)
    await runOnWorkerA(() =>
      acquireMangoolsD1BatchHold({
        organizationId: "org_crash",
        projectId: "proj_1",
        accountHash: acctHash,
        units: 1,
        chargeSource: "welcome",
        creditSettings,
        providerPoolRemaining: 10,
      }),
    );

    // 9. D1 reservation created with already-expired lease (simulating crash mid-flight)
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const now = new Date();
    await runOnWorkerA(() =>
      insertReservationRow({
        id: "expired-res-crash-1",
        organizationId: "org_crash",
        accountHash: acctHash,
        projectId: "proj_1",
        operationType: "serp_lookup",
        poolName: "serps",
        chargeSource: "welcome",
        reservedUnits: 1,
        requestFingerprint: "serp_lookup:crash_test",
        limitsBeforeJson: null,
        dayKey: now.toISOString().slice(0, 10),
        monthKey: now.toISOString().slice(0, 7),
        expiresAt: pastIso,
        nowIso: pastIso,
      }),
    );

    // 11. Full worker restart: dispose proxyB and spin up a fresh Miniflare proxy on SAME persistDir
    await proxyB!.dispose();
    const { getPlatformProxy } = await import("wrangler");
    proxyB = await getPlatformProxy<{ DB: D1Database; R2: R2Bucket }>({
      persist: { path: persistDir },
      remoteBindings: false,
    });
    dbB = drizzle(proxyB.env.DB, { schema: mangoolsSchema });

    // After restart, Worker B sees 1 reserved (active hold) + 1 uncertain (promoted expired reservation) = 2/2
    const spendAfterRestart = await runOnWorkerB(() =>
      getOrganizationMangoolsSpendAsync("org_crash"),
    );
    expect(spendAfterRestart.byPool.serps.dailyReserved).toBe(1);
    expect(spendAfterRestart.byPool.serps.dailyUncertain).toBe(1);

    const mock = makeMockMangoolsClient({ initialWelcomeSerps: 10 });
    await expect(
      runOnWorkerB(() =>
        reserveMangoolsCredits({
          organizationId: "org_crash",
          projectId: "proj_1",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
    ).rejects.toThrow(/exceeded its daily serps budget/i);
  });

  it("10. Interruption/timeout after upstream dispatch with immediate observedDelta=0 stays uncertain (Phase B4)", async () => {
    const apiKey = "test-shared-mangools-key";
    const acctHash = buildAccountHashFromKey(apiKey);
    const creditSettings = {
      dailySpendLimit: 1,
      monthlySpendLimit: 5,
      serpDailyLimit: 1,
      serpMonthlyLimit: 5,
    };

    const mock = makeMockMangoolsClient({
      apiKey,
      initialWelcomeSerps: 10,
      onSerp: async () => ({
        status: 0,
        throwError: new DOMException(
          "The operation was aborted due to timeout",
          "AbortError",
        ),
      }),
    });

    await expect(
      runOnWorkerA(() =>
        runBillableMangoolsLookup({
          organizationId: "org_timeout",
          projectId: "proj_1",
          accountHash: acctHash,
          client: mock.client,
          operationType: "serp_lookup",
          creditSettings,
          requestFingerprint: "timeout-b4-check",
          summary: "Timeout B4 test",
          execute: () =>
            mock.client.getSerpDifficulty({
              keyword: "شركة انشاء ملاعب صناعية",
              locationCode: 2818,
              languageCode: "ar",
            }),
        }),
      ),
    ).rejects.toThrow();

    // Reservation must stay UNCERTAIN holding 1 unit conservatively (NOT reconciled to 0!)
    const spend = await runOnWorkerB(() =>
      getOrganizationMangoolsSpendAsync("org_timeout"),
    );
    expect(spend.byPool.serps.dailyUncertain).toBe(1);
    expect(spend.byPool.serps.dailySpent).toBe(0);

    // Second request with dailyLimit=1 must be BLOCKED because the uncertain unit is held
    await expect(
      runOnWorkerB(() =>
        reserveMangoolsCredits({
          organizationId: "org_timeout",
          projectId: "proj_1",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
    ).rejects.toThrow(/exceeded its daily serps budget/i);
  });

  it("12. R2 unavailable while D1 remains available: D1 budget & lock enforcement remains authoritative without overspend", async () => {
    const apiKey = "test-shared-mangools-key";
    const acctHash = buildAccountHashFromKey(apiKey);
    const creditSettings = {
      dailySpendLimit: 1,
      monthlySpendLimit: 5,
      serpDailyLimit: 1,
      serpMonthlyLimit: 5,
    };
    const mock = makeMockMangoolsClient({ apiKey, initialWelcomeSerps: 5 });

    const brokenR2Env = {
      ...(proxyA!.env as unknown as Record<string, unknown>),
      R2: {
        get: async () => {
          throw new Error("Simulated R2 outage (get)");
        },
        put: async () => {
          throw new Error("Simulated R2 outage (put)");
        },
        delete: async () => {
          throw new Error("Simulated R2 outage (delete)");
        },
      },
    };

    const res1 = await workerAls.run({ env: brokenR2Env, db: dbA! }, () =>
      reserveMangoolsCredits({
        organizationId: "org_r2_down",
        projectId: "proj_1",
        accountHash: acctHash,
        operationType: "serp_lookup",
        creditSettings,
        client: mock.client,
      }),
    );
    expect(res1.reservedCost).toBe(1);

    // Second reservation is still blocked by authoritative D1 even with R2 down
    await expect(
      workerAls.run({ env: brokenR2Env, db: dbA! }, () =>
        reserveMangoolsCredits({
          organizationId: "org_r2_down",
          projectId: "proj_1",
          accountHash: acctHash,
          operationType: "serp_lookup",
          creditSettings,
          client: mock.client,
        }),
      ),
    ).rejects.toThrow(/exceeded its daily serps budget/i);
  });

  it("13. D1 unavailable while R2 remains available: fails closed with zero upstream dispatch", async () => {
    const apiKey = "test-shared-mangools-key";
    const acctHash = buildAccountHashFromKey(apiKey);
    const creditSettings = {
      dailySpendLimit: 5,
      monthlySpendLimit: 10,
      serpDailyLimit: 5,
      serpMonthlyLimit: 10,
    };
    const mock = makeMockMangoolsClient({ apiKey, initialWelcomeSerps: 5 });

    const brokenDb = new Proxy(
      {} as ReturnType<typeof drizzle<typeof mangoolsSchema>>,
      {
        get() {
          return () => {
            throw new Error("Simulated D1 database unavailable");
          };
        },
      },
    );

    await expect(
      workerAls.run(
        {
          env: proxyA!.env as unknown as Record<string, unknown>,
          db: brokenDb,
        },
        () =>
          runBillableMangoolsLookup({
            organizationId: "org_d1_down",
            projectId: "proj_1",
            accountHash: acctHash,
            client: mock.client,
            operationType: "serp_lookup",
            creditSettings,
            requestFingerprint: "d1-outage-test",
            summary: "D1 outage fail-closed test",
            execute: () =>
              mock.client.getSerpDifficulty({
                keyword: "شركة انشاء ملاعب صناعية",
                locationCode: 2818,
                languageCode: "ar",
              }),
          }),
      ),
    ).rejects.toThrow(/D1 database unavailable/i);

    // Zero billable upstream requests dispatched when D1 is down
    expect(mock.getUpstreamSerpDispatches()).toBe(0);
  });
});
