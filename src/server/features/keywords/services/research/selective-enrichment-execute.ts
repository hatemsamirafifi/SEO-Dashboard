import { resolveEffectiveSeRankingConfig } from "@/server/features/settings/services/SeRankingSettingsService";
import { AppError } from "@/server/lib/errors";
import {
  createSeRankingClient,
  estimateCreditCost,
  getApiKeyFingerprint,
  getExportKeywords,
  getMonthlyCreditCap,
  getRequestCreditCap,
  reserveSeRankingCredits,
} from "@/server/lib/seranking";
import { resolveSeRankingSource } from "@/server/lib/seranking/region-map";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";
import { executeGoogleAdsKeywordPlannerBatch } from "./google-ads-planner/execute";
import { executeMangoolsKdBatch } from "./selective-enrichment-mangools";
import { egyptArabicWarningForProvider } from "./selective-enrichment-providers";
import {
  canonicalEnrichKey,
  reserveSelectiveSeRankingUnits,
  saveSelectiveEnrichedEntries,
  SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
  verifyAndConsumeSelectiveConfirmationToken,
  type SelectiveCachedMetricEntry,
  type SelectiveEnrichmentField,
  type SelectiveEnrichmentProvider,
} from "./selective-enrichment-store";
import type {
  SelectiveEnrichmentDeps,
  SelectiveEnrichmentExecutionItem,
  SelectiveEnrichmentExecutionResult,
} from "./selective-enrichment-types";

export async function executeSelectiveMetricEnrichment(
  input: {
    projectId: string;
    locationCode: number;
    languageCode: string;
    provider: SelectiveEnrichmentProvider;
    fields: SelectiveEnrichmentField[];
    keywords: string[];
    confirmedByUser: boolean;
    confirmationToken: string;
  },
  context: { organizationId: string },
  deps?: SelectiveEnrichmentDeps,
): Promise<SelectiveEnrichmentExecutionResult> {
  if (!input.confirmedByUser) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Explicit user confirmation is required before executing paid batch enrichment.",
    );
  }

  const uniqueKeywords = [
    ...new Set(input.keywords.map(normalizeSerperQuery).filter(Boolean)),
  ].slice(0, 500);
  if (uniqueKeywords.length === 0) {
    throw new AppError(
      "VALIDATION_ERROR",
      "At least one eligible keyword is required for selective enrichment.",
    );
  }

  if (input.provider === "google_ads_keyword_planner") {
    return executeGoogleAdsKeywordPlannerBatch(
      { ...input, keywords: uniqueKeywords },
      context,
      deps,
    );
  }
  if (input.provider === "mangools_kd") {
    return executeMangoolsKdBatch(
      { ...input, keywords: uniqueKeywords },
      context,
      deps,
    );
  }
  return executeSeRankingExportBatch(
    { ...input, keywords: uniqueKeywords },
    context,
    deps,
  );
}

