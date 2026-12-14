import {
  formatKeywordPlannerDateRangeKey,
  KeywordPlannerValidationError,
  normalizeSubmittedKeyword,
  KEYWORD_PLANNER_EMPTY_METRICS,
  type KeywordPlannerGroupObservation,
  type KeywordPlannerHistoricalMetricsResult,
  type KeywordPlannerKeywordObservation,
  type KeywordPlannerNetwork,
  type KeywordPlannerYearMonthRange,
  keywordPlannerSha256Hex,
} from "./types";
import {
  historicalMetricsResponseEnvelopeSchema,
  historicalMetricsResultRowSchema,
  readHistoricalMetricsRow,
} from "./wire-schema";

export type KeywordPlannerNormalizationContext = {
  submittedKeywords: string[];
  accountHash: string;
  network: KeywordPlannerNetwork;
  locationCode: number;
  languageCode: string;
  dateRange: KeywordPlannerYearMonthRange;
  currencyCode: string;
  marketCurrencyCode: string | null;
  providerTimestamp?: string;
  fetchedAt?: string;
};

/** Deterministic id for one measured (canonical + close variants) concept:
 *  SHA-256 of the canonical concept + market + network + date range + the
 *  physical customer hash. Grouped close variants therefore share one id and
 *  can never be double-aggregated or shown as independent exact volumes. */
async function sharedMeasurementId(input: {
  canonicalKeyword: string;
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  dateRangeKey: string;
  accountHash: string;
}): Promise<string> {
  return keywordPlannerSha256Hex(
    `shared-measurement-v1:${input.canonicalKeyword}:${input.locationCode}/${input.languageCode}:${input.network}:${input.dateRangeKey}:${input.accountHash}`,
  );
}

/**
 * Normalizes a v26 `GenerateKeywordHistoricalMetricsResponse`. Every
 * submitted keyword gets exactly one observation (numeric `0` stays 0,
 * absent stays null); returned rows group by their sharedMeasurementId and
 * submissions Google did not return stay explicit no-data observations
 * (never dropped, never invented).
 */
