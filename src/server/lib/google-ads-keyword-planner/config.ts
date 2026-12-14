import { z } from "zod";

export * from "./errors";

/**
 * Operator-recorded, organization-scoped configuration. Every credential-ish
 * field is explicitly chosen by an operator in settings — the service never
 * auto-populates customerId, grant account references or currency, and never
 * fabricates a billing currency. `cloudApiReadyRecorded` and
 * `accessLevelRecorded` are user attestations recorded out of band (the
 * service cannot live-verify Cloud API enablement or access level).
 *
 * The currency-display fields belong to the independent SEO currency engine:
 * they change how monetary Keyword Planner metrics are DISPLAYED only — the
 * provider's original billing currency is preserved permanently and legacy
 * Google Ads advertising settings are never touched.
 */
export type KeywordPlannerAccessLevel =
  | "UNVERIFIED"
  | "EXPLORER"
  | "BASIC"
  | "STANDARD";

/** Only BASIC and STANDARD accounts may use Keyword Planning. */
export const KEYWORD_PLANNER_ELIGIBLE_ACCESS_LEVELS = [
  "BASIC",
  "STANDARD",
] as const;

const ACCESS_LEVEL_VALUES = [
  "UNVERIFIED",
  "EXPLORER",
  "BASIC",
  "STANDARD",
] as const;
const VALIDATION_STATUS_VALUES = ["never", "verified", "failed"] as const;

export type GoogleAdsKeywordPlannerConfig = {
  enabled: boolean;
  /** 10-digit normalized shared research customer id; never auto-populated. */
  customerId: string | null;
  /** Optional 10-digit MCC manager id. */
  loginCustomerId: string | null;
  /** Explicitly chosen read-only OAuth grant reference (account table). */
  grantAccountId: string | null;
  /** Owner userId of the chosen OAuth grant. */
  grantUserId: string | null;
  /** Explicit 3-letter ISO billing currency of the research customer. */
  billingCurrencyCode: string | null;
  /** Independent SEO currency engine display mode (default auto_market). */
  currencyMode: "auto_market" | "original_provider" | "custom";
  /** Custom 3-letter ISO display currency when currencyMode is "custom". */
  customDisplayCurrency: string | null;
  /** Documented free FX provider used for verified cached rates. */
  exchangeRateProvider: "fawazahmed0_exchange_api" | "open_er_api";
  /** Freshness window (seconds) for cached FX snapshots. */
  exchangeRateCacheTtlSeconds: number;
  /** User-attested out-of-band Cloud API enablement (NOT live-verified). */
  cloudApiReadyRecorded: boolean;
  accessLevelRecorded: KeywordPlannerAccessLevel;
  /** User-attested out-of-band Keyword Planning permission. */
  keywordPlanningPermissionRecorded: boolean;
  dailyOperationLimit: number;
  monthlyOperationLimit: number;
  maxRequestsPerAction: number;
  maxKeywordsPerBatch: number;
  cacheTtlSeconds: number;
  rateLimitSpacingMs: number;
  lastValidatedAt: string | null;
  lastValidationStatus: "never" | "verified" | "failed";
  lastValidationSummary: string | null;
};

export const DEFAULT_KEYWORD_PLANNER_CONFIG: GoogleAdsKeywordPlannerConfig = {
  enabled: false,
  customerId: null,
  loginCustomerId: null,
  grantAccountId: null,
  grantUserId: null,
  billingCurrencyCode: null,
  currencyMode: "auto_market",
  customDisplayCurrency: null,
  exchangeRateProvider: "fawazahmed0_exchange_api",
  exchangeRateCacheTtlSeconds: 86_400,
  cloudApiReadyRecorded: false,
  accessLevelRecorded: "UNVERIFIED",
  keywordPlanningPermissionRecorded: false,
  // Conservative defaults: GenerateKeywordHistoricalMetrics is officially
  // limited to 1 QPS per customer id, so the defaults stay near-zero-cost.
  dailyOperationLimit: 1,
  monthlyOperationLimit: 10,
  maxRequestsPerAction: 1,
  maxKeywordsPerBatch: 20,
  cacheTtlSeconds: 7 * 86400,
  rateLimitSpacingMs: 2000,
  lastValidatedAt: null,
  lastValidationStatus: "never",
  lastValidationSummary: null,
};

