import { beforeEach, describe, expect, it } from "vitest";
import {
  BrightDataQuotaError,
  buildBrightDataAccountHash,
  commitBrightDataReservation,
  deduplicateBrightDataRequest,
  evaluateBrightDataActivationGates,
  getBrightDataSpendAsync,
  markBrightDataReservationUncertain,
  reconcileBrightDataUncertainReservation,
  recordBrightDataCacheHitEvent,
  recordBrightDataValidationRejectedEvent,
  releaseBrightDataReservation,
  reserveBrightDataCredits,
  resetBrightDataMemoryStoreForTests,
} from "./credits";
import {
  DEFAULT_BRIGHTDATA_KGR_SETTINGS,
  type BrightDataKgrSettings,
} from "./types";

const NOW_MS = Date.now();
const FRESH_LAST_VALIDATED_AT = new Date(NOW_MS).toISOString();
const FRESH_LIVE_CHECK_AT = new Date(NOW_MS - 86_400_000).toISOString();
const FUTURE_QUOTA_RESET_AT = new Date(NOW_MS + 30 * 86_400_000).toISOString();

function readySettings(
  overrides: Partial<BrightDataKgrSettings> = {},
): BrightDataKgrSettings {
  return {
    ...DEFAULT_BRIGHTDATA_KGR_SETTINGS,
    enabled: true,
    zone: "serp_api1",
    verifiedFreeAllowance: 4992,
    billingReconciliationStatus: "verified",
    paidOveragePreventionVerified: true,
    lastValidatedAt: FRESH_LAST_VALIDATED_AT,
    totalMonthlyFreeAllowance: 5000,
    previouslyConfirmedConsumption: 8,
    sharedExternalUsage: 0,
    quotaResetPeriod: "monthly_calendar",
    quotaResetAt: FUTURE_QUOTA_RESET_AT,
    paidOverageEvidenceStatus: "hard_cap_verified",
    paidOverageEvidenceNote:
      "Control Panel: auto-recharge disabled and spend limit stops requests (verified hard cap).",
    lastLiveCheckAt: FRESH_LIVE_CHECK_AT,
    lastLiveCheckZoneActive: true,
    lastLiveCheckBustAction: "off",
    lastLiveCheckBalance: 0,
    ...overrides,
  };
}

