/**
 * Centralized, account-aware Mangools billing policy.
 *
 * All upstream unit costs derive from the normalized `/kwfinder/limits`
 * snapshot (highestPlan / platformPlan / upgraded_account + per-pool
 * welcomeRemaining / dailyRemaining / remaining):
 * - Welcome Keyword & SERP lookups: 1 unit per eligible lookup.
 * - Daily Keyword & SERP & SiteProfiler lookups: account-specific multiplier
 *   (2 units on free/free+/trial or !upgradedAccount accounts; 1 unit ONLY
 *   when an explicitly verified reduced-billing entitlement
 *   (`verified_reduced_daily_billing`) is present on a recognized paid &
 *   upgraded plan — the flags alone are NOT proof (fail-safe 2x default
 *   until verified)).
 * - SiteProfiler (/siteprofiler/overview) has no welcome pool, so it always
 *   reserves the multiplier in daily site units.
 * - Keyword Gap: 1 logical competitor-keyword lookup per unique competitor,
 *   rolling over from welcome (1x) to daily (multiplier) transparently.
 * - LinkMiner rows: reserve `rows * rowMultiplier` units per page request
 *   (`rowMultiplier` === the account `dailyLookupMultiplier`). The upstream
 *   `GET /v3/linkminer/links` accepts NO server-side row-limit parameter and
 *   can return up to 500 rows per page regardless of the local UI display
 *   cap — LIVE EVIDENCE (account 1225fbe2, trial / !upgradedAccount): 136
 *   raw returned rows deducted 272 units from `links` (2000 -> 1728), i.e.
 *   136 * 2 = 272, proving rows bill at the account multiplier, NOT 1
 *   unit/row. Verified 1x-entitlement accounts reserve 500 units/page.
 *
 * The policy FAILS CLOSED when the plan/multiplier or pool availability cannot
 * be determined from the limits payload, so ambiguous accounts never bill.
 */
import { MangoolsAuthError, MangoolsError, MangoolsQuotaError } from "./errors";
import type {
  MangoolsChargeSource,
  MangoolsLimitsSummary,
  MangoolsNormalizedPoolStatus,
  MangoolsOperationType,
  MangoolsQuotaPool,
} from "./types";
export const MANGOOLS_WELCOME_LOOKUP_UNITS = 1;
export const MANGOOLS_DAILY_LOOKUP_MULTIPLIER = 2;
export const MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER = 1;
export const MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST = 500;
/**
 * Unverified worst case for one LinkMiner page: the account multiplier is
 * undetermined before the limits snapshot, so any account bills at most
 * `500 rows * 2x` until a verified reduced-billing entitlement is proven.
 */
export const MANGOOLS_LINKMINER_WORST_CASE_UNVERIFIED_UNITS =
  MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST * MANGOOLS_DAILY_LOOKUP_MULTIPLIER;

export type MangoolsPlanClass =
  | "free"
  | "free_plus"
  | "trial"
  | "paid"
  | "unknown";

const KNOWN_MANGOOLS_PLAN_CLASSES: Readonly<
  Record<string, Exclude<MangoolsPlanClass, "unknown">>
> = {
  free: "free",
  "free+": "free_plus",
  free_plus: "free_plus",
  freeplus: "free_plus",
  trial: "trial",
  basic: "paid",
  blogger: "paid",
  appsumo: "paid",
  premium: "paid",
  "premium+": "paid",
  premium_plus: "paid",
  professional: "paid",
  "professional+": "paid",
  professional_plus: "paid",
  pro: "paid",
  agency: "paid",
  enterprise: "paid",
};

export type MangoolsAccountPlan = {
  planName: string;
  planClass: Exclude<MangoolsPlanClass, "unknown">;
  upgradedAccount: boolean;
  planSource: "highestPlan" | "platformPlan";
  /**
   * Explicit verified reduced-billing entitlement (1x daily rate). A
   * recognized paid plan + `upgraded_account` alone does NOT prove the
   * reduced rate — it is verified ONLY via an explicit entitlement flag.
   */
  verifiedReducedDailyBilling: boolean;
  /** Units charged per daily-pool lookup for this account (1 or 2). */
  dailyLookupMultiplier: number;
  /**
   * Units charged per returned LinkMiner backlink row for this account
   * (account multiplier applies to rows too — live evidence: trial account,
   * 136 rows deducted 272 links units = 2x rows).
   */
  rowMultiplier: number;
};

