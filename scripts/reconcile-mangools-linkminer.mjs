#!/usr/bin/env node
// Historical LinkMiner (`backlink_rows`) quota reconciliation (Nov 25, 2026).
//
// The audited LinkMiner batch reservation was accounted as a worst-case
// 500 row units (reservation reserved=500 and a linked usage event of
// units_consumed=500, both status `uncertain`), but the live links/daily
// quota snapshot observed 2000 -> 1728, i.e. 272 units consumed for 136 raw
// returned rows x 2x trial row multiplier. This CLI resolves the reservation
// `uncertain -> reconciled` with verified_units = 272 (releasing the unused
// 228 units) and corrects the linked usage event to 272/reconciled IN PLACE
// (no double counting 500 + 272), preserving reserved_units, limits_before_json,
// limits_after_json, day_key, month_key and created_at and appending an audit
// note. Re-running is a no-op (alreadyReconciled, wroteRows = 0).
//
// The canonical in-repo implementation of this reconciliation lives in
// src/server/lib/mangools/reconcileLinkMinerHistorical.ts (covered by Vitest
// on a disposable SQLite DB); this CLI mirrors the same invariants so it can
// run standalone against an explicit database copy.
//
// Usage:
//   node scripts/reconcile-mangools-linkminer.mjs --db <sqlite-path>              (dry-run, read-only)
//   node scripts/reconcile-mangools-linkminer.mjs --dry-run --db <sqlite-path>
//   node scripts/reconcile-mangools-linkminer.mjs --apply --db <sqlite-copy>      (explicit write)
//
// The active .wrangler D1 state directory is NEVER touched (refused without --allow-active-db).
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const TARGET = {
  organizationId: "delegated-local-admin",
  projectId: "367587e1-0c77-4d58-a2f8-7d7a171adfcb",
  originalReservationId: "1225fbe2-e4a1-4563-a2dd-b7a1b3771503",
  originalUsageId: "9b54e45c-e3e7-4a32-9852-5a87905f63bf",
  poolName: "links",
  chargeSource: "daily",
  originalReservedUnits: 500,
  verifiedUnitsConsumed: 272,
  releasedUnusedUnits: 228,
  rawReturnedRows: 136,
  accountRowMultiplier: 2,
  observedBeforeRemaining: 2000,
  observedBeforeResetInSeconds: null,
  observedAfterRemaining: 1728,
  observedAfterResetInSeconds: 447399,
  dayKey: "2026-11-25",
  monthKey: "2026-11",
};

const ACTIVE_D1_STATE_MARKER = `.wrangler${path.sep}state`;

const RESERVATION_SELECT =
  "SELECT id, organization_id, project_id, account_hash, operation_type, pool_name, charge_source, reserved_units, verified_units, status, request_fingerprint, limits_before_json, limits_after_json, error_message, day_key, month_key, created_at FROM mangools_quota_reservations WHERE id = ?";
const USAGE_SELECT =
  "SELECT id, organization_id, project_id, account_hash, reservation_id, operation_type, pool_name, charge_source, units_consumed, status, summary, day_key, month_key, created_at FROM mangools_usage_events WHERE id = ?";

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

function buildAuditNote(nowIso) {
  return (
    `LinkMiner historical reconciliation ${nowIso}: verified ` +
    `${TARGET.verifiedUnitsConsumed} units consumed = ` +
    `${TARGET.rawReturnedRows} raw returned rows x ` +
    `${TARGET.accountRowMultiplier}x trial row multiplier (live links pool ` +
    `snapshot observed ${TARGET.observedBeforeRemaining} -> ` +
    `${TARGET.observedAfterRemaining}, resetSeconds null -> ` +
    `${TARGET.observedAfterResetInSeconds}); released ` +
    `${TARGET.releasedUnusedUnits} unused of ` +
    `${TARGET.originalReservedUnits} reserved units; status resolved ` +
    `uncertain -> reconciled.`
  );
}

function appendAudit(existing, audit) {
  return existing && existing.length > 0 ? `${existing} | ${audit}` : audit;
}

