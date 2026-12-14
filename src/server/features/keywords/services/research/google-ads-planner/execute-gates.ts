import { AppError } from "@/server/lib/errors";
import {
  computeLatestCompleteMonthsRange,
  resolveTargetGeoAndLanguage,
  type KeywordPlannerTargetMarket,
} from "@/server/lib/google-ads-keyword-planner/historical-metrics";
import type { GoogleAdsKeywordPlannerConfig } from "@/server/lib/google-ads-keyword-planner/config";
import type {
  KeywordPlannerNetwork,
  KeywordPlannerYearMonthRange,
} from "@/server/lib/google-ads-keyword-planner/types";
import { resolveEffectiveKeywordPlannerConfig } from "@/server/features/settings/services/GoogleAdsKeywordPlannerConfigStore";
import {
  GOOGLE_ADS_PLANNER_DEFAULT_NETWORK,
  firstPlannerConfigBlocker,
} from "./planner-shared";
import type { SelectiveEnrichmentDeps } from "../selective-enrichment-types";
import type { SelectiveEnrichmentField } from "../selective-enrichment-store";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";

/**
 * Pre-dispatch gate for the shared planner execution: re-resolves the shared
 * organization configuration and re-validates every blocker; anything unclear
 * fails closed with an AppError BEFORE any token, reservation or HTTP call.
 */

export type PlannerExecutionGate = {
  config: GoogleAdsKeywordPlannerConfig;
  /** Customer-level budget + rate-limit quota key (customer id only). */
  accountHash: string;
  /** Auth-context attribution (recorded on ledgers; never a quota key). */
  authContextHash: string;
  /** Non-secret Cloud project context for the independent cloud ledger. */
  cloudProjectContext: string;
  customerId: string;
  loginCustomerId: string | null;
  grantAccountId: string;
  grantUserId: string;
  billingCurrencyCode: string;
  market: KeywordPlannerTargetMarket;
  boundFields: SelectiveEnrichmentField[];
  dateRange: KeywordPlannerYearMonthRange;
  network: KeywordPlannerNetwork;
  chunks: string[][];
};

function chunkKeywords(keywords: string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let index = 0; index < keywords.length; index += size) {
    chunks.push(keywords.slice(index, index + size));
  }
  return chunks;
}

export async function resolvePlannerExecutionGate(input: {
  organizationId: string;
  projectId: string;
  locationCode: number;
  languageCode: string;
  keywords: string[];
  fields: SelectiveEnrichmentField[];
  deps?: SelectiveEnrichmentDeps;
}): Promise<PlannerExecutionGate> {
  const now = input.deps?.googleAdsKeywordPlannerNow ?? new Date();
  const keywords = [
    ...new Set(input.keywords.map(normalizeSerperQuery).filter(Boolean)),
  ].slice(0, 500);
  if (keywords.length === 0) {
    throw new AppError(
      "VALIDATION_ERROR",
      "At least one eligible keyword is required for Keyword Planner enrichment.",
    );
  }
  const boundFields = input.fields.filter(
    (field) => field === "searchVolume" || field === "cpc",
  );
  if (boundFields.length === 0) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Google Ads Keyword Planner only supports searchVolume and cpc.",
    );
  }

  const resolved = await resolveEffectiveKeywordPlannerConfig({
    organizationId: input.organizationId,
  });
  const config = resolved.config;
  const market = resolveTargetGeoAndLanguage(
    input.locationCode,
    input.languageCode,
  );
  const blocker = firstPlannerConfigBlocker({
    envEnabled: resolved.envEnabled,
    config,
    market,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
  });
  if (
    blocker ||
    !resolved.accountHash ||
    !resolved.authContextHash ||
    !resolved.cloudProjectContext
  ) {
    throw new AppError(
      "FORBIDDEN",
      `Google Ads Keyword Planner is not available: ${blocker ?? "shared research account identity could not be resolved"}`,
    );
  }
  if (
    !config.customerId ||
    !config.grantAccountId ||
    !config.billingCurrencyCode ||
    !config.grantUserId
  ) {
    throw new AppError(
      "FORBIDDEN",
      "Google Ads Keyword Planner is not fully configured in SEO Provider Settings.",
    );
  }

  const dateRange = computeLatestCompleteMonthsRange(now, 12);
  const network: KeywordPlannerNetwork = GOOGLE_ADS_PLANNER_DEFAULT_NETWORK;
  const chunks = chunkKeywords(
    keywords,
    Math.max(1, config.maxKeywordsPerBatch),
  );
  if (chunks.length === 0 || chunks.length > config.maxRequestsPerAction) {
    throw new AppError(
      "VALIDATION_ERROR",
      `Keyword Planner batch requires ${chunks.length} request(s) which exceeds max requests per action (${config.maxRequestsPerAction}); re-run preview with fewer keywords.`,
    );
  }
  if (!market) {
    // Unreachable: the blocker above already refuses unsupported markets.
    throw new AppError(
      "FORBIDDEN",
      "Unsupported target market for Keyword Planner.",
    );
  }
  return {
    config,
    accountHash: resolved.accountHash,
    authContextHash: resolved.authContextHash,
    cloudProjectContext: resolved.cloudProjectContext,
    customerId: config.customerId,
    loginCustomerId: config.loginCustomerId,
    grantAccountId: config.grantAccountId,
    grantUserId: config.grantUserId,
    billingCurrencyCode: config.billingCurrencyCode,
    market,
    boundFields,
    dateRange,
    network,
    chunks,
  };
}
