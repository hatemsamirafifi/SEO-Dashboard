import { z } from "zod";
import { AppError } from "@/server/lib/errors";
import {
  listAvailableGoogleAdsGrantsReadOnly,
  type GoogleAdsGrantReference,
} from "@/server/lib/google-ads-keyword-planner/auth";
import {
  getKeywordPlannerCloudProjectSpendSummary,
  getKeywordPlannerSpendSummary,
  listKeywordPlannerUsageEvents,
} from "@/server/lib/google-ads-keyword-planner/quota-repository";
import type { GoogleAdsKeywordPlannerConfig } from "@/server/lib/google-ads-keyword-planner/config";
import { KEYWORD_PLANNER_LIMIT_VALUES } from "@/server/lib/google-ads-keyword-planner/config";
import {
  GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
  GCP_PROJECT_CONTEXT_UNCONFIGURED_NOTE,
  type KeywordPlannerSpendSummary,
  type KeywordPlannerUsageEvent,
} from "@/server/lib/google-ads-keyword-planner/types";
import {
  currencySettingsView,
  readExchangeRateStatus,
  type KeywordPlannerCurrencySettingsView,
  type KeywordPlannerExchangeRateStatusView,
} from "./GoogleAdsKeywordPlannerCurrencyView";
import {
  loadStoredKeywordPlannerConfig,
  persistMergedKeywordPlannerConfig,
  resolveEffectiveKeywordPlannerConfig,
} from "./GoogleAdsKeywordPlannerConfigStore";

export {
  resolveEffectiveKeywordPlannerConfig,
  type ResolvedKeywordPlannerConfig,
} from "./GoogleAdsKeywordPlannerConfigStore";

/**
 * Organization-scoped settings for the SHARED `google_ads_keyword_planner`
 * provider. Stored (encrypted) under provider "google_ads_keyword_planner"
 * in seo_provider_settings with organizationId set and projectId NULL — it
 * is never a project-scoped advertising connection. The kill switch is this
 * provider's own env flag (default false); GOOGLE_ADS_ENABLED is never read
 * or altered. The settings view is strictly read-only against Google: 0 API
 * calls and 0 OAuth calls.
 */

const masked10Digits = (value: string | null): string | null =>
  value === null || value.length !== 10
    ? null
    : `${value.slice(0, 3)}••••${value.slice(-3)}`;

const maskedGrantAccountId = (value: string | null): string | null => {
  if (value === null) return null;
  return value.length <= 8
    ? "••••••••"
    : `${value.slice(0, 4)}••••${value.slice(-4)}`;
};

export type KeywordPlannerReadinessBlocker = { code: string; message: string };

function isEligibleAccessLevel(
  level: GoogleAdsKeywordPlannerConfig["accessLevelRecorded"],
): boolean {
  return level === "BASIC" || level === "STANDARD";
}

function buildReadinessBlockers(input: {
  envEnabled: boolean;
  config: GoogleAdsKeywordPlannerConfig;
}): KeywordPlannerReadinessBlocker[] {
  const blockers: KeywordPlannerReadinessBlocker[] = [];
  if (!input.envEnabled) {
    blockers.push({
      code: "ENV_DISABLED",
      message:
        "Environment flag GOOGLE_ADS_KEYWORD_PLANNER_ENABLED is not true (default: disabled).",
    });
  }
  if (!input.config.enabled) {
    blockers.push({
      code: "PROVIDER_DISABLED",
      message: "The provider is switched off in settings.",
    });
  }
  if (!input.config.customerId) {
    blockers.push({
      code: "CUSTOMER_ID_MISSING",
      message: "The shared research customer id is not set.",
    });
  }
  if (!input.config.grantAccountId || !input.config.grantUserId) {
    blockers.push({
      code: "GRANT_MISSING",
      message: "No adwords OAuth grant is selected.",
    });
  }
  if (!input.config.billingCurrencyCode) {
    blockers.push({
      code: "BILLING_CURRENCY_MISSING",
      message:
        "The research customer billing currency is not set and has not been observed yet.",
    });
  }
  if (!isEligibleAccessLevel(input.config.accessLevelRecorded)) {
    blockers.push({
      code: "ACCESS_LEVEL_INELIGIBLE",
      message:
        "Only BASIC or STANDARD Ads account levels are eligible for Keyword Planning.",
    });
  }
  if (!input.config.cloudApiReadyRecorded) {
    blockers.push({
      code: "CLOUD_API_NOT_RECORDED",
      message:
        "Cloud API enablement is user-attested and has not been recorded yet.",
    });
  }
  if (!input.config.keywordPlanningPermissionRecorded) {
    blockers.push({
      code: "KEYWORD_PERMISSION_NOT_RECORDED",
      message:
        "The Keyword Planning user permission is user-attested and has not been recorded yet.",
    });
  }
  return blockers;
}

