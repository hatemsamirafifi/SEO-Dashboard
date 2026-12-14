import { z } from "zod";
import type { BillingCustomerContext } from "@/server/billing/subscription";
import { resolveEffectiveSerpProviderConfig } from "@/server/features/settings/services/SerpProviderSettingsService";
import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";
import { SeoCacheService } from "@/server/lib/seo-data/cache-service";
import type { SerperFeatureFlags } from "@/server/lib/serper/types";

export type CachedRelatedSearchItem = {
  keyword: string;
  source: string;
  observedAt: string | null;
  locationCode: number;
  languageCode: string;
  cacheStatus: "hit";
};

export type CachedPeopleAlsoAskItem = {
  question: string;
  url: string | null;
  source: string;
  observedAt: string | null;
  locationCode: number;
  languageCode: string;
  cacheStatus: "hit";
};

/**
 * Why a cached SERP did or did not yield a discovery feature. Keeping these
 * distinct lets the UI explain a 0-credit result instead of reporting a bare
 * empty list (disabled feature vs. missing cache vs. empty cached SERP).
 */
export type SerpFeatureExtractionStatus =
  | "available"
  | "feature_disabled"
  | "no_cached_serp"
  | "empty_in_cached_serp";

export type CachedSerpDiscoveryExtraction = {
  relatedSearches: CachedRelatedSearchItem[];
  peopleAlsoAsk: CachedPeopleAlsoAskItem[];
  sourceProvider: string | null;
  observedAt: string | null;
  hasCachedSerp: boolean;
  relatedSearchesStatus: SerpFeatureExtractionStatus;
  peopleAlsoAskStatus: SerpFeatureExtractionStatus;
  featureFlags: {
    relatedSearchesDiscovery: boolean;
    peopleAlsoAskDiscovery: boolean;
  };
};

// Cached SERP payloads are written by multiple providers and may contain
// malformed entries. Parse leniently per entry so one bad record never
// discards an otherwise usable cached SERP.
const rawSerpArraySchema = z.array(z.unknown());

const looseRecordSchema = z.record(z.string(), z.unknown());

function asLooseRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const parsed = looseRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function firstStringField(items: unknown[], field: string): string | null {
  for (const item of items) {
    const value = asLooseRecord(item)?.[field];
    if (typeof value === "string") return value;
  }
  return null;
}

function resolveFeatureStatus(input: {
  enabled: boolean;
  hasCachedSerp: boolean;
  count: number;
}): SerpFeatureExtractionStatus {
  if (!input.enabled) return "feature_disabled";
  if (!input.hasCachedSerp) return "no_cached_serp";
  return input.count > 0 ? "available" : "empty_in_cached_serp";
}

/**
 * Normalize Serper `/search` `relatedSearches` and `peopleAlsoAsk` payload items
 * respecting explicit project/org feature flags. Never fabricates absent fields.
 */
export function normalizeSerperSearchFeaturesPayload(input: {
  raw: Record<string, unknown>;
  flags: Pick<
    SerperFeatureFlags,
    "relatedSearchesDiscovery" | "peopleAlsoAskDiscovery"
  >;
  locationCode: number;
  languageCode: string;
  fetchedAt?: string;
}): {
  relatedSearches: CachedRelatedSearchItem[];
  peopleAlsoAsk: CachedPeopleAlsoAskItem[];
} {
  const observedAt = input.fetchedAt ?? null;
  const relatedSearches: CachedRelatedSearchItem[] = [];
  const peopleAlsoAsk: CachedPeopleAlsoAskItem[] = [];

  if (input.flags.relatedSearchesDiscovery) {
    const rawRel = input.raw.relatedSearches ?? input.raw.related_searches;
    if (Array.isArray(rawRel)) {
      const seen = new Set<string>();
      for (const entry of rawRel) {
        const record = asLooseRecord(entry);
        const text = record
          ? typeof record.query === "string"
            ? record.query
            : typeof record.title === "string"
              ? record.title
              : ""
          : typeof entry === "string"
            ? entry
            : "";
        const normalized = normalizeSerperQuery(text);
        if (!normalized) continue;
        const key = normalized.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        relatedSearches.push({
          keyword: normalized,
          source: "serper",
          observedAt,
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          cacheStatus: "hit",
        });
      }
    }
  }

  if (input.flags.peopleAlsoAskDiscovery) {
    const rawPaa =
      input.raw.peopleAlsoAsk ??
      input.raw.people_also_ask ??
      input.raw.questions;
    if (Array.isArray(rawPaa)) {
      const seen = new Set<string>();
      for (const entry of rawPaa) {
        const record = asLooseRecord(entry);
        const text = record
          ? typeof record.question === "string"
            ? record.question
            : typeof record.title === "string"
              ? record.title
              : ""
          : typeof entry === "string"
            ? entry
            : "";
        const question = normalizeSerperQuery(text);
        if (!question) continue;
        const key = question.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const link = record?.link ?? record?.url;
        const url = typeof link === "string" ? link : null;
        peopleAlsoAsk.push({
          question,
          url,
          source: "serper",
          observedAt,
          locationCode: input.locationCode,
          languageCode: input.languageCode,
          cacheStatus: "hit",
        });
      }
    }
  }

  return { relatedSearches, peopleAlsoAsk };
}

