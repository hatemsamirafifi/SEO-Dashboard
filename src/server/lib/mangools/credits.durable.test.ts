import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: vi.fn(),
}));

vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async () => null),
  getStaleCached: vi.fn(async () => null),
  setCached: vi.fn(async () => {}),
}));
import * as schema from "@/db/mangools.schema";
import { MangoolsClient } from "./client";
import {
  buildLinkMinerCacheKey,
  buildMangoolsCacheKey,
  computeMangoolsRequestHash,
  getMangoolsUsageHistory,
  getOrganizationMangoolsSpendAsync,
  issueMangoolsConfirmationToken,
  recordMangoolsCacheHitEvent,
  reserveMangoolsCredits,
  resetMangoolsCreditGuardState,
  verifyAndConsumeMangoolsConfirmationToken,
  withAccountPoolRateLimit,
} from "./credits";
import {
  MangoolsError,
  MangoolsQuotaError,
  MangoolsRateLimitError,
} from "./errors";
import { setMangoolsQuotaDbForTests } from "./quotaRepository";

function createInMemorySqliteDrizzle() {
  const sqlite = new DatabaseSync(":memory:");
  const migrationSql = readFileSync(
    path.resolve(process.cwd(), "drizzle/0082_mangools_hardening.sql"),
    "utf8",
  );
  for (const stmt of migrationSql.split("--> statement-breakpoint")) {
    const cleaned = stmt.trim();
    if (cleaned) sqlite.exec(cleaned);
  }

  const proxyDb = drizzle(
    async (sql, params, method) => {
      const prepared = sqlite.prepare(sql);
      const bindParams = params as Array<string | number | null>;
      if (method === "run") {
        prepared.run(...bindParams);
        return { rows: [] };
      }
      if (method === "get") {
        const row = prepared.get(...bindParams);
        return { rows: row ? Object.values(row) : [] };
      }
      const rows = prepared.all(...bindParams);
      return {
        rows: rows.map((r) => Object.values(r as Record<string, unknown>)),
      };
    },
    { schema },
  );

  return { sqlite, proxyDb };
}

