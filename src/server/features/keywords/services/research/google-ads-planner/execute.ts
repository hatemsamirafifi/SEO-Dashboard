import { AppError } from "@/server/lib/errors";
import { KeywordPlannerClient } from "@/server/lib/google-ads-keyword-planner/client";
import { mintReadOnlyPlannerAccessToken } from "@/server/lib/google-ads-keyword-planner/auth";
import { saveKeywordPlannerObservations } from "@/server/lib/google-ads-keyword-planner/cache";
import { verifyAndConsumeKeywordPlannerConfirmationToken } from "@/server/lib/google-ads-keyword-planner/confirmation";
import {
  buildGenerateHistoricalMetricsBody,
  normalizeHistoricalMetricsResponse,
} from "@/server/lib/google-ads-keyword-planner/historical-metrics";
import {
  commitKeywordPlannerOperation,
  releaseKeywordPlannerOperation,
  reserveKeywordPlannerOperation,
  settleKeywordPlannerOperationPartial,
} from "@/server/lib/google-ads-keyword-planner/quota-repository";
import {
  KeywordPlannerError,
  KeywordPlannerQuotaError,
  normalizeSubmittedKeyword,
  type KeywordPlannerBillingOutcome,
  type KeywordPlannerKeywordObservation,
} from "@/server/lib/google-ads-keyword-planner/types";
import {
  GOOGLE_ADS_PLANNER_BUDGET_POOL,
  GOOGLE_ADS_PLANNER_UNIT_LABEL,
} from "./planner-shared";
import { resolvePlannerExecutionGate } from "./execute-gates";
import {
  buildPlannerExecutionItems,
  buildPlannerFailureResult,
  failureItem,
  formatPlannerFailureMessage,
  plannerWarnings,
} from "./execute-items";
import type {
  SelectiveEnrichmentDeps,
  SelectiveEnrichmentExecutionResult,
} from "../selective-enrichment-types";
import type { SelectiveEnrichmentField } from "../selective-enrichment-store";

