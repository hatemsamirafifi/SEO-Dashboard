#!/usr/bin/env node
// Historical Mangools SiteProfiler quota reconciliation (Nov 25, 2026).
//
// Adds ONE idempotent, audited adjustment usage event for the verified
// delegation discrepancy (accounted 1 unit, live `sites`/daily snapshot
// observed 5 -> 3) while PRESERVING the original reservation and usage event
// rows unmodified. The canonical in-repo implementation of this adjustment
// lives in src/server/lib/mangools/reconcileHistorical.ts (covered by Vitest
// on a disposable SQLite DB); this CLI mirrors the same invariants so it can
// run standalone against an explicit database copy.
//
// Usage:
//   node scripts/reconcile-mangools-historical.mjs --db <sqlite-path>            (dry-run, read-only)
//   node scripts/reconcile-mangools-historical.mjs --apply --db <sqlite-copy>    (explicit write)
//
// The active .wrangler D1 state directory is NEVER touched (refused without --allow-active-db).
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const TARGET = {
  organizationId: "delegated-local-admin",
  projectId: "367587e1-0c77-4d58-a2f8-7d7a171adfcb",
  originalReservationId: "84b64ad6-1edb-4eaf-b4c9-c8dbd38e9b06",
  originalUsageId: "1530f353-ac02-46d3-9d92-e0c43a30e710",
  adjustmentId: "reconcile-adj-84b64ad6-1edb-4eaf-b4c9-c8dbd38e9b06",
  adjustmentOperationType: "site_lookup_reconciliation_adjustment",
  poolName: "sites",
  chargeSource: "daily",
  adjustmentUnitsConsumed: 1,
  observedBeforeRemaining: 5,
  observedAfterRemaining: 3,
  observedEventDate: "2026-11-25",
};

const ACTIVE_D1_STATE_MARKER = `.wrangler${path.sep}state`;

function parseArgs(argv) {
  const args = { dryRun: false, apply: false, db: null, allowActiveDb: false };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--apply") args.apply = true;
    else if (arg === "--allow-active-db") args.allowActiveDb = true;
    else if (arg === "--db") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error("--db requires an explicit SQLite database path");
      }
      args.db = value;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function getRow(db, sql, params) {
  return db.prepare(sql).get(...params) ?? null;
}

function snapshotRow(row) {
  return row ? JSON.stringify(row) : "null";
}

function buildAdjustmentSummary(originalReservation, originalUsageEvent) {
  return (
    `Historical reconciliation for a Nov ${TARGET.observedEventDate} verified SiteProfiler ` +
    `billing discrepancy: original reservation ${TARGET.originalReservationId} ` +
    `(pool=${originalReservation.pool_name}, charge=${originalReservation.charge_source}, ` +
    `reserved=${originalReservation.reserved_units}, verified=${originalReservation.verified_units}) ` +
    `and original usage event ${TARGET.originalUsageId} (units_consumed=${originalUsageEvent.units_consumed}) ` +
    `were preserved unmodified; live sites/daily snapshot observed ` +
    `${TARGET.observedBeforeRemaining} -> ${TARGET.observedAfterRemaining}; ` +
    `this audited adjustment records the missing ${TARGET.adjustmentUnitsConsumed} unit(s).`
  );
}

