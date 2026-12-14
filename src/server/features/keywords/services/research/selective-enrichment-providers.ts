import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import { resolveEffectiveSeRankingConfig } from "@/server/features/settings/services/SeRankingSettingsService";
import { getProviderCircuitView } from "@/server/features/serp/circuitBreaker";
import { MangoolsClient } from "@/server/lib/mangools/client";
import {
  buildAccountHashFromKey,
  estimateMangoolsOperationBilling,
  getOrganizationMangoolsSpendAsync,
  hasMangoolsDurableDb,
  resolvePoolLimitsFromSettings,
} from "@/server/lib/mangools/credits";
import {
  estimateCreditCost,
  getApiKeyFingerprint,
  getMonthlyCreditCap,
  getOrganizationSeRankingSpend,
  getRequestCreditCap,
} from "@/server/lib/seranking";
import { isMangoolsMarketSupported } from "@/shared/mangools-markets";
import {
  getPendingSelectiveMangoolsBatchUnits,
  getSelectiveSeRankingLedgerUsage,
  type SelectiveEnrichmentField,
  type SelectiveEnrichmentProvider,
} from "./selective-enrichment-store";
import type {
  PreviewKeywordEnrichmentRow,
  ProviderEnrichmentAssessment,
  SelectiveEnrichmentDeps,
} from "./selective-enrichment-types";

export function egyptArabicWarningForProvider(
  provider: SelectiveEnrichmentProvider,
  locationCode: number,
  languageCode: string,
): string | null {
  if (locationCode !== 2818 || languageCode.trim().toLowerCase() !== "ar") {
    return null;
  }
  if (provider === "seranking_export") {
    return "Egyptian Arabic exact-keyword coverage in SE Ranking is limited and prior checks returned no_coverage for many Arabic queries; uncached lookups may consume credits and still return no_provider_data.";
  }
  return "Mangools On-Demand KD covers Egyptian Arabic desktop SERPs, but Volume/CPC remain unsupported via SERP KD calls.";
}

function hasMissingForProvider(
  row: PreviewKeywordEnrichmentRow,
  fields: SelectiveEnrichmentField[],
  supportedFields: SelectiveEnrichmentField[],
): boolean {
  return fields.some(
    (f) =>
      supportedFields.includes(f) &&
      (row.fieldStatus[f] === "missing" || row.fieldStatus[f] === "stale"),
  );
}

