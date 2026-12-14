/**
 * Durable account-scoped SE Ranking billing reconciliation ledger (Phase 4E).
 *
 * Offline, zero-HTTP durable store that classifies upstream credit-deduction
 * evidence against conservatively committed local spend (e.g. the 528-credit
 * Phase 4C pilot) and persists a fail-closed protective block in R2 via ETag
 * CAS. Mirrors the feature-detected CAS + isolated-unit-test in-memory
 * fallback pattern of `selective-enrichment-ledger.ts`: whenever an R2 CAS
 * binding is available it is authoritative and transport errors PROPAGATE
 * (never swallowed, never silently degraded to process-local state); when it
 * is not available, an in-memory fallback keeps isolated unit tests hermetic.
 *
 * Fail-closed rules enforced here:
 * - Delayed metering (0 observed deduction after 2xx success) and partial
 *   deduction stay UNRESOLVED: the conservative committed local spend is
 *   preserved and a durable protective block is activated.
 * - Protective blocks are only cleared by unambiguous reconciliation
 *   evidence: active subscription, no concurrent activity conflict, matching
 *   credential fingerprint, and an exact verified charge.
 * - Replayed reconciliation events (same `reconciliationEventId` or
 *   `(runId, stage)`) never double-charge and never double-release.
 * - Credential rotation never mutates the original account's record.
 */
import {
  lookupConfiguredBillingAccountAlias,
  resolveSeRankingBillingAccountIdentity,
} from "./account-identity";
import { NON_EXPIRING_BILLING_TTL_SECONDS } from "@/server/lib/billing-protection-persistence";
import { syncReconciliationToAccountState } from "./billing-account-state";
import type { ScopedLiveAuthorizationInput } from "./credits-pricing";
import {
  assertGateAllowsOrThrow,
  evaluateBillingReconciliationGateWithReader,
  type SeRankingBillingReconciliationGate,
} from "./billing-reconciliation-gate";
import {
  BILLING_RECONCILIATION_CAS_ATTEMPTS,
  BILLING_RECONCILIATION_TTL_SECONDS,
  billingReconciliationEventSchema,
  billingReconciliationRecordSchema,
  billingReconciliationScopeSchema,
  MAX_PROCESSED_EVENT_KEYS,
  MAX_STATUS_HISTORY,
  resolveBillingReconciliationStorage,
  resolveConcurrentActivityStatus,
  SE_RANKING_BILLING_RECONCILIATION_STATUSES,
  UNRESOLVED_PENDING_STATUSES,
  type BillingReconciliationStorage,
  type SeRankingBillingReconciliationEvent,
  type SeRankingBillingReconciliationRecord,
  type SeRankingBillingReconciliationStatus,
} from "./billing-reconciliation-schemas";

export {
  billingReconciliationEventSchema,
  billingReconciliationRecordSchema,
  createInMemoryBillingReconciliationStorage,
  isNonTestRuntime,
  loadBillingReconciliationCas,
  resetBillingReconciliationFallback,
  SE_RANKING_BILLING_RECONCILIATION_STATUSES,
  setForceNonTestRuntimeForTesting,
  type BillingReconciliationStorage,
  type InMemoryBillingReconciliationStorage,
  type SeRankingBillingReconciliationEvent,
  type SeRankingBillingReconciliationRecord,
  type SeRankingBillingReconciliationStatus,
} from "./billing-reconciliation-schemas";

export function getBillingReconciliationMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function previousBillingReconciliationMonthKey(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 7);
}

export function billingReconciliationCacheKey(
  organizationId: string,
  accountKey: string,
  monthKey: string,
): string {
  return `seranking:billing-reconciliation:v1:org=${organizationId}:acct=${accountKey}:month=${monthKey}`;
}

function newBillingReconciliationRecord(
  organizationId: string,
  accountKey: string,
  monthKey: string,
  now: Date,
): SeRankingBillingReconciliationRecord {
  return {
    version: 1,
    organizationId,
    accountKey,
    monthKey,
    committedLocalSpend: 0,
    resolved: false,
    lastStatus: "unknown_billing_state",
    observedUpstreamDeduction: null,
    processedEventKeys: [],
    protectiveBlockReason: null,
    protectiveBlockedAt: null,
    statusHistory: [],
    updatedAt: now.toISOString(),
  };
}

