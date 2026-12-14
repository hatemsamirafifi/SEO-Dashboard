import { spawnSync, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync, existsSync, mkdtempSync } from "node:fs";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/mangools.schema";
import {
  getSpendSummaryFromStore,
  setMangoolsQuotaDbForTests,
} from "./quotaRepository";
import {
  LINKMINER_HISTORICAL_RECONCILIATION_TARGET as TARGET,
  runLinkMinerHistoricalReconciliation,
} from "./reconcileLinkMinerHistorical";

// Bucket day pinned to the audited event day so the production spend-summary
// aggregation (getSpendSummaryFromStore -> accumulateReservationRow) accounts
// the historical row inside its 2026-11-25/2026-11 window.
const PINNED_BUCKET_NOW = new Date("2026-11-25T12:00:00.000Z");
// Audit correction timestamp used by module-level apply calls.
const PINNED_APPLY_NOW = new Date("2026-12-01T09:15:00.000Z");
const ORIGINAL_RESERVATION_ERROR =
  "Reservation lease expired across worker/process boundary";
const ORIGINAL_USAGE_SUMMARY =
  'LinkMiner backlinks "example-site.com" (uncertain worst-case 500 row units)';
const LIMITS_BEFORE_JSON = JSON.stringify({
  links: { remaining: 2000, resetSeconds: null },
});
const LIMITS_AFTER_JSON = JSON.stringify({
  links: { remaining: 1728, resetSeconds: 447399 },
});

function tmpRoot(): string {
  const preferred = path.join(os.tmpdir(), "opencode");
  return existsSync(preferred) ? preferred : os.tmpdir();
}

function loadOriginalSnapshots(db: DatabaseSync) {
  const reservation = db
    .prepare("SELECT * FROM mangools_quota_reservations WHERE id = ?")
    .get(TARGET.originalReservationId) as Record<string, unknown> | undefined;
  const usage = db
    .prepare("SELECT * FROM mangools_usage_events WHERE id = ?")
    .get(TARGET.originalUsageId) as Record<string, unknown> | undefined;
  if (!reservation || !usage) {
    throw new Error("Audited original rows missing from the disposable DB");
  }
  return { reservation, usage };
}

function loadFullSnapshot(db: DatabaseSync) {
  return {
    reservations: db
      .prepare("SELECT * FROM mangools_quota_reservations ORDER BY id")
      .all(),
    usage: db.prepare("SELECT * FROM mangools_usage_events ORDER BY id").all(),
  };
}

function seedAuditedOriginals(db: DatabaseSync): void {
  // Seed the verified Nov 25, 2026 LinkMiner discrepancy rows exactly as
  // observed: reservation reserved=500 / status uncertain with verified=500
  // (expired lease promotion), linked usage event units_consumed=500 /
  // status uncertain (worst-case pre-verification accounting), while the
  // live links/daily snapshot observed 2000 -> 1728 (136 raw rows x 2x).
  db.prepare(
    `INSERT INTO mangools_quota_reservations
       (id, organization_id, account_hash, project_id, operation_type, pool_name,
        charge_source, reserved_units, verified_units, status, request_fingerprint,
        limits_before_json, limits_after_json, error_message, day_key, month_key,
        expires_at, created_at, updated_at)
     VALUES (?, ?, 'acct-hash-linkminer', ?, 'backlink_rows', 'links', 'daily',
             500, 500, 'uncertain', 'linkminer:backlinks:example-site.com', ?, ?, ?,
             '2026-11-25', '2026-11', '2026-11-25T12:05:00.000Z',
             '2026-11-25T12:00:00.000Z', '2026-11-25T12:00:01.000Z')`,
  ).run(
    TARGET.originalReservationId,
    TARGET.organizationId,
    TARGET.projectId,
    LIMITS_BEFORE_JSON,
    LIMITS_AFTER_JSON,
    ORIGINAL_RESERVATION_ERROR,
  );

  db.prepare(
    `INSERT INTO mangools_usage_events
       (id, organization_id, account_hash, project_id, reservation_id, operation_type,
        pool_name, charge_source, cache_hit, units_consumed, status, summary,
        day_key, month_key, created_at)
     VALUES (?, ?, 'acct-hash-linkminer', ?, ?, 'backlink_rows', 'links', 'daily',
             0, 500, 'uncertain', ?, '2026-11-25', '2026-11',
             '2026-11-25T12:00:01.000Z')`,
  ).run(
    TARGET.originalUsageId,
    TARGET.organizationId,
    TARGET.projectId,
    TARGET.originalReservationId,
    ORIGINAL_USAGE_SUMMARY,
  );
}

