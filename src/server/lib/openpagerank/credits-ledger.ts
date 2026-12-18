/**
 * Durable quota ledger schema, key derivation, storage resolution, and
 * summary/plan-tier helpers for Open Page Rank.
 */
import { z } from "zod";
import {
  getCachedWithEtag,
  hasR2Binding,
  putCachedIfMatch,
} from "@/server/lib/r2-cache";
import { OpenPageRankError, type OpenPageRankPlanTier } from "./types";

export const OPR_QUOTA_TTL_SECONDS = 45 * 24 * 60 * 60;
export const CAS_ATTEMPTS = 8;

export type OpenPageRankCasStorage = {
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

const oprReservationSchema = z.object({
  reservationId: z.string().min(1),
  estimatedUnits: z.number().int().min(0),
  status: z.enum(["reserved", "committed", "degraded", "released"]),
  createdAt: z.string().min(1),
  reason: z.string().nullable().optional(),
});

const oprQuotaLedgerSchema = z.object({
  version: z.literal(1),
  organizationId: z.string().min(1),
  accountFingerprint: z.string().min(1),
  monthKey: z.string().regex(/^\d{4}-\d{2}$/u),
  committedUnits: z.number().int().min(0),
  degradedUnits: z.number().int().min(0),
  lastProviderUsed: z.number().int().min(0).nullable(),
  lastProviderRemaining: z.number().int().min(0).nullable(),
  lastProviderTier: z.string().nullable(),
  recentRequestTimestampsMs: z.array(z.number().int().nonnegative()),
  blockedUntilMs: z.number().int().nonnegative().nullable(),
  reservations: z.array(oprReservationSchema),
  updatedAt: z.string().min(1),
});

export type OpenPageRankQuotaLedger = z.infer<typeof oprQuotaLedgerSchema>;

function isTestRuntime(): boolean {
  return (
    typeof process !== "undefined" &&
    (process.env.NODE_ENV === "test" ||
      process.env.VITEST === "true" ||
      Boolean(process.env.VITEST_POOL_ID))
  );
}

export function createInMemoryOpenPageRankStorage(): OpenPageRankCasStorage {
  const store = new Map<string, { data: unknown; etag: string }>();
  let seq = 0;
  return {
    async getCachedWithEtag(key) {
      const hit = store.get(key);
      return hit
        ? { data: structuredClone(hit.data), etag: hit.etag }
        : { data: null, etag: null };
    },
    async putCachedIfMatch(key, data, _ttlSeconds, expectedEtag) {
      const existing = store.get(key) ?? null;
      if (
        expectedEtag === null
          ? existing !== null
          : !existing || existing.etag !== expectedEtag
      ) {
        return false;
      }
      seq += 1;
      store.set(key, { data: structuredClone(data), etag: `mem_${seq}` });
      return true;
    },
  };
}

const fallbackTestStorage = createInMemoryOpenPageRankStorage();

export function resolveStorage(
  custom?: OpenPageRankCasStorage,
): OpenPageRankCasStorage {
  if (custom) return custom;
  if (hasR2Binding()) {
    return { getCachedWithEtag, putCachedIfMatch };
  }
  if (isTestRuntime()) return fallbackTestStorage;
  throw new OpenPageRankError(
    "QUOTA_EXHAUSTED",
    "Open Page Rank quota control requires durable R2 CAS storage; failing closed instead of using volatile memory.",
  );
}

export async function fingerprintOpenPageRankKey(
  apiKey: string,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(apiKey.trim()),
  );
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `opr_${hex.slice(0, 16)}`;
}

export function oprQuotaLedgerKey(
  organizationId: string,
  accountFingerprint: string,
  monthKey: string,
): string {
  return `opr:quota:v1:org=${organizationId}:acct=${accountFingerprint}:month=${monthKey}`;
}

export function currentMonthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

export function emptyLedger(
  organizationId: string,
  accountFingerprint: string,
  monthKey: string,
  now: Date,
): OpenPageRankQuotaLedger {
  return {
    version: 1,
    organizationId,
    accountFingerprint,
    monthKey,
    committedUnits: 0,
    degradedUnits: 0,
    lastProviderUsed: null,
    lastProviderRemaining: null,
    lastProviderTier: null,
    recentRequestTimestampsMs: [],
    blockedUntilMs: null,
    reservations: [],
    updatedAt: now.toISOString(),
  };
}

export function parseLedger(
  raw: unknown,
  organizationId: string,
  accountFingerprint: string,
  monthKey: string,
): OpenPageRankQuotaLedger {
  const parsed = oprQuotaLedgerSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.organizationId !== organizationId ||
    parsed.data.accountFingerprint !== accountFingerprint ||
    parsed.data.monthKey !== monthKey
  ) {
    throw new OpenPageRankError(
      "DEGRADED_METERING",
      "Open Page Rank durable quota ledger failed validation; failing closed.",
    );
  }
  return parsed.data;
}

export function sumReservedUnits(ledger: OpenPageRankQuotaLedger): number {
  return ledger.reservations
    .filter((r) => r.status === "reserved")
    .reduce((sum, r) => sum + r.estimatedUnits, 0);
}

export function normalizePlanTier(
  rawTier: string | null | undefined,
): OpenPageRankPlanTier {
  const norm = rawTier?.trim().toLowerCase() ?? "";
  if (
    norm === "free" ||
    norm === "bronze" ||
    norm === "silver" ||
    norm === "gold" ||
    norm === "platinum"
  ) {
    return norm;
  }
  return "unknown";
}

export async function getOpenPageRankQuotaSummary(input: {
  organizationId: string;
  accountFingerprint: string;
  storage?: OpenPageRankCasStorage;
  now?: Date;
}): Promise<{
  monthKey: string;
  committedUnits: number;
  degradedUnits: number;
  reservedUnits: number;
  effectiveMonthlyExposure: number;
  lastProviderUsed: number | null;
  lastProviderRemaining: number | null;
}> {
  const now = input.now ?? new Date();
  const monthKey = currentMonthKey(now);
  const storage = resolveStorage(input.storage);
  const key = oprQuotaLedgerKey(
    input.organizationId,
    input.accountFingerprint,
    monthKey,
  );
  const cached = await storage.getCachedWithEtag(key);
  if (cached.data === null) {
    return {
      monthKey,
      committedUnits: 0,
      degradedUnits: 0,
      reservedUnits: 0,
      effectiveMonthlyExposure: 0,
      lastProviderUsed: null,
      lastProviderRemaining: null,
    };
  }
  const ledger = parseLedger(
    cached.data,
    input.organizationId,
    input.accountFingerprint,
    monthKey,
  );
  const reservedUnits = sumReservedUnits(ledger);
  const confirmed = Math.max(
    ledger.committedUnits + ledger.degradedUnits,
    ledger.lastProviderUsed ?? 0,
  );
  return {
    monthKey,
    committedUnits: ledger.committedUnits,
    degradedUnits: ledger.degradedUnits,
    reservedUnits,
    effectiveMonthlyExposure: confirmed + reservedUnits,
    lastProviderUsed: ledger.lastProviderUsed,
    lastProviderRemaining: ledger.lastProviderRemaining,
  };
}
