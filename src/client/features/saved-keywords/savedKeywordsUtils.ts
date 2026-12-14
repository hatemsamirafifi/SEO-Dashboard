import type { CsvValue } from "@/client/lib/csv";
import type { SavedKeywordRow } from "@/types/keywords";
import type { GetSavedKeywordsInput } from "@/types/schemas/keywords";
import {
  VOLUME_PROVIDER_UNKNOWN,
  normalizeVolumeProviderSource,
} from "@/shared/kgr-volume-provenance";

export const SAVED_KEYWORD_PAGE_SIZES = [50, 100, 250] as const;
// Aligned 1-to-1 with the keyword-research KGR export contract: 6 legacy
// metric columns, the same 10 KGR provenance columns, then Tags / Fetched At.
export const SAVED_KEYWORD_EXPORT_HEADERS = [
  "Keyword",
  "Volume",
  "CPC",
  "Competition",
  "Score",
  "Intent",
  "KGR",
  "KGR Classification",
  "KGR Status",
  "Allintitle Count",
  "Count Provider",
  "Count Observed At",
  "Volume Provider",
  "Volume Observed At",
  "KGR Confidence",
  "KGR Outbound Query",
  "Tags",
  "Fetched At",
];

export function savedKeywordExportRow(row: SavedKeywordRow): CsvValue[] {
  const kgr = row.kgr ?? null;
  // Unrounded finite ratio only; an unavailable KGR stays "" (never 0) while
  // an explicit verified 0 (0 allintitle / positive volume) emits 0.
  const kgrValue = kgr?.kgr != null && Number.isFinite(kgr.kgr) ? kgr.kgr : "";
  const allintitleValue =
    kgr?.allintitleCount != null && Number.isFinite(kgr.allintitleCount)
      ? kgr.allintitleCount
      : "";
  // Truthful volume provenance: a storage location (`keyword_metrics`) is
  // never reported as an upstream provider — unverified volumes report
  // UNKNOWN, planner-backed volumes report google_ads_planner.
  const volumeProvider = savedRowVolumeProvider(
    row,
    kgr?.volumeProvenance?.source,
  );
  const volumeObservedAt =
    kgr?.volumeProvenance?.observedAt ??
    row.googleAdsPlanner?.fetchedAt ??
    row.fetchedAt ??
    "";
  return [
    row.keyword,
    row.searchVolume ?? "",
    row.cpc ?? "",
    row.competition ?? "",
    row.keywordDifficulty ?? "",
    row.intent ?? "",
    kgrValue,
    kgr?.classification ?? "",
    kgr?.status ?? "",
    allintitleValue,
    kgr?.countProvenance?.provider ?? "",
    kgr?.countProvenance?.observedAt ?? "",
    volumeProvider,
    volumeObservedAt,
    kgr?.confidence ?? "",
    kgr?.countProvenance?.outboundQuery ?? "",
    row.tags.map((tag) => tag.name).join(", "),
    row.fetchedAt ?? "",
  ];
}

export function toSavedKeywordSort(
  value: string | undefined,
): GetSavedKeywordsInput["sort"] {
  if (
    value === "keyword" ||
    value === "searchVolume" ||
    value === "cpc" ||
    value === "competition" ||
    value === "keywordDifficulty" ||
    value === "kgr" ||
    value === "fetchedAt"
  ) {
    return value;
  }
  return "createdAt";
}

export function formatSavedKeywordNumber(value: number | null | undefined) {
  if (value == null) return "-";
  return new Intl.NumberFormat().format(value);
}

/**
 * Truthful volume provenance for a saved row: a storage location
 * (`keyword_metrics`) is never reported as an upstream provider — rows with
 * a volume but unverified provenance report UNKNOWN, planner-backed rows
 * report google_ads_planner.
 */
function savedRowVolumeProvider(
  row: SavedKeywordRow,
  kgrSource: string | null | undefined,
): string {
  return (
    normalizeVolumeProviderSource(kgrSource ?? null, { hasVolume: true }) ??
    (row.googleAdsPlanner
      ? "google_ads_planner"
      : row.searchVolume != null || row.fetchedAt != null
        ? VOLUME_PROVIDER_UNKNOWN
        : "")
  );
}

export function formatSavedKeywordDate(value: string | null | undefined) {
  if (!value) return "-";
  return new Date(value).toLocaleDateString();
}
