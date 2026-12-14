import { z } from "zod";

const BATCH_HOLD_TTL_SECONDS = 900;
const BATCH_HOLD_ENTRY_TTL_MS = 10 * 60 * 1000;
const BATCH_HOLD_CAS_ATTEMPTS = 6;

/**
 * One Mangools selective-enrichment batch hold.
 *
 * `totalUnits` is the authorized worst-case batch cost; `pendingUnits` is the
 * worst-case portion NOT yet accounted in D1 `mangools_quota_reservations`.
 * Batch steps transfer units out of `pendingUnits` on settlement (commit /
 * uncertain / reconciled), so `pendingUnits + in-flight D1 rows` always equals
 * the authorized worst case: external single-shot operations and previews sum
 * `pendingUnits` on top of the D1 spend summary and never double-count step
 * progress, while batch steps exclude their own hold via `excludeHoldId`.
 */
type BatchHoldEntry = {
  totalUnits: number;
  pendingUnits: number;
  expiresAtMs: number;
};

type BatchHoldState = {
  holds: Record<string, BatchHoldEntry>;
  updatedAt: string;
};

const batchHoldEntrySchema = z
  .object({
    totalUnits: z.number().int().min(0).optional(),
    pendingUnits: z.number().int().min(0).optional(),
    /** Legacy entries persisted before step-level settlement existed. */
    units: z.number().int().min(0).optional(),
    expiresAtMs: z.number(),
  })
  .transform((entry) => {
    const total = entry.totalUnits ?? entry.units ?? 0;
    return {
      totalUnits: total,
      pendingUnits: Math.min(total, entry.pendingUnits ?? total),
      expiresAtMs: entry.expiresAtMs,
    };
  });

const batchHoldStateSchema = z.object({
  holds: z.record(z.string(), batchHoldEntrySchema),
  updatedAt: z.string(),
});

/**
 * In-memory fallback ONLY for runtimes without an R2 CAS binding (isolated
 * unit tests). Whenever R2 CAS IS available it is authoritative: reads never
 * fall back to this map and never silently swallow transport errors.
 */
const pendingMangoolsBatchUnits = new Map<
  string,
  Map<string, BatchHoldEntry>
>();

export type R2CasModule = {
  getCachedWithEtag: (
    key: string,
  ) => Promise<{ data: unknown; etag: string | null }>;
  putCachedIfMatch: <T>(
    key: string,
    data: T,
    ttlSeconds: number,
    expectedEtag: string | null,
  ) => Promise<boolean>;
};

/**
 * Feature-detect CAS helpers so partial Vitest mocks of `r2-cache` (which only
 * implement get/set) degrade to in-memory state instead of crashing.
 */
export async function loadR2Cas(): Promise<R2CasModule | null> {
  try {
    const mod = await import("@/server/lib/r2-cache");
    if (
      typeof mod.getCachedWithEtag === "function" &&
      typeof mod.putCachedIfMatch === "function"
    ) {
      return mod;
    }
  } catch {
    // R2 optional in isolated unit tests
  }
  return null;
}

/** Whether an authoritative R2 ETag-CAS binding is available in this runtime. */
export async function hasR2Cas(): Promise<boolean> {
  return (await loadR2Cas()) !== null;
}

export function resetMangoolsBatchHoldFallback(): void {
  pendingMangoolsBatchUnits.clear();
}

function batchHoldCacheKey(
  organizationId: string,
  accountHash: string,
): string {
  return `selective:batch_hold:org=${organizationId}:acct=${accountHash}`;
}

function memoryKey(organizationId: string, accountHash: string): string {
  return `${organizationId}:${accountHash}`;
}

function pruneBatchHold(
  state: BatchHoldState,
  now = Date.now(),
): BatchHoldState {
  const holds: BatchHoldState["holds"] = {};
  for (const [id, hold] of Object.entries(state.holds)) {
    if (hold.expiresAtMs > now) holds[id] = hold;
  }
  return { holds, updatedAt: new Date(now).toISOString() };
}

function pruneMemoryHolds(
  entries: Map<string, BatchHoldEntry>,
  now = Date.now(),
): void {
  for (const [id, hold] of entries) {
    if (hold.expiresAtMs <= now) entries.delete(id);
  }
}

function sumBatchHoldUnits(
  state: BatchHoldState,
  excludeHoldId?: string | null,
): number {
  return Object.entries(state.holds).reduce(
    (sum, [id, hold]) => sum + (id === excludeHoldId ? 0 : hold.pendingUnits),
    0,
  );
}

