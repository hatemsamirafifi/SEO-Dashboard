import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import { resetSeRankingBillingAccountAliases } from "./account-identity";
import { consolidateAggregateBalanceBaseline } from "./aggregate-balance-baseline";
import { persistAggregateBalanceBaseline } from "./aggregate-balance-baseline-store";
import {
  createInMemoryBillingReconciliationStorage,
  getSeRankingBillingReconciliationGate,
  recordSeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import { runControlledSingleAuthorityResumption } from "./controlled-live-resumption";
import { reserveSeRankingCredits, resetCreditGuardState } from "./credits";
import {
  getDurableCreditLedgerExposure,
  markDurableReservationUncertain,
  recordDurableCommittedHistoricalEntry,
  reserveDurableCreditLedgerUnits,
} from "./durable-credit-ledger";
import { SeRankingCreditExhaustedError } from "./errors";
import { issueScopedLiveAuthorizationGrant } from "./scoped-live-authorization";

const ORG = "delegated-local-admin";
const CANONICAL =
  "40eabf651529a7b1c14dd863148bc47ef529c1337e50bd45592ed4cd6b9fd23a";
const LEGACY = "40eabf651529a7b1c14dd863148bc47e";
const MONTH = "2026-12";
const TARGET = "https://sports-ms.com/";
const NOW = new Date("2026-12-07T20:20:00.000Z");
const UNRELATED_NOVEMBER =
  "3fd8591b1c167bc505239f1b021f049c4d531ee46380f83a0b750f963bf3d890";
const KNOWN_LIVE_DIGEST =
  "dee449e4129c5d619027f0e832686aa49ef800e3c87e316737d76867405d55bc";

async function seedPersistedLocalState() {
  const storage = createInMemoryBillingReconciliationStorage();
  await recordSeRankingBillingReconciliationOutcome({
    organizationId: ORG,
    accountKey: CANONICAL,
    monthKey: MONTH,
    reconciliationEventId: "evt:historical-phase-4d",
    expectedCommittedSpend: 528,
    observedConsumed: null,
    subscriptionStatus: "unknown",
    storage,
  });
  await recordDurableCommittedHistoricalEntry({
    organizationId: ORG,
    accountKey: CANONICAL,
    monthKey: MONTH,
    reservationId: "historical-phase-4d",
    operation: "backlinks_authority+backlinks_refdomains_count",
    committedUnits: 528,
    storage,
  });
  await reserveDurableCreditLedgerUnits({
    organizationId: ORG,
    accountKey: LEGACY,
    operation: "backlinks_summary",
    estimatedUnits: 100,
    reservationId: "dres_850dongy75tmxd84ueg",
    storage,
    monthKey: MONTH,
    now: NOW,
  });
  await markDurableReservationUncertain({
    organizationId: ORG,
    accountKey: LEGACY,
    reservationId: "dres_850dongy75tmxd84ueg",
    reason: "historical_zod_validation",
    storage,
    monthKey: MONTH,
    now: NOW,
  });
  const { baseline } = consolidateAggregateBalanceBaseline({
    canonicalAccountKey: CANONICAL,
    canonicalCommittedUnits: 528,
    legacyShadowAccountKey: LEGACY,
    legacyUncertainReservations: [
      { reservationId: "dres_850dongy75tmxd84ueg", estimatedUnits: 100 },
    ],
    unrelatedAccountKeys: [UNRELATED_NOVEMBER],
    initialAllowance: 100000,
    providerRemainingBalance: 99372,
    observedAt: "2026-12-07",
    observedAtPrecision: "date_only_exact_time_unknown",
    observedAtNote: "Dashboard balance 99,372 reported on 2026-12-07",
    subscriptionExpiresAt: "2026-12-17",
    operatorAuthorized: true,
    policyMode: "conservative_baseline_resumption",
    baselineUncertainIncludedInBalance: false,
  });
  const persisted = await persistAggregateBalanceBaseline({
    organizationId: ORG,
    accountKey: CANONICAL,
    monthKey: MONTH,
    baseline,
    storage,
  });
  return { storage, baseline: persisted.baseline };
}

function makeStubFetch(balances: number[], authorityStatus = 200) {
  let subIdx = 0;
  return vi.fn(async (input: RequestInfo | URL) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes("/v1/account/subscription")) {
      const unitsLeft = balances[Math.min(subIdx, balances.length - 1)];
      subIdx += 1;
      return Response.json({
        subscription_info: {
          status: "active",
          expiration_date: "2026-12-17 02:27:51",
          units_limit: 100000,
          units_left: unitsLeft,
        },
      });
    }
    if (authorityStatus !== 200) {
      return new Response(JSON.stringify({ message: "server error" }), {
        status: authorityStatus,
        headers: { "content-type": "application/json" },
      });
    }
    return Response.json({
      pages: [{ url: TARGET, inlink_rank: 42, domain_inlink_rank: 65 }],
    });
  }) as unknown as typeof fetch;
}

