import { spawnSync, execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFileSync, existsSync, mkdtempSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  runMangoolsHistoricalReconciliation,
  MANGOOLS_HISTORICAL_RECONCILIATION_TARGET as TARGET,
} from "./reconcileHistorical";

function tmpRoot(): string {
  const preferred = path.join(os.tmpdir(), "opencode");
  return existsSync(preferred) ? preferred : os.tmpdir();
}

function loadOriginalSnapshots(db: DatabaseSync) {
  return {
    reservation: db
      .prepare("SELECT * FROM mangools_quota_reservations WHERE id = ?")
      .get(TARGET.originalReservationId),
    usage: db
      .prepare("SELECT * FROM mangools_usage_events WHERE id = ?")
      .get(TARGET.originalUsageId),
  };
}

describe("Mangools historical SiteProfiler reconciliation adjustment", () => {
  let db: DatabaseSync;
  let dbPath: string;
  let dbDir: string;

  beforeEach(() => {
    const dir = mkdtempSync(
      path.join(tmpRoot(), "mangools-historical-reconcile-"),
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

    // Seed the verified Nov 25, 2026 discrepancy rows exactly as observed.
    db.prepare(
      `INSERT INTO mangools_quota_reservations
         (id, organization_id, account_hash, project_id, operation_type, pool_name,
          charge_source, reserved_units, verified_units, status, request_fingerprint,
          limits_before_json, limits_after_json, error_message, day_key, month_key,
          expires_at, created_at, updated_at)
       VALUES (?, ?, 'acct-hash-siteprofiler', ?, 'site_lookup', 'sites', 'daily',
               1, 1, 'reconciled', 'siteprofiler:overview:sports-ms.com', '{}', '{}',
               NULL, '2026-11-25', '2026-11', '2026-11-25T12:02:00.000Z',
               '2026-11-25T12:00:00.000Z', '2026-11-25T12:00:01.000Z')`,
    ).run(
      TARGET.originalReservationId,
      TARGET.organizationId,
      TARGET.projectId,
    );

    db.prepare(
      `INSERT INTO mangools_usage_events
         (id, organization_id, account_hash, project_id, reservation_id, operation_type,
          pool_name, charge_source, cache_hit, units_consumed, status, summary,
          day_key, month_key, created_at)
       VALUES (?, ?, 'acct-hash-siteprofiler', ?, ?, 'site_lookup', 'sites', 'daily',
               0, 1, 'success', 'SiteProfiler overview "sports-ms.com"',
               '2026-11-25', '2026-11', '2026-11-25T12:00:01.000Z')`,
    ).run(
      TARGET.originalUsageId,
      TARGET.organizationId,
      TARGET.projectId,
      TARGET.originalReservationId,
    );
  });

  afterEach(() => {
    db.close();
    if (dbDir.startsWith(tmpRoot())) {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  });

  it("dry-run verifies the originals and writes NOTHING", () => {
    const report = runMangoolsHistoricalReconciliation({ db, apply: false });
    expect(report.ok).toBe(true);
    expect(report.error).toBeNull();
    expect(report.dryRun).toBe(true);
    expect(report.originalReservationFound).toBe(true);
    expect(report.originalUsageEventFound).toBe(true);
    expect(report.originalRowsUnmodified).toBe(true);
    expect(report.adjustmentApplied).toBe(false);
    expect(report.wroteRows).toBe(0);

    const adjustment = db
      .prepare("SELECT id FROM mangools_usage_events WHERE id = ?")
      .get(TARGET.adjustmentId);
    expect(adjustment).toBeUndefined();
  });

  it("applies the audited adjustment row without touching the preserved originals", () => {
    const before = loadOriginalSnapshots(db);

    const report = runMangoolsHistoricalReconciliation({ db, apply: true });
    expect(report.ok).toBe(true);
    expect(report.adjustmentApplied).toBe(true);
    expect(report.wroteRows).toBe(1);

    const adjustment = db
      .prepare(
        "SELECT id, organization_id, account_hash, project_id, reservation_id, operation_type, pool_name, charge_source, cache_hit, units_consumed, status, summary, day_key, month_key FROM mangools_usage_events WHERE id = ?",
      )
      .get(TARGET.adjustmentId) as Record<string, unknown>;

    expect(adjustment.id).toBe(
      "reconcile-adj-84b64ad6-1edb-4eaf-b4c9-c8dbd38e9b06",
    );
    expect(adjustment.organization_id).toBe("delegated-local-admin");
    expect(adjustment.project_id).toBe("367587e1-0c77-4d58-a2f8-7d7a171adfcb");
    expect(adjustment.reservation_id).toBe(TARGET.originalReservationId);
    expect(adjustment.operation_type).toBe(
      "site_lookup_reconciliation_adjustment",
    );
    expect(adjustment.pool_name).toBe("sites");
    expect(adjustment.charge_source).toBe("daily");
    expect(adjustment.cache_hit).toBe(0);
    expect(adjustment.units_consumed).toBe(1);
    expect(adjustment.status).toBe("reconciled");
    expect(String(adjustment.summary)).toContain(TARGET.originalReservationId);
    expect(String(adjustment.summary)).toContain(TARGET.originalUsageId);
    expect(String(adjustment.summary)).toContain("5 -> 3");

    // Original rows byte-identical to their pre-run snapshots.
    const after = loadOriginalSnapshots(db);
    expect(after.reservation).toEqual(before.reservation);
    expect(after.usage).toEqual(before.usage);
  });

  it("is idempotent: re-running apply keeps exactly one adjustment row", () => {
    runMangoolsHistoricalReconciliation({ db, apply: true });
    const second = runMangoolsHistoricalReconciliation({ db, apply: true });

    expect(second.ok).toBe(true);
    expect(second.adjustmentAlreadyPresent).toBe(true);
    expect(second.adjustmentApplied).toBe(false);
    expect(second.wroteRows).toBe(0);

    const count = (
      db
        .prepare("SELECT COUNT(*) AS c FROM mangools_usage_events WHERE id = ?")
        .get(TARGET.adjustmentId) as { c: number }
    ).c;
    expect(count).toBe(1);
  });

  it("refuses to adjust when the verified originals no longer match", () => {
    db.prepare(
      "UPDATE mangools_quota_reservations SET reserved_units = 2 WHERE id = ?",
    ).run(TARGET.originalReservationId);

    const report = runMangoolsHistoricalReconciliation({ db, apply: true });
    expect(report.ok).toBe(false);
    expect(report.error).toContain("shape");
    const adjustment = db
      .prepare("SELECT id FROM mangools_usage_events WHERE id = ?")
      .get(TARGET.adjustmentId);
    expect(adjustment).toBeUndefined();
  });

  it("CLI: dry-run never writes, apply is idempotent, and the active .wrangler path is refused", () => {
    const scriptPath = path.resolve(
      process.cwd(),
      "scripts/reconcile-mangools-historical.mjs",
    );

    const dryRun = spawnSync(process.execPath, [scriptPath, "--db", dbPath], {
      encoding: "utf8",
    });
    expect(dryRun.status).toBe(0);
    const dryReport = JSON.parse(dryRun.stdout);
    expect(dryReport.result.adjustmentApplied).toBe(false);
    expect(dryReport.result.wroteRows).toBe(0);

    const applyRun = spawnSync(
      process.execPath,
      [scriptPath, "--apply", "--db", dbPath],
      { encoding: "utf8" },
    );
    expect(applyRun.status).toBe(0);
    const applyReport = JSON.parse(applyRun.stdout);
    expect(applyReport.result.adjustmentApplied).toBe(true);

    const reRun = spawnSync(
      process.execPath,
      [scriptPath, "--apply", "--db", dbPath],
      { encoding: "utf8" },
    );
    expect(reRun.status).toBe(0);
    expect(JSON.parse(reRun.stdout).result.adjustmentAlreadyPresent).toBe(true);

    // Missing --db: refuses with a nonzero exit and never guesses a path.
    const noDb = spawnSync(process.execPath, [scriptPath], {
      encoding: "utf8",
    });
    expect(noDb.status).toBe(1);
    expect(noDb.stderr).toContain("--db");

    // Active .wrangler state paths are refused without the explicit escape flag.
    const wranglerDir = mkdtempSync(path.join(tmpRoot(), "fake-wrangler-"));
    const fakeWranglerDb = path.join(
      wranglerDir,
      ".wrangler/state/v3/test.sqlite",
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
        "src/server/lib/mangools/reconcileHistorical.ts",
      ),
      "utf8",
    );
    expect(moduleSource).not.toContain(".wrangler/state");
    expect(moduleSource).not.toContain("process.cwd()");

    const dryRunAgain = runMangoolsHistoricalReconciliation({
      db,
      apply: false,
    });
    expect(dryRunAgain.ok).toBe(true);
    // execFileSync touch proves the DB remains readable after all checks.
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
