/* eslint-disable eslint/max-lines */
import {
  and,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  like,
  lte,
  ne,
  sql,
} from "drizzle-orm";
import type * as defaultDbModule from "@/db";
import type * as mangoolsSqliteTables from "@/db/mangools.schema";
import type { MangoolsChargeSource, MangoolsQuotaPool } from "./types";
import type { MangoolsOperationType } from "./credits";

export type MangoolsSpendCategory = "lookup" | "backlinks";

export type CategorySpendBucket = {
  dailySpent: number;
  dailyReserved: number;
  dailyUncertain: number;
  monthlySpent: number;
  monthlyReserved: number;
  monthlyUncertain: number;
};

export type QuotaSpendBuckets = {
  dayKey: string;
  monthKey: string;
  dailySpent: number;
  dailyReserved: number;
  dailyUncertain: number;
  monthlySpent: number;
  monthlyReserved: number;
  monthlyUncertain: number;
  byPool: Record<
    MangoolsQuotaPool,
    {
      dailySpent: number;
      dailyReserved: number;
      dailyUncertain: number;
      monthlySpent: number;
      monthlyReserved: number;
      monthlyUncertain: number;
    }
  >;
  /**
   * Normalized CATEGORY totals (derived, never accumulated directly):
   * - `lookup`: SERP / keyword / site lookups ONLY — the only pools governed
   *   by the lookup `dailySpendLimit` / `monthlySpendLimit` caps.
   * - `backlinks`: LinkMiner backlink-row units ONLY — runs on the
   *   independent `backlinkRowsDailyLimit` / `backlinkRowsMonthlyLimit`
   *   budget and NEVER mixes into the lookup caps (incompatible unit scale).
   */
  byCategory: Record<MangoolsSpendCategory, CategorySpendBucket>;
  byOperation: Record<
    MangoolsOperationType,
    { spent: number; reserved: number; uncertain: number }
  >;
};

export type MangoolsUsageEventRecord = {
  id: string;
  organizationId: string;
  accountHash: string;
  projectId: string | null;
  reservationId: string | null;
  operationType: string;
  poolName: string;
  chargeSource: string;
  cacheHit: boolean;
  unitsConsumed: number;
  status: string;
  summary: string;
  createdAt: string;
};

type DbLike = typeof defaultDbModule.db;
type MangoolsTableSet = {
  mangoolsAccountRateSlots: typeof mangoolsSqliteTables.mangoolsAccountRateSlots;
  mangoolsConfirmationTokens: typeof mangoolsSqliteTables.mangoolsConfirmationTokens;
  mangoolsQuotaReservations: typeof mangoolsSqliteTables.mangoolsQuotaReservations;
  mangoolsUsageEvents: typeof mangoolsSqliteTables.mangoolsUsageEvents;
};

export const MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX = "selective:batch_hold:";

let overrideDbForTests: DbLike | null = null;
let cachedTables: MangoolsTableSet | null = null;
const budgetLockChains = new Map<string, Promise<void>>();

export function setMangoolsQuotaDbForTests(testDb: DbLike | null): void {
  overrideDbForTests = testDb;
  if (!testDb) {
    cachedTables = null;
  }
}

/** Whether a durable D1/PG database is active (production, Miniflare, or mounted test DB). */
export function hasMangoolsDurableDb(): boolean {
  return canUseDefaultDb();
}

function getTables(): MangoolsTableSet {
  if (!cachedTables) {
    throw new Error("Mangools schema tables accessed before getActiveDb()");
  }
  return cachedTables;
}

function canUseDefaultDb(): boolean {
  if (overrideDbForTests) return true;
  // In pure Vitest unit tests without a Cloudflare D1 binding, accessing `d1Db`
  // or querying unmigrated/unbound `env.DB` throws cleanly; check safely.
  if (process.env.VITEST) {
    return false;
  }
  return true;
}

async function getActiveDb(): Promise<DbLike | null> {
  if (overrideDbForTests) {
    if (!cachedTables) {
      cachedTables = await import("@/db/mangools.schema");
    }
    return overrideDbForTests;
  }
  if (!canUseDefaultDb()) return null;
  const [dbMod, schemaMod] = await Promise.all([
    import("@/db"),
    import("@/db/schema"),
  ]);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- sqlite and pg tables expose identical columns via schema-parity
  cachedTables = schemaMod as unknown as MangoolsTableSet;
  return dbMod.db;
}

export function operationToPool(op: MangoolsOperationType): MangoolsQuotaPool {
  switch (op) {
    case "serp_lookup":
      return "serps";
    case "keyword_lookup":
      return "keywords";
    case "backlink_rows":
      return "links";
    case "site_lookup":
      return "sites";
  }
}

export function getDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

const EMPTY_CATEGORY_BUCKETS: CategorySpendBucket = {
  dailySpent: 0,
  dailyReserved: 0,
  dailyUncertain: 0,
  monthlySpent: 0,
  monthlyReserved: 0,
  monthlyUncertain: 0,
};

const LOOKUP_POOLS: readonly MangoolsQuotaPool[] = [
  "serps",
  "keywords",
  "sites",
];
const BACKLINK_POOLS: readonly MangoolsQuotaPool[] = ["links"];

function emptyCategoryBuckets(): Record<
  MangoolsSpendCategory,
  CategorySpendBucket
> {
  return {
    lookup: { ...EMPTY_CATEGORY_BUCKETS },
    backlinks: { ...EMPTY_CATEGORY_BUCKETS },
  };
}

/**
 * Derive the normalized category totals from the accumulated per-pool
 * buckets. Categories are ALWAYS re-derived (never accumulated directly) so
 * every spend-summary consumer sees a consistent lookup-vs-backlink split.
 */
