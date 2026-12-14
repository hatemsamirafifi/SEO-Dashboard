/* eslint-disable eslint/max-lines */
import { and, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type * as defaultDbModule from "@/db";
import type * as serperSqliteTables from "@/db/serper.schema";
import type {
  SerperAccountAndOrgSpend,
  SerperOperationType,
  SerperQuotaReservation,
  SerperSpendBucket,
  SerperUsageEvent,
} from "./types";

type DbLike = typeof defaultDbModule.db;
type SerperTableSet = {
  serperAccountRateSlots: typeof serperSqliteTables.serperAccountRateSlots;
  serperConfirmationTokens: typeof serperSqliteTables.serperConfirmationTokens;
  serperQuotaReservations: typeof serperSqliteTables.serperQuotaReservations;
  serperUsageEvents: typeof serperSqliteTables.serperUsageEvents;
};

let overrideDbForTests: DbLike | null = null;
let cachedTables: SerperTableSet | null = null;

export function setSerperQuotaDbForTests(testDb: DbLike | null): void {
  overrideDbForTests = testDb;
  if (!testDb) cachedTables = null;
}

function getTables(): SerperTableSet {
  if (!cachedTables) {
    throw new Error("Serper schema tables accessed before getActiveDb()");
  }
  return cachedTables;
}

function canUseDefaultDb(): boolean {
  if (overrideDbForTests) return true;
  if (process.env.VITEST) return false;
  return true;
}

async function getActiveDb(): Promise<DbLike | null> {
  if (overrideDbForTests) {
    if (!cachedTables) {
      cachedTables = await import("@/db/serper.schema");
    }
    return overrideDbForTests;
  }
  if (!canUseDefaultDb()) return null;
  try {
    const dbMod = await import("@/db");
    if (!dbMod.db) return null;
    if (!cachedTables) {
      const schemaMod = await import("@/db/schema");
      cachedTables = {
        serperAccountRateSlots: schemaMod.serperAccountRateSlots,
        serperConfirmationTokens: schemaMod.serperConfirmationTokens,
        serperQuotaReservations: schemaMod.serperQuotaReservations,
        serperUsageEvents: schemaMod.serperUsageEvents,
      };
    }
    return dbMod.db;
  } catch {
    return null;
  }
}

const memReservations = new Map<string, SerperQuotaReservation>();
const memUsageEvents: SerperUsageEvent[] = [];
const memTokens = new Map<
  string,
  {
    token: string;
    organizationId: string;
    projectId: string;
    accountHash: string;
    operationType: SerperOperationType;
    requestHash: string;
    estimatedCost: number;
    expiresAt: string;
    usedAt: string | null;
  }
>();
const memRateSlots = new Map<string, number>();

export function resetSerperMemoryStoreForTests(): void {
  memReservations.clear();
  memUsageEvents.length = 0;
  memTokens.clear();
  memRateSlots.clear();
}

export function getSerperDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getSerperMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function emptyBucket(): SerperSpendBucket {
  return {
    dailySpent: 0,
    dailyReserved: 0,
    dailyUncertain: 0,
    monthlySpent: 0,
    monthlyReserved: 0,
    monthlyUncertain: 0,
  };
}

function emptySpend(): SerperAccountAndOrgSpend {
  return {
    account: emptyBucket(),
    organization: emptyBucket(),
    byOperation: {
      autocomplete_lookup: { spent: 0, reserved: 0, uncertain: 0 },
      google_search: { spent: 0, reserved: 0, uncertain: 0 },
      serp_discovery_lookup: { spent: 0, reserved: 0, uncertain: 0 },
      connection_test: { spent: 0, reserved: 0, uncertain: 0 },
    },
    telemetry: {
      totalRequests: 0,
      upstreamRequests: 0,
      billableRequests: 0,
      reservedCredits: 0,
      committedCredits: 0,
      providerReportedCredits: 0,
      uncertainCredits: 0,
      cacheHits: 0,
      avoidedRequests: 0,
      searchConsumption: 0,
      autocompleteConsumption: 0,
      connectionTestConsumption: 0,
    },
  };
}

function accumulateBucket(
  bucket: SerperSpendBucket,
  row: {
    status: string;
    reservedUnits: number;
    verifiedUnits?: number | null;
    dayKey: string;
  },
  todayKey: string,
): void {
  const isToday = row.dayKey === todayKey;
  const units =
    row.status === "reserved"
      ? row.reservedUnits
      : (row.verifiedUnits ?? row.reservedUnits);
  if (row.status === "reserved") {
    bucket.monthlyReserved += units;
    if (isToday) bucket.dailyReserved += units;
  } else if (row.status === "uncertain") {
    bucket.monthlyUncertain += units;
    if (isToday) bucket.dailyUncertain += units;
  } else if (row.status === "committed" || row.status === "reconciled") {
    bucket.monthlySpent += units;
    if (isToday) bucket.dailySpent += units;
  }
}

export async function getSerperSpendFromStore(input: {
  organizationId: string;
  accountHash: string;
  now?: Date;
}): Promise<SerperAccountAndOrgSpend> {
  const now = input.now ?? new Date();
  const dayKey = getSerperDayKey(now);
  const monthKey = getSerperMonthKey(now);
  const nowIso = now.toISOString();
  const out = emptySpend();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    for (const r of memReservations.values()) {
      if (r.status === "reserved" && r.expiresAt <= nowIso) {
        r.status = "uncertain";
        r.verifiedUnits = r.reservedUnits;
        r.errorMessage = "Reservation lease expired across worker boundary";
      }
      if (r.monthKey !== monthKey) continue;
      if (r.accountHash === input.accountHash) {
        accumulateBucket(out.account, r, dayKey);
      }
      if (r.organizationId === input.organizationId) {
        accumulateBucket(out.organization, r, dayKey);
        const op = r.operationType;
        const u =
          r.status === "reserved"
            ? r.reservedUnits
            : (r.verifiedUnits ?? r.reservedUnits);
        if (r.status === "reserved") {
          out.byOperation[op].reserved += u;
          out.telemetry.reservedCredits += u;
        } else if (r.status === "uncertain") {
          out.byOperation[op].uncertain += u;
          out.telemetry.uncertainCredits += u;
        } else if (r.status === "committed" || r.status === "reconciled") {
          out.byOperation[op].spent += u;
          out.telemetry.committedCredits += u;
        }
      }
    }
    for (const evt of memUsageEvents) {
      if (
        evt.organizationId !== input.organizationId ||
        evt.monthKey !== monthKey
      ) {
        continue;
      }
      out.telemetry.totalRequests += 1;
      if (evt.cacheHit || evt.status === "cache_hit") {
        out.telemetry.cacheHits += 1;
        out.telemetry.avoidedRequests += 1;
      } else {
        out.telemetry.upstreamRequests += 1;
        out.telemetry.billableRequests += 1;
        out.telemetry.providerReportedCredits +=
          evt.providerReportedCredits ?? 0;
        if (evt.operationType === "autocomplete_lookup") {
          out.telemetry.autocompleteConsumption += evt.unitsConsumed;
        } else if (evt.operationType === "connection_test") {
          out.telemetry.connectionTestConsumption += evt.unitsConsumed;
        } else {
          out.telemetry.searchConsumption += evt.unitsConsumed;
        }
      }
    }
    return out;
  }

  const { serperQuotaReservations, serperUsageEvents } = getTables();
  // Promote expired in-flight reservations to 'uncertain' instead of freeing them blindly
  await activeDb
    .update(serperQuotaReservations)
    .set({
      status: "uncertain",
      verifiedUnits: sql`COALESCE(${serperQuotaReservations.verifiedUnits}, ${serperQuotaReservations.reservedUnits})`,
      errorMessage: "Reservation lease expired across worker/process boundary",
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(serperQuotaReservations.status, "reserved"),
        lte(serperQuotaReservations.expiresAt, nowIso),
      ),
    );

  const acctRows = await activeDb
    .select({
      organizationId: serperQuotaReservations.organizationId,
      accountHash: serperQuotaReservations.accountHash,
      operationType: serperQuotaReservations.operationType,
      reservedUnits: serperQuotaReservations.reservedUnits,
      verifiedUnits: serperQuotaReservations.verifiedUnits,
      status: serperQuotaReservations.status,
      dayKey: serperQuotaReservations.dayKey,
    })
    .from(serperQuotaReservations)
    .where(
      and(
        eq(serperQuotaReservations.monthKey, monthKey),
        inArray(serperQuotaReservations.status, [
          "reserved",
          "committed",
          "uncertain",
          "reconciled",
        ]),
      ),
    );

  for (const row of acctRows) {
    if (row.accountHash === input.accountHash) {
      accumulateBucket(out.account, row, dayKey);
    }
    if (row.organizationId === input.organizationId) {
      accumulateBucket(out.organization, row, dayKey);
      const op = (
        row.operationType in out.byOperation
          ? row.operationType
          : "google_search"
      ) as SerperOperationType;
      const u =
        row.status === "reserved"
          ? row.reservedUnits
          : (row.verifiedUnits ?? row.reservedUnits);
      if (row.status === "reserved") {
        out.byOperation[op].reserved += u;
        out.telemetry.reservedCredits += u;
      } else if (row.status === "uncertain") {
        out.byOperation[op].uncertain += u;
        out.telemetry.uncertainCredits += u;
      } else {
        out.byOperation[op].spent += u;
        out.telemetry.committedCredits += u;
      }
    }
  }

  const evtRows = await activeDb
    .select({
      operationType: serperUsageEvents.operationType,
      cacheHit: serperUsageEvents.cacheHit,
      unitsConsumed: serperUsageEvents.unitsConsumed,
      providerReportedCredits: serperUsageEvents.providerReportedCredits,
      status: serperUsageEvents.status,
    })
    .from(serperUsageEvents)
    .where(
      and(
        eq(serperUsageEvents.organizationId, input.organizationId),
        eq(serperUsageEvents.monthKey, monthKey),
      ),
    );

  for (const evt of evtRows) {
    out.telemetry.totalRequests += 1;
    if (evt.cacheHit || evt.status === "cache_hit") {
      out.telemetry.cacheHits += 1;
      out.telemetry.avoidedRequests += 1;
    } else {
      out.telemetry.upstreamRequests += 1;
      out.telemetry.billableRequests += 1;
      out.telemetry.providerReportedCredits += evt.providerReportedCredits ?? 0;
      if (evt.operationType === "autocomplete_lookup") {
        out.telemetry.autocompleteConsumption += evt.unitsConsumed;
      } else if (evt.operationType === "connection_test") {
        out.telemetry.connectionTestConsumption += evt.unitsConsumed;
      } else {
        out.telemetry.searchConsumption += evt.unitsConsumed;
      }
    }
  }

  return out;
}

