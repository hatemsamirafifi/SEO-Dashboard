import type { KeywordPlannerSettingsSaveInput } from "@/server/features/settings/services/GoogleAdsKeywordPlannerSettingsService";

/** Draft form state + patch builder for the shared Keyword Planner settings
 *  card. Saved credentials normalize to digits-only / uppercase before a
 *  strict validation; explicit Clear actions send nulls, untouched drafts
 *  are simply omitted from the patch. */

export const GRANT_STATE_KEEP = "__keep__";
export const GRANT_STATE_NONE = "__none__";

export const CURRENCY_MODE_OPTIONS = [
  { value: "auto_market", label: "Automatic Target Market Currency (default)" },
  { value: "original_provider", label: "Original Provider Currency" },
  { value: "custom", label: "Custom Display Currency" },
] as const;

export const EXCHANGE_RATE_PROVIDER_OPTIONS = [
  {
    value: "fawazahmed0_exchange_api",
    label: "fawazahmed0/exchange-api (CC0)",
  },
  {
    value: "open_er_api",
    label: "open.er-api.com (ExchangeRate-API Open Access)",
  },
] as const;

export type KeywordPlannerPatchDrafts = {
  /** Provider master switch. */
  enabled: boolean;
  /** User-attested readiness (NOT live verified). */
  cloudApiReadyRecorded: boolean;
  accessLevelRecorded: string;
  keywordPlanningPermissionRecorded: boolean;
  /** Budget & protection controls. */
  dailyOperationLimit: number;
  monthlyOperationLimit: number;
  maxRequestsPerAction: number;
  maxKeywordsPerBatch: number;
  /** Displayed in hours; converted cleanly to seconds ≥ 3600. */
  cacheTtlHours: number;
  rateLimitSpacingMs: number;
  /** Independent SEO currency engine (display-only policy). */
  currencyMode: string;
  customDisplayCurrencyDraft: string;
  clearCustomDisplayCurrency: boolean;
  exchangeRateProvider: string;
  exchangeRateCacheTtlHours: number;
  /** Credential drafts (empty = keep saved value). */
  customerIdDraft: string;
  clearCustomerId: boolean;
  loginCustomerIdDraft: string;
  clearLoginCustomerId: boolean;
  /** OAuth grant: GRANT_STATE_KEEP (no change) | GRANT_STATE_NONE | account id. */
  grantChoice: string;
  billingCurrencyDraft: string;
  clearBillingCurrency: boolean;
};

export type BuiltKeywordPlannerPatch = {
  patch: KeywordPlannerSettingsSaveInput | null;
  error: string | null;
};

const TEN_DIGITS = (value: string): string =>
  value.replace(/\D/g, "").slice(0, 10);

export function normalizeCurrencyMode(
  value: string,
): "auto_market" | "original_provider" | "custom" {
  return CURRENCY_MODE_OPTIONS.some((option) => option.value === value)
    ? (value as "auto_market" | "original_provider" | "custom")
    : "auto_market";
}

export function normalizeExchangeRateProvider(
  value: string,
): "fawazahmed0_exchange_api" | "open_er_api" {
  return EXCHANGE_RATE_PROVIDER_OPTIONS.some((option) => option.value === value)
    ? (value as "fawazahmed0_exchange_api" | "open_er_api")
    : "fawazahmed0_exchange_api";
}

const EXCHANGE_RATE_TTL_LIMITS = { min: 1, max: 168 } as const;