function rederiveCategoryBuckets(buckets: QuotaSpendBuckets): void {
  buckets.byCategory = emptyCategoryBuckets();
  for (const pool of LOOKUP_POOLS) {
    const source = buckets.byPool[pool];
    const target = buckets.byCategory.lookup;
    target.dailySpent += source.dailySpent;
    target.dailyReserved += source.dailyReserved;
    target.dailyUncertain += source.dailyUncertain;
    target.monthlySpent += source.monthlySpent;
    target.monthlyReserved += source.monthlyReserved;
    target.monthlyUncertain += source.monthlyUncertain;
  }
  for (const pool of BACKLINK_POOLS) {
    const source = buckets.byPool[pool];
    const target = buckets.byCategory.backlinks;
    target.dailySpent += source.dailySpent;
    target.dailyReserved += source.dailyReserved;
    target.dailyUncertain += source.dailyUncertain;
    target.monthlySpent += source.monthlySpent;
    target.monthlyReserved += source.monthlyReserved;
    target.monthlyUncertain += source.monthlyUncertain;
  }
}

function emptyBuckets(now = new Date()): QuotaSpendBuckets {
  return {
    dayKey: getDayKey(now),
    monthKey: getMonthKey(now),
    dailySpent: 0,
    dailyReserved: 0,
    dailyUncertain: 0,
    monthlySpent: 0,
    monthlyReserved: 0,
    monthlyUncertain: 0,
    byCategory: emptyCategoryBuckets(),
    byPool: {
      serps: {
        dailySpent: 0,
        dailyReserved: 0,
        dailyUncertain: 0,
        monthlySpent: 0,
        monthlyReserved: 0,
        monthlyUncertain: 0,
      },
      keywords: {
        dailySpent: 0,
        dailyReserved: 0,
        dailyUncertain: 0,
        monthlySpent: 0,
        monthlyReserved: 0,
        monthlyUncertain: 0,
      },
      sites: {
        dailySpent: 0,
        dailyReserved: 0,
        dailyUncertain: 0,
        monthlySpent: 0,
        monthlyReserved: 0,
        monthlyUncertain: 0,
      },
      links: {
        dailySpent: 0,
        dailyReserved: 0,
        dailyUncertain: 0,
        monthlySpent: 0,
        monthlyReserved: 0,
        monthlyUncertain: 0,
      },
    },
    byOperation: {
      serp_lookup: { spent: 0, reserved: 0, uncertain: 0 },
      keyword_lookup: { spent: 0, reserved: 0, uncertain: 0 },
      backlink_rows: { spent: 0, reserved: 0, uncertain: 0 },
      site_lookup: { spent: 0, reserved: 0, uncertain: 0 },
    },
  };
}

// Ephemeral fallback ONLY for isolated Vitest unit tests that do not mount SQLite/D1.
type MemoryReservation = {
  id: string;
  organizationId: string;
  accountHash: string;
  projectId: string | null;
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  chargeSource: MangoolsChargeSource;
  reservedUnits: number;
  verifiedUnits: number | null;
  status: "reserved" | "committed" | "released" | "uncertain" | "reconciled";
  requestFingerprint: string;
  limitsBeforeJson: string | null;
  limitsAfterJson: string | null;
  errorMessage: string | null;
  dayKey: string;
  monthKey: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
};

type MemoryToken = {
  token: string;
  organizationId: string;
  projectId: string;
  operationType: string;
  poolName: string;
  requestHash: string;
  estimatedCost: number;
  chargeSource: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
};

type MemorySlot = {
  slotKey: string;
  accountHash: string;
  poolName: string;
  epoch: number;
  windowStartedAt: string;
  windowCount: number;
  acquiredAt: string;
  freeAt: string;
};

const memReservations = new Map<string, MemoryReservation>();
const memUsageEvents: MangoolsUsageEventRecord[] = [];
const memTokens = new Map<string, MemoryToken>();
const memSlots = new Map<string, MemorySlot>();

export function resetMangoolsMemoryFallbackState(): void {
  memReservations.clear();
  memUsageEvents.length = 0;
  memTokens.clear();
  memSlots.clear();
  budgetLockChains.clear();
}

function accumulateReservationRow(
  buckets: QuotaSpendBuckets,
  row: {
    operationType: string;
    poolName: string;
    reservedUnits: number;
    verifiedUnits: number | null;
    status: string;
    dayKey: string;
  },
): void {
  const op = (
    row.operationType in buckets.byOperation ? row.operationType : "serp_lookup"
  ) as MangoolsOperationType;
  const pool = (
    row.poolName in buckets.byPool ? row.poolName : operationToPool(op)
  ) as MangoolsQuotaPool;

  const isToday = row.dayKey === buckets.dayKey;
  const units =
    row.status === "reserved"
      ? row.reservedUnits
      : (row.verifiedUnits ?? row.reservedUnits);

  if (row.status === "reserved") {
    buckets.monthlyReserved += units;
    buckets.byPool[pool].monthlyReserved += units;
    buckets.byOperation[op].reserved += units;
    if (isToday) {
      buckets.dailyReserved += units;
      buckets.byPool[pool].dailyReserved += units;
    }
  } else if (row.status === "uncertain") {
    buckets.monthlyUncertain += units;
    buckets.byPool[pool].monthlyUncertain += units;
    buckets.byOperation[op].uncertain += units;
    if (isToday) {
      buckets.dailyUncertain += units;
      buckets.byPool[pool].dailyUncertain += units;
    }
  } else if (row.status === "committed" || row.status === "reconciled") {
    buckets.monthlySpent += units;
    buckets.byPool[pool].monthlySpent += units;
    buckets.byOperation[op].spent += units;
    if (isToday) {
      buckets.dailySpent += units;
      buckets.byPool[pool].dailySpent += units;
    }
  }
}

