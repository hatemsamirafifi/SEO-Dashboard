/**
 * SE Ranking Data API entitlement evaluator (Phase 4B).
 *
 * Single pure function that decides whether a billable SE Ranking Data API
 * request may be authorized, fail-closed, from three evidence groups:
 *
 * 1. The `/v1/account/subscription` snapshot (Data API credits). The Phase 4A
 *    live response proved that a subscription can report
 *    `status: "expired"` while still listing nominally-unused trial credits
 *    (`units_left: 85322`). Those nominal credits are NOT spendable — only
 *    `"active"` subscriptions expose spendable Data API units.
 * 2. The dedicated API Wallet state, which `/v1/account/subscription` does
 *    NOT report. A Wallet is only trusted when explicitly verified
 *    (manual Dashboard attestation or a documented API endpoint) and is never
 *    assumed from a general platform account balance, which is not
 *    equivalent to Wallet credits. No undocumented Wallet API endpoint is
 *    queried.
 * 3. A missing Wallet, missing subscription, or missing numeric measurement
 *    never authorizes anything: unknown entitlement is a hard block.
 *
 * Project API / Rank Tracking access is deliberately out of scope here
 * (`projectApiAssessment: "separate_not_assessed"`): subscription Data API
 * state must never disable or gate Project API flows.
 */
import type {
  SeRankingSubscription,
  SeRankingSubscriptionExpirationEvidence,
  SeRankingSubscriptionStatus,
} from "./types";

export type SeRankingWalletStatus =
  | "active"
  | "empty"
  | "unavailable"
  | "unknown";

export type SeRankingWalletVerificationSource =
  | "unverified"
  | "manual_dashboard_attestation"
  | "documented_api_endpoint";

export type SeRankingEffectiveDataApiAccess =
  | "authorized_subscription"
  | "authorized_wallet"
  | "blocked_subscription_expired_wallet_unknown"
  | "blocked_subscription_inactive_or_disabled_wallet_unknown"
  | "blocked_insufficient_credits"
  | "blocked_unverified_entitlement";

export type SeRankingWalletEntitlementInput = {
  status?: SeRankingWalletStatus;
  unitsLeft?: number | null;
  verificationSource?: SeRankingWalletVerificationSource;
  verifiedAt?: string | null;
  /**
   * `true` when the claimed balance came from the general platform account
   * (e.g. the account dashboard total) instead of the dedicated API Wallet.
   * General account balance is NOT equivalent to API Wallet balance and must
   * be rejected.
   */
  isGeneralAccountBalance?: boolean;
};

export type SeRankingDataApiEntitlement = {
  subscriptionStatus: SeRankingSubscriptionStatus;
  /** Nominal balance from the subscription snapshot (may be non-spendable). */
  subscriptionUnitsLeft: number | null;
  subscriptionExpiration: string | null;
  walletStatus: SeRankingWalletStatus;
  walletUnitsLeft: number | null;
  walletVerificationSource: SeRankingWalletVerificationSource;
  effectiveDataApiAccess: SeRankingEffectiveDataApiAccess;
  entitlementVerifiedAt: string | null;
  /** Trimmed upstream status as sent by the provider (`null` when absent). */
  subscriptionRawStatus: string | null;
  /** Captured `expiration_date` / misspelled `expiraton_date` evidence. */
  subscriptionExpirationEvidence: SeRankingSubscriptionExpirationEvidence | null;
  spendableSubscriptionUnits: number | null;
  spendableWalletUnits: number | null;
  billingSource: "subscription" | "wallet" | "none";
  canAuthorizeBillableDataApiRequest: boolean;
  /** Project API / Rank Tracking is a separate surface, never assessed here. */
  projectApiAssessment: "separate_not_assessed";
  blockingReasons: string[];
  notes: string[];
};

type VerifiedWalletSource = Exclude<
  SeRankingWalletVerificationSource,
  "unverified"
>;

type WalletResolution = {
  walletStatus: SeRankingWalletStatus;
  walletUnitsLeft: number | null;
  walletVerificationSource: SeRankingWalletVerificationSource;
  spendableWalletUnits: number | null;
};

const UNVERIFIED_WALLET: WalletResolution = {
  walletStatus: "unknown",
  walletUnitsLeft: null,
  walletVerificationSource: "unverified",
  spendableWalletUnits: null,
};