export async function reserveSerperReservationAtomic(input: {
  row: SerperQuotaReservation;
  dailyLimit: number;
  monthlyLimit: number;
}): Promise<boolean> {
  const { row, dailyLimit, monthlyLimit } = input;
  const nowIso = new Date().toISOString();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    let dailyInUse = 0;
    let monthlyInUse = 0;
    for (const r of memReservations.values()) {
      if (r.status === "reserved" && r.expiresAt <= nowIso) {
        r.status = "uncertain";
        r.verifiedUnits = r.reservedUnits;
        r.errorMessage = "Reservation lease expired across worker boundary";
      }
      if (r.accountHash !== row.accountHash || r.monthKey !== row.monthKey) {
        continue;
      }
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
    if (
      dailyInUse + row.reservedUnits > dailyLimit ||
      monthlyInUse + row.reservedUnits > monthlyLimit
    ) {
      return false;
    }
    memReservations.set(row.id, { ...row });
    return true;
  }

  const { serperQuotaReservations } = getTables();
  await activeDb
    .update(serperQuotaReservations)
    .set({
      status: "uncertain",
      verifiedUnits: sql`COALESCE(${serperQuotaReservations.verifiedUnits}, ${serperQuotaReservations.reservedUnits})`,
      errorMessage: "Reservation lease expired across worker/process boundary",
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(serperQuotaReservations.status, "reserved"),
        lte(serperQuotaReservations.expiresAt, nowIso),
      ),
    );

  // SQLite / D1 / sqlite-proxy atomic conditional INSERT ... SELECT ... WHERE
  if (typeof (activeDb as unknown as { all?: unknown }).all === "function") {
    const inserted = await (
      activeDb as unknown as {
        all: (query: ReturnType<typeof sql>) => Promise<unknown[]>;
      }
    ).all(sql`
      INSERT INTO serper_quota_reservations (
        id,
        organization_id,
        account_hash,
        project_id,
        operation_type,
        reserved_units,
        verified_units,
        status,
        request_fingerprint,
        confirmation_token,
        cache_key,
        error_message,
        day_key,
        month_key,
        expires_at,
        created_at,
        updated_at
      )
      SELECT
        ${row.id},
        ${row.organizationId},
        ${row.accountHash},
        ${row.projectId},
        ${row.operationType},
        ${row.reservedUnits},
        ${row.verifiedUnits ?? null},
        ${row.status},
        ${row.requestFingerprint},
        ${row.confirmationToken ?? null},
        ${row.cacheKey ?? null},
        ${row.errorMessage ?? null},
        ${row.dayKey},
        ${row.monthKey},
        ${row.expiresAt},
        ${row.createdAt},
        ${row.updatedAt ?? row.createdAt}
      WHERE (
        SELECT COALESCE(SUM(
          CASE WHEN status = 'reserved' THEN reserved_units ELSE COALESCE(verified_units, reserved_units) END
        ), 0)
        FROM serper_quota_reservations
        WHERE account_hash = ${row.accountHash}
          AND month_key = ${row.monthKey}
          AND status IN ('reserved', 'committed', 'uncertain', 'reconciled')
      ) + ${row.reservedUnits} <= ${monthlyLimit}
      AND (
        SELECT COALESCE(SUM(
          CASE WHEN status = 'reserved' THEN reserved_units ELSE COALESCE(verified_units, reserved_units) END
        ), 0)
        FROM serper_quota_reservations
        WHERE account_hash = ${row.accountHash}
          AND day_key = ${row.dayKey}
          AND status IN ('reserved', 'committed', 'uncertain', 'reconciled')
      ) + ${row.reservedUnits} <= ${dailyLimit}
      RETURNING id
    `);
    return inserted.length > 0;
  }

  // Postgres transactional path
  await activeDb.insert(serperQuotaReservations).values({
    id: row.id,
    organizationId: row.organizationId,
    accountHash: row.accountHash,
    projectId: row.projectId,
    operationType: row.operationType,
    reservedUnits: row.reservedUnits,
    verifiedUnits: row.verifiedUnits ?? null,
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
  return true;
}

export async function insertSerperReservationRow(
  row: SerperQuotaReservation,
): Promise<void> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    memReservations.set(row.id, { ...row });
    return;
  }
  const { serperQuotaReservations } = getTables();
  await activeDb.insert(serperQuotaReservations).values({
    id: row.id,
    organizationId: row.organizationId,
    accountHash: row.accountHash,
    projectId: row.projectId,
    operationType: row.operationType,
    reservedUnits: row.reservedUnits,
    verifiedUnits: row.verifiedUnits ?? null,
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
}

export async function updateSerperReservationRow(input: {
  id: string;
  status: "committed" | "released" | "uncertain" | "reconciled";
  verifiedUnits?: number | null;
  errorMessage?: string | null;
}): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const existing = memReservations.get(input.id);
    if (!existing) return false;
    existing.status = input.status;
    existing.verifiedUnits =
      input.verifiedUnits ?? existing.verifiedUnits ?? null;
    existing.errorMessage = input.errorMessage ?? existing.errorMessage ?? null;
    existing.updatedAt = nowIso;
    return true;
  }
  const { serperQuotaReservations } = getTables();
  const res = await activeDb
    .update(serperQuotaReservations)
    .set({
      status: input.status,
      verifiedUnits: input.verifiedUnits ?? null,
      errorMessage: input.errorMessage ?? null,
      updatedAt: nowIso,
    })
    .where(eq(serperQuotaReservations.id, input.id))
    .returning({ id: serperQuotaReservations.id });
  return res.length > 0;
}

