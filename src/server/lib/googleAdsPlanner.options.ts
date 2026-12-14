/**
 * Optional targeting window + network validators for Google Ads Keyword Planner
 * historical-metrics requests (Phase F/G).
 */

/** `KeywordPlanNetworkEnum.KeywordPlanNetwork` values the planner accepts. */
export type GoogleAdsKeywordPlanNetwork =
  | "GOOGLE_SEARCH"
  | "GOOGLE_SEARCH_AND_PARTNERS";

/** The `MonthOfYearEnum.MonthOfYear` values, indexed by calendar month (1-12). */
export const GOOGLE_ADS_MONTH_OF_YEAR = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
] as const;

export type GoogleAdsMonthOfYear = (typeof GOOGLE_ADS_MONTH_OF_YEAR)[number];

/** Maps a calendar month (1-12) to its `MonthOfYear` enum string; null when out of range. */
export function googleAdsMonthOfYear(
  month: number,
): GoogleAdsMonthOfYear | null {
  return Number.isInteger(month) && month >= 1 && month <= 12
    ? GOOGLE_ADS_MONTH_OF_YEAR[month - 1]
    : null;
}

export type GoogleAdsYearMonth = {
  year: number;
  month: number;
};

export type GoogleAdsYearMonthRange = {
  start: GoogleAdsYearMonth;
  end: GoogleAdsYearMonth;
};

export type GoogleAdsYearMonthRangeBody = {
  start: { year: number; month: GoogleAdsMonthOfYear };
  end: { year: number; month: GoogleAdsMonthOfYear };
};

/** Google Ads Keyword Planner keeps at most 48 months of monthly history. */
export const GOOGLE_ADS_MAX_MONTHLY_HISTORY_MONTHS = 48;

const MIN_WINDOW_YEAR = 2000;
const MAX_WINDOW_YEAR = 2100;

function fail(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

function monthIndexOf(entry: GoogleAdsYearMonth): number {
  return entry.year * 12 + entry.month;
}

function readEndpoint(
  raw: unknown,
): { ok: true; value: GoogleAdsYearMonth } | { ok: false; reason: string } {
  if (typeof raw !== "object" || raw === null) {
    return fail(
      "Google Ads yearMonthRange needs a start and an end { year, month }.",
    );
  }
  const year: unknown = Reflect.get(raw, "year");
  const month: unknown = Reflect.get(raw, "month");
  if (
    typeof year !== "number" ||
    !Number.isInteger(year) ||
    year < MIN_WINDOW_YEAR ||
    year > MAX_WINDOW_YEAR
  ) {
    return fail(
      `Google Ads yearMonthRange years must be whole numbers between ${MIN_WINDOW_YEAR} and ${MAX_WINDOW_YEAR}.`,
    );
  }
  if (
    typeof month !== "number" ||
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12
  ) {
    return fail(
      "Google Ads yearMonthRange months must be calendar months between 1 and 12.",
    );
  }
  return { ok: true, value: { year, month } };
}

/** Validates an optional `yearMonthRange` input into its serialized body form. */
export function validateYearMonthRange(
  value: unknown,
):
  | { ok: true; value: GoogleAdsYearMonthRangeBody }
  | { ok: false; reason: string } {
  if (typeof value !== "object" || value === null) {
    return fail(
      "Google Ads yearMonthRange needs a start and an end { year, month }.",
    );
  }
  const startRes = readEndpoint(Reflect.get(value, "start"));
  if (!startRes.ok) return startRes;
  const endRes = readEndpoint(Reflect.get(value, "end"));
  if (!endRes.ok) return endRes;

  const start = startRes.value;
  const end = endRes.value;
  if (monthIndexOf(start) > monthIndexOf(end)) {
    return fail(
      "Google Ads yearMonthRange start must not be after end (month window).",
    );
  }
  const span = monthIndexOf(end) - monthIndexOf(start) + 1;
  if (span > GOOGLE_ADS_MAX_MONTHLY_HISTORY_MONTHS) {
    return fail(
      `Google Ads monthly history windows are capped at ${GOOGLE_ADS_MAX_MONTHLY_HISTORY_MONTHS} months.`,
    );
  }
  const startMonth = googleAdsMonthOfYear(start.month);
  const endMonth = googleAdsMonthOfYear(end.month);
  if (!startMonth || !endMonth) {
    return fail(
      "Google Ads yearMonthRange months must be calendar months between 1 and 12.",
    );
  }
  return {
    ok: true,
    value: {
      start: { year: start.year, month: startMonth },
      end: { year: end.year, month: endMonth },
    },
  };
}

export function validateKeywordPlanNetwork(
  value: unknown,
):
  | { ok: true; value: GoogleAdsKeywordPlanNetwork | undefined }
  | { ok: false; reason: string } {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined };
  }
  if (value !== "GOOGLE_SEARCH" && value !== "GOOGLE_SEARCH_AND_PARTNERS") {
    return fail(
      "Google Ads keywordPlanNetwork must be GOOGLE_SEARCH or GOOGLE_SEARCH_AND_PARTNERS.",
    );
  }
  return { ok: true, value };
}
