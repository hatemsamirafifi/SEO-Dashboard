import { useMemo } from "react";
import { sortBy } from "remeda";
import {
  hasKeywordMarketMetrics,
  parseTerms,
} from "@/client/features/keywords/utils";
import { normalizeArabicKeyword } from "@/shared/keyword-relevance";
import { matchesGoldenOpportunitiesPreset } from "@/shared/kgr";
import type { KeywordResearchRow } from "@/types/keywords";
import {
  parseIntentFilter,
  type KeywordFilterValues,
} from "@/client/features/keywords/keywordResearchTypes";
import type { SortDir, SortField } from "@/client/features/keywords/components";

/** Currency of a row's primary CPC value (display currency wins). */
function rowCpcCurrency(row: KeywordResearchRow): string | null {
  const display = row.displayCurrencyCode;
  if (typeof display === "string" && display.length > 0) return display;
  const legacy = row.cpcCurrencyCode;
  return typeof legacy === "string" && legacy.length > 0 ? legacy : null;
}

/**
 * Dominant display currency across the dataset (rows whose CPC carries no
 * currency are legacy values and never vote). Ties resolve alphabetically so
 * the choice is deterministic regardless of row order.
 */
export function derivePrimaryCpcCurrency(
  rows: KeywordResearchRow[],
): string | null {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const code = rowCpcCurrency(row);
    if (code === null) continue;
    counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [code, count] of counts) {
    if (
      count > bestCount ||
      (count === bestCount && best !== null && code < best)
    ) {
      best = code;
      bestCount = count;
    }
  }
  return best;
}

/** CPCs in different currencies must never be mixed into one comparison. */
function isCpcComparable(
  row: KeywordResearchRow,
  primaryCurrency: string | null,
): boolean {
  if (primaryCurrency === null) return true;
  const code = rowCpcCurrency(row);
  return code === null || code === primaryCurrency;
}

const UNVERIFIED_KGR_STATUSES = new Set([
  "MISSING_ALLINTITLE_COUNT",
  "INVALID_COUNT",
  "UNVERIFIED_COUNT",
  "QUERY_MISMATCH",
  "MARKET_MISMATCH",
  "STALE",
  "PROVIDER_DISABLED",
  "AUTH_REQUIRED",
  "BUDGET_EXHAUSTED",
  "BILLING_UNCERTAIN",
  "RATE_LIMITED",
  "PROVIDER_ERROR",
]);

function matchesKgrBand(
  kgr: KeywordResearchRow["kgr"] | undefined,
  kgrBand: string,
): boolean {
  if (kgrBand === "") return true;
  const status = kgr?.status ?? "NOT_CHECKED";
  const classification = kgr?.classification ?? null;
  if (kgrBand === "golden") return classification === "GOLDEN";
  if (kgrBand === "moderate") return classification === "MODERATE";
  if (kgrBand === "high") return classification === "HIGH_COMPETITION";
  if (kgrBand === "checked") {
    return kgr?.kgr != null && Number.isFinite(kgr.kgr);
  }
  if (kgrBand === "unchecked") return status === "NOT_CHECKED";
  if (kgrBand === "outside_range") {
    return status === "OUTSIDE_TRADITIONAL_RANGE";
  }
  if (kgrBand === "unverified") return UNVERIFIED_KGR_STATUSES.has(status);
  return true;
}

function matchesKgrFilters(
  row: KeywordResearchRow,
  filters: KeywordFilterValues,
): boolean {
  if (!matchesKgrBand(row.kgr, filters.kgrBand.trim())) return false;
  const minText = filters.minKgr.trim();
  const maxText = filters.maxKgr.trim();
  if (minText !== "" || maxText !== "") {
    const kgrValue = row.kgr?.kgr;
    if (kgrValue == null || !Number.isFinite(kgrValue)) return false;
    if (minText !== "" && kgrValue < Number(minText)) return false;
    if (maxText !== "" && kgrValue > Number(maxText)) return false;
  }
  if (
    filters.goldenPreset === "true" &&
    !matchesGoldenOpportunitiesPreset(row)
  ) {
    return false;
  }
  return true;
}

