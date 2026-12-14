import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import { buildAccountHashFromKey } from "@/server/lib/mangools/credits";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import type {
  MangoolsKdCalculationResult,
  MangoolsPlatform,
} from "@/server/lib/mangools/types";
import {
  isMangoolsMarketSupported,
  MANGOOLS_DEFAULT_LANGUAGE,
  MANGOOLS_DEFAULT_PLATFORM,
} from "@/shared/mangools-markets";

/**
 * Strictly cache-only Mangools KD hydration.
 *
 * This module NEVER contacts the Mangools API: no `/kwfinder/requests`, no
 * `/limits`, no SERP lookup. It only resolves the cache-scope fingerprint
 * from stored settings (a local settings read) and reads the scoped local
 * cache, so it consumes 0 credits by construction and is safe to run on
 * page load / search (initial hydration and reloads).
 */

export type CachedKdHydrationEntry = {
  keyword: string;
  languageCode: string;
  platform: MangoolsPlatform;
  /** Cached provider snapshot when present; null when nothing is cached. */
  cachedResult: MangoolsKdCalculationResult | null;
  stale: boolean;
};

export type CachedKdHydrationResult = {
  entries: CachedKdHydrationEntry[];
  /** Market served by this hydration round. */
  locationCode: number;
  languageCode: string;
  platform: MangoolsPlatform;
};

function emptyEntry(
  keyword: string,
  languageCode: string,
  platform: MangoolsPlatform,
): CachedKdHydrationEntry {
  return {
    keyword,
    languageCode,
    platform,
    cachedResult: null,
    stale: false,
  };
}

export async function getCachedKeywordKdBatch(
  input: {
    projectId: string;
    keywords: string[];
    locationCode: number;
    languageCode?: string;
    platform?: MangoolsPlatform;
  },
  context: { organizationId: string },
): Promise<CachedKdHydrationResult> {
  const languageCode = (input.languageCode ?? MANGOOLS_DEFAULT_LANGUAGE)
    .trim()
    .toLowerCase();
  const platform = input.platform ?? MANGOOLS_DEFAULT_PLATFORM;

  const entries: CachedKdHydrationEntry[] = [];
  const keywords = [...new Set(input.keywords.map((k) => k.trim()))]
    .filter(Boolean)
    .slice(0, 50);

  if (
    keywords.length === 0 ||
    !isMangoolsMarketSupported(input.locationCode, languageCode)
  ) {
    return {
      entries: input.keywords.map((keyword) =>
        emptyEntry(keyword.trim(), languageCode, platform),
      ),
      locationCode: input.locationCode,
      languageCode,
      platform,
    };
  }

  // Cache-scope resolution only — a local settings read, not a provider call.
  let accountFingerprint = "unconfigured";
  let serpCompetitorsEnabled = false;
  try {
    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: input.projectId,
    });
    if (config.apiKey) {
      accountFingerprint = buildAccountHashFromKey(config.apiKey);
      serpCompetitorsEnabled = config.featureFlags.serpCompetitors;
    }
  } catch {
    // Settings unavailable: hydrate from the unconfigured scope (best effort).
  }

  const scope = {
    organizationId: context.organizationId,
    projectId: input.projectId,
    accountFingerprint,
  };

  const results = await Promise.all(
    keywords.map(async (keyword) => {
      try {
        const cached = await MangoolsCacheService.getKdResult({
          keyword,
          locationCode: input.locationCode,
          languageCode,
          platform,
          ...scope,
        });
        if (!cached.data) {
          return emptyEntry(keyword, languageCode, platform);
        }
        // Preserve the exact scope and never overwrite anything: this is a
        // read-only hydration entrypoint.
        return {
          keyword,
          languageCode,
          platform,
          cachedResult: {
            ...cached.data,
            competitorMetrics: serpCompetitorsEnabled
              ? cached.data.competitorMetrics
              : [],
            fromCache: true,
            stale: cached.isStale,
          },
          stale: cached.isStale,
        } satisfies CachedKdHydrationEntry;
      } catch {
        // Any cache-read failure degrades to "not cached" — never an error.
        return emptyEntry(keyword, languageCode, platform);
      }
    }),
  );
  entries.push(...results);

  return {
    entries,
    locationCode: input.locationCode,
    languageCode,
    platform,
  };
}

export type CachedCompetitorKeywordMetricEntry = {
  keyword: string;
  searchVolume: number | null;
  cpc: number | null;
  keywordDifficulty: number | null;
  position: number | null;
  etv: number | null;
  url: string;
  locationCode: number;
  languageCode: string;
  provider: "mangools_competitor_keywords";
  fetchedAt: string;
  isStale: boolean;
};

/**
 * Strictly cache-only lookup of Mangools Competitor Keywords metrics for an
 * exact keyword + market (locationCode/languageCode) scope. Preserves `null`
 * vs `0`, attributes provider + `fetchedAt`, and never overwrites SE Ranking
 * metrics or triggers live lookups / save-to-project mutations.
 */
export async function getCachedCompetitorKeywordMetricsBatch(
  input: {
    projectId: string;
    competitorDomain: string;
    keywords: string[];
    locationCode: number;
    languageCode?: string;
  },
  context: { organizationId: string },
): Promise<Map<string, CachedCompetitorKeywordMetricEntry>> {
  const languageCode = (input.languageCode ?? MANGOOLS_DEFAULT_LANGUAGE)
    .trim()
    .toLowerCase();
  const out = new Map<string, CachedCompetitorKeywordMetricEntry>();

  if (
    input.keywords.length === 0 ||
    !isMangoolsMarketSupported(input.locationCode, languageCode)
  ) {
    return out;
  }

  let accountFingerprint = "unconfigured";
  try {
    const config = await resolveEffectiveMangoolsConfig({
      organizationId: context.organizationId,
      projectId: input.projectId,
    });
    if (config.apiKey) {
      accountFingerprint = buildAccountHashFromKey(config.apiKey);
    }
  } catch {
    // best-effort scope resolution
  }

  try {
    const cached = await MangoolsCacheService.getCompetitorKeywordsResult({
      domain: input.competitorDomain,
      locationCode: input.locationCode,
      languageCode,
      organizationId: context.organizationId,
      projectId: input.projectId,
      accountFingerprint,
    });
    if (!cached.data) return out;
    if (
      cached.data.locationCode !== input.locationCode ||
      cached.data.languageCode.trim().toLowerCase() !== languageCode
    ) {
      return out;
    }

    const wanted = new Set(
      input.keywords.map((k) => k.trim().toLowerCase()).filter(Boolean),
    );
    for (const item of cached.data.keywords) {
      const norm = item.keyword.trim().toLowerCase();
      if (!wanted.has(norm) || out.has(norm)) continue;
      out.set(norm, {
        keyword: item.keyword,
        searchVolume: item.searchVolume ?? null,
        cpc: item.cpc ?? null,
        keywordDifficulty: item.keywordDifficulty ?? null,
        position: item.position ?? null,
        etv: item.etv ?? null,
        url: item.url,
        locationCode: cached.data.locationCode,
        languageCode: cached.data.languageCode,
        provider: "mangools_competitor_keywords",
        fetchedAt: cached.data.fetchedAt,
        isStale: cached.isStale,
      });
    }
  } catch {
    // Cache read failure degrades to empty map — never an error or live call.
  }

  return out;
}