/** Mirrors credits.durable.test.ts: drizzle sqlite-proxy over a real SQLite handle. */
function createSqliteProxyDrizzle(sqlite: DatabaseSync) {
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
  return proxyDb;
}

describe("LinkMiner historical backlink_rows reconciliation", () => {
  let db: DatabaseSync;
  let dbPath: string;
  let dbDir: string;

  beforeEach(() => {
    const dir = mkdtempSync(
      path.join(tmpRoot(), "mangools-linkminer-reconcile-"),
    );
    dbPath = path.join(dir, "disposable.sqlite");
    dbDir = dir;
    db = new DatabaseSync(dbPath);

    const migrationSql = readFileSync(
      path.resolve(process.cwd(), "drizzle/0082_mangools_hardening.sql"),
      "utf8",
    );
    for (const stmt of migrationSql.split("--> statement-breakpoint")) {
      const cleaned = stmt.trim();
      if (cleaned) db.exec(cleaned);
    }
    seedAuditedOriginals(db);

    const proxyDb = createSqliteProxyDrizzle(db);
    // @ts-expect-error sqlite-proxy instance implements Drizzle query methods
    setMangoolsQuotaDbForTests(proxyDb);
  });

  afterEach(() => {
    setMangoolsQuotaDbForTests(null);
    db.close();
    if (dbDir.startsWith(tmpRoot())) {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  });

  it("dry-run verifies the uncertain originals and writes NOTHING", () => {
    const before = loadFullSnapshot(db);

    const report = runLinkMinerHistoricalReconciliation({
      db,
      apply: false,
      now: PINNED_APPLY_NOW,
    });
    expect(report.ok).toBe(true);
    expect(report.error).toBeNull();
    expect(report.dryRun).toBe(true);
    expect(report.originalReservationFound).toBe(true);
    expect(report.originalUsageEventFound).toBe(true);
    expect(report.alreadyReconciled).toBe(false);
    expect(report.reconciliationApplied).toBe(false);
    expect(report.releasedUnusedUnits).toBe(228);
    expect(report.wroteRows).toBe(0);
    expect(Object.values(report.notes).length).toBeGreaterThan(0);

    // Byte-for-byte: the dry-run touched zero rows.
    expect(loadFullSnapshot(db)).toEqual(before);
    // Pre-state still the observed uncertain shape.
    const original = loadOriginalSnapshots(db);
    expect(original.reservation).toMatchObject({
      status: "uncertain",
      reserved_units: 500,
      verified_units: 500,
    });
    expect(original.usage).toMatchObject({
      status: "uncertain",
      units_consumed: 500,
    });
  });

  it("apply resolves the reservation and corrects the usage event in one audited transaction", async () => {
    const before = loadOriginalSnapshots(db);

    const report = runLinkMinerHistoricalReconciliation({
      db,
      apply: true,
      now: PINNED_APPLY_NOW,
    });
    expect(report.ok).toBe(true);
    expect(report.error).toBeNull();
    expect(report.dryRun).toBe(false);
    expect(report.reconciliationApplied).toBe(true);
    expect(report.alreadyReconciled).toBe(false);
    expect(report.wroteRows).toBe(2);
    expect(report.releasedUnusedUnits).toBe(228);

    const after = loadOriginalSnapshots(db);

    // Reservation: uncertain -> reconciled with verified 272, releasing 228.
    expect(after.reservation).toMatchObject({
      status: "reconciled",
      reserved_units: 500, // preserved
      verified_units: 272,
      day_key: "2026-11-25", // preserved
      month_key: "2026-11", // preserved
      created_at: before.reservation.created_at, // preserved
    });
    expect(after.reservation.limits_before_json).toBe(LIMITS_BEFORE_JSON);
    expect(after.reservation.limits_after_json).toBe(LIMITS_AFTER_JSON);
    expect(after.reservation.request_fingerprint).toBe(
      before.reservation.request_fingerprint,
    );
    // Audit note appended AFTER the original reason (kept, not replaced).
    expect(after.reservation.error_message).toContain(
      ORIGINAL_RESERVATION_ERROR,
    );
    expect(after.reservation.error_message).toContain(
      "LinkMiner historical reconciliation 2026-12-01T09:15:00.000Z",
    );
    expect(after.reservation.error_message).toContain(
      "released 228 unused of 500 reserved units",
    );
    expect(after.reservation.updated_at).toBe("2026-12-01T09:15:00.000Z");

    // Usage event: the linked row corrected 500 -> 272 IN PLACE (no new row).
    expect(after.usage).toMatchObject({
      status: "reconciled",
      units_consumed: 272,
      reservation_id: TARGET.originalReservationId,
      day_key: "2026-11-25", // preserved
      month_key: "2026-11", // preserved
      created_at: before.usage.created_at, // preserved
    });
    expect(after.usage.id).toBe(before.usage.id);
    expect(after.usage.summary).toContain(ORIGINAL_USAGE_SUMMARY);
    expect(after.usage.summary).toContain(
      "136 raw returned rows x 2x trial row multiplier",
    );
    expect(after.usage.summary).toContain("2000 -> 1728");

    // Exactly the two audited rows exist; no adjustment rows were inserted.
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS c FROM mangools_usage_events")
          .all() as Array<{ c: number }>
      )[0].c,
    ).toBe(1);
    expect(
      (
        db
          .prepare("SELECT COUNT(*) AS c FROM mangools_quota_reservations")
          .all() as Array<{ c: number }>
      )[0].c,
    ).toBe(1);
  });

  it("is idempotent: re-running apply is a no-op at the audited end-state (no double counting)", async () => {
    const first = runLinkMinerHistoricalReconciliation({
      db,
      apply: true,
      now: PINNED_APPLY_NOW,
    });
    expect(first.ok).toBe(true);
    expect(first.reconciliationApplied).toBe(true);

    const second = runLinkMinerHistoricalReconciliation({
      db,
      apply: true,
      now: PINNED_APPLY_NOW,
    });
    expect(second.ok).toBe(true);
    expect(second.error).toBeNull();
    expect(second.alreadyReconciled).toBe(true);
    expect(second.reconciliationApplied).toBe(false);
    expect(second.wroteRows).toBe(0);
    expect(second.releasedUnusedUnits).toBe(228);

    // The verified 272 units were written exactly once — never 500 + 272.
    const events = db
      .prepare(
        "SELECT units_consumed, status FROM mangools_usage_events WHERE id = ?",
      )
      .get(TARGET.originalUsageId) as {
      units_consumed: number;
      status: string;
    };
    expect(events.units_consumed).toBe(272);
    expect(events.status).toBe("reconciled");

    const totalConsumed = (
      db
        .prepare(
          "SELECT COALESCE(SUM(units_consumed), 0) AS total FROM mangools_usage_events WHERE day_key = ?",
        )
        .get("2026-11-25") as { total: number }
    ).total;
    expect(totalConsumed).toBe(272);

    const reservation = db
      .prepare(
        "SELECT status, reserved_units, verified_units FROM mangools_quota_reservations WHERE id = ?",
      )
      .get(TARGET.originalReservationId) as {
      status: string;
      reserved_units: number;
      verified_units: number;
    };
    expect(reservation).toEqual({
      status: "reconciled",
      reserved_units: 500,
      verified_units: 272,
    });

    // And a dry-run against the reconciled state still reads clean.
    const dry = runLinkMinerHistoricalReconciliation({ db, apply: false });
    expect(dry.ok).toBe(true);
    expect(dry.alreadyReconciled).toBe(true);
    expect(dry.wroteRows).toBe(0);
  });

  it("spend summary: dailyUncertain 500 -> dailySpent 272 with 228 released and no double counting", async () => {
    const beforeBuckets = await getSpendSummaryFromStore(
      TARGET.organizationId,
      PINNED_BUCKET_NOW,
    );
    // Pre-reconciliation: the worst-case 500 sits in the uncertain bucket.
    expect(beforeBuckets.byPool.links.dailyUncertain).toBe(500);
    expect(beforeBuckets.byPool.links.dailySpent).toBe(0);
    expect(beforeBuckets.byPool.links.dailyReserved).toBe(0);
    expect(beforeBuckets.byCategory.backlinks.dailyUncertain).toBe(500);

    const result = runLinkMinerHistoricalReconciliation({
      db,
      apply: true,
      now: PINNED_APPLY_NOW,
    });
    expect(result.ok).toBe(true);
    expect(result.releasedUnusedUnits).toBe(228);
    // Cross-check the released arithmetic on the audited rows.
    expect(500 - 272).toBe(result.releasedUnusedUnits);

    const afterBuckets = await getSpendSummaryFromStore(
      TARGET.organizationId,
      PINNED_BUCKET_NOW,
    );
    // Post-reconciliation: exactly 272 spent, uncertainty cleared.
    expect(afterBuckets.byPool.links.dailySpent).toBe(272);
    expect(afterBuckets.byPool.links.dailyUncertain).toBe(0);
    expect(afterBuckets.byPool.links.dailyReserved).toBe(0);
    expect(afterBuckets.byPool.links.monthlySpent).toBe(272);
    expect(afterBuckets.byPool.links.monthlyUncertain).toBe(0);
    expect(afterBuckets.byCategory.backlinks.dailySpent).toBe(272);
    expect(afterBuckets.byCategory.backlinks.dailyUncertain).toBe(0);
    // The day's total links spend is exactly the verified 272 (not 500 + 272).
    expect(
      afterBuckets.byPool.links.dailySpent +
        afterBuckets.byPool.links.dailyUncertain +
        afterBuckets.byPool.links.dailyReserved,
    ).toBe(272);
  });

  it("refuses to reconcile when the audited pre-state drifted, without writing anything", () => {
    // Wrong reserved total.
    db.prepare(
      "UPDATE mangools_quota_reservations SET reserved_units = 400 WHERE id = ?",
    ).run(TARGET.originalReservationId);
    const wrongUnits = runLinkMinerHistoricalReconciliation({
      db,
      apply: true,
    });
    expect(wrongUnits.ok).toBe(false);
    expect(wrongUnits.error).toContain("audited pre-state");
    expect(
      db
        .prepare(
          "SELECT units_consumed, status FROM mangools_usage_events WHERE id = ?",
        )
        .get(TARGET.originalUsageId),
    ).toMatchObject({ units_consumed: 500, status: "uncertain" });

    // Wrong historical day key.
    db.prepare(
      "UPDATE mangools_quota_reservations SET reserved_units = 500, day_key = '2026-11-24' WHERE id = ?",
    ).run(TARGET.originalReservationId);
    const wrongDay = runLinkMinerHistoricalReconciliation({
      db,
      apply: true,
    });
    expect(wrongDay.ok).toBe(false);
    expect(wrongDay.error).toContain("day_key");

    // Unexpected status (neither audited pre-state nor audited end-state).
    db.prepare(
      "UPDATE mangools_quota_reservations SET day_key = '2026-11-25', status = 'committed' WHERE id = ?",
    ).run(TARGET.originalReservationId);
    const wrongStatus = runLinkMinerHistoricalReconciliation({
      db,
      apply: true,
    });
    expect(wrongStatus.ok).toBe(false);
    expect(wrongStatus.error).toContain("audited");

    // Unlinked usage event.
    db.prepare(
      "UPDATE mangools_quota_reservations SET status = 'uncertain' WHERE id = ?",
    ).run(TARGET.originalReservationId);
    db.prepare(
      "UPDATE mangools_usage_events SET reservation_id = 'not-the-audited-reservation' WHERE id = ?",
    ).run(TARGET.originalUsageId);
    const unlinked = runLinkMinerHistoricalReconciliation({
      db,
      apply: true,
    });
    expect(unlinked.ok).toBe(false);
    expect(unlinked.error).toContain("linked");
  });

  it("CLI: dry-run never writes, apply resolves, re-apply is a no-op, and the active .wrangler path is refused", () => {
    const scriptPath = path.resolve(
      process.cwd(),
      "scripts/reconcile-mangools-linkminer.mjs",
    );

    const dryRun = spawnSync(process.execPath, [scriptPath, "--db", dbPath], {
      encoding: "utf8",
    });
    expect(dryRun.status).toBe(0);
    const dryReport = JSON.parse(dryRun.stdout);
    expect(dryReport.mode).toBe("dry-run");
    expect(dryReport.result.reconciliationApplied).toBe(false);
    expect(dryReport.result.wroteRows).toBe(0);
    expect(dryReport.result.releasedUnusedUnits).toBe(228);

    const applyRun = spawnSync(
      process.execPath,
      [scriptPath, "--apply", "--db", dbPath],
      { encoding: "utf8" },
    );
    expect(applyRun.status).toBe(0);
    const applyReport = JSON.parse(applyRun.stdout);
    expect(applyReport.mode).toBe("apply");
    expect(applyReport.result.reconciliationApplied).toBe(true);
    expect(applyReport.result.wroteRows).toBe(2);

    const reRun = spawnSync(
      process.execPath,
      [scriptPath, "--apply", "--db", dbPath],
      { encoding: "utf8" },
    );
    expect(reRun.status).toBe(0);
    const reRunReport = JSON.parse(reRun.stdout);
    expect(reRunReport.result.alreadyReconciled).toBe(true);
    expect(reRunReport.result.wroteRows).toBe(0);

    // Missing --db: refuses with a nonzero exit and never guesses a path.
    const noDb = spawnSync(process.execPath, [scriptPath], {
      encoding: "utf8",
    });
    expect(noDb.status).toBe(1);
    expect(noDb.stderr).toContain("--db");

    // --apply and --dry-run are mutually exclusive.
    const both = spawnSync(
      process.execPath,
      [scriptPath, "--apply", "--dry-run", "--db", dbPath],
      { encoding: "utf8" },
    );
    expect(both.status).toBe(1);

    // Unknown arguments are rejected.
    const unknownArg = spawnSync(
      process.execPath,
      [scriptPath, "--frobnicate", "--db", dbPath],
      { encoding: "utf8" },
    );
    expect(unknownArg.status).toBe(1);

    // Active .wrangler state paths are refused without the explicit escape flag.
    const wranglerDir = mkdtempSync(path.join(tmpRoot(), "fake-wrangler-"));
    const fakeWranglerDb = path.join(
      wranglerDir,
      ".wrangler",
      "state",
      "v3",
      "test.sqlite",
    );
    fs.mkdirSync(path.dirname(fakeWranglerDb), { recursive: true });
    fs.copyFileSync(path.join(dbDir, "disposable.sqlite"), fakeWranglerDb);
    const refused = spawnSync(
      process.execPath,
      [scriptPath, "--apply", "--db", fakeWranglerDb],
      { encoding: "utf8" },
    );
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(".wrangler");
    fs.rmSync(wranglerDir, { recursive: true, force: true });
  });

  it("never touches any active workspace database (dry-run opens read-only)", () => {
    // Sanity: the module exposes no default DB path and requires an explicit handle.
    const moduleSource = readFileSync(
      path.resolve(
        process.cwd(),
        "src/server/lib/mangools/reconcileLinkMinerHistorical.ts",
      ),
      "utf8",
    );
    expect(moduleSource).not.toContain(".wrangler/state");
    expect(moduleSource).not.toContain("process.cwd()");

    const cliSource = readFileSync(
      path.resolve(process.cwd(), "scripts/reconcile-mangools-linkminer.mjs"),
      "utf8",
    );
    expect(cliSource).toContain("ACTIVE_D1_STATE_MARKER");
    expect(cliSource).toContain("--allow-active-db");

    const dryRunAgain = runLinkMinerHistoricalReconciliation({
      db,
      apply: false,
    });
    expect(dryRunAgain.ok).toBe(true);
    // execFileSync read proves the file DB remains readable after all checks.
    const rows = execFileSync(
      process.execPath,
      [
        "-e",
        `const {DatabaseSync} = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(dbPath)}, {readOnly:true}); process.stdout.write(String(db.prepare('SELECT COUNT(*) AS c FROM mangools_usage_events').get().c));`,
      ],
      { encoding: "utf8" },
    );
    expect(Number(rows)).toBeGreaterThanOrEqual(1);
  });
});
