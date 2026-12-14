import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalWranglerR2CasStorage } from "../local-wrangler-r2-cas";
import {
  registerSeRankingBillingAccountAliases,
  resetSeRankingBillingAccountAliases,
} from "./account-identity";
import {
  createInMemoryBillingReconciliationStorage,
  getSeRankingBillingReconciliationGate,
  recordSeRankingBillingReconciliationOutcome,
  setForceNonTestRuntimeForTesting,
} from "./billing-reconciliation";
import { reserveSeRankingCredits, resetCreditGuardState } from "./credits";
import {
  getDurableCreditLedgerExposure,
  markDurableReservationDispatched,
  markDurableReservationUncertain,
  reserveDurableCreditLedgerUnits,
} from "./durable-credit-ledger";
import { SeRankingCreditExhaustedError } from "./errors";
import {
  importHistoricalPhase4dBillingRecovery,
  parseHistoricalPhase4dPilotArtifact,
} from "./historical-billing-recovery";

const PHASE_4D_FIXTURE = `{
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

describe("Phase 4F final billing closure invariants", () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    resetSeRankingBillingAccountAliases();
    resetCreditGuardState();
    setForceNonTestRuntimeForTesting(null);
  });

  afterEach(() => {
    setForceNonTestRuntimeForTesting(null);
    resetSeRankingBillingAccountAliases();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shares protective blocks and monthly caps across rotated/dual API keys bound to one subscription", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const orgId = "org-shared-sub";
    const billingAccountKey = "billing-account-shared-100k";
    const key1 =
      "3fd8591b1c16aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const key2 =
      "40eabf651529bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const unrelatedKey =
      "ffffffffffffcccccccccccccccccccccccccccccccccccccccccccccccccccc";
    const decNow = new Date("2026-12-10T00:00:00.000Z");

    registerSeRankingBillingAccountAliases(billingAccountKey, [key1, key2]);

    // Key 1 spends 400 credits against shared monthly cap 700
    const r1 = await reserveSeRankingCredits({
      organizationId: orgId,
      operation: "backlinks_authority",
      count: 40, // 400 credits
      accountKey: key1,
      credentialFingerprint: key1,
      customMonthlyCap: 700,
      storage,
      now: decNow,
    });
    await r1.commit(400);

    // Key 2 on the SAME subscription sees Key 1's 400 committed credits -> 350 request exceeds 700 cap
    await expect(
      reserveSeRankingCredits({
        organizationId: orgId,
        operation: "backlinks_authority",
        count: 35, // 350 credits -> 400 + 350 > 700
        accountKey: key2,
        credentialFingerprint: key2,
        customMonthlyCap: 700,
        storage,
        now: decNow,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Key 1 records delayed metering (0 observed deduction) -> protective block active
    await recordSeRankingBillingReconciliationOutcome({
      organizationId: orgId,
      accountKey: key1,
      credentialFingerprint: key1,
      monthKey: "2026-12",
      reconciliationEventId: "evt-shared-delayed-1",
      expectedCommittedSpend: 528,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage,
    });

    // Simulate process restart and check with Key 2 -> Key 2 CANNOT bypass protective block
    resetCreditGuardState();
    await expect(
      reserveSeRankingCredits({
        organizationId: orgId,
        operation: "backlinks_authority",
        count: 1,
        accountKey: key2,
        credentialFingerprint: key2,
        customMonthlyCap: 10000,
        storage,
        now: decNow,
      }),
    ).rejects.toThrow(/protective block/i);

    // Unrelated billing account remains isolated and allowed
    const otherRes = await reserveSeRankingCredits({
      organizationId: orgId,
      operation: "backlinks_authority",
      count: 1,
      accountKey: unrelatedKey,
      credentialFingerprint: unrelatedKey,
      customMonthlyCap: 10000,
      storage,
      now: decNow,
    });
    await otherRes.release();
  });

  it("fails closed on unverified or missing account identity", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    for (const badKey of [
      "",
      "   ",
      "__unscoped__",
      "unverified",
      "default",
      "fpPrefix:40eabf651529",
    ]) {
      await expect(
        reserveSeRankingCredits({
          organizationId: "org-unverified",
          operation: "backlinks_authority",
          count: 1,
          accountKey: badKey || undefined,
          storage,
        }),
      ).rejects.toThrow(SeRankingCreditExhaustedError);
    }

    const artifact = parseHistoricalPhase4dPilotArtifact(PHASE_4D_FIXTURE);
    const refused = await importHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: "fpPrefix:40eabf651529",
      accountKeySource: "fp_prefix_placeholder",
      dryRun: false,
      confirmHistoricalImport: true,
      storage,
    });
    expect(refused.applied).toBe(false);
    if (!refused.applied) {
      expect(refused.reason).toBe("unverified_account_identity_refused");
    }
  });

  it("persists protective blocks and unresolved credit exposure across more than one monthly rollover", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const orgId = "org-rollover";
    const acct = "fp-rollover-acct";
    const octDate = new Date("2026-10-15T12:00:00.000Z");

    // 1. Dispatched/uncertain hold + protective block created in 2026-10
    const hold = await reserveDurableCreditLedgerUnits({
      organizationId: orgId,
      accountKey: acct,
      operation: "backlinks_authority",
      estimatedUnits: 440,
      monthlyCap: 1000,
      storage,
      now: octDate,
    });
    await markDurableReservationDispatched({
      organizationId: orgId,
      accountKey: acct,
      reservationId: hold.reservationId,
      storage,
      monthKey: "2026-10",
      now: octDate,
    });
    await markDurableReservationUncertain({
      organizationId: orgId,
      accountKey: acct,
      reservationId: hold.reservationId,
      reason: "timeout_after_dispatch",
      storage,
      monthKey: "2026-10",
      now: octDate,
    });
    await recordSeRankingBillingReconciliationOutcome({
      organizationId: orgId,
      accountKey: acct,
      monthKey: "2026-10",
      reconciliationEventId: "evt-oct-unresolved",
      expectedCommittedSpend: 528,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage,
    });

    // 2. Two months later (2026-12) and six months later (2027-04):
    // both unresolved exposure AND protective block MUST still be active
    resetCreditGuardState();
    const decDate = new Date("2026-12-20T00:00:00.000Z");
    const aprDate = new Date("2027-04-05T00:00:00.000Z");

    const decExposure = await getDurableCreditLedgerExposure({
      organizationId: orgId,
      accountKey: acct,
      storage,
      now: decDate,
    });
    expect(decExposure.prevMonthUnresolvedUnits).toBe(440);
    expect(decExposure.totalExposureUnits).toBe(440);

    const aprExposure = await getDurableCreditLedgerExposure({
      organizationId: orgId,
      accountKey: acct,
      storage,
      now: aprDate,
    });
    expect(aprExposure.prevMonthUnresolvedUnits).toBe(440);

    await expect(
      reserveDurableCreditLedgerUnits({
        organizationId: orgId,
        accountKey: acct,
        operation: "backlinks_authority",
        estimatedUnits: 200,
        monthlyCap: 600,
        storage,
        now: aprDate,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    const decGate = await getSeRankingBillingReconciliationGate(
      orgId,
      acct,
      storage,
      {
        now: decDate,
      },
    );
    expect(decGate.allowed).toBe(false);
    expect(decGate.committedLocalSpend).toBe(528);

    const aprGate = await getSeRankingBillingReconciliationGate(
      orgId,
      acct,
      storage,
      {
        now: aprDate,
      },
    );
    expect(aprGate.allowed).toBe(false);
    expect(aprGate.monthKey).toBe("2026-10");
    await expect(
      reserveSeRankingCredits({
        organizationId: orgId,
        operation: "backlinks_authority",
        count: 1,
        accountKey: acct,
        storage,
        now: aprDate,
      }),
    ).rejects.toThrow(/protective block/i);
  });

  it("fails closed in production (non-test runtime) when durable R2 storage is unavailable", async () => {
    setForceNonTestRuntimeForTesting(true);
    await expect(
      reserveSeRankingCredits({
        organizationId: "org-prod",
        operation: "backlinks_authority",
        count: 1,
        accountKey: "fp-prod-1234",
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    await expect(
      getSeRankingBillingReconciliationGate("org-prod", "fp-prod-1234"),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    await expect(
      getDurableCreditLedgerExposure({
        organizationId: "org-prod",
        accountKey: "fp-prod-1234",
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);
  });

  it("writes BOTH durable ledgers into local Wrangler R2 SQLite + blobs and reads back cleanly after restart", async () => {
    const baseDir = mkdtempSync(path.join(tmpdir(), "r2-cas-recovery-"));
    tempDirs.push(baseDir);
    const sqlitePath = path.join(baseDir, "bucket.sqlite");
    const blobDir = path.join(baseDir, "blobs");
    mkdirSync(blobDir, { recursive: true });

    const db = new DatabaseSync(sqlitePath);
    db.exec(`CREATE TABLE _mf_objects (
      key TEXT PRIMARY KEY,
      blob_id TEXT,
      version TEXT NOT NULL,
      size INTEGER NOT NULL,
      etag TEXT NOT NULL,
      uploaded INTEGER NOT NULL,
      checksums TEXT NOT NULL,
      http_metadata TEXT NOT NULL,
      custom_metadata TEXT NOT NULL
    )`);
    db.close();

    const r2Cas = createLocalWranglerR2CasStorage({ sqlitePath, blobDir });
    const artifact = parseHistoricalPhase4dPilotArtifact(PHASE_4D_FIXTURE);
    const fullAccountKey =
      "40eabf651529abcdef0123456789abcdef0123456789abcdef0123456789abcd";

    const applied = await importHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: fullAccountKey,
      accountKeySource: "local_d1_binding",
      credentialFingerprint: fullAccountKey,
      dryRun: false,
      confirmHistoricalImport: true,
      storage: r2Cas,
    });
    expect(applied.applied).toBe(true);
    if (applied.applied) {
      expect(applied.committedLocalSpend).toBe(528);
      expect(applied.creditLedgerCommittedUnits).toBe(528);
      expect(applied.creditLedgerReplayed).toBe(false);
    }

    // Re-import is strictly idempotent on BOTH ledgers (no double charge)
    const replayed = await importHistoricalPhase4dBillingRecovery({
      artifact,
      accountKey: fullAccountKey,
      accountKeySource: "local_d1_binding",
      credentialFingerprint: fullAccountKey,
      dryRun: false,
      confirmHistoricalImport: true,
      storage: r2Cas,
    });
    expect(replayed.applied).toBe(true);
    if (replayed.applied) {
      expect(replayed.replayed).toBe(true);
      expect(replayed.creditLedgerReplayed).toBe(true);
      expect(replayed.committedLocalSpend).toBe(528);
      expect(replayed.creditLedgerCommittedUnits).toBe(528);
    }

    // Fresh process readback from the SQLite + blob store
    resetCreditGuardState();
    const freshCas = createLocalWranglerR2CasStorage({ sqlitePath, blobDir });
    const decNow = new Date("2026-12-07T00:00:00.000Z");

    const gate = await getSeRankingBillingReconciliationGate(
      "delegated-local-admin",
      fullAccountKey,
      freshCas,
      { requireDurableStorage: true, now: decNow },
    );
    expect(gate.allowed).toBe(false);
    expect(gate.committedLocalSpend).toBe(528);

    const ledgerExposure = await getDurableCreditLedgerExposure({
      organizationId: "delegated-local-admin",
      accountKey: fullAccountKey,
      monthKey: "2026-12",
      now: decNow,
      storage: freshCas,
      requireDurableStorage: true,
    });
    expect(ledgerExposure.committedUnits).toBe(528);
    expect(ledgerExposure.totalExposureUnits).toBe(528);
  });
});
