import { type KeywordPlannerConfirmationBounds } from "@/server/lib/google-ads-keyword-planner/confirmation";
import {
  type KeywordPlannerNetwork,
  type KeywordPlannerSpendSummary,
  type KeywordPlannerYearMonthRange,
} from "@/server/lib/google-ads-keyword-planner/types";
import type { KeywordPlannerTargetMarket } from "@/server/lib/google-ads-keyword-planner/historical-metrics";
import type { GoogleAdsKeywordPlannerConfig } from "@/server/lib/google-ads-keyword-planner/config";
import type {
  PreviewKeywordEnrichmentRow,
  ProviderEnrichmentAssessment,
  KeywordPlannerCurrencyPreview,
} from "../selective-enrichment-types";
import type {
  SelectiveEnrichmentField,
  SelectiveEnrichmentProvider,
} from "../selective-enrichment-store";

import { GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID } from "@/server/lib/google-ads-keyword-planner/types";
import {
  DEFAULT_CURRENCY_DISPLAY_MODE,
  resolveTargetDisplayCurrency,
  type CurrencyDisplayMode,
} from "@/server/lib/seo-currency/currency-provenance";

/**
 * Shared contracts between the shared Google Ads Keyword Planner preview
 * assessment and its confirmed execution: supported fields, blockers, labels
 * and the durable token bindings. The planner is an organization-scoped SEO
 * provider; no project-level Google Ads advertising connection is consulted.
 *
 * Currency handling is display-only via the independent SEO currency engine:
 * the provider's billing currency is preserved permanently and the preview
 * never reads live FX data (conversion notes describe cached-rate behavior).
 */

export const GOOGLE_ADS_PLANNER_LABEL =
  "Google Ads Keyword Planner (Shared SEO Provider)";
/** Only exact search volume, Average CPC and monthly trends. Organic KD can
 *  NEVER be produced from paid-search competition. */
export const GOOGLE_ADS_PLANNER_SUPPORTED_FIELDS: SelectiveEnrichmentField[] = [
  "searchVolume",
  "cpc",
];
export const GOOGLE_ADS_PLANNER_BUDGET_POOL =
  "google_ads_keyword_planner:operations";
export const GOOGLE_ADS_PLANNER_UNIT_LABEL = "api_operations";
export const GOOGLE_ADS_PLANNER_DEFAULT_NETWORK: KeywordPlannerNetwork =
  "GOOGLE_SEARCH";

export function plannerKdUnsupportedWarning(): string {
  return "Google Ads Keyword Planner does not supply Organic Keyword Difficulty; advertising competition is reported separately.";
}

/** Planner-aware Egypt/Arabic coverage note (verified partial coverage). */
export function plannerEgyptArabicWarning(
  locationCode: number,
  languageCode: string,
): string | null {
  if (locationCode !== 2818 || languageCode.trim().toLowerCase() !== "ar")
    return null;
  return (
    "Google Ads Keyword Planner historical metrics cover Egyptian Arabic submissions for the shared research " +
    "account; close variants may collapse spelling variants into one measured concept."
  );
}

export interface KeywordPlannerResolved {
  config: GoogleAdsKeywordPlannerConfig;
  envEnabled: boolean;
  accountHash: string | null;
  market: KeywordPlannerTargetMarket | null;
}

/** Hard configuration blockers, evaluated in exact priority order (first
 *  match wins). `null` means the provider is configuration-clean. */
