import { z } from "zod";
import {
  formatKeywordPlannerDateRangeKey,
  keywordPlannerSha256Hex,
  normalizeSubmittedKeyword,
  type KeywordPlannerHistoricalMetricsResult,
  type KeywordPlannerKeywordMetrics,
  type KeywordPlannerNetwork,
  type KeywordPlannerYearMonthRange,
} from "./types";
import { getPlannerCasBucket } from "./cas-storage";

/**
 * Independent R2 cache namespace: every planner cache key starts with
 * `google-ads-keyword-planner:` so legacy Google Ads cache keys are never
 * touched. Cache identity includes organizationId, accountHash, the exact
 * submitted keyword (Arabic spelling preserved), market, network,
 * date range and customer billing currency.
 */

const CACHE_KEY_PREFIX = "google-ads-keyword-planner:obs:";
const INDEX_KEY_PREFIX = "google-ads-keyword-planner:obs-index:";
const INDEX_MAX_ENTRIES = 200;

export type KeywordPlannerCacheIdentity = {
  organizationId: string;
  accountHash: string;
  submittedKeyword: string;
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  dateRangeKey: string;
  currencyCode: string;
};

export type KeywordPlannerCachedObservation = {
  cacheVersion: 1;
  identity: Omit<KeywordPlannerCacheIdentity, "organizationId">;
  submittedKeyword: string;
  canonicalKeyword: string;
  sharedMeasurementId: string;
  closeVariants: string[];
  wasReturnedByProvider: boolean;
  metrics: KeywordPlannerKeywordMetrics;
  currencyCode: string;
  providerTimestamp: string;
  fetchedAt: string;
  expiresAt: string;
};

export function buildKeywordPlannerDateRangeKey(
  dateRange: KeywordPlannerYearMonthRange,
): string {
  return formatKeywordPlannerDateRangeKey(dateRange);
}

const cachedObservationSchema = z.object({
  cacheVersion: z.literal(1),
  identity: z.object({
    accountHash: z.string().min(1),
    submittedKeyword: z.string().min(1),
    locationCode: z.number().int(),
    languageCode: z.string().min(1),
    network: z.enum(["GOOGLE_SEARCH", "GOOGLE_SEARCH_AND_PARTNERS"]),
    dateRangeKey: z.string().min(1),
    currencyCode: z.string().min(1).max(8),
  }),
  submittedKeyword: z.string().min(1),
  canonicalKeyword: z.string().min(1),
  sharedMeasurementId: z.string().min(1),
  closeVariants: z.array(z.string().min(1)),
  wasReturnedByProvider: z.boolean(),
  currencyCode: z.string().min(1).max(8),
  metrics: z.object({
    avgMonthlySearches: z.number().nullable(),
    averageCpcMicros: z.number().nullable(),
    averageCpc: z.number().nullable(),
    lowTopOfPageBidMicros: z.number().nullable(),
    lowTopOfPageBid: z.number().nullable(),
    highTopOfPageBidMicros: z.number().nullable(),
    highTopOfPageBid: z.number().nullable(),
    competition: z.enum(["LOW", "MEDIUM", "HIGH"]).nullable(),
    competitionIndex: z.number().int().min(0).max(100).nullable(),
    monthlySearchVolumes: z.array(
      z.object({
        year: z.number().int(),
        month: z.number().int(),
        searches: z.number().nullable(),
      }),
    ),
  }),
  providerTimestamp: z.string().min(1),
  fetchedAt: z.string().min(1),
  expiresAt: z.string().min(1),
});

const indexEntrySchema = z.object({
  obsKey: z.string().min(1),
  submittedKeyword: z.string().min(1),
  accountHash: z.string().min(1),
  currencyCode: z.string().min(1).max(8),
  network: z.string().min(1),
  dateRangeKey: z.string().min(1),
  expiresAt: z.string().min(1),
});

async function identityHash(
  identity: Omit<KeywordPlannerCacheIdentity, "organizationId">,
): Promise<string> {
  return keywordPlannerSha256Hex(
    `obs-v1:${identity.accountHash}:${normalizeSubmittedKeyword(identity.submittedKeyword)}:${identity.locationCode}:${identity.languageCode}:${identity.network}:${identity.dateRangeKey}:${identity.currencyCode}`,
  );
}

function buildObservationCacheKey(
  organizationId: string,
  hash: string,
): string {
  return `${CACHE_KEY_PREFIX}${organizationId}:${hash}`;
}