export function buildKeywordPlannerSettingsPatch(
  drafts: KeywordPlannerPatchDrafts,
): BuiltKeywordPlannerPatch {
  const patch: KeywordPlannerSettingsSaveInput = {
    enabled: drafts.enabled,
    cloudApiReadyRecorded: drafts.cloudApiReadyRecorded,
    accessLevelRecorded: normalizeAccessLevel(drafts.accessLevelRecorded),
    keywordPlanningPermissionRecorded: drafts.keywordPlanningPermissionRecorded,
    dailyOperationLimit: drafts.dailyOperationLimit,
    monthlyOperationLimit: drafts.monthlyOperationLimit,
    maxRequestsPerAction: drafts.maxRequestsPerAction,
    maxKeywordsPerBatch: drafts.maxKeywordsPerBatch,
    cacheTtlSeconds: Math.max(3600, drafts.cacheTtlHours * 3600),
    rateLimitSpacingMs: drafts.rateLimitSpacingMs,
    currencyMode: normalizeCurrencyMode(drafts.currencyMode),
    exchangeRateProvider: normalizeExchangeRateProvider(
      drafts.exchangeRateProvider,
    ),
    exchangeRateCacheTtlSeconds:
      clampExchangeRateTtlHours(drafts.exchangeRateCacheTtlHours) * 3600,
  };

  if (drafts.clearCustomDisplayCurrency) {
    patch.customDisplayCurrency = null;
  } else {
    const code = drafts.customDisplayCurrencyDraft.trim().toUpperCase();
    if (code.length > 0) {
      if (!/^[A-Z]{3}$/.test(code)) {
        return {
          patch: null,
          error:
            "Custom display currency must be a 3-letter ISO code (e.g. EGP, KWD, JPY).",
        };
      }
      patch.customDisplayCurrency = code;
    }
  }

  if (drafts.clearCustomerId) {
    patch.customerId = null;
  } else {
    const digits = TEN_DIGITS(drafts.customerIdDraft);
    if (digits.length > 0 && digits.length !== 10) {
      return {
        patch: null,
        error: "Research customer ID must be exactly 10 digits.",
      };
    }
    if (digits.length === 10) patch.customerId = digits;
  }
  if (drafts.clearLoginCustomerId) {
    patch.loginCustomerId = null;
  } else {
    const digits = TEN_DIGITS(drafts.loginCustomerIdDraft);
    if (digits.length > 0 && digits.length !== 10) {
      return {
        patch: null,
        error: "Manager (login) customer ID must be exactly 10 digits.",
      };
    }
    if (digits.length === 10) patch.loginCustomerId = digits;
  }
  if (drafts.clearBillingCurrency) {
    patch.billingCurrencyCode = null;
  } else {
    const code = drafts.billingCurrencyDraft.trim().toUpperCase();
    if (code.length > 0 && !/^[A-Z]{3}$/.test(code)) {
      return {
        patch: null,
        error:
          "Billing currency must be a 3-letter ISO code (e.g. USD, AED, SAR, EGP).",
      };
    }
    if (code.length === 3) patch.billingCurrencyCode = code;
  }
  if (drafts.grantChoice !== GRANT_STATE_KEEP) {
    patch.grantAccountId =
      drafts.grantChoice === GRANT_STATE_NONE ? null : drafts.grantChoice;
  }
  return { patch, error: null };
}

export function clampExchangeRateTtlHours(hours: number): number {
  const rounded = Math.round(Number.isFinite(hours) ? hours : 0);
  if (rounded < EXCHANGE_RATE_TTL_LIMITS.min)
    return EXCHANGE_RATE_TTL_LIMITS.min;
  return Math.min(EXCHANGE_RATE_TTL_LIMITS.max, rounded);
}

export type KeywordPlannerAccessLevelDraft =
  | "UNVERIFIED"
  | "EXPLORER"
  | "BASIC"
  | "STANDARD";

const ACCESS_LEVEL_VALUES: readonly KeywordPlannerAccessLevelDraft[] = [
  "UNVERIFIED",
  "EXPLORER",
  "BASIC",
  "STANDARD",
];

/** Validates the draft access level; unknown values fall back to UNVERIFIED
 *  (fail closed) instead of casting an untrusted select value. */
export function normalizeAccessLevel(
  value: string,
): KeywordPlannerAccessLevelDraft {
  return ACCESS_LEVEL_VALUES.find((level) => level === value) ?? "UNVERIFIED";
}

export function isKeywordPlannerAccessLevel(
  value: string,
): value is KeywordPlannerAccessLevelDraft {
  return ACCESS_LEVEL_VALUES.some((level) => level === value);
}

/** Explicit "Verify Connection" gate: the button is only armed when a saved
 *  shared research customer ID and OAuth grant exist and the provider is
 *  active (envEnabled && enabled). */
export function canVerifyKeywordPlannerConnection(input: {
  envEnabled?: boolean;
  enabled?: boolean;
  customerIdMasked?: string | null;
  grantAccountIdMasked?: string | null;
}): boolean {
  return Boolean(
    input.envEnabled &&
    input.enabled &&
    input.customerIdMasked &&
    input.grantAccountIdMasked,
  );
}