export function firstPlannerConfigBlocker(input: {
  envEnabled: boolean;
  config: GoogleAdsKeywordPlannerConfig;
  market: KeywordPlannerTargetMarket | null;
  locationCode: number;
  languageCode: string;
}): string | null {
  if (!input.envEnabled) {
    return "GOOGLE_ADS_KEYWORD_PLANNER_ENABLED is false (provider disabled by environment flag).";
  }
  if (!input.config.enabled) {
    return "Google Ads Keyword Planner is disabled in SEO Provider Settings.";
  }
  if (
    !input.config.customerId ||
    !input.config.grantAccountId ||
    !input.config.grantUserId
  ) {
    return "Shared Google Ads Keyword Planner customer ID or OAuth grant is not configured.";
  }
  if (!input.config.billingCurrencyCode) {
    return "Research customer billing currency is not configured or verified.";
  }
  if (
    input.config.accessLevelRecorded !== "BASIC" &&
    input.config.accessLevelRecorded !== "STANDARD"
  ) {
    return "Recorded Google Ads API access level must be BASIC or STANDARD for Keyword Planning.";
  }
  if (
    !input.config.cloudApiReadyRecorded ||
    !input.config.keywordPlanningPermissionRecorded
  ) {
    return "Cloud API readiness and Keyword Planning permission must be recorded in SEO Provider Settings.";
  }
  if (!input.market) {
    return `Unsupported target market (${input.locationCode}/${input.languageCode}); refusing to guess.`;
  }
  return null;
}

export function plannerCurrencyMismatchMessage(input: {
  market: KeywordPlannerTargetMarket | null;
  billingCurrencyCode: string | null;
}): string | null {
  if (!input.market || !input.billingCurrencyCode) return null;
  if (input.market.localCurrencyCode === input.billingCurrencyCode) return null;
  return (
    `Target market ${input.market.regionName} (${input.market.localCurrencyCode}) differs from research customer ` +
    `billing currency (${input.billingCurrencyCode}). Monetary metrics (Average CPC and Top-of-Page Bids) ` +
    `are returned in ${input.billingCurrencyCode}; display conversion applies through the SEO currency engine.`
  );
}

/** Pure, network-free preview of the display currency policy (no FX access:
 *  the note describes cached-rate behavior without claiming availability).
 *  `KeywordPlannerCurrencyPreview` is defined in selective-enrichment-types. */
export function buildPlannerCurrencyPreview(input: {
  billingCurrencyCode: string | null;
  market: KeywordPlannerTargetMarket | null;
  mode?: CurrencyDisplayMode;
  customDisplayCurrency?: string | null;
}): KeywordPlannerCurrencyPreview | null {
  if (!input.billingCurrencyCode || !input.market) return null;
  const mode = input.mode ?? DEFAULT_CURRENCY_DISPLAY_MODE;
  const marketCurrencyCode = input.market.localCurrencyCode;
  const resolution = resolveTargetDisplayCurrency({
    sourceCurrency: input.billingCurrencyCode,
    marketCurrency: marketCurrencyCode,
    mode,
    customDisplayCurrency: input.customDisplayCurrency,
  });
  const displayCurrencyCode =
    resolution.status === "identity"
      ? input.billingCurrencyCode
      : (resolution.targetCurrency ?? input.billingCurrencyCode);
  const conversionNote = describePlannerConversionNote({
    billing: input.billingCurrencyCode,
    displayCurrencyCode,
    status: resolution.status,
    mode,
  });
  return {
    sourceCurrencyCode: input.billingCurrencyCode,
    marketCurrencyCode,
    displayCurrencyCode,
    conversionNote,
    mode,
    customDisplayCurrency: input.customDisplayCurrency ?? null,
  };
}

function describePlannerConversionNote(input: {
  billing: string;
  displayCurrencyCode: string;
  status: "identity" | "converted" | "unresolved";
  mode: CurrencyDisplayMode;
}): string {
  if (input.status === "identity") {
    return `Monetary metrics returned by Google Ads in ${input.billing}; displayed in ${input.displayCurrencyCode} (no conversion needed).`;
  }
  if (input.status === "converted") {
    return (
      `Monetary metrics returned by Google Ads in ${input.billing}; displayed in ${input.displayCurrencyCode} ` +
      `using a cached verified FX rate when it exists (originals retained permanently; zero extra Google Ads or FX requests).`
    );
  }
  if (input.mode === "original_provider") {
    return `Monetary metrics returned by Google Ads in ${input.billing}; displayed in ${input.billing} (original provider currency mode).`;
  }
  return `conversion unavailable — will retain ${input.billing}.`;
}