/**
 * Fail-closed parse of a durable record: a corrupt or scope-mismatched
 * record THROWS instead of being treated as empty (silently dropping a
 * protective block or committed spend would be fail-open).
 */
function parseBillingReconciliationRecord(
  data: unknown,
  organizationId: string,
  accountKey: string,
  monthKey: string,
): SeRankingBillingReconciliationRecord {
  const parsed = billingReconciliationRecordSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(
      `SE Ranking billing reconciliation record for org=${organizationId} acct=${accountKey} month=${monthKey} failed validation; failing closed instead of dropping the durable protective block.`,
    );
  }
  const record = parsed.data;
  if (
    record.organizationId !== organizationId ||
    record.accountKey !== accountKey ||
    record.monthKey !== monthKey
  ) {
    throw new Error(
      `SE Ranking billing reconciliation record scope mismatch for org=${organizationId} acct=${accountKey} month=${monthKey}; failing closed.`,
    );
  }
  return record;
}

/** Durable read with fail-closed parsing. Transport errors propagate. */
async function readBillingReconciliationRecord(
  organizationId: string,
  accountKey: string,
  monthKey: string,
  storage: BillingReconciliationStorage,
): Promise<SeRankingBillingReconciliationRecord | null> {
  const cached = await storage.getCachedWithEtag(
    billingReconciliationCacheKey(organizationId, accountKey, monthKey),
  );
  if (cached.data === null) return null;
  return parseBillingReconciliationRecord(
    cached.data,
    organizationId,
    accountKey,
    monthKey,
  );
}

function activateDurableProtectiveBlock(
  record: SeRankingBillingReconciliationRecord,
  reason: string,
  now: Date,
): void {
  if (record.protectiveBlockReason === null)
    record.protectiveBlockedAt = now.toISOString();
  record.protectiveBlockReason = reason;
}

function billingReconciliationEventKey(
  event: SeRankingBillingReconciliationEvent,
): string | null {
  if (event.reconciliationEventId) return `evt:${event.reconciliationEventId}`;
  if (event.runId && event.stage)
    return `runstage:${event.runId}:${event.stage}`;
  return null;
}

/**
 * Classify one reconciliation event against the durable record. Precedence
 * keeps every ambiguous outcome fail-closed; only an exact verified charge
 * under an active subscription with no concurrent activity and a matching
 * credential fingerprint may clear the durable protective block.
 */
function classifyBillingReconciliation(
  next: SeRankingBillingReconciliationRecord,
  event: SeRankingBillingReconciliationEvent,
  original: SeRankingBillingReconciliationRecord,
  now: Date,
  concurrentActivityStatus: ReturnType<typeof resolveConcurrentActivityStatus>,
): SeRankingBillingReconciliationStatus {
  const observed = event.observedConsumed;
  const expected = event.expectedCommittedSpend;
  const committed = next.committedLocalSpend;
  const block = (reason: string) =>
    activateDurableProtectiveBlock(next, reason, now);

  if (observed === null || event.subscriptionStatus === "unknown") {
    block(
      `Unknown billing state (observed=${observed === null ? "null" : observed}, subscription=${event.subscriptionStatus}); retaining conservative committed spend ${committed}.`,
    );
    return "unknown_billing_state";
  }
  if (event.subscriptionStatus !== "active") {
    block(
      `Subscription status '${event.subscriptionStatus}' blocks reconciliation clearing and authorization; retaining conservative committed spend ${committed}.`,
    );
    return "expired_subscription_blocked";
  }
  if (concurrentActivityStatus === "confirmed_present") {
    block(
      `Concurrent account activity detected; refusing to clear the protective block or reduce committed spend ${committed}.`,
    );
    return "concurrent_activity_conflict";
  }
  if (concurrentActivityStatus === "unknown") {
    block(
      `Concurrent activity attribution is unknown; an exact endpoint match cannot prove the upstream deduction belongs to this run, so the protective block is retained and committed spend ${committed} is preserved.`,
    );
    return "concurrent_activity_conflict";
  }
  if (observed < 0) {
    block(
      `Negative balance drift (observed=${observed}); retaining conservative committed spend ${committed} and blocking authorization.`,
    );
    return "unexpected_over_consumption";
  }
  if (observed > expected) {
    next.committedLocalSpend = Math.max(committed, observed);
    block(
      `Unexpected over-consumption (observed=${observed} > expected=${expected}); durable ledger updated to the full observed spend and authorization blocked.`,
    );
    return "unexpected_over_consumption";
  }
  if (observed === expected && observed === committed) {
    // Verified unambiguous exact charge: confirm idempotently (never
    // double-charge) and clear the durable protective block (never release).
    next.resolved = true;
    next.protectiveBlockReason = null;
    next.protectiveBlockedAt = null;
    const wasUnresolved =
      !original.resolved &&
      original.statusHistory.length > 0 &&
      UNRESOLVED_PENDING_STATUSES.includes(original.lastStatus);
    return wasUnresolved
      ? "reconciled_delayed_match"
      : "reconciled_immediate_match";
  }
  block(
    observed === 0
      ? `Delayed metering pending (0 upstream deduction after 2xx success); preserving conservative committed spend ${committed}.`
      : `Partial deduction pending (observed=${observed} < expected=${expected}); preserving conservative committed spend ${committed}.`,
  );
  return observed === 0
    ? "delayed_metering_pending"
    : "partial_deduction_pending";
}