async function executeSeRankingExportBatch(
  input: {
    projectId: string;
    locationCode: number;
    languageCode: string;
    fields: SelectiveEnrichmentField[];
    keywords: string[];
    confirmationToken: string;
  },
  context: { organizationId: string },
  deps?: SelectiveEnrichmentDeps,
): Promise<SelectiveEnrichmentExecutionResult> {
  const config = await resolveEffectiveSeRankingConfig({
    organizationId: context.organizationId,
    projectId: input.projectId,
  });
  if (!config.configured || !config.apiKey || !config.enabled) {
    throw new AppError(
      "FORBIDDEN",
      "SE Ranking is disabled or unconfigured for this project.",
    );
  }

  const accountHash = await getApiKeyFingerprint(config.apiKey);
  const monthlyCap =
    deps?.customSeRankingMonthlyCap ?? (await getMonthlyCreditCap());
  const requestCap =
    deps?.customSeRankingRequestCap ?? (await getRequestCreditCap());
  const liveCost = estimateCreditCost("keyword_metrics", input.keywords.length);

  await verifyAndConsumeSelectiveConfirmationToken({
    token: input.confirmationToken,
    organizationId: context.organizationId,
    projectId: input.projectId,
    accountHash,
    provider: "seranking_export",
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
    fields: input.fields,
    keywords: input.keywords,
    liveCost,
  });

  const client =
    deps?.seRankingClient ??
    createSeRankingClient({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      maxRetries: 0,
    });
  const source = resolveSeRankingSource({ locationCode: input.locationCode });
  const ledgerReservation = await reserveSelectiveSeRankingUnits({
    organizationId: context.organizationId,
    accountHash,
    units: liveCost,
    monthlyCap,
    requestCap,
  });

  let reservation: Awaited<ReturnType<typeof reserveSeRankingCredits>>;
  try {
    reservation = await reserveSeRankingCredits({
      organizationId: context.organizationId,
      operation: "keyword_metrics",
      count: input.keywords.length,
      client,
      accountKey: accountHash,
      credentialFingerprint: accountHash,
      customRequestCap: requestCap,
      customMonthlyCap: monthlyCap,
    });
  } catch (err) {
    await ledgerReservation.release();
    throw err;
  }

  try {
    // Mark the hold as dispatched BEFORE the upstream export call: a crash
    // between dispatch and settlement must never release this budget.
    await reservation.markDispatched?.({ endpoint: "/v1/keywords/export" });
    const exported = await getExportKeywords(client, {
      keywords: input.keywords,
      source,
    });
    await reservation.commit(reservation.estimatedUnits);
    await ledgerReservation.commit(reservation.estimatedUnits);

    const byKey = new Map(
      exported.map((item) => [canonicalEnrichKey(item.keyword), item]),
    );
    const nowIso = new Date().toISOString();
    const cacheEntries: SelectiveCachedMetricEntry[] = [];
    const results: SelectiveEnrichmentExecutionItem[] = [];
    let succeededCount = 0;
    let noDataCount = 0;

    for (const kw of input.keywords) {
      const hit = byKey.get(canonicalEnrichKey(kw));
      if (!hit || hit.is_data_found === false) {
        noDataCount += 1;
        cacheEntries.push({
          keyword: kw,
          searchVolume: null,
          cpc: null,
          keywordDifficulty: null,
          provider: "seranking_export",
          noProviderData: true,
          updatedAt: nowIso,
        });
        results.push({
          keyword: kw,
          status: "no_provider_data",
          uncertain: false,
          searchVolume: null,
          cpc: null,
          keywordDifficulty: null,
          provider: "seranking_export",
        });
        continue;
      }

      const searchVolume = hit.volume ?? null;
      const cpc = hit.cpc ?? null;
      const keywordDifficulty = hit.difficulty ?? null;
      succeededCount += 1;
      cacheEntries.push({
        keyword: kw,
        searchVolume,
        cpc,
        keywordDifficulty,
        provider: "seranking_export",
        noProviderData: false,
        updatedAt: nowIso,
      });
      results.push({
        keyword: kw,
        status: "available",
        uncertain: false,
        searchVolume,
        cpc,
        keywordDifficulty,
        provider: "seranking_export",
      });
    }

    await saveSelectiveEnrichedEntries(
      {
        organizationId: context.organizationId,
        projectId: input.projectId,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
      },
      cacheEntries,
    );
    const warn = egyptArabicWarningForProvider(
      "seranking_export",
      input.locationCode,
      input.languageCode,
    );

    return {
      provider: "seranking_export",
      budgetPool: "seranking:research",
      creditsReserved: reservation.estimatedUnits,
      creditsCommitted: reservation.estimatedUnits,
      succeededCount,
      noDataCount,
      failedCount: 0,
      uncertainCount: 0,
      items: results,
      warnings: warn ? [warn] : [],
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "SE Ranking export failed";
    // Ambiguous dispatched failure: hold the reserved credits conservatively
    // as uncertain (never released back to the available budget).
    await (reservation.markUncertain
      ? reservation.markUncertain(msg)
      : reservation.commit(reservation.estimatedUnits));
    await ledgerReservation.markUncertain();
    return {
      provider: "seranking_export",
      budgetPool: "seranking:research",
      creditsReserved: reservation.estimatedUnits,
      creditsCommitted: reservation.estimatedUnits,
      succeededCount: 0,
      noDataCount: 0,
      failedCount: input.keywords.length,
      uncertainCount: input.keywords.length,
      items: input.keywords.map((kw) => ({
        keyword: kw,
        status: "failed",
        uncertain: true,
        searchVolume: null,
        cpc: null,
        keywordDifficulty: null,
        provider: "seranking_export",
        message: `${msg} (ledger marked uncertain; reserved credits held conservatively; zero auto-retries)`,
      })),
      warnings: [msg],
    };
  }
}