export async function insertSerperUsageEventRow(
  evt: SerperUsageEvent,
): Promise<void> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    memUsageEvents.unshift({ ...evt });
    return;
  }
  const { serperUsageEvents } = getTables();
  await activeDb.insert(serperUsageEvents).values({
    id: evt.id,
    organizationId: evt.organizationId,
    accountHash: evt.accountHash,
    projectId: evt.projectId,
    reservationId: evt.reservationId ?? null,
    operationType: evt.operationType,
    cacheHit: evt.cacheHit,
    unitsConsumed: evt.unitsConsumed,
    providerReportedCredits: evt.providerReportedCredits ?? null,
    status: evt.status,
    summary: evt.summary,
    dayKey: evt.dayKey,
    monthKey: evt.monthKey,
    createdAt: evt.createdAt,
  });
}

export async function listSerperUsageEventsFromStore(
  organizationId: string,
  limit = 20,
): Promise<SerperUsageEvent[]> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    return memUsageEvents
      .filter((e) => e.organizationId === organizationId)
      .slice(0, limit);
  }
  const { serperUsageEvents } = getTables();
  const rows = await activeDb
    .select()
    .from(serperUsageEvents)
    .where(eq(serperUsageEvents.organizationId, organizationId))
    .orderBy(desc(serperUsageEvents.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    organizationId: r.organizationId,
    accountHash: r.accountHash,
    projectId: r.projectId,
    reservationId: r.reservationId,
    operationType: r.operationType as SerperOperationType,
    unitsConsumed: r.unitsConsumed,
    providerReportedCredits: r.providerReportedCredits,
    cacheHit: Boolean(r.cacheHit),
    status: r.status as SerperUsageEvent["status"],
    summary: r.summary,
    dayKey: r.dayKey,
    monthKey: r.monthKey,
    createdAt: r.createdAt,
  }));
}