export async function saveKeywordPlannerObservations(input: {
  organizationId: string;
  accountHash: string;
  result: KeywordPlannerHistoricalMetricsResult;
  ttlSeconds: number;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(
    now.getTime() + input.ttlSeconds * 1000,
  ).toISOString();
  for (const observation of input.result.keywords) {
    const identity = {
      accountHash: input.accountHash,
      submittedKeyword: observation.submittedKeyword,
      locationCode: input.result.locationCode,
      languageCode: input.result.languageCode,
      network: input.result.network,
      dateRangeKey: input.result.dateRangeKey,
      currencyCode: input.result.currencyCode,
    };
    const hash = await identityHash(identity);
    const bucket = getPlannerCasBucket(
      buildObservationCacheKey(input.organizationId, hash),
    );
    await bucket.overwrite(
      {
        cacheVersion: 1,
        identity,
        submittedKeyword: observation.submittedKeyword,
        canonicalKeyword: observation.canonicalKeyword,
        sharedMeasurementId: observation.sharedMeasurementId,
        closeVariants: observation.closeVariants,
        wasReturnedByProvider: observation.wasReturnedByProvider,
        metrics: {
          avgMonthlySearches: observation.avgMonthlySearches,
          averageCpcMicros: observation.averageCpcMicros,
          averageCpc: observation.averageCpc,
          lowTopOfPageBidMicros: observation.lowTopOfPageBidMicros,
          lowTopOfPageBid: observation.lowTopOfPageBid,
          highTopOfPageBidMicros: observation.highTopOfPageBidMicros,
          highTopOfPageBid: observation.highTopOfPageBid,
          competition: observation.competition,
          competitionIndex: observation.competitionIndex,
          monthlySearchVolumes: observation.monthlySearchVolumes,
        },
        currencyCode: input.result.currencyCode,
        providerTimestamp: input.result.providerTimestamp,
        fetchedAt: input.result.fetchedAt,
        expiresAt,
      },
      input.ttlSeconds,
    );
    await appendToScopeIndex({
      organizationId: input.organizationId,
      locationCode: input.result.locationCode,
      languageCode: input.result.languageCode,
      entry: {
        obsKey: buildObservationCacheKey(input.organizationId, hash),
        submittedKeyword: observation.submittedKeyword,
        accountHash: input.accountHash,
        currencyCode: input.result.currencyCode,
        network: input.result.network,
        dateRangeKey: input.result.dateRangeKey,
        expiresAt,
      },
    });
  }
}

async function buildScopeIndexKey(input: {
  organizationId: string;
  locationCode: number;
  languageCode: string;
}): Promise<string> {
  return `${INDEX_KEY_PREFIX}${input.organizationId}:${input.locationCode}:${input.languageCode}`;
}

function parseIndexEntries(data: unknown): z.infer<typeof indexEntrySchema>[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((row) => {
    const parsed = indexEntrySchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}

async function appendToScopeIndex(input: {
  organizationId: string;
  locationCode: number;
  languageCode: string;
  entry: unknown;
}): Promise<void> {
  const key = await buildScopeIndexKey(input);
  const bucket = getPlannerCasBucket(key);
  const parsed = indexEntrySchema.safeParse(input.entry);
  if (!parsed.success) return;
  const current = await bucket.read();
  const valid = parseIndexEntries(current.data);
  const next = [
    parsed.data,
    ...valid.filter((row) => row.obsKey !== parsed.data.obsKey),
  ].slice(0, INDEX_MAX_ENTRIES);
  await bucket.overwrite(next, 366 * 24 * 60 * 60);
}

export async function getCachedKeywordPlannerObservation(input: {
  organizationId: string;
  accountHash: string;
  submittedKeyword: string;
  locationCode: number;
  languageCode: string;
  network: KeywordPlannerNetwork;
  dateRangeKey: string;
  currencyCode: string;
  now?: Date;
}): Promise<KeywordPlannerCachedObservation | null> {
  const hash = await identityHash({
    accountHash: input.accountHash,
    submittedKeyword: input.submittedKeyword,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    network: input.network,
    dateRangeKey: input.dateRangeKey,
    currencyCode: input.currencyCode,
  });
  const bucket = getPlannerCasBucket(
    buildObservationCacheKey(input.organizationId, hash),
  );
  const read = await bucket.read();
  return parseCachedObservation(read.data, input.now);
}

export async function listCachedKeywordPlannerObservationsForScope(input: {
  organizationId: string;
  locationCode: number;
  languageCode: string;
  limit?: number;
  now?: Date;
}): Promise<KeywordPlannerCachedObservation[]> {
  const key = await buildScopeIndexKey(input);
  const bucket = getPlannerCasBucket(key);
  const read = await bucket.read();
  const entries = parseIndexEntries(read.data).slice(
    0,
    Math.max(1, Math.min(input.limit ?? 25, 100)),
  );
  const parsed = await Promise.all(
    entries.map(async (entry) => {
      const objectBucket = getPlannerCasBucket(entry.obsKey);
      const objectRead = await objectBucket.read();
      return parseCachedObservation(objectRead.data, input.now);
    }),
  );
  return parsed.filter(
    (entry): entry is KeywordPlannerCachedObservation => entry !== null,
  );
}

function isExpired(entry: { expiresAt: string }, now?: Date): boolean {
  const at = Date.parse(entry.expiresAt);
  return Number.isFinite(at) && at <= (now ?? new Date()).getTime();
}

function parseCachedObservation(
  data: unknown,
  now?: Date,
): KeywordPlannerCachedObservation | null {
  const parsed = cachedObservationSchema.safeParse(data);
  if (!parsed.success || isExpired(parsed.data, now)) return null;
  return parsed.data;
}