/** Fields of the request the planner can actually serve. */
export function plannerBoundFields(
  fields: SelectiveEnrichmentField[],
): SelectiveEnrichmentField[] {
  return fields.filter((field) =>
    GOOGLE_ADS_PLANNER_SUPPORTED_FIELDS.includes(field),
  );
}

export function buildPlannerTokenBindings(input: {
  organizationId: string;
  projectId: string;
  config: GoogleAdsKeywordPlannerConfig;
  /** Non-secret Cloud project context bound to the execution. */
  cloudProjectContext: string;
  keywords: string[];
  fields: SelectiveEnrichmentField[];
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  dateRange: KeywordPlannerYearMonthRange;
  maxOperations: number;
}): KeywordPlannerConfirmationBounds | null {
  const config = input.config;
  if (
    !config.customerId ||
    !config.grantAccountId ||
    !input.cloudProjectContext ||
    !config.billingCurrencyCode
  ) {
    return null;
  }
  return {
    organizationId: input.organizationId,
    projectId: input.projectId,
    customerId: config.customerId,
    loginCustomerId: config.loginCustomerId,
    grantAccountId: config.grantAccountId,
    cloudProjectContext: input.cloudProjectContext,
    billingCurrencyCode: config.billingCurrencyCode,
    keywords: input.keywords,
    fields: [...input.fields],
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    network: input.network,
    yearMonthRange: input.dateRange,
    maxOperations: input.maxOperations,
  };
}

export function buildPlannerAssessment(input: {
  blockedReason: string | null;
  eligibleKeywordCount: number;
  estimatedUnits: number;
  accountHash: string | null;
  spend: KeywordPlannerSpendSummary | null;
  unsupportedFields: SelectiveEnrichmentField[];
  enabled: boolean;
  configured: boolean;
  locationCode: number;
  languageCode: string;
  billingCurrencyCode: string | null;
  marketCurrencyMismatchWarning: string | null;
  currencyPreview?: KeywordPlannerCurrencyPreview | null;
  dateRangeKey: string | null;
}): ProviderEnrichmentAssessment {
  return {
    provider:
      GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID as SelectiveEnrichmentProvider,
    label: GOOGLE_ADS_PLANNER_LABEL,
    configured: input.configured,
    enabled: input.enabled,
    eligible: !input.blockedReason && input.eligibleKeywordCount > 0,
    blockedReason: input.blockedReason,
    accountHash: input.accountHash ?? "unconfigured",
    supportedFields: [...GOOGLE_ADS_PLANNER_SUPPORTED_FIELDS],
    unsupportedFields: [...input.unsupportedFields],
    eligibleKeywordCount: input.eligibleKeywordCount,
    estimatedUnits: input.estimatedUnits,
    budgetPool: GOOGLE_ADS_PLANNER_BUDGET_POOL,
    remainingDailyBudget: input.accountHash
      ? (input.spend?.dailyRemaining ?? null)
      : 0,
    remainingMonthlyBudget: input.accountHash
      ? (input.spend?.monthlyRemaining ?? null)
      : 0,
    remainingProviderPool: null,
    egyptArabicWarning: plannerEgyptArabicWarning(
      input.locationCode,
      input.languageCode,
    ),
    unitLabel: GOOGLE_ADS_PLANNER_UNIT_LABEL,
    billingCurrencyCode: input.billingCurrencyCode,
    marketCurrencyMismatchWarning: input.marketCurrencyMismatchWarning,
    network: GOOGLE_ADS_PLANNER_DEFAULT_NETWORK,
    dateRangeKey: input.dateRangeKey,
    currencyPreview: input.currencyPreview ?? null,
  };
}

/** Rows whose missing/stale fields are actually served by the planner. */
export function plannerNeedsFromRow(
  row: PreviewKeywordEnrichmentRow,
  fields: SelectiveEnrichmentField[],
): boolean {
  return GOOGLE_ADS_PLANNER_SUPPORTED_FIELDS.some(
    (field) =>
      fields.includes(field) &&
      (row.fieldStatus[field] === "missing" ||
        row.fieldStatus[field] === "stale"),
  );
}