function runReconciliation(db, apply, nowIso) {
  const notes = [];
  const report = {
    dryRun: !apply,
    originalReservationFound: false,
    originalUsageEventFound: false,
    originalRowsUnmodified: true,
    adjustmentAlreadyPresent: false,
    adjustmentApplied: false,
    wroteRows: 0,
    notes,
  };

  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('mangools_quota_reservations','mangools_usage_events')",
    )
    .all();
  if (tables.length !== 2) {
    return {
      ...report,
      ok: false,
      error: "Mangools quota tables missing from target database.",
    };
  }

  const reservationBefore = getRow(
    db,
    "SELECT id, organization_id, project_id, account_hash, operation_type, pool_name, charge_source, reserved_units, verified_units, status FROM mangools_quota_reservations WHERE id = ?",
    [TARGET.originalReservationId],
  );
  const usageBefore = getRow(
    db,
    "SELECT id, organization_id, project_id, account_hash, reservation_id, operation_type, pool_name, charge_source, units_consumed, status, summary FROM mangools_usage_events WHERE id = ?",
    [TARGET.originalUsageId],
  );

  report.originalReservationFound = Boolean(reservationBefore);
  report.originalUsageEventFound = Boolean(usageBefore);
  if (!reservationBefore || !usageBefore) {
    return {
      ...report,
      ok: false,
      error:
        "Original reservation and/or usage event rows not found; refusing to adjust.",
    };
  }

  const reservationSnapshot = snapshotRow(reservationBefore);
  const usageSnapshot = snapshotRow(usageBefore);

  if (
    reservationBefore.organization_id !== TARGET.organizationId ||
    reservationBefore.project_id !== TARGET.projectId
  ) {
    return {
      ...report,
      ok: false,
      error: "Original reservation org/project mismatch.",
    };
  }
  if (
    reservationBefore.pool_name !== TARGET.poolName ||
    reservationBefore.charge_source !== TARGET.chargeSource ||
    reservationBefore.reserved_units !== 1 ||
    reservationBefore.verified_units !== 1
  ) {
    return {
      ...report,
      ok: false,
      error:
        "Original reservation shape mismatch (expected sites/daily, reserved=1, verified=1).",
    };
  }
  if (usageBefore.units_consumed !== TARGET.adjustmentUnitsConsumed) {
    return {
      ...report,
      ok: false,
      error: "Original usage event shape mismatch (expected units_consumed=1).",
    };
  }

  const existingAdjustment = getRow(
    db,
    "SELECT id FROM mangools_usage_events WHERE id = ?",
    [TARGET.adjustmentId],
  );
  if (existingAdjustment) {
    report.adjustmentAlreadyPresent = true;
    notes.push("Adjustment already present; idempotent no-op.");
  } else if (apply) {
    db.prepare(
      `INSERT INTO mangools_usage_events
        (id, organization_id, account_hash, project_id, reservation_id,
         operation_type, pool_name, charge_source, cache_hit,
         units_consumed, status, summary, day_key, month_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'reconciled', ?, ?, ?, ?)`,
    ).run(
      TARGET.adjustmentId,
      TARGET.organizationId,
      usageBefore.account_hash,
      TARGET.projectId,
      TARGET.originalReservationId,
      TARGET.adjustmentOperationType,
      TARGET.poolName,
      TARGET.chargeSource,
      TARGET.adjustmentUnitsConsumed,
      buildAdjustmentSummary(reservationBefore, usageBefore),
      nowIso.slice(0, 10),
      nowIso.slice(0, 7),
      nowIso,
    );
    report.adjustmentApplied = true;
    report.wroteRows = 1;
    notes.push("Adjustment usage event inserted (idempotent by fixed id).");
  } else {
    notes.push("Dry-run: no rows written.");
  }

  const reservationAfter = getRow(
    db,
    "SELECT id, organization_id, project_id, account_hash, operation_type, pool_name, charge_source, reserved_units, verified_units, status FROM mangools_quota_reservations WHERE id = ?",
    [TARGET.originalReservationId],
  );
  const usageAfter = getRow(
    db,
    "SELECT id, organization_id, project_id, account_hash, reservation_id, operation_type, pool_name, charge_source, units_consumed, status, summary FROM mangools_usage_events WHERE id = ?",
    [TARGET.originalUsageId],
  );
  report.originalRowsUnmodified =
    snapshotRow(reservationAfter) === reservationSnapshot &&
    snapshotRow(usageAfter) === usageSnapshot;
  if (!report.originalRowsUnmodified) {
    return {
      ...report,
      ok: false,
      error: "Original rows drifted; refusing to report success.",
    };
  }

  return { ...report, ok: true, error: null };
}

function main() {
  const args = parseArgs(process.argv);
  if (!args.db) {
    console.error(
      "[reconcile-historical] Refusing to run without an explicit --db <sqlite-path>. " +
        "The active .wrangler D1 database is NEVER touched by default. Copy the database first, " +
        "then run: node scripts/reconcile-mangools-historical.mjs --apply --db <copy-path>",
    );
    process.exit(1);
  }
  if (args.apply && args.dryRun) {
    console.error(
      "[reconcile-historical] --apply and --dry-run are mutually exclusive.",
    );
    process.exit(1);
  }

  const resolvedDbPath = path.resolve(process.cwd(), args.db);
  if (resolvedDbPath.includes(ACTIVE_D1_STATE_MARKER) && !args.allowActiveDb) {
    console.error(
      "[reconcile-historical] Refusing the active local .wrangler D1 state " +
        `(${resolvedDbPath}). Pass --allow-active-db only for a verified, backed-up copy.`,
    );
    process.exit(1);
  }
  if (!fs.existsSync(resolvedDbPath)) {
    console.error(
      `[reconcile-historical] Database not found: ${resolvedDbPath}`,
    );
    process.exit(1);
  }

  const db = new DatabaseSync(resolvedDbPath, {
    readOnly: !args.apply,
    open: true,
  });
  try {
    const result = runReconciliation(db, args.apply, new Date().toISOString());
    console.log(
      JSON.stringify(
        { mode: args.apply ? "apply" : "dry-run", db: resolvedDbPath, result },
        null,
        2,
      ),
    );
    process.exit(result.ok ? 0 : 2);
  } finally {
    db.close();
  }
}

try {
  main();
} catch (err) {
  console.error(
    `[reconcile-historical] ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
