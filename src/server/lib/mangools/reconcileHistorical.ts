/**
 * Historical Mangools SiteProfiler quota reconciliation adjustment.
 *
 * Nov 25, 2026 verified discrepancy on the delegated-local-admin organization:
 * a `/siteprofiler/overview` was accounted as 1 unit (reservation reserved=1,
 * verified=1 and a 1-unit usage event), but the live sites/daily quota snapshot
 * observed AFTER the change in billing policy showed the pool dropping
 * 5 -> 3 (a 2-unit deduction). The missing unit is recorded as a single,
 * idempotent, audited adjustment usage event that references both original
 * rows — the original reservation and usage event rows are preserved unmodified.
 *
 * This module never writes anything during dry-run and never touches the
 * active `.wrangler` D1 database: callers pass an explicit DatabaseSync handle
 * (typically a disposable SQLite copy of the production DB).
 */
import type { DatabaseSync } from "node:sqlite";

export const MANGOOLS_HISTORICAL_RECONCILIATION_TARGET = {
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
} as const;

export type HistoricalReconciliationReport = {
  dryRun: boolean;
  originalReservationFound: boolean;
  originalUsageEventFound: boolean;
  originalRowsUnmodified: boolean;
  adjustmentAlreadyPresent: boolean;
  adjustmentApplied: boolean;
  wroteRows: number;
  notes: string[];
};

export type HistoricalReconciliationResult = HistoricalReconciliationReport & {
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
};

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

function snapshotRow(row: Record<string, unknown> | null): string {
  return row ? JSON.stringify(row) : "null";
}

function buildAdjustmentSummary(
  originalReservation: OriginalReservationRow,
  originalUsageEvent: OriginalUsageEventRow,
): string {
  return `Historical reconciliation for a Nov ${
    MANGOOLS_HISTORICAL_RECONCILIATION_TARGET.observedEventDate
  } verified SiteProfiler billing discrepancy: original reservation ${
    originalReservation.id
  } (pool=${originalReservation.pool_name}, charge=${originalReservation.charge_source}, reserved=${originalReservation.reserved_units}, verified=${
    originalReservation.verified_units
  }) and original usage event ${originalUsageEvent.id} (units_consumed=${
    originalUsageEvent.units_consumed
  }) were preserved unmodified; live sites/daily snapshot observed ${
    MANGOOLS_HISTORICAL_RECONCILIATION_TARGET.observedBeforeRemaining
  } -> ${
    MANGOOLS_HISTORICAL_RECONCILIATION_TARGET.observedAfterRemaining
  }; this audited adjustment records the missing ${
    MANGOOLS_HISTORICAL_RECONCILIATION_TARGET.adjustmentUnitsConsumed
  } unit(s).`;
}

/**
 * Idempotent, auditable historical reconciliation. With `apply: false` the
 * function performs all verification WITHOUT writing anything. Original rows
 * are re-read and compared after the (optional) write to prove preservation.
 */