export async function getSpendSummaryFromStore(
  organizationId: string,
  now = new Date(),
  options?: { excludeReservationId?: string | null },
): Promise<QuotaSpendBuckets> {
  const buckets = emptyBuckets(now);
  const activeDb = await getActiveDb();
  const nowIso = now.toISOString();
  const excludeId = options?.excludeReservationId ?? null;

  if (!activeDb) {
    for (const row of memReservations.values()) {
      if (row.organizationId !== organizationId) continue;
      if (row.status === "reserved" && row.expiresAt <= nowIso) {
        row.status = "uncertain";
        row.verifiedUnits = row.reservedUnits;
        row.errorMessage = "Reservation expired before completion";
      }
      if (excludeId && row.id === excludeId) continue;
      if (row.monthKey !== buckets.monthKey) continue;
      accumulateReservationRow(buckets, row);
    }
    for (const evt of memUsageEvents) {
      if (evt.organizationId !== organizationId) continue;
      if (evt.operationType !== "site_lookup_reconciliation_adjustment")
        continue;
      if (evt.status !== "reconciled") continue;
      if (getMonthKey(new Date(evt.createdAt)) !== buckets.monthKey) continue;
      const pool = (
        evt.poolName in buckets.byPool ? evt.poolName : "sites"
      ) as MangoolsQuotaPool;
      const units = Math.max(0, evt.unitsConsumed);
      buckets.monthlySpent += units;
      buckets.byPool[pool].monthlySpent += units;
      buckets.byOperation.site_lookup.spent += units;
      if (getDayKey(new Date(evt.createdAt)) === buckets.dayKey) {
        buckets.dailySpent += units;
        buckets.byPool[pool].dailySpent += units;
      }
    }
    rederiveCategoryBuckets(buckets);
    return buckets;
  }

  // Promote expired in-flight reservations to 'uncertain' instead of freeing them blindly
  const { mangoolsQuotaReservations, mangoolsUsageEvents } = getTables();
  await activeDb
    .update(mangoolsQuotaReservations)
    .set({
      status: "uncertain",
      verifiedUnits: sql`COALESCE(${mangoolsQuotaReservations.verifiedUnits}, ${mangoolsQuotaReservations.reservedUnits})`,
      errorMessage: "Reservation lease expired across worker/process boundary",
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(mangoolsQuotaReservations.organizationId, organizationId),
        eq(mangoolsQuotaReservations.status, "reserved"),
        lte(mangoolsQuotaReservations.expiresAt, nowIso),
      ),
    );

  const whereConditions = [
    eq(mangoolsQuotaReservations.organizationId, organizationId),
    eq(mangoolsQuotaReservations.monthKey, buckets.monthKey),
    inArray(mangoolsQuotaReservations.status, [
      "reserved",
      "committed",
      "uncertain",
      "reconciled",
    ]),
  ];
  if (excludeId) {
    whereConditions.push(ne(mangoolsQuotaReservations.id, excludeId));
  }

  const rows = await activeDb
    .select({
      operationType: mangoolsQuotaReservations.operationType,
      poolName: mangoolsQuotaReservations.poolName,
      reservedUnits: mangoolsQuotaReservations.reservedUnits,
      verifiedUnits: mangoolsQuotaReservations.verifiedUnits,
      status: mangoolsQuotaReservations.status,
      dayKey: mangoolsQuotaReservations.dayKey,
    })
    .from(mangoolsQuotaReservations)
    .where(and(...whereConditions));

  for (const row of rows) {
    accumulateReservationRow(buckets, row);
  }

  // Include audited historical reconciliation adjustment events so billing-period
  // spend totals reflect observed corrections while preserving original reservations.
  const adjustmentRows = await activeDb
    .select({
      operationType: mangoolsUsageEvents.operationType,
      poolName: mangoolsUsageEvents.poolName,
      unitsConsumed: mangoolsUsageEvents.unitsConsumed,
      dayKey: mangoolsUsageEvents.dayKey,
    })
    .from(mangoolsUsageEvents)
    .where(
      and(
        eq(mangoolsUsageEvents.organizationId, organizationId),
        eq(mangoolsUsageEvents.monthKey, buckets.monthKey),
        eq(
          mangoolsUsageEvents.operationType,
          "site_lookup_reconciliation_adjustment",
        ),
        eq(mangoolsUsageEvents.status, "reconciled"),
      ),
    );

  for (const adj of adjustmentRows) {
    const pool = (
      adj.poolName in buckets.byPool ? adj.poolName : "sites"
    ) as MangoolsQuotaPool;
    const units = Math.max(0, adj.unitsConsumed ?? 0);
    buckets.monthlySpent += units;
    buckets.byPool[pool].monthlySpent += units;
    buckets.byOperation.site_lookup.spent += units;
    if (adj.dayKey === buckets.dayKey) {
      buckets.dailySpent += units;
      buckets.byPool[pool].dailySpent += units;
    }
  }
  rederiveCategoryBuckets(buckets);
  return buckets;
}

/**
 * Physical-account spend aggregation across ALL projects and organizations
 * sharing the same Mangools API key (`accountHash`). Protects one physical
 * provider account from being overspent across concurrent projects/tenants.
 */