type EvaluatedBillingReconciliation = {
  status: SeRankingBillingReconciliationStatus;
  nextRecord: SeRankingBillingReconciliationRecord | null;
  replayed: boolean;
};

function isPresentingCredentialAuthorized(
  record: SeRankingBillingReconciliationRecord,
  event: SeRankingBillingReconciliationEvent,
  canonicalBillingAccountKey: string,
  sharedSubscriptionLinked: boolean,
): boolean {
  const fp = event.credentialFingerprint ?? null;
  if (fp === null) return true;
  if (fp === record.accountKey) return true;
  if (
    sharedSubscriptionLinked &&
    canonicalBillingAccountKey === record.accountKey
  ) {
    return true;
  }
  return (record.knownCredentialFingerprints ?? []).includes(fp);
}

function evaluateBillingReconciliationEvent(
  record: SeRankingBillingReconciliationRecord,
  event: SeRankingBillingReconciliationEvent,
  canonicalBillingAccountKey: string,
  sharedSubscriptionLinked: boolean,
  now: Date,
): EvaluatedBillingReconciliation {
  const eventKey = billingReconciliationEventKey(event);

  // Unlinked credential rotation isolation: evidence presented under an
  // unrelated/unlinked credential never mutates or clears the record.
  if (
    !isPresentingCredentialAuthorized(
      record,
      event,
      canonicalBillingAccountKey,
      sharedSubscriptionLinked,
    )
  ) {
    return {
      status: "credential_rotated_isolated",
      nextRecord: null,
      replayed: false,
    };
  }

  // Idempotent replay: an already-processed event never double-charges or
  // double-releases; return the outcome it originally produced.
  if (eventKey !== null && record.processedEventKeys.includes(eventKey)) {
    const prior = record.statusHistory
      .toReversed()
      .find((entry) => entry.eventKey === eventKey);
    return {
      status: prior?.status ?? record.lastStatus,
      nextRecord: null,
      replayed: true,
    };
  }

  const next: SeRankingBillingReconciliationRecord = { ...record };
  if (sharedSubscriptionLinked) {
    next.billingAccountKey = canonicalBillingAccountKey;
  }
  if (event.credentialFingerprint) {
    const existingFps = new Set(record.knownCredentialFingerprints ?? []);
    existingFps.add(event.credentialFingerprint);
    next.knownCredentialFingerprints = [...existingFps];
  }
  const concurrentActivityStatus = resolveConcurrentActivityStatus(event);
  next.committedLocalSpend = Math.max(
    record.committedLocalSpend,
    event.expectedCommittedSpend,
  );
  next.resolved = false;
  next.lastConcurrentActivityStatus = concurrentActivityStatus;
  next.lastStatus = classifyBillingReconciliation(
    next,
    event,
    record,
    now,
    concurrentActivityStatus,
  );
  next.observedUpstreamDeduction = event.observedConsumed;
  next.updatedAt = now.toISOString();
  if (eventKey !== null) {
    next.processedEventKeys = [...record.processedEventKeys, eventKey].slice(
      -MAX_PROCESSED_EVENT_KEYS,
    );
  }
  next.statusHistory = [
    ...record.statusHistory,
    { status: next.lastStatus, at: now.toISOString(), eventKey },
  ].slice(-MAX_STATUS_HISTORY);
  return { status: next.lastStatus, nextRecord: next, replayed: false };
}

