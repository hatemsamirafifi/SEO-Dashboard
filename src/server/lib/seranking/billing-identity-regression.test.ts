import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  legacyTruncatedSha256Key,
  registerSeRankingBillingAccountAliases,
  resetSeRankingBillingAccountAliases,
} from "./account-identity";
import {
  BILLING_ACCOUNT_STATE_TTL_SECONDS,
  billingAccountStateCacheKey,
  readBillingAccountState,
} from "./billing-account-state";
import { isProtectedSeRankingBillingPayload } from "@/server/lib/billing-protection-persistence";
import { NON_EXPIRING_BILLING_TTL_SECONDS } from "@/server/lib/billing-protection-persistence";
import { buildHistoricalBillingIdentityDryRunPlan } from "./billing-identity-reconciliation-plan";
import {
  createInMemoryBillingReconciliationStorage,
  getSeRankingBillingReconciliationGate,
  recordSeRankingBillingReconciliationOutcome,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import { reserveSeRankingCredits, resetCreditGuardState } from "./credits";
import {
  durableCreditLedgerCacheKey,
  getDurableCreditLedgerExposure,
  markDurableReservationDispatched,
  markDurableReservationUncertain,
  reserveDurableCreditLedgerUnits,
} from "./durable-credit-ledger";
import { SeRankingCreditExhaustedError } from "./errors";
import { getApiKeyFingerprint } from "./rateLimiter";

function createTtlEnforcingDisposableCas(
  getNowMs: () => number,
): BillingReconciliationStorage {
  const store = new Map<
    string,
    { data: unknown; etag: string; expiresAtMs: number }
  >();
  let seq = 0;
  return {
    getCachedWithEtag: async (key) => {
      const entry = store.get(key);
      if (!entry) return { data: null, etag: null };
      if (getNowMs() >= entry.expiresAtMs) {
        store.delete(key);
        return { data: null, etag: null };
      }
      return { data: structuredClone(entry.data), etag: entry.etag };
    },
    putCachedIfMatch: async (key, data, ttlSeconds, expectedEtag) => {
      const existing = store.get(key);
      const alive = existing !== undefined && getNowMs() < existing.expiresAtMs;
      const matches =
        expectedEtag === null
          ? !alive
          : alive && existing.etag === expectedEtag;
      if (!matches) return false;
      seq += 1;
      store.set(key, {
        data: structuredClone(data),
        etag: `ttl_${seq}`,
        expiresAtMs: getNowMs() + ttlSeconds * 1000,
      });
      return true;
    },
  };
}

describe("Phase 5C — SE Ranking billing identity & TTL regression suite", () => {
  beforeEach(() => {
    resetSeRankingBillingAccountAliases();
    resetCreditGuardState();
  });

  afterEach(() => {
    resetSeRankingBillingAccountAliases();
    resetCreditGuardState();
  });

  it("1. getApiKeyFingerprint emits full 64-char SHA-256 hex digest matching historical recovery", async () => {
    const sampleKey = "seranking-phase5c-sample-credential";
    const expected64 = createHash("sha256").update(sampleKey).digest("hex");
    const fp = await getApiKeyFingerprint(sampleKey);
    expect(fp).toHaveLength(64);
    expect(fp).toBe(expected64);
    expect(legacyTruncatedSha256Key(fp)).toBe(expected64.slice(0, 32));
    expect(legacyTruncatedSha256Key("fpPrefix:40eabf651529")).toBeNull();
  });

  it("2. detects legacy 32-char truncated shadow (100 uncertain) alongside 64-char block (528) without double counting", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const org = "delegated-local-admin";
    const full64 =
      "40eabf651529a7b1c14dd863148bc47ef529c1337e50bd45592ed4cd6b9fd23a";
    const legacy32 = full64.slice(0, 32);
    const decTime = new Date("2026-12-07T12:05:52.432Z");

    // Seed exact 64-char Phase 4D historical 528-credit reconciliation + protective block.
    await recordSeRankingBillingReconciliationOutcome({
      organizationId: org,
      accountKey: full64,
      credentialFingerprint: full64,
      monthKey: "2026-12",
      reconciliationEventId: "evt:historical-phase-4d",
      expectedCommittedSpend: 528,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage,
    });
    await storage.putCachedIfMatch(
      durableCreditLedgerCacheKey(org, full64, "2026-12"),
      {
        version: 1,
        organizationId: org,
        accountKey: full64,
        monthKey: "2026-12",
        historicalCommittedUnits: 0,
        reservations: [
          {
            reservationId: "historical-phase-4d:res",
            operation: "backlinks_authority+backlinks_refdomains_count",
            estimatedUnits: 528,
            status: "committed",
            createdAt: "2026-12-06T22:45:17.208Z",
            dispatchedAt: "2026-12-06T22:45:17.208Z",
            endpoint: "historical_phase_4d_import",
            settledAt: "2026-12-06T22:45:23.291Z",
            settledUnits: 528,
            reason: "delayed_metering_pending",
          },
        ],
        updatedAt: "2026-12-07T01:14:44.475Z",
      },
      3600,
      null,
    );

    // Seed exact legacy 32-char split uncertain reservation (100 units) on disposable storage.
    const hold32 = await reserveDurableCreditLedgerUnits({
      organizationId: org,
      accountKey: legacy32,
      operation: "backlinks_summary",
      estimatedUnits: 100,
      monthlyCap: 2000,
      reservationId: "dres_850dongy75tmxd84ueg",
      storage,
      monthKey: "2026-12",
      now: decTime,
    });
    await markDurableReservationDispatched({
      organizationId: org,
      accountKey: legacy32,
      reservationId: hold32.reservationId,
      endpoint: "backlinks",
      storage,
      monthKey: "2026-12",
      now: decTime,
    });
    await markDurableReservationUncertain({
      organizationId: org,
      accountKey: legacy32,
      reservationId: hold32.reservationId,
      reason: "zod_target_undefined",
      storage,
      monthKey: "2026-12",
      now: decTime,
    });

    const exposure = await getDurableCreditLedgerExposure({
      organizationId: org,
      accountKey: full64,
      credentialFingerprint: full64,
      monthKey: "2026-12",
      now: decTime,
      storage,
    });
    expect(exposure.committedUnits).toBe(528);
    expect(exposure.legacyShadowUnresolvedUnits).toBe(100);
    expect(exposure.totalExposureUnits).toBe(628);

    const gate = await getSeRankingBillingReconciliationGate(
      org,
      full64,
      storage,
      {
        credentialFingerprint: full64,
        now: decTime,
      },
    );
    expect(gate.allowed).toBe(false);
    expect(gate.committedLocalSpend).toBe(528);

    await expect(
      reserveSeRankingCredits({
        organizationId: org,
        operation: "backlinks_authority",
        count: 1,
        accountKey: full64,
        credentialFingerprint: full64,
        storage,
        now: decTime,
      }),
    ).rejects.toThrow(SeRankingCreditExhaustedError);

    // Dry-run reconciliation plan inspects all 5 records without mutating anything.
    const dryRun = await buildHistoricalBillingIdentityDryRunPlan({
      organizationId: org,
      canonicalAccountKey: full64,
      monthKey: "2026-12",
      storage,
    });
    expect(dryRun.dryRunOnly).toBe(true);
    expect(dryRun.mutatedActiveStorage).toBe(false);
    expect(dryRun.clearedProtectiveBlock).toBe(false);
    expect(dryRun.truncatedLegacySummary.splitReservations).toHaveLength(1);
    expect(dryRun.consolidatedTotalsWithoutDoubleCount).toEqual({
      committedSpendFloor: 528,
      unresolvedUnits: 100,
      totalExposureUnits: 628,
      protectiveBlockActive: true,
    });
    expect(dryRun.requiresActiveStorageRepair).toBe(true);
  });

  it("3. inherits protective block from legacy 32-char state and prevents distinct keys from sharing without alias", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const org = "org-legacy-block";
    const keyA64 =
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const keyB64 =
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const legacyA32 = keyA64.slice(0, 32);
    const now = new Date("2026-12-10T00:00:00.000Z");

    await recordSeRankingBillingReconciliationOutcome({
      organizationId: org,
      accountKey: legacyA32,
      monthKey: "2026-12",
      reconciliationEventId: "evt-legacy32-block",
      expectedCommittedSpend: 200,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage,
    });

    // Canonical 64-char of Key A is blocked via legacy 32-char block; unrelated Key B stays independent.
    await expect(
      reserveSeRankingCredits({
        organizationId: org,
        operation: "backlinks_authority",
        count: 1,
        accountKey: keyA64,
        credentialFingerprint: keyA64,
        storage,
        now,
      }),
    ).rejects.toThrow(/protective block/i);

    const keyBRes = await reserveSeRankingCredits({
      organizationId: org,
      operation: "backlinks_authority",
      count: 1,
      accountKey: keyB64,
      credentialFingerprint: keyB64,
      storage,
      now,
    });
    await keyBRes.release();

    // When explicitly aliased, shared blocks apply across registered keys.
    registerSeRankingBillingAccountAliases("shared-sub-z", [keyA64, keyB64]);
    await expect(
      reserveSeRankingCredits({
        organizationId: org,
        operation: "backlinks_authority",
        count: 1,
        accountKey: keyB64,
        credentialFingerprint: keyB64,
        storage,
        now,
      }),
    ).rejects.toThrow(/protective block/i);
  });

  it("4. preserves active billing-account-state past 365 days via 5-year TTL and ETag-CAS refresh on read", async () => {
    let clockMs = Date.parse("2026-12-07T00:00:00.000Z");
    const ttlCas = createTtlEnforcingDisposableCas(() => clockMs);
    const acct =
      "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
    const org = "org-ttl-longevity";

    expect(BILLING_ACCOUNT_STATE_TTL_SECONDS).toBe(5 * 365 * 24 * 60 * 60);

    await recordSeRankingBillingReconciliationOutcome({
      organizationId: org,
      accountKey: acct,
      credentialFingerprint: acct,
      monthKey: "2026-12",
      reconciliationEventId: "evt-ttl-check",
      expectedCommittedSpend: 528,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage: ttlCas,
    });

    // Advance 370 days (> old 365-day TTL!): protective block must STILL exist and renew TTL.
    clockMs += 370 * 86_400_000;
    const stateDay370 = await readBillingAccountState({
      organizationId: org,
      billingAccountKey: acct,
      storage: ttlCas,
      now: new Date(clockMs),
    });
    expect(stateDay370).not.toBeNull();
    expect(stateDay370?.blockedMonths["2026-12"]?.committedLocalSpend).toBe(
      528,
    );

    const gateDay370 = await getSeRankingBillingReconciliationGate(
      org,
      acct,
      ttlCas,
      {
        now: new Date(clockMs),
      },
    );
    expect(gateDay370.allowed).toBe(false);
    expect(gateDay370.committedLocalSpend).toBe(528);
    expect(billingAccountStateCacheKey(org, acct)).toContain(acct);
  });

  it("5. preserves active billing blocks past a >5-year cold period with zero intermediate reads", async () => {
    let clockMs = Date.parse("2026-12-07T00:00:00.000Z");
    const ttlCas = createTtlEnforcingDisposableCas(() => clockMs);
    const putSpy = vi.spyOn(ttlCas, "putCachedIfMatch");
    const acct =
      "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
    const org = "org-cold-nonexpiring";

    await recordSeRankingBillingReconciliationOutcome({
      organizationId: org,
      accountKey: acct,
      credentialFingerprint: acct,
      monthKey: "2026-12",
      reconciliationEventId: "evt-cold-nonexpiring",
      expectedCommittedSpend: 528,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage: ttlCas,
    });

    // Both the reconciliation record and the account state must write non-expiring TTL.
    expect(
      putSpy.mock.calls.every(
        (call) => call[2] === NON_EXPIRING_BILLING_TTL_SECONDS,
      ),
    ).toBe(true);

    // Advance 6 years (2,191 days) completely cold with zero reads.
    clockMs += 2191 * 86_400_000;
    const gateYear6 = await getSeRankingBillingReconciliationGate(
      org,
      acct,
      ttlCas,
      {
        now: new Date(clockMs),
      },
    );
    expect(gateYear6.allowed).toBe(false);
    expect(gateYear6.committedLocalSpend).toBe(528);
    expect(
      isProtectedSeRankingBillingPayload(
        billingAccountStateCacheKey(org, acct),
        {
          blockedMonths: { "2026-12": { committedLocalSpend: 528 } },
          unresolvedUnitsByMonth: {},
        },
      ),
    ).toBe(true);
  });
});