describe("Mangools Durable SQLite Quota, Rate Limit & Isolation Hardening", () => {
  let sqlite: DatabaseSync;

  beforeEach(() => {
    const setup = createInMemorySqliteDrizzle();
    sqlite = setup.sqlite;
    // @ts-expect-error sqlite-proxy instance implements Drizzle query methods
    setMangoolsQuotaDbForTests(setup.proxyDb);
    resetMangoolsCreditGuardState();
  });

  afterEach(() => {
    setMangoolsQuotaDbForTests(null);
    sqlite.close();
  });

  it("persists pool-specific budgets across process restarts and enforces separate SERP vs Keyword vs Link limits", async () => {
    const rSerp = await reserveMangoolsCredits({
      organizationId: "org_a",
      projectId: "proj_1",
      accountHash: "acct_1",
      operationType: "serp_lookup",
      units: 1,
      poolDailyLimit: 1,
      poolMonthlyLimit: 10,
      bypassQuotaCheck: true,
    });
    await rSerp.commit(1, "SERP test lookup");

    // Simulate process restart by resetting in-memory caches while keeping SQLite intact
    resetMangoolsCreditGuardState();

    // Second SERP lookup fails against durable SERP daily pool limit (1)
    await expect(
      reserveMangoolsCredits({
        organizationId: "org_a",
        projectId: "proj_1",
        accountHash: "acct_1",
        operationType: "serp_lookup",
        units: 1,
        poolDailyLimit: 1,
        poolMonthlyLimit: 10,
        bypassQuotaCheck: true,
      }),
    ).rejects.toThrow(MangoolsQuotaError);

    // Keyword lookup uses a SEPARATE pool and still succeeds!
    const rKw = await reserveMangoolsCredits({
      organizationId: "org_a",
      projectId: "proj_1",
      accountHash: "acct_1",
      operationType: "keyword_lookup",
      units: 1,
      poolDailyLimit: 2,
      poolMonthlyLimit: 10,
      bypassQuotaCheck: true,
    });
    await rKw.commit(1);

    const spend = await getOrganizationMangoolsSpendAsync("org_a");
    expect(spend.byPool.serps.dailySpent).toBe(1);
    expect(spend.byPool.keywords.dailySpent).toBe(1);
  });

  it("never releases reservations on ambiguous timeouts and reconciles via limits diff", async () => {
    let limitsCall = 0;
    const mockFetch = vi.fn(async () => {
      limitsCall += 1;
      return new Response(
        JSON.stringify({
          highestPlan: "free",
          upgraded_account: false,
          permanent_credits: {
            serps: { limit: 100, remaining: limitsCall === 1 ? 99 : 98 },
          },
          resources: {
            serps: { limit: 5, remaining: 5, reset: 3600 },
          },
        }),
        { status: 200 },
      );
    });

    const client = new MangoolsClient({
      apiKey: "secret-key",
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const res = await reserveMangoolsCredits({
      organizationId: "org_timeout",
      operationType: "serp_lookup",
      units: 1,
      client,
    });
    expect(res.chargeSource).toBe("welcome");

    // Simulate network timeout / socket hangup (ambiguousBilling = true)
    const outcome = await res.handleFailure(
      new MangoolsError("Request timed out", {
        retryable: false,
        ambiguousBilling: true,
      }),
      client,
    );

    expect(outcome.released).toBe(false);
    expect(outcome.reconciled).toBe(true);
    expect(outcome.status).toBe("reconciled");

    const spend = await getOrganizationMangoolsSpendAsync("org_timeout");
    expect(spend.dailySpent).toBe(1);
  });

  it("enforces single-use confirmation tokens bound to org, project, operation, and params", async () => {
    const hash = computeMangoolsRequestHash({
      keyword: "seo",
      locationCode: 2818,
    });
    const token = await issueMangoolsConfirmationToken({
      organizationId: "org_1",
      projectId: "proj_1",
      operationType: "serp_lookup",
      requestHash: hash,
      estimatedCost: 1,
    });

    // Cross-organization replay rejected
    await expect(
      verifyAndConsumeMangoolsConfirmationToken({
        token,
        organizationId: "org_2",
        projectId: "proj_1",
        operationType: "serp_lookup",
        requestHash: hash,
      }),
    ).rejects.toThrow();

    // Valid consumption succeeds once
    await expect(
      verifyAndConsumeMangoolsConfirmationToken({
        token,
        organizationId: "org_1",
        projectId: "proj_1",
        operationType: "serp_lookup",
        requestHash: hash,
      }),
    ).resolves.toEqual({ estimatedCost: 1 });

    // Second replay rejected
    await expect(
      verifyAndConsumeMangoolsConfirmationToken({
        token,
        organizationId: "org_1",
        projectId: "proj_1",
        operationType: "serp_lookup",
        requestHash: hash,
      }),
    ).rejects.toThrow();
  });

  it("persists account-wide rate-limit Retry-After cooldowns across invocations and logs 0-cost cache reads", async () => {
    await expect(
      withAccountPoolRateLimit({
        accountHash: "acct_hash_1",
        poolName: "serps",
        action: async () => {
          throw new MangoolsRateLimitError("Rate limited", {
            retryAfterSeconds: 45,
          });
        },
      }),
    ).rejects.toThrow(MangoolsRateLimitError);

    // Subsequent call immediately respects persisted Retry-After cooldown
    await expect(
      withAccountPoolRateLimit({
        accountHash: "acct_hash_1",
        poolName: "serps",
        maxWaitMs: 500,
        action: async () => "ok",
      }),
    ).rejects.toThrow(MangoolsRateLimitError);

    await recordMangoolsCacheHitEvent({
      organizationId: "org_events",
      projectId: "proj_1",
      operationType: "serp_lookup",
      summary: "Cache hit test",
    });

    const events = await getMangoolsUsageHistory("org_events", 10);
    expect(events).toHaveLength(1);
    expect(events[0].cacheHit).toBe(true);
    expect(events[0].unitsConsumed).toBe(0);

    // Verify org/project/account cache key isolation
    const k1 = buildMangoolsCacheKey({
      keyword: "test",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org_1",
      projectId: "proj_1",
      accountFingerprint: "acct_a",
    });
    const k2 = buildMangoolsCacheKey({
      keyword: "test",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      organizationId: "org_2",
      projectId: "proj_1",
      accountFingerprint: "acct_a",
    });
    const lm1 = buildLinkMinerCacheKey({
      target: "example.com",
      organizationId: "org_1",
      projectId: "proj_1",
      accountFingerprint: "acct_a",
    });
    const lm2 = buildLinkMinerCacheKey({
      target: "example.com",
      organizationId: "org_1",
      projectId: "proj_2",
      accountFingerprint: "acct_a",
    });
    expect(k1).not.toBe(k2);
    expect(lm1).not.toBe(lm2);
  });
});
