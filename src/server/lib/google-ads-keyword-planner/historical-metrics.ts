import { z } from "zod";
import {
  KeywordPlannerValidationError,
  normalizeSubmittedKeyword,
  type KeywordPlannerNetwork,
  type KeywordPlannerYearMonth,
  type KeywordPlannerYearMonthRange,
} from "./types";
import { KEYWORD_PLANNER_MONTH_NAME_BY_NUMBER } from "./wire-schema";
import { listSupportedMarketEntries } from "@/server/lib/seo-currency/market-currency-registry";

export {
  KEYWORD_PLANNER_MONTH_BY_NAME,
  KEYWORD_PLANNER_MONTH_NAME_BY_NUMBER,
  historicalMetricsResponseEnvelopeSchema,
  historicalMetricsResultRowSchema,
  keywordPlannerReadInt64,
  readHistoricalMetricsRow,
} from "./wire-schema";
export {
  normalizeHistoricalMetricsResponse,
  type KeywordPlannerNormalizationContext,
} from "./normalize";

function previousMonth({
  year,
  month,
}: KeywordPlannerYearMonth): KeywordPlannerYearMonth {
  return month === 1
    ? { year: year - 1, month: 12 }
    : { year, month: month - 1 };
}

function subtractMonths(
  { year, month }: KeywordPlannerYearMonth,
  count: number,
): KeywordPlannerYearMonth {
  let out = { year, month };
  for (let i = 0; i < count; i++) out = previousMonth(out);
  return out;
}

/**
 * Latest `months` COMPLETE calendar months, strictly excluding the current
 * (incomplete) month, computed in UTC. Example: on 2026-11-29 with 12 months
 * the range is 2025-11 .. 2026-10; on 2026-01-15 it rolls over to
 * 2025-01 .. 2025-12. `months` defaults to 12 and is capped at 48.
 */
export function computeLatestCompleteMonthsRange(
  now?: Date,
  months?: number,
): KeywordPlannerYearMonthRange {
  const monthCount = Math.min(48, Math.max(1, Math.round(months ?? 12)));
  const reference = now ?? new Date();
  const current: KeywordPlannerYearMonth = {
    year: reference.getUTCFullYear(),
    month: reference.getUTCMonth() + 1,
  };
  const end = previousMonth(current);
  return { start: subtractMonths(end, monthCount - 1), end };
}

/**
 * OpenSEO market map (Google Ads geoTargetConstant ids) with each target
 * market's local currency for mismatch warnings. DERIVED from the
 * independent market/currency registry so every registry market (Germany,
 * Kuwait, Qatar, …) resolves cleanly. Unknown location codes stay absent
 * and callers MUST fail closed — never guess US/English.
 */
export const KEYWORD_PLANNER_MARKETS: Readonly<
  Record<
    number,
    {
      regionName: string;
      localCurrencyCode: string;
      geoTargetResourceName: string;
    }
  >
> = Object.fromEntries(
  listSupportedMarketEntries().map((entry) => [
    entry.locationCode,
    {
      regionName: entry.regionName,
      localCurrencyCode: entry.defaultCurrency,
      geoTargetResourceName: entry.geoTargetResourceName,
    },
  ]),
);

const LANGUAGE_RESOURCE_BY_CODE: Readonly<Record<string, string>> = {
  ar: "languageConstants/1019",
  en: "languageConstants/1000",
  de: "languageConstants/1001",
};

export type KeywordPlannerTargetMarket = {
  locationCode: number;
  languageCode: string;
  regionName: string;
  geoTargetResourceName: string;
  languageResourceName: string;
  localCurrencyCode: string;
};

/** Fails closed (null) for unsupported/unknown markets. */
export function resolveTargetGeoAndLanguage(
  locationCode: number,
  languageCode: string,
): KeywordPlannerTargetMarket | null {
  const market = KEYWORD_PLANNER_MARKETS[locationCode];
  const languageResource = LANGUAGE_RESOURCE_BY_CODE[languageCode];
  if (!market || !languageResource) return null;
  return {
    locationCode,
    languageCode,
    regionName: market.regionName,
    geoTargetResourceName: market.geoTargetResourceName,
    languageResourceName: languageResource,
    localCurrencyCode: market.localCurrencyCode,
  };
}

