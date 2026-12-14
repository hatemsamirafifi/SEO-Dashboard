import { z } from "zod";
import {
  KGR_DEFAULT_CACHE_TTL_SECONDS,
  KGR_QUERY_SEMANTICS_VERSION,
  buildAllintitleQuery,
} from "@/shared/kgr";
import {
  buildCacheKey,
  getCached,
  getStaleCached,
  setCached,
} from "@/server/lib/r2-cache";

const KGR_CACHE_SCHEMA_VERSION = 1;

const cachedKgrCountSchema = z.object({
  schemaVersion: z.literal(KGR_CACHE_SCHEMA_VERSION),
  provider: z.string().min(1),
  keyword: z.string().min(1),
  outboundQuery: z.string().min(1),
  querySemanticsVersion: z.string().min(1),
  countryCode: z.string().min(2),
  locationCode: z.number().int().positive(),
  languageCode: z.string().min(2),
  searchEngine: z.literal("google"),
  device: z.literal("desktop"),
  allintitleCount: z.number().int().nonnegative(),
  observedAt: z.string().min(1),
  confidence: z.enum(["high", "medium", "low"]),
});

export type CachedKgrCountEntry = z.infer<typeof cachedKgrCountSchema>;

export async function buildKgrCountCacheKey(input: {
  provider: string;
  keyword: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
  searchEngine?: "google";
  device?: "desktop";
}): Promise<string> {
  // Never merge materially different outbound Arabic queries via lossy normalization.
  const exactKeyword = input.keyword.normalize("NFC").trim();
  const outboundQuery = buildAllintitleQuery(exactKeyword);
  return buildCacheKey("kgr:allintitle", {
    schemaVersion: KGR_CACHE_SCHEMA_VERSION,
    provider: input.provider,
    querySemanticsVersion: KGR_QUERY_SEMANTICS_VERSION,
    outboundQuery,
    keyword: exactKeyword,
    countryCode: input.countryCode.trim().toLowerCase(),
    locationCode: input.locationCode,
    languageCode: input.languageCode.trim().toLowerCase(),
    searchEngine: input.searchEngine ?? "google",
    device: input.device ?? "desktop",
  });
}

export async function getCachedKgrCount(input: {
  provider: string;
  keyword: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
}): Promise<CachedKgrCountEntry | null> {
  const key = await buildKgrCountCacheKey(input);
  const raw = await getCached(key);
  const parsed = cachedKgrCountSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function getCachedOrStaleKgrCount(input: {
  provider: string;
  keyword: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
}): Promise<{ entry: CachedKgrCountEntry; isStale: boolean } | null> {
  const fresh = await getCachedKgrCount(input);
  if (fresh) return { entry: fresh, isStale: false };

  const key = await buildKgrCountCacheKey(input);
  const rawStale = await getStaleCached(key);
  const parsed = cachedKgrCountSchema.safeParse(rawStale);
  return parsed.success ? { entry: parsed.data, isStale: true } : null;
}

export async function saveCachedKgrCount(
  entry: Omit<CachedKgrCountEntry, "schemaVersion" | "querySemanticsVersion">,
  ttlSeconds = KGR_DEFAULT_CACHE_TTL_SECONDS,
): Promise<void> {
  const payload: CachedKgrCountEntry = {
    ...entry,
    schemaVersion: KGR_CACHE_SCHEMA_VERSION,
    querySemanticsVersion: KGR_QUERY_SEMANTICS_VERSION,
  };
  const parsed = cachedKgrCountSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("Refusing to cache invalid or malformed KGR count entry");
  }
  const key = await buildKgrCountCacheKey({
    provider: parsed.data.provider,
    keyword: parsed.data.keyword,
    countryCode: parsed.data.countryCode,
    locationCode: parsed.data.locationCode,
    languageCode: parsed.data.languageCode,
  });
  await setCached(key, parsed.data, Math.max(60, ttlSeconds));
}
