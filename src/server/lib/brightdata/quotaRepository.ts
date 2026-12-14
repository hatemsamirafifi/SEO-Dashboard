/* eslint-disable eslint/max-lines */
import { and, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type * as defaultDbModule from "@/db";
import type * as kgrSqliteTables from "@/db/kgr.schema";
import type {
  BrightDataAccountAndOrgSpend,
  BrightDataOperationType,
  BrightDataQuotaReservation,
  BrightDataSpendBucket,
  BrightDataTelemetrySnapshot,
  BrightDataUsageEvent,
} from "./types";

type DbLike = typeof defaultDbModule.db;
type KgrTableSet = {
  kgrBrightdataAccountRateSlots: typeof kgrSqliteTables.kgrBrightdataAccountRateSlots;
  kgrBrightdataConfirmationTokens: typeof kgrSqliteTables.kgrBrightdataConfirmationTokens;
  kgrBrightdataQuotaReservations: typeof kgrSqliteTables.kgrBrightdataQuotaReservations;
  kgrBrightdataUsageEvents: typeof kgrSqliteTables.kgrBrightdataUsageEvents;
};

let overrideDbForTests: DbLike | null = null;
let cachedTables: KgrTableSet | null = null;

export function setBrightDataQuotaDbForTests(testDb: DbLike | null): void {
  overrideDbForTests = testDb;
  if (!testDb) cachedTables = null;
}

function getTables(): KgrTableSet {
  if (!cachedTables) {
    throw new Error("Bright Data schema tables accessed before getActiveDb()");
  }
  return cachedTables;
}

async function getActiveDb(): Promise<DbLike | null> {
  if (overrideDbForTests) {
    if (!cachedTables) {
      cachedTables = await import("@/db/kgr.schema");
    }
    return overrideDbForTests;
  }
  if (process.env.VITEST) return null;
  try {
    const dbMod = await import("@/db");
    if (!dbMod.db) return null;
    if (!cachedTables) {
      const schemaMod = await import("@/db/schema");
      cachedTables = {
        kgrBrightdataAccountRateSlots: schemaMod.kgrBrightdataAccountRateSlots,
        kgrBrightdataConfirmationTokens:
          schemaMod.kgrBrightdataConfirmationTokens,
        kgrBrightdataQuotaReservations:
          schemaMod.kgrBrightdataQuotaReservations,
        kgrBrightdataUsageEvents: schemaMod.kgrBrightdataUsageEvents,
      };
    }
    return dbMod.db;
  } catch {
    return null;
  }
}

const memReservations = new Map<string, BrightDataQuotaReservation>();
const memUsageEvents: BrightDataUsageEvent[] = [];
const memTokens = new Map<
  string,
  {
    token: string;
    organizationId: string;
    projectId: string;
    accountHash: string;
    operationType: BrightDataOperationType;
    requestHash: string;
    estimatedCost: number;
    expiresAt: string;
    usedAt: string | null;
  }
>();
const memRateSlots = new Map<string, number>();

export function resetBrightDataMemoryStoreForTests(): void {
  memReservations.clear();
  memUsageEvents.length = 0;
  memTokens.clear();
  memRateSlots.clear();
}

export function getBrightDataDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getBrightDataMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function emptyBucket(): BrightDataSpendBucket {
  return {
    dailySpent: 0,
    dailyReserved: 0,
    dailyUncertain: 0,
    dailyOutboundAttempts: 0,
    monthlySpent: 0,
    monthlyReserved: 0,
    monthlyUncertain: 0,
  };
}

function emptyTelemetry(): BrightDataTelemetrySnapshot {
  return {
    attemptedRequests: 0,
    validatedRequests: 0,
    upstreamRequests: 0,
    billableRequests: 0,
    successfulDeliveries: 0,
    logicalLookups: 0,
    cacheHits: 0,
    avoidedRequests: 0,
    observedUnits: 0,
    reservedUnits: 0,
    uncertainUnits: 0,
  };
}

function emptySpend(): BrightDataAccountAndOrgSpend {
  return {
    account: emptyBucket(),
    organization: emptyBucket(),
    telemetry: emptyTelemetry(),
  };
}

function accumulateBucket(
  bucket: BrightDataSpendBucket,
  row: Pick<
    BrightDataQuotaReservation,
    | "status"
    | "reservedUnits"
    | "verifiedUnits"
    | "outboundAttempts"
    | "dayKey"
    | "monthKey"
  >,
  dayKey: string,
  monthKey: string,
): void {
  if (row.monthKey !== monthKey) return;
  const units =
    row.status === "reserved"
      ? row.reservedUnits
      : (row.verifiedUnits ?? row.reservedUnits);

  if (row.dayKey === dayKey) {
    bucket.dailyOutboundAttempts += row.outboundAttempts;
  }

  if (row.status === "committed" || row.status === "reconciled") {
    bucket.monthlySpent += units;
    if (row.dayKey === dayKey) bucket.dailySpent += units;
  } else if (row.status === "reserved") {
    bucket.monthlyReserved += units;
    if (row.dayKey === dayKey) bucket.dailyReserved += units;
  } else if (row.status === "uncertain") {
    bucket.monthlyUncertain += units;
    if (row.dayKey === dayKey) bucket.dailyUncertain += units;
  }
}

export async function getBrightDataSpendFromStore(input: {
  organizationId: string;
  accountHash: string;
  now?: Date;
}): Promise<BrightDataAccountAndOrgSpend> {
  const dayKey = getBrightDataDayKey(input.now);
  const monthKey = getBrightDataMonthKey(input.now);
  const out = emptySpend();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    for (const r of memReservations.values()) {
      if (r.monthKey !== monthKey) continue;
      if (r.accountHash === input.accountHash) {
        accumulateBucket(out.account, r, dayKey, monthKey);
      }
      if (r.organizationId === input.organizationId) {
        accumulateBucket(out.organization, r, dayKey, monthKey);
      }
    }
    for (const ev of memUsageEvents) {
      if (
        ev.monthKey !== monthKey ||
        ev.organizationId !== input.organizationId
      ) {
        continue;
      }
      out.telemetry.attemptedRequests += ev.attemptedRequests;
      out.telemetry.validatedRequests += ev.validatedRequests;
      out.telemetry.upstreamRequests += ev.upstreamRequests;
      out.telemetry.billableRequests += ev.billableRequests;
      out.telemetry.successfulDeliveries += ev.successfulDeliveries;
      out.telemetry.logicalLookups += ev.logicalLookups;
      out.telemetry.cacheHits += ev.cacheHit ? 1 : 0;
      out.telemetry.avoidedRequests += ev.avoidedRequests;
      out.telemetry.observedUnits += ev.observedUnits;
      out.telemetry.reservedUnits += ev.reservedUnits;
      out.telemetry.uncertainUnits += ev.uncertainUnits;
    }
    return out;
  }

  const { kgrBrightdataQuotaReservations, kgrBrightdataUsageEvents } =
    getTables();
  const resRows = await activeDb
    .select()
    .from(kgrBrightdataQuotaReservations)
    .where(eq(kgrBrightdataQuotaReservations.monthKey, monthKey));

  for (const r of resRows) {
    const mapped: BrightDataQuotaReservation = {
      ...r,
      operationType: r.operationType as BrightDataOperationType,
      status: r.status as BrightDataQuotaReservation["status"],
    };
    if (r.accountHash === input.accountHash) {
      accumulateBucket(out.account, mapped, dayKey, monthKey);
    }
    if (r.organizationId === input.organizationId) {
      accumulateBucket(out.organization, mapped, dayKey, monthKey);
    }
  }

  const evRows = await activeDb
    .select()
    .from(kgrBrightdataUsageEvents)
    .where(
      and(
        eq(kgrBrightdataUsageEvents.organizationId, input.organizationId),
        eq(kgrBrightdataUsageEvents.monthKey, monthKey),
      ),
    );

  for (const ev of evRows) {
    out.telemetry.attemptedRequests += ev.attemptedRequests;
    out.telemetry.validatedRequests += ev.validatedRequests;
    out.telemetry.upstreamRequests += ev.upstreamRequests;
    out.telemetry.billableRequests += ev.billableRequests;
    out.telemetry.successfulDeliveries += ev.successfulDeliveries;
    out.telemetry.logicalLookups += ev.logicalLookups;
    out.telemetry.cacheHits += ev.cacheHit ? 1 : 0;
    out.telemetry.avoidedRequests += ev.avoidedRequests;
    out.telemetry.observedUnits += ev.observedUnits;
    out.telemetry.reservedUnits += ev.reservedUnits;
    out.telemetry.uncertainUnits += ev.uncertainUnits;
  }

  return out;
}