export async function getAccountSpendSummaryFromStore(
  accountHash: string,
  now = new Date(),
  options?: { excludeReservationId?: string | null },
): Promise<QuotaSpendBuckets> {
  const buckets = emptyBuckets(now);
  const activeDb = await getActiveDb();
  const nowIso = now.toISOString();
  const excludeId = options?.excludeReservationId ?? null;

  if (!activeDb) {
    for (const row of memReservations.values()) {
      if (row.accountHash !== accountHash) continue;
      if (row.status === "reserved" && row.expiresAt <= nowIso) {
        row.status = "uncertain";
        row.verifiedUnits = row.reservedUnits;
        row.errorMessage = "Reservation expired before completion";
      }
      if (excludeId && row.id === excludeId) continue;
      if (row.monthKey !== buckets.monthKey) continue;
      accumulateReservationRow(buckets, row);
    }
    rederiveCategoryBuckets(buckets);
    return buckets;
  }

  const { mangoolsQuotaReservations, mangoolsUsageEvents } = getTables();
  await activeDb
    .update(mangoolsQuotaReservations)
    .set({
      status: "uncertain",
      verifiedUnits: sql`COALESCE(${mangoolsQuotaReservations.verifiedUnits}, ${mangoolsQuotaReservations.reservedUnits})`,
      errorMessage: "Reservation lease expired across worker/process boundary",
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(mangoolsQuotaReservations.accountHash, accountHash),
        eq(mangoolsQuotaReservations.status, "reserved"),
        lte(mangoolsQuotaReservations.expiresAt, nowIso),
      ),
    );

  const whereConditions = [
    eq(mangoolsQuotaReservations.accountHash, accountHash),
    eq(mangoolsQuotaReservations.monthKey, buckets.monthKey),
    inArray(mangoolsQuotaReservations.status, [
      "reserved",
      "committed",
      "uncertain",
      "reconciled",
    ]),
  ];
  if (excludeId) {
    whereConditions.push(ne(mangoolsQuotaReservations.id, excludeId));
  }

  const rows = await activeDb
    .select({
      operationType: mangoolsQuotaReservations.operationType,
      poolName: mangoolsQuotaReservations.poolName,
      reservedUnits: mangoolsQuotaReservations.reservedUnits,
      verifiedUnits: mangoolsQuotaReservations.verifiedUnits,
      status: mangoolsQuotaReservations.status,
      dayKey: mangoolsQuotaReservations.dayKey,
    })
    .from(mangoolsQuotaReservations)
    .where(and(...whereConditions));

  for (const row of rows) {
    accumulateReservationRow(buckets, row);
  }

  const adjustmentRows = await activeDb
    .select({
      operationType: mangoolsUsageEvents.operationType,
      poolName: mangoolsUsageEvents.poolName,
      unitsConsumed: mangoolsUsageEvents.unitsConsumed,
      dayKey: mangoolsUsageEvents.dayKey,
    })
    .from(mangoolsUsageEvents)
    .where(
      and(
        eq(mangoolsUsageEvents.accountHash, accountHash),
        eq(mangoolsUsageEvents.monthKey, buckets.monthKey),
        eq(
          mangoolsUsageEvents.operationType,
          "site_lookup_reconciliation_adjustment",
        ),
        eq(mangoolsUsageEvents.status, "reconciled"),
      ),
    );

  for (const adj of adjustmentRows) {
    const pool = (
      adj.poolName in buckets.byPool ? adj.poolName : "sites"
    ) as MangoolsQuotaPool;
    const units = Math.max(0, adj.unitsConsumed ?? 0);
    buckets.monthlySpent += units;
    buckets.byPool[pool].monthlySpent += units;
    buckets.byOperation.site_lookup.spent += units;
    if (adj.dayKey === buckets.dayKey) {
      buckets.dailySpent += units;
      buckets.byPool[pool].dailySpent += units;
    }
  }
  rederiveCategoryBuckets(buckets);
  return buckets;
}

export function getSpendSummaryFromMemorySync(
  organizationId: string,
  now = new Date(),
): QuotaSpendBuckets {
  const buckets = emptyBuckets(now);
  for (const row of memReservations.values()) {
    if (row.organizationId !== organizationId) continue;
    if (row.monthKey !== buckets.monthKey) continue;
    accumulateReservationRow(buckets, row);
  }
  rederiveCategoryBuckets(buckets);
  return buckets;
}

export async function insertReservationRow(input: {
  id: string;
  organizationId: string;
  accountHash: string;
  projectId?: string | null;
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  chargeSource: MangoolsChargeSource;
  reservedUnits: number;
  requestFingerprint: string;
  limitsBeforeJson: string | null;
  dayKey: string;
  monthKey: string;
  expiresAt: string;
  nowIso: string;
}): Promise<void> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    memReservations.set(input.id, {
      id: input.id,
      organizationId: input.organizationId,
      accountHash: input.accountHash,
      projectId: input.projectId ?? null,
      operationType: input.operationType,
      poolName: input.poolName,
      chargeSource: input.chargeSource,
      reservedUnits: input.reservedUnits,
      verifiedUnits: null,
      status: "reserved",
      requestFingerprint: input.requestFingerprint,
      limitsBeforeJson: input.limitsBeforeJson,
      limitsAfterJson: null,
      errorMessage: null,
      dayKey: input.dayKey,
      monthKey: input.monthKey,
      expiresAt: input.expiresAt,
      createdAt: input.nowIso,
      updatedAt: input.nowIso,
    });
    return;
  }

  const { mangoolsQuotaReservations } = getTables();
  await activeDb.insert(mangoolsQuotaReservations).values({
    id: input.id,
    organizationId: input.organizationId,
    accountHash: input.accountHash,
    projectId: input.projectId ?? null,
    operationType: input.operationType,
    poolName: input.poolName,
    chargeSource: input.chargeSource,
    reservedUnits: input.reservedUnits,
    verifiedUnits: null,
    status: "reserved",
    requestFingerprint: input.requestFingerprint,
    limitsBeforeJson: input.limitsBeforeJson,
    limitsAfterJson: null,
    errorMessage: null,
    dayKey: input.dayKey,
    monthKey: input.monthKey,
    expiresAt: input.expiresAt,
    createdAt: input.nowIso,
    updatedAt: input.nowIso,
  });
}