/**
 * Strictly cache-only (0 credits) extraction of Related Searches and People Also Ask
 * from already-cached SERP responses in R2 for `{ keyword, locationCode, languageCode }`.
 * NEVER triggers a live `/search` request.
 */
export async function extractCachedSerpFeaturesForSeed(input: {
  organizationId: string;
  projectId: string;
  keyword: string;
  locationCode: number;
  languageCode: string;
}): Promise<CachedSerpDiscoveryExtraction> {
  const normalizedSeed = normalizeSerperQuery(input.keyword);
  const lang = input.languageCode.trim().toLowerCase();

  let flags = {
    relatedSearchesDiscovery: false,
    peopleAlsoAskDiscovery: false,
  };
  try {
    const config = await resolveEffectiveSerpProviderConfig({
      provider: "serper",
      organizationId: input.organizationId,
      projectId: input.projectId,
    });
    flags = {
      relatedSearchesDiscovery: config.featureFlags.relatedSearchesDiscovery,
      peopleAlsoAskDiscovery: config.featureFlags.peopleAlsoAskDiscovery,
    };
  } catch {
    // fallback to disabled flags when settings unavailable
  }

  if (!normalizedSeed) {
    return {
      relatedSearches: [],
      peopleAlsoAsk: [],
      sourceProvider: null,
      observedAt: null,
      hasCachedSerp: false,
      relatedSearchesStatus: resolveFeatureStatus({
        enabled: flags.relatedSearchesDiscovery,
        hasCachedSerp: false,
        count: 0,
      }),
      peopleAlsoAskStatus: resolveFeatureStatus({
        enabled: flags.peopleAlsoAskDiscovery,
        hasCachedSerp: false,
        count: 0,
      }),
      featureFlags: flags,
    };
  }

  const candidateRequests = [false, true];
  let cachedItems: z.infer<typeof rawSerpArraySchema> | null = null;
  // Cache reads never bill; the identity fields below only scope the key.
  const billingCustomer: BillingCustomerContext = {
    organizationId: input.organizationId,
    projectId: input.projectId,
    userId: "cache-only",
    userEmail: "cache-only@internal.invalid",
  };

  for (const excludeDataforseo of candidateRequests) {
    try {
      const hit = await SeoCacheService.get<z.infer<typeof rawSerpArraySchema>>(
        {
          dataType: "serp",
          keyword: normalizedSeed,
          locationCode: input.locationCode,
          languageCode: lang,
          excludeDataforseo,
          billingCustomer,
        },
        rawSerpArraySchema,
      );
      if (hit && hit.data.length > 0) {
        cachedItems = hit.data;
        break;
      }
    } catch {
      // ignore missing/corrupt cache entries cleanly
    }
  }

  if (!cachedItems) {
    return {
      relatedSearches: [],
      peopleAlsoAsk: [],
      sourceProvider: null,
      observedAt: null,
      hasCachedSerp: false,
      relatedSearchesStatus: resolveFeatureStatus({
        enabled: flags.relatedSearchesDiscovery,
        hasCachedSerp: false,
        count: 0,
      }),
      peopleAlsoAskStatus: resolveFeatureStatus({
        enabled: flags.peopleAlsoAskDiscovery,
        hasCachedSerp: false,
        count: 0,
      }),
      featureFlags: flags,
    };
  }

  const sourceProvider =
    firstStringField(cachedItems, "_provider") ?? "cached_serp";
  const observedAt = firstStringField(cachedItems, "_fetchedAt");

  const relatedSearches: CachedRelatedSearchItem[] = [];
  const peopleAlsoAsk: CachedPeopleAlsoAskItem[] = [];
  const seenRel = new Set<string>();
  const seenPaa = new Set<string>();

  for (const entry of cachedItems) {
    const record = asLooseRecord(entry);
    if (!record) continue;
    const title = typeof record.title === "string" ? record.title : null;
    if (
      flags.relatedSearchesDiscovery &&
      record.type === "related_searches" &&
      title
    ) {
      const normalized = normalizeSerperQuery(title);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seenRel.has(key)) continue;
      seenRel.add(key);
      relatedSearches.push({
        keyword: normalized,
        source: sourceProvider,
        observedAt,
        locationCode: input.locationCode,
        languageCode: lang,
        cacheStatus: "hit",
      });
    } else if (
      flags.peopleAlsoAskDiscovery &&
      record.type === "people_also_ask" &&
      title
    ) {
      const question = normalizeSerperQuery(title);
      if (!question) continue;
      const key = question.toLowerCase();
      if (seenPaa.has(key)) continue;
      seenPaa.add(key);
      peopleAlsoAsk.push({
        question,
        url: typeof record.url === "string" ? record.url : null,
        source: sourceProvider,
        observedAt,
        locationCode: input.locationCode,
        languageCode: lang,
        cacheStatus: "hit",
      });
    }
  }

  return {
    relatedSearches,
    peopleAlsoAsk,
    sourceProvider,
    observedAt,
    hasCachedSerp: true,
    relatedSearchesStatus: resolveFeatureStatus({
      enabled: flags.relatedSearchesDiscovery,
      hasCachedSerp: true,
      count: relatedSearches.length,
    }),
    peopleAlsoAskStatus: resolveFeatureStatus({
      enabled: flags.peopleAlsoAskDiscovery,
      hasCachedSerp: true,
      count: peopleAlsoAsk.length,
    }),
    featureFlags: flags,
  };
}