function reserveBrightDataReservationMemory(input: {
  row: BrightDataQuotaReservation;
  dailyLimit: number;
  monthlyLimit: number;
  maxOutboundAttemptsPerDay: number;
  nowIso: string;
}):
  | { ok: true }
  | { ok: false; reason: "BUDGET_EXHAUSTED" | "BILLING_UNCERTAIN" } {
  const { row, dailyLimit, monthlyLimit, maxOutboundAttemptsPerDay, nowIso } =
    input;
  let dailyInUse = 0;
  let monthlyInUse = 0;
  let dailyAttempts = 0;
  let hasUncertain = false;

  for (const r of memReservations.values()) {
    if (r.status === "reserved" && r.expiresAt <= nowIso) {
      r.status = "uncertain";
      r.verifiedUnits = r.reservedUnits;
      r.errorMessage = "Reservation lease expired across worker boundary";
    }
    if (r.accountHash !== row.accountHash) continue;
    if (r.status === "uncertain") hasUncertain = true;
    if (r.dayKey === row.dayKey) dailyAttempts += r.outboundAttempts;
    if (r.monthKey !== row.monthKey) continue;
    if (
      r.status !== "reserved" &&
      r.status !== "committed" &&
      r.status !== "uncertain" &&
      r.status !== "reconciled"
    ) {
      continue;
    }
    const units =
      r.status === "reserved"
        ? r.reservedUnits
        : (r.verifiedUnits ?? r.reservedUnits);
    monthlyInUse += units;
    if (r.dayKey === row.dayKey) dailyInUse += units;
  }

  if (hasUncertain) return { ok: false, reason: "BILLING_UNCERTAIN" };
  if (
    dailyAttempts + row.outboundAttempts > maxOutboundAttemptsPerDay ||
    dailyInUse + row.reservedUnits > dailyLimit ||
    monthlyInUse + row.reservedUnits > monthlyLimit
  ) {
    return { ok: false, reason: "BUDGET_EXHAUSTED" };
  }
  memReservations.set(row.id, { ...row });
  return { ok: true };
}