/**
 * Resolves an explicitly VERIFIED dedicated Wallet into its spendable state.
 * - active with finite non-negative units: spendable (0 units -> "empty")
 * - empty/unavailable: zero spendable
 * - unknown status or a missing/invalid measurement: NOT verifiable into
 *   anything spendable (normalized back to unverified).
 */
function resolveVerifiedWallet(
  wallet: SeRankingWalletEntitlementInput,
  verifiedSource: VerifiedWalletSource,
): WalletResolution {
  const inputStatus: SeRankingWalletStatus = wallet.status ?? "unknown";
  if (inputStatus === "active" && isFiniteNonNegativeUnits(wallet.unitsLeft)) {
    return {
      walletStatus: wallet.unitsLeft === 0 ? "empty" : "active",
      walletUnitsLeft: wallet.unitsLeft,
      walletVerificationSource: verifiedSource,
      spendableWalletUnits: wallet.unitsLeft,
    };
  }
  if (inputStatus === "empty" || inputStatus === "unavailable") {
    return {
      walletStatus: inputStatus,
      walletUnitsLeft: inputStatus === "empty" ? 0 : null,
      walletVerificationSource: verifiedSource,
      spendableWalletUnits: 0,
    };
  }
  return UNVERIFIED_WALLET;
}

/** Finite non-negative numeric guard for wallet balances. */
function isFiniteNonNegativeUnits(
  value: number | null | undefined,
): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Wallet resolution with the General Account Balance Guard: a claimed general
 * platform balance is rejected as unverified; only explicitly verified
 * dedicated-Wallet evidence is usable. A missing or rejected Wallet never
 * becomes "unavailable" just because the subscription expired, and it is
 * never assumed active without verification.
 */
function resolveWalletEntitlement(
  wallet: SeRankingWalletEntitlementInput | null,
  notes: string[],
  blockingReasons: string[],
): WalletResolution {
  if (wallet?.isGeneralAccountBalance === true) {
    notes.push(
      "Reported balance is the general platform account balance, which is NOT equivalent to a dedicated SE Ranking API Wallet balance; wallet treated as unverified.",
    );
    blockingReasons.push("wallet_is_general_account_balance_not_api_wallet");
    return UNVERIFIED_WALLET;
  }
  if (wallet) {
    const source: SeRankingWalletVerificationSource | undefined =
      wallet.verificationSource;
    if (source === "manual_dashboard_attestation") {
      return resolveVerifiedWallet(wallet, source);
    }
    if (source === "documented_api_endpoint") {
      return resolveVerifiedWallet(wallet, source);
    }
  }
  return UNVERIFIED_WALLET;
}

function isNonActiveUsableStatus(status: SeRankingSubscriptionStatus): boolean {
  return status === "expired" || status === "disabled" || status === "inactive";
}

export type SeRankingSubscriptionExpirationCheck = {
  /** `true` when the subscription must be treated as expired. */
  expired: boolean;
  /** Parsed expiration instant (ISO-8601 UTC), or `null` when unknown. */
  expirationInstant: string | null;
  /** Diagnostic reason for a fail-closed decision, or `null` when valid. */
  reason: string | null;
};

/**
 * Conservative expiration instant parser. SE Ranking returns either a bare
 * calendar date (`"2026-12-17"`, anchored to midnight UTC), the vendor
 * `"YYYY-MM-DD HH:MM:SS"` format (read as UTC), or an ISO timestamp. Anything
 * else is unparseable and therefore unusable as entitlement evidence.
 */
