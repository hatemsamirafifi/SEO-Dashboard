import { z } from "zod";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";

export type SelectiveEnrichmentProvider =
  | "mangools_kd"
  | "seranking_export"
  | "google_ads_keyword_planner";

export type SelectiveCachedMetricEntry = {
  keyword: string;
  searchVolume: number | null;
  cpc: number | null;
  keywordDifficulty: number | null;
  provider: SelectiveEnrichmentProvider;
  noProviderData: boolean;
  updatedAt: string;
};

const enrichedEntrySchema = z.object({
  keyword: z.string(),
  searchVolume: z.number().nullable(),
  cpc: z.number().nullable(),
  keywordDifficulty: z.number().nullable(),
  provider: z.enum([
    "mangools_kd",
    "seranking_export",
    "google_ads_keyword_planner",
  ]),
  noProviderData: z.boolean(),
  updatedAt: z.string(),
});

const enrichedMapSchema = z.record(z.string(), enrichedEntrySchema);

function enrichedCacheKey(input: {
  organizationId: string;
  projectId: string;
  locationCode: number;
  languageCode: string;
}): string {
  return `selective:enriched:org=${input.organizationId}:proj=${input.projectId}:loc=${input.locationCode}:lang=${input.languageCode.trim().toLowerCase()}`;
}

export async function loadSelectiveEnrichedMap(input: {
  organizationId: string;
  projectId: string;
  locationCode: number;
  languageCode: string;
}): Promise<Map<string, SelectiveCachedMetricEntry>> {
  const out = new Map<string, SelectiveCachedMetricEntry>();
  try {
    const { getCached } = await import("@/server/lib/r2-cache");
    const raw = await getCached(enrichedCacheKey(input));
    const parsed = enrichedMapSchema.safeParse(raw);
    if (parsed.success) {
      for (const [k, v] of Object.entries(parsed.data)) {
        out.set(k, v);
      }
    }
  } catch {
    // best effort when R2 unavailable
  }
  return out;
}

export async function saveSelectiveEnrichedEntries(
  scope: {
    organizationId: string;
    projectId: string;
    locationCode: number;
    languageCode: string;
  },
  entries: SelectiveCachedMetricEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  const existing = await loadSelectiveEnrichedMap(scope);
  for (const entry of entries) {
    const key = normalizeSerperQuery(entry.keyword).toLowerCase();
    if (!key) continue;
    existing.set(key, entry);
  }
  try {
    const { setCached } = await import("@/server/lib/r2-cache");
    await setCached(
      enrichedCacheKey(scope),
      Object.fromEntries(existing.entries()),
      30 * 86400,
    );
  } catch {
    // best effort
  }
}
