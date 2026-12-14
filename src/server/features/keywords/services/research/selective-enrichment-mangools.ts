import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import { AppError } from "@/server/lib/errors";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { MangoolsClient } from "@/server/lib/mangools/client";
import {
  acquireMangoolsD1BatchHold,
  buildAccountHashFromKey,
  buildMangoolsCacheKey,
  estimateMangoolsOperationBilling,
  getOrganizationMangoolsSpendAsync,
  hasMangoolsDurableDb,
  resolvePoolLimitsFromSettings,
  runBillableMangoolsLookup,
} from "@/server/lib/mangools/credits";
import {
  MangoolsAuthError,
  MangoolsQuotaError,
} from "@/server/lib/mangools/errors";
import { isMangoolsMarketSupported } from "@/shared/mangools-markets";
import {
  acquireSelectiveMangoolsBatchReservation,
  SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
  settleMangoolsBatchHoldUnits,
  verifyAndConsumeSelectiveConfirmationToken,
  type SelectiveEnrichmentField,
} from "./selective-enrichment-store";
import type {
  SelectiveEnrichmentDeps,
  SelectiveEnrichmentExecutionItem,
  SelectiveEnrichmentExecutionResult,
} from "./selective-enrichment-types";

async function runSingleMangoolsKdStep(input: {
  kw: string;
  organizationId: string;
  projectId: string;
  accountHash: string;
  locationCode: number;
  languageCode: string;
  client: MangoolsClient;
  creditSettings: Awaited<
    ReturnType<typeof resolveEffectiveMangoolsConfig>
  >["creditSettings"];
  batchHoldId: string;
  backedByD1: boolean;
}): Promise<{
  item: SelectiveEnrichmentExecutionItem;
  spent: number;
  uncertain: boolean;
  stopBatch: boolean;
  errorMessage?: string;
}> {
  const cacheKey = buildMangoolsCacheKey({
    keyword: input.kw,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    platform: "desktop",
    organizationId: input.organizationId,
    projectId: input.projectId,
    accountFingerprint: input.accountHash,
  });

  // Convert units the durable D1 reservation retains (committed actuals or
  // worst-case reserved on uncertainty) out of the batch's worst-case hold
  // so single-shot lookups running concurrently count every unit exactly once.
  // When D1 holds the batch reservation natively (`backedByD1`), the atomic
  // transfer happens inside `reserveMangoolsCredits()` under the D1 budget lock.
  const settleHold = async (heldUnits: number): Promise<void> => {
    if (heldUnits <= 0 || input.backedByD1) return;
    await settleMangoolsBatchHoldUnits({
      organizationId: input.organizationId,
      accountHash: input.accountHash,
      holdId: input.batchHoldId,
      units: heldUnits,
    });
  };

  try {
    const requestTimestamp = new Date().toISOString();
    const {
      result: captured,
      accounting,
      reconciliation,
    } = await runBillableMangoolsLookup({
      organizationId: input.organizationId,
      projectId: input.projectId,
      accountHash: input.accountHash,
      client: input.client,
      operationType: "serp_lookup",
      creditSettings: input.creditSettings,
      requestFingerprint: cacheKey,
      summary: `Selective batch KD "${input.kw}" (${input.locationCode}/${input.languageCode})`,
      excludeSelectiveBatchHoldId: input.batchHoldId,
      onFailure: async (_err, outcome) => {
        // Ambiguous failures keep the D1 reservation (uncertain/reserved
        // units) — settle them out of the hold. Deterministic failures
        // (quota/auth) release the reservation, so the hold keeps that
        // unit's budget instead.
        if (outcome.status === "uncertain") {
          await settleHold(outcome.reservedUnits);
        } else if (outcome.status === "reconciled") {
          await settleHold(outcome.actualUnits ?? 0);
        }
      },
      execute: async () => {
        if (typeof input.client.getSerpDifficultyWithEvidence === "function") {
          return input.client.getSerpDifficultyWithEvidence({
            keyword: input.kw,
            locationCode: input.locationCode,
            languageCode: input.languageCode,
            platform: "desktop",
          });
        }
        return {
          result: await input.client.getSerpDifficulty({
            keyword: input.kw,
            locationCode: input.locationCode,
            languageCode: input.languageCode,
            platform: "desktop",
          }),
          rawResponse: null,
        };
      },
    });

    const result = captured.result;
    const spent = accounting.actualUnits ?? accounting.expectedUnits ?? 0;
    await settleHold(reconciliation.actualUnits ?? accounting.reservedUnits);
    await MangoolsCacheService.saveKdResultWithEvidence({
      normalizedResult: result,
      rawResponse: captured.rawResponse,
      requestTimestamp,
      cacheTtlSeconds: input.creditSettings.cacheTtlSeconds,
      actualCreditsSpent: spent,
      organizationId: input.organizationId,
      projectId: input.projectId,
      accountFingerprint: input.accountHash,
    });

    const uncertain = reconciliation.status === "uncertain";
    return {
      spent,
      uncertain,
      stopBatch: false,
      item: {
        keyword: input.kw,
        status:
          result.keywordDifficulty !== null ? "available" : "no_provider_data",
        uncertain,
        searchVolume: null,
        cpc: null,
        keywordDifficulty: result.keywordDifficulty,
        provider: "mangools_kd",
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Lookup failed";
    const stopBatch =
      err instanceof MangoolsQuotaError || err instanceof MangoolsAuthError;
    return {
      spent: 0,
      uncertain: !stopBatch,
      stopBatch,
      errorMessage: msg,
      item: {
        keyword: input.kw,
        status: stopBatch ? "budget_blocked" : "failed",
        uncertain: !stopBatch,
        searchVolume: null,
        cpc: null,
        keywordDifficulty: null,
        provider: "mangools_kd",
        message: stopBatch ? msg : `${msg} (no automatic retry applied)`,
      },
    };
  }
}

export async function executeMangoolsKdBatch(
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
  const config = await resolveEffectiveMangoolsConfig({
    organizationId: context.organizationId,
    projectId: input.projectId,
  });
  if (
    !config.configured ||
    !config.apiKey ||
    !config.enabled ||
    !config.featureFlags.kdCalculation
  ) {
    throw new AppError(
      "FORBIDDEN",
      "Mangools on-demand KD is disabled or unconfigured.",
    );
  }
  if (!isMangoolsMarketSupported(input.locationCode, input.languageCode)) {
    throw new AppError("VALIDATION_ERROR", "Unsupported Mangools market.");
  }

  const accountHash = buildAccountHashFromKey(config.apiKey);
  const client =
    deps?.mangoolsClient ?? new MangoolsClient({ apiKey: config.apiKey });
  const limits = await client.verifyAuthAndGetLimits();
  const billing = estimateMangoolsOperationBilling({
    limits,
    operationType: "serp_lookup",
  });
  const batchWorstCaseUnits = input.keywords.length * billing.reservedUnits;
  // Re-assess the billing pool right before charging: the confirmation token
  // binds the welcome/daily pool the user confirmed, and execute must refuse
  // to fall back to the other pool if quota rolled over since preview.
  const liveChargeSource =
    billing.chargeSource === "welcome" ? "welcome" : "daily";

  await verifyAndConsumeSelectiveConfirmationToken({
    token: input.confirmationToken,
    organizationId: context.organizationId,
    projectId: input.projectId,
    accountHash,
    provider: "mangools_kd",
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
    fields: input.fields,
    keywords: input.keywords,
    liveCost: batchWorstCaseUnits,
    expectedChargeSource: liveChargeSource,
  });

  const useD1Hold = hasMangoolsDurableDb();
  let holdId: string;
  let releaseBatchHold: () => Promise<void>;

  if (useD1Hold) {
    // Authoritative D1 atomic check-and-hold inside the shared physical-account
    // budget lock: eliminates cross-storage R2/D1 race windows completely.
    const d1Hold = await acquireMangoolsD1BatchHold({
      organizationId: context.organizationId,
      projectId: input.projectId,
      accountHash,
      units: batchWorstCaseUnits,
      chargeSource: liveChargeSource,
      creditSettings: config.creditSettings,
      providerPoolRemaining:
        liveChargeSource === "welcome"
          ? limits.pools.serps.welcomeRemaining
          : limits.pools.serps.dailyRemaining,
    });
    holdId = d1Hold.holdId;
    releaseBatchHold = d1Hold.release;
  } else {
    const spend = await getOrganizationMangoolsSpendAsync(
      context.organizationId,
    );
    const limitsCfg = resolvePoolLimitsFromSettings(
      "serps",
      config.creditSettings,
    );

    const maxAllowedUnits = Math.max(
      0,
      Math.min(
        limitsCfg.poolDailyLimit -
          (spend.byPool.serps.dailySpent +
            spend.byPool.serps.dailyReserved +
            spend.byPool.serps.dailyUncertain),
        limitsCfg.globalDailyLimit -
          (spend.byCategory.lookup.dailySpent +
            spend.byCategory.lookup.dailyReserved +
            spend.byCategory.lookup.dailyUncertain),
        limitsCfg.poolMonthlyLimit -
          (spend.byPool.serps.monthlySpent +
            spend.byPool.serps.monthlyReserved +
            spend.byPool.serps.monthlyUncertain),
        limitsCfg.globalMonthlyLimit -
          (spend.byCategory.lookup.monthlySpent +
            spend.byCategory.lookup.monthlyReserved +
            spend.byCategory.lookup.monthlyUncertain),
        limits.pools.serps.remaining,
      ),
    );
    const r2Hold = await acquireSelectiveMangoolsBatchReservation(
      context.organizationId,
      accountHash,
      batchWorstCaseUnits,
      maxAllowedUnits,
    );
    holdId = r2Hold.holdId;
    releaseBatchHold = r2Hold.release;
  }

  const results: SelectiveEnrichmentExecutionItem[] = [];
  let creditsCommitted = 0;
  let succeededCount = 0;
  let failedCount = 0;
  let uncertainCount = 0;

  try {
    for (let idx = 0; idx < input.keywords.length; idx++) {
      const kw = input.keywords[idx];
      if (!kw) continue;
      const step = await runSingleMangoolsKdStep({
        kw,
        organizationId: context.organizationId,
        projectId: input.projectId,
        accountHash,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        client,
        creditSettings: config.creditSettings,
        batchHoldId: holdId,
        backedByD1: useD1Hold,
      });
      creditsCommitted += step.spent;
      if (step.uncertain) uncertainCount += 1;
      if (step.stopBatch) {
        failedCount += 1;
        results.push(step.item);
        for (const remKw of input.keywords.slice(idx + 1)) {
          failedCount += 1;
          results.push({
            keyword: remKw,
            status: "budget_blocked",
            uncertain: false,
            searchVolume: null,
            cpc: null,
            keywordDifficulty: null,
            provider: "mangools_kd",
            message: step.errorMessage,
          });
        }
        break;
      }
      if (step.item.status === "failed") failedCount += 1;
      else succeededCount += 1;
      results.push(step.item);
    }
  } finally {
    await releaseBatchHold();
  }

  return {
    provider: "mangools_kd",
    budgetPool: "mangools:serps",
    creditsReserved: batchWorstCaseUnits,
    creditsCommitted,
    succeededCount,
    noDataCount: results.filter((r) => r.status === "no_provider_data").length,
    failedCount,
    uncertainCount,
    items: results,
    warnings: [],
  };
}
