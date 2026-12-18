/**
 * Durable-record store, event classification, and outcome projection helpers for
 * the SE Ranking billing reconciliation ledger (`billing-reconciliation.ts`).
 *
 * Every ambiguous outcome stays fail-closed; only an exact verified charge under
 * an active subscription with no concurrent activity and a matching credential
 * fingerprint may clear the durable protective block.
 */
import {
  billingReconciliationRecordSchema,
  MAX_PROCESSED_EVENT_KEYS,
  MAX_STATUS_HISTORY,
  resolveConcurrentActivityStatus,
  UNRESOLVED_PENDING_STATUSES,
  type BillingReconciliationStorage,
  type SeRankingBillingReconciliationEvent,
  type SeRankingBillingReconciliationRecord,
  type SeRankingBillingReconciliationStatus,
} from "./billing-reconciliation-schemas";

export function getBillingReconciliationMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function previousBillingReconciliationMonthKey(
  now = new Date(),
): string {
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

export function newBillingReconciliationRecord(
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
export function parseBillingReconciliationRecord(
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
export async function readBillingReconciliationRecord(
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

export function billingReconciliationEventKey(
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

export type EvaluatedBillingReconciliation = {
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

export function evaluateBillingReconciliationEvent(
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

export function toBillingReconciliationOutcome(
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
