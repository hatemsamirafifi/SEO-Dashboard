import { z } from "zod";
import {
  VOLUME_PROVIDER_UNKNOWN,
  computeVolumeFreshness,
  normalizeVolumeProviderDisplay,
  normalizeVolumeProviderSource,
  type VolumeFreshness,
} from "@/shared/kgr-volume-provenance";

export {
  VOLUME_PROVIDER_UNKNOWN,
  computeVolumeFreshness,
  normalizeVolumeProviderDisplay,
  normalizeVolumeProviderSource,
};

/**
 * Read-only, truthful volume provenance resolution. Distinguishes WHERE a
 * volume is stored (the local D1 `keyword_metrics` table) from WHO originally
 * produced it (an upstream provider). When no verified original provider
 * evidence exists for a stored volume, callers must report `UNKNOWN` — never
 * a guessed provider name.
 */

export type CachedVolumeProvenance = {
  /** Verified upstream provider, or `null` when unverified. */
  source: string | null;
  observedAt: string | null;
  freshness: VolumeFreshness;
};

/** Maps the resolver's freshness onto the KGR volume provenance vocabulary
 * (an untimestamped stored metric is treated conservatively as aging). */
export function toKgrVolumeFreshness(
  freshness: VolumeFreshness,
): "fresh" | "aging" | "stale" {
  if (freshness === "stale") return "stale";
  if (freshness === "fresh") return "fresh";
  return "aging";
}

export function normalizeKeywordKey(keyword: string): string {
  return keyword.normalize("NFC").trim().toLowerCase();
}

type R2BucketBinding = {
  list(options?: {
    prefix?: string;
    limit?: number;
  }): Promise<{ objects: Array<{ key: string }> }>;
  get(key: string): Promise<{
    json<T = unknown>(): Promise<T>;
    text(): Promise<string>;
  } | null>;
};

async function getR2Bucket(): Promise<R2BucketBinding | null> {
  try {
    const { env } = await import("cloudflare:workers");
    const bucket = env?.R2;
    if (
      bucket &&
      typeof bucket.list === "function" &&
      typeof bucket.get === "function"
    ) {
      return bucket;
    }
  } catch {
    // Isolated unit-test runtimes have no Workers env binding — callers
    // truthfully fall back to UNKNOWN provenance.
  }
  return null;
}