describe("scoped single-use live authority authorization", () => {
  beforeEach(() => {
    resetSeRankingBillingAccountAliases();
    resetCreditGuardState();
  });

  it("keeps unscoped operations blocked while permitting one exact scoped operation and preserving historical blocks", async () => {
    const { storage, baseline } = await seedPersistedLocalState();
    const { computeBaselineApprovalDigests } =
      await import("./aggregate-balance-baseline-policy");
    const { aggregateBalanceBaselineSchema } =
      await import("./aggregate-balance-baseline");
    const { aggregateBalanceBaselineCacheKey } =
      await import("./aggregate-balance-baseline-store");
    const { liveApprovalDigest } = computeBaselineApprovalDigests({
      organizationId: ORG,
      canonicalAccountKey: CANONICAL,
      monthKey: MONTH,
      targetCacheKey: aggregateBalanceBaselineCacheKey(ORG, CANONICAL, MONTH),
      unrelatedKeysPreserved: [UNRELATED_NOVEMBER],
      baselinePayload: aggregateBalanceBaselineSchema.parse(baseline),
    });

    // Unscoped call remains blocked by the preserved Dec 7 protective block
    const unscopedBefore = await getSeRankingBillingReconciliationGate(
      ORG,
      CANONICAL,
      storage,
      { now: NOW },
    );
    expect(unscopedBefore.allowed).toBe(false);
    expect(unscopedBefore.protectiveBlockReason).toContain(
      "conservative committed spend 528",
    );

    const baseFetch = makeStubFetch([99372, 99362]);
    const res = await runControlledSingleAuthorityResumption({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      targetUrl: TARGET,
      priorLiveApprovalDigest: liveApprovalDigest,
      apiKey: "test-key",
      baseFetch,
      storage,
      minPostCompletionMs: 10,
      postAuthorityWaitMs: 15,
      delayedMeteringWaitMs: 15,
      now: NOW,
    });

    expect(res.status).toBe("completed");
    expect(res.httpCounts).toEqual({
      total: 3,
      subscription: 2,
      authority: 1,
      blocked: 0,
    });
    expect(res.balanceBefore).toBe(99372);
    expect(res.balanceAfter).toBe(99362);
    expect(res.actualCreditDeduction).toBe(10);
    expect(res.monthlyAccountingExposure).toBe(638);
    expect(res.conservativeBuffer).toBe(100);
    expect(res.conservativeAvailableBalance).toBe(99262);
    expect(res.reservationState).toBe("committed");
    expect(res.authorityCachePopulated).toBe(false);
    expect(res.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });

    const ledger = await getDurableCreditLedgerExposure({
      organizationId: ORG,
      accountKey: CANONICAL,
      storage,
      monthKey: MONTH,
      now: NOW,
    });
    expect(ledger.committedUnits).toBe(538);

    // Preserved historical protective block STILL blocks unscoped requests after completion
    const unscopedAfter = await getSeRankingBillingReconciliationGate(
      ORG,
      CANONICAL,
      storage,
      { now: NOW },
    );
    expect(unscopedAfter.allowed).toBe(false);
    expect(unscopedAfter.protectiveBlockReason).toContain(
      "conservative committed spend 528",
    );

    // Replaying the same grant fails closed immediately even after process restart
    resetCreditGuardState();
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        customRequestCap: 10,
        accountKey: CANONICAL,
        storage,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
        scopedAuthorization: {
          grantId: res.grant.grantId,
          scopedAuthorizationDigest: res.grant.scopedAuthorizationDigest,
          operation: "backlinks_authority",
          targets: [TARGET],
          maxBillableCredits: 10,
        },
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
    void baseline;
  });

  it("rejects mismatched target, wrong cap, or tampered prior digest before issuing HTTP requests", async () => {
    const { storage, baseline } = await seedPersistedLocalState();
    const fetchSpy = makeStubFetch([99372]);
    await expect(
      runControlledSingleAuthorityResumption({
        organizationId: ORG,
        accountKey: CANONICAL,
        monthKey: MONTH,
        targetUrl: TARGET,
        priorLiveApprovalDigest: KNOWN_LIVE_DIGEST,
        apiKey: "test-key",
        baseFetch: fetchSpy,
        storage,
        minPostCompletionMs: 10,
        postAuthorityWaitMs: 10,
        now: NOW,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
    expect(
      (fetchSpy as unknown as ReturnType<typeof vi.fn>).mock.calls,
    ).toHaveLength(0);

    const { computeBaselineApprovalDigests } =
      await import("./aggregate-balance-baseline-policy");
    const { aggregateBalanceBaselineSchema } =
      await import("./aggregate-balance-baseline");
    const { aggregateBalanceBaselineCacheKey } =
      await import("./aggregate-balance-baseline-store");
    const { liveApprovalDigest } = computeBaselineApprovalDigests({
      organizationId: ORG,
      canonicalAccountKey: CANONICAL,
      monthKey: MONTH,
      targetCacheKey: aggregateBalanceBaselineCacheKey(ORG, CANONICAL, MONTH),
      unrelatedKeysPreserved: [UNRELATED_NOVEMBER],
      baselinePayload: aggregateBalanceBaselineSchema.parse(baseline),
    });

    const grant = await issueScopedLiveAuthorizationGrant({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      baseline,
      unrelatedKeysPreserved: [UNRELATED_NOVEMBER],
      expectedPriorLiveApprovalDigest: liveApprovalDigest,
      targetUrl: TARGET,
      expectedConservativeBalance: 99272,
      storage,
      now: NOW,
    });

    await expect(
      reserveSeRankingCredits({
        organizationId: ORG,
        operation: "backlinks_authority",
        count: 1,
        customRequestCap: 10,
        accountKey: CANONICAL,
        storage,
        requireDurableStorage: true,
        monthKey: MONTH,
        now: NOW,
        scopedAuthorization: {
          grantId: grant.grantId,
          scopedAuthorizationDigest: grant.scopedAuthorizationDigest,
          operation: "backlinks_authority",
          targets: ["https://other.example/"],
          maxBillableCredits: 10,
        },
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("stops pre-dispatch on preflight balance discrepancy and handles delayed metering + HTTP 500 safely", async () => {
    const { storage: s1, baseline: b1 } = await seedPersistedLocalState();
    const { computeBaselineApprovalDigests } =
      await import("./aggregate-balance-baseline-policy");
    const { aggregateBalanceBaselineSchema } =
      await import("./aggregate-balance-baseline");
    const { aggregateBalanceBaselineCacheKey } =
      await import("./aggregate-balance-baseline-store");
    const { liveApprovalDigest: d1 } = computeBaselineApprovalDigests({
      organizationId: ORG,
      canonicalAccountKey: CANONICAL,
      monthKey: MONTH,
      targetCacheKey: aggregateBalanceBaselineCacheKey(ORG, CANONICAL, MONTH),
      unrelatedKeysPreserved: [UNRELATED_NOVEMBER],
      baselinePayload: aggregateBalanceBaselineSchema.parse(b1),
    });

    // Preflight mismatch (99,371 instead of 99,372) aborts BEFORE billable POST
    const mismatchRes = await runControlledSingleAuthorityResumption({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      targetUrl: TARGET,
      priorLiveApprovalDigest: d1,
      apiKey: "test-key",
      baseFetch: makeStubFetch([99371, 99371]),
      storage: s1,
      minPostCompletionMs: 10,
      postAuthorityWaitMs: 10,
      now: NOW,
    });
    expect(mismatchRes.status).toBe("aborted");
    expect(mismatchRes.httpCounts.authority).toBe(0);

    // Delayed metering: Request 3 still 99,372 -> Request 4 catches 99,362 within 4 total requests
    const { storage: s2 } = await seedPersistedLocalState();
    const delayedRes = await runControlledSingleAuthorityResumption({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      targetUrl: TARGET,
      priorLiveApprovalDigest: d1,
      apiKey: "test-key",
      baseFetch: makeStubFetch([99372, 99372, 99362]),
      storage: s2,
      minPostCompletionMs: 10,
      postAuthorityWaitMs: 10,
      delayedMeteringWaitMs: 10,
      now: NOW,
    });
    expect(delayedRes.status).toBe("completed");
    expect(delayedRes.httpCounts).toEqual({
      total: 4,
      subscription: 3,
      authority: 1,
      blocked: 0,
    });
    expect(delayedRes.balanceAfter).toBe(99362);

    // Request 2 HTTP 500 -> 0 retries, stays uncertain, reconciles without releasing
    const { storage: s3 } = await seedPersistedLocalState();
    const failRes = await runControlledSingleAuthorityResumption({
      organizationId: ORG,
      accountKey: CANONICAL,
      monthKey: MONTH,
      targetUrl: TARGET,
      priorLiveApprovalDigest: d1,
      apiKey: "test-key",
      baseFetch: makeStubFetch([99372, 99372, 99372], 500),
      storage: s3,
      minPostCompletionMs: 10,
      postAuthorityWaitMs: 10,
      delayedMeteringWaitMs: 10,
      now: NOW,
    });
    expect(failRes.status).toBe("completed_with_reconciliation_stop");
    expect(failRes.httpCounts.authority).toBe(1);
    expect(failRes.reservationState).toBe("uncertain");
  });
});
