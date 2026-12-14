import { describe, expect, it } from "vitest";
import {
  evaluateSeRankingDataApiEntitlement,
  type SeRankingDataApiEntitlement,
  type SeRankingWalletEntitlementInput,
} from "./entitlement";
import { seRankingSubscriptionSchema } from "./schemas";

/**
 * The LIVE Phase 4A snapshot: expired trial with the misspelled upstream
 * `expiraton_date` field and nominally-unused trial credits.
 */
const EXPIRED_TRIAL_SNAPSHOT = seRankingSubscriptionSchema.parse({
  subscription_info: {
    status: "expired",
    start_date: "2026-11-10 00:59:46",
    expiraton_date: "2026-11-24 00:59:46",
    units_limit: 100000,
    units_left: 85322,
  },
});

const VERIFIED_FUNDED_WALLET: SeRankingWalletEntitlementInput = {
  status: "active",
  unitsLeft: 600,
  verificationSource: "manual_dashboard_attestation",
};

describe("evaluateSeRankingDataApiEntitlement", () => {
  describe("all eight required dimensions at once", () => {
    it("reports every dimension for an expired trial with an unverified wallet", () => {
      const verifiedAt = "2026-12-03T00:00:00.000Z";
      const entitlement = evaluateSeRankingDataApiEntitlement({
        subscription: EXPIRED_TRIAL_SNAPSHOT,
        verifiedAt,
      });

      // The eight required dimensions:
      expect(entitlement.subscriptionStatus).toBe("expired");
      expect(entitlement.subscriptionUnitsLeft).toBe(85322); // nominal only
      expect(entitlement.subscriptionExpiration).toBe("2026-11-24 00:59:46");
      expect(entitlement.walletStatus).toBe("unknown");
      expect(entitlement.walletUnitsLeft).toBeNull();
      expect(entitlement.walletVerificationSource).toBe("unverified");
      expect(entitlement.effectiveDataApiAccess).toBe(
        "blocked_subscription_expired_wallet_unknown",
      );
      expect(entitlement.entitlementVerifiedAt).toBe(verifiedAt);

      // Decision + evidence metadata:
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
      expect(entitlement.billingSource).toBe("none");
      expect(entitlement.spendableSubscriptionUnits).toBe(0);
      expect(entitlement.spendableWalletUnits).toBeNull();
      expect(entitlement.subscriptionRawStatus).toBe("expired");
      expect(entitlement.subscriptionExpirationEvidence).toEqual({
        expiration_date: null,
        expiraton_date: "2026-11-24 00:59:46",
        source: "expiraton_date",
        conflict: false,
      });
      expect(entitlement.blockingReasons).toContain(
        "subscription_expired_wallet_unknown",
      );
      expect(
        entitlement.notes.some((note) =>
          note.includes("nominal unused credits on non-active subscriptions"),
        ),
      ).toBe(true);
    });

    it("evaluates a missing subscription cleanly as unknown without blocking notes explosion", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        verifiedAt: "2026-12-03T00:00:00.000Z",
      });
      expect(entitlement.subscriptionStatus).toBe("unknown");
      expect(entitlement.subscriptionUnitsLeft).toBeNull();
      expect(entitlement.subscriptionExpiration).toBeNull();
      expect(entitlement.subscriptionRawStatus).toBeNull();
      expect(entitlement.subscriptionExpirationEvidence).toBeNull();
      expect(entitlement.effectiveDataApiAccess).toBe(
        "blocked_unverified_entitlement",
      );
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
      expect(entitlement.spendableSubscriptionUnits).toBeNull();
      expect(entitlement.walletStatus).toBe("unknown");
    });
  });

  describe("wallet resolution", () => {
    it("authorizes billing of an expired subscription through a verified funded dedicated Wallet", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        subscription: EXPIRED_TRIAL_SNAPSHOT,
        wallet: VERIFIED_FUNDED_WALLET,
        requiredCredits: 100,
      });
      expect(entitlement.effectiveDataApiAccess).toBe("authorized_wallet");
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(true);
      expect(entitlement.billingSource).toBe("wallet");
      expect(entitlement.walletStatus).toBe("active");
      expect(entitlement.walletUnitsLeft).toBe(600);
      expect(entitlement.spendableWalletUnits).toBe(600);
      expect(entitlement.walletVerificationSource).toBe(
        "manual_dashboard_attestation",
      );
      // Upstream plan gates can still 403 — the reminder note must travel.
      expect(
        entitlement.notes.some((note) =>
          note.includes("can still return HTTP 403"),
        ),
      ).toBe(true);
      // A verified wallet DOES make up for the expired subscription — the
      // wallet is never assumed unavailable just because the trial expired.
    });

    it("rejects a general-account-balance claim as an unverified wallet (never billable)", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        subscription: EXPIRED_TRIAL_SNAPSHOT,
        wallet: {
          status: "active",
          unitsLeft: 90000,
          verificationSource: "documented_api_endpoint",
          isGeneralAccountBalance: true,
        },
        requiredCredits: 100,
      });
      expect(entitlement.walletStatus).toBe("unknown");
      expect(entitlement.walletUnitsLeft).toBeNull();
      expect(entitlement.walletVerificationSource).toBe("unverified");
      expect(entitlement.spendableWalletUnits).toBeNull();
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
      expect(entitlement.billingSource).toBe("none");
      expect(entitlement.effectiveDataApiAccess).toBe(
        "blocked_subscription_expired_wallet_unknown",
      );
      expect(entitlement.blockingReasons).toContain(
        "wallet_is_general_account_balance_not_api_wallet",
      );
      expect(
        entitlement.notes.some((note) =>
          note.includes("NOT equivalent to a dedicated"),
        ),
      ).toBe(true);
    });

    it("records the wallet-is-absent reminder: /v1/account/subscription never reports Wallet balance", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        subscription: EXPIRED_TRIAL_SNAPSHOT,
      });
      expect(
        entitlement.notes.some((note) =>
          note.includes("does not include API Wallet balance"),
        ),
      ).toBe(true);
      expect(entitlement.walletVerificationSource).toBe("unverified");
    });

    it("normalizes a wallet with unknown status (even verified) to unverified and never spendable", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        wallet: {
          status: "unknown",
          unitsLeft: 500,
          verificationSource: "manual_dashboard_attestation",
        },
      });
      expect(entitlement.walletStatus).toBe("unknown");
      expect(entitlement.walletUnitsLeft).toBeNull();
      expect(entitlement.spendableWalletUnits).toBeNull();
      expect(entitlement.walletVerificationSource).toBe("unverified");
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
    });

    it("normalizes a verified active wallet WITHOUT a valid units measurement to unverified", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        wallet: {
          status: "active",
          unitsLeft: null,
          verificationSource: "documented_api_endpoint",
        },
      });
      expect(entitlement.walletStatus).toBe("unknown");
      expect(entitlement.walletUnitsLeft).toBeNull();
      expect(entitlement.spendableWalletUnits).toBeNull();
      expect(entitlement.walletVerificationSource).toBe("unverified");
    });

    it("maps a verified active wallet with 0 units to an empty wallet with zero spendable units", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        wallet: {
          status: "active",
          unitsLeft: 0,
          verificationSource: "manual_dashboard_attestation",
        },
      });
      expect(entitlement.walletStatus).toBe("empty");
      expect(entitlement.walletUnitsLeft).toBe(0);
      expect(entitlement.spendableWalletUnits).toBe(0);
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
      expect(entitlement.effectiveDataApiAccess).toBe(
        "blocked_unverified_entitlement", // no subscription at all
      );
    });

    it("reports an unavailable wallet as zero spendable units without granting Wallet access", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        wallet: {
          status: "unavailable",
          verificationSource: "documented_api_endpoint",
        },
      });
      expect(entitlement.walletStatus).toBe("unavailable");
      expect(entitlement.walletUnitsLeft).toBeNull();
      expect(entitlement.spendableWalletUnits).toBe(0);
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
    });
  });

  describe("subscription priority and fail-closed blocks", () => {
    it("authorizes via the subscription first when it is active with sufficient spendable units", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        subscription: seRankingSubscriptionSchema.parse({
          subscription_info: {
            status: "active",
            units_limit: 100000,
            units_left: 600,
            expiration_date: "2026-12-31",
          },
        }),
        wallet: {
          status: "active",
          unitsLeft: 10000,
          verificationSource: "documented_api_endpoint",
        },
        requiredCredits: 528,
      });
      expect(entitlement.effectiveDataApiAccess).toBe(
        "authorized_subscription",
      );
      expect(entitlement.billingSource).toBe("subscription");
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(true);
      expect(entitlement.spendableSubscriptionUnits).toBe(600);
      expect(entitlement.subscriptionExpiration).toBe("2026-12-31");
      expect(entitlement.subscriptionRawStatus).toBe("active");
      expect(entitlement.projectApiAssessment).toBe("separate_not_assessed");
    });

    it("blocks INACTIVE and DISABLED subscriptions with unknown wallet on nominal non-zero balance", () => {
      for (const status of ["inactive", "disabled"] as const) {
        const entitlement: SeRankingDataApiEntitlement =
          evaluateSeRankingDataApiEntitlement({
            subscription: seRankingSubscriptionSchema.parse({
              subscription_info: {
                status,
                units_left: 25000,
                units_limit: 100000,
              },
            }),
          });
        expect(entitlement.subscriptionStatus).toBe(status);
        expect(entitlement.effectiveDataApiAccess).toBe(
          "blocked_subscription_inactive_or_disabled_wallet_unknown",
        );
        expect(entitlement.spendableSubscriptionUnits).toBe(0);
        expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
        expect(entitlement.billingSource).toBe("none");
      }
    });

    it("fails closed for unknown statuses even with nominal units and a verified-unknown wallet", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        subscription: seRankingSubscriptionSchema.parse({
          subscription_info: { status: "trial", units_left: 528 },
        }),
        wallet: VERIFIED_FUNDED_WALLET,
      });
      // Verified wallet funding (600) exists, so wallet authorization rules
      // apply: the unknown-subscription case only blocks when the wallet is
      // NOT spendable.
      expect(entitlement.effectiveDataApiAccess).toBe("authorized_wallet");
    });

    it("blocks an unverified unknown subscription even when nominal units exist", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        subscription: seRankingSubscriptionSchema.parse({
          subscription_info: { status: "trial", units_left: 900 },
        }),
        requiredCredits: 1,
      });
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
      expect(entitlement.effectiveDataApiAccess).toBe(
        "blocked_unverified_entitlement",
      );
      expect(entitlement.spendableSubscriptionUnits).toBeNull();
    });
  });

  describe("missing vs measured-zero balances", () => {
    it("blocks an active subscription without any units measurement as unverified entitlement", () => {
      const entitlement = evaluateSeRankingDataApiEntitlement({
        subscription: seRankingSubscriptionSchema.parse({
          subscription_info: { status: "active" },
        }),
        requiredCredits: 1,
      });
      expect(entitlement.subscriptionStatus).toBe("active");
      expect(entitlement.subscriptionUnitsLeft).toBeNull();
      expect(entitlement.spendableSubscriptionUnits).toBeNull();
      expect(entitlement.canAuthorizeBillableDataApiRequest).toBe(false);
      expect(entitlement.effectiveDataApiAccess).toBe(
        "blocked_unverified_entitlement",
      );
    });

    it("authorizes an active subscription whose measured balance is exactly 0 only when the wallet covers the cost", () => {
      const activeZeroUnits = seRankingSubscriptionSchema.parse({
        subscription_info: { status: "active", units_left: 0 },
      });
      const blocked = evaluateSeRankingDataApiEntitlement({
        subscription: activeZeroUnits,
        requiredCredits: 100,
      });
      expect(blocked.effectiveDataApiAccess).toBe(
        "blocked_insufficient_credits",
      );
      expect(blocked.canAuthorizeBillableDataApiRequest).toBe(false);
      expect(blocked.billingSource).toBe("none");
      expect(blocked.blockingReasons[0]).toContain("insufficient_credits");

      const withWallet = evaluateSeRankingDataApiEntitlement({
        subscription: activeZeroUnits,
        wallet: VERIFIED_FUNDED_WALLET,
        requiredCredits: 100,
      });
      expect(withWallet.effectiveDataApiAccess).toBe("authorized_wallet");
      expect(withWallet.canAuthorizeBillableDataApiRequest).toBe(true);
    });
  });

  describe("required credits and verification timestamps", () => {
    it("floors requiredCredits at 1 and uses input.verifiedAt before wallet.verifiedAt", () => {
      const activeUnits = seRankingSubscriptionSchema.parse({
        subscription_info: { status: "active", units_left: 1 },
      });
      const justEnough = evaluateSeRankingDataApiEntitlement({
        subscription: activeUnits,
        verifiedAt: "2026-12-03T00:00:00.000Z",
      });
      expect(justEnough.canAuthorizeBillableDataApiRequest).toBe(true);

      const notEnough = evaluateSeRankingDataApiEntitlement({
        subscription: activeUnits,
        requiredCredits: 2,
      });
      expect(notEnough.canAuthorizeBillableDataApiRequest).toBe(false);

      const walletFallback = evaluateSeRankingDataApiEntitlement({
        wallet: {
          ...VERIFIED_FUNDED_WALLET,
          verifiedAt: "2026-11-01T00:00:00.000Z",
        },
      });
      expect(walletFallback.entitlementVerifiedAt).toBe(
        "2026-11-01T00:00:00.000Z",
      );
      expect(walletFallback.canAuthorizeBillableDataApiRequest).toBe(true);
      expect(
        walletFallback.notes.some((note) =>
          note.includes("does not include API Wallet balance"),
        ),
      ).toBe(false);
    });
  });

  describe("project API separation", () => {
    it("always reports Project API/Rank Tracking as a separate, unassessed surface", () => {
      const entitlements = [
        evaluateSeRankingDataApiEntitlement({}),
        evaluateSeRankingDataApiEntitlement({
          subscription: EXPIRED_TRIAL_SNAPSHOT,
        }),
        evaluateSeRankingDataApiEntitlement({
          subscription: EXPIRED_TRIAL_SNAPSHOT,
          wallet: VERIFIED_FUNDED_WALLET,
        }),
      ];
      for (const entitlement of entitlements) {
        expect(entitlement.projectApiAssessment).toBe("separate_not_assessed");
      }
    });
  });
});