function parseSubscriptionExpirationInstant(raw: string): Date | null {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(raw)) {
    const date = new Date(`${raw}T00:00:00Z`);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  const vendorFormat = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/u.exec(
    raw,
  );
  if (vendorFormat) {
    const date = new Date(`${vendorFormat[1]}T${vendorFormat[2]}Z`);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

/**
 * Fail-closed subscription expiration evaluation. A missing, blank, or
 * unparseable `expiration_date` is treated as EXPIRED whenever enforcement is
 * active, because an unverifiable entitlement must never authorize a billable
 * request.
 */
export function evaluateSubscriptionExpiration(
  expirationDate: string | null | undefined,
  now: Date,
): SeRankingSubscriptionExpirationCheck {
  const raw = typeof expirationDate === "string" ? expirationDate.trim() : "";
  if (raw.length === 0) {
    return {
      expired: true,
      expirationInstant: null,
      reason: "no expiration_date was provided; failing closed",
    };
  }
  const instant = parseSubscriptionExpirationInstant(raw);
  if (instant === null) {
    return {
      expired: true,
      expirationInstant: null,
      reason: `expiration_date '${raw}' is not a parseable instant; failing closed`,
    };
  }
  const expired = instant.getTime() <= now.getTime();
  return {
    expired,
    expirationInstant: instant.toISOString(),
    reason: expired
      ? `expiration_date '${raw}' (${instant.toISOString()}) is at or before the evaluation instant ${now.toISOString()}`
      : null,
  };
}

/** Boolean convenience wrapper around {@link evaluateSubscriptionExpiration}. */
export function isSubscriptionExpired(
  expirationDate: string | null | undefined,
  now: Date,
): boolean {
  return evaluateSubscriptionExpiration(expirationDate, now).expired;
}

/** Nominal balance is only spendable on an `"active"` subscription. */
function resolveSpendableSubscriptionUnits(
  subscriptionStatus: SeRankingSubscriptionStatus,
  subscriptionUnitsLeft: number | null,
  notes: string[],
): number | null {
  if (subscriptionStatus === "active" && subscriptionUnitsLeft !== null) {
    return subscriptionUnitsLeft;
  }
  if (isNonActiveUsableStatus(subscriptionStatus)) {
    if (subscriptionUnitsLeft !== null && subscriptionUnitsLeft > 0) {
      notes.push(
        `Subscription status is '${subscriptionStatus}' with ${subscriptionUnitsLeft} nominal unused units; nominal unused credits on non-active subscriptions are not spendable.`,
      );
    }
    return 0;
  }
  return null;
}

type EntitlementDiagnostics = {
  notes: string[];
  blockingReasons: string[];
};

type BlockedAccessContext = {
  subscriptionStatus: SeRankingSubscriptionStatus;
  subscriptionUnitsLeft: number | null;
  spendableSubscriptionUnits: number | null;
  walletStatus: SeRankingWalletStatus;
  required: number;
};

/**
 * Blocked-access classification for the fail-closed outcome; billing stays
 * `"none"` and unauthorized in every branch.
 */
function resolveBlockedAccess(
  context: BlockedAccessContext,
  diagnostics: EntitlementDiagnostics,
): SeRankingEffectiveDataApiAccess {
  const {
    subscriptionStatus,
    subscriptionUnitsLeft,
    spendableSubscriptionUnits,
    walletStatus,
    required,
  } = context;
  const { notes, blockingReasons } = diagnostics;
  if (subscriptionStatus === "expired" && walletStatus === "unknown") {
    blockingReasons.push("subscription_expired_wallet_unknown");
    return "blocked_subscription_expired_wallet_unknown";
  }
  if (
    isNonActiveUsableStatus(subscriptionStatus) &&
    walletStatus === "unknown"
  ) {
    blockingReasons.push("subscription_inactive_or_disabled_wallet_unknown");
    return "blocked_subscription_inactive_or_disabled_wallet_unknown";
  }
  if (
    subscriptionStatus === "unknown" ||
    (subscriptionStatus === "active" && subscriptionUnitsLeft === null)
  ) {
    blockingReasons.push("subscription_entitlement_unverified");
    notes.push(
      "Subscription entitlement is unverified (no trusted status/units measurement); billing fail-closed.",
    );
    return "blocked_unverified_entitlement";
  }
  blockingReasons.push(
    `insufficient_credits_required_${required}_spendable_${spendableSubscriptionUnits ?? "unknown"}`,
  );
  return "blocked_insufficient_credits";
}

/**
 * Evaluate the full Data API entitlement decision for a subscription
 * snapshot plus (optionally) a verified Wallet state. Pure, synchronous and
 * fail-closed: without verified spendable units at or above `requiredCredits`
 * nothing billable is authorized.
 */
export function evaluateSeRankingDataApiEntitlement(input: {
  subscription?: SeRankingSubscription | null;
  wallet?: SeRankingWalletEntitlementInput | null;
  requiredCredits?: number;
  verifiedAt?: string | null;
  /**
   * When provided, an ACTIVE subscription whose `expiration_date` is at or
   * before this instant (or whose expiration cannot be parsed) is treated as
   * `"expired"` and cannot authorize subscription billing. Omitting `now`
   * preserves the legacy status-only behavior.
   */
  now?: Date;
}): SeRankingDataApiEntitlement {
  const notes: string[] = [];
  const blockingReasons: string[] = [];

  const subscription = input.subscription ?? null;
  const rawSubscriptionStatus: SeRankingSubscriptionStatus =
    subscription?.status ?? "unknown";
  const expirationCheck = input.now
    ? evaluateSubscriptionExpiration(
        subscription?.expiration_date ?? null,
        input.now,
      )
    : null;
  const expirationForcesExpired =
    expirationCheck?.expired === true && rawSubscriptionStatus === "active";
  if (expirationForcesExpired && expirationCheck) {
    notes.push(
      `Subscription status is 'active' but ${expirationCheck.reason}; treating the subscription as expired (fail-closed).`,
    );
    blockingReasons.push("subscription_expiration_reached");
  }
  const subscriptionStatus: SeRankingSubscriptionStatus =
    expirationForcesExpired ? "expired" : rawSubscriptionStatus;
  const subscriptionUnitsLeft = subscription?.units_left ?? null;
  const wallet = resolveWalletEntitlement(
    input.wallet ?? null,
    notes,
    blockingReasons,
  );
  if (
    wallet.walletStatus === "unknown" &&
    wallet.walletVerificationSource === "unverified"
  ) {
    notes.push(
      "GET /v1/account/subscription does not include API Wallet balance and no undocumented Wallet API endpoint is queried; wallet remains unknown.",
    );
  }
  const spendableSubscriptionUnits = resolveSpendableSubscriptionUnits(
    subscriptionStatus,
    subscriptionUnitsLeft,
    notes,
  );
  const required = Math.max(1, input.requiredCredits ?? 1);
  const subscriptionAuthorized =
    subscriptionStatus === "active" &&
    spendableSubscriptionUnits !== null &&
    spendableSubscriptionUnits >= required;
  const walletAuthorized =
    wallet.spendableWalletUnits !== null &&
    wallet.spendableWalletUnits >= required;

  const base = {
    subscriptionStatus,
    subscriptionUnitsLeft,
    subscriptionExpiration: subscription?.expiration_date ?? null,
    walletStatus: wallet.walletStatus,
    walletUnitsLeft: wallet.walletUnitsLeft,
    walletVerificationSource: wallet.walletVerificationSource,
    entitlementVerifiedAt: input.verifiedAt ?? input.wallet?.verifiedAt ?? null,
    subscriptionRawStatus: subscription?.rawStatus ?? null,
    subscriptionExpirationEvidence: subscription?.expirationEvidence ?? null,
    spendableSubscriptionUnits,
    spendableWalletUnits: wallet.spendableWalletUnits,
    projectApiAssessment: "separate_not_assessed" as const,
    blockingReasons,
    notes,
  };

  if (subscriptionAuthorized) {
    return {
      ...base,
      effectiveDataApiAccess: "authorized_subscription",
      billingSource: "subscription",
      canAuthorizeBillableDataApiRequest: true,
    };
  }
  if (walletAuthorized) {
    // Upstream plan/entitlement gating can still 403 a wallet-billed request.
    notes.push(
      "Upstream Data API entitlement/plan requirements can still return HTTP 403 for wallet-billed requests.",
    );
    return {
      ...base,
      effectiveDataApiAccess: "authorized_wallet",
      billingSource: "wallet",
      canAuthorizeBillableDataApiRequest: true,
    };
  }
  return {
    ...base,
    effectiveDataApiAccess: resolveBlockedAccess(
      {
        subscriptionStatus,
        subscriptionUnitsLeft,
        spendableSubscriptionUnits,
        walletStatus: wallet.walletStatus,
        required,
      },
      { notes, blockingReasons },
    ),
    billingSource: "none",
    canAuthorizeBillableDataApiRequest: false,
  };
}