export function runMangoolsHistoricalReconciliation(input: {
  db: DatabaseSync;
  apply?: boolean;
  now?: Date;
}): HistoricalReconciliationResult {
  const apply = input.apply === true;
  const now = input.now ?? new Date();
  const target = MANGOOLS_HISTORICAL_RECONCILIATION_TARGET;
  const notes: string[] = [];

  const report: HistoricalReconciliationReport = {
    dryRun: !apply,
    originalReservationFound: false,
    originalUsageEventFound: false,
    originalRowsUnmodified: true,
    adjustmentAlreadyPresent: false,
    adjustmentApplied: false,
    wroteRows: 0,
    notes,
  };
  const fail = (error: string): HistoricalReconciliationResult => ({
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

  const originalReservationRaw = getRow(
    input.db,
    "SELECT id, organization_id, project_id, account_hash, operation_type, pool_name, charge_source, reserved_units, verified_units, status FROM mangools_quota_reservations WHERE id = ?",
    [target.originalReservationId],
  );
  const originalUsageRaw = getRow(
    input.db,
    "SELECT id, organization_id, project_id, account_hash, reservation_id, operation_type, pool_name, charge_source, units_consumed, status, summary FROM mangools_usage_events WHERE id = ?",
    [target.originalUsageId],
  );

  report.originalReservationFound = originalReservationRaw !== null;
  report.originalUsageEventFound = originalUsageRaw !== null;

  if (!originalReservationRaw || !originalUsageRaw) {
    return fail(
      "Original reservation and/or usage event rows not found; refusing to write an adjustment without the audited originals.",
    );
  }

  const originalReservation =
    originalReservationRaw as unknown as OriginalReservationRow;
  const originalUsageEvent =
    originalUsageRaw as unknown as OriginalUsageEventRow;

  const originalReservationSnapshot = snapshotRow(originalReservationRaw);
  const originalUsageSnapshot = snapshotRow(originalUsageRaw);

  if (
    originalReservation.organization_id !== target.organizationId ||
    originalReservation.project_id !== target.projectId
  ) {
    return fail(
      "Original reservation organization/project do not match the verified reconciliation target; refusing to adjust.",
    );
  }
  if (
    originalReservation.pool_name !== target.poolName ||
    originalReservation.charge_source !== target.chargeSource ||
    originalReservation.reserved_units !== 1 ||
    originalReservation.verified_units !== 1
  ) {
    return fail(
      "Original reservation does not match the verified discrepancy shape (sites/daily, reserved=1, verified=1); refusing to adjust.",
    );
  }
  if (originalUsageEvent.units_consumed !== target.adjustmentUnitsConsumed) {
    return fail(
      "Original usage event does not match the verified discrepancy shape (units_consumed=1); refusing to adjust.",
    );
  }

  const existingAdjustment = getRow(
    input.db,
    "SELECT id, units_consumed, operation_type FROM mangools_usage_events WHERE id = ?",
    [target.adjustmentId],
  );

  if (existingAdjustment) {
    report.adjustmentAlreadyPresent = true;
    notes.push("Adjustment already present; idempotent no-op.");
  } else if (apply) {
    input.db
      .prepare(
        `INSERT INTO mangools_usage_events
           (id, organization_id, account_hash, project_id, reservation_id,
            operation_type, pool_name, charge_source, cache_hit,
            units_consumed, status, summary, day_key, month_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'reconciled', ?, ?, ?, ?)`,
      )
      .run(
        target.adjustmentId,
        target.organizationId,
        originalUsageEvent.account_hash,
        target.projectId,
        target.originalReservationId,
        target.adjustmentOperationType,
        target.poolName,
        target.chargeSource,
        target.adjustmentUnitsConsumed,
        buildAdjustmentSummary(originalReservation, originalUsageEvent),
        now.toISOString().slice(0, 10),
        now.toISOString().slice(0, 7),
        now.toISOString(),
      );
    report.adjustmentApplied = true;
    report.wroteRows = 1;
    notes.push("Adjustment usage event inserted (idempotent by fixed id).");
  } else {
    notes.push("Dry-run: no rows written.");
  }

  // Prove the originals were preserved unmodified (before and after).
  const reservationAfter = getRow(
    input.db,
    "SELECT id, organization_id, project_id, account_hash, operation_type, pool_name, charge_source, reserved_units, verified_units, status FROM mangools_quota_reservations WHERE id = ?",
    [target.originalReservationId],
  );
  const usageAfter = getRow(
    input.db,
    "SELECT id, organization_id, project_id, account_hash, reservation_id, operation_type, pool_name, charge_source, units_consumed, status, summary FROM mangools_usage_events WHERE id = ?",
    [target.originalUsageId],
  );
  report.originalRowsUnmodified =
    snapshotRow(reservationAfter) === originalReservationSnapshot &&
    snapshotRow(usageAfter) === originalUsageSnapshot;

  if (!report.originalRowsUnmodified) {
    return fail(
      "Original rows drifted during reconciliation; refusing to report success.",
    );
  }

  return { ...report, ok: true, error: null };
}