export type KeywordPlannerSettingsView = {
  provider: string;
  organizationId: string;
  envEnabled: boolean;
  enabled: boolean;
  effectiveEnabled: boolean;
  config: {
    customerIdMasked: string | null;
    loginCustomerIdMasked: string | null;
    grantAccountIdMasked: string | null;
    grantUserIdMasked: string | null;
    billingCurrencyCode: string | null;
    cloudApiReadyRecorded: boolean;
    accessLevelRecorded: GoogleAdsKeywordPlannerConfig["accessLevelRecorded"];
    keywordPlanningPermissionRecorded: boolean;
    dailyOperationLimit: number;
    monthlyOperationLimit: number;
    maxRequestsPerAction: number;
    maxKeywordsPerBatch: number;
    cacheTtlSeconds: number;
    rateLimitSpacingMs: number;
    lastValidatedAt: string | null;
    lastValidationStatus: GoogleAdsKeywordPlannerConfig["lastValidationStatus"];
    lastValidationSummary: string | null;
  };
  grants: GoogleAdsGrantReference[];
  spend: KeywordPlannerSpendSummary | null;
  /** Independent SEO currency engine display policy (read-only view). */
  currencySettings: KeywordPlannerCurrencySettingsView;
  /** STRICTLY cache-first FX status for the display conversion engine. */
  exchangeRateStatus: KeywordPlannerExchangeRateStatusView;
  /** Local, independent Cloud-project accounting for THIS provider only. */
  cloudProjectSpend: KeywordPlannerSpendSummary | null;
  /** Clarifies that the cloud ledger tracks only this provider's operations. */
  cloudProjectQuotaNote: string;
  usageEvents: KeywordPlannerUsageEvent[];
  readinessBlockers: KeywordPlannerReadinessBlocker[];
};

