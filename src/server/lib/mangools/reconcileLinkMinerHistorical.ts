/**
 * Historical LinkMiner (`backlink_rows`) quota reconciliation.
 *
 * Nov 25, 2026 verified discrepancy on the delegated-local-admin organization:
 * the LinkMiner backlinks batch under the audited reservation was accounted as
 * a worst-case 500 row units (reservation reserved=500, status `uncertain`,
 * with a linked usage event of units_consumed=500, status `uncertain`), but
 * the live links/daily quota snapshot observed AFTER the upstream call showed
 * the pool dropping only 2000 -> 1728, i.e. 272 units consumed for 136 raw
 * returned rows x 2x trial row multiplier. The correct cost is therefore 272
 * units; the unused 228 reserved units are released by resolving the
 * reservation `uncertain -> reconciled` with verified_units = 272.
 *
 * Both original rows are updated IN PLACE inside one transaction (never
 * double counting 500 + 272) while preserving the historical accounting:
 * reserved_units, limits_before_json, limits_after_json, day_key, month_key,
 * and created_at stay untouched; the prior error reason/summary is kept with
 * an appended audit note. Re-running after a successful apply is a no-op
 * (alreadyReconciled, wroteRows = 0) detected from the audited end-state.
 *
 * This module never writes anything during dry-run and never touches the
 * active `.wrangler` D1 database: callers pass an explicit DatabaseSync handle
 * (typically a disposable SQLite copy of the production DB).
 */
import type { DatabaseSync } from "node:sqlite";

export const LINKMINER_HISTORICAL_RECONCILIATION_TARGET = {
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
} as const;

export type LinkMinerHistoricalReconciliationReport = {
  dryRun: boolean;
  originalReservationFound: boolean;
  originalUsageEventFound: boolean;
  /** Already at the audited reconciled end-state; apply is an idempotent no-op. */
  alreadyReconciled: boolean;
  /** This call actually performed the audited UPDATEs. */
  reconciliationApplied: boolean;
  wroteRows: number;
  /** 500 - 272, populated once the verified shapes (or end-state) are proven. */
  releasedUnusedUnits: number | null;
  notes: string[];
};

export type LinkMinerHistoricalReconciliationResult =
  LinkMinerHistoricalReconciliationReport & {
    ok: boolean;
    error: string | null;
  };

type OriginalReservationRow = {
  id: string;
  organization_id: string;
  project_id: string | null;
  account_hash: string;
  operation_type: string;
  pool_name: string;
  charge_source: string;
  reserved_units: number;
  verified_units: number | null;
  status: string;
  request_fingerprint: string;
  limits_before_json: string | null;
  limits_after_json: string | null;
  error_message: string | null;
  day_key: string;
  month_key: string;
  created_at: string;
};

type OriginalUsageEventRow = {
  id: string;
  organization_id: string;
  project_id: string | null;
  account_hash: string;
  reservation_id: string | null;
  operation_type: string;
  pool_name: string;
  charge_source: string;
  units_consumed: number;
  status: string;
  summary: string;
  day_key: string;
  month_key: string;
  created_at: string;
};

const RESERVATION_SELECT =
  "SELECT id, organization_id, project_id, account_hash, operation_type, pool_name, charge_source, reserved_units, verified_units, status, request_fingerprint, limits_before_json, limits_after_json, error_message, day_key, month_key, created_at FROM mangools_quota_reservations WHERE id = ?";
const USAGE_SELECT =
  "SELECT id, organization_id, project_id, account_hash, reservation_id, operation_type, pool_name, charge_source, units_consumed, status, summary, day_key, month_key, created_at FROM mangools_usage_events WHERE id = ?";

function getRow(
  db: DatabaseSync,
  sql: string,
  params: Array<string | number>,
): Record<string, unknown> | null {
  const row = db.prepare(sql).get(...params) as
    | Record<string, unknown>
    | undefined;
  return row ?? null;
}

function getAllRows(
  db: DatabaseSync,
  sql: string,
  params: Array<string | number> = [],
): Array<Record<string, unknown>> {
  return db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
}

function buildAuditNote(nowIso: string): string {
  const target = LINKMINER_HISTORICAL_RECONCILIATION_TARGET;
  return (
    `LinkMiner historical reconciliation ${nowIso}: verified ` +
    `${target.verifiedUnitsConsumed} units consumed = ` +
    `${target.rawReturnedRows} raw returned rows x ` +
    `${target.accountRowMultiplier}x trial row multiplier (live links pool ` +
    `snapshot observed ${target.observedBeforeRemaining} -> ` +
    `${target.observedAfterRemaining}, resetSeconds null -> ` +
    `${target.observedAfterResetInSeconds}); released ` +
    `${target.releasedUnusedUnits} unused of ` +
    `${target.originalReservedUnits} reserved units; status resolved ` +
    `uncertain -> reconciled.`
  );
}

function appendAudit(existing: string | null, audit: string): string {
  return existing && existing.length > 0 ? `${existing} | ${audit}` : audit;
}