export async function updateReservationStatus(input: {
  id: string;
  status: "committed" | "released" | "uncertain" | "reconciled";
  verifiedUnits: number;
  limitsAfterJson?: string | null;
  errorMessage?: string | null;
  nowIso: string;
}): Promise<void> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const existing = memReservations.get(input.id);
    if (existing) {
      existing.status = input.status;
      existing.verifiedUnits = input.verifiedUnits;
      if (input.limitsAfterJson !== undefined) {
        existing.limitsAfterJson = input.limitsAfterJson;
      }
      if (input.errorMessage !== undefined) {
        existing.errorMessage = input.errorMessage;
      }
      existing.updatedAt = input.nowIso;
    }
    return;
  }

  const { mangoolsQuotaReservations } = getTables();
  await activeDb
    .update(mangoolsQuotaReservations)
    .set({
      status: input.status,
      verifiedUnits: input.verifiedUnits,
      ...(input.limitsAfterJson !== undefined
        ? { limitsAfterJson: input.limitsAfterJson }
        : {}),
      ...(input.errorMessage !== undefined
        ? { errorMessage: input.errorMessage }
        : {}),
      updatedAt: input.nowIso,
    })
    .where(eq(mangoolsQuotaReservations.id, input.id));
}

export async function recordMangoolsUsageEvent(input: {
  organizationId: string;
  accountHash: string;
  projectId?: string | null;
  reservationId?: string | null;
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  chargeSource: MangoolsChargeSource;
  cacheHit: boolean;
  unitsConsumed: number;
  status: "success" | "cache_hit" | "failed" | "uncertain" | "reconciled";
  summary: string;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const dayKey = getDayKey(now);
  const monthKey = getMonthKey(now);
  const units = input.cacheHit
    ? 0
    : Math.max(0, Math.round(input.unitsConsumed));
  const id = crypto.randomUUID();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    memUsageEvents.unshift({
      id,
      organizationId: input.organizationId,
      accountHash: input.accountHash,
      projectId: input.projectId ?? null,
      reservationId: input.reservationId ?? null,
      operationType: input.operationType,
      poolName: input.poolName,
      chargeSource: input.cacheHit ? "cache" : input.chargeSource,
      cacheHit: input.cacheHit,
      unitsConsumed: units,
      status: input.status,
      summary: input.summary,
      createdAt: nowIso,
    });
    if (memUsageEvents.length > 200) memUsageEvents.pop();
    return;
  }

  const { mangoolsUsageEvents } = getTables();
  await activeDb.insert(mangoolsUsageEvents).values({
    id,
    organizationId: input.organizationId,
    accountHash: input.accountHash,
    projectId: input.projectId ?? null,
    reservationId: input.reservationId ?? null,
    operationType: input.operationType,
    poolName: input.poolName,
    chargeSource: input.cacheHit ? "cache" : input.chargeSource,
    cacheHit: input.cacheHit,
    unitsConsumed: units,
    status: input.status,
    summary: input.summary,
    dayKey,
    monthKey,
    createdAt: nowIso,
  });
}

export async function listMangoolsUsageEvents(
  organizationId: string,
  limit = 25,
): Promise<MangoolsUsageEventRecord[]> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    return memUsageEvents
      .filter((e) => e.organizationId === organizationId)
      .slice(0, limit);
  }

  const { mangoolsUsageEvents } = getTables();
  const rows = await activeDb
    .select({
      id: mangoolsUsageEvents.id,
      organizationId: mangoolsUsageEvents.organizationId,
      accountHash: mangoolsUsageEvents.accountHash,
      projectId: mangoolsUsageEvents.projectId,
      reservationId: mangoolsUsageEvents.reservationId,
      operationType: mangoolsUsageEvents.operationType,
      poolName: mangoolsUsageEvents.poolName,
      chargeSource: mangoolsUsageEvents.chargeSource,
      cacheHit: mangoolsUsageEvents.cacheHit,
      unitsConsumed: mangoolsUsageEvents.unitsConsumed,
      status: mangoolsUsageEvents.status,
      summary: mangoolsUsageEvents.summary,
      createdAt: mangoolsUsageEvents.createdAt,
    })
    .from(mangoolsUsageEvents)
    .where(eq(mangoolsUsageEvents.organizationId, organizationId))
    .orderBy(desc(mangoolsUsageEvents.createdAt))
    .limit(limit);

  return rows;
}

export async function listUncertainReservations(organizationId: string) {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    return [...memReservations.values()].filter(
      (r) => r.organizationId === organizationId && r.status === "uncertain",
    );
  }

  const { mangoolsQuotaReservations } = getTables();
  return activeDb
    .select()
    .from(mangoolsQuotaReservations)
    .where(
      and(
        eq(mangoolsQuotaReservations.organizationId, organizationId),
        eq(mangoolsQuotaReservations.status, "uncertain"),
      ),
    )
    .orderBy(desc(mangoolsQuotaReservations.createdAt))
    .limit(20);
}

// ================= Single-Use Confirmation Tokens =================
export async function createConfirmationTokenRecord(input: {
  organizationId: string;
  projectId: string;
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  requestHash: string;
  estimatedCost: number;
  chargeSource: MangoolsChargeSource;
  ttlMs?: number;
}): Promise<string> {
  const token = `mgc_${crypto.randomUUID().replace(/-/g, "")}`;
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(
    now.getTime() + (input.ttlMs ?? 15 * 60_000),
  ).toISOString();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    memTokens.set(token, {
      token,
      organizationId: input.organizationId,
      projectId: input.projectId,
      operationType: input.operationType,
      poolName: input.poolName,
      requestHash: input.requestHash,
      estimatedCost: input.estimatedCost,
      chargeSource: input.chargeSource,
      expiresAt,
      usedAt: null,
      createdAt: nowIso,
    });
    return token;
  }

  const { mangoolsConfirmationTokens } = getTables();
  await activeDb.insert(mangoolsConfirmationTokens).values({
    token,
    organizationId: input.organizationId,
    projectId: input.projectId,
    operationType: input.operationType,
    poolName: input.poolName,
    requestHash: input.requestHash,
    estimatedCost: input.estimatedCost,
    chargeSource: input.chargeSource,
    expiresAt,
    usedAt: null,
    createdAt: nowIso,
  });
  return token;
}