export async function listSerperUncertainReservationsFromStore(
  organizationId: string,
  limit = 20,
): Promise<SerperQuotaReservation[]> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    return [...memReservations.values()]
      .filter(
        (r) => r.organizationId === organizationId && r.status === "uncertain",
      )
      .slice(0, limit);
  }
  const { serperQuotaReservations } = getTables();
  const rows = await activeDb
    .select()
    .from(serperQuotaReservations)
    .where(
      and(
        eq(serperQuotaReservations.organizationId, organizationId),
        eq(serperQuotaReservations.status, "uncertain"),
      ),
    )
    .orderBy(desc(serperQuotaReservations.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    organizationId: r.organizationId,
    accountHash: r.accountHash,
    projectId: r.projectId,
    operationType: r.operationType as SerperOperationType,
    reservedUnits: r.reservedUnits,
    verifiedUnits: r.verifiedUnits,
    status: r.status as SerperQuotaReservation["status"],
    requestFingerprint: r.requestFingerprint,
    confirmationToken: r.confirmationToken,
    cacheKey: r.cacheKey,
    errorMessage: r.errorMessage,
    dayKey: r.dayKey,
    monthKey: r.monthKey,
    expiresAt: r.expiresAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  }));
}

export async function insertSerperConfirmationTokenRow(input: {
  token: string;
  organizationId: string;
  projectId: string;
  accountHash: string;
  operationType: SerperOperationType;
  requestHash: string;
  estimatedCost: number;
  expiresAt: string;
}): Promise<void> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    memTokens.set(input.token, { ...input, usedAt: null });
    return;
  }
  const { serperConfirmationTokens } = getTables();
  await activeDb.insert(serperConfirmationTokens).values({
    token: input.token,
    organizationId: input.organizationId,
    projectId: input.projectId,
    accountHash: input.accountHash,
    operationType: input.operationType,
    requestHash: input.requestHash,
    estimatedCost: input.estimatedCost,
    expiresAt: input.expiresAt,
    createdAt: new Date().toISOString(),
  });
}

