import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getSeRankingAccountProtectiveBlock,
  getSeRankingAccountSpend,
  reserveSeRankingCredits,
  resetCreditGuardState,
} from "./credits";
import { SeRankingCreditExhaustedError } from "./errors";
import { runGuardedSeRankingPilotBillingSequence } from "./pilot-billing";
import { InMemoryRateLimiterCoordinator } from "./rateLimiter";

const ORG_ID = "org-pilot-billing";
const TARGETS = Array.from(
  { length: 44 },
  (_, idx) => `https://example-${idx}.com/p/${idx}`,
);

function subResponse(unitsLeft: number | null, status = "active") {
  return Response.json({
    subscription_info: {
      status,
      expiraton_date: "2026-12-17 02:27:51",
      units_limit: 100000,
      units_left: unitsLeft,
    },
  });
}

function authOkResponse() {
  return Response.json({
    pages: TARGETS.map((u, idx) => ({
      url: u,
      inlink_rank: idx,
      domain_inlink_rank: 20,
    })),
  });
}

function refOkResponse() {
  return Response.json({
    metrics: TARGETS.map((t, idx) => ({ target: t, refdomains: idx })),
  });
}

const REAL_SET_TIMEOUT = globalThis.setTimeout.bind(globalThis);

async function runWithTimers<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  const outcomePromise = promise.then(
    (value) => {
      done = true;
      return { ok: true as const, value };
    },
    (error: unknown) => {
      done = true;
      return { ok: false as const, error };
    },
  );
  for (let i = 0; i < 120; i += 1) {
    if (done) break;
    if (vi.getTimerCount() === 0) {
      await new Promise<void>((r) => {
        REAL_SET_TIMEOUT(r, 1);
      });
    } else {
      await vi.advanceTimersByTimeAsync(250);
    }
  }
  const outcome = await outcomePromise;
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