export type SeRankingBillingReconciliationOutcome = {
  status: SeRankingBillingReconciliationStatus;
  replayed: boolean;
  eventKey: string | null;
  committedLocalSpend: number;
  resolved: boolean;
  protectiveBlockReason: string | null;
  protectiveBlockedAt: string | null;
  observedUpstreamDeduction: number | null;
};

function toBillingReconciliationOutcome(
  status: SeRankingBillingReconciliationStatus,
  record: SeRankingBillingReconciliationRecord,
  replayed: boolean,
  eventKey: string | null,
): SeRankingBillingReconciliationOutcome {
  return {
    status,
    replayed,
    eventKey,
    committedLocalSpend: record.committedLocalSpend,
    resolved: record.resolved,
    protectiveBlockReason: record.protectiveBlockReason,
    protectiveBlockedAt: record.protectiveBlockedAt,
    observedUpstreamDeduction: record.observedUpstreamDeduction,
  };
}

export type RecordBillingReconciliationOutcomeInput =
  SeRankingBillingReconciliationEvent & {
    storage?: BillingReconciliationStorage;
    requireDurableStorage?: boolean;
  };

/**
 * Durably classify one reconciliation event. Reads and writes go through the
 * resolved ETag-CAS storage (explicit seam > feature-detected R2 binding >
 * fail-closed throw / test fallback). CAS etag conflicts retry; transport errors propagate.
 */
export async function recordSeRankingBillingReconciliationOutcome(
  input: RecordBillingReconciliationOutcomeInput,
): Promise<SeRankingBillingReconciliationOutcome> {
  const { storage, requireDurableStorage, ...event } = input;
  const parsedEvent = billingReconciliationEventSchema.parse(event);
  const now = new Date();
  const monthKey =
    parsedEvent.monthKey ?? getBillingReconciliationMonthKey(now);
  const accountIdentity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: parsedEvent.billingAccountKey,
    accountKey: parsedEvent.accountKey,
  });
  const canonicalAccountKey = accountIdentity.billingAccountKey;
  const presentingFp = parsedEvent.credentialFingerprint ?? null;
  const presentingAlias = presentingFp
    ? await lookupConfiguredBillingAccountAlias(presentingFp)
    : null;
  const sharedSubscriptionLinked =
    accountIdentity.source !== "single_credential" ||
    (presentingAlias !== null && presentingAlias === canonicalAccountKey);
  const key = billingReconciliationCacheKey(
    parsedEvent.organizationId,
    canonicalAccountKey,
    monthKey,
  );
  const resolvedStorage = await resolveBillingReconciliationStorage(
    storage,
    requireDurableStorage === true,
  );
  const eventKey = billingReconciliationEventKey(parsedEvent);

  for (
    let attempt = 0;
    attempt < BILLING_RECONCILIATION_CAS_ATTEMPTS;
    attempt++
  ) {
    const cached = await resolvedStorage.getCachedWithEtag(key);
    const record =
      cached.data === null
        ? newBillingReconciliationRecord(
            parsedEvent.organizationId,
            canonicalAccountKey,
            monthKey,
            now,
          )
        : parseBillingReconciliationRecord(
            cached.data,
            parsedEvent.organizationId,
            canonicalAccountKey,
            monthKey,
          );
    const { status, nextRecord, replayed } = evaluateBillingReconciliationEvent(
      record,
      parsedEvent,
      canonicalAccountKey,
      sharedSubscriptionLinked,
      now,
    );
    if (nextRecord === null) {
      return toBillingReconciliationOutcome(status, record, replayed, eventKey);
    }
    const ttlSeconds =
      nextRecord.protectiveBlockReason !== null || !nextRecord.resolved
        ? NON_EXPIRING_BILLING_TTL_SECONDS
        : BILLING_RECONCILIATION_TTL_SECONDS;
    const written = await resolvedStorage.putCachedIfMatch(
      key,
      nextRecord,
      ttlSeconds,
      cached.data === null ? null : cached.etag,
    );
    if (written) {
      await syncReconciliationToAccountState({
        organizationId: parsedEvent.organizationId,
        billingAccountKey: canonicalAccountKey,
        monthKey,
        committedLocalSpend: nextRecord.committedLocalSpend,
        protectiveBlockReason: nextRecord.protectiveBlockReason,
        protectiveBlockedAt: nextRecord.protectiveBlockedAt,
        credentialFingerprint:
          presentingFp ?? accountIdentity.credentialFingerprint,
        storage: resolvedStorage,
        now,
      });
      return toBillingReconciliationOutcome(
        status,
        nextRecord,
        false,
        eventKey,
      );
    }
  }
  throw new Error(
    "SE Ranking billing reconciliation ledger is under heavy concurrent contention; retry shortly.",
  );
}

