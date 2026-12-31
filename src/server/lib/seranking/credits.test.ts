import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  estimateCreditCost,
  assertBalanceSufficient,
  reserveSeRankingCredits,
  resetCreditGuardState,
  invalidateSeRankingAccountEntitlementCache,
  getOrganizationSeRankingSpend,
  getSeRankingAccountSpend,
  DEFAULT_REQUEST_CREDIT_CAP,
  DEFAULT_MONTHLY_CREDIT_CAP,
  SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET,
  SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET,
  SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET,
  SERANKING_BACKLINKS_BATCH_MAX_TARGETS,
} from "./credits";
import {
  SeRankingCreditExhaustedError,
  SeRankingLocalBudgetError,
} from "./errors";
import type { SeRankingClient } from "./client";

describe("Credit Budget Protection — Priority 3", () => {
  const getSubscriptionMock = vi.fn();
  const mockClient = {
    getSubscription: getSubscriptionMock,
  } as unknown as SeRankingClient;

  beforeEach(() => {
    vi.clearAllMocks();
    resetCreditGuardState();
  });

  describe("estimateCreditCost", () => {
    it("exports sensible default caps", () => {
      expect(DEFAULT_REQUEST_CREDIT_CAP).toBe(2000);
      expect(DEFAULT_MONTHLY_CREDIT_CAP).toBe(80000);
    });

    it("estimates credit cost accurately across operations", () => {
      expect(estimateCreditCost("account_subscription")).toBe(0);
      expect(estimateCreditCost("keyword_metrics", 5)).toBe(100);
      expect(estimateCreditCost("keyword_ideas", 10)).toBe(100);
      expect(estimateCreditCost("domain_overview")).toBe(100);
      expect(estimateCreditCost("domain_competitors")).toBe(100);
      expect(estimateCreditCost("backlinks_summary")).toBe(100);
      expect(estimateCreditCost("backlinks_history", 30)).toBe(40);
    });

    it("prices backlinks_authority at 10 credits per target", () => {
      expect(SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET).toBe(10);
      expect(estimateCreditCost("backlinks_authority", 1)).toBe(10);
      expect(estimateCreditCost("backlinks_authority", 58)).toBe(580);
      expect(estimateCreditCost("backlinks_authority", 100)).toBe(1000);
      expect(estimateCreditCost("backlinks_authority", 0)).toBe(0);
    });

    it("prices backlinks_refdomains_count at 2 credits per target", () => {
      expect(SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET).toBe(2);
      expect(estimateCreditCost("backlinks_refdomains_count", 1)).toBe(2);
      expect(estimateCreditCost("backlinks_refdomains_count", 58)).toBe(116);
      expect(estimateCreditCost("backlinks_refdomains_count", 100)).toBe(200);
    });

    it("keeps the combined independent-pilot constant at authority + refdomains", () => {
      expect(SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET).toBe(12);
      expect(
        SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET +
          SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET,
      ).toBe(SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET);
      expect(SERANKING_BACKLINKS_BATCH_MAX_TARGETS).toBe(100);
      // 100 URLs * 12 combined credits == the 1200-credit pilot ceiling.
      expect(
        SERANKING_BACKLINKS_BATCH_MAX_TARGETS *
          SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET,
      ).toBe(1200);
    });
  });

  describe("assertBalanceSufficient", () => {
    it("throws when subscription is expired or disabled", () => {
      expect(() =>
        assertBalanceSufficient(
          { status: "expired", units_left: 5000, units_limit: 10000 },
          100,
        ),
      ).toThrow(SeRankingCreditExhaustedError);

      expect(() =>
        assertBalanceSufficient(
          { status: "disabled", units_left: 5000, units_limit: 10000 },
          100,
        ),
      ).toThrow(SeRankingCreditExhaustedError);
    });

    it("throws when units_left is less than estimated cost", () => {
      expect(() =>
        assertBalanceSufficient(
          { status: "active", units_left: 50, units_limit: 10000 },
          100,
        ),
      ).toThrow(/insufficient/i);
    });

    it("passes when units_left is sufficient", () => {
      expect(() =>
        assertBalanceSufficient(
          { status: "active", units_left: 500, units_limit: 10000 },
          100,
        ),
      ).not.toThrow();
    });

    it("returns immediately for 0-credit operations", () => {
      expect(() =>
        assertBalanceSufficient(
          { status: "expired", units_left: null, units_limit: null },
          0,
        ),
      ).not.toThrow();
    });

    it("fails closed on the LIVE expired-trial snapshot with misspelled expiraton_date (nominal units NOT spendable)", () => {
      expect(() =>
        assertBalanceSufficient(
          {
            status: "expired",
            units_left: 85322,
            units_limit: 100000,
            expiration_date: "2026-11-24 00:59:46",
          },
          100,
        ),
      ).toThrow(/blocked_subscription_expired_wallet_unknown/);

      // The error names nominal vs spendable balance and wallet status.
      expect(() =>
        assertBalanceSufficient(
          { status: "expired", units_left: 85322, units_limit: 100000 },
          100,
        ),
      ).toThrow(
        /subscription status 'expired'.*spendable units.*nominal units_left: 85322.*wallet status 'unknown'.*Insufficient/s,
      );
    });

    it("authorizes a verified funded dedicated wallet despite an expired subscription", () => {
      expect(() =>
        assertBalanceSufficient(
          { status: "expired", units_left: 0, units_limit: 100000 },
          100,
          {
            status: "active",
            unitsLeft: 600,
            verificationSource: "manual_dashboard_attestation",
          },
        ),
      ).not.toThrow();
    });

    it("rejects a general-account-balance wallet claim even when it lists enough units", () => {
      expect(() =>
        assertBalanceSufficient(
          { status: "expired", units_left: 0, units_limit: 100000 },
          100,
          {
            status: "active",
            unitsLeft: 900000,
            verificationSource: "documented_api_endpoint",
            isGeneralAccountBalance: true,
          },
        ),
      ).toThrow(/blocked_subscription_expired_wallet_unknown/);
    });

    it("still requires matching wallet credits when the wallet is the only source", () => {
      expect(() =>
        assertBalanceSufficient(
          { status: "expired", units_left: 0, units_limit: 100000 },
          700,
          {
            status: "active",
            unitsLeft: 600,
            verificationSource: "manual_dashboard_attestation",
          },
        ),
      ).toThrow(/Insufficient/);
    });

    it("blocks an active subscription without a numeric balance as unverified entitlement", () => {
      expect(() =>
        assertBalanceSufficient(
          { status: "active", units_left: null, units_limit: null },
          100,
        ),
      ).toThrow(/blocked_unverified_entitlement/);
    });
  });

  describe("reserveSeRankingCredits", () => {
    it("rejects when estimated cost exceeds per-request cap", async () => {
      // 300 keyword ideas * 10 credits = 3000 credits > default cap of 2000
      await expect(
        reserveSeRankingCredits({
          organizationId: "org-1",
          operation: "keyword_ideas",
          count: 300,
          client: mockClient,
          accountKey: "test-key",
        }),
      ).rejects.toThrow(/per-request cap/i);
    });

    it("enforces per-organization monthly budget limit", async () => {
      getSubscriptionMock.mockResolvedValue({
        status: "active",
        units_left: 500000,
        units_limit: 1000000,
      });

      // Simulate reservations reaching the monthly cap (e.g. custom cap 500)
      const res1 = await reserveSeRankingCredits({
        organizationId: "budget-org",
        operation: "domain_overview", // 100 credits
        customMonthlyCap: 150,
        client: mockClient,
        accountKey: "test-key",
      });
      await res1.commit();

      // Next reservation for 100 credits would exceed 150 monthly limit
      await expect(
        reserveSeRankingCredits({
          organizationId: "budget-org",
          operation: "domain_overview", // 100 credits
          customMonthlyCap: 150,
          client: mockClient,
          accountKey: "test-key",
        }),
      ).rejects.toThrow(/monthly credit limit reached/i);
    });

    it("reconciles reservation upon release if an operation fails", async () => {
      getSubscriptionMock.mockResolvedValue({
        status: "active",
        units_left: 500000,
        units_limit: 1000000,
      });

      const res = await reserveSeRankingCredits({
        organizationId: "rollback-org",
        operation: "domain_overview", // 100 credits
        customMonthlyCap: 150,
        client: mockClient,
        accountKey: "test-key",
      });

      // Release without committing
      await res.release();

      // Now another reservation can succeed because prior spend was rolled back
      const res2 = await reserveSeRankingCredits({
        organizationId: "rollback-org",
        operation: "domain_overview",
        customMonthlyCap: 150,
        client: mockClient,
        accountKey: "test-key",
      });
      await res2.commit();
    });

    it("forces subscription balance refresh when cached balance is low", async () => {
      // First call for cheap operation (5 units) caches a low balance of 10 units
      getSubscriptionMock
        .mockResolvedValueOnce({
          status: "active",
          units_left: 10,
          units_limit: 1000,
        })
        .mockResolvedValueOnce({
          // Refreshed call after user topped up
          status: "active",
          units_left: 2000,
          units_limit: 10000,
        });

      // Cheap operation succeeds with 10 units and caches the balance
      const res1 = await reserveSeRankingCredits({
        organizationId: "refresh-org",
        operation: "keyword_longtail", // 5 units
        count: 5,
        client: mockClient,
        accountKey: "test-key",
      });
      await res1.commit();
      expect(getSubscriptionMock).toHaveBeenCalledTimes(1);

      // Subsequent 100-unit operation sees cached 10 is low, forces a refresh, and gets 2000 units
      const res2 = await reserveSeRankingCredits({
        organizationId: "refresh-org",
        operation: "domain_overview", // 100 units
        client: mockClient,
        accountKey: "test-key",
      });

      expect(res2.estimatedUnits).toBe(100);
      expect(getSubscriptionMock).toHaveBeenCalledTimes(2);
      await res2.commit();
    });

    it("never reuses a cached expired subscription and refreshes before authorizing", async () => {
      // First call returns the LIVE Phase 4A expired-trial shape: fail-closed.
      getSubscriptionMock
        .mockResolvedValueOnce({
          status: "expired",
          units_left: 85322,
          units_limit: 100000,
        })
        .mockResolvedValueOnce({
          // Second call: an active subscription (e.g. renewed between calls).
          status: "active",
          units_left: 600,
          units_limit: 100000,
        });

      await expect(
        reserveSeRankingCredits({
          organizationId: "expired-cache-org",
          operation: "domain_overview", // 100 credits
          client: mockClient,
          accountKey: "expired-cache-key",
        }),
      ).rejects.toThrow(/blocked_subscription_expired_wallet_unknown/);

      // The expired cache entry must NOT be reused even inside the TTL...
      const res = await reserveSeRankingCredits({
        organizationId: "expired-cache-org",
        operation: "domain_overview",
        client: mockClient,
        accountKey: "expired-cache-key",
      });
      await res.commit();
      // ...so a second subscription fetch happened.
      expect(getSubscriptionMock).toHaveBeenCalledTimes(2);
    });

    it("only reuses cached subscriptions that are active with sufficient measured units", async () => {
      getSubscriptionMock.mockResolvedValue({
        status: "active",
        units_left: 2000,
        units_limit: 100000,
      });

      const res = await reserveSeRankingCredits({
        organizationId: "reuse-org",
        operation: "domain_overview",
        client: mockClient,
        accountKey: "reuse-key",
      });
      await res.commit();
      expect(getSubscriptionMock).toHaveBeenCalledTimes(1);

      // Cached active 1900 >= 100 estimated: reused without a refetch.
      const res2 = await reserveSeRankingCredits({
        organizationId: "reuse-org",
        operation: "domain_overview",
        client: mockClient,
        accountKey: "reuse-key",
      });
      await res2.commit();
      expect(getSubscriptionMock).toHaveBeenCalledTimes(1);
    });

    it("authorizes an expired subscription when a verified funded wallet is supplied", async () => {
      getSubscriptionMock.mockResolvedValue({
        status: "expired",
        units_left: 85322,
        units_limit: 100000,
      });

      const res = await reserveSeRankingCredits({
        organizationId: "wallet-org",
        operation: "domain_overview", // 100 credits
        client: mockClient,
        accountKey: "wallet-key",
        wallet: {
          status: "active",
          unitsLeft: 600,
          verificationSource: "manual_dashboard_attestation",
        },
      });
      expect(res.estimatedUnits).toBe(100);
      await res.commit();
    });

    it("rejects wallet-fallback reservations backed only by a general account balance", async () => {
      getSubscriptionMock.mockResolvedValue({
        status: "expired",
        units_left: 0,
        units_limit: 100000,
      });

      await expect(
        reserveSeRankingCredits({
          organizationId: "general-balance-org",
          operation: "domain_overview",
          client: mockClient,
          accountKey: "general-balance-key",
          wallet: {
            status: "active",
            unitsLeft: 900000,
            verificationSource: "documented_api_endpoint",
            isGeneralAccountBalance: true,
          },
        }),
      ).rejects.toThrow(/blocked_subscription_expired_wallet_unknown/);
    });

    it("invalidates entitlement caches per account without reusing prior-account state on key rotation", async () => {
      const expiredMock = vi.fn(async () => ({
        status: "expired" as const,
        units_left: 85322,
        units_limit: 100000,
      }));
      const activeMock = vi.fn(async () => ({
        status: "active" as const,
        units_left: 5000,
        units_limit: 100000,
      }));

      // Account A cached/attempted -> blocked
      await expect(
        reserveSeRankingCredits({
          organizationId: "rotate-org",
          operation: "domain_overview",
          client: { getSubscription: expiredMock },
          accountKey: "fp-account-a",
        }),
      ).rejects.toThrow(/blocked_subscription_expired_wallet_unknown/);
      expect(expiredMock).toHaveBeenCalledTimes(1);

      // Account B (distinct key fingerprint) never reuses Account A's cached state
      const resB = await reserveSeRankingCredits({
        organizationId: "rotate-org",
        operation: "domain_overview",
        client: { getSubscription: activeMock },
        accountKey: "fp-account-b",
      });
      await resB.commit();
      expect(activeMock).toHaveBeenCalledTimes(1);

      // Invalidating Account A forces a fresh check for A while keeping B cached
      invalidateSeRankingAccountEntitlementCache("fp-account-a");
      const resB2 = await reserveSeRankingCredits({
        organizationId: "rotate-org",
        operation: "domain_overview",
        client: { getSubscription: activeMock },
        accountKey: "fp-account-b",
      });
      await resB2.commit();
      expect(activeMock).toHaveBeenCalledTimes(1);

      await expect(
        reserveSeRankingCredits({
          organizationId: "rotate-org",
          operation: "domain_overview",
          client: { getSubscription: expiredMock },
          accountKey: "fp-account-a",
        }),
      ).rejects.toThrow(/blocked_subscription_expired_wallet_unknown/);
      expect(expiredMock).toHaveBeenCalledTimes(2);
    });

    it("isolates monthly quota ledgers across rotated accounts (never merges balances)", async () => {
      getSubscriptionMock.mockResolvedValue({
        status: "active",
        units_left: 500000,
        units_limit: 1000000,
      });

      // Spend 100 under Account A (monthly cap 150)
      const resA = await reserveSeRankingCredits({
        organizationId: "iso-org",
        operation: "domain_overview", // 100 credits
        customMonthlyCap: 150,
        client: mockClient,
        accountKey: "fp-old-account",
      });
      await resA.commit();
      expect(getSeRankingAccountSpend("iso-org", "fp-old-account")).toBe(100);
      expect(getSeRankingAccountSpend("iso-org", "fp-new-account")).toBe(0);

      // Next 100 under Account A hits A's 150 cap
      await expect(
        reserveSeRankingCredits({
          organizationId: "iso-org",
          operation: "domain_overview",
          customMonthlyCap: 150,
          client: mockClient,
          accountKey: "fp-old-account",
        }),
      ).rejects.toThrow(/monthly credit limit reached/i);

      // Account B starts fresh at 0 spend and is NOT blocked by Account A's ledger,
      // while Account A's historical 100 spend remains preserved!
      const resB = await reserveSeRankingCredits({
        organizationId: "iso-org",
        operation: "domain_overview",
        customMonthlyCap: 150,
        client: mockClient,
        accountKey: "fp-new-account",
      });
      await resB.commit();
      expect(getSeRankingAccountSpend("iso-org", "fp-old-account")).toBe(100);
      expect(getSeRankingAccountSpend("iso-org", "fp-new-account")).toBe(100);
      expect(getOrganizationSeRankingSpend("iso-org", "fp-new-account")).toBe(
        100,
      );
      expect(getOrganizationSeRankingSpend("iso-org")).toBe(200);
    });

    it("authorizes active subscription credits (99,600) even when verified wallet balance is zero", async () => {
      getSubscriptionMock.mockResolvedValue({
        status: "active",
        units_left: 99600,
        units_limit: 100000,
        expiration_date: "2027-01-06 00:53:06",
      });

      const res = await reserveSeRankingCredits({
        organizationId: "zero-wallet-org",
        operation: "keyword_ideas",
        count: 5,
        client: mockClient,
        accountKey: "active-trial-zero-wallet",
        wallet: {
          status: "empty",
          unitsLeft: 0,
          verificationSource: "manual_dashboard_attestation",
        },
      });
      await res.commit();

      expect(
        getSeRankingAccountSpend("zero-wallet-org", "active-trial-zero-wallet"),
      ).toBe(50);
    });

    it("distinguishes local budget cap errors from provider credit exhaustion", async () => {
      getSubscriptionMock.mockResolvedValue({
        status: "active",
        units_left: 99600,
        units_limit: 100000,
      });

      // 1. Per-request local cap
      await expect(
        reserveSeRankingCredits({
          organizationId: "taxonomy-org",
          operation: "keyword_ideas",
          count: 10,
          customRequestCap: 50,
          client: mockClient,
          accountKey: "taxonomy-acct",
        }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof SeRankingLocalBudgetError &&
          err instanceof SeRankingCreditExhaustedError &&
          err.limitScope === "local_budget" &&
          err.upstreamStatus === undefined
        );
      });

      // 2. Monthly local cap
      await expect(
        reserveSeRankingCredits({
          organizationId: "taxonomy-org",
          operation: "keyword_ideas",
          count: 10,
          customMonthlyCap: 50,
          client: mockClient,
          accountKey: "taxonomy-acct",
        }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof SeRankingLocalBudgetError &&
          err.limitScope === "local_budget" &&
          err.upstreamStatus === undefined
        );
      });

      // 3. Actual provider credit exhaustion
      getSubscriptionMock.mockResolvedValueOnce({
        status: "active",
        units_left: 50,
        units_limit: 100000,
      });
      await expect(
        reserveSeRankingCredits({
          organizationId: "taxonomy-org",
          operation: "keyword_ideas",
          count: 10,
          client: mockClient,
          accountKey: "taxonomy-exhausted-acct",
        }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof SeRankingCreditExhaustedError &&
          !(err instanceof SeRankingLocalBudgetError) &&
          err.limitScope === "provider_credits" &&
          err.upstreamStatus === 402
        );
      });
    });
  });
});