export type MangoolsBillingAccounting = {
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  planClass: MangoolsPlanClass;
  dailyLookupMultiplier: number;
  /** Raw upstream HTTP requests attributable to this operation. */
  apiRequests: number;
  /** Upstream requests that consume provider quota. */
  billableRequests: number;
  /** Logical entities charged (lookups / competitor keywords / backlink rows). */
  logicalLookups: number;
  /** Worst-case units reserved before dispatching. */
  reservedUnits: number;
  /** Policy-computed expected units (equal to reservedUnits at reservation time). */
  expectedUnits: number;
  welcomeLookups: number;
  welcomeUnits: number;
  dailyLookups: number;
  dailyUnits: number;
  chargeSource: MangoolsChargeSource;
  /** Observed units after the post-request snapshot; null until reconciled. */
  actualUnits: number | null;
  /** Alias of actualUnits for accounting consumers. */
  observedUnits: number | null;
};

/** Fail-closed policy rejection (unknown plan or unavailable pool details). */
export class MangoolsBillingPolicyError extends MangoolsError {
  readonly reason: "plan_unknown" | "pool_missing";

  constructor(message: string, reason: "plan_unknown" | "pool_missing") {
    super(message, {
      code: "MANGOOLS_BILLING_POLICY_UNVERIFIED",
      status: 422,
      retryable: false,
      ambiguousBilling: false,
    });
    this.name = "MangoolsBillingPolicyError";
    this.reason = reason;
  }
}

/**
 * Normalize raw plan metadata into an account billing class. Returns null when
 * the multiplier cannot be determined (unrecognized/future plan name — even
 * with an upgrade flag, contradictory data, or missing plan fields entirely).
 *
 * The 1x reduced rate is granted ONLY to a recognized paid plan +
 * `upgradedAccount === true` PLUS an explicit verified
 * `verifiedReducedDailyBilling` entitlement; without that flag paid accounts
 * keep the conservative 2x default (never assume the reduced rate).
 */
export function classifyMangoolsAccountPlan(input: {
  highestPlan?: string | null;
  platformPlan?: string | null;
  upgradedAccount?: boolean | null;
  /** Explicit entitlement proving 1 unit/lookup rows; absent = unverified (2x). */
  verifiedReducedDailyBilling?: boolean | null;
}): MangoolsAccountPlan | null {
  const highest = input.highestPlan?.trim().toLowerCase() ?? "";
  const platform = input.platformPlan?.trim().toLowerCase() ?? "";
  const planName = highest || platform;
  if (!planName) return null;

  const knownClass = KNOWN_MANGOOLS_PLAN_CLASSES[planName];
  const planSource: MangoolsAccountPlan["planSource"] = highest
    ? "highestPlan"
    : "platformPlan";

  if (!knownClass) {
    // Unrecognized/future plan tier: the `upgraded_account` flag ALONE cannot
    // prove the tier is a paid plan for billing purposes. Fail closed — the
    // reduced rate requires an EXPLICITLY recognized paid plan class paired
    // with upgradedAccount === true AND a verified entitlement.
    return null;
  }

  const upgraded = input.upgradedAccount;
  if (knownClass === "paid" && upgraded == null) {
    // Paid plan name with undetermined upgrade flag: multiplier is ambiguous.
    return null;
  }

  const entitlementVerified =
    knownClass === "paid" && upgraded === true
      ? input.verifiedReducedDailyBilling === true
      : false;
  // Conservative default: the 2x multiplier applies until the reduced rate
  // (1x) is EXPLICITLY verified for a paid & upgraded account.
  const multiplier = entitlementVerified
    ? MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER
    : MANGOOLS_DAILY_LOOKUP_MULTIPLIER;

  return {
    planName,
    planClass: knownClass,
    upgradedAccount: upgraded === true,
    planSource,
    verifiedReducedDailyBilling: entitlementVerified,
    dailyLookupMultiplier: multiplier,
    // Backlink rows bill at the same account multiplier (live evidence: a
    // trial account deducted 272 links units for 136 returned rows).
    rowMultiplier: multiplier,
  };
}

export function resolveMangoolsOperationPool(
  operationType: MangoolsOperationType,
): MangoolsQuotaPool {
  switch (operationType) {
    case "serp_lookup":
      return "serps";
    case "keyword_lookup":
      return "keywords";
    case "site_lookup":
      return "sites";
    case "backlink_rows":
      return "links";
    default:
      throw new MangoolsBillingPolicyError(
        `Unknown Mangools operation type: ${String(operationType)}`,
        "pool_missing",
      );
  }
}

function assertPoolUsable(
  pool: MangoolsNormalizedPoolStatus,
  poolName: MangoolsQuotaPool,
): void {
  const hasReporting =
    pool.limit > 0 ||
    pool.remaining > 0 ||
    pool.welcomeLimit > 0 ||
    pool.welcomeRemaining > 0;
  if (!hasReporting) {
    throw new MangoolsBillingPolicyError(
      `Mangools ${poolName} pool details are missing/unavailable in the limits snapshot; cannot verify quota availability (fail closed).`,
      "pool_missing",
    );
  }
}