function verifySharedShape(reservation, usage) {
  if (
    reservation.organization_id !== TARGET.organizationId ||
    usage.organization_id !== TARGET.organizationId
  ) {
    return "Original rows organization mismatch; refusing to reconcile.";
  }
  if (
    reservation.project_id !== TARGET.projectId ||
    usage.project_id !== TARGET.projectId
  ) {
    return "Original rows project mismatch; refusing to reconcile.";
  }
  if (
    reservation.pool_name !== TARGET.poolName ||
    usage.pool_name !== TARGET.poolName
  ) {
    return "Original rows pool mismatch (expected links); refusing to reconcile.";
  }
  if (
    reservation.charge_source !== TARGET.chargeSource ||
    usage.charge_source !== TARGET.chargeSource
  ) {
    return "Original rows charge source mismatch (expected daily); refusing to reconcile.";
  }
  if (
    reservation.day_key !== TARGET.dayKey ||
    usage.day_key !== TARGET.dayKey
  ) {
    return "Original rows day_key mismatch (expected 2026-11-25); refusing to reconcile.";
  }
  if (
    reservation.month_key !== TARGET.monthKey ||
    usage.month_key !== TARGET.monthKey
  ) {
    return "Original rows month_key mismatch (expected 2026-11); refusing to reconcile.";
  }
  if (usage.reservation_id !== TARGET.originalReservationId) {
    return "Usage event is not linked to the audited reservation; refusing to reconcile.";
  }
  return null;
}

function isUncertainPreState(reservation, usage) {
  return (
    reservation.status === "uncertain" &&
    usage.status === "uncertain" &&
    reservation.reserved_units === TARGET.originalReservedUnits &&
    (reservation.verified_units === null ||
      reservation.verified_units === TARGET.originalReservedUnits) &&
    usage.units_consumed === TARGET.originalReservedUnits
  );
}

function isAuditedEndState(reservation, usage) {
  return (
    reservation.status === "reconciled" &&
    usage.status === "reconciled" &&
    reservation.verified_units === TARGET.verifiedUnitsConsumed &&
    usage.units_consumed === TARGET.verifiedUnitsConsumed
  );
}

function verifyEndState(
  before,
  usageBefore,
  reservationAfter,
  usageAfter,
  audit,
) {
  if (!reservationAfter || !usageAfter) {
    return "Original rows disappeared during reconciliation; rolled back.";
  }
  if (reservationAfter.status !== "reconciled") {
    return "Reservation was not moved to reconciled; rolled back.";
  }
  if (reservationAfter.verified_units !== TARGET.verifiedUnitsConsumed) {
    return "Reservation verified_units was not corrected to 272; rolled back.";
  }
  if (reservationAfter.reserved_units !== TARGET.originalReservedUnits) {
    return "Reservation reserved_units drifted during reconciliation; rolled back.";
  }
  if (
    reservationAfter.limits_before_json !== before.limits_before_json ||
    reservationAfter.limits_after_json !== before.limits_after_json
  ) {
    return "Reservation limits_before_json/limits_after_json drifted during reconciliation; rolled back.";
  }
  if (
    reservationAfter.day_key !== before.day_key ||
    reservationAfter.month_key !== before.month_key ||
    reservationAfter.created_at !== before.created_at ||
    usageAfter.day_key !== usageBefore.day_key ||
    usageAfter.month_key !== usageBefore.month_key ||
    usageAfter.created_at !== usageBefore.created_at
  ) {
    return "Historical day_key/month_key/created_at drifted during reconciliation; rolled back.";
  }
  if (
    usageAfter.units_consumed !== TARGET.verifiedUnitsConsumed ||
    usageAfter.status !== "reconciled"
  ) {
    return "Usage event was not corrected to 272/reconciled; rolled back.";
  }
  const reservationError = reservationAfter.error_message ?? "";
  if (
    !reservationError.includes(audit) ||
    (before.error_message !== null &&
      !reservationError.includes(before.error_message))
  ) {
    return "Reservation audit note is missing or dropped the original reason; rolled back.";
  }
  const usageSummary = usageAfter.summary ?? "";
  if (
    !usageSummary.includes(audit) ||
    !usageSummary.includes(usageBefore.summary)
  ) {
    return "Usage event audit note is missing or dropped the original summary; rolled back.";
  }
  return null;
}

