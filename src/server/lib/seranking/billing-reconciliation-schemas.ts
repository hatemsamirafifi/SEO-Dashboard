/**
 * Shared Zod schemas, types, storage resolution, and in-memory CAS seam for
 * SE Ranking durable billing reconciliation.
 */
import { z } from "zod";
import { SeRankingCreditExhaustedError } from "./errors";

export const BILLING_RECONCILIATION_TTL_SECONDS = 40 * 24 * 60 * 60;
export const BILLING_RECONCILIATION_CAS_ATTEMPTS = 6;
export const MAX_PROCESSED_EVENT_KEYS = 200;
export const MAX_STATUS_HISTORY = 50;

export const SE_RANKING_BILLING_RECONCILIATION_STATUSES = [
  "reconciled_immediate_match",
  "delayed_metering_pending",
  "partial_deduction_pending",
  "reconciled_delayed_match",
  "unexpected_over_consumption",
  "concurrent_activity_conflict",
  "expired_subscription_blocked",
  "credential_rotated_isolated",
  "unknown_billing_state",
] as const;

export type SeRankingBillingReconciliationStatus =
  (typeof SE_RANKING_BILLING_RECONCILIATION_STATUSES)[number];

/**
 * Explicit three-state concurrent-activity attribution. `"unknown"` is a real,
 * first-class state: it must never be coerced into `"confirmed_present"` or
 * `"confirmed_none"` because doing so could falsely clear a protective block.
 */
export const CONCURRENT_ACTIVITY_STATUSES = [
  "confirmed_none",
  "confirmed_present",
  "unknown",
] as const;

export type ConcurrentActivityStatus =
  (typeof CONCURRENT_ACTIVITY_STATUSES)[number];

/**
 * Resolve the explicit three-state attribution with backwards compatibility:
 * - explicit `concurrentActivityStatus` always wins;
 * - legacy `otherConcurrentActivityObserved: true` => `"confirmed_present"`;
 * - legacy `otherConcurrentActivityObserved: false` => `"confirmed_none"`;
 * - omitted => `omittedStatus` (callers that predate the field keep their
 *   existing behavior, while aggregate-baseline adoption passes `"unknown"`).
 */
export function resolveConcurrentActivityStatus(
  event: {
    concurrentActivityStatus?: ConcurrentActivityStatus | undefined;
    otherConcurrentActivityObserved?: boolean | undefined;
  },
  omittedStatus: ConcurrentActivityStatus = "confirmed_none",
): ConcurrentActivityStatus {
  if (event.concurrentActivityStatus !== undefined) {
    return event.concurrentActivityStatus;
  }
  if (event.otherConcurrentActivityObserved === true) {
    return "confirmed_present";
  }
  if (event.otherConcurrentActivityObserved === false) {
    return "confirmed_none";
  }
  return omittedStatus;
}

/** Unresolved statuses whose late exact confirmation is a `reconciled_delayed_match`. */
export const UNRESOLVED_PENDING_STATUSES: readonly SeRankingBillingReconciliationStatus[] =
  [
    "delayed_metering_pending",
    "partial_deduction_pending",
    "unknown_billing_state",
    "concurrent_activity_conflict",
    "expired_subscription_blocked",
  ];

const statusSchema = z.enum(SE_RANKING_BILLING_RECONCILIATION_STATUSES);
const statusHistoryEntrySchema = z.object({
  status: statusSchema,
  at: z.string().min(1),
  eventKey: z.string().nullable(),
});

export const billingReconciliationRecordSchema = z.object({
  version: z.literal(1),
  organizationId: z.string().min(1),
  /** Canonical billing account key (shared subscription or verified credential fingerprint). */
  accountKey: z.string().min(1),
  billingAccountKey: z.string().min(1).optional(),
  knownCredentialFingerprints: z.array(z.string().min(1)).optional(),
  monthKey: z.string().regex(/^\d{4}-\d{2}$/u),
  /** Conservatively committed local spend; never reduced by ambiguous evidence. */
  committedLocalSpend: z.number().int().min(0),
  resolved: z.boolean(),
  lastStatus: statusSchema,
  /** Latest observed upstream deduction evidence (negative drift kept verbatim). */
  observedUpstreamDeduction: z.number().int().nullable(),
  /** Idempotency keys: `evt:<reconciliationEventId>` or `runstage:<runId>:<stage>`. */
  processedEventKeys: z.array(z.string().min(1)),
  protectiveBlockReason: z.string().nullable(),
  protectiveBlockedAt: z.string().nullable(),
  /** Last explicit three-state attribution (older records omit it). */
  lastConcurrentActivityStatus: z.enum(CONCURRENT_ACTIVITY_STATUSES).optional(),
  statusHistory: z.array(statusHistoryEntrySchema),
  updatedAt: z.string().min(1),
});

export type SeRankingBillingReconciliationRecord = z.infer<
  typeof billingReconciliationRecordSchema
>;

