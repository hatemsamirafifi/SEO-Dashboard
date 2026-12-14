/**
 * Controlled single-operation live SE Ranking authority runner under a persisted
 * `conservative_baseline_resumption` baseline.
 *
 * Enforces: 1 billable `POST /v1/backlinks/authority` for 1 target (max 10
 * credits), max 4 total HTTP requests (1 preflight + 1 authority + 1-2
 * reconciliation subscription checks), trial 1 RPS, 0 automatic retries,
 * configurable post-completion spacing (2000ms default), 0 authority cache
 * writes, and strict preservation of Engine C `inactive_blocked`.
 */
import type { StoredAggregateBalanceBaseline } from "./aggregate-balance-baseline";
import { UNRELATED_HISTORICAL_NOVEMBER_KEY } from "./aggregate-balance-baseline-resumption";
import {
  readAggregateBalanceBaseline,
  recordAggregateBaselineDriftCheck,
} from "./aggregate-balance-baseline-store";
import { getBacklinksAuthorityBatch } from "./backlinks";
import type { BillingReconciliationStorage } from "./billing-reconciliation-schemas";
import { SeRankingClient } from "./client";
import {
  createControlledSingleOpGuardFetch,
  type ControlledSingleOpGuard,
  type ControlledTraceEntry,
} from "./controlled-live-guard";
import {
  reserveSeRankingCredits,
  type SeRankingCreditReservation,
} from "./credits";
import { DEFAULT_MONTHLY_CREDIT_CAP } from "./credits-pricing";
import { SeRankingCreditExhaustedError } from "./errors";
import { InMemoryRateLimiterCoordinator } from "./rateLimiter";
import { seRankingBacklinksAuthorityRequestSchema } from "./schemas";
import {
  finalizeScopedLiveAuthorizationGrant,
  issueScopedLiveAuthorizationGrant,
  type ScopedLiveAuthorizationGrant,
} from "./scoped-live-authorization";
import type { SeRankingSubscription } from "./types";

export {
  createControlledSingleOpGuardFetch,
  type ControlledTraceEntry,
} from "./controlled-live-guard";

const sleep = (ms: number): Promise<void> =>
  ms > 0
    ? new Promise((resolve) => setTimeout(resolve, ms))
    : Promise.resolve();

export type ControlledLiveResumptionResult = {
  status: "completed" | "completed_with_reconciliation_stop" | "aborted";
  grant: ScopedLiveAuthorizationGrant;
  organizationId: string;
  canonicalAccountKey: string;
  targetUrl: string;
  authorityCachePopulated: false;
  engineCState: {
    status: "inactive_blocked";
    activationAllowed: false;
    numericKd: null;
  };
  balanceBefore: number | null;
  balanceAfter: number | null;
  actualCreditDeduction: number | null;
  monthlyAccountingExposure: number;
  conservativeBuffer: number;
  conservativeAvailableBalance: number | null;
  reservationId: string | null;
  reservationState: string | null;
  authorityResponseSummary: {
    returnedPageCount: number;
    matchedTarget: boolean;
    inlinkRankMeasured: boolean;
    domainInlinkRankMeasured: boolean;
  } | null;
  httpCounts: {
    total: number;
    subscription: number;
    authority: number;
    blocked: number;
  };
  trace: readonly ControlledTraceEntry[];
  executionError: string | null;
};

async function loadValidatedBaseline(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  storage: BillingReconciliationStorage;
}): Promise<StoredAggregateBalanceBaseline> {
  const baseline = await readAggregateBalanceBaseline({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    monthKey: input.monthKey,
    storage: input.storage,
    requireDurableStorage: true,
  });
  if (!baseline) {
    throw new SeRankingCreditExhaustedError(
      "Persisted aggregate balance baseline missing; refusing live operation.",
    );
  }
  if (
    baseline.providerRemainingBalance !== 99372 ||
    baseline.historicalCommittedSpend !== 528 ||
    baseline.historicalUncertainAttribution !== 100 ||
    baseline.baselineUncertainIncludedInBalance
  ) {
    throw new SeRankingCreditExhaustedError(
      "Persisted baseline does not match expected conservative resumption snapshot (99,372 / 528 / 100 / buffer=true).",
    );
  }
  return baseline;
}

async function fetchReconciliationSnapshot(input: {
  client: SeRankingClient;
  guard: ControlledSingleOpGuard;
  baselineBalance: number;
  postAuthorityWaitMs: number;
  delayedMeteringWaitMs: number;
}): Promise<SeRankingSubscription> {
  await sleep(input.postAuthorityWaitMs);
  const first = await input.client.getSubscription();
  if (
    first.units_left === input.baselineBalance &&
    input.guard.getCounts().total < 4
  ) {
    await sleep(input.delayedMeteringWaitMs);
    return input.client.getSubscription();
  }
  return first;
}