export async function normalizeHistoricalMetricsResponse(
  rawJson: unknown,
  context: KeywordPlannerNormalizationContext,
): Promise<KeywordPlannerHistoricalMetricsResult> {
  const envelope = historicalMetricsResponseEnvelopeSchema.safeParse(rawJson);
  if (!envelope.success) {
    throw new KeywordPlannerValidationError(
      "Historical metrics response does not match the v26 contract.",
    );
  }
  const submittedByKey = new Map<string, string>();
  for (const submitted of context.submittedKeywords) {
    const key = normalizeSubmittedKeyword(submitted);
    if (!submittedByKey.has(key)) submittedByKey.set(key, submitted);
  }
  const seenCanonical = new Set<string>();
  const dateRangeKey = formatKeywordPlannerDateRangeKey(context.dateRange);
  const metrics = async (
    canonicalKeyword: string,
    raw: Record<string, unknown> | undefined,
  ) => ({
    id: await sharedMeasurementId({
      canonicalKeyword,
      locationCode: context.locationCode,
      languageCode: context.languageCode,
      network: context.network,
      dateRangeKey,
      accountHash: context.accountHash,
    }),
    row: raw === undefined ? null : readHistoricalMetricsRow(raw),
  });
  const keywords: KeywordPlannerKeywordObservation[] = [];
  for (const row of envelope.data.results ?? []) {
    const parsedRow = historicalMetricsResultRowSchema.safeParse(row);
    if (!parsedRow.success) continue; // malformed rows are dropped and counted as missing
    if (seenCanonical.has(parsedRow.data.text)) continue;
    seenCanonical.add(parsedRow.data.text);
    const measured = await metrics(
      parsedRow.data.text,
      parsedRow.data.keywordMetrics,
    );
    if (parsedRow.data.keywordMetrics !== undefined && measured.row === null)
      continue;
    keywords.push({
      submittedKeyword:
        submittedByKey.get(normalizeSubmittedKeyword(parsedRow.data.text)) ??
        parsedRow.data.text,
      canonicalKeyword: parsedRow.data.text,
      sharedMeasurementId: measured.id,
      closeVariants: [...(parsedRow.data.closeVariants ?? [])],
      wasReturnedByProvider: true,
      ...(measured.row ?? KEYWORD_PLANNER_EMPTY_METRICS),
    });
  }
  for (const [key, exact] of submittedByKey) {
    if (
      keywords.some(
        (k) => normalizeSubmittedKeyword(k.submittedKeyword) === key,
      )
    )
      continue;
    // A submitted keyword Google answered via a close-variant row measures the
    // SAME group as that canonical row — it joins it, never a second volume.
    const joined = keywords.find((k) =>
      [k.canonicalKeyword, ...k.closeVariants].some(
        (variant) => normalizeSubmittedKeyword(variant) === key,
      ),
    );
    if (joined) {
      keywords.push({
        ...joined,
        submittedKeyword: exact,
        sharedMeasurementId: joined.sharedMeasurementId,
        closeVariants: [],
        wasReturnedByProvider: true,
      });
      continue;
    }
    const id = await sharedMeasurementId({
      canonicalKeyword: exact,
      locationCode: context.locationCode,
      languageCode: context.languageCode,
      network: context.network,
      dateRangeKey,
      accountHash: context.accountHash,
    });
    keywords.push({
      submittedKeyword: exact,
      canonicalKeyword: exact,
      sharedMeasurementId: id,
      closeVariants: [],
      wasReturnedByProvider: false,
      ...KEYWORD_PLANNER_EMPTY_METRICS,
    });
  }
  return {
    keywords,
    groups: buildGroups(keywords),
    locationCode: context.locationCode,
    languageCode: context.languageCode,
    network: context.network,
    dateRange: context.dateRange,
    dateRangeKey,
    currencyCode: context.currencyCode,
    marketCurrencyMismatchWarning: isMarketCurrencyMismatch(context),
    providerTimestamp: context.providerTimestamp ?? new Date().toISOString(),
    fetchedAt: context.fetchedAt ?? new Date().toISOString(),
  };
}

function isMarketCurrencyMismatch(
  context: KeywordPlannerNormalizationContext,
): boolean {
  return (
    context.marketCurrencyCode !== null &&
    context.currencyCode.toUpperCase() !==
      context.marketCurrencyCode.toUpperCase()
  );
}

function buildGroups(
  keywords: KeywordPlannerKeywordObservation[],
): KeywordPlannerGroupObservation[] {
  const groupMap = new Map<string, KeywordPlannerGroupObservation>();
  for (const observation of keywords) {
    const existing = groupMap.get(observation.sharedMeasurementId);
    if (!existing) {
      groupMap.set(observation.sharedMeasurementId, {
        sharedMeasurementId: observation.sharedMeasurementId,
        canonicalKeyword: observation.canonicalKeyword,
        closeVariants: [...observation.closeVariants],
        submittedKeywords: [observation.submittedKeyword],
        metrics: {
          avgMonthlySearches: observation.avgMonthlySearches,
          averageCpcMicros: observation.averageCpcMicros,
          averageCpc: observation.averageCpc,
          lowTopOfPageBidMicros: observation.lowTopOfPageBidMicros,
          lowTopOfPageBid: observation.lowTopOfPageBid,
          highTopOfPageBidMicros: observation.highTopOfPageBidMicros,
          highTopOfPageBid: observation.highTopOfPageBid,
          competition: observation.competition,
          competitionIndex: observation.competitionIndex,
          monthlySearchVolumes: observation.monthlySearchVolumes,
        },
      });
      continue;
    }
    if (!existing.submittedKeywords.includes(observation.submittedKeyword)) {
      existing.submittedKeywords.push(observation.submittedKeyword);
    }
    for (const variant of observation.closeVariants) {
      if (!existing.closeVariants.includes(variant))
        existing.closeVariants.push(variant);
    }
  }
  return [...groupMap.values()];
}
