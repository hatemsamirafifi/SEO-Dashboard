import {
  getCachedKeywordPlannerObservation,
  buildKeywordPlannerDateRangeKey,
} from "@/server/lib/google-ads-keyword-planner/cache";
import {
  computeLatestCompleteMonthsRange,
  resolveTargetGeoAndLanguage,
} from "@/server/lib/google-ads-keyword-planner/historical-metrics";
import { getKeywordPlannerSpendSummary } from "@/server/lib/google-ads-keyword-planner/quota-repository";
import { type KeywordPlannerConfirmationBounds } from "@/server/lib/google-ads-keyword-planner/confirmation";
import { resolveEffectiveKeywordPlannerConfig } from "@/server/features/settings/services/GoogleAdsKeywordPlannerConfigStore";
import { normalizeSubmittedKeyword } from "@/server/lib/google-ads-keyword-planner/types";
import {
  GOOGLE_ADS_PLANNER_DEFAULT_NETWORK,
  buildPlannerAssessment,
  buildPlannerTokenBindings,
  firstPlannerConfigBlocker,
  plannerBoundFields,
  plannerCurrencyMismatchMessage,
  plannerNeedsFromRow,
  buildPlannerCurrencyPreview,
} from "./planner-shared";
import type {
  PreviewKeywordEnrichmentRow,
  ProviderEnrichmentAssessment,
  SelectiveEnrichmentDeps,
} from "../selective-enrichment-types";
import type { SelectiveEnrichmentField } from "../selective-enrichment-store";

/**
 * Organization-scoped preview assessment for the SHARED
 * `google_ads_keyword_planner` provider. It resolves ONLY the org-level SEO
 * Provider Settings configuration (never a project `google_ads_connections`
 * row), filters out keywords already covered by the independent R2 planner
 * cache, and derives the exact durable confirmation-token bindings.
 */

export type KeywordPlannerProviderAssessment = {
  assessment: ProviderEnrichmentAssessment;
  eligibleKeywords: string[];
  /** Exact bindings for the durable single-use confirmation token; null
   *  whenever the provider is not cleanly eligible. */
  tokenBindings: KeywordPlannerConfirmationBounds | null;
};

async function filterUncachedEligible(input: {
  organizationId: string;
  accountHash: string;
  billingCurrencyCode: string;
  locationCode: number;
  languageCode: string;
  network: typeof GOOGLE_ADS_PLANNER_DEFAULT_NETWORK;
  dateRangeKey: string;
  candidates: string[];
  now: Date;
}): Promise<string[]> {
  const results = await Promise.all(
    input.candidates.map(async (keyword) => {
      const cached = await getCachedKeywordPlannerObservation({
        organizationId: input.organizationId,
        accountHash: input.accountHash,
        submittedKeyword: keyword,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        network: input.network,
        dateRangeKey: input.dateRangeKey,
        currencyCode: input.billingCurrencyCode,
        now: input.now,
      });
      return cached === null ? keyword : null;
    }),
  );
  return results.filter((keyword): keyword is string => keyword !== null);
}