/**
 * Cross-row guard checks shared by both pre-states (uncertain) and the
 * audited end-state (reconciled): identity scopes, pool/charge, historical
 * day/month keys, and the reservation linkage of the usage event.
 */
function verifySharedShape(
  reservation: OriginalReservationRow,
  usage: OriginalUsageEventRow,
  target: typeof LINKMINER_HISTORICAL_RECONCILIATION_TARGET,
): string | null {
  if (
    reservation.organization_id !== target.organizationId ||
    usage.organization_id !== target.organizationId
  ) {
    return "Original rows organization mismatch; refusing to reconcile.";
  }
  if (
    reservation.project_id !== target.projectId ||
    usage.project_id !== target.projectId
  ) {
    return "Original rows project mismatch; refusing to reconcile.";
  }
  if (
    reservation.pool_name !== target.poolName ||
    usage.pool_name !== target.poolName
  ) {
    return "Original rows pool mismatch (expected links); refusing to reconcile.";
  }
  if (
    reservation.charge_source !== target.chargeSource ||
    usage.charge_source !== target.chargeSource
  ) {
    return "Original rows charge source mismatch (expected daily); refusing to reconcile.";
  }
  if (
    reservation.day_key !== target.dayKey ||
    usage.day_key !== target.dayKey
  ) {
    return "Original rows day_key mismatch (expected 2026-11-25); refusing to reconcile.";
  }
  if (
    reservation.month_key !== target.monthKey ||
    usage.month_key !== target.monthKey
  ) {
    return "Original rows month_key mismatch (expected 2026-11); refusing to reconcile.";
  }
  if (usage.reservation_id !== target.originalReservationId) {
    return "Usage event is not linked to the audited reservation; refusing to reconcile.";
  }
  return null;
}

function isUncertainPreState(
  reservation: OriginalReservationRow,
  usage: OriginalUsageEventRow,
  target: typeof LINKMINER_HISTORICAL_RECONCILIATION_TARGET,
): boolean {
  return (
    reservation.status === "uncertain" &&
    usage.status === "uncertain" &&
    reservation.reserved_units === target.originalReservedUnits &&
    (reservation.verified_units === null ||
      reservation.verified_units === target.originalReservedUnits) &&
    usage.units_consumed === target.originalReservedUnits
  );
}

function isAuditedEndState(
  reservation: OriginalReservationRow,
  usage: OriginalUsageEventRow,
  target: typeof LINKMINER_HISTORICAL_RECONCILIATION_TARGET,
): boolean {
  return (
    reservation.status === "reconciled" &&
    usage.status === "reconciled" &&
    reservation.verified_units === target.verifiedUnitsConsumed &&
    usage.units_consumed === target.verifiedUnitsConsumed
  );
}

/**
 * Verify the end state produced inside the transaction before COMMIT.
 * Returns an error string when a protected historical field drifted,
 * otherwise null.
 */
