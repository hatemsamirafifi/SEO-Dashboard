import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import {
  createInMemoryBillingReconciliationStorage,
  getSeRankingBillingReconciliationGate,
  getSeRankingBillingReconciliationRecord,
  recordSeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import { getDurableCreditLedgerExposure } from "./durable-credit-ledger";
import {
  getSeRankingAccountSpend,
  reserveSeRankingCredits,
  resetCreditGuardState,
} from "./credits";
import { SeRankingCreditExhaustedError } from "./errors";
import {
  buildHistoricalPhase4dReconciliationEventId,
  deriveHistoricalPhase4dMonthKey,
  importHistoricalPhase4dBillingRecovery,
  parseHistoricalPhase4dPilotArtifact,
  PHASE_4D_EXPECTED,
  planHistoricalPhase4dBillingRecovery,
} from "./historical-billing-recovery";

const ARTIFACT_SAMPLE = `Using secrets defined in .dev.vars
{
  "tool": "seranking-authority-pilot",
  "mode": "execute_live",
  "credentialResolution": {
    "source": "organization",
    "fpPrefix": "40eabf651529",
    "matchedActiveBinding": "5332beeb-b538-4d13-bd61-ba03ce4d7c06"
  },
  "guardTrace": [
    { "stage": "upstream_dispatched", "endpointKind": "account_subscription", "dispatchedAtUtc": "2026-12-06T22:45:14.209Z", "completedAtUtc": "2026-12-06T22:45:15.204Z" },
    { "stage": "upstream_dispatched", "endpointKind": "backlinks_authority", "dispatchedAtUtc": "2026-12-06T22:45:17.208Z", "completedAtUtc": "2026-12-06T22:45:17.461Z" },
    { "stage": "upstream_dispatched", "endpointKind": "backlinks_refdomains_count", "dispatchedAtUtc": "2026-12-06T22:45:19.462Z", "completedAtUtc": "2026-12-06T22:45:20.424Z" },
    { "stage": "upstream_dispatched", "endpointKind": "account_subscription", "dispatchedAtUtc": "2026-12-06T22:45:22.426Z", "completedAtUtc": "2026-12-06T22:45:23.291Z" }
  ],
  "expectedCredits": 528,
  "observedConsumedCredits": 0,
  "reconciliation": {
    "reservations": [
      { "operation": "backlinks_authority", "reservationId": "res_54wsc31j9tp", "estimatedUnits": 440, "state": "committed" },
      { "operation": "backlinks_refdomains_count", "reservationId": "res_8eft9hgp2as", "estimatedUnits": 88, "state": "committed" }
    ]
  },
  "subscriptionBefore": { "status": "active", "units_left": 100000 },
  "subscriptionAfter": { "status": "active", "units_left": 100000 },
  "coverageReport": { "organizationId": "delegated-local-admin" }
}`;

describe("historical Phase 4D 528-credit billing recovery", () => {
  const ACCOUNT_KEY =
    "40eabf651529abcdef0123456789abcdef0123456789abcdef0123456789abcd";

  beforeEach(() => {
    vi.restoreAllMocks();
    resetCreditGuardState();
  });

  it("parses the Phase 4D artifact despite a leading .dev.vars preamble and builds a deterministic event ID", () => {
    const artifact = parseHistoricalPhase4dPilotArtifact(ARTIFACT_SAMPLE);
    expect(artifact.expectedCredits).toBe(
      PHASE_4D_EXPECTED.totalCommittedSpend,
    );
    expect(deriveHistoricalPhase4dMonthKey(artifact)).toBe("2026-12");
    expect(buildHistoricalPhase4dReconciliationEventId(artifact)).toBe(
      "historical-phase-4d:org=delegated-local-admin:fp=40eabf651529:res=res_54wsc31j9tp,res_8eft9hgp2as:at=2026-12-06T22:45:23.291Z",
    );
  });

  it("rejects artifacts that fail Phase 4D invariant checks", () => {
    const altered = ARTIFACT_SAMPLE.replace(
      '"expectedCredits": 528',
      '"expectedCredits": 100',
    );
    expect(() => parseHistoricalPhase4dPilotArtifact(altered)).toThrow(
      /528 credits/,
    );
  });

  it("dry-run leaves disposable storage completely untouched and applies zero writes by default", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const putSpy = vi.spyOn(storage, "putCachedIfMatch");
    const artifact = parseHistoricalPhase4dPilotArtifact(ARTIFACT_SAMPLE);

    const plan = planHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: ACCOUNT_KEY,
      accountKeySource: "local_d1_binding_hash",
    });
    expect(plan.applied).toBe(false);
    expect(plan.breakdown).toEqual({
      authorityCredits: 440,
      refdomainsCredits: 88,
      totalCommittedSpend: 528,
      observedImmediateDeduction: 0,
    });
    expect(plan.expectedClassification).toBe("delayed_metering_pending");
    expect(plan.protectiveBlockPreserved).toBe(true);
    expect(plan.liveApiRequestsIssued).toBe(0);

    // Default importHistoricalPhase4dBillingRecovery without dryRun=false/confirm never writes.
    const defaultResult = await importHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: ACCOUNT_KEY,
      accountKeySource: "local_d1_binding_hash",
      storage,
    });
    expect(defaultResult.applied).toBe(false);
    expect(putSpy).not.toHaveBeenCalled();

    // Missing confirmHistoricalImport also refuses to write.
    const unconfirmed = await importHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: ACCOUNT_KEY,
      accountKeySource: "local_d1_binding_hash",
      dryRun: false,
      confirmHistoricalImport: false,
      storage,
    });
    expect(unconfirmed.applied).toBe(false);
    expect(putSpy).not.toHaveBeenCalled();

    const record = await getSeRankingBillingReconciliationRecord({
      organizationId: "delegated-local-admin",
      accountKey: ACCOUNT_KEY,
      monthKey: "2026-12",
      storage,
    });
    expect(record).toBeNull();
  });

  it("imports the 528-credit event idempotently into isolated disposable storage and preserves the protective block across restarts", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const artifact = parseHistoricalPhase4dPilotArtifact(ARTIFACT_SAMPLE);

    const first = await importHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: ACCOUNT_KEY,
      accountKeySource: "disposable_test",
      dryRun: false,
      confirmHistoricalImport: true,
      storage,
    });
    expect(first.applied).toBe(true);
    if (!first.applied) throw new Error("Expected applied=true");
    expect(first.replayed).toBe(false);
    expect(first.status).toBe("delayed_metering_pending");
    expect(first.committedLocalSpend).toBe(528);
    expect(first.protectiveBlockReason).toMatch(/delayed metering/i);

    // Re-importing the exact same artifact hits replay idempotency with ZERO double accounting.
    const replay = await importHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: ACCOUNT_KEY,
      accountKeySource: "disposable_test",
      dryRun: false,
      confirmHistoricalImport: true,
      storage,
    });
    expect(replay.applied).toBe(true);
    if (!replay.applied) throw new Error("Expected applied=true on replay");
    expect(replay.replayed).toBe(true);
    expect(replay.committedLocalSpend).toBe(528);

    // Simulated process restart: process-local Maps are wiped, but disposable R2 storage retains block + 528 floor.
    resetCreditGuardState();
    expect(getSeRankingAccountSpend("delegated-local-admin", ACCOUNT_KEY)).toBe(
      0,
    );

    await expect(
      reserveSeRankingCredits({
        organizationId: "delegated-local-admin",
        operation: "backlinks_authority",
        count: 1,
        accountKey: ACCOUNT_KEY,
        storage,
        now: new Date("2026-12-07T00:00:00.000Z"),
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    const gate = await getSeRankingBillingReconciliationGate(
      "delegated-local-admin",
      ACCOUNT_KEY,
      storage,
    );
    expect(gate.allowed).toBe(false);
    expect(gate.committedLocalSpend).toBe(528);

    // An insufficient balance-only update with 0 observed still keeps the protective block locked.
    const repeatPending = await recordSeRankingBillingReconciliationOutcome({
      organizationId: "delegated-local-admin",
      accountKey: ACCOUNT_KEY,
      monthKey: "2026-12",
      reconciliationEventId: "manual-check-pending",
      expectedCommittedSpend: 528,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage,
    });
    expect(repeatPending.resolved).toBe(false);
    expect(repeatPending.protectiveBlockReason).not.toBeNull();

    const exposure = await getDurableCreditLedgerExposure({
      organizationId: "delegated-local-admin",
      accountKey: ACCOUNT_KEY,
      monthKey: "2026-12",
      storage,
    });
    expect(exposure.committedUnits).toBe(528);
    expect(exposure.totalExposureUnits).toBe(528);
  });

  it("validates the saved Phase 4D live pilot artifact if present on disk without mutating storage", () => {
    const path =
      "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/phase-4d-live-pilot-result.json";
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      return;
    }
    const parsed = parseHistoricalPhase4dPilotArtifact(raw);
    expect(parsed.credentialResolution.fpPrefix).toBe("40eabf651529");
    expect(parsed.expectedCredits).toBe(528);
  });
});