async function reconcileOutcome(input: {
  reservation: SeRankingCreditReservation;
  authoritySucceeded: boolean;
  subAfter: SeRankingSubscription;
  baseline: StoredAggregateBalanceBaseline;
  storage: BillingReconciliationStorage;
  initialError: string | null;
}): Promise<{
  status: ControlledLiveResumptionResult["status"];
  driftDetected: boolean;
  error: string | null;
}> {
  const afterLeft = input.subAfter.units_left;
  const expectedAfter = input.baseline.providerRemainingBalance - 10;
  if (input.authoritySucceeded && afterLeft === expectedAfter) {
    await input.reservation.commit(10);
    return {
      status: "completed",
      driftDetected: false,
      error: input.initialError,
    };
  }
  if (
    input.authoritySucceeded &&
    afterLeft === input.baseline.providerRemainingBalance
  ) {
    await input.reservation.commit(10);
    return {
      status: "completed_with_reconciliation_stop",
      driftDetected: false,
      error:
        "Delayed metering: provider units_left remained 99,372 after follow-up checks; preserved 10 committed credits and stopped.",
    };
  }
  const driftDetected =
    typeof afterLeft === "number" && afterLeft < expectedAfter;
  if (input.authoritySucceeded && driftDetected) {
    await input.reservation.commit(10);
  }
  if (driftDetected) {
    await recordAggregateBaselineDriftCheck({
      organizationId: input.baseline.organizationId,
      accountKey: input.baseline.accountKey,
      monthKey: input.baseline.monthKey,
      observedUnitsLeft: afterLeft,
      expectedPostBaselineSpend: input.authoritySucceeded ? 10 : 0,
      storage: input.storage,
      requireDurableStorage: true,
    });
  }
  return {
    status: "completed_with_reconciliation_stop",
    driftDetected,
    error:
      input.initialError ??
      `Post-request balance reconciliation discrepancy (units_left=${String(afterLeft)}).`,
  };
}