export async function consumeSerperConfirmationTokenRow(input: {
  token: string;
  organizationId: string;
  projectId: string;
  accountHash: string;
  operationType: SerperOperationType;
  requestHash: string;
}): Promise<
  { ok: true; estimatedCost: number } | { ok: false; reason: string }
> {
  const nowIso = new Date().toISOString();
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const entry = memTokens.get(input.token);
    if (!entry) return { ok: false, reason: "Invalid confirmation token." };
    if (entry.usedAt)
      return { ok: false, reason: "Confirmation token already used." };
    if (entry.expiresAt <= nowIso)
      return { ok: false, reason: "Confirmation token expired." };
    if (
      entry.organizationId !== input.organizationId ||
      entry.projectId !== input.projectId ||
      entry.accountHash !== input.accountHash ||
      entry.operationType !== input.operationType ||
      entry.requestHash !== input.requestHash
    ) {
      return { ok: false, reason: "Confirmation token scope mismatch." };
    }
    entry.usedAt = nowIso;
    return { ok: true, estimatedCost: entry.estimatedCost };
  }

  const { serperConfirmationTokens } = getTables();
  const rows = await activeDb
    .select()
    .from(serperConfirmationTokens)
    .where(eq(serperConfirmationTokens.token, input.token))
    .limit(1);
  const entry = rows[0];
  if (!entry) return { ok: false, reason: "Invalid confirmation token." };
  if (entry.usedAt)
    return { ok: false, reason: "Confirmation token already used." };
  if (entry.expiresAt <= nowIso)
    return { ok: false, reason: "Confirmation token expired." };
  if (
    entry.organizationId !== input.organizationId ||
    entry.projectId !== input.projectId ||
    entry.accountHash !== input.accountHash ||
    entry.operationType !== input.operationType ||
    entry.requestHash !== input.requestHash
  ) {
    return { ok: false, reason: "Confirmation token scope mismatch." };
  }

  const updated = await activeDb
    .update(serperConfirmationTokens)
    .set({ usedAt: nowIso })
    .where(
      and(
        eq(serperConfirmationTokens.token, input.token),
        isNull(serperConfirmationTokens.usedAt),
      ),
    )
    .returning({ token: serperConfirmationTokens.token });
  if (updated.length === 0) {
    return { ok: false, reason: "Confirmation token already consumed." };
  }
  return { ok: true, estimatedCost: entry.estimatedCost };
}

