import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async () => null),
  setCached: vi.fn(async () => {}),
}));

import * as serperSchema from "@/db/serper.schema";
import {
  reserveSerperReservationAtomic,
  setSerperQuotaDbForTests,
} from "./quotaRepository";
import {
  buildSerperAccountHash,
  commitSerperReservation,
  getSerperAccountAndOrgSpendAsync,
  getSerperUsageHistory,
  hasVerifiedSerperNonChargeEvidence,
  issueSerperConfirmationToken,
  markSerperReservationUncertain,
  reconcileSerperUncertainReservation,
  releaseSerperReservation,
  reserveSerperCredits,
  resetSerperCreditStateForTests,
  SerperQuotaError,
  verifyAndConsumeSerperConfirmationToken,
} from "./credits";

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

describe("Serper durable D1 credit protection & shared accounting", () => {
  let sqlite: DatabaseSync;

  beforeEach(() => {
    resetSerperCreditStateForTests();
    const created = createDisposableSerperDb();
    sqlite = created.sqlite;
    setSerperQuotaDbForTests(created.db as never);
  });

  afterEach(() => {
    setSerperQuotaDbForTests(null);
    sqlite.close();
  });

  it("enforces shared account-wide budget across Search, Autocomplete, and multiple orgs without cross-org data leakage", async () => {
    const sharedKeyHash = buildSerperAccountHash("shared-serper-key");

    const r1 = await reserveSerperCredits({
      organizationId: "org_a",
      accountHash: sharedKeyHash,
      projectId: "proj_1",
      operationType: "google_search",
      units: 1,
      requestFingerprint: "search:1",
      creditSettings: {
        dailyLimit: 2,
        monthlyLimit: 10,
        maxRequestsPerAction: 1,
      },
    });
    await commitSerperReservation({
      reservation: r1,
      summary: "Org A Google Search",
      providerReportedCredits: 1,
    });

    const r2 = await reserveSerperCredits({
      organizationId: "org_b",
      accountHash: sharedKeyHash,
      projectId: "proj_2",
      operationType: "autocomplete_lookup",
      units: 1,
      requestFingerprint: "auto:2",
      creditSettings: {
        dailyLimit: 2,
        monthlyLimit: 10,
        maxRequestsPerAction: 1,
      },
    });
    await commitSerperReservation({
      reservation: r2,
      summary: "Org B Secret Query",
    });

    // 3rd request from org_a on the same physical account hits shared dailyLimit=2
    await expect(
      reserveSerperCredits({
        organizationId: "org_a",
        accountHash: sharedKeyHash,
        operationType: "connection_test",
        units: 1,
        requestFingerprint: "test:3",
        creditSettings: {
          dailyLimit: 2,
          monthlyLimit: 10,
          maxRequestsPerAction: 1,
        },
      }),
    ).rejects.toBeInstanceOf(SerperQuotaError);

    // Org A sees account total=2, org total=1, and NEVER sees Org B's summary
    const orgASpend = await getSerperAccountAndOrgSpendAsync({
      organizationId: "org_a",
      accountHash: sharedKeyHash,
    });
    expect(orgASpend.account.dailySpent).toBe(2);
    expect(orgASpend.organization.dailySpent).toBe(1);

    const orgAHistory = await getSerperUsageHistory("org_a", 10);
    expect(orgAHistory).toHaveLength(1);
    expect(orgAHistory[0]?.summary).toBe("Org A Google Search");
  });

  it("preserves uncertain reservations on ambiguous failures across simulated restarts and supports reconciliation", async () => {
    const acct = buildSerperAccountHash("restart-key");
    const res = await reserveSerperCredits({
      organizationId: "org_1",
      accountHash: acct,
      operationType: "autocomplete_lookup",
      units: 1,
      requestFingerprint: "auto:timeout",
      creditSettings: {
        dailyLimit: 1,
        monthlyLimit: 10,
        maxRequestsPerAction: 1,
      },
    });

    await markSerperReservationUncertain({
      reservation: res,
      reason: "Request timed out after dispatch",
    });

    // Simulate process restart by clearing in-memory state
    resetSerperCreditStateForTests();

    // Budget remains blocked by durable uncertain reservation
    await expect(
      reserveSerperCredits({
        organizationId: "org_1",
        accountHash: acct,
        operationType: "autocomplete_lookup",
        units: 1,
        requestFingerprint: "auto:next",
        creditSettings: {
          dailyLimit: 1,
          monthlyLimit: 10,
          maxRequestsPerAction: 1,
        },
      }),
    ).rejects.toBeInstanceOf(SerperQuotaError);

    // Reconcile uncertain -> reconciled with 0 verified units (confirmed non-charge)
    const ok = await reconcileSerperUncertainReservation({
      reservationId: res.id,
      verifiedUnits: 0,
      auditNote: "Verified no vendor deduction",
    });
    expect(ok).toBe(true);

    const res2 = await reserveSerperCredits({
      organizationId: "org_1",
      accountHash: acct,
      operationType: "autocomplete_lookup",
      units: 1,
      requestFingerprint: "auto:after-reconcile",
      creditSettings: {
        dailyLimit: 1,
        monthlyLimit: 10,
        maxRequestsPerAction: 1,
      },
    });
    await releaseSerperReservation(res2.id, "Verified 401 before charge");
  });

  it("prevents concurrent over-reservation and enforces durable single-use scoped confirmation tokens", async () => {
    const acct = buildSerperAccountHash("concurrent-key");

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) =>
        reserveSerperCredits({
          organizationId: "org_1",
          accountHash: acct,
          operationType: "autocomplete_lookup",
          units: 1,
          requestFingerprint: `race:${i}`,
          creditSettings: {
            dailyLimit: 2,
            monthlyLimit: 10,
            maxRequestsPerAction: 1,
          },
        }),
      ),
    );
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(3);

    const token = await issueSerperConfirmationToken({
      organizationId: "org_1",
      projectId: "proj_eg",
      accountHash: acct,
      operationType: "autocomplete_lookup",
      requestHash: "eg-ar-seed",
      estimatedCost: 1,
    });

    // Wrong market/requestHash or wrong operationType rejected
    await expect(
      verifyAndConsumeSerperConfirmationToken({
        token,
        organizationId: "org_1",
        projectId: "proj_eg",
        accountHash: acct,
        operationType: "autocomplete_lookup",
        requestHash: "sa-ar-seed",
      }),
    ).rejects.toThrow(/mismatch/i);

    await expect(
      verifyAndConsumeSerperConfirmationToken({
        token,
        organizationId: "org_1",
        projectId: "proj_eg",
        accountHash: acct,
        operationType: "google_search",
        requestHash: "eg-ar-seed",
      }),
    ).rejects.toThrow(/mismatch/i);

    // Valid consumption succeeds once, replay fails
    await verifyAndConsumeSerperConfirmationToken({
      token,
      organizationId: "org_1",
      projectId: "proj_eg",
      accountHash: acct,
      operationType: "autocomplete_lookup",
      requestHash: "eg-ar-seed",
    });

    await expect(
      verifyAndConsumeSerperConfirmationToken({
        token,
        organizationId: "org_1",
        projectId: "proj_eg",
        accountHash: acct,
        operationType: "autocomplete_lookup",
        requestHash: "eg-ar-seed",
      }),
    ).rejects.toThrow(/already used|already consumed/i);
  });

  it("enforces physical-account caps atomically across independent SQLite worker connections", async () => {
    const tmpFile = path.join(
      os.tmpdir(),
      `serper-multi-worker-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`,
    );
    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), "drizzle/0083_serper_hardening.sql"),
      "utf8",
    );
    const bootstrap = new DatabaseSync(tmpFile);
    bootstrap.exec("PRAGMA journal_mode = WAL;");
    for (const stmt of migrationSql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) bootstrap.exec(trimmed);
    }
    bootstrap.close();

    const wrapConn = (filePath: string) => {
      const conn = new DatabaseSync(filePath);
      conn.exec("PRAGMA busy_timeout = 3000;");
      const db = drizzle(
        async (sqlStr, params, method) => {
          const prepared = conn.prepare(sqlStr);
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
      return { conn, db };
    };

    const workerA = wrapConn(tmpFile);
    const workerB = wrapConn(tmpFile);
    const acct = buildSerperAccountHash("multi-worker-physical-key");
    const dayKey = new Date().toISOString().slice(0, 10);
    const monthKey = dayKey.slice(0, 7);
    const expiresAt = new Date(Date.now() + 120_000).toISOString();
    const nowIso = new Date().toISOString();

    try {
      const outcomes: boolean[] = [];
      for (const [idx, worker] of [
        workerA,
        workerB,
        workerA,
        workerB,
      ].entries()) {
        setSerperQuotaDbForTests(worker.db as never);
        const ok = await reserveSerperReservationAtomic({
          row: {
            id: `res-worker-${idx}`,
            organizationId: idx % 2 === 0 ? "org_alpha" : "org_beta",
            accountHash: acct,
            projectId: `proj_${idx}`,
            operationType:
              idx % 2 === 0 ? "google_search" : "autocomplete_lookup",
            reservedUnits: 1,
            verifiedUnits: null,
            status: "reserved",
            requestFingerprint: `fp-${idx}`,
            confirmationToken: null,
            cacheKey: null,
            errorMessage: null,
            dayKey,
            monthKey,
            expiresAt,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          dailyLimit: 2,
          monthlyLimit: 10,
        });
        outcomes.push(ok);
      }

      expect(outcomes.filter(Boolean)).toHaveLength(2);
      expect(outcomes.filter((v) => !v)).toHaveLength(2);
    } finally {
      setSerperQuotaDbForTests(null);
      workerA.conn.close();
      workerB.conn.close();
      for (const suffix of ["", "-wal", "-shm"]) {
        if (fs.existsSync(`${tmpFile}${suffix}`))
          fs.unlinkSync(`${tmpFile}${suffix}`);
      }
    }
  });

  it("never releases reservations on bare status codes without corroborated non-charge evidence", () => {
    // Ambiguous / bare bodies MUST NOT auto-release
    expect(hasVerifiedSerperNonChargeEvidence({ status: 401, body: "" })).toBe(
      false,
    );
    expect(
      hasVerifiedSerperNonChargeEvidence({ status: 403, body: "failure" }),
    ).toBe(false);
    expect(
      hasVerifiedSerperNonChargeEvidence({
        status: 429,
        body: "<html><body>Rate limited</body></html>",
      }),
    ).toBe(false);
    expect(
      hasVerifiedSerperNonChargeEvidence({ status: 500, body: "error" }),
    ).toBe(false);
    expect(
      hasVerifiedSerperNonChargeEvidence({
        status: null,
        body: "Unauthorized",
      }),
    ).toBe(false);

    // Corroborated provider JSON / non-charge bodies DO permit release
    expect(
      hasVerifiedSerperNonChargeEvidence({
        status: 401,
        body: JSON.stringify({ message: "Unauthorized.", statusCode: 401 }),
      }),
    ).toBe(true);
    expect(
      hasVerifiedSerperNonChargeEvidence({
        status: 400,
        body: JSON.stringify({
          message: "Not enough credits",
          statusCode: 400,
        }),
      }),
    ).toBe(true);
    expect(
      hasVerifiedSerperNonChargeEvidence({
        status: 429,
        body: "Too Many Requests",
      }),
    ).toBe(true);
  });
});