export async function reserveBrightDataReservationAtomic(input: {
  row: BrightDataQuotaReservation;
  dailyLimit: number;
  monthlyLimit: number;
  maxOutboundAttemptsPerDay: number;
}): Promise<
  { ok: true } | { ok: false; reason: "BUDGET_EXHAUSTED" | "BILLING_UNCERTAIN" }
> {
  const { row, dailyLimit, monthlyLimit, maxOutboundAttemptsPerDay } = input;
  const nowIso = new Date().toISOString();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    return reserveBrightDataReservationMemory({
      row,
      dailyLimit,
      monthlyLimit,
      maxOutboundAttemptsPerDay,
      nowIso,
    });
  }

  const { kgrBrightdataQuotaReservations } = getTables();
  await activeDb
    .update(kgrBrightdataQuotaReservations)
    .set({
      status: "uncertain",
      verifiedUnits: sql`COALESCE(${kgrBrightdataQuotaReservations.verifiedUnits}, ${kgrBrightdataQuotaReservations.reservedUnits})`,
      errorMessage: "Reservation lease expired across worker boundary",
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(kgrBrightdataQuotaReservations.status, "reserved"),
        lte(kgrBrightdataQuotaReservations.expiresAt, nowIso),
      ),
    );

  // Fail closed when any uncertain charge exists on this account.
  const uncertainRows = await activeDb
    .select({ id: kgrBrightdataQuotaReservations.id })
    .from(kgrBrightdataQuotaReservations)
    .where(
      and(
        eq(kgrBrightdataQuotaReservations.accountHash, row.accountHash),
        eq(kgrBrightdataQuotaReservations.status, "uncertain"),
      ),
    )
    .limit(1);

  if (uncertainRows.length > 0) {
    return { ok: false, reason: "BILLING_UNCERTAIN" };
  }

  if (typeof (activeDb as unknown as { all?: unknown }).all === "function") {
    const inserted = await (
      activeDb as unknown as {
        all: (query: ReturnType<typeof sql>) => Promise<unknown[]>;
      }
    ).all(sql`
      INSERT INTO kgr_brightdata_quota_reservations (
        id, organization_id, account_hash, project_id, operation_type,
        reserved_units, verified_units, outbound_attempts, status,
        request_fingerprint, confirmation_token, cache_key, error_message,
        day_key, month_key, expires_at, created_at, updated_at
      )
      SELECT
        ${row.id}, ${row.organizationId}, ${row.accountHash}, ${row.projectId}, ${row.operationType},
        ${row.reservedUnits}, ${row.verifiedUnits ?? null}, ${row.outboundAttempts}, ${row.status},
        ${row.requestFingerprint}, ${row.confirmationToken ?? null}, ${row.cacheKey ?? null}, ${row.errorMessage ?? null},
        ${row.dayKey}, ${row.monthKey}, ${row.expiresAt}, ${row.createdAt}, ${row.updatedAt ?? row.createdAt}
      WHERE (
        SELECT COUNT(*) FROM kgr_brightdata_quota_reservations
        WHERE account_hash = ${row.accountHash} AND status = 'uncertain'
      ) = 0
      AND (
        SELECT COALESCE(SUM(outbound_attempts), 0) FROM kgr_brightdata_quota_reservations
        WHERE account_hash = ${row.accountHash} AND day_key = ${row.dayKey}
      ) + ${row.outboundAttempts} <= ${maxOutboundAttemptsPerDay}
      AND (
        SELECT COALESCE(SUM(
          CASE WHEN status = 'reserved' THEN reserved_units ELSE COALESCE(verified_units, reserved_units) END
        ), 0)
        FROM kgr_brightdata_quota_reservations
        WHERE account_hash = ${row.accountHash}
          AND month_key = ${row.monthKey}
          AND status IN ('reserved', 'committed', 'uncertain', 'reconciled')
      ) + ${row.reservedUnits} <= ${monthlyLimit}
      AND (
        SELECT COALESCE(SUM(
          CASE WHEN status = 'reserved' THEN reserved_units ELSE COALESCE(verified_units, reserved_units) END
        ), 0)
        FROM kgr_brightdata_quota_reservations
        WHERE account_hash = ${row.accountHash}
          AND day_key = ${row.dayKey}
          AND status IN ('reserved', 'committed', 'uncertain', 'reconciled')
      ) + ${row.reservedUnits} <= ${dailyLimit}
      RETURNING id
    `);
    return inserted.length > 0
      ? { ok: true }
      : { ok: false, reason: "BUDGET_EXHAUSTED" };
  }

  // Postgres transactional cap enforcement
  const rows = await activeDb
    .select()
    .from(kgrBrightdataQuotaReservations)
    .where(
      and(
        eq(kgrBrightdataQuotaReservations.accountHash, row.accountHash),
        eq(kgrBrightdataQuotaReservations.monthKey, row.monthKey),
      ),
    );
  let monthlyInUse = 0;
  let dailyInUse = 0;
  let dailyAttempts = 0;
  for (const r of rows) {
    if (r.dayKey === row.dayKey) dailyAttempts += r.outboundAttempts;
    if (
      r.status === "reserved" ||
      r.status === "committed" ||
      r.status === "uncertain" ||
      r.status === "reconciled"
    ) {
      const units =
        r.status === "reserved"
          ? r.reservedUnits
          : (r.verifiedUnits ?? r.reservedUnits);
      monthlyInUse += units;
      if (r.dayKey === row.dayKey) dailyInUse += units;
    }
  }
  if (
    dailyAttempts + row.outboundAttempts > maxOutboundAttemptsPerDay ||
    dailyInUse + row.reservedUnits > dailyLimit ||
    monthlyInUse + row.reservedUnits > monthlyLimit
  ) {
    return { ok: false, reason: "BUDGET_EXHAUSTED" };
  }

  await activeDb.insert(kgrBrightdataQuotaReservations).values({
    id: row.id,
    organizationId: row.organizationId,
    accountHash: row.accountHash,
    projectId: row.projectId,
    operationType: row.operationType,
    reservedUnits: row.reservedUnits,
    verifiedUnits: row.verifiedUnits ?? null,
    outboundAttempts: row.outboundAttempts,
    status: row.status,
    requestFingerprint: row.requestFingerprint,
    confirmationToken: row.confirmationToken ?? null,
    cacheKey: row.cacheKey ?? null,
    errorMessage: row.errorMessage ?? null,
    dayKey: row.dayKey,
    monthKey: row.monthKey,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? row.createdAt,
  });
  return { ok: true };
}