export async function consumeConfirmationTokenRecord(input: {
  token: string;
  organizationId: string;
  projectId: string;
  operationType: MangoolsOperationType;
  requestHash: string;
}): Promise<
  { ok: true; estimatedCost: number } | { ok: false; reason: string }
> {
  const nowIso = new Date().toISOString();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    const row = memTokens.get(input.token);
    if (!row) return { ok: false, reason: "Confirmation token is invalid." };
    if (row.organizationId !== input.organizationId) {
      return { ok: false, reason: "Confirmation token organization mismatch." };
    }
    if (row.projectId !== input.projectId) {
      return { ok: false, reason: "Confirmation token project mismatch." };
    }
    if (row.operationType !== input.operationType) {
      return { ok: false, reason: "Confirmation token operation mismatch." };
    }
    if (row.requestHash !== input.requestHash) {
      return { ok: false, reason: "Confirmation token parameters mismatch." };
    }
    if (row.usedAt) {
      return { ok: false, reason: "Confirmation token has already been used." };
    }
    if (row.expiresAt <= nowIso) {
      return { ok: false, reason: "Confirmation token has expired." };
    }
    row.usedAt = nowIso;
    return { ok: true, estimatedCost: row.estimatedCost };
  }

  const { mangoolsConfirmationTokens } = getTables();
  const updated = await activeDb
    .update(mangoolsConfirmationTokens)
    .set({ usedAt: nowIso })
    .where(
      and(
        eq(mangoolsConfirmationTokens.token, input.token),
        eq(mangoolsConfirmationTokens.organizationId, input.organizationId),
        eq(mangoolsConfirmationTokens.projectId, input.projectId),
        eq(mangoolsConfirmationTokens.operationType, input.operationType),
        eq(mangoolsConfirmationTokens.requestHash, input.requestHash),
        isNull(mangoolsConfirmationTokens.usedAt),
        gt(mangoolsConfirmationTokens.expiresAt, nowIso),
      ),
    )
    .returning({
      estimatedCost: mangoolsConfirmationTokens.estimatedCost,
    });

  if (updated.length === 0) {
    return {
      ok: false,
      reason:
        "Invalid, expired, reused, or parameter-mismatched Mangools confirmation token.",
    };
  }
  return { ok: true, estimatedCost: updated[0].estimatedCost };
}

// ================= Account-Wide Rate Slot Leasing =================
export type RateSlotLease = {
  slotKey: string;
  epoch: number;
  windowStartedAt: string;
  windowCount: number;
  freeAt: string;
};

export async function getRateSlotState(
  slotKey: string,
): Promise<RateSlotLease | null> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const s = memSlots.get(slotKey);
    return s
      ? {
          slotKey: s.slotKey,
          epoch: s.epoch,
          windowStartedAt: s.windowStartedAt,
          windowCount: s.windowCount,
          freeAt: s.freeAt,
        }
      : null;
  }

  const { mangoolsAccountRateSlots } = getTables();
  const rows = await activeDb
    .select({
      slotKey: mangoolsAccountRateSlots.slotKey,
      epoch: mangoolsAccountRateSlots.epoch,
      windowStartedAt: mangoolsAccountRateSlots.windowStartedAt,
      windowCount: mangoolsAccountRateSlots.windowCount,
      freeAt: mangoolsAccountRateSlots.freeAt,
    })
    .from(mangoolsAccountRateSlots)
    .where(eq(mangoolsAccountRateSlots.slotKey, slotKey))
    .limit(1);

  return rows[0] ?? null;
}

export async function tryAcquireRateSlot(input: {
  slotKey: string;
  accountHash: string;
  poolName: string;
  nowIso: string;
  leaseUntilIso: string;
}): Promise<RateSlotLease | null> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const existing = memSlots.get(input.slotKey);
    if (!existing) {
      const created: MemorySlot = {
        slotKey: input.slotKey,
        accountHash: input.accountHash,
        poolName: input.poolName,
        epoch: 1,
        windowStartedAt: input.nowIso,
        windowCount: 0,
        acquiredAt: input.nowIso,
        freeAt: input.leaseUntilIso,
      };
      memSlots.set(input.slotKey, created);
      return { ...created };
    }
    if (existing.freeAt > input.nowIso) {
      return null;
    }
    existing.epoch += 1;
    existing.acquiredAt = input.nowIso;
    existing.freeAt = input.leaseUntilIso;
    return { ...existing };
  }

  const { mangoolsAccountRateSlots } = getTables();
  const updated = await activeDb
    .update(mangoolsAccountRateSlots)
    .set({
      epoch: sql`${mangoolsAccountRateSlots.epoch} + 1`,
      acquiredAt: input.nowIso,
      freeAt: input.leaseUntilIso,
    })
    .where(
      and(
        eq(mangoolsAccountRateSlots.slotKey, input.slotKey),
        lte(mangoolsAccountRateSlots.freeAt, input.nowIso),
      ),
    )
    .returning({
      slotKey: mangoolsAccountRateSlots.slotKey,
      epoch: mangoolsAccountRateSlots.epoch,
      windowStartedAt: mangoolsAccountRateSlots.windowStartedAt,
      windowCount: mangoolsAccountRateSlots.windowCount,
      freeAt: mangoolsAccountRateSlots.freeAt,
    });

  if (updated[0]) return updated[0];

  const inserted = await activeDb
    .insert(mangoolsAccountRateSlots)
    .values({
      slotKey: input.slotKey,
      accountHash: input.accountHash,
      poolName: input.poolName,
      epoch: 1,
      windowStartedAt: input.nowIso,
      windowCount: 0,
      acquiredAt: input.nowIso,
      freeAt: input.leaseUntilIso,
    })
    .onConflictDoNothing({ target: mangoolsAccountRateSlots.slotKey })
    .returning({
      slotKey: mangoolsAccountRateSlots.slotKey,
      epoch: mangoolsAccountRateSlots.epoch,
      windowStartedAt: mangoolsAccountRateSlots.windowStartedAt,
      windowCount: mangoolsAccountRateSlots.windowCount,
      freeAt: mangoolsAccountRateSlots.freeAt,
    });

  return inserted[0] ?? null;
}