function verifyEndState(params: {
  before: OriginalReservationRow;
  usageBefore: OriginalUsageEventRow;
  reservationAfter: OriginalReservationRow | null;
  usageAfter: OriginalUsageEventRow | null;
  target: typeof LINKMINER_HISTORICAL_RECONCILIATION_TARGET;
  audit: string;
}): string | null {
  const { before, usageBefore, reservationAfter, usageAfter, target, audit } =
    params;
  if (!reservationAfter || !usageAfter) {
    return "Original rows disappeared during reconciliation; rolled back.";
  }
  if (reservationAfter.status !== "reconciled") {
    return "Reservation was not moved to reconciled; rolled back.";
  }
  if (reservationAfter.verified_units !== target.verifiedUnitsConsumed) {
    return "Reservation verified_units was not corrected to 272; rolled back.";
  }
  if (reservationAfter.reserved_units !== target.originalReservedUnits) {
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
    usageAfter.units_consumed !== target.verifiedUnitsConsumed ||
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

/**
 * Idempotent, auditable historical reconciliation. With `apply: false` the
 * function performs ALL verification WITHOUT writing anything. With
 * `apply: true` both rows are corrected inside ONE transaction guarded by a
 * pre-commit end-state readback (rolled back on any drift), and re-running
 * after success is a no-op (`alreadyReconciled`, `wroteRows = 0`).
 */
export function runLinkMinerHistoricalReconciliation(input: {
  db: DatabaseSync;
  apply?: boolean;
  now?: Date;
}): LinkMinerHistoricalReconciliationResult {
  const apply = input.apply === true;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const target = LINKMINER_HISTORICAL_RECONCILIATION_TARGET;
  const notes: string[] = [];

  const report: LinkMinerHistoricalReconciliationReport = {
    dryRun: !apply,
    originalReservationFound: false,
    originalUsageEventFound: false,
    alreadyReconciled: false,
    reconciliationApplied: false,
    wroteRows: 0,
    releasedUnusedUnits: null,
    notes,
  };
  const fail = (error: string): LinkMinerHistoricalReconciliationResult => ({
    ...report,
    ok: false,
    error,
  });

  const tables = getAllRows(
    input.db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('mangools_quota_reservations','mangools_usage_events')",
  );
  if (tables.length !== 2) {
    return fail(
      "Mangools quota tables are missing from the target database; refusing to reconcile.",
    );
  }

  const reservationRaw = getRow(input.db, RESERVATION_SELECT, [
    target.originalReservationId,
  ]);
  const usageRaw = getRow(input.db, USAGE_SELECT, [target.originalUsageId]);

  report.originalReservationFound = reservationRaw !== null;
  report.originalUsageEventFound = usageRaw !== null;

  if (!reservationRaw || !usageRaw) {
    return fail(
      "Original reservation and/or usage event rows not found; refusing to reconcile without the audited originals.",
    );
  }

  const reservation = reservationRaw as unknown as OriginalReservationRow;
  const usage = usageRaw as unknown as OriginalUsageEventRow;

  const sharedShapeError = verifySharedShape(reservation, usage, target);
  if (sharedShapeError) {
    return fail(sharedShapeError);
  }

  if (isAuditedEndState(reservation, usage, target)) {
    report.alreadyReconciled = true;
    report.releasedUnusedUnits = target.releasedUnusedUnits;
    notes.push(
      "Both rows already sit at the audited reconciled end-state (272 units); idempotent no-op.",
    );
    return { ...report, ok: true, error: null };
  }

  if (!isUncertainPreState(reservation, usage, target)) {
    return fail(
      "Original rows do not match the audited pre-state (uncertain, reserved=500, usage=500) nor the audited reconciled end-state (272/272); refusing to reconcile.",
    );
  }

  report.releasedUnusedUnits = target.releasedUnusedUnits;

  if (!apply) {
    notes.push(
      `Dry-run: shapes verified (reserved 500, consumed 500 -> verified 272, ${target.releasedUnusedUnits} units would be released); NO rows written.`,
    );
    return { ...report, ok: true, error: null };
  }

  const audit = buildAuditNote(nowIso);

  input.db.exec("BEGIN IMMEDIATE");
  try {
    const reservationUpdate = input.db
      .prepare(
        // Guarded update: only rewrites the audited uncertain pre-state and
        // preserves reserved_units, limits_*_json, day_key, month_key and
        // created_at (they are simply not assigned).
        "UPDATE mangools_quota_reservations SET status = 'reconciled', verified_units = ?, error_message = ?, updated_at = ? WHERE id = ? AND status = 'uncertain' AND reserved_units = ?",
      )
      .run(
        target.verifiedUnitsConsumed,
        appendAudit(reservation.error_message, audit),
        nowIso,
        target.originalReservationId,
        target.originalReservedUnits,
      );
    if (reservationUpdate.changes !== 1) {
      throw new Error("Reservation pre-state changed mid-transaction.");
    }

    const usageUpdate = input.db
      .prepare(
        // Guarded update of the LINKED usage event: corrects the double-counted
        // 500 row units to the verified 272 without inserting any additional
        // spend-bearing row (no double counting 500 + 272).
        "UPDATE mangools_usage_events SET units_consumed = ?, status = 'reconciled', summary = ? WHERE id = ? AND status = 'uncertain' AND units_consumed = ?",
      )
      .run(
        target.verifiedUnitsConsumed,
        appendAudit(usage.summary, audit),
        target.originalUsageId,
        target.originalReservedUnits,
      );
    if (usageUpdate.changes !== 1) {
      throw new Error("Usage event pre-state changed mid-transaction.");
    }

    const reservationAfter = getRow(input.db, RESERVATION_SELECT, [
      target.originalReservationId,
    ]);
    const usageAfter = getRow(input.db, USAGE_SELECT, [target.originalUsageId]);
    const endStateError = verifyEndState({
      before: reservation,
      usageBefore: usage,
      reservationAfter:
        reservationAfter as unknown as OriginalReservationRow | null,
      usageAfter: usageAfter as unknown as OriginalUsageEventRow | null,
      target,
      audit,
    });
    if (endStateError) {
      throw new Error(endStateError);
    }

    input.db.exec("COMMIT");
  } catch (err) {
    try {
      input.db.exec("ROLLBACK");
    } catch {
      // Transaction already rolled back/aborted; nothing else to undo.
    }
    return fail(
      `LinkMiner reconciliation transaction rolled back: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  report.reconciliationApplied = true;
  report.wroteRows = 2;
  notes.push(
    `Reservation resolved uncertain -> reconciled with verified_units=${target.verifiedUnitsConsumed} (released ${target.releasedUnusedUnits} unused of ${target.originalReservedUnits} reserved units).`,
  );
  notes.push(
    `Linked usage event corrected ${target.originalReservedUnits} -> ${target.verifiedUnitsConsumed} and resolved uncertain -> reconciled (single audited in-place update; no double counting).`,
  );

  return { ...report, ok: true, error: null };
}