export async function updateBrightDataReservationRow(input: {
  id: string;
  status: BrightDataQuotaReservation["status"];
  verifiedUnits: number | null;
  errorMessage?: string | null;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const existing = memReservations.get(input.id);
    if (existing) {
      existing.status = input.status;
      existing.verifiedUnits = input.verifiedUnits;
      existing.errorMessage = input.errorMessage ?? null;
      existing.updatedAt = nowIso;
    }
    return;
  }
  const { kgrBrightdataQuotaReservations } = getTables();
  await activeDb
    .update(kgrBrightdataQuotaReservations)
    .set({
      status: input.status,
      verifiedUnits: input.verifiedUnits,
      errorMessage: input.errorMessage ?? null,
      updatedAt: nowIso,
    })
    .where(eq(kgrBrightdataQuotaReservations.id, input.id));
}

export async function insertBrightDataUsageEventRow(
  event: BrightDataUsageEvent,
): Promise<void> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    memUsageEvents.unshift({ ...event });
    return;
  }
  const { kgrBrightdataUsageEvents } = getTables();
  await activeDb.insert(kgrBrightdataUsageEvents).values(event);
}

export async function listBrightDataUsageEventsFromStore(
  organizationId: string,
  limit = 20,
): Promise<BrightDataUsageEvent[]> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    return memUsageEvents
      .filter((e) => e.organizationId === organizationId)
      .slice(0, limit);
  }
  const { kgrBrightdataUsageEvents } = getTables();
  const rows = await activeDb
    .select()
    .from(kgrBrightdataUsageEvents)
    .where(eq(kgrBrightdataUsageEvents.organizationId, organizationId))
    .orderBy(desc(kgrBrightdataUsageEvents.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    ...r,
    operationType: r.operationType as BrightDataOperationType,
    status: r.status as BrightDataUsageEvent["status"],
  }));
}

