import { KeywordPlannerClient } from "@/server/lib/google-ads-keyword-planner/client";
import { mintReadOnlyPlannerAccessToken } from "@/server/lib/google-ads-keyword-planner/auth";
import {
  commitKeywordPlannerOperation,
  markKeywordPlannerOperationUncertain,
  releaseKeywordPlannerOperation,
  reserveKeywordPlannerOperation,
} from "@/server/lib/google-ads-keyword-planner/quota-repository";
import {
  KeywordPlannerAuthError,
  KeywordPlannerDisabledError,
  KeywordPlannerError,
  KeywordPlannerQuotaError,
  type KeywordPlannerBillingOutcome,
} from "@/server/lib/google-ads-keyword-planner/types";
import type { GoogleAdsKeywordPlannerConfig } from "@/server/lib/google-ads-keyword-planner/config";
import {
  persistMergedKeywordPlannerConfig,
  resolveEffectiveKeywordPlannerConfig,
} from "./GoogleAdsKeywordPlannerConfigStore";

/**
 * EXPLICIT manual connection verification for the shared planner provider.
 * This is the ONLY path from settings to a live Google call: exactly one
 * fixed read-only `customer` row query, zero automatic retries, gated by
 * envEnabled && provider enabled && customerId && grantAccountId, and
 * accounted through the durable operation ledger (reserve, then settle on
 * the client's evidence-based `billingOutcome`: consumed → commit,
 * uncertain → worst-case hold, released → clean release). The ledger
 * settles BOTH the customer ledger and the independent Cloud-project
 * ledger consistently.
 */

export type KeywordPlannerVerificationResult = {
  ok: boolean;
  status: number | null;
  reason:
    | "CONNECTED"
    | "DISABLED"
    | "NOT_CONFIGURED"
    | "QUOTA_EXHAUSTED"
    | "SPACING"
    | "AUTH_FAILED"
    | "MANAGER_ACCOUNT"
    | "TEST_ACCOUNT"
    | "REJECTED"
    | "AMBIGUOUS_UPSTREAM";
  message: string | null;
  customer: {
    descriptiveName: string | null;
    currencyCode: string | null;
    timeZone: string | null;
  } | null;
  currencyMismatch: boolean;
  observedCurrencyCode: string | null;
};

type VerificationClient = Pick<
  InstanceType<typeof KeywordPlannerClient>,
  "verifyCustomerAccount"
>;

function failVerification(
  reason: KeywordPlannerVerificationResult["reason"],
  message: string,
  status?: number | null,
): KeywordPlannerVerificationResult {
  return {
    ok: false,
    status: status ?? null,
    reason,
    message,
    customer: null,
    currencyMismatch: false,
    observedCurrencyCode: null,
  };
}

/** Evidence-based settlement: commit only what Google Ads confirmed, hold
 *  worst-case on ambiguity, release on proven pre-dispatch failures. */
async function settleSafely(input: {
  accountHash: string;
  reservationId: string;
  billingOutcome: KeywordPlannerBillingOutcome;
  cloudProjectContext?: string;
}): Promise<void> {
  const settleArgs = {
    accountHash: input.accountHash,
    reservationId: input.reservationId,
    cloudProjectContext: input.cloudProjectContext ?? "",
  } as const;
  const settle =
    input.billingOutcome === "uncertain"
      ? markKeywordPlannerOperationUncertain(settleArgs)
      : input.billingOutcome === "consumed"
        ? commitKeywordPlannerOperation({
            ...settleArgs,
            summary: "Committed (connection verification)",
          })
        : releaseKeywordPlannerOperation(settleArgs);
  await settle.catch(() => undefined);
}