/**
 * Read the active (non-expired) batch-hold state. Fails closed: when the R2
 * CAS binding is available, transport errors propagate — the caller must never
 * fall back to process-local state, which would break distributed accounting.
 */
async function readPrunedBatchHoldState(
  organizationId: string,
  accountHash: string,
): Promise<BatchHoldState | null> {
  const cas = await loadR2Cas();
  if (!cas) {
    const entries = pendingMangoolsBatchUnits.get(
      memoryKey(organizationId, accountHash),
    );
    if (!entries) return { holds: {}, updatedAt: new Date().toISOString() };
    pruneMemoryHolds(entries);
    return {
      holds: Object.fromEntries(entries),
      updatedAt: new Date().toISOString(),
    };
  }
  const cached = await cas.getCachedWithEtag(
    batchHoldCacheKey(organizationId, accountHash),
  );
  if (cached.data === null) {
    return { holds: {}, updatedAt: new Date().toISOString() };
  }
  const parsed = batchHoldStateSchema.safeParse(cached.data);
  if (!parsed.success) {
    // Unparseable state: treat as no held units but do not fabricate errors;
    // acquire loops re-read under CAS anyway.
    return { holds: {}, updatedAt: new Date().toISOString() };
  }
  return pruneBatchHold(parsed.data);
}

/**
 * Total worst-case units still pending in active Mangools selective-batch
 * holds for this account, optionally excluding one hold (the caller's own
 * batch converts its pending units to D1 reservations step by step).
 * Fails closed on R2 CAS transport errors.
 */
export async function getActiveMangoolsBatchHoldUnits(input: {
  organizationId: string;
  accountHash: string;
  excludeHoldId?: string | null;
}): Promise<number> {
  const state = await readPrunedBatchHoldState(
    input.organizationId,
    input.accountHash,
  );
  if (!state) return 0;
  return sumBatchHoldUnits(state, input.excludeHoldId ?? null);
}

/**
 * Total units held by all active Mangools batches for this account.
 * Fails closed on R2 CAS transport errors.
 */
export async function getPendingSelectiveMangoolsBatchUnits(
  organizationId: string,
  accountHash: string,
): Promise<number> {
  return getActiveMangoolsBatchHoldUnits({
    organizationId,
    accountHash,
  });
}

export type MangoolsBatchHoldHandle = {
  /** Stable id of this batch hold; pass as `excludeSelectiveBatchHoldId` so the batch's own steps do not double-count its pending units. */
  holdId: string;
  release: () => Promise<void>;
};

async function releaseSelectiveMangoolsBatchHold(
  key: string,
  holdId: string,
  memoryEntries?: Map<string, BatchHoldEntry>,
): Promise<void> {
  if (memoryEntries) {
    memoryEntries.delete(holdId);
    return;
  }
  const cas = await loadR2Cas();
  if (!cas) return;
  for (let attempt = 0; attempt < BATCH_HOLD_CAS_ATTEMPTS; attempt++) {
    try {
      const cached = await cas.getCachedWithEtag(key);
      if (cached.data === null) return;
      const parsed = batchHoldStateSchema.safeParse(cached.data);
      if (!parsed.success || !parsed.data.holds[holdId]) return;
      const state = pruneBatchHold(parsed.data);
      delete state.holds[holdId];
      state.updatedAt = new Date().toISOString();
      const written = await cas.putCachedIfMatch(
        key,
        state,
        BATCH_HOLD_TTL_SECONDS,
        cached.etag,
      );
      if (written) return;
    } catch {
      // Fail closed (conservative): an unreleasable hold keeps its budget
      // reserved until the 10-minute TTL instead of lying about freed units.
      return;
    }
  }
}

/**
 * Transfer settled step units out of a batch hold: after a step's D1
 * reservation is committed / uncertain / reconciled, its worst-case units move
 * from the R2 `pendingUnits` hold to the durable D1 quota accounting so
 * concurrent single-shot lookups count each unit exactly once. Released steps
 * must NOT be settled — the hold keeps their budget reserved instead.
 *
 * Best-effort with CAS retries: an unreleasable/decrement-failed hold stays
 * over-reserved (conservative) until TTL or batch release rather than
 * corrupting the already-settled step outcome with a spurious error.
 */