function runReconciliation(db, apply, nowIso) {
  const notes = [];
  const report = {
    dryRun: !apply,
    originalReservationFound: false,
    originalUsageEventFound: false,
    alreadyReconciled: false,
    reconciliationApplied: false,
    wroteRows: 0,
    releasedUnusedUnits: null,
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

  const reservation = getRow(db, RESERVATION_SELECT, [
    TARGET.originalReservationId,
  ]);
  const usage = getRow(db, USAGE_SELECT, [TARGET.originalUsageId]);

  report.originalReservationFound = Boolean(reservation);
  report.originalUsageEventFound = Boolean(usage);
  if (!reservation || !usage) {
    return {
      ...report,
      ok: false,
      error:
        "Original reservation and/or usage event rows not found; refusing to reconcile.",
    };
  }

  const sharedShapeError = verifySharedShape(reservation, usage);
  if (sharedShapeError) {
    return { ...report, ok: false, error: sharedShapeError };
  }

  if (isAuditedEndState(reservation, usage)) {
    report.alreadyReconciled = true;
    report.releasedUnusedUnits = TARGET.releasedUnusedUnits;
    notes.push(
      "Both rows already sit at the audited reconciled end-state (272 units); idempotent no-op.",
    );
    return { ...report, ok: true, error: null };
  }

  if (!isUncertainPreState(reservation, usage)) {
    return {
      ...report,
      ok: false,
      error:
        "Original rows do not match the audited pre-state (uncertain, reserved=500, usage=500) nor the audited reconciled end-state (272/272); refusing to reconcile.",
    };
  }

  report.releasedUnusedUnits = TARGET.releasedUnusedUnits;

  if (!apply) {
    notes.push(
      `Dry-run: shapes verified (reserved 500, consumed 500 -> verified 272, ${TARGET.releasedUnusedUnits} units would be released); NO rows written.`,
    );
    return { ...report, ok: true, error: null };
  }

  const audit = buildAuditNote(nowIso);

  db.exec("BEGIN IMMEDIATE");
  try {
    const reservationUpdate = db
      .prepare(
        "UPDATE mangools_quota_reservations SET status = 'reconciled', verified_units = ?, error_message = ?, updated_at = ? WHERE id = ? AND status = 'uncertain' AND reserved_units = ?",
      )
      .run(
        TARGET.verifiedUnitsConsumed,
        appendAudit(reservation.error_message, audit),
        nowIso,
        TARGET.originalReservationId,
        TARGET.originalReservedUnits,
      );
    if (reservationUpdate.changes !== 1) {
      throw new Error("Reservation pre-state changed mid-transaction.");
    }

    const usageUpdate = db
      .prepare(
        "UPDATE mangools_usage_events SET units_consumed = ?, status = 'reconciled', summary = ? WHERE id = ? AND status = 'uncertain' AND units_consumed = ?",
      )
      .run(
        TARGET.verifiedUnitsConsumed,
        appendAudit(usage.summary, audit),
        TARGET.originalUsageId,
        TARGET.originalReservedUnits,
      );
    if (usageUpdate.changes !== 1) {
      throw new Error("Usage event pre-state changed mid-transaction.");
    }

    const reservationAfter = getRow(db, RESERVATION_SELECT, [
      TARGET.originalReservationId,
    ]);
    const usageAfter = getRow(db, USAGE_SELECT, [TARGET.originalUsageId]);
    const endStateError = verifyEndState(
      reservation,
      usage,
      reservationAfter,
      usageAfter,
      audit,
    );
    if (endStateError) {
      throw new Error(endStateError);
    }

    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Transaction already rolled back/aborted; nothing else to undo.
    }
    return {
      ...report,
      ok: false,
      error: `LinkMiner reconciliation transaction rolled back: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }

  report.reconciliationApplied = true;
  report.wroteRows = 2;
  notes.push(
    `Reservation resolved uncertain -> reconciled with verified_units=${TARGET.verifiedUnitsConsumed} (released ${TARGET.releasedUnusedUnits} unused of ${TARGET.originalReservedUnits} reserved units).`,
  );
  notes.push(
    `Linked usage event corrected ${TARGET.originalReservedUnits} -> ${TARGET.verifiedUnitsConsumed} and resolved uncertain -> reconciled (single audited in-place update; no double counting).`,
  );

  return { ...report, ok: true, error: null };
}

function main() {
  const args = parseArgs(process.argv);
  if (!args.db) {
    console.error(
      "[reconcile-linkminer] Refusing to run without an explicit --db <sqlite-path>. " +
        "The active .wrangler D1 database is NEVER touched by default. Copy the database first, " +
        "then run: node scripts/reconcile-mangools-linkminer.mjs --apply --db <copy-path>",
    );
    process.exit(1);
  }
  if (args.apply && args.dryRun) {
    console.error(
      "[reconcile-linkminer] --apply and --dry-run are mutually exclusive.",
    );
    process.exit(1);
  }

  const resolvedDbPath = path.resolve(process.cwd(), args.db);
  if (resolvedDbPath.includes(ACTIVE_D1_STATE_MARKER) && !args.allowActiveDb) {
    console.error(
      "[reconcile-linkminer] Refusing the active local .wrangler D1 state " +
        `(${resolvedDbPath}). Pass --allow-active-db only for a verified, backed-up copy.`,
    );
    process.exit(1);
  }
  if (!fs.existsSync(resolvedDbPath)) {
    console.error(
      `[reconcile-linkminer] Database not found: ${resolvedDbPath}`,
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
    `[reconcile-linkminer] ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
}