export async function getSeRankingBillingReconciliationRecord(input: {
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  credentialFingerprint?: string;
  monthKey?: string;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
}): Promise<SeRankingBillingReconciliationRecord | null> {
  const scope = billingReconciliationScopeSchema.parse(input);
  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: scope.billingAccountKey,
    accountKey: scope.accountKey,
    credentialFingerprint: scope.credentialFingerprint,
  });
  const monthKey =
    scope.monthKey ?? getBillingReconciliationMonthKey(new Date());
  const resolvedStorage = await resolveBillingReconciliationStorage(
    input.storage,
    input.requireDurableStorage === true,
  );
  return readBillingReconciliationRecord(
    scope.organizationId,
    identity.billingAccountKey,
    monthKey,
    resolvedStorage,
  );
}

export type { SeRankingBillingReconciliationGate } from "./billing-reconciliation-gate";

/**
 * Fail-closed request gate over the durable reconciliation ledger and
 * account-level rollover index. A durable protective block persists across ANY
 * monthly rollover (`M`, `M-1`, `M-2`, ..., `M-12+`) and across all credentials
 * bound to the same `billingAccountKey`.
 */
export async function getSeRankingBillingReconciliationGate(
  organizationId: string,
  accountKey: string,
  storage?: BillingReconciliationStorage,
  options?: {
    requireDurableStorage?: boolean;
    now?: Date;
    billingAccountKey?: string;
    credentialFingerprint?: string;
    scopedAuthorization?: ScopedLiveAuthorizationInput;
    estimatedUnits?: number;
  },
): Promise<SeRankingBillingReconciliationGate> {
  return evaluateBillingReconciliationGateWithReader({
    organizationId,
    accountKey,
    storage,
    options,
    readRecord: readBillingReconciliationRecord,
    getMonthKey: getBillingReconciliationMonthKey,
    getPrevMonthKey: previousBillingReconciliationMonthKey,
  });
}

/**
 * Fail-closed authorization check: throws while a durable reconciliation
 * protective block is active (or the durable record is unreadable/corrupt).
 */
export async function assertBillingReconciliationAllowsRequest(
  organizationId: string,
  accountKey: string,
  storage?: BillingReconciliationStorage,
  options?: {
    requireDurableStorage?: boolean;
    now?: Date;
    billingAccountKey?: string;
    credentialFingerprint?: string;
    scopedAuthorization?: ScopedLiveAuthorizationInput;
    estimatedUnits?: number;
  },
): Promise<void> {
  const gate = await getSeRankingBillingReconciliationGate(
    organizationId,
    accountKey,
    storage,
    options,
  );
  assertGateAllowsOrThrow(gate);
}