export async function settleMangoolsBatchHoldUnits(input: {
  organizationId: string;
  accountHash: string;
  holdId: string;
  units: number;
}): Promise<void> {
  const units = Math.max(0, Math.floor(input.units));
  if (units === 0) return;
  const cas = await loadR2Cas();
  const key = batchHoldCacheKey(input.organizationId, input.accountHash);
  if (!cas) {
    const entries = pendingMangoolsBatchUnits.get(
      memoryKey(input.organizationId, input.accountHash),
    );
    const hold = entries?.get(input.holdId);
    if (hold) {
      hold.pendingUnits = Math.max(0, hold.pendingUnits - units);
    }
    return;
  }
  for (let attempt = 0; attempt < BATCH_HOLD_CAS_ATTEMPTS; attempt++) {
    try {
      const cached = await cas.getCachedWithEtag(key);
      if (cached.data === null) return;
      const parsed = batchHoldStateSchema.safeParse(cached.data);
      if (!parsed.success || !parsed.data.holds[input.holdId]) return;
      const state = pruneBatchHold(parsed.data);
      const hold = state.holds[input.holdId];
      if (!hold) return;
      hold.pendingUnits = Math.max(0, hold.pendingUnits - units);
      state.updatedAt = new Date().toISOString();
      const written = await cas.putCachedIfMatch(
        key,
        state,
        BATCH_HOLD_TTL_SECONDS,
        cached.etag,
      );
      if (written) return;
    } catch (err) {
      console.warn(
        `[selective-batch] hold settlement for ${input.holdId} failed; keeping the worst-case hold (conservative): ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
  }
  console.warn(
    `[selective-batch] hold settlement for ${input.holdId} lost ${BATCH_HOLD_CAS_ATTEMPTS} CAS attempts; keeping the worst-case hold (conservative).`,
  );
}

/** Reserve worst-case units for a Mangools batch using R2 ETag CAS. */
export async function acquireSelectiveMangoolsBatchReservation(
  organizationId: string,
  accountHash: string,
  units: number,
  maxAllowedRemaining: number,
): Promise<MangoolsBatchHoldHandle> {
  const cas = await loadR2Cas();
  const key = batchHoldCacheKey(organizationId, accountHash);
  const holdId = crypto.randomUUID();

  if (!cas) {
    const memoryEntries =
      pendingMangoolsBatchUnits.get(memoryKey(organizationId, accountHash)) ??
      new Map<string, BatchHoldEntry>();
    pendingMangoolsBatchUnits.set(
      memoryKey(organizationId, accountHash),
      memoryEntries,
    );
    pruneMemoryHolds(memoryEntries);
    const current = [...memoryEntries.values()].reduce(
      (sum, hold) => sum + hold.pendingUnits,
      0,
    );
    if (current + units > maxAllowedRemaining) {
      throw new Error(
        `Concurrent Mangools enrichment batch would exceed remaining budget (${current} pending + ${units} requested > ${maxAllowedRemaining} remaining).`,
      );
    }
    memoryEntries.set(holdId, {
      totalUnits: units,
      pendingUnits: units,
      expiresAtMs: Date.now() + BATCH_HOLD_ENTRY_TTL_MS,
    });
    let released = false;
    return {
      holdId,
      release: async () => {
        if (released) return;
        released = true;
        memoryEntries.delete(holdId);
      },
    };
  }

  for (let attempt = 0; attempt < BATCH_HOLD_CAS_ATTEMPTS; attempt++) {
    const cached = await cas.getCachedWithEtag(key);
    const parsed =
      cached.data === null ? null : batchHoldStateSchema.safeParse(cached.data);
    const fresh = parsed?.success
      ? pruneBatchHold(parsed.data)
      : { holds: {}, updatedAt: new Date().toISOString() };
    const current = sumBatchHoldUnits(fresh);
    if (current + units > maxAllowedRemaining) {
      throw new Error(
        `Concurrent Mangools enrichment batch would exceed remaining budget (${current} pending + ${units} requested > ${maxAllowedRemaining} remaining).`,
      );
    }
    fresh.holds[holdId] = {
      totalUnits: units,
      pendingUnits: units,
      expiresAtMs: Date.now() + BATCH_HOLD_ENTRY_TTL_MS,
    };
    fresh.updatedAt = new Date().toISOString();
    const written = await cas.putCachedIfMatch(
      key,
      fresh,
      BATCH_HOLD_TTL_SECONDS,
      cached.data === null ? null : cached.etag,
    );
    if (written) {
      let released = false;
      return {
        holdId,
        release: async () => {
          if (released) return;
          released = true;
          await releaseSelectiveMangoolsBatchHold(key, holdId);
        },
      };
    }
  }

  throw new Error(
    "Could not reserve the Mangools enrichment batch after repeated concurrent updates; retry shortly.",
  );
}