/** Shared with the operator-facing Zod input schema: defaults + clamps. */
export const KEYWORD_PLANNER_LIMIT_VALUES = {
  dailyOperationLimit: { min: 1, max: 1000, default: 1 },
  monthlyOperationLimit: { min: 1, max: 20000, default: 10 },
  maxRequestsPerAction: { min: 1, max: 5, default: 1 },
  maxKeywordsPerBatch: { min: 1, max: 1000, default: 20 },
  cacheTtlSeconds: { min: 3600, max: 30 * 86400, default: 7 * 86400 },
  // Minimum raised to 1000ms: Google allows at most 1 QPS per customer id.
  rateLimitSpacingMs: { min: 1000, max: 60000, default: 2000 },
  exchangeRateCacheTtlSeconds: { min: 3600, max: 7 * 86400, default: 86400 },
} as const;

const CURRENCY_MODE_VALUES = [
  "auto_market",
  "original_provider",
  "custom",
] as const;
const EXCHANGE_RATE_PROVIDER_VALUES = [
  "fawazahmed0_exchange_api",
  "open_er_api",
] as const;

const keywordPlannerConfigSchema = z.object({
  enabled: z.boolean().default(false),
  customerId: z
    .string()
    .regex(/^\d{10}$/)
    .nullable()
    .default(null),
  loginCustomerId: z
    .string()
    .regex(/^\d{10}$/)
    .nullable()
    .default(null),
  grantAccountId: z.string().min(1).max(256).nullable().default(null),
  grantUserId: z.string().min(1).max(256).nullable().default(null),
  billingCurrencyCode: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .default(null),
  currencyMode: z.enum(CURRENCY_MODE_VALUES).default("auto_market"),
  customDisplayCurrency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .default(null),
  exchangeRateProvider: z
    .enum(EXCHANGE_RATE_PROVIDER_VALUES)
    .default("fawazahmed0_exchange_api"),
  exchangeRateCacheTtlSeconds: z.number().default(86_400),
  cloudApiReadyRecorded: z.boolean().default(false),
  accessLevelRecorded: z.enum(ACCESS_LEVEL_VALUES).default("UNVERIFIED"),
  keywordPlanningPermissionRecorded: z.boolean().default(false),
  dailyOperationLimit: z.number().default(1),
  monthlyOperationLimit: z.number().default(10),
  maxRequestsPerAction: z.number().default(1),
  maxKeywordsPerBatch: z.number().default(20),
  cacheTtlSeconds: z.number().default(7 * 86400),
  rateLimitSpacingMs: z.number().default(2000),
  lastValidatedAt: z.string().nullable().default(null),
  lastValidationStatus: z.enum(VALIDATION_STATUS_VALUES).default("never"),
  lastValidationSummary: z.string().max(2000).nullable().default(null),
});

function clampedInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/** Lenient-but-bounded parse of a stored (decrypted) config JSON payload. */
export function parseKeywordPlannerConfig(
  raw: unknown,
): GoogleAdsKeywordPlannerConfig {
  const parsed = keywordPlannerConfigSchema.safeParse(raw);
  if (!parsed.success) return { ...DEFAULT_KEYWORD_PLANNER_CONFIG };
  const c = parsed.data;
  const limits = KEYWORD_PLANNER_LIMIT_VALUES;
  return {
    ...c,
    dailyOperationLimit: clampedInt(
      c.dailyOperationLimit,
      limits.dailyOperationLimit.min,
      limits.dailyOperationLimit.max,
    ),
    monthlyOperationLimit: clampedInt(
      c.monthlyOperationLimit,
      limits.monthlyOperationLimit.min,
      limits.monthlyOperationLimit.max,
    ),
    maxRequestsPerAction: clampedInt(
      c.maxRequestsPerAction,
      limits.maxRequestsPerAction.min,
      limits.maxRequestsPerAction.max,
    ),
    maxKeywordsPerBatch: clampedInt(
      c.maxKeywordsPerBatch,
      limits.maxKeywordsPerBatch.min,
      limits.maxKeywordsPerBatch.max,
    ),
    cacheTtlSeconds: clampedInt(
      c.cacheTtlSeconds,
      limits.cacheTtlSeconds.min,
      limits.cacheTtlSeconds.max,
    ),
    rateLimitSpacingMs: clampedInt(
      c.rateLimitSpacingMs,
      limits.rateLimitSpacingMs.min,
      limits.rateLimitSpacingMs.max,
    ),
    exchangeRateCacheTtlSeconds: clampedInt(
      c.exchangeRateCacheTtlSeconds,
      limits.exchangeRateCacheTtlSeconds.min,
      limits.exchangeRateCacheTtlSeconds.max,
    ),
  };
}