export const billingReconciliationEventSchema = z
  .object({
    organizationId: z.string().min(1),
    accountKey: z.string().min(1),
    billingAccountKey: z.string().min(1).optional(),
    monthKey: z
      .string()
      .regex(/^\d{4}-\d{2}$/u)
      .optional(),
    reconciliationEventId: z.string().min(1).nullable().optional(),
    runId: z.string().min(1).nullable().optional(),
    stage: z.string().min(1).nullable().optional(),
    /** Presenting credential fingerprint; mismatch without shared billingAccountKey => credential_rotated_isolated. */
    credentialFingerprint: z.string().min(1).nullable().optional(),
    /** Conservatively committed local spend this reconciliation verifies (e.g. 528). */
    expectedCommittedSpend: z.number().int().min(0),
    /** Verified upstream deduction; `null` means missing balance evidence. */
    observedConsumed: z.number().int().nullable(),
    subscriptionStatus: z.enum([
      "active",
      "inactive",
      "expired",
      "disabled",
      "unknown",
    ]),
    /**
     * Explicit attribution. When omitted, legacy `otherConcurrentActivityObserved`
     * (or the caller's historical default) is used for backwards compatibility.
     */
    concurrentActivityStatus: z.enum(CONCURRENT_ACTIVITY_STATUSES).optional(),
    otherConcurrentActivityObserved: z.boolean().optional(),
  })
  .refine(
    (event) =>
      (event.reconciliationEventId ?? null) !== null ||
      ((event.runId ?? null) !== null && (event.stage ?? null) !== null),
    {
      message:
        "reconciliationEventId or (runId and stage) is required so replays cannot double-charge or double-release",
    },
  );

export type SeRankingBillingReconciliationEvent = z.infer<
  typeof billingReconciliationEventSchema
>;

export const billingReconciliationScopeSchema = z.object({
  organizationId: z.string().min(1),
  accountKey: z.string().min(1),
  billingAccountKey: z.string().min(1).optional(),
  credentialFingerprint: z.string().min(1).optional(),
  monthKey: z
    .string()
    .regex(/^\d{4}-\d{2}$/u)
    .optional(),
});

export type BillingReconciliationStorage = {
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

export type InMemoryBillingReconciliationStorage =
  BillingReconciliationStorage & {
    reset: () => void;
  };

/**
 * Isolated in-memory ETag-CAS storage with real R2 CAS semantics (fresh
 * copies per read, etag-conflict rejection).
 */
export function createInMemoryBillingReconciliationStorage(): InMemoryBillingReconciliationStorage {
  const store = new Map<string, { data: unknown; etag: string }>();
  let etagSequence = 0;
  return {
    reset: () => store.clear(),
    getCachedWithEtag: async (key) => {
      const entry = store.get(key);
      return entry
        ? { data: structuredClone(entry.data), etag: entry.etag }
        : { data: null, etag: null };
    },
    putCachedIfMatch: async (key, data, _ttlSeconds, expectedEtag) => {
      const existing = store.get(key);
      const matches =
        expectedEtag === null
          ? existing === undefined
          : existing !== undefined && existing.etag === expectedEtag;
      if (!matches) return false;
      etagSequence += 1;
      store.set(key, {
        data: structuredClone(data),
        etag: `inmem_${etagSequence}`,
      });
      return true;
    },
  };
}

/** In-memory fallback ONLY for runtimes without an R2 CAS binding. */
const billingReconciliationFallback =
  createInMemoryBillingReconciliationStorage();

/** Isolated test helper: clears the in-memory fallback store only. */
export function resetBillingReconciliationFallback(): void {
  billingReconciliationFallback.reset();
}

function isBooleanProbe(value: unknown): value is () => boolean {
  return typeof value === "function";
}

function moduleReportsUsableR2Binding(
  mod: Partial<BillingReconciliationStorage> & { hasR2Binding?: unknown },
): boolean {
  let bindingCheck: unknown;
  try {
    bindingCheck = mod.hasR2Binding;
  } catch {
    return true;
  }
  return !isBooleanProbe(bindingCheck) || bindingCheck();
}

/** Feature-detect the R2 ETag-CAS binding exactly like `selective-enrichment-ledger`. */
export async function loadBillingReconciliationCas(): Promise<BillingReconciliationStorage | null> {
  try {
    const mod =
      (await import("@/server/lib/r2-cache")) as Partial<BillingReconciliationStorage> & {
        hasR2Binding?: unknown;
      };
    const { getCachedWithEtag, putCachedIfMatch } = mod;
    if (
      typeof getCachedWithEtag === "function" &&
      typeof putCachedIfMatch === "function" &&
      moduleReportsUsableR2Binding(mod)
    ) {
      return {
        getCachedWithEtag: getCachedWithEtag.bind(mod),
        putCachedIfMatch: putCachedIfMatch.bind(mod),
      };
    }
  } catch {
    // R2 optional in isolated unit tests
  }
  return null;
}

let forcedNonTestRuntime: boolean | null = null;

/**
 * Test seam for simulating a production runtime (without Vitest env markers)
 * so unit tests can assert missing-R2 fail-closed behavior deterministically.
 */
export function setForceNonTestRuntimeForTesting(value: boolean | null): void {
  forcedNonTestRuntime = value;
}

export function isNonTestRuntime(): boolean {
  if (forcedNonTestRuntime !== null) return forcedNonTestRuntime;
  if (typeof process === "undefined") return true;
  const env = process.env;
  if (!env) return true;
  return !env.VITEST && !env.VITEST_WORKER_ID && env.NODE_ENV !== "test";
}

/** Resolve explicit seam > R2 CAS binding > (fail-closed throw | in-memory fallback in tests). */
export async function resolveBillingReconciliationStorage(
  storage: BillingReconciliationStorage | undefined,
  requireDurableStorage: boolean,
): Promise<BillingReconciliationStorage> {
  if (storage) return storage;
  const cas = await loadBillingReconciliationCas();
  if (cas) return cas;
  if (requireDurableStorage || isNonTestRuntime()) {
    throw new SeRankingCreditExhaustedError(
      "SE Ranking billing reconciliation requires durable storage (explicit storage seam or an R2 CAS binding); failing closed instead of falling back to process-local in-memory state.",
    );
  }
  return billingReconciliationFallback;
}