export async function releaseRateSlot(input: {
  slotKey: string;
  epoch: number;
  freeAtIso: string;
  windowStartedAt: string;
  windowCount: number;
}): Promise<boolean> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const existing = memSlots.get(input.slotKey);
    if (!existing || existing.epoch !== input.epoch) return false;
    existing.freeAt = input.freeAtIso;
    existing.windowStartedAt = input.windowStartedAt;
    existing.windowCount = input.windowCount;
    return true;
  }

  const { mangoolsAccountRateSlots } = getTables();
  const rows = await activeDb
    .update(mangoolsAccountRateSlots)
    .set({
      freeAt: input.freeAtIso,
      windowStartedAt: input.windowStartedAt,
      windowCount: input.windowCount,
    })
    .where(
      and(
        eq(mangoolsAccountRateSlots.slotKey, input.slotKey),
        eq(mangoolsAccountRateSlots.epoch, input.epoch),
      ),
    )
    .returning({ epoch: mangoolsAccountRateSlots.epoch });

  return rows.length > 0;
}

// ================= D1-Backed Atomic Budget Lock & Batch Hold Helpers =================

/**
 * Serialize budget read-check-reserve transitions per physical Mangools account
 * both in-process AND across separate worker instances via `mangools_account_rate_slots`.
 * Eliminates cross-storage R2/D1 TOCTOU races without requiring any schema migration.
 */
export async function withMangoolsBudgetLock<T>(
  accountHash: string,
  action: () => Promise<T>,
  options?: { leaseMs?: number; maxWaitMs?: number },
): Promise<T> {
  const key = accountHash.trim() || "default";
  const prev = budgetLockChains.get(key) ?? Promise.resolve();
  let releaseLocal: (() => void) | undefined;
  const next = new Promise<void>((resolve) => {
    releaseLocal = resolve;
  });
  budgetLockChains.set(
    key,
    prev.then(() => next),
  );

  try {
    await prev;
    const slotKey = `mangools:budget-lock:${key}`;
    const leaseMs = Math.max(2_000, options?.leaseMs ?? 15_000);
    const maxWaitMs = Math.max(500, options?.maxWaitMs ?? 8_000);
    const deadline = Date.now() + maxWaitMs;

    let lease = await tryAcquireRateSlot({
      slotKey,
      accountHash: key,
      poolName: "__budget_lock__",
      nowIso: new Date().toISOString(),
      leaseUntilIso: new Date(Date.now() + leaseMs).toISOString(),
    });
    while (!lease) {
      if (Date.now() > deadline) {
        throw new Error(
          "Mangools budget reservation lock is busy across concurrent workers; refusing to risk overspend.",
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 35));
      lease = await tryAcquireRateSlot({
        slotKey,
        accountHash: key,
        poolName: "__budget_lock__",
        nowIso: new Date().toISOString(),
        leaseUntilIso: new Date(Date.now() + leaseMs).toISOString(),
      });
    }

    try {
      return await action();
    } finally {
      await releaseRateSlot({
        slotKey,
        epoch: lease.epoch,
        freeAtIso: new Date().toISOString(),
        windowStartedAt: lease.windowStartedAt,
        windowCount: lease.windowCount,
      });
    }
  } finally {
    releaseLocal?.();
  }
}

/**
 * Read active (non-expired, `status='reserved'`) D1 batch-hold units for an
 * account (and optionally scoped to an organization), excluding one hold id.
 */
export async function getActiveBatchHoldUnitsFromStore(input: {
  accountHash: string;
  organizationId?: string | null;
  excludeHoldId?: string | null;
  now?: Date;
}): Promise<number> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    let sum = 0;
    for (const row of memReservations.values()) {
      if (row.accountHash !== input.accountHash) continue;
      if (input.organizationId && row.organizationId !== input.organizationId) {
        continue;
      }
      if (
        !row.requestFingerprint.startsWith(
          MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX,
        )
      ) {
        continue;
      }
      if (input.excludeHoldId && row.id === input.excludeHoldId) continue;
      if (row.status === "reserved" && row.expiresAt > nowIso) {
        sum += row.reservedUnits;
      }
    }
    return sum;
  }

  const { mangoolsQuotaReservations } = getTables();
  const conditions = [
    eq(mangoolsQuotaReservations.accountHash, input.accountHash),
    eq(mangoolsQuotaReservations.status, "reserved"),
    gt(mangoolsQuotaReservations.expiresAt, nowIso),
    like(
      mangoolsQuotaReservations.requestFingerprint,
      `${MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX}%`,
    ),
  ];
  if (input.organizationId) {
    conditions.push(
      eq(mangoolsQuotaReservations.organizationId, input.organizationId),
    );
  }
  if (input.excludeHoldId) {
    conditions.push(ne(mangoolsQuotaReservations.id, input.excludeHoldId));
  }

  const rows = await activeDb
    .select({ reservedUnits: mangoolsQuotaReservations.reservedUnits })
    .from(mangoolsQuotaReservations)
    .where(and(...conditions));

  return rows.reduce((sum, r) => sum + Math.max(0, r.reservedUnits ?? 0), 0);
}