function buildAccounting(input: {
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  plan: MangoolsAccountPlan | null;
  apiRequests: number;
  logicalLookups: number;
  welcomeLookups: number;
  welcomeUnits: number;
  dailyLookups: number;
  dailyUnits: number;
}): MangoolsBillingAccounting {
  const chargeSource: MangoolsChargeSource =
    input.welcomeUnits > 0 && input.dailyUnits > 0
      ? "mixed"
      : input.welcomeUnits > 0
        ? "welcome"
        : "daily";
  const reservedUnits = input.welcomeUnits + input.dailyUnits;
  return {
    operationType: input.operationType,
    poolName: input.poolName,
    planClass: input.plan?.planClass ?? "unknown",
    dailyLookupMultiplier: input.plan?.dailyLookupMultiplier ?? 1,
    apiRequests: input.apiRequests,
    billableRequests: 1,
    logicalLookups: input.logicalLookups,
    reservedUnits,
    expectedUnits: reservedUnits,
    welcomeLookups: input.welcomeLookups,
    welcomeUnits: input.welcomeUnits,
    dailyLookups: input.dailyLookups,
    dailyUnits: input.dailyUnits,
    chargeSource,
    actualUnits: null,
    observedUnits: null,
  };
}

/**
 * Account-aware worst-case billing estimate for one operation.
 * Throws MangoolsBillingPolicyError (fail closed) or MangoolsQuotaError when
 * the account cannot afford its verified worst-case cost.
 */