const mangoolsKdEnvelopeSchema = z
  .object({
    provider: z.string(),
    fetchedAt: z.string(),
    snapshot: z
      .object({
        keyword: z.string(),
        locationCode: z.number(),
        languageCode: z.string(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

/**
 * Scans account-scoped Mangools KD envelopes (`mangools:kd:*`) under this
 * organization for entries matching (projectId | orgwide, locationCode,
 * languageCode, keyword) and returns the freshest verified `mangools`
 * provenance per normalized keyword. Never throws.
 */
/** Verifies a Mangools KD envelope's snapshot against the requested market tuple. */
function matchesMangoolsSnapshot(input: {
  snapshot: { keyword: string; locationCode: number; languageCode: string };
  keyword: string;
  locationCode: number;
  languageBase: string;
}): boolean {
  if (normalizeKeywordKey(input.snapshot.keyword) !== input.keyword) {
    return false;
  }
  if (input.snapshot.locationCode !== input.locationCode) return false;
  const snapshotLang =
    input.snapshot.languageCode.trim().toLowerCase().split("-")[0] ?? "";
  return snapshotLang === input.languageBase;
}

async function findMangoolsKdProvenanceBatch(input: {
  organizationId: string;
  projectId?: string | null;
  locationCode: number;
  languageCode: string;
  normalizedKeywords: Set<string>;
}): Promise<Map<string, { source: string; observedAt: string }>> {
  const result = new Map<string, { source: string; observedAt: string }>();
  if (input.normalizedKeywords.size === 0) return result;
  const bucket = await getR2Bucket();
  if (!bucket) return result;

  try {
    const lang = input.languageCode.trim().toLowerCase();
    const langBase = lang.split("-")[0] ?? lang;
    const prefix = `dataforseo-cache/mangools:kd:org=${input.organizationId}:`;
    const listed = await bucket.list({ prefix, limit: 1000 });
    const projectId = input.projectId?.trim() ?? "";

    const candidateKeys = new Map<string, string>();
    for (const obj of listed.objects) {
      const matchedKeyword = [...input.normalizedKeywords].find((keyword) =>
        obj.key.endsWith(`:${input.locationCode}:${lang}:desktop:${keyword}`),
      );
      if (!matchedKeyword) continue;
      const rest = obj.key.slice(prefix.length);
      const projectScopeOk =
        (projectId && rest.startsWith(`proj=${projectId}:`)) ||
        rest.startsWith("proj=orgwide:");
      if (!projectScopeOk) continue;
      if (!candidateKeys.has(matchedKeyword)) {
        candidateKeys.set(matchedKeyword, obj.key);
      }
    }

    for (const [keyword, key] of candidateKeys) {
      try {
        const obj = await bucket.get(key);
        if (!obj) continue;
        const parsed = mangoolsKdEnvelopeSchema.safeParse(
          JSON.parse(await obj.text()),
        );
        if (!parsed.success) continue;
        const envelope = parsed.data;
        const provider = normalizeVolumeProviderSource(envelope.provider, {
          hasVolume: true,
        });
        if (provider !== "mangools") continue;
        if (
          envelope.snapshot &&
          !matchesMangoolsSnapshot({
            snapshot: envelope.snapshot,
            keyword,
            locationCode: input.locationCode,
            languageBase: langBase,
          })
        ) {
          continue;
        }
        const fetchedAtMs = Date.parse(envelope.fetchedAt);
        if (!Number.isFinite(fetchedAtMs)) continue;
        const existing = result.get(keyword);
        if (!existing || fetchedAtMs > Date.parse(existing.observedAt)) {
          result.set(keyword, {
            source: "mangools",
            observedAt: envelope.fetchedAt,
          });
        }
      } catch {
        continue;
      }
    }
  } catch {
    // R2 trouble must never break hydration; unverified stays UNKNOWN.
  }
  return result;
}

const keywordMetricsEnvelopeSchema = z
  .object({
    provider: z.string(),
    fetchedAt: z.string(),
  })
  .passthrough();

/**
 * Reads the `seo:keyword_metrics:*` R2 cache envelope for a single-keyword
 * request and returns its recorded upstream provider when it is a verified
 * provider (storage-internal markers like `internal`/`cache`/`unknown` are
 * rejected by the normalizer). Never throws.
 */
async function findKeywordMetricsEnvelopeProvenance(input: {
  organizationId: string;
  projectId?: string | null;
  locationCode: number;
  languageCode: string;
  keyword: string;
}): Promise<{ source: string; observedAt: string } | null> {
  try {
    const { SeoCacheService } =
      await import("@/server/lib/seo-data/cache-service");
    const { getStaleCached } = await import("@/server/lib/r2-cache");
    // The cache identity only consumes organizationId/projectId from the
    // billing context; the user fields are inert and synthetic here.
    const key = await SeoCacheService.buildKey({
      dataType: "keyword_metrics",
      keywords: [input.keyword],
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      billingCustomer: {
        organizationId: input.organizationId,
        userId: "volume-provenance-lookup",
        userEmail: "volume-provenance-lookup@local",
        ...(input.projectId ? { projectId: input.projectId } : {}),
      },
      ...(input.projectId
        ? { constraints: { projectId: input.projectId } }
        : {}),
    });
    const raw = await getStaleCached(key);
    if (raw === null) return null;
    const parsed = keywordMetricsEnvelopeSchema.safeParse(raw);
    if (!parsed.success) return null;
    const provider = normalizeVolumeProviderSource(parsed.data.provider, {
      hasVolume: true,
    });
    if (provider === null || provider === VOLUME_PROVIDER_UNKNOWN) return null;
    return { source: provider, observedAt: parsed.data.fetchedAt };
  } catch {
    return null;
  }
}

/**
 * Resolves truthful volume provenance for a keyword set in one market by
 * checking verified upstream evidence in R2 (Mangools KD envelopes and
 * `seo:keyword_metrics` provider envelopes). Always returns an entry per
 * keyword: without verified evidence `source` is `null` (callers report
 * `UNKNOWN` truthfully for volumes that exist) and `observedAt` falls back
 * to the stored metric's `fetchedAt` for truthful freshness.
 */
export async function resolveCachedVolumeProvidersForKeywords(input: {
  organizationId?: string | null;
  projectId?: string | null;
  locationCode: number;
  languageCode: string;
  keywords: string[];
  fallbackMetrics?: Array<{
    keyword: string;
    searchVolume: number | null;
    fetchedAt: string | null;
  }>;
  nowMs?: number;
}): Promise<Map<string, CachedVolumeProvenance>> {
  const nowMs = input.nowMs ?? Date.now();
  const result = new Map<string, CachedVolumeProvenance>();

  const fallbackByKeyword = new Map<
    string,
    { searchVolume: number | null; fetchedAt: string | null }
  >();
  for (const metric of input.fallbackMetrics ?? []) {
    fallbackByKeyword.set(normalizeKeywordKey(metric.keyword), {
      searchVolume: metric.searchVolume ?? null,
      fetchedAt: metric.fetchedAt ?? null,
    });
  }

  const normalizedKeywords = new Set<string>();
  const originalByNormalized = new Map<string, string>();
  for (const keyword of input.keywords) {
    const normalized = normalizeKeywordKey(keyword);
    if (!normalized) continue;
    normalizedKeywords.add(normalized);
    if (!originalByNormalized.has(normalized)) {
      originalByNormalized.set(normalized, keyword.trim().normalize("NFC"));
    }
  }

  let mangoolsByKeyword = new Map<
    string,
    { source: string; observedAt: string }
  >();
  if (input.organizationId && normalizedKeywords.size > 0) {
    mangoolsByKeyword = await findMangoolsKdProvenanceBatch({
      organizationId: input.organizationId,
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      normalizedKeywords,
    });
  }

  for (const [normalizedKeyword, originalKeyword] of originalByNormalized) {
    const fallback = fallbackByKeyword.get(normalizedKeyword) ?? null;
    let verified = mangoolsByKeyword.get(normalizedKeyword) ?? null;
    if (!verified && input.organizationId) {
      verified = await findKeywordMetricsEnvelopeProvenance({
        organizationId: input.organizationId,
        projectId: input.projectId,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        keyword: originalKeyword,
      });
    }
    const observedAt = verified?.observedAt ?? fallback?.fetchedAt ?? null;
    result.set(normalizedKeyword, {
      source: verified?.source ?? null,
      observedAt,
      freshness: computeVolumeFreshness(observedAt, nowMs),
    });
  }

  return result;
}
