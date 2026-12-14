import type { SavedKeywordRow } from "@/types/keywords";
import { VOLUME_PROVIDER_UNKNOWN } from "@/shared/kgr-volume-provenance";
import {
  normalizeKeywordKey,
  resolveCachedVolumeProvidersForKeywords,
  toKgrVolumeFreshness,
  type CachedVolumeProvenance,
} from "@/server/lib/kgr/volume-provenance";

/**
 * Hydrates stored/R2-cached KGR values for saved rows at zero upstream credit
 * cost. Never mutates or blocks saved rows if the KGR observation store is
 * unavailable in an isolated test environment. Volume provenance is resolved
 * truthfully: a storage location (`keyword_metrics`) is never reported as an
 * upstream provider — rows with a volume but unverified provenance report
 * `UNKNOWN` instead.
 */
export async function annotateSavedRowsWithKgr(
  projectId: string,
  rows: SavedKeywordRow[],
  context?: { organizationId?: string | null },
): Promise<SavedKeywordRow[]> {
  if (rows.length === 0) return rows;

  const byMarket = new Map<string, SavedKeywordRow[]>();
  for (const row of rows) {
    const marketKey = `${row.locationCode}:${row.languageCode}`;
    const list = byMarket.get(marketKey) ?? [];
    list.push(row);
    byMarket.set(marketKey, list);
  }

  for (const [marketKey, marketRows] of byMarket) {
    const [locationText, languageCode] = marketKey.split(":");
    const locationCode = Number(locationText);
    if (!Number.isInteger(locationCode)) continue;
    try {
      const { hydrateCachedKgrForRows } = await import("./kgr");
      let provenanceByKey = new Map<string, CachedVolumeProvenance>();
      try {
        provenanceByKey = await resolveCachedVolumeProvidersForKeywords({
          organizationId: context?.organizationId ?? null,
          projectId,
          locationCode,
          languageCode,
          keywords: marketRows.map((row) => row.keyword),
          fallbackMetrics: marketRows.map((row) => ({
            keyword: row.keyword,
            searchVolume: row.searchVolume ?? null,
            fetchedAt: row.fetchedAt ?? null,
          })),
        });
      } catch {
        // Best-effort provenance: unverified rows report UNKNOWN downstream.
      }
      const kgrMap = await hydrateCachedKgrForRows({
        projectId,
        locationCode,
        languageCode,
        rows: marketRows.map((row) => {
          const provenance =
            provenanceByKey.get(normalizeKeywordKey(row.keyword)) ?? null;
          const hasVolumeEvidence =
            row.searchVolume != null || row.fetchedAt != null;
          return {
            keyword: row.keyword,
            searchVolume: row.searchVolume,
            volumeSource: row.googleAdsPlanner
              ? "google_ads_planner"
              : (provenance?.source ??
                (hasVolumeEvidence ? VOLUME_PROVIDER_UNKNOWN : null)),
            volumeObservedAt:
              row.googleAdsPlanner?.fetchedAt ??
              provenance?.observedAt ??
              row.fetchedAt ??
              null,
            volumeFreshness:
              row.googleAdsPlanner || !provenance
                ? undefined
                : toKgrVolumeFreshness(provenance.freshness),
          };
        }),
      });
      for (const row of marketRows) {
        const kgr = kgrMap.get(row.keyword);
        if (kgr) {
          row.kgr = kgr;
        }
      }
    } catch {
      continue;
    }
  }
  return rows;
}

export function sortSavedRowsByKgr(
  rows: SavedKeywordRow[],
  order: "asc" | "desc",
): SavedKeywordRow[] {
  const dir = order === "asc" ? 1 : -1;
  return rows.toSorted((a, b) => {
    const ka = a.kgr?.kgr ?? null;
    const kb = b.kgr?.kgr ?? null;
    const aValid = typeof ka === "number" && Number.isFinite(ka);
    const bValid = typeof kb === "number" && Number.isFinite(kb);
    if (!aValid && !bValid) return a.keyword.localeCompare(b.keyword);
    if (!aValid) return 1;
    if (!bValid) return -1;
    if (ka !== kb) return (ka - kb) * dir;
    return a.keyword.localeCompare(b.keyword);
  });
}