export async function assessMangoolsProvider(input: {
  organizationId: string;
  projectId: string;
  locationCode: number;
  languageCode: string;
  fields: SelectiveEnrichmentField[];
  eligibleRows: PreviewKeywordEnrichmentRow[];
  deps?: SelectiveEnrichmentDeps;
}): Promise<{
  assessment: ProviderEnrichmentAssessment;
  eligibleKeywords: string[];
}> {
  const supported: SelectiveEnrichmentField[] = ["keywordDifficulty"];
  const unsupported = input.fields.filter((f) => !supported.includes(f));
  const eligibleKeywords = input.eligibleRows
    .filter((r) => hasMissingForProvider(r, input.fields, supported))
    .map((r) => r.keyword);

  const config = await resolveEffectiveMangoolsConfig({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const warn = egyptArabicWarningForProvider(
    "mangools_kd",
    input.locationCode,
    input.languageCode,
  );
  const accountHash = config.apiKey
    ? buildAccountHashFromKey(config.apiKey)
    : "unconfigured";

  if (
    !config.configured ||
    !config.apiKey ||
    !config.enabled ||
    !config.featureFlags.kdCalculation
  ) {
    const blocked =
      !config.configured || !config.apiKey
        ? "Mangools API key is not configured."
        : !config.enabled
          ? "Mangools provider is disabled in Settings."
          : "On-demand KD calculation is disabled in Mangools Settings.";
    return {
      eligibleKeywords,
      assessment: {
        provider: "mangools_kd",
        label: "Mangools SERP KD (On-Demand)",
        configured: Boolean(config.configured && config.apiKey),
        enabled: Boolean(config.enabled && config.featureFlags.kdCalculation),
        eligible: false,
        blockedReason: blocked,
        accountHash,
        supportedFields: supported,
        unsupportedFields: unsupported,
        eligibleKeywordCount: eligibleKeywords.length,
        estimatedUnits: eligibleKeywords.length,
        budgetPool: "mangools:serps",
        remainingDailyBudget: 0,
        remainingMonthlyBudget: 0,
        remainingProviderPool: null,
        egyptArabicWarning: warn,
      },
    };
  }

  if (!isMangoolsMarketSupported(input.locationCode, input.languageCode)) {
    return {
      eligibleKeywords: [],
      assessment: {
        provider: "mangools_kd",
        label: "Mangools SERP KD (On-Demand)",
        configured: true,
        enabled: true,
        eligible: false,
        blockedReason: `Mangools does not support market ${input.locationCode}/${input.languageCode}.`,
        accountHash,
        supportedFields: supported,
        unsupportedFields: unsupported,
        eligibleKeywordCount: 0,
        estimatedUnits: 0,
        budgetPool: "mangools:serps",
        remainingDailyBudget: null,
        remainingMonthlyBudget: null,
        remainingProviderPool: null,
        egyptArabicWarning: null,
      },
    };
  }

  const circuit = getProviderCircuitView({
    provider: "mangools",
    organizationId: input.organizationId,
    credentialFingerprint: accountHash,
  });
  const spend = await getOrganizationMangoolsSpendAsync(input.organizationId);
  const limitsCfg = resolvePoolLimitsFromSettings(
    "serps",
    config.creditSettings,
  );
  // When D1 is authoritative, active batch holds live in `mangools_quota_reservations`
  // and are already included in `spend.*Reserved`; only add R2 holds in non-D1 test mode.
  const pendingUnits = hasMangoolsDurableDb()
    ? 0
    : await getPendingSelectiveMangoolsBatchUnits(
        input.organizationId,
        accountHash,
      );
  const remDaily = Math.max(
    0,
    Math.min(
      limitsCfg.poolDailyLimit -
        (spend.byPool.serps.dailySpent +
          spend.byPool.serps.dailyReserved +
          spend.byPool.serps.dailyUncertain +
          pendingUnits),
      limitsCfg.globalDailyLimit -
        (spend.byCategory.lookup.dailySpent +
          spend.byCategory.lookup.dailyReserved +
          spend.byCategory.lookup.dailyUncertain +
          pendingUnits),
    ),
  );
  const remMonthly = Math.max(
    0,
    Math.min(
      limitsCfg.poolMonthlyLimit -
        (spend.byPool.serps.monthlySpent +
          spend.byPool.serps.monthlyReserved +
          spend.byPool.serps.monthlyUncertain +
          pendingUnits),
      limitsCfg.globalMonthlyLimit -
        (spend.byCategory.lookup.monthlySpent +
          spend.byCategory.lookup.monthlyReserved +
          spend.byCategory.lookup.monthlyUncertain +
          pendingUnits),
    ),
  );

  let perUnit = 1;
  let remainingProviderPool: number | null = null;
  let chargeSource: "welcome" | "daily" = "daily";
  let liveVerifyError: string | null = null;

  if (eligibleKeywords.length > 0 && circuit.state !== "open") {
    try {
      const client =
        input.deps?.mangoolsClient ??
        new MangoolsClient({ apiKey: config.apiKey });
      const limits = await client.verifyAuthAndGetLimits();
      remainingProviderPool = limits.pools.serps.remaining;
      const acct = estimateMangoolsOperationBilling({
        limits,
        operationType: "serp_lookup",
      });
      perUnit = acct.reservedUnits;
      chargeSource = acct.chargeSource === "welcome" ? "welcome" : "daily";
    } catch (err) {
      liveVerifyError =
        err instanceof Error
          ? err.message
          : "Mangools limits could not be verified.";
    }
  }

  const estimatedUnits = eligibleKeywords.length * perUnit;
  let blockedReason: string | null = null;
  if (circuit.state === "open") {
    blockedReason = `Mangools circuit breaker is open: ${circuit.reason ?? "reconciliation hold"}`;
  } else if (liveVerifyError) {
    blockedReason = liveVerifyError;
  } else if (estimatedUnits > remDaily) {
    blockedReason = `Requested batch (${estimatedUnits} lookup unit(s)) exceeds remaining Mangools daily budget (${remDaily}).`;
  } else if (estimatedUnits > remMonthly) {
    blockedReason = `Requested batch (${estimatedUnits} lookup unit(s)) exceeds remaining Mangools monthly budget (${remMonthly}).`;
  } else if (
    remainingProviderPool !== null &&
    estimatedUnits > remainingProviderPool
  ) {
    blockedReason = `Requested batch (${estimatedUnits} unit(s)) exceeds live Mangools pool remaining (${remainingProviderPool}).`;
  }

  return {
    eligibleKeywords,
    assessment: {
      provider: "mangools_kd",
      label: "Mangools SERP KD (On-Demand)",
      configured: true,
      enabled: true,
      eligible:
        !blockedReason &&
        input.fields.includes("keywordDifficulty") &&
        eligibleKeywords.length > 0,
      blockedReason,
      accountHash,
      supportedFields: supported,
      unsupportedFields: unsupported,
      eligibleKeywordCount: eligibleKeywords.length,
      estimatedUnits,
      budgetPool: "mangools:serps",
      remainingDailyBudget: remDaily,
      remainingMonthlyBudget: remMonthly,
      remainingProviderPool,
      chargeSource,
      egyptArabicWarning: warn,
    },
  };
}

export async function assessSeRankingProvider(input: {
  organizationId: string;
  projectId: string;
  locationCode: number;
  languageCode: string;
  fields: SelectiveEnrichmentField[];
  eligibleRows: PreviewKeywordEnrichmentRow[];
  deps?: SelectiveEnrichmentDeps;
}): Promise<{
  assessment: ProviderEnrichmentAssessment;
  eligibleKeywords: string[];
}> {
  const supported: SelectiveEnrichmentField[] = [
    "searchVolume",
    "cpc",
    "keywordDifficulty",
  ];
  const eligibleKeywords = input.eligibleRows
    .filter((r) => hasMissingForProvider(r, input.fields, supported))
    .map((r) => r.keyword);

  const config = await resolveEffectiveSeRankingConfig({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const estimatedUnits =
    eligibleKeywords.length > 0
      ? estimateCreditCost("keyword_metrics", eligibleKeywords.length)
      : 0;
  const warn = egyptArabicWarningForProvider(
    "seranking_export",
    input.locationCode,
    input.languageCode,
  );

  const accountHash = config.apiKey
    ? await getApiKeyFingerprint(config.apiKey)
    : "unconfigured";

  if (!config.configured || !config.apiKey || !config.enabled) {
    return {
      eligibleKeywords,
      assessment: {
        provider: "seranking_export",
        label: "SE Ranking Keyword Export (Vol / CPC / KD)",
        configured: Boolean(config.configured && config.apiKey),
        enabled: Boolean(config.enabled),
        eligible: false,
        blockedReason:
          !config.configured || !config.apiKey
            ? "SE Ranking API key is not configured."
            : "SE Ranking is currently disabled in Settings.",
        accountHash,
        supportedFields: supported,
        unsupportedFields: [],
        eligibleKeywordCount: eligibleKeywords.length,
        estimatedUnits,
        budgetPool: "seranking:research",
        remainingDailyBudget: null,
        remainingMonthlyBudget: null,
        remainingProviderPool: null,
        chargeSource: "credits",
        egyptArabicWarning: warn,
      },
    };
  }

  const monthlyCap =
    input.deps?.customSeRankingMonthlyCap ?? (await getMonthlyCreditCap());
  const requestCap =
    input.deps?.customSeRankingRequestCap ?? (await getRequestCreditCap());
  const ledgerUsage = await getSelectiveSeRankingLedgerUsage(
    input.organizationId,
    accountHash,
  );
  const spent = Math.max(
    getOrganizationSeRankingSpend(input.organizationId),
    ledgerUsage.committedUnits,
  );
  const remMonthly = Math.max(0, monthlyCap - spent);

  let blockedReason: string | null = null;
  if (estimatedUnits > requestCap) {
    blockedReason = `SE Ranking export cost (${estimatedUnits} credits) exceeds per-request cap (${requestCap}).`;
  } else if (estimatedUnits > remMonthly) {
    blockedReason = `SE Ranking export cost (${estimatedUnits} credits) exceeds remaining monthly budget (${remMonthly}).`;
  }

  return {
    eligibleKeywords,
    assessment: {
      provider: "seranking_export",
      label: "SE Ranking Keyword Export (Vol / CPC / KD)",
      configured: true,
      enabled: true,
      eligible: !blockedReason && eligibleKeywords.length > 0,
      blockedReason,
      accountHash,
      supportedFields: supported,
      unsupportedFields: [],
      eligibleKeywordCount: eligibleKeywords.length,
      estimatedUnits,
      budgetPool: "seranking:research",
      remainingDailyBudget: null,
      remainingMonthlyBudget: remMonthly,
      remainingProviderPool: null,
      chargeSource: "credits",
      egyptArabicWarning: warn,
    },
  };
}