export async function executeGoogleAdsKeywordPlannerBatch(
  input: {
    projectId: string;
    locationCode: number;
    languageCode: string;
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
      "Explicit user confirmation is required before consuming shared Google Ads Keyword Planner operations.",
    );
  }
  const token = input.confirmationToken.trim();
  if (token === "") {
    throw new AppError(
      "VALIDATION_ERROR",
      "Missing Google Ads Keyword Planner confirmation token; run preview and confirm explicitly.",
    );
  }
  const gate = await resolvePlannerExecutionGate({
    organizationId: context.organizationId,
    projectId: input.projectId,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    keywords: input.keywords,
    fields: input.fields,
    deps,
  });

  // Single-use durable token consume FIRST: replays and tampering never
  // reserve an operation or touch the network.
  await verifyAndConsumeKeywordPlannerConfirmationToken({
    token,
    bounds: {
      organizationId: context.organizationId,
      projectId: input.projectId,
      customerId: gate.customerId,
      loginCustomerId: gate.loginCustomerId,
      grantAccountId: gate.grantAccountId,
      cloudProjectContext: gate.cloudProjectContext,
      billingCurrencyCode: gate.billingCurrencyCode,
      keywords: gate.chunks.flat(),
      fields: gate.boundFields,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      network: gate.network,
      yearMonthRange: gate.dateRange,
      maxOperations: gate.chunks.length,
    },
  });

  let reservation;
  try {
    reservation = await reserveKeywordPlannerOperation({
      accountHash: gate.accountHash,
      organizationId: context.organizationId,
      projectId: input.projectId,
      operationType: "keyword_metrics_batch",
      operations: gate.chunks.length,
      keywordCount: gate.chunks.flat().length,
      dailyLimit: gate.config.dailyOperationLimit,
      monthlyLimit: gate.config.monthlyOperationLimit,
      rateLimitSpacingMs: gate.config.rateLimitSpacingMs,
      authContextHash: gate.authContextHash,
      cloudProjectContext: gate.cloudProjectContext,
      now: deps?.googleAdsKeywordPlannerNow ?? new Date(),
    });
  } catch (error: unknown) {
    if (error instanceof KeywordPlannerQuotaError) {
      throw new AppError("FORBIDDEN", error.message);
    }
    throw error;
  }

  const now = deps?.googleAdsKeywordPlannerNow ?? new Date();
  const releaseSafely = async (summary: string): Promise<void> => {
    await releaseKeywordPlannerOperation({
      accountHash: gate.accountHash,
      reservationId: reservation.reservationId,
      cloudProjectContext: gate.cloudProjectContext,
      now,
      summary,
    }).catch(() => undefined);
  };

  let accessToken: string;
  try {
    const minted = await mintReadOnlyPlannerAccessToken({
      userId: gate.grantUserId,
      grantAccountId: gate.grantAccountId,
      tokenProvider: deps?.googleAdsKeywordPlannerTokenProvider,
    });
    accessToken = minted.accessToken;
  } catch (error: unknown) {
    // Proven pre-dispatch failure: nothing reached Google, release cleanly.
    await releaseSafely("Released (access token could not be minted)");
    const message =
      error instanceof Error ? error.message : "Access token minting failed";
    const items = dedupeKeywords(input.keywords).map((keyword) =>
      failureItem({
        keyword,
        uncertain: false,
        message: `${message} (reservation released; zero auto-retries)`,
      }),
    );
    return buildPlannerFailureResult({
      chunks: gate.chunks.length,
      creditsCommitted: 0,
      uncertainCount: 0,
      items,
      warnings: plannerWarnings(
        input.locationCode,
        input.languageCode,
        gate.market,
        gate.billingCurrencyCode,
      ),
      billingCurrencyCode: gate.billingCurrencyCode,
    });
  }

  const client =
    deps?.googleAdsKeywordPlannerClient ??
    new KeywordPlannerClient({ fetchFn: fetch.bind(globalThis) });
  const observations = new Map<string, KeywordPlannerKeywordObservation>();
  const totalChunks = gate.chunks.length;
  let processedChunks = 0; // 2xx answered + normalized + cached
  let currentChunkAnswered = false; // a 2xx payload came back for the chunk being processed
  /** Chunk whose processing (dispatch/normalize/save) raised the error. */
  let failingChunkKeywords: string[] = [];

  let result: SelectiveEnrichmentExecutionResult;
  try {
    for (const chunk of gate.chunks) {
      currentChunkAnswered = false;
      failingChunkKeywords = chunk;
      const body = buildGenerateHistoricalMetricsBody({
        keywords: chunk,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        network: gate.network,
        dateRange: gate.dateRange,
      });
      const upstream = await client.generateKeywordHistoricalMetrics({
        customerId: gate.customerId,
        loginCustomerId: gate.loginCustomerId,
        accessToken,
        body,
        signal: undefined,
      });
      currentChunkAnswered = true;
      const normalized = await normalizeHistoricalMetricsResponse(
        upstream.rawJson,
        {
          submittedKeywords: chunk,
          accountHash: gate.accountHash,
          network: gate.network,
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          dateRange: gate.dateRange,
          currencyCode: gate.billingCurrencyCode,
          marketCurrencyCode: gate.market.localCurrencyCode,
          providerTimestamp: upstream.providerTimestamp,
          fetchedAt: now.toISOString(),
        },
      );
      await saveKeywordPlannerObservations({
        organizationId: context.organizationId,
        accountHash: gate.accountHash,
        result: normalized,
        ttlSeconds: gate.config.cacheTtlSeconds,
        now,
      });
      for (const observation of normalized.keywords) {
        const key = normalizeSubmittedKeyword(observation.submittedKeyword);
        if (!observations.has(key)) observations.set(key, observation);
      }
      // Counted ONLY after the chunk is fully processed (2xx answered,
      // normalized and cached) so a normalize/persist failure can never
      // double-count this chunk against the reserved operation budget.
      processedChunks += 1;
    }
    await commitKeywordPlannerOperation({
      accountHash: gate.accountHash,
      reservationId: reservation.reservationId,
      cloudProjectContext: gate.cloudProjectContext,
      now,
      summary: `Committed ${totalChunks} Keyword Planner operation(s) for ${observations.size} keyword concept(s)`,
    });
    const built = buildPlannerExecutionItems({
      keywords: dedupeKeywords(input.keywords),
      observations,
      uncertainKeywords: new Set<string>(),
      plainMessage: "",
    });
    result = {
      provider: "google_ads_keyword_planner",
      budgetPool: GOOGLE_ADS_PLANNER_BUDGET_POOL,
      creditsReserved: totalChunks,
      creditsCommitted: totalChunks,
      succeededCount: built.succeededCount,
      noDataCount: built.noDataCount,
      failedCount: 0,
      uncertainCount: 0,
      items: built.items,
      warnings: plannerWarnings(
        input.locationCode,
        input.languageCode,
        gate.market,
        gate.billingCurrencyCode,
      ),
      unitLabel: GOOGLE_ADS_PLANNER_UNIT_LABEL,
      billingCurrencyCode: gate.billingCurrencyCode,
    };
  } catch (error: unknown) {
    // Evidence-based classification of the FAILING chunk only.
    let outcome: KeywordPlannerBillingOutcome;
    let message: string;
    if (currentChunkAnswered) {
      // Google answered (2xx), then local normalize/persist failed: the
      // upstream operation was certainly dispatched and consumed.
      outcome = "consumed";
      message =
        error instanceof Error
          ? error.message
          : "Keyword Planner dispatch failed";
    } else if (error instanceof KeywordPlannerError) {
      // Raised by the dispatch seam itself: its billingOutcome was classified
      // from real upstream evidence (pre-dispatch guard → released,
      // GoogleAdsFailure/request-id → consumed, otherwise uncertain).
      outcome = error.billingOutcome;
      message = error.message;
    } else {
      // Unclassified crash mid-execution: worst-case conservative hold.
      outcome = "uncertain";
      message =
        error instanceof Error
          ? error.message
          : "Keyword Planner dispatch failed";
    }
    const committedOps = processedChunks + (outcome === "consumed" ? 1 : 0);
    const uncertainOps = outcome === "uncertain" ? 1 : 0;

    const settlementSummary =
      outcome === "uncertain"
        ? `Uncertain (${committedOps}/${totalChunks} chunk(s) committed before the ambiguous failure; worst-case held)`
        : outcome === "consumed"
          ? `Committed ${committedOps}/${totalChunks} chunk(s) (GoogleAdsFailure proven the dispatch was consumed)`
          : `Released ${totalChunks - committedOps}/${totalChunks} chunk(s) (proven un-dispatched)`;
    await settleKeywordPlannerOperationPartial({
      accountHash: gate.accountHash,
      reservationId: reservation.reservationId,
      cloudProjectContext: gate.cloudProjectContext,
      operationsCommitted: committedOps,
      operationsUncertain: uncertainOps,
      now,
      summary: settlementSummary,
    }).catch(() => undefined);

    const uncertainKeywords =
      outcome === "uncertain"
        ? new Set(
            failingChunkKeywords.map((keyword) =>
              normalizeSubmittedKeyword(keyword),
            ),
          )
        : new Set<string>();
    const settlementNote =
      outcome === "uncertain"
        ? formatPlannerFailureMessage(
            message,
            "ledger marked uncertain; worst-case operations held",
          )
        : outcome === "consumed"
          ? formatPlannerFailureMessage(
              message,
              "operation committed to the ledgers",
            )
          : formatPlannerFailureMessage(
              message,
              "reservation released for un-dispatched chunks",
            );
    const built = buildPlannerExecutionItems({
      keywords: dedupeKeywords(input.keywords),
      observations,
      uncertainKeywords,
      plainMessage: settlementNote,
    });
    result = buildPlannerFailureResult({
      chunks: totalChunks,
      creditsCommitted: committedOps,
      uncertainCount: built.uncertainCount,
      items: built.items,
      warnings: plannerWarnings(
        input.locationCode,
        input.languageCode,
        gate.market,
        gate.billingCurrencyCode,
      ),
      billingCurrencyCode: gate.billingCurrencyCode,
    });
    return result;
  }
  return result;
}

function dedupeKeywords(keywords: string[]): string[] {
  return [
    ...new Set(
      keywords
        .map((keyword) => keyword.trim().replace(/\s+/g, " "))
        .filter(Boolean),
    ),
  ];
}
