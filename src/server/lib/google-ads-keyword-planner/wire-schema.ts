import { z } from "zod";
import type {
  KeywordPlannerKeywordMetrics,
  KeywordPlannerMonthlyVolume,
} from "./types";

/**
 * Wire-facing contract parsing for Google Ads API v26
 * `GenerateKeywordHistoricalMetricsResponse`. Google encodes int64 fields as
 * decimal strings; the reads below preserve numeric 0 and keep absent fields
 * as null — never coercing missing data to zero.
 */

/** Month-of-year number (1..12) to the v26 wire enum name. */
export const KEYWORD_PLANNER_MONTH_NAME_BY_NUMBER: Readonly<
  Record<number, string>
> = {
  1: "JANUARY",
  2: "FEBRUARY",
  3: "MARCH",
  4: "APRIL",
  5: "MAY",
  6: "JUNE",
  7: "JULY",
  8: "AUGUST",
  9: "SEPTEMBER",
  10: "OCTOBER",
  11: "NOVEMBER",
  12: "DECEMBER",
};

export const KEYWORD_PLANNER_MONTH_BY_NAME: Readonly<Record<string, number>> =
  Object.fromEntries(
    Object.entries(KEYWORD_PLANNER_MONTH_NAME_BY_NUMBER).map(
      ([number, name]) => [name, Number(number)],
    ),
  );

type Int64Read = { ok: true; value: number | null } | { ok: false };

/** Google encodes int64 as decimal strings; tolerate bare integers. */
export function keywordPlannerReadInt64(value: unknown): Int64Read {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === "number" && Number.isInteger(value))
    return { ok: true, value };
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed)
      ? { ok: true, value: parsed }
      : { ok: false };
  }
  return { ok: false };
}

export const historicalMetricsResponseEnvelopeSchema = z.object({
  results: z.array(z.record(z.string(), z.unknown())).optional(),
});
export const historicalMetricsResultRowSchema = z.object({
  text: z.string().min(1),
  closeVariants: z.array(z.string().min(1)).optional(),
  keywordMetrics: z.record(z.string(), z.unknown()).optional(),
});
const monthVolumeRowSchema = z.object({
  year: z.unknown(),
  month: z.string(),
  monthlySearches: z.unknown().optional(),
});

/** Competition is strictly ADVERTISING competition — never organic KD.
 *  UNSPECIFIED/UNKNOWN become null; anything else invalidates the row. */
function readCompetition(
  value: unknown,
): "LOW" | "MEDIUM" | "HIGH" | null | "invalid" {
  if (value === undefined || value === null) return null;
  if (value === "LOW" || value === "MEDIUM" || value === "HIGH") return value;
  if (value === "UNSPECIFIED" || value === "UNKNOWN") return null;
  return "invalid";
}

function readMonthlySearchVolumes(
  raw: unknown,
): KeywordPlannerMonthlyVolume[] | null {
  const volumeList: unknown = raw ?? [];
  if (!Array.isArray(volumeList)) return null;
  const volumes: KeywordPlannerMonthlyVolume[] = [];
  for (const entry of volumeList.slice(0, 60)) {
    const row = monthVolumeRowSchema.safeParse(entry);
    if (!row.success) return null;
    const year = keywordPlannerReadInt64(row.data.year);
    if (!year.ok || year.value === null) return null;
    const month = KEYWORD_PLANNER_MONTH_BY_NAME[row.data.month];
    if (!month) return null;
    const searches = keywordPlannerReadInt64(row.data.monthlySearches);
    if (!searches.ok) return null;
    // A genuine zero stays 0; an absent month bucket stays null.
    volumes.push({ year: year.value, month, searches: searches.value });
  }
  return volumes;
}

/** Returns null when the metric row violates the v26 contract (malformed rows
 *  are dropped by the caller and never silently turned into data). */
export function readHistoricalMetricsRow(
  raw: Record<string, unknown>,
): KeywordPlannerKeywordMetrics | null {
  const avg = keywordPlannerReadInt64(raw.avgMonthlySearches);
  const cpc = keywordPlannerReadInt64(raw.averageCpcMicros);
  const low = keywordPlannerReadInt64(raw.lowTopOfPageBidMicros);
  const high = keywordPlannerReadInt64(raw.highTopOfPageBidMicros);
  const index = keywordPlannerReadInt64(raw.competitionIndex);
  if (!avg.ok || !cpc.ok || !low.ok || !high.ok || !index.ok) return null;
  if (avg.value !== null && avg.value < 0) return null;
  if (cpc.value !== null && cpc.value < 0) return null;
  if (low.value !== null && low.value < 0) return null;
  if (high.value !== null && high.value < 0) return null;
  if (index.value !== null && (index.value < 0 || index.value > 100))
    return null;
  const competition = readCompetition(raw.competition);
  if (competition === "invalid") return null;
  const volumes = readMonthlySearchVolumes(raw.monthlySearchVolumes);
  if (volumes === null) return null;
  return {
    avgMonthlySearches: avg.value,
    averageCpcMicros: cpc.value,
    // Average CPC comes ONLY from averageCpcMicros — never from bid ranges.
    averageCpc: cpc.value === null ? null : cpc.value / 1_000_000,
    lowTopOfPageBidMicros: low.value,
    lowTopOfPageBid: low.value === null ? null : low.value / 1_000_000,
    highTopOfPageBidMicros: high.value,
    highTopOfPageBid: high.value === null ? null : high.value / 1_000_000,
    competition,
    competitionIndex: index.value,
    monthlySearchVolumes: volumes,
  };
}
