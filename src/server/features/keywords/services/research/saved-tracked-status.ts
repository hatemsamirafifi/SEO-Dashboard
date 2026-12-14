import { SavedKeywordStatusRepository } from "@/server/features/keywords/repositories/SavedKeywordStatusRepository";
import { RankTrackingRepository } from "@/server/features/rank-tracking/repositories/RankTrackingRepository";
import { normalizeKeyword } from "./helpers";

export type TrackedDevice = "desktop" | "mobile";

export type SavedKeywordMatch = {
  id: string;
  keyword: string;
};

export type KeywordSavedStatus = {
  isSaved: boolean;
  /** Number of saved rows matching the normalized keyword in this project
   *  market (>1 only for legacy case-variant duplicates). */
  duplicateCount: number;
  matches: SavedKeywordMatch[];
};

export type KeywordTrackedStatus = {
  isTracked: boolean;
  /** Union of device scopes covered by tracking configs that watch this exact
   *  keyword in the requested market. */
  devices: TrackedDevice[];
  configIds: string[];
};

export type ActiveRankTrackingConfigSummary = {
  configId: string;
  domain: string;
  devices: "both" | TrackedDevice;
  locationCode: number;
  languageCode: string;
  /** True when the config matches the requested (locationCode, languageCode). */
  matchesMarket: boolean;
};

export type KeywordSavedAndTrackedEntry = {
  /** First spelling supplied for this normalized keyword. */
  keyword: string;
  normalizedKeyword: string;
  saved: KeywordSavedStatus;
  tracked: KeywordTrackedStatus;
};

export type KeywordSavedAndTrackedStatusResult = {
  projectId: string;
  locationCode: number;
  languageCode: string;
  entries: KeywordSavedAndTrackedEntry[];
  activeConfigs: ActiveRankTrackingConfigSummary[];
};

/**
 * Read-only saved/tracked status check for the unified keyword research
 * table. Consumes 0 provider calls and performs 0 mutations — it reads ONLY
 * the project's `saved_keywords`, `rank_tracking_configs`, and
 * `rank_tracking_keywords` tables:
 *
 * - Saved detection matches `saveKeywords` normalization (`normalizeKeyword`:
 *   trim + lowercase) within the exact (projectId, locationCode,
 *   languageCode) market, and reports case-variant duplicate rows.
 * - Tracked detection is scope-aware across the project's ACTIVE configs
 *   matching (locationCode, languageCode), distinguishing desktop, mobile,
 *   or both device coverage, and also exposes every active config so the UI
 *   can offer a config picker (multiple) or a "create a config" hint (none).
 */
export async function getKeywordSavedAndTrackedStatus(input: {
  projectId: string;
  keywords: string[];
  locationCode: number;
  languageCode: string;
}): Promise<KeywordSavedAndTrackedStatusResult> {
  const languageCode = input.languageCode.trim().toLowerCase();

  // Dedupe by normalized keyword while keeping the first spelling supplied.
  const uniqueByNormalized = new Map<string, string>();
  for (const rawKeyword of input.keywords) {
    const normalized = normalizeKeyword(rawKeyword);
    if (!normalized || uniqueByNormalized.has(normalized)) continue;
    uniqueByNormalized.set(normalized, rawKeyword);
  }

  const [savedRows, configs] = await Promise.all([
    SavedKeywordStatusRepository.listSavedKeywordMatchesByNormalizedKeyword({
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode,
      normalizedKeywords: [...uniqueByNormalized.keys()],
    }),
    RankTrackingRepository.getConfigsForProject(input.projectId),
  ]);

  const savedByNormalized = new Map<string, KeywordSavedStatus>();
  for (const row of savedRows) {
    const normalized = normalizeKeyword(row.keyword);
    if (!normalized) continue;
    const previous = savedByNormalized.get(normalized);
    savedByNormalized.set(normalized, {
      isSaved: true,
      duplicateCount: (previous?.duplicateCount ?? 0) + 1,
      matches: [
        ...(previous?.matches ?? []),
        { id: row.id, keyword: row.keyword },
      ],
    });
  }

  const marketConfigs = configs.filter(
    (config) =>
      config.locationCode === input.locationCode &&
      config.languageCode.trim().toLowerCase() === languageCode,
  );

  const trackedByConfig = await Promise.all(
    marketConfigs.map(async (config) => ({
      configId: config.id,
      devices: config.devices,
      trackedKeywords: new Set(
        (await RankTrackingRepository.getKeywordsForConfig(config.id)).map(
          (tracked) => normalizeKeyword(tracked.keyword),
        ),
      ),
    })),
  );

  const activeConfigs: ActiveRankTrackingConfigSummary[] = configs.map(
    (config) => ({
      configId: config.id,
      domain: config.domain,
      devices: config.devices,
      locationCode: config.locationCode,
      languageCode: config.languageCode,
      matchesMarket: marketConfigs.some((market) => market.id === config.id),
    }),
  );

  const entries: KeywordSavedAndTrackedEntry[] = [];
  for (const [normalized, original] of uniqueByNormalized) {
    const saved = savedByNormalized.get(normalized);
    const devices = new Set<TrackedDevice>();
    const configIds: string[] = [];
    for (const perConfig of trackedByConfig) {
      if (!perConfig.trackedKeywords.has(normalized)) continue;
      configIds.push(perConfig.configId);
      if (perConfig.devices === "both") {
        devices.add("desktop");
        devices.add("mobile");
      } else {
        devices.add(perConfig.devices);
      }
    }
    entries.push({
      keyword: original,
      normalizedKeyword: normalized,
      saved: {
        isSaved: saved !== undefined && saved.isSaved,
        duplicateCount: saved?.duplicateCount ?? 0,
        matches: saved?.matches ?? [],
      },
      tracked: {
        isTracked: devices.size > 0,
        devices: [...devices],
        configIds,
      },
    });
  }

  return {
    projectId: input.projectId,
    locationCode: input.locationCode,
    languageCode,
    entries,
    activeConfigs,
  };
}