export function applyKeywordFiltersAndSort(params: {
  rows: KeywordResearchRow[];
  filters: KeywordFilterValues;
  sortField: SortField;
  sortDir: SortDir;
  preferMarketMetrics?: boolean;
  measuredOnly?: boolean;
  /** Optional explicit primary display currency (falls back to dataset mode). */
  displayCurrency?: string | null;
  getNativeKdScore?: (keyword: string) => number | null;
}): KeywordResearchRow[] {
  const includeTerms = parseTerms(params.filters.include).map(
    normalizeArabicKeyword,
  );
  const excludeTerms = parseTerms(params.filters.exclude).map(
    normalizeArabicKeyword,
  );
  const selectedIntents = parseIntentFilter(params.filters.intents);
  // CPC ranges are only meaningful for comparable currencies: rows in an
  // incompatible currency are excluded instead of being compared against the
  // wrong unit. Currency-less (legacy) rows keep working exactly as before.
  const cpcRangeCurrency =
    params.displayCurrency ?? derivePrimaryCpcCurrency(params.rows);
  const cpcRangeActive =
    params.filters.minCpc.trim() !== "" || params.filters.maxCpc.trim() !== "";

  const filtered = params.rows.filter((row) => {
    if (params.measuredOnly && !hasKeywordMarketMetrics(row)) return false;
    const haystack = normalizeArabicKeyword(row.keyword);
    if (
      includeTerms.length > 0 &&
      !includeTerms.every((term) => haystack.includes(term))
    ) {
      return false;
    }
    if (excludeTerms.some((term) => haystack.includes(term))) {
      return false;
    }

    if (
      selectedIntents.length > 0 &&
      !selectedIntents.includes(row.intent ?? "unknown")
    ) {
      return false;
    }

    // Never treat null (missing/unavailable metric) as 0 when filtering by range
    if (params.filters.minVol.trim() !== "") {
      if (
        row.searchVolume == null ||
        row.searchVolume < Number(params.filters.minVol)
      )
        return false;
    }
    if (params.filters.maxVol.trim() !== "") {
      if (
        row.searchVolume == null ||
        row.searchVolume > Number(params.filters.maxVol)
      )
        return false;
    }
    if (cpcRangeActive) {
      // Rows in an incompatible currency are excluded outright rather than
      // silently compared against the wrong unit.
      if (!isCpcComparable(row, cpcRangeCurrency)) return false;
      if (params.filters.minCpc.trim() !== "") {
        if (row.cpc == null || row.cpc < Number(params.filters.minCpc))
          return false;
      }
      if (params.filters.maxCpc.trim() !== "") {
        if (row.cpc == null || row.cpc > Number(params.filters.maxCpc))
          return false;
      }
    }
    if (params.filters.minKd.trim() !== "") {
      if (
        row.keywordDifficulty == null ||
        row.keywordDifficulty < Number(params.filters.minKd)
      )
        return false;
    }
    if (params.filters.maxKd.trim() !== "") {
      if (
        row.keywordDifficulty == null ||
        row.keywordDifficulty > Number(params.filters.maxKd)
      )
        return false;
    }
    return matchesKgrFilters(row, params.filters);
  });

  if (params.sortField === "keyword") {
    return sortBy(filtered, [(row) => row.keyword, params.sortDir]);
  }
  if (params.sortField === "relevance") {
    return sortBy(
      filtered,
      // null/undefined relevance always sorts last in BOTH directions; the
      // `?? -1` fallback is inert because the flag rule already pinned
      // unavailable rows into their own group.
      [(row) => row.relevanceScore == null, "asc"],
      [(row) => row.relevanceScore ?? -1, params.sortDir],
      [(row) => row.keyword, "asc"],
    );
  }
  if (params.sortField === "kgr") {
    // Handle before preferMarketMetrics because row.kgr is an object, not a number.
    // Unrounded numeric KGR sorts ascending/descending; null/unavailable always last.
    return sortBy(
      filtered,
      [(row) => row.kgr?.kgr == null || !Number.isFinite(row.kgr.kgr), "asc"],
      [(row) => row.kgr?.kgr ?? -1, params.sortDir],
      [(row) => row.keyword, "asc"],
    );
  }
  if (params.sortField === "nativeKd") {
    const scoreFor = (row: KeywordResearchRow): number | null =>
      params.getNativeKdScore ? params.getNativeKdScore(row.keyword) : null;
    return sortBy(
      filtered,
      [(row) => scoreFor(row) == null, "asc"],
      [(row) => scoreFor(row) ?? -1, params.sortDir],
      [(row) => row.keyword, "asc"],
    );
  }
  if (params.preferMarketMetrics) {
    const field = params.sortField;
    return sortBy(
      filtered,
      [(row) => row[field] == null, "asc"],
      [(row) => row[field] ?? 0, params.sortDir],
      [(row) => hasKeywordMarketMetrics(row), "desc"],
      [(row) => row.relevanceScore ?? 0, "desc"],
    );
  }
  if (params.sortField === "searchVolume") {
    const hasRelevanceMetadata = filtered.some(
      (row) =>
        row.matchType !== undefined ||
        row.isWeaklyRelated !== undefined ||
        row.relevanceTier !== undefined,
    );
    if (hasRelevanceMetadata && params.sortDir === "desc") {
      return sortBy(
        filtered,
        [(row) => (row.matchType === "exact" ? 1 : 0), "desc"],
        [(row) => (row.isWeaklyRelated ? 1 : 0), "asc"],
        [
          (row) =>
            row.relevanceTier === "high"
              ? 3
              : row.relevanceTier === "medium"
                ? 2
                : 1,
          "desc",
        ],
        // Unavailable (null/undefined) volumes never sort before the numeric
        // 0 rows — the null-flag rule pins them last in both directions while
        // 0 is preserved; the `?? -1` fallback is inert within the group.
        [(row) => row.searchVolume == null, "asc"],
        [(row) => row.searchVolume ?? -1, "desc"],
        [(row) => row.keyword, "asc"],
      );
    }
    return sortBy(
      filtered,
      [(row) => row.searchVolume == null, "asc"],
      [(row) => row.searchVolume ?? -1, params.sortDir],
      [(row) => row.keyword, "asc"],
    );
  }
  if (params.sortField === "cpc") {
    // Currency-aware ordering: only rows in the primary display currency
    // compete by numeric CPC; incompatible (unconverted) currencies are
    // grouped deterministically AFTER them, and null CPC is always last.
    const primary =
      params.displayCurrency ?? derivePrimaryCpcCurrency(filtered);
    const comparable = (row: KeywordResearchRow): boolean =>
      row.cpc !== null && isCpcComparable(row, primary);
    return sortBy(
      filtered,
      [(row) => (row.cpc == null ? 2 : comparable(row) ? 0 : 1), "asc"],
      [(row) => (comparable(row) ? (row.cpc ?? -1) : 0), params.sortDir],
      [(row) => row.keyword, "asc"],
    );
  }
  if (params.sortField === "competition") {
    return sortBy(
      filtered,
      [(row) => row.competition == null, "asc"],
      [(row) => row.competition ?? -1, params.sortDir],
      [(row) => row.keyword, "asc"],
    );
  }

  return sortBy(
    filtered,
    [(row) => row.keywordDifficulty == null, "asc"],
    [(row) => row.keywordDifficulty ?? -1, params.sortDir],
    [(row) => row.keyword, "asc"],
  );
}

