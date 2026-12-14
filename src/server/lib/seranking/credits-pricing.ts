/**
 * SE Ranking Data API credit caps, cost estimation, balance sufficiency
 * assertion, and reservation option/handle types.
 */
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import type { BillingReconciliationStorage } from "./billing-reconciliation";
import {
  evaluateSeRankingDataApiEntitlement,
  type SeRankingWalletEntitlementInput,
} from "./entitlement";
import { SeRankingCreditExhaustedError } from "./errors";
import type { SeRankingSubscription } from "./types";

export const DEFAULT_REQUEST_CREDIT_CAP = 2000;
export const DEFAULT_MONTHLY_CREDIT_CAP = 80000;
export const KEYWORD_EXPORT_CREDITS = 100;

export const SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET = 10;
export const SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET = 2;
export const SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET = 12;
export const SERANKING_BACKLINKS_BATCH_MAX_TARGETS = 100;

export async function getKeywordResearchCreditCap(): Promise<number> {
  const value = await getOptionalEnvValue(
    "SERANKING_KEYWORD_RESEARCH_CREDIT_CAP",
  );
  const cap = Number(value);
  return Number.isSafeInteger(cap) && cap > 0 ? cap : 0;
}

export type SeRankingOperation =
  | "account_subscription"
  | "keyword_metrics"
  | "keyword_ideas"
  | "keyword_longtail"
  | "domain_overview"
  | "domain_keywords"
  | "domain_pages"
  | "domain_competitors"
  | "backlinks_summary"
  | "backlinks_refdomains"
  | "backlinks_rows"
  | "backlinks_pages"
  | "backlinks_history"
  | "backlinks_authority"
  | "backlinks_refdomains_count";

export function estimateCreditCost(
  operation: SeRankingOperation,
  count = 1,
): number {
  switch (operation) {
    case "account_subscription":
      return 0;
    case "keyword_metrics":
      return KEYWORD_EXPORT_CREDITS;
    case "keyword_ideas":
      return count * 10;
    case "keyword_longtail":
      return count;
    case "domain_overview":
    case "domain_keywords":
    case "domain_pages":
    case "domain_competitors":
    case "backlinks_summary":
    case "backlinks_refdomains":
    case "backlinks_rows":
    case "backlinks_pages":
      return 100;
    case "backlinks_history":
      return 10 + Math.max(1, count);
    case "backlinks_authority":
      return (
        Math.max(0, count) * SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET
      );
    case "backlinks_refdomains_count":
      return (
        Math.max(0, count) *
        SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET
      );
    default:
      return 100;
  }
}

export async function getRequestCreditCap(): Promise<number> {
  const envVal = await getOptionalEnvValue("SERANKING_REQUEST_CREDIT_CAP");
  if (envVal) {
    const parsed = Number.parseInt(envVal, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_REQUEST_CREDIT_CAP;
}

export async function getMonthlyCreditCap(): Promise<number> {
  const envVal = await getOptionalEnvValue("SERANKING_MONTHLY_CREDIT_CAP");
  if (envVal) {
    const parsed = Number.parseInt(envVal, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_MONTHLY_CREDIT_CAP;
}

/** Fail-closed billing authorization for one estimated SE Ranking Data API cost. */
export function assertBalanceSufficient(
  subscription: SeRankingSubscription,
  estimatedCost: number,
  wallet?: SeRankingWalletEntitlementInput | null,
  now?: Date,
): void {
  if (estimatedCost <= 0) return;
  const entitlement = evaluateSeRankingDataApiEntitlement({
    subscription,
    wallet,
    requiredCredits: estimatedCost,
    ...(now ? { now } : {}),
  });
  if (!entitlement.canAuthorizeBillableDataApiRequest) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking Data API billing blocked (${entitlement.effectiveDataApiAccess}): subscription status '${entitlement.subscriptionStatus}' with ${entitlement.spendableSubscriptionUnits ?? "unknown"} spendable units (nominal units_left: ${entitlement.subscriptionUnitsLeft ?? "unknown"}), wallet status '${entitlement.walletStatus}' with ${entitlement.spendableWalletUnits ?? "unknown"} spendable wallet units, required: ${estimatedCost} units. Insufficient verified billable credits available.`,
    );
  }
}

export type SeRankingReservationState =
  | "reserved"
  | "dispatched"
  | "committed"
  | "released"
  | "uncertain"
  | "reconciled";

export interface SeRankingCreditReservation {
  reservationId: string;
  organizationId: string;
  estimatedUnits: number;
  commit(actualUnits?: number): Promise<void>;
  release(): Promise<void>;
  markUncertain?(reason: string): Promise<void>;
  reconcile?(verifiedUnits: number): Promise<void>;
  markDispatched?(meta?: {
    endpoint?: string;
    dispatchedAt?: string;
  }): Promise<void>;
  getState?(): SeRankingReservationState;
}

export type ScopedLiveAuthorizationInput = {
  grantId: string;
  scopedAuthorizationDigest: string;
  operation: SeRankingOperation;
  targets: string[];
  maxBillableCredits: number;
};

export type ReserveCreditsOptions = {
  organizationId: string;
  operation: SeRankingOperation;
  count?: number;
  customRequestCap?: number;
  customMonthlyCap?: number;
  accountKey?: string;
  /** Canonical billing account / shared subscription identity (distinct from credentialFingerprint). */
  billingAccountKey?: string;
  /** Presenting API key SHA-256 fingerprint (distinct from canonical billingAccountKey). */
  credentialFingerprint?: string;
  client?: { getSubscription: () => Promise<SeRankingSubscription> };
  wallet?: SeRankingWalletEntitlementInput | null;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  monthKey?: string;
  now?: Date;
  /**
   * Force a live `getSubscription()` read even when a <60s cached active
   * balance would otherwise satisfy the request. Baseline-authorized
   * reservations always require this.
   */
  requireFreshBalance?: boolean;
  /**
   * Optional single-use, operation-scoped authorization grant permitting one
   * explicitly approved request under `conservative_baseline_resumption` while
   * keeping historical protective blocks intact globally.
   */
  scopedAuthorization?: ScopedLiveAuthorizationInput;
};
