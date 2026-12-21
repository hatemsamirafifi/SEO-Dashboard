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
 *
 * Record store, event classification, and outcome projection live in
 * `billing-reconciliation-store.ts` and are re-exported here.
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
  billingReconciliationScopeSchema,
  resolveBillingReconciliationStorage,
  type BillingReconciliationStorage,
  type SeRankingBillingReconciliationEvent,
  type SeRankingBillingReconciliationRecord,
} from "./billing-reconciliation-schemas";
import {
  billingReconciliationCacheKey,
  billingReconciliationEventKey,
  evaluateBillingReconciliationEvent,
  getBillingReconciliationMonthKey,
  newBillingReconciliationRecord,
  parseBillingReconciliationRecord,
  previousBillingReconciliationMonthKey,
  readBillingReconciliationRecord,
  toBillingReconciliationOutcome,
  type SeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation-store";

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
export {
  billingReconciliationCacheKey,
  getBillingReconciliationMonthKey,
  type SeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation-store";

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