export function useKeywordFiltering(params: {
  rows: KeywordResearchRow[];
  filters: KeywordFilterValues;
  sortField: SortField;
  sortDir: SortDir;
  preferMarketMetrics?: boolean;
  measuredOnly?: boolean;
  displayCurrency?: string | null;
  getNativeKdScore?: (keyword: string) => number | null;
}) {
  const filteredRows = useMemo(
    () =>
      applyKeywordFiltersAndSort({
        rows: params.rows,
        filters: params.filters,
        sortField: params.sortField,
        sortDir: params.sortDir,
        preferMarketMetrics: params.preferMarketMetrics,
        measuredOnly: params.measuredOnly,
        displayCurrency: params.displayCurrency,
        getNativeKdScore: params.getNativeKdScore,
      }),
    [
      params.filters,
      params.rows,
      params.sortDir,
      params.sortField,
      params.preferMarketMetrics,
      params.measuredOnly,
      params.displayCurrency,
      params.getNativeKdScore,
    ],
  );

  const activeFilterCount = useMemo(
    () =>
      Object.values(params.filters).filter((value) => value.trim() !== "")
        .length + Number(Boolean(params.measuredOnly)),
    [params.filters, params.measuredOnly],
  );

  return {
    filteredRows,
    activeFilterCount,
  };
}