export async function verifyKeywordPlannerConnection(input: {
  organizationId: string;
  userId: string;
  deps?: {
    client?: VerificationClient;
    tokenProvider?: () => Promise<string>;
    now?: Date;
  };
}): Promise<KeywordPlannerVerificationResult> {
  const resolved = await resolveEffectiveKeywordPlannerConfig(input);
  if (!resolved.envEnabled || !resolved.config.enabled) {
    return failVerification(
      "DISABLED",
      "Google Ads Keyword Planner is disabled for this organization.",
    );
  }
  const config = resolved.config;
  if (
    !config.customerId ||
    !config.grantAccountId ||
    !resolved.accountHash ||
    !resolved.cloudProjectContext
  ) {
    return failVerification(
      "NOT_CONFIGURED",
      "No Ads customer id / OAuth grant configured.",
    );
  }
  const accountHash = resolved.accountHash;
  const cloudProjectContext = resolved.cloudProjectContext;
  const now = input.deps?.now ?? new Date();
  let reservation;
  try {
    reservation = await reserveKeywordPlannerOperation({
      accountHash,
      organizationId: input.organizationId,
      projectId: null,
      operationType: "connection_verify",
      operations: 1,
      keywordCount: 0,
      dailyLimit: config.dailyOperationLimit,
      monthlyLimit: config.monthlyOperationLimit,
      rateLimitSpacingMs: config.rateLimitSpacingMs,
      authContextHash: resolved.authContextHash ?? "",
      cloudProjectContext,
      now,
    });
  } catch (error: unknown) {
    if (error instanceof KeywordPlannerQuotaError) {
      const spacing = error.message.toLowerCase().includes("spacing");
      return failVerification(
        spacing ? "SPACING" : "QUOTA_EXHAUSTED",
        error.message,
        429,
      );
    }
    throw error;
  }
  try {
    const token = await mintReadOnlyPlannerAccessToken({
      userId: input.userId,
      grantAccountId: config.grantAccountId,
      tokenProvider: input.deps?.tokenProvider,
    });
    const client = input.deps?.client ?? new KeywordPlannerClient();
    const row = await client.verifyCustomerAccount({
      customerId: config.customerId,
      loginCustomerId: config.loginCustomerId,
      accessToken: token.accessToken,
    });
    if (row.manager) {
      // Google processed the query (2xx) — operation consumed by both ledgers.
      await commitKeywordPlannerOperation({
        accountHash,
        reservationId: reservation.reservationId,
        now,
        cloudProjectContext,
      }).catch(() => undefined);
      return failVerification(
        "MANAGER_ACCOUNT",
        "The configured customer is a manager (MCC) account; configure a client research account.",
        400,
      );
    }
    if (row.testAccount) {
      await commitKeywordPlannerOperation({
        accountHash,
        reservationId: reservation.reservationId,
        now,
        cloudProjectContext,
      }).catch(() => undefined);
      return failVerification(
        "TEST_ACCOUNT",
        "The configured customer is a test account.",
        400,
      );
    }
    await commitKeywordPlannerOperation({
      accountHash,
      reservationId: reservation.reservationId,
      now,
      cloudProjectContext,
    });
    return await recordSuccessfulVerification(
      input.organizationId,
      config,
      row,
      now,
    );
  } catch (error: unknown) {
    if (error instanceof KeywordPlannerQuotaError) {
      await settleSafely({
        accountHash,
        reservationId: reservation.reservationId,
        billingOutcome: error.billingOutcome,
        cloudProjectContext,
      });
      const spacing = error.message.toLowerCase().includes("spacing");
      return failVerification(
        spacing ? "SPACING" : "QUOTA_EXHAUSTED",
        error.message,
        429,
      );
    }
    if (error instanceof KeywordPlannerDisabledError) {
      await settleSafely({
        accountHash,
        reservationId: reservation.reservationId,
        billingOutcome: error.billingOutcome,
        cloudProjectContext,
      });
      return failVerification("DISABLED", error.message);
    }
    if (error instanceof KeywordPlannerAuthError) {
      await settleSafely({
        accountHash,
        reservationId: reservation.reservationId,
        billingOutcome: error.billingOutcome,
        cloudProjectContext,
      });
      return failVerification("AUTH_FAILED", error.message, error.status);
    }
    if (error instanceof KeywordPlannerError) {
      await settleSafely({
        accountHash,
        reservationId: reservation.reservationId,
        billingOutcome: error.billingOutcome,
        cloudProjectContext,
      });
      return failVerification(
        error.billingOutcome === "uncertain"
          ? "AMBIGUOUS_UPSTREAM"
          : "REJECTED",
        error.message,
        error.status,
      );
    }
    throw error;
  }
}

async function recordSuccessfulVerification(
  organizationId: string,
  config: GoogleAdsKeywordPlannerConfig,
  row: {
    descriptiveName: string | null;
    currencyCode: string | null;
    timeZone: string | null;
  },
  now: Date,
): Promise<KeywordPlannerVerificationResult> {
  const currencyMismatch =
    row.currencyCode !== null &&
    config.billingCurrencyCode !== null &&
    row.currencyCode !== config.billingCurrencyCode;
  const summaryParts = [
    `Verified ${row.descriptiveName ?? "account"}.`,
    `Currency: ${row.currencyCode ?? "unknown"}.`,
    currencyMismatch
      ? `Warning: differs from configured billing currency ${config.billingCurrencyCode}.`
      : null,
    `Time zone: ${row.timeZone ?? "unknown"}.`,
  ].filter((part): part is string => part !== null);
  const merged: GoogleAdsKeywordPlannerConfig = {
    ...config,
    // Observed (never fabricated): fills an unset field; a mismatch against
    // an operator-set currency is reported, never silently overwritten.
    billingCurrencyCode: config.billingCurrencyCode ?? row.currencyCode,
    lastValidatedAt: now.toISOString(),
    lastValidationStatus: "verified",
    lastValidationSummary: summaryParts.join(" "),
  };
  await persistMergedKeywordPlannerConfig(organizationId, merged);
  return {
    ok: true,
    status: 200,
    reason: "CONNECTED",
    message: null,
    customer: {
      descriptiveName: row.descriptiveName,
      currencyCode: row.currencyCode,
      timeZone: row.timeZone,
    },
    currencyMismatch,
    observedCurrencyCode: row.currencyCode,
  };
}