/** STRICTLY READ-ONLY view: zero Google API calls, zero OAuth calls. */
export async function getGoogleAdsKeywordPlannerSettingsView(input: {
  organizationId: string;
  userId: string;
}): Promise<KeywordPlannerSettingsView> {
  const config = await loadStoredKeywordPlannerConfig(input.organizationId);
  const resolved = await resolveEffectiveKeywordPlannerConfig({
    organizationId: input.organizationId,
  });
  const grants = await listAvailableGoogleAdsGrantsReadOnly({
    userId: input.userId,
  });
  const spendLimits = {
    dailyLimit: config.dailyOperationLimit,
    monthlyLimit: config.monthlyOperationLimit,
  };
  const spend = resolved.accountHash
    ? await getKeywordPlannerSpendSummary(
        resolved.accountHash,
        undefined,
        spendLimits,
      )
    : null;
  const cloudProjectSpend = resolved.cloudProjectContext
    ? await getKeywordPlannerCloudProjectSpendSummary(
        resolved.cloudProjectContext,
        undefined,
        spendLimits,
      )
    : null;
  const usageEvents = resolved.accountHash
    ? await listKeywordPlannerUsageEvents(resolved.accountHash, 25)
    : [];
  return {
    provider: GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
    organizationId: input.organizationId,
    envEnabled: resolved.envEnabled,
    enabled: config.enabled,
    effectiveEnabled: resolved.effectiveEnabled,
    config: {
      customerIdMasked: masked10Digits(config.customerId),
      loginCustomerIdMasked: masked10Digits(config.loginCustomerId),
      grantAccountIdMasked: maskedGrantAccountId(config.grantAccountId),
      grantUserIdMasked: config.grantUserId
        ? `••••${config.grantUserId.slice(-4)}`
        : null,
      billingCurrencyCode: config.billingCurrencyCode,
      cloudApiReadyRecorded: config.cloudApiReadyRecorded,
      accessLevelRecorded: config.accessLevelRecorded,
      keywordPlanningPermissionRecorded:
        config.keywordPlanningPermissionRecorded,
      dailyOperationLimit: config.dailyOperationLimit,
      monthlyOperationLimit: config.monthlyOperationLimit,
      maxRequestsPerAction: config.maxRequestsPerAction,
      maxKeywordsPerBatch: config.maxKeywordsPerBatch,
      cacheTtlSeconds: config.cacheTtlSeconds,
      rateLimitSpacingMs: config.rateLimitSpacingMs,
      lastValidatedAt: config.lastValidatedAt,
      lastValidationStatus: config.lastValidationStatus,
      lastValidationSummary: config.lastValidationSummary,
    },
    grants,
    currencySettings: currencySettingsView(config),
    exchangeRateStatus: await readExchangeRateStatus({ config }),
    spend,
    cloudProjectSpend,
    cloudProjectQuotaNote: GCP_PROJECT_CONTEXT_UNCONFIGURED_NOTE,
    usageEvents,
    readinessBlockers: buildReadinessBlockers({
      envEnabled: resolved.envEnabled,
      config,
    }),
  };
}

export const keywordPlannerSettingsSaveSchema = z.object({
  enabled: z.boolean().optional(),
  customerId: z
    .string()
    .regex(/^\d{10}$/)
    .nullable()
    .optional(),
  loginCustomerId: z
    .string()
    .regex(/^\d{10}$/)
    .nullable()
    .optional(),
  grantAccountId: z.string().min(1).nullable().optional(),
  grantUserId: z.string().min(1).nullable().optional(),
  billingCurrencyCode: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .optional(),
  cloudApiReadyRecorded: z.boolean().optional(),
  accessLevelRecorded: z
    .enum(["UNVERIFIED", "EXPLORER", "BASIC", "STANDARD"])
    .optional(),
  keywordPlanningPermissionRecorded: z.boolean().optional(),
  // Independent SEO currency engine fields (display-only policy).
  currencyMode: z
    .enum(["auto_market", "original_provider", "custom"])
    .optional(),
  customDisplayCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .optional(),
  exchangeRateProvider: z
    .enum(["fawazahmed0_exchange_api", "open_er_api"])
    .optional(),
  exchangeRateCacheTtlSeconds: z
    .number()
    .int()
    .min(KEYWORD_PLANNER_LIMIT_VALUES.exchangeRateCacheTtlSeconds.min)
    .max(KEYWORD_PLANNER_LIMIT_VALUES.exchangeRateCacheTtlSeconds.max)
    .optional(),
  // Min/max bounds derive from KEYWORD_PLANNER_LIMIT_VALUES so settings and
  // clamping can never drift. Omitted values are simply absent: a partial
  // patch can never silently raise an operator's tighter saved limits.
  dailyOperationLimit: z
    .number()
    .int()
    .min(KEYWORD_PLANNER_LIMIT_VALUES.dailyOperationLimit.min)
    .max(KEYWORD_PLANNER_LIMIT_VALUES.dailyOperationLimit.max)
    .optional(),
  monthlyOperationLimit: z
    .number()
    .int()
    .min(KEYWORD_PLANNER_LIMIT_VALUES.monthlyOperationLimit.min)
    .max(KEYWORD_PLANNER_LIMIT_VALUES.monthlyOperationLimit.max)
    .optional(),
  maxRequestsPerAction: z
    .number()
    .int()
    .min(KEYWORD_PLANNER_LIMIT_VALUES.maxRequestsPerAction.min)
    .max(KEYWORD_PLANNER_LIMIT_VALUES.maxRequestsPerAction.max)
    .optional(),
  maxKeywordsPerBatch: z
    .number()
    .int()
    .min(KEYWORD_PLANNER_LIMIT_VALUES.maxKeywordsPerBatch.min)
    .max(KEYWORD_PLANNER_LIMIT_VALUES.maxKeywordsPerBatch.max)
    .optional(),
  cacheTtlSeconds: z
    .number()
    .int()
    .min(KEYWORD_PLANNER_LIMIT_VALUES.cacheTtlSeconds.min)
    .max(KEYWORD_PLANNER_LIMIT_VALUES.cacheTtlSeconds.max)
    .optional(),
  rateLimitSpacingMs: z
    .number()
    .int()
    .min(KEYWORD_PLANNER_LIMIT_VALUES.rateLimitSpacingMs.min)
    .max(KEYWORD_PLANNER_LIMIT_VALUES.rateLimitSpacingMs.max)
    .optional(),
});
export type KeywordPlannerSettingsSaveInput = z.infer<
  typeof keywordPlannerSettingsSaveSchema