function isValidYearMonth(ym: KeywordPlannerYearMonth): boolean {
  return (
    Number.isInteger(ym.year) &&
    ym.year >= 1000 &&
    ym.year <= 9999 &&
    Number.isInteger(ym.month) &&
    ym.month >= 1 &&
    ym.month <= 12
  );
}

function compareYearMonths(
  a: KeywordPlannerYearMonth,
  b: KeywordPlannerYearMonth,
): number {
  return a.year === b.year ? a.month - b.month : a.year - b.year;
}

export function validateYearMonthRange(
  range: KeywordPlannerYearMonthRange,
): void {
  if (!isValidYearMonth(range.start) || !isValidYearMonth(range.end)) {
    throw new KeywordPlannerValidationError(
      "Invalid year/month range for planner query.",
    );
  }
  if (compareYearMonths(range.start, range.end) > 0) {
    throw new KeywordPlannerValidationError(
      "yearMonthRange start must not be after end.",
    );
  }
}

/** Exact v26 `generateKeywordHistoricalMetrics` request body. This endpoint
 *  has no paging fields, so none can be set here. */
export type GenerateKeywordHistoricalMetricsWireBody = {
  keywords: string[];
  geoTargetConstants: string[];
  language: string;
  keywordPlanNetwork: KeywordPlannerNetwork;
  historicalMetricsOptions: {
    includeAverageCpc: true;
    yearMonthRange: {
      start: { year: number; month: string };
      end: { year: number; month: string };
    };
  };
};

const keywordsInputSchema = z
  .array(z.string().min(1).max(200))
  .min(1)
  .max(1000);

function monthName(month: number): string {
  const name = KEYWORD_PLANNER_MONTH_NAME_BY_NUMBER[month];
  if (!name)
    throw new KeywordPlannerValidationError("Invalid month for planner query.");
  return name;
}

export function buildGenerateHistoricalMetricsBody(input: {
  keywords: string[];
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  dateRange: KeywordPlannerYearMonthRange;
}): GenerateKeywordHistoricalMetricsWireBody {
  const parsed = keywordsInputSchema.safeParse(input.keywords);
  if (!parsed.success) {
    throw new KeywordPlannerValidationError(
      "Exactly 1..1000 non-empty keywords (length <= 200) are required.",
    );
  }
  validateYearMonthRange(input.dateRange);
  const market = resolveTargetGeoAndLanguage(
    input.locationCode,
    input.languageCode,
  );
  if (!market) {
    throw new KeywordPlannerValidationError(
      `Unsupported planner market location ${input.locationCode}/${input.languageCode}; refusing to guess.`,
    );
  }
  // Whitespace normalization only: Arabic spelling differences survive, and
  // deduplication is keyed on the normalized form while the exact submitted
  // spelling is what goes on the wire (first occurrence wins).
  const wireKeywords: string[] = [];
  const seenKeys = new Set<string>();
  for (const keyword of parsed.data) {
    const normalized = normalizeSubmittedKeyword(keyword);
    if (normalized === "" || seenKeys.has(normalized)) continue;
    seenKeys.add(normalized);
    wireKeywords.push(keyword.trim().replace(/\s+/g, " "));
  }
  if (wireKeywords.length === 0) {
    throw new KeywordPlannerValidationError(
      "No usable keywords after normalization.",
    );
  }
  return {
    keywords: wireKeywords,
    geoTargetConstants: [market.geoTargetResourceName],
    language: market.languageResourceName,
    keywordPlanNetwork: input.network,
    historicalMetricsOptions: {
      includeAverageCpc: true,
      yearMonthRange: {
        start: {
          year: input.dateRange.start.year,
          month: monthName(input.dateRange.start.month),
        },
        end: {
          year: input.dateRange.end.year,
          month: monthName(input.dateRange.end.month),
        },
      },
    },
  };
}