export async function assessGoogleAdsKeywordPlannerProvider(input: {
  organizationId: string;
  projectId: string;
  locationCode: number;
  languageCode: string;
  fields: SelectiveEnrichmentField[];
  eligibleRows: PreviewKeywordEnrichmentRow[];
  deps?: SelectiveEnrichmentDeps;
}): Promise<KeywordPlannerProviderAssessment> {
  const now = input.deps?.googleAdsKeywordPlannerNow ?? new Date();
  const unsupportedFields = input.fields.filter(
    (field) => !plannerBoundFields(input.fields).includes(field),
  );
  const candidateKeywords = input.eligibleRows
    .filter((row) => plannerNeedsFromRow(row, input.fields))
    .map((row) => row.keyword);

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
  const dateRange = computeLatestCompleteMonthsRange(now, 12);
  const dateRangeKey = buildKeywordPlannerDateRangeKey(dateRange);
  const mismatchWarning = blocker
    ? null
    : plannerCurrencyMismatchMessage({
        market,
        billingCurrencyCode: config.billingCurrencyCode,
      });
  const currencyPreview = blocker
    ? null
    : buildPlannerCurrencyPreview({
        billingCurrencyCode: config.billingCurrencyCode,
        market,
        mode: config.currencyMode,
        customDisplayCurrency: config.customDisplayCurrency,
      });

  if (
    blocker ||
    !resolved.accountHash ||
    !config.billingCurrencyCode ||
    candidateKeywords.length === 0
  ) {
    return {
      assessment: buildPlannerAssessment({
        blockedReason: blocker ?? null,
        eligibleKeywordCount: 0,
        estimatedUnits: 0,
        accountHash: resolved.accountHash,
        spend: null,
        unsupportedFields,
        enabled: config.enabled,
        configured: Boolean(
          config.customerId && config.grantAccountId && config.grantUserId,
        ),
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        billingCurrencyCode: config.billingCurrencyCode,
        marketCurrencyMismatchWarning: mismatchWarning,
        currencyPreview,
        dateRangeKey,
      }),
      eligibleKeywords: [],
      tokenBindings: null,
    };
  }

  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const keyword of candidateKeywords) {
    const normalized = normalizeSubmittedKeyword(keyword);
    if (normalized === "" || seen.has(normalized)) continue;
    seen.add(normalized);
    candidates.push(keyword.trim().replace(/\s+/g, " "));
  }

  const uncached = await filterUncachedEligible({
    organizationId: input.organizationId,
    accountHash: resolved.accountHash,
    billingCurrencyCode: config.billingCurrencyCode,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    network: GOOGLE_ADS_PLANNER_DEFAULT_NETWORK,
    dateRangeKey,
    candidates,
    now,
  });
  const eligibleKeywords = [...new Set(uncached)];
  const estimatedOperations =
    eligibleKeywords.length > 0
      ? Math.ceil(
          eligibleKeywords.length / Math.max(1, config.maxKeywordsPerBatch),
        )
      : 0;

  const spend = await getKeywordPlannerSpendSummary(resolved.accountHash, now, {
    dailyLimit: config.dailyOperationLimit,
    monthlyLimit: config.monthlyOperationLimit,
  });
  let budgetBlocker: string | null = null;
  if (estimatedOperations > config.maxRequestsPerAction) {
    budgetBlocker = `Requested batch (${estimatedOperations} API operation(s)) exceeds max requests per action (${config.maxRequestsPerAction}).`;
  } else if (
    spend.dailyRemaining !== null &&
    estimatedOperations > spend.dailyRemaining
  ) {
    budgetBlocker = `Requested batch (${estimatedOperations} API operation(s)) exceeds remaining shared daily Google Ads Keyword Planner operations (${spend.dailyRemaining}).`;
  } else if (
    spend.monthlyRemaining !== null &&
    estimatedOperations > spend.monthlyRemaining
  ) {
    budgetBlocker = `Requested batch (${estimatedOperations} API operation(s)) exceeds remaining shared monthly Google Ads Keyword Planner operations (${spend.monthlyRemaining}).`;
  }

  const eligible = !budgetBlocker && eligibleKeywords.length > 0;
  return {
    assessment: buildPlannerAssessment({
      blockedReason: budgetBlocker,
      eligibleKeywordCount: eligibleKeywords.length,
      estimatedUnits: estimatedOperations,
      accountHash: resolved.accountHash,
      spend,
      unsupportedFields,
      enabled: config.enabled,
      configured: true,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      billingCurrencyCode: config.billingCurrencyCode,
      marketCurrencyMismatchWarning: mismatchWarning,
      currencyPreview,
      dateRangeKey,
    }),
    eligibleKeywords,
    tokenBindings: !eligible
      ? null
      : buildPlannerTokenBindings({
          organizationId: input.organizationId,
          projectId: input.projectId,
          config,
          cloudProjectContext: resolved.cloudProjectContext ?? "",
          keywords: eligibleKeywords,
          fields: plannerBoundFields(input.fields),
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          network: GOOGLE_ADS_PLANNER_DEFAULT_NETWORK,
          dateRange,
          maxOperations: estimatedOperations,
        }),
  };
}