describe("runGuardedSeRankingPilotBillingSequence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T22:00:00.000Z"));
    resetCreditGuardState();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("1. releases unused reservations cleanly when Request 2 is rejected pre-dispatch", async () => {
    const baseFetch = vi.fn(async () => subResponse(100000));
    const invalidTargets = ["", ...TARGETS.slice(1)];

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: invalidTargets,
        apiKey: "key-pre-dispatch",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.guardCounts.authorityDispatched).toBe(0);
    expect(result.guardCounts.refdomainsDispatched).toBe(0);
    expect(result.ledgerSpendRecorded).toBe(0);
    expect(result.pendingUnitsRemaining).toBe(0);
    expect(result.reconciliation.status).toBe("reconciled_exact");
    expect(result.reconciliation.protectiveBlockReason).toBeNull();
    // The authority hold was dispatch-marked before the pre-dispatch rejection
    // (guard proves zero HTTP requests), so it settles as a VERIFIED zero
    // charge; the never-dispatched refdomains hold is released normally.
    expect(result.reconciliation.reservations.map((r) => r.state)).toEqual([
      "reconciled",
      "released",
    ]);
  });

  it("2. holds dispatched Request 2 timeout conservatively, blocks Request 3, paces reconciliation >= 2000ms, and releases on 0 delta", async () => {
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/backlinks/authority")) {
        throw new Error("ETIMEDOUT");
      }
      return subResponse(100000);
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-timeout-uncharged",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.guardCounts.dispatched).toBe(3);
    expect(result.guardCounts.authorityDispatched).toBe(1);
    expect(result.guardCounts.refdomainsDispatched).toBe(0);
    expect(result.guardCounts.billableFailureLatched).toBe(true);
    expect(result.observedConsumedCredits).toBe(0);
    expect(result.ledgerSpendRecorded).toBe(0);
    expect(result.pendingUnitsRemaining).toBe(0);
    expect(result.reconciliation.status).toBe("reconciled_verified_uncharged");
    expect(result.reconciliation.reservations.map((r) => r.state)).toEqual([
      "reconciled",
      "released",
    ]);
    expect(
      result.guardTrace
        .slice(1)
        .every(
          (t) => (t.interRequestIntervalFromPrevCompletionMs ?? 0) >= 2000,
        ),
    ).toBe(true);
  });

  it("3. reconciles ledger to 440 when dispatched Request 2 HTTP 500 actually deducted 440 credits", async () => {
    let subCalls = 0;
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/account/subscription")) {
        subCalls += 1;
        return subResponse(subCalls === 1 ? 100000 : 99560);
      }
      return new Response(JSON.stringify({ message: "upstream failure" }), {
        status: 500,
      });
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-500-charged",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.guardCounts.dispatched).toBe(3);
    expect(result.guardCounts.refdomainsDispatched).toBe(0);
    expect(result.observedConsumedCredits).toBe(440);
    expect(result.ledgerSpendRecorded).toBe(440);
    expect(result.pendingUnitsRemaining).toBe(0);
    expect(result.reconciliation.status).toBe("reconciled_verified_charged");
    expect(result.reconciliation.reservations.map((r) => r.state)).toEqual([
      "reconciled",
      "released",
    ]);
  });

  it("4. holds 440 conservatively & triggers isolated protective block when dispatched schema mismatch + Request 4 fails", async () => {
    let subCalls = 0;
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/account/subscription")) {
        subCalls += 1;
        if (subCalls === 1) return subResponse(100000);
        return new Response(JSON.stringify({ message: "reconcile failed" }), {
          status: 500,
        });
      }
      return Response.json({ unexpected_shape: true });
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-schema-unreconciled",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.guardCounts.dispatched).toBe(3);
    expect(result.guardCounts.refdomainsDispatched).toBe(0);
    expect(result.observedConsumedCredits).toBeNull();
    expect(result.ledgerSpendRecorded).toBe(440);
    expect(result.pendingUnitsRemaining).toBe(440);
    expect(result.reconciliation.status).toBe(
      "unreconciled_held_conservatively",
    );
    expect(result.reconciliation.uncertainCreditsHeld).toBe(440);
    expect(result.reconciliation.reservations.map((r) => r.state)).toEqual([
      "uncertain",
      "released",
    ]);
    expect(
      getSeRankingAccountProtectiveBlock(ORG_ID, result.accountKey),
    ).toContain("Unreconciled");

    await expect(
      reserveSeRankingCredits({
        organizationId: ORG_ID,
        operation: "backlinks_authority",
        count: 1,
        accountKey: result.accountKey,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    const otherRes = await reserveSeRankingCredits({
      organizationId: ORG_ID,
      operation: "backlinks_authority",
      count: 1,
      accountKey: "other-isolated-account",
    });
    expect(
      getSeRankingAccountProtectiveBlock(ORG_ID, "other-isolated-account"),
    ).toBeNull();
    expect(getSeRankingAccountSpend(ORG_ID, "other-isolated-account")).toBe(10);
    await otherRes.release();
  });

  it("5. keeps Request 2 committed (440) and handles dispatched Request 3 HTTP 500 conservatively", async () => {
    let subCalls = 0;
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/account/subscription")) {
        subCalls += 1;
        return subResponse(subCalls === 1 ? 100000 : 99560);
      }
      if (url.includes("/v1/backlinks/authority")) return authOkResponse();
      return new Response(JSON.stringify({ message: "refdomains 500" }), {
        status: 500,
      });
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-refdomains-500",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.guardCounts.dispatched).toBe(4);
    expect(result.observedConsumedCredits).toBe(440);
    expect(result.ledgerSpendRecorded).toBe(440);
    expect(result.pendingUnitsRemaining).toBe(0);
    expect(result.reconciliation.status).toBe("reconciled_verified_uncharged");
    expect(result.reconciliation.reservations.map((r) => r.state)).toEqual([
      "committed",
      "reconciled",
    ]);
  });

  it("6. detects unexpected over-consumption (600 vs 528), updates ledger, and triggers protective block", async () => {
    let subCalls = 0;
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/account/subscription")) {
        subCalls += 1;
        return subResponse(subCalls === 1 ? 100000 : 99400);
      }
      if (url.includes("/v1/backlinks/authority")) return authOkResponse();
      return refOkResponse();
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-overcharge",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.observedConsumedCredits).toBe(600);
    expect(result.ledgerSpendRecorded).toBe(600);
    expect(result.reconciliation.unexpectedConsumptionDetected).toBe(true);
    expect(result.reconciliation.protectiveBlockReason).toContain(
      "Unexpected consumption",
    );
    expect(result.executionError).toContain(
      "Unexpected SE Ranking credit consumption detected",
    );
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG_ID,
        operation: "backlinks_authority",
        count: 1,
        accountKey: result.accountKey,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("7. paces all 4 requests >= 2000ms post-completion on slow subscription response and completes exact 528 reconciliation", async () => {
    let subCalls = 0;
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/account/subscription")) {
        subCalls += 1;
        await new Promise((r) => setTimeout(r, 984));
        return subResponse(subCalls === 1 ? 100000 : 99472);
      }
      await new Promise((r) => setTimeout(r, 120));
      if (url.includes("/v1/backlinks/authority")) return authOkResponse();
      return refOkResponse();
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-happy-528",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.executionError).toBeNull();
    expect(result.guardCounts.dispatched).toBe(4);
    expect(result.observedConsumedCredits).toBe(528);
    expect(result.ledgerSpendRecorded).toBe(528);
    expect(result.pendingUnitsRemaining).toBe(0);
    expect(result.reconciliation.status).toBe("reconciled_exact");
    expect(result.reconciliation.unexpectedConsumptionDetected).toBe(false);
    expect(result.guardTrace[0].durationMs).toBeGreaterThanOrEqual(984);
    expect(
      result.guardTrace
        .slice(1)
        .map((t) => t.interRequestIntervalFromPrevCompletionMs),
    ).toEqual([2000, 2000, 2000]);
  });

  it("8. handles HTTP 429 on authority with Retry-After=5, blocks RefDomains, captures sanitized diagnostics, zero retries, and paces reconciliation", async () => {
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/backlinks/authority")) {
        return new Response(
          JSON.stringify({
            message: "Too many requests",
            detail: "Token secret-token-value",
          }),
          {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after": "5",
              "x-ratelimit-remaining": "0",
            },
          },
        );
      }
      return subResponse(100000);
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-429-retry-after",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.guardCounts.dispatched).toBe(3);
    expect(result.guardCounts.authorityDispatched).toBe(1);
    expect(result.guardCounts.refdomainsDispatched).toBe(0);
    expect(result.observedConsumedCredits).toBe(0);
    expect(result.ledgerSpendRecorded).toBe(0);
    expect(result.reconciliation.status).toBe("reconciled_verified_uncharged");
    expect(result.guardTrace[1].httpStatus).toBe(429);
    expect(result.guardTrace[1].retryAfterMs).toBe(5000);
    expect(result.guardTrace[1].rateLimitHeaders).toEqual({
      "retry-after": "5",
      "x-ratelimit-remaining": "0",
    });
    expect(result.guardTrace[1].sanitizedErrorSnippet).not.toContain(
      "secret-token-value",
    );
    expect(
      result.guardTrace[1].interRequestIntervalFromPrevCompletionMs,
    ).toBeGreaterThanOrEqual(2000);
    expect(
      result.guardTrace[2].interRequestIntervalFromPrevCompletionMs,
    ).toBeGreaterThanOrEqual(5000);
  });

  it("9. preserves full Retry-After > 60s without premature reconciliation dispatch and holds 440 uncertain billing conservatively", async () => {
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/backlinks/authority")) {
        return new Response(JSON.stringify({ message: "Too many requests" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "120" },
        });
      }
      return subResponse(100000);
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-429-long-retry-after",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.guardCounts.dispatched).toBe(2);
    expect(result.guardCounts.subscriptionDispatched).toBe(1);
    expect(result.guardCounts.authorityDispatched).toBe(1);
    expect(result.guardCounts.refdomainsDispatched).toBe(0);
    expect(result.observedConsumedCredits).toBeNull();
    expect(result.ledgerSpendRecorded).toBe(440);
    expect(result.pendingUnitsRemaining).toBe(440);
    expect(result.reconciliation.status).toBe(
      "unreconciled_held_conservatively",
    );
    expect(result.reconciliation.uncertainCreditsHeld).toBe(440);
    expect(result.reconciliation.reservations.map((r) => r.state)).toEqual([
      "uncertain",
      "released",
    ]);
    expect(result.reconciliation.protectiveBlockReason).toContain(
      "Unreconciled",
    );
  });

  it("10. keeps 528 committed with a protective block and completion timestamps when 0 deduction is observed after 2xx success", async () => {
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/account/subscription")) {
        return subResponse(100000);
      }
      if (url.includes("/v1/backlinks/authority")) return authOkResponse();
      return refOkResponse();
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-delayed-metering",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.guardCounts.dispatched).toBe(4);
    expect(result.observedConsumedCredits).toBe(0);
    expect(result.ledgerSpendRecorded).toBe(528);
    expect(result.pendingUnitsRemaining).toBe(0);
    expect(result.reconciliation.status).toBe("delayed_metering_pending");
    expect(result.reconciliation.committedBeforeReconcile).toBe(528);
    expect(result.reconciliation.unexpectedConsumptionDetected).toBe(true);
    expect(result.reconciliation.protectiveBlockReason).toContain(
      "Delayed metering pending",
    );
    expect(result.guardCounts.billableFailureLatched).toBe(true);
    expect(result.executionError).toContain("delayed_metering_pending");
    expect(result.reconciliation.reservations.map((r) => r.state)).toEqual([
      "committed",
      "committed",
    ]);
    expect(
      getSeRankingAccountProtectiveBlock(ORG_ID, result.accountKey),
    ).toContain("Delayed metering pending");
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG_ID,
        operation: "backlinks_authority",
        count: 1,
        accountKey: result.accountKey,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    expect(result.authorityCompletedAtUtc).not.toBeNull();
    expect(result.refdomainsCompletedAtUtc).not.toBeNull();
    expect(Date.parse(result.authorityCompletedAtUtc ?? "")).not.toBeNaN();
    expect(Date.parse(result.refdomainsCompletedAtUtc ?? "")).not.toBeNaN();
    expect(
      Date.parse(result.refdomainsCompletedAtUtc ?? ""),
    ).toBeGreaterThanOrEqual(Date.parse(result.authorityCompletedAtUtc ?? ""));
    const authorityTraceEntry = result.guardTrace.find(
      (entry) =>
        entry.endpointKind === "backlinks_authority" &&
        entry.stage === "upstream_dispatched",
    );
    expect(authorityTraceEntry?.completedAtUtc).toBe(
      result.authorityCompletedAtUtc,
    );
  });

  it("11. keeps 528 committed with a protective block when only a partial deduction is observed", async () => {
    let subCalls = 0;
    const baseFetch = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("/v1/account/subscription")) {
        subCalls += 1;
        return subResponse(subCalls === 1 ? 100000 : 99736);
      }
      if (url.includes("/v1/backlinks/authority")) return authOkResponse();
      return refOkResponse();
    });

    const result = await runWithTimers(
      runGuardedSeRankingPilotBillingSequence({
        targets: TARGETS,
        apiKey: "key-partial-deduction",
        baseFetch,
        organizationId: ORG_ID,
        rateLimiter: new InMemoryRateLimiterCoordinator(50),
      }),
    );

    expect(result.observedConsumedCredits).toBe(264);
    expect(result.ledgerSpendRecorded).toBe(528);
    expect(result.reconciliation.status).toBe("partial_deduction_pending");
    expect(result.reconciliation.unexpectedConsumptionDetected).toBe(true);
    expect(result.reconciliation.protectiveBlockReason).toContain(
      "Partial deduction pending",
    );
    expect(result.executionError).toContain("partial_deduction_pending");
    expect(
      getSeRankingAccountProtectiveBlock(ORG_ID, result.accountKey),
    ).toContain("Partial deduction pending");
    await expect(
      reserveSeRankingCredits({
        organizationId: ORG_ID,
        operation: "backlinks_authority",
        count: 1,
        accountKey: result.accountKey,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });
});