export async function listBrightDataUncertainReservationsFromStore(
  organizationId: string,
  limit = 20,
): Promise<BrightDataQuotaReservation[]> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    return Array.from(memReservations.values())
      .filter(
        (r) =>
          r.organizationId === organizationId &&
          inArrayStatus(r.status, ["uncertain", "reserved"]),
      )
      .slice(0, limit);
  }
  const { kgrBrightdataQuotaReservations } = getTables();
  const rows = await activeDb
    .select()
    .from(kgrBrightdataQuotaReservations)
    .where(
      and(
        eq(kgrBrightdataQuotaReservations.organizationId, organizationId),
        inArray(kgrBrightdataQuotaReservations.status, [
          "uncertain",
          "reserved",
        ]),
      ),
    )
    .orderBy(desc(kgrBrightdataQuotaReservations.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    ...r,
    operationType: r.operationType as BrightDataOperationType,
    status: r.status as BrightDataQuotaReservation["status"],
  }));
}

function inArrayStatus(
  status: BrightDataQuotaReservation["status"],
  allowed: BrightDataQuotaReservation["status"][],
): boolean {
  return allowed.includes(status);
}

export async function insertBrightDataConfirmationTokenRow(input: {
  token: string;
  organizationId: string;
  projectId: string;
  accountHash: string;
  operationType: BrightDataOperationType;
  requestHash: string;
  estimatedCost: number;
  expiresAt: string;
  createdAt: string;
}): Promise<void> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    memTokens.set(input.token, { ...input, usedAt: null });
    return;
  }
  const { kgrBrightdataConfirmationTokens } = getTables();
  await activeDb.insert(kgrBrightdataConfirmationTokens).values(input);
}