export function estimateMangoolsOperationBilling(input: {
  limits: MangoolsLimitsSummary;
  operationType: MangoolsOperationType;
  /** Keyword Gap: unique competitor domains (1 logical lookup each). */
  uniqueCompetitorCount?: number;
  /** Keyword Gap: target/shared keyword lookups in the same batch (default 0). */
  targetKeywordLookups?: number;
  /** LinkMiner: display rows requested for one page request (display-slicing hint only; NOT used for reservation). */
  requestedLinkRows?: number;
  /** LinkMiner: configured per-request row cap (display-slicing hint only; NOT used for reservation). */
  maxBacklinkRowsPerRequest?: number;
  /** Extra non-billable upstream requests (e.g. free SiteProfiler supplements). */
  additionalApiRequests?: number;
}): MangoolsBillingAccounting {
  const { limits, operationType } = input;
  if (!limits.authenticated) {
    throw new MangoolsAuthError(
      "Mangools limits snapshot is unauthenticated; refusing to compute billing (fail closed).",
    );
  }

  const poolName = resolveMangoolsOperationPool(operationType);
  const pool = limits.pools[poolName];
  assertPoolUsable(pool, poolName);

  const plan = classifyMangoolsAccountPlan({
    highestPlan: limits.highestPlan,
    platformPlan: limits.platformPlan,
    upgradedAccount: limits.upgradedAccount,
    verifiedReducedDailyBilling: limits.verifiedReducedDailyBilling,
  });
  if (!plan) {
    throw new MangoolsBillingPolicyError(
      `Mangools account plan/multiplier cannot be determined from limits (highestPlan=${JSON.stringify(limits.highestPlan)}, platformPlan=${JSON.stringify(limits.platformPlan)}, upgraded_account=${JSON.stringify(limits.upgradedAccount)}); refusing to bill (fail closed).`,
      "plan_unknown",
    );
  }

  const multiplier = plan.dailyLookupMultiplier;
  const additionalApiRequests = Math.max(0, input.additionalApiRequests ?? 0);

  if (operationType === "backlink_rows") {
    // Row-based billing at the ACCOUNT-SPECIFIC row multiplier: live evidence
    // (account 1225fbe2, trial / !upgradedAccount) showed 136 raw returned
    // rows deducting 272 units from the links pool (2000 -> 1728), i.e.
    // 136 * 2 = 272 — rows bill at the account multiplier, NOT 1 unit/row.
    // The upstream GET /v3/linkminer/links supports NO server-side row-limit
    // parameter and can return up to 500 rows per page regardless of the
    // local UI display cap, so the worst-case reservation is ALWAYS
    // `500 * rowMultiplier` (1000 units under the conservative 2x default;
    // 500 units only for explicitly verified 1x entitlements).
    // `requestedLinkRows` and `maxBacklinkRowsPerRequest` are display-slicing
    // hints and are intentionally ignored here.
    const rows = MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST;
    const rowUnits = rows * plan.rowMultiplier;
    if (rowUnits > pool.dailyRemaining + pool.welcomeRemaining) {
      throw new MangoolsQuotaError(
        `Mangools links pool needs ${rowUnits} worst-case backlink row units (${rows} rows x ${plan.rowMultiplier}x account multiplier) but only ${pool.dailyRemaining + pool.welcomeRemaining} remain.`,
        { remaining: pool.remaining, pool: poolName },
      );
    }
    return buildAccounting({
      operationType,
      poolName,
      plan,
      apiRequests: 1 + additionalApiRequests,
      logicalLookups: rows,
      welcomeLookups: 0,
      welcomeUnits: 0,
      dailyLookups: rows,
      dailyUnits: rowUnits,
    });
  }

  if (
    operationType === "keyword_lookup" &&
    (input.uniqueCompetitorCount ?? 0) > 1
  ) {
    // Keyword Gap batch: welcome lookups cost 1 unit each; overflow competitor
    // lookups roll onto the daily pool at the account multiplier.
    const total = Math.max(
      1,
      (input.uniqueCompetitorCount ?? 0) +
        Math.max(0, input.targetKeywordLookups ?? 0),
    );
    const welcomeLookups = Math.min(pool.welcomeRemaining, total);
    const dailyLookups = total - welcomeLookups;
    const welcomeUnits = welcomeLookups;
    const dailyUnits = dailyLookups * multiplier;
    if (
      welcomeUnits > pool.welcomeRemaining ||
      dailyUnits > pool.dailyRemaining
    ) {
      throw new MangoolsQuotaError(
        `Mangools keywords pool insufficient for ${total} competitor-keyword lookup(s): need ${welcomeUnits} welcome + ${dailyUnits} daily units, have ${pool.welcomeRemaining}/${pool.dailyRemaining}.`,
        { remaining: pool.remaining, pool: poolName },
      );
    }
    return buildAccounting({
      operationType,
      poolName,
      plan,
      apiRequests: 1 + additionalApiRequests,
      logicalLookups: total,
      welcomeLookups,
      welcomeUnits,
      dailyLookups,
      dailyUnits,
    });
  }

  // Single logical lookup (SERP / Keyword / SiteProfiler overview).
  const chargesWelcome = pool.welcomeRemaining > 0;
  const welcomeLookups = chargesWelcome ? 1 : 0;
  const dailyLookups = chargesWelcome ? 0 : 1;
  const welcomeUnits = welcomeLookups * MANGOOLS_WELCOME_LOOKUP_UNITS;
  const dailyUnits = dailyLookups * multiplier;
  if (
    welcomeUnits > pool.welcomeRemaining ||
    dailyUnits > pool.dailyRemaining
  ) {
    throw new MangoolsQuotaError(
      `Mangools ${poolName} pool insufficient for a ${Math.max(welcomeUnits, dailyUnits)}-unit lookup (welcome ${pool.welcomeRemaining}, daily ${pool.dailyRemaining}).`,
      { remaining: pool.remaining, pool: poolName },
    );
  }
  return buildAccounting({
    operationType,
    poolName,
    plan,
    apiRequests: 1 + additionalApiRequests,
    logicalLookups: 1,
    welcomeLookups,
    welcomeUnits,
    dailyLookups,
    dailyUnits,
  });
}

/** Accounting placeholder for flows verified outside a limits snapshot (tests / bypass). */
export function buildUnverifiedMangoolsAccounting(input: {
  operationType: MangoolsOperationType;
  poolName: MangoolsQuotaPool;
  reservedUnits: number;
}): MangoolsBillingAccounting {
  return buildAccounting({
    operationType: input.operationType,
    poolName: input.poolName,
    plan: null,
    apiRequests: 1,
    logicalLookups: Math.max(1, input.reservedUnits),
    welcomeLookups: 0,
    welcomeUnits: 0,
    dailyLookups: Math.max(1, input.reservedUnits),
    dailyUnits: Math.max(1, input.reservedUnits),
  });
}

/** Compact deterministic accounting trail for usage-event audit summaries. */
export function formatMangoolsAccountingTrail(
  accounting: MangoolsBillingAccounting,
): string {
  return (
    `plan=${accounting.planClass}(${accounting.dailyLookupMultiplier}x-daily) ` +
    `api=${accounting.apiRequests} billable=${accounting.billableRequests} ` +
    `logical=${accounting.logicalLookups} reserved=${accounting.reservedUnits} ` +
    `expected=${accounting.expectedUnits} ` +
    `split=w${accounting.welcomeUnits}+d${accounting.dailyUnits}`
  );
}