/**
 * Read currently reserved units on a specific active D1 batch hold row for the
 * given organization, physical account, and pool. Returns 0 when absent or
 * already settled/expired.
 */
export async function getOwnBatchHoldReservedUnits(input: {
  holdId: string;
  organizationId: string;
  accountHash: string;
  poolName: MangoolsQuotaPool;
  now?: Date;
}): Promise<number> {
  const nowIso = (input.now ?? new Date()).toISOString();
  const activeDb = await getActiveDb();

  if (!activeDb) {
    const existing = memReservations.get(input.holdId);
    if (
      !existing ||
      existing.organizationId !== input.organizationId ||
      existing.accountHash !== input.accountHash ||
      existing.poolName !== input.poolName ||
      existing.status !== "reserved" ||
      existing.expiresAt <= nowIso ||
      !existing.requestFingerprint.startsWith(
        MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX,
      )
    ) {
      return 0;
    }
    return Math.max(0, existing.reservedUnits);
  }

  const { mangoolsQuotaReservations } = getTables();
  const rows = await activeDb
    .select({ reservedUnits: mangoolsQuotaReservations.reservedUnits })
    .from(mangoolsQuotaReservations)
    .where(
      and(
        eq(mangoolsQuotaReservations.id, input.holdId),
        eq(mangoolsQuotaReservations.organizationId, input.organizationId),
        eq(mangoolsQuotaReservations.accountHash, input.accountHash),
        eq(mangoolsQuotaReservations.poolName, input.poolName),
        eq(mangoolsQuotaReservations.status, "reserved"),
        gt(mangoolsQuotaReservations.expiresAt, nowIso),
        like(
          mangoolsQuotaReservations.requestFingerprint,
          `${MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX}%`,
        ),
      ),
    )
    .limit(1);

  return Math.max(0, rows[0]?.reservedUnits ?? 0);
}

/**
 * Transfer `deltaUnits` out of a D1 batch-hold row when a child step reservation
 * takes ownership of those units. Returns the number of units transferred (0 if
 * the hold row does not exist in D1 or is already settled).
 */
export async function transferBatchHoldReservationUnits(input: {
  holdId: string;
  deltaUnits: number;
  nowIso: string;
}): Promise<number> {
  const delta = Math.max(0, Math.floor(input.deltaUnits));
  if (delta === 0) return 0;
  const activeDb = await getActiveDb();

  if (!activeDb) {
    const existing = memReservations.get(input.holdId);
    if (
      !existing ||
      existing.status !== "reserved" ||
      !existing.requestFingerprint.startsWith(
        MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX,
      )
    ) {
      return 0;
    }
    const taken = Math.min(existing.reservedUnits, delta);
    existing.reservedUnits = Math.max(0, existing.reservedUnits - taken);
    if (existing.reservedUnits === 0) {
      existing.status = "released";
      existing.verifiedUnits = 0;
    }
    existing.updatedAt = input.nowIso;
    return taken;
  }

  const { mangoolsQuotaReservations } = getTables();
  const rows = await activeDb
    .select({
      id: mangoolsQuotaReservations.id,
      reservedUnits: mangoolsQuotaReservations.reservedUnits,
      status: mangoolsQuotaReservations.status,
      requestFingerprint: mangoolsQuotaReservations.requestFingerprint,
    })
    .from(mangoolsQuotaReservations)
    .where(eq(mangoolsQuotaReservations.id, input.holdId))
    .limit(1);

  const row = rows[0];
  if (
    !row ||
    row.status !== "reserved" ||
    !row.requestFingerprint.startsWith(MANGOOLS_BATCH_HOLD_FINGERPRINT_PREFIX)
  ) {
    return 0;
  }

  const taken = Math.min(Math.max(0, row.reservedUnits), delta);
  const remaining = Math.max(0, row.reservedUnits - taken);
  if (remaining === 0) {
    await activeDb
      .update(mangoolsQuotaReservations)
      .set({
        reservedUnits: 0,
        verifiedUnits: 0,
        status: "released",
        errorMessage: "Batch hold units transferred to child reservations",
        updatedAt: input.nowIso,
      })
      .where(
        and(
          eq(mangoolsQuotaReservations.id, input.holdId),
          eq(mangoolsQuotaReservations.status, "reserved"),
        ),
      );
  } else {
    await activeDb
      .update(mangoolsQuotaReservations)
      .set({
        reservedUnits: remaining,
        updatedAt: input.nowIso,
      })
      .where(
        and(
          eq(mangoolsQuotaReservations.id, input.holdId),
          eq(mangoolsQuotaReservations.status, "reserved"),
        ),
      );
  }
  return taken;
}

/**
 * Release remaining unused units of a D1 batch-hold row on batch completion.
 */
export async function releaseBatchHoldReservationRow(input: {
  holdId: string;
  reason?: string;
  nowIso: string;
}): Promise<void> {
  const activeDb = await getActiveDb();
  if (!activeDb) {
    const existing = memReservations.get(input.holdId);
    if (existing && existing.status === "reserved") {
      existing.status = "released";
      existing.reservedUnits = 0;
      existing.verifiedUnits = 0;
      existing.errorMessage = input.reason ?? "Batch hold released";
      existing.updatedAt = input.nowIso;
    }
    return;
  }

  const { mangoolsQuotaReservations } = getTables();
  await activeDb
    .update(mangoolsQuotaReservations)
    .set({
      status: "released",
      reservedUnits: 0,
      verifiedUnits: 0,
      errorMessage: input.reason ?? "Batch hold released",
      updatedAt: input.nowIso,
    })
    .where(
      and(
        eq(mangoolsQuotaReservations.id, input.holdId),
        eq(mangoolsQuotaReservations.status, "reserved"),
      ),
    );
}