export async function consumeBrightDataConfirmationTokenRow(input: {
  token: string;
  organizationId: string;
  projectId: string;
  accountHash: string;
  operationType: BrightDataOperationType;
  requestHash: string;
  nowIso: string;
}): Promise<boolean> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const rec = memTokens.get(input.token);
    if (!rec) return false;
    if (
      rec.usedAt !== null ||
      rec.expiresAt <= input.nowIso ||
      rec.organizationId !== input.organizationId ||
      rec.projectId !== input.projectId ||
      rec.accountHash !== input.accountHash ||
      rec.operationType !== input.operationType ||
      rec.requestHash !== input.requestHash
    ) {
      return false;
    }
    rec.usedAt = input.nowIso;
    return true;
  }
  const { kgrBrightdataConfirmationTokens } = getTables();
  const updated = await activeDb
    .update(kgrBrightdataConfirmationTokens)
    .set({ usedAt: input.nowIso })
    .where(
      and(
        eq(kgrBrightdataConfirmationTokens.token, input.token),
        eq(
          kgrBrightdataConfirmationTokens.organizationId,
          input.organizationId,
        ),
        eq(kgrBrightdataConfirmationTokens.projectId, input.projectId),
        eq(kgrBrightdataConfirmationTokens.accountHash, input.accountHash),
        eq(kgrBrightdataConfirmationTokens.operationType, input.operationType),
        eq(kgrBrightdataConfirmationTokens.requestHash, input.requestHash),
        isNull(kgrBrightdataConfirmationTokens.usedAt),
      ),
    )
    .returning({
      token: kgrBrightdataConfirmationTokens.token,
      expiresAt: kgrBrightdataConfirmationTokens.expiresAt,
    });
  if (updated.length === 0) return false;
  return updated[0].expiresAt > input.nowIso;
}

export async function acquireBrightDataRateSlot(
  accountHash: string,
  endpoint: string,
  minSpacingMs: number,
): Promise<number> {
  const slotKey = `${accountHash}:${endpoint}`;
  const nowMs = Date.now();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    const prev = memRateSlots.get(slotKey) ?? 0;
    const allowedAt = Math.max(nowMs, prev);
    memRateSlots.set(slotKey, allowedAt + minSpacingMs);
    return Math.max(0, allowedAt - nowMs);
  }

  const { kgrBrightdataAccountRateSlots } = getTables();
  const existing = await activeDb
    .select()
    .from(kgrBrightdataAccountRateSlots)
    .where(eq(kgrBrightdataAccountRateSlots.slotKey, slotKey))
    .limit(1);

  const prevMs = existing[0] ? Date.parse(existing[0].freeAt) : 0;
  const allowedMs = Number.isFinite(prevMs) ? Math.max(nowMs, prevMs) : nowMs;
  const nextFreeIso = new Date(allowedMs + minSpacingMs).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  await activeDb
    .insert(kgrBrightdataAccountRateSlots)
    .values({
      slotKey,
      accountHash,
      endpoint,
      epoch: 1,
      windowStartedAt: nowIso,
      windowCount: 1,
      acquiredAt: nowIso,
      freeAt: nextFreeIso,
    })
    .onConflictDoUpdate({
      target: kgrBrightdataAccountRateSlots.slotKey,
      set: {
        windowCount: sql`${kgrBrightdataAccountRateSlots.windowCount} + 1`,
        acquiredAt: nowIso,
        freeAt: nextFreeIso,
      },
    });

  return Math.max(0, allowedMs - nowMs);
}
