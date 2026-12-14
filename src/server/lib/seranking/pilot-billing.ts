/**
 * Guarded billing & reconciliation orchestration for the Phase 4C SE Ranking
 * URL authority feasibility pilot.
 *
 * Keeps ambiguous dispatched failures (timeouts, network errors, HTTP 5xx,
 * schema mismatches) conservatively held (`uncertain`) until Request 4
 * (`GET /v1/account/subscription`) verifies actual account credit consumption,
 * and triggers an account-scoped protective block on unreconciled or
 * unexpected credit consumption.
 */
import { createHash } from "node:crypto";
import {
  getBacklinksAuthorityBatch,
  getBacklinksRefdomainsCountBatch,
} from "./backlinks";
import {
  recordSeRankingBillingReconciliationOutcome,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import { SeRankingClient } from "./client";
import {
  estimateCreditCost,
  getSeRankingAccountPending,
  getSeRankingAccountProtectiveBlock,
  getSeRankingAccountSpend,
  invalidateSeRankingAccountEntitlementCache,
  reserveSeRankingCredits,
} from "./credits";
import {
  createSeRankingAuthorityPilotGuardFetch,
  type SeRankingAuthorityPilotGuard,
} from "./pilot-guard";
import type {
  RateLimiterCoordinator,
  SeRankingAccountPlanClass,
} from "./rateLimiter";
import type { SeRankingSubscription } from "./types";
import {
  extractEndpointCompletedAtUtc,
  resolvePilotReconciliation,
  type PilotBillingSequenceResult,
  type PilotExecutionState,
} from "./pilot-billing-reconcile";

export {
  type PilotBillingSequenceResult,
  type PilotReconciliationStatus,
  type PilotReservationAudit,
} from "./pilot-billing-reconcile";

export const SERANKING_PILOT_MIN_POST_COMPLETION_MS = 2000;

type ExecutionState = PilotExecutionState;

async function runAuthorityStep(
  client: SeRankingClient,
  guard: SeRankingAuthorityPilotGuard,
  targets: string[],
  authorityCost: number,
  state: ExecutionState,
): Promise<void> {
  if (!state.authReservation) return;
  try {
    // Mark the hold as dispatched BEFORE the upstream call: a crash between
    // dispatch and settlement must never release this budget.
    await state.authReservation.markDispatched?.({
      endpoint: "/v1/backlinks/authority",
    });
    state.authorityRaw = await getBacklinksAuthorityBatch(client, {
      targets,
      noRetry: true,
    });
    await state.authReservation.commit(authorityCost);
    state.committedBeforeReconcile += authorityCost;
    state.lastCommitted = {
      reservation: state.authReservation,
      committedUnits: authorityCost,
    };
  } catch (err) {
    state.executionError = err instanceof Error ? err.message : String(err);
    if (guard.getCounts().authorityDispatched > 0) {
      await state.authReservation.markUncertain?.(state.executionError);
      state.uncertainReservation = {
        reservation: state.authReservation,
        estimatedUnits: authorityCost,
      };
    } else {
      // Pre-dispatch rejection (the guard proves no HTTP request was ever
      // issued): settle the dispatched-marked hold as a VERIFIED zero charge
      // instead of blindly releasing it.
      await (state.authReservation.reconcile
        ? state.authReservation.reconcile(0)
        : state.authReservation.release());
    }
    if (state.refReservation && guard.getCounts().refdomainsDispatched === 0) {
      await state.refReservation.release();
    }
    guard.latchBillableFailure("authority_post_or_schema_failed");
  }
}

async function runRefdomainsStep(
  client: SeRankingClient,
  guard: SeRankingAuthorityPilotGuard,
  targets: string[],
  refdomainsCost: number,
  state: ExecutionState,
): Promise<void> {
  if (state.executionError !== null || !state.refReservation) return;
  try {
    // Mark the hold as dispatched BEFORE the upstream call: a crash between
    // dispatch and settlement must never release this budget.
    await state.refReservation.markDispatched?.({
      endpoint: "/v1/backlinks/refdomains/count",
    });
    state.refdomainsRaw = await getBacklinksRefdomainsCountBatch(client, {
      targets,
      mode: "url",
      noRetry: true,
    });
    await state.refReservation.commit(refdomainsCost);
    state.committedBeforeReconcile += refdomainsCost;
    state.lastCommitted = {
      reservation: state.refReservation,
      committedUnits: refdomainsCost,
    };
  } catch (err) {
    state.executionError = err instanceof Error ? err.message : String(err);
    if (guard.getCounts().refdomainsDispatched > 0) {
      await state.refReservation.markUncertain?.(state.executionError);
      state.uncertainReservation = {
        reservation: state.refReservation,
        estimatedUnits: refdomainsCost,
      };
    } else {
      // Pre-dispatch rejection (the guard proves no HTTP request was ever
      // issued): settle the dispatched-marked hold as a VERIFIED zero charge
      // instead of blindly releasing it.
      await (state.refReservation.reconcile
        ? state.refReservation.reconcile(0)
        : state.refReservation.release());
    }
    guard.latchBillableFailure("refdomains_post_or_schema_failed");
  }
}

async function reservePilotStepCredits(params: {
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  credentialFingerprint: string;
  targetCount: number;
  client: { getSubscription: () => Promise<SeRankingSubscription> };
  guard: SeRankingAuthorityPilotGuard;
  storage?: BillingReconciliationStorage;
  state: ExecutionState;
}): Promise<void> {
  const {
    organizationId,
    accountKey,
    billingAccountKey,
    credentialFingerprint,
    targetCount,
    client,
    guard,
    storage,
    state,
  } = params;
  try {
    state.authReservation = await reserveSeRankingCredits({
      organizationId,
      operation: "backlinks_authority",
      count: targetCount,
      client,
      accountKey,
      billingAccountKey,
      credentialFingerprint,
      ...(storage ? { storage } : {}),
    });
    state.refReservation = await reserveSeRankingCredits({
      organizationId,
      operation: "backlinks_refdomains_count",
      count: targetCount,
      client,
      accountKey,
      billingAccountKey,
      credentialFingerprint,
      ...(storage ? { storage } : {}),
    });
  } catch (err) {
    state.executionError = err instanceof Error ? err.message : String(err);
    if (state.authReservation && guard.getCounts().authorityDispatched === 0) {
      await state.authReservation.release();
    }
    if (state.refReservation && guard.getCounts().refdomainsDispatched === 0) {
      await state.refReservation.release();
    }
  }
}

async function fetchPostSubscriptionSnapshot(params: {
  client: SeRankingClient;
  guard: SeRankingAuthorityPilotGuard;
  accountKey: string;
  hasBefore: boolean;
  state: ExecutionState;
}): Promise<SeRankingSubscription | null> {
  const preReconcileCounts = params.guard.getCounts();
  if (
    !params.hasBefore ||
    preReconcileCounts.subscriptionLatchedFailure ||
    preReconcileCounts.subscriptionDispatched >= 2
  ) {
    return null;
  }
  try {
    invalidateSeRankingAccountEntitlementCache(params.accountKey);
    return await params.client.getSubscription();
  } catch (err) {
    params.state.executionError =
      params.state.executionError ??
      (err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function runGuardedSeRankingPilotBillingSequence(params: {
  targets: string[];
  apiKey: string;
  baseUrl?: string;
  baseFetch?: typeof fetch;
  organizationId: string;
  billingAccountKey?: string;
  planClass?: SeRankingAccountPlanClass;
  minPostCompletionMs?: number;
  rateLimiter?: RateLimiterCoordinator;
  /** Optional durable storage seam; defaults to the feature-detected R2 CAS binding. */
  storage?: BillingReconciliationStorage;
  /** Deterministic idempotency id for the durable reconciliation outcome. */
  runId?: string;
}): Promise<PilotBillingSequenceResult> {
  const { targets, organizationId } = params;
  const authCost = estimateCreditCost("account_subscription");
  const authorityCost = estimateCreditCost(
    "backlinks_authority",
    targets.length,
  );
  const refdomainsCost = estimateCreditCost(
    "backlinks_refdomains_count",
    targets.length,
  );
  const expectedCredits = authorityCost + refdomainsCost;
  if (
    authCost !== 0 ||
    authorityCost !== 440 ||
    refdomainsCost !== 88 ||
    expectedCredits !== 528
  ) {
    throw new Error(
      `Unexpected cost schedule: sub=${authCost}, auth=${authorityCost}, ref=${refdomainsCost}`,
    );
  }

  const credentialFingerprint = createHash("sha256")
    .update(params.apiKey.trim())
    .digest("hex");
  const accountKey = params.billingAccountKey ?? credentialFingerprint;
  invalidateSeRankingAccountEntitlementCache(accountKey);
  invalidateSeRankingAccountEntitlementCache(credentialFingerprint);

  const originalFetch = globalThis.fetch.bind(globalThis);
  const guard = createSeRankingAuthorityPilotGuardFetch({
    expectedTargets: targets,
    baseUrl: params.baseUrl,
    baseFetch: params.baseFetch ?? originalFetch,
  });

  globalThis.fetch = guard.fetch;
  const preflightState: { subscriptionBefore: SeRankingSubscription | null } = {
    subscriptionBefore: null,
  };
  let subscriptionAfter: SeRankingSubscription | null = null;
  const state: ExecutionState = {
    authorityRaw: null,
    refdomainsRaw: null,
    executionError: null,
    authReservation: null,
    refReservation: null,
    committedBeforeReconcile: 0,
    uncertainReservation: null,
    lastCommitted: null,
  };

  try {
    const client = new SeRankingClient({
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      maxRetries: 0,
      timeoutMs: 30000,
      rps: 1,
      planClass: params.planClass ?? "trial",
      minPostCompletionMs:
        params.minPostCompletionMs ?? SERANKING_PILOT_MIN_POST_COMPLETION_MS,
      rateLimiter: params.rateLimiter,
    });
    const trackingClient = {
      getSubscription: async () => {
        const sub = await client.getSubscription();
        preflightState.subscriptionBefore = sub;
        return sub;
      },
    };

    await reservePilotStepCredits({
      organizationId,
      accountKey,
      billingAccountKey: params.billingAccountKey,
      credentialFingerprint,
      targetCount: targets.length,
      client: trackingClient,
      guard,
      storage: params.storage,
      state,
    });

    if (state.executionError === null) {
      await runAuthorityStep(client, guard, targets, authorityCost, state);
      await runRefdomainsStep(client, guard, targets, refdomainsCost, state);
    }

    subscriptionAfter = await fetchPostSubscriptionSnapshot({
      client,
      guard,
      accountKey,
      hasBefore: preflightState.subscriptionBefore !== null,
      state,
    });
  } finally {
    guard.lock();
    globalThis.fetch = originalFetch;
  }

  const beforeLeft = preflightState.subscriptionBefore?.units_left ?? null;
  const afterLeft = subscriptionAfter?.units_left ?? null;
  const observedConsumed =
    beforeLeft !== null && afterLeft !== null ? beforeLeft - afterLeft : null;
  const guardTrace = guard.getTrace();
  const dispatchCounts = guard.getCounts();
  const expectedMaxForDispatched =
    dispatchCounts.authorityDispatched * authorityCost +
    dispatchCounts.refdomainsDispatched * refdomainsCost;
  const recon = await resolvePilotReconciliation({
    guard,
    organizationId,
    accountKey,
    observedConsumed,
    expectedMaxForDispatched,
    state,
  });
  // Snapshot the counts AFTER reconciliation so a reconciliation-time latch
  // (delayed metering, partial deduction, unexpected consumption) is visible.
  const finalCounts = guard.getCounts();

  // Persist the durable reconciliation outcome with a deterministic
  // (runId, stage) idempotency key. Unresolved classifications — delayed
  // metering, partial deduction, unexpected over-consumption, or an
  // observed-null / unknown state (unreconciled held conservatively) —
  // activate the DURABLE protective block inside the billing-reconciliation
  // ledger, complementing the in-memory protective block that
  // `resolveReconciliation` already triggered, so the block survives
  // process restarts.
  await recordSeRankingBillingReconciliationOutcome({
    organizationId,
    accountKey,
    billingAccountKey: params.billingAccountKey,
    runId:
      params.runId ??
      `pilot:${organizationId}:${accountKey}:${new Date().toISOString()}`,
    stage: "pilot_reconciliation",
    expectedCommittedSpend:
      state.committedBeforeReconcile + recon.uncertainCreditsHeld,
    observedConsumed,
    subscriptionStatus: subscriptionAfter?.status ?? "unknown",
    credentialFingerprint,
    ...(params.storage ? { storage: params.storage } : {}),
  });

  return {
    accountKey,
    authorityRaw: state.authorityRaw,
    refdomainsRaw: state.refdomainsRaw,
    executionError: state.executionError,
    expectedCredits,
    observedConsumedCredits: observedConsumed,
    ledgerSpendRecorded: getSeRankingAccountSpend(organizationId, accountKey),
    pendingUnitsRemaining: getSeRankingAccountPending(accountKey),
    subscriptionBefore: preflightState.subscriptionBefore,
    subscriptionAfter,
    authorityCompletedAtUtc: extractEndpointCompletedAtUtc(
      guardTrace,
      "backlinks_authority",
    ),
    refdomainsCompletedAtUtc: extractEndpointCompletedAtUtc(
      guardTrace,
      "backlinks_refdomains_count",
    ),
    guardCounts: finalCounts,
    guardTrace,
    guardLimits: guard.getLimits(),
    guardLocked: guard.isLocked(),
    reconciliation: {
      status: recon.status,
      committedBeforeReconcile: state.committedBeforeReconcile,
      expectedCreditsForDispatched: expectedMaxForDispatched,
      observedConsumedCredits: observedConsumed,
      uncertainCreditsHeld: recon.uncertainCreditsHeld,
      unexpectedConsumptionDetected: recon.unexpectedConsumptionDetected,
      protectiveBlockReason: getSeRankingAccountProtectiveBlock(
        organizationId,
        accountKey,
      ),
      reservations: [
        {
          operation: "backlinks_authority",
          reservationId: state.authReservation?.reservationId ?? "none",
          estimatedUnits: authorityCost,
          state: state.authReservation?.getState?.() ?? "not_reserved",
        },
        {
          operation: "backlinks_refdomains_count",
          reservationId: state.refReservation?.reservationId ?? "none",
          estimatedUnits: refdomainsCost,
          state: state.refReservation?.getState?.() ?? "not_reserved",
        },
      ],
    },
  };
}