export async function acquireSerperRateSlot(
  accountHash: string,
  endpoint: string,
  minSpacingMs = 1000,
): Promise<void> {
  const slotKey = `${accountHash}:${endpoint}`;
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const now = Date.now();
    const last = memRateSlots.get(slotKey) ?? 0;
    const waitMs = Math.max(0, last + minSpacingMs - now);
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    memRateSlots.set(slotKey, Date.now());
    return;
  }

  const { serperAccountRateSlots } = getTables();
  const now = new Date();
  const nowIso = now.toISOString();
  const freeAtIso = new Date(now.getTime() + minSpacingMs).toISOString();

  const existing = await activeDb
    .select({ freeAt: serperAccountRateSlots.freeAt })
    .from(serperAccountRateSlots)
    .where(eq(serperAccountRateSlots.slotKey, slotKey))
    .limit(1);
  const prevFreeAt = existing[0]?.freeAt ? Date.parse(existing[0].freeAt) : 0;
  const waitMs = Math.max(0, prevFreeAt - now.getTime());
  if (waitMs > 0 && waitMs < 30_000) {
    await new Promise((r) => setTimeout(r, waitMs));
  }

  await activeDb
    .insert(serperAccountRateSlots)
    .values({
      slotKey,
      accountHash,
      endpoint,
      epoch: 1,
      windowStartedAt: nowIso,
      windowCount: 1,
      acquiredAt: nowIso,
      freeAt: freeAtIso,
    })
    .onConflictDoUpdate({
      target: serperAccountRateSlots.slotKey,
      set: {
        acquiredAt: nowIso,
        freeAt: freeAtIso,
        windowCount: sql`${serperAccountRateSlots.windowCount} + 1`,
      },
    });
}