>;

export async function saveGoogleAdsKeywordPlannerSettings(input: {
  organizationId: string;
  userId: string;
  patch: KeywordPlannerSettingsSaveInput;
}): Promise<KeywordPlannerSettingsView> {
  const parsed = keywordPlannerSettingsSaveSchema.safeParse(input.patch);
  if (!parsed.success) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Invalid Google Ads Keyword Planner settings payload.",
    );
  }
  const existing = await loadStoredKeywordPlannerConfig(input.organizationId);
  const patch = parsed.data;
  if (
    patch.grantUserId !== undefined &&
    patch.grantUserId !== null &&
    patch.grantUserId !== input.userId
  ) {
    throw new AppError(
      "FORBIDDEN",
      "Google Ads grants can only reference the requesting user.",
    );
  }
  // Read-only DB check (0 Google calls): the chosen grant must belong to the
  // requesting user and carry the adwords scope; explicit null clears it.
  if (patch.grantAccountId !== undefined && patch.grantAccountId !== null) {
    const grants = await listAvailableGoogleAdsGrantsReadOnly({
      userId: input.userId,
    });
    const chosen = grants.find(
      (grant) => grant.grantAccountId === patch.grantAccountId,
    );
    if (!chosen || !chosen.hasAdwordsScope) {
      throw new AppError(
        "FORBIDDEN",
        "The selected Google Ads grant does not belong to this user or lacks the adwords scope.",
      );
    }
  }
  const merged: GoogleAdsKeywordPlannerConfig = {
    ...existing,
    ...patch,
    grantUserId:
      patch.grantAccountId !== undefined && patch.grantAccountId !== null
        ? (patch.grantUserId ?? input.userId)
        : patch.grantAccountId === null
          ? null
          : (patch.grantUserId ?? existing.grantUserId),
  };
  merged.accessLevelRecorded =
    patch.accessLevelRecorded ?? existing.accessLevelRecorded;
  const persisted = await persistMergedKeywordPlannerConfig(
    input.organizationId,
    merged,
  );
  if (!persisted) {
    throw new AppError(
      "INTERNAL_ERROR",
      "Credential encryption is not configured on this deployment. Set AI_CREDENTIALS_ENCRYPTION_KEY or BETTER_AUTH_SECRET.",
    );
  }
  return getGoogleAdsKeywordPlannerSettingsView({
    organizationId: input.organizationId,
    userId: input.userId,
  });
}