describe("Bright Data fail-closed credit ledger", () => {
  beforeEach(() => {
    resetBrightDataMemoryStoreForTests();
  });

  it("blocks when provider disabled, unknown balance/plan, or delayed reconciliation", async () => {
    const disabled = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({ enabled: false }),
    });
    expect(disabled.ok).toBe(false);
    if (!disabled.ok) expect(disabled.status).toBe("PROVIDER_DISABLED");

    const unknownAllowance = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({ verifiedFreeAllowance: null }),
    });
    expect(unknownAllowance.ok).toBe(false);
    if (!unknownAllowance.ok)
      expect(unknownAllowance.status).toBe("BILLING_UNCERTAIN");

    const pendingRecon = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({ billingReconciliationStatus: "pending" }),
    });
    expect(pendingRecon.ok).toBe(false);
    if (!pendingRecon.ok) expect(pendingRecon.status).toBe("BILLING_UNCERTAIN");

    await expect(
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: buildBrightDataAccountHash("tok-1"),
        apiKey: "tok-1",
        settings: readySettings({ billingReconciliationStatus: "pending" }),
        requestFingerprint: "fp-1",
      }),
    ).rejects.toMatchObject({ code: "BILLING_UNCERTAIN" });
  });

  it("blocks when paid-overage prevention is unverified or free-credit evidence is missing, unparseable, or stale", async () => {
    // Unverified provider-side paid overage prevention.
    const unverifiedOverage = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({ paidOveragePreventionVerified: false }),
    });
    expect(unverifiedOverage.ok).toBe(false);
    if (!unverifiedOverage.ok) {
      expect(unverifiedOverage.status).toBe("BILLING_UNCERTAIN");
      expect(unverifiedOverage.reason).toContain(
        "paid overage and auto-recharge prevention is not verified",
      );
      expect(unverifiedOverage.reason).toContain("not a hard cap");
    }

    // Missing evidence timestamp.
    const missingEvidence = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({ lastValidatedAt: null }),
    });
    expect(missingEvidence.ok).toBe(false);
    if (!missingEvidence.ok) {
      expect(missingEvidence.status).toBe("BILLING_UNCERTAIN");
      expect(missingEvidence.reason).toContain("missing or stale");
    }

    // Unparseable evidence timestamp.
    const unparseableEvidence = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({ lastValidatedAt: "not-a-timestamp" }),
    });
    expect(unparseableEvidence.ok).toBe(false);
    if (!unparseableEvidence.ok) {
      expect(unparseableEvidence.status).toBe("BILLING_UNCERTAIN");
      expect(unparseableEvidence.reason).toContain("missing or stale");
    }

    // Deterministic staleness: evidence 31 days before the fixed nowMs.
    const nowMs = Date.parse("2026-12-07T00:00:00.000Z");
    const staleEvidence = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        lastValidatedAt: "2026-11-05T00:00:00.000Z", // 32 days before nowMs
      }),
      nowMs,
    });
    expect(staleEvidence.ok).toBe(false);
    if (!staleEvidence.ok) {
      expect(staleEvidence.status).toBe("BILLING_UNCERTAIN");
      expect(staleEvidence.reason).toContain(">30 days old");
    }

    // Fresh evidence (29 days before nowMs) passes the evidence freshness gate
    // (all hardening gates satisfied with deterministic timestamps).
    const freshEvidence = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        lastValidatedAt: "2026-11-08T00:00:00.000Z", // 29 days before nowMs
        lastLiveCheckAt: "2026-12-01T00:00:00.000Z", // 6 days before nowMs
        quotaResetAt: "2027-01-01T00:00:00.000Z", // future
      }),
      nowMs,
    });
    expect(freshEvidence.ok).toBe(true);

    // Verified + fresh settings still reserve cleanly end-to-end.
    const reservation = await reserveBrightDataCredits({
      organizationId: "org-1",
      projectId: "proj-1",
      accountHash: buildBrightDataAccountHash("tok-verified"),
      apiKey: "tok-verified",
      settings: readySettings(),
      requestFingerprint: "fp-verified",
    });
    expect(reservation.status).toBe("reserved");

    // Live reservations are also blocked when the evidence is stale.
    await expect(
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: buildBrightDataAccountHash("tok-stale"),
        apiKey: "tok-stale",
        settings: readySettings({
          lastValidatedAt: new Date(Date.now() - 31 * 86_400_000).toISOString(),
        }),
        requestFingerprint: "fp-stale",
      }),
    ).rejects.toMatchObject({ code: "BILLING_UNCERTAIN" });
  });

  it("enforces daily, monthly, verified free-pool, and outbound attempt caps", async () => {
    const acct = buildBrightDataAccountHash("tok-cap");

    // Daily cap of 2
    const dailySettings = readySettings({ dailyRequestLimit: 2 });
    const r1 = await reserveBrightDataCredits({
      organizationId: "org-1",
      projectId: "proj-1",
      accountHash: acct,
      apiKey: "tok-cap",
      settings: dailySettings,
      requestFingerprint: "fp-1",
    });
    await commitBrightDataReservation({ reservation: r1, summary: "ok 1" });
    const r2 = await reserveBrightDataCredits({
      organizationId: "org-1",
      projectId: "proj-1",
      accountHash: acct,
      apiKey: "tok-cap",
      settings: dailySettings,
      requestFingerprint: "fp-2",
    });
    await commitBrightDataReservation({ reservation: r2, summary: "ok 2" });

    await expect(
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: acct,
        apiKey: "tok-cap",
        settings: dailySettings,
        requestFingerprint: "fp-3",
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });

    // Free pool lower than monthlyRequestLimit (e.g. verifiedFreeAllowance = 2)
    const poolSettings = readySettings({
      dailyRequestLimit: 100,
      monthlyRequestLimit: 3000,
      verifiedFreeAllowance: 2,
    });
    await expect(
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: acct,
        apiKey: "tok-cap",
        settings: poolSettings,
        requestFingerprint: "fp-pool",
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });

    // Outbound attempt cap (including released 4xx requests)
    resetBrightDataMemoryStoreForTests();
    const attemptSettings = readySettings({
      dailyRequestLimit: 10,
      maxOutboundAttemptsPerDay: 1,
    });
    const ra = await reserveBrightDataCredits({
      organizationId: "org-1",
      projectId: "proj-1",
      accountHash: acct,
      apiKey: "tok-cap",
      settings: attemptSettings,
      requestFingerprint: "fp-att-1",
    });
    await releaseBrightDataReservation({ reservation: ra, reason: "HTTP 400" });
    await expect(
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: acct,
        apiKey: "tok-cap",
        settings: attemptSettings,
        requestFingerprint: "fp-att-2",
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
  });

  it("blocks further requests on uncertain charges until reconciled and isolates switched accounts", async () => {
    const acctA = buildBrightDataAccountHash("tok-A");
    const acctB = buildBrightDataAccountHash("tok-B");
    const settings = readySettings();

    const r = await reserveBrightDataCredits({
      organizationId: "org-1",
      projectId: "proj-1",
      accountHash: acctA,
      apiKey: "tok-A",
      settings,
      requestFingerprint: "fp-empty-200",
    });
    // Empty HTTP 200 or malformed payload must mark uncertain (not release)
    await markBrightDataReservationUncertain({
      reservation: r,
      errorMessage: "EMPTY_HTTP_200_BODY",
      summary: "empty 200 held uncertain",
    });

    await expect(
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: acctA,
        apiKey: "tok-A",
        settings,
        requestFingerprint: "fp-next",
      }),
    ).rejects.toBeInstanceOf(BrightDataQuotaError);

    // Account B has an isolated ledger and is unaffected, while org telemetry remains distinct
    const rB = await reserveBrightDataCredits({
      organizationId: "org-1",
      projectId: "proj-1",
      accountHash: acctB,
      apiKey: "tok-B",
      settings,
      requestFingerprint: "fp-b",
    });
    await commitBrightDataReservation({ reservation: rB, summary: "ok B" });

    // Reconcile uncertain charge on A -> A unblocks
    await reconcileBrightDataUncertainReservation({
      reservation: r,
      verifiedUnits: 1,
      auditNote: "Confirmed 1 unit in Bright Data zone bw",
    });
    const rA2 = await reserveBrightDataCredits({
      organizationId: "org-1",
      projectId: "proj-1",
      accountHash: acctA,
      apiKey: "tok-A",
      settings,
      requestFingerprint: "fp-a2",
    });
    expect(rA2.status).toBe("reserved");

    const spendA = await getBrightDataSpendAsync({
      organizationId: "org-1",
      accountHash: acctA,
    });
    expect(spendA.account.monthlySpent).toBe(1);
    expect(spendA.account.monthlyReserved).toBe(1);
  });

  it("never lets the operator checkbox alone activate: hard-cap evidence, fresh live check, and consistent quota fields are all required", () => {
    const nowMs = Date.parse("2026-12-07T00:00:00.000Z");
    const deterministic = {
      lastValidatedAt: "2026-11-08T00:00:00.000Z",
      lastLiveCheckAt: "2026-12-01T00:00:00.000Z",
      quotaResetAt: "2027-01-01T00:00:00.000Z",
    };

    // Checkbox checked but hard-cap evidence status is not hard_cap_verified.
    const unverifiedEvidence = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        paidOverageEvidenceStatus: "unverified",
      }),
      nowMs,
    });
    expect(unverifiedEvidence.ok).toBe(false);
    if (!unverifiedEvidence.ok) {
      expect(unverifiedEvidence.status).toBe("BILLING_UNCERTAIN");
      expect(unverifiedEvidence.reason).toContain(
        "operator checkbox alone is not sufficient",
      );
    }

    // hard_cap_verified status but an empty evidence note.
    const missingNote = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        paidOverageEvidenceNote: "  ",
      }),
      nowMs,
    });
    expect(missingNote.ok).toBe(false);
    if (!missingNote.ok) {
      expect(missingNote.reason).toContain("hard-cap evidence note is missing");
    }

    // Notification-only bust action is explicitly NOT a hard spending cap.
    const notifyOnly = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        lastLiveCheckBustAction: "notify",
      }),
      nowMs,
    });
    expect(notifyOnly.ok).toBe(false);
    if (!notifyOnly.ok) {
      expect(notifyOnly.status).toBe("BILLING_UNCERTAIN");
      expect(notifyOnly.reason).toContain(
        "$10/mo notification limit is NOT a hard spending cap",
      );
    }

    // Stale live check (older than 7 days) fails closed.
    const staleLiveCheck = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        lastLiveCheckAt: "2026-11-20T00:00:00.000Z", // 17 days before nowMs
      }),
      nowMs,
    });
    expect(staleLiveCheck.ok).toBe(false);
    if (!staleLiveCheck.ok) {
      expect(staleLiveCheck.reason).toContain("missing or older than 7 days");
    }

    // Live check that did not confirm an active SERP zone.
    const zoneInactive = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        lastLiveCheckZoneActive: false,
      }),
      nowMs,
    });
    expect(zoneInactive.ok).toBe(false);
    if (!zoneInactive.ok) {
      expect(zoneInactive.reason).toContain("did not confirm the SERP zone");
    }

    // Inconsistent quota fields: 8 + 4995 > 5000.
    const inconsistentQuota = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        verifiedFreeAllowance: 4995,
      }),
      nowMs,
    });
    expect(inconsistentQuota.ok).toBe(false);
    if (!inconsistentQuota.ok) {
      expect(inconsistentQuota.reason).toContain(
        "Quota fields are inconsistent",
      );
    }

    // Unknown quota total or unknown reset schedule fail closed.
    const unknownTotal = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        totalMonthlyFreeAllowance: null,
      }),
      nowMs,
    });
    expect(unknownTotal.ok).toBe(false);
    if (!unknownTotal.ok) {
      expect(unknownTotal.reason).toContain(
        "Total monthly free allowance is unknown",
      );
    }

    const unknownReset = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        quotaResetPeriod: "unknown",
      }),
      nowMs,
    });
    expect(unknownReset.ok).toBe(false);
    if (!unknownReset.ok) {
      expect(unknownReset.reason).toContain("Quota reset period is unknown");
    }

    const pastReset = evaluateBrightDataActivationGates({
      apiKey: "tok-1",
      settings: readySettings({
        ...deterministic,
        quotaResetAt: "2026-12-01T00:00:00.000Z", // before nowMs
      }),
      nowMs,
    });
    expect(pastReset.ok).toBe(false);
    if (!pastReset.ok) {
      expect(pastReset.reason).toContain("not in the future");
    }
  });

  it("shrinks the remaining free pool by shared external usage before any monthly reservation", async () => {
    const acct = buildBrightDataAccountHash("tok-shared-usage");
    const settings = readySettings({
      verifiedFreeAllowance: 5,
      sharedExternalUsage: 4,
      monthlyRequestLimit: 3000,
    });

    const first = await reserveBrightDataCredits({
      organizationId: "org-1",
      projectId: "proj-1",
      accountHash: acct,
      apiKey: "tok-shared-usage",
      settings,
      requestFingerprint: "fp-shared-1",
    });
    expect(first.status).toBe("reserved");
    await commitBrightDataReservation({ reservation: first, summary: "ok 1" });

    // effectiveMonthlyLimit = min(3000, max(0, 5 - 4)) = 1 — exhausted now.
    await expect(
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: acct,
        apiKey: "tok-shared-usage",
        settings,
        requestFingerprint: "fp-shared-2",
      }),
    ).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
  });

  it("serializes parallel reservations, deduplicates in-flight lookups, and logs cache hits at zero cost", async () => {
    const acct = buildBrightDataAccountHash("tok-par");
    const settings = readySettings({ dailyRequestLimit: 2 });

    const settled = await Promise.allSettled([
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: acct,
        apiKey: "tok-par",
        settings,
        requestFingerprint: "p1",
      }),
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: acct,
        apiKey: "tok-par",
        settings,
        requestFingerprint: "p2",
      }),
      reserveBrightDataCredits({
        organizationId: "org-1",
        projectId: "proj-1",
        accountHash: acct,
        apiKey: "tok-par",
        settings,
        requestFingerprint: "p3",
      }),
    ]);
    const fulfilled = settled.filter((s) => s.status === "fulfilled");
    const rejected = settled.filter((s) => s.status === "rejected");
    expect(fulfilled).toHaveLength(2);
    expect(rejected).toHaveLength(1);

    let runs = 0;
    const [d1, d2] = await Promise.all([
      deduplicateBrightDataRequest("same-key", async () => {
        runs += 1;
        return 42;
      }),
      deduplicateBrightDataRequest("same-key", async () => {
        runs += 1;
        return 42;
      }),
    ]);
    expect(runs).toBe(1);
    expect(d1).toBe(42);
    expect(d2).toBe(42);

    await recordBrightDataCacheHitEvent({
      organizationId: "org-1",
      accountHash: acct,
      projectId: "proj-1",
      summary: "cache hit",
    });
    await recordBrightDataValidationRejectedEvent({
      organizationId: "org-1",
      accountHash: acct,
      projectId: "proj-1",
      summary: "local validation failed",
    });

    const spend = await getBrightDataSpendAsync({
      organizationId: "org-1",
      accountHash: acct,
    });
    expect(spend.telemetry.cacheHits).toBe(1);
    expect(spend.telemetry.avoidedRequests).toBe(2);
    expect(spend.telemetry.observedUnits).toBe(0);
  });
});