export async function runControlledSingleAuthorityResumption(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  targetUrl: string;
  priorLiveApprovalDigest: string;
  apiKey: string;
  baseUrl?: string;
  baseFetch?: typeof fetch;
  storage: BillingReconciliationStorage;
  unrelatedKeysPreserved?: ReadonlyArray<string>;
  minPostCompletionMs?: number;
  postAuthorityWaitMs?: number;
  delayedMeteringWaitMs?: number;
  now?: Date;
}): Promise<ControlledLiveResumptionResult> {
  const now = input.now ?? new Date();
  const minSpacing = input.minPostCompletionMs ?? 2000;
  const baseline = await loadValidatedBaseline(input);
  const conservativeBuffer = baseline.baselineCoveredUncertainUnits;
  const expectedConservativeBalance =
    baseline.providerRemainingBalance - conservativeBuffer;

  const grant = await issueScopedLiveAuthorizationGrant({
    organizationId: input.organizationId,
    accountKey: baseline.accountKey,
    monthKey: input.monthKey,
    baseline,
    unrelatedKeysPreserved: input.unrelatedKeysPreserved ?? [
      UNRELATED_HISTORICAL_NOVEMBER_KEY,
    ],
    expectedPriorLiveApprovalDigest: input.priorLiveApprovalDigest,
    targetUrl: input.targetUrl,
    expectedConservativeBalance,
    storage: input.storage,
    requireDurableStorage: true,
    now,
  });

  const originalFetch = globalThis.fetch.bind(globalThis);
  const guard = createControlledSingleOpGuardFetch({
    baseFetch: input.baseFetch ?? originalFetch,
    expectedTarget: input.targetUrl,
  });
  globalThis.fetch = guard.fetch;
  const client = new SeRankingClient({
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    maxRetries: 0,
    rps: 1,
    planClass: "trial",
    minPostCompletionMs: minSpacing,
    rateLimiter: new InMemoryRateLimiterCoordinator(minSpacing),
  });

  let reservation: SeRankingCreditReservation | null = null;
  let authoritySummary: ControlledLiveResumptionResult["authorityResponseSummary"] =
    null;
  let executionError: string | null = null;
  let finalStatus: ControlledLiveResumptionResult["status"] = "aborted";
  let driftDetected = false;
  const snapshots: {
    before: SeRankingSubscription | null;
    after: SeRankingSubscription | null;
  } = {
    before: null,
    after: null,
  };

  try {
    reservation = await reserveSeRankingCredits({
      organizationId: input.organizationId,
      operation: "backlinks_authority",
      count: 1,
      customRequestCap: 10,
      customMonthlyCap: DEFAULT_MONTHLY_CREDIT_CAP,
      accountKey: baseline.accountKey,
      billingAccountKey: baseline.accountKey,
      credentialFingerprint: baseline.accountKey,
      client: {
        getSubscription: async () => {
          const sub = await client.getSubscription();
          snapshots.before = sub;
          if (
            sub.status !== "active" ||
            sub.units_left !== baseline.providerRemainingBalance
          ) {
            throw new SeRankingCreditExhaustedError(
              `Preflight balance check failed: expected status='active' & units_left=${baseline.providerRemainingBalance}, got status='${sub.status}' units_left=${String(sub.units_left)}.`,
            );
          }
          return sub;
        },
      },
      storage: input.storage,
      requireDurableStorage: true,
      requireFreshBalance: true,
      monthKey: input.monthKey,
      now,
      scopedAuthorization: {
        grantId: grant.grantId,
        scopedAuthorizationDigest: grant.scopedAuthorizationDigest,
        operation: "backlinks_authority",
        targets: [input.targetUrl],
        maxBillableCredits: 10,
      },
    });

    seRankingBacklinksAuthorityRequestSchema.parse({
      target: [input.targetUrl],
    });
    await reservation.markDispatched?.({ endpoint: "/v1/backlinks/authority" });

    let authoritySucceeded = false;
    try {
      const response = await getBacklinksAuthorityBatch(client, {
        targets: [input.targetUrl],
        noRetry: true,
      });
      authoritySucceeded = true;
      const matched =
        response.pages.find((p) => p.url === input.targetUrl) ??
        response.pages[0] ??
        null;
      authoritySummary = {
        returnedPageCount: response.pages.length,
        matchedTarget: matched?.url === input.targetUrl,
        inlinkRankMeasured: typeof matched?.inlink_rank === "number",
        domainInlinkRankMeasured:
          typeof matched?.domain_inlink_rank === "number",
      };
    } catch (err) {
      executionError = err instanceof Error ? err.message : String(err);
      await (guard.getCounts().authority > 0
        ? reservation.markUncertain?.(executionError)
        : reservation.release());
    }

    snapshots.after = await fetchReconciliationSnapshot({
      client,
      guard,
      baselineBalance: baseline.providerRemainingBalance,
      postAuthorityWaitMs: input.postAuthorityWaitMs ?? 5000,
      delayedMeteringWaitMs: input.delayedMeteringWaitMs ?? 10000,
    });
    const outcome = await reconcileOutcome({
      reservation,
      authoritySucceeded,
      subAfter: snapshots.after,
      baseline,
      storage: input.storage,
      initialError: executionError,
    });
    finalStatus = outcome.status;
    driftDetected = outcome.driftDetected;
    executionError = outcome.error;
  } catch (err) {
    executionError = err instanceof Error ? err.message : String(err);
    finalStatus =
      guard.getCounts().authority > 0
        ? "completed_with_reconciliation_stop"
        : "aborted";
  } finally {
    guard.lock();
    globalThis.fetch = originalFetch;
  }

  const beforeLeft = snapshots.before?.units_left ?? null;
  const afterLeft = snapshots.after?.units_left ?? null;
  const actualDeduction =
    beforeLeft !== null && afterLeft !== null
      ? Math.max(0, beforeLeft - afterLeft)
      : null;
  const counts = guard.getCounts();
  const trace = guard.getTrace();
  const resState = reservation?.getState?.() ?? null;
  const finalized = await finalizeScopedLiveAuthorizationGrant({
    organizationId: input.organizationId,
    accountKey: baseline.accountKey,
    monthKey: input.monthKey,
    grantId: grant.grantId,
    status: finalStatus,
    auditSummary: {
      requestCount: counts.total,
      billableRequestCount: counts.authority,
      httpStatuses: trace.map((t) => t.httpStatus),
      rateLimitIntervalsMs: trace.map(
        (t) => t.interRequestIntervalFromPrevCompletionMs,
      ),
      balanceBefore: beforeLeft,
      balanceAfter: afterLeft,
      actualCreditDeduction: actualDeduction,
      reservationId: reservation?.reservationId ?? null,
      reservationState: resState,
      driftDetected,
      note:
        executionError ??
        "Controlled single authority operation reconciled cleanly.",
    },
    storage: input.storage,
    requireDurableStorage: true,
    now,
  });

  const extraCommitted =
    resState === "committed" || resState === "uncertain" ? 10 : 0;
  return {
    status: finalStatus,
    grant: finalized,
    organizationId: input.organizationId,
    canonicalAccountKey: baseline.accountKey,
    targetUrl: input.targetUrl,
    authorityCachePopulated: false,
    engineCState: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
    balanceBefore: beforeLeft,
    balanceAfter: afterLeft,
    actualCreditDeduction: actualDeduction,
    monthlyAccountingExposure: 628 + extraCommitted,
    conservativeBuffer,
    conservativeAvailableBalance:
      afterLeft !== null ? Math.max(0, afterLeft - conservativeBuffer) : null,
    reservationId: reservation?.reservationId ?? null,
    reservationState: resState,
    authorityResponseSummary: authoritySummary,
    httpCounts: counts,
    trace,
    executionError,
  };
}
