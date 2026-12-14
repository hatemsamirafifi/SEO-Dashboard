/**
 * Truthful volume provenance normalization, shared by client UI and server
 * hydration. A local storage location (`keyword_metrics` is a D1 table name)
 * must NEVER be reported as an upstream provider: when the original provider
 * cannot be verified we report `UNKNOWN` truthfully instead of inventing one.
 */

export const VOLUME_PROVIDER_UNKNOWN = "UNKNOWN";

export type VolumeFreshness = "fresh" | "aging" | "stale" | "unknown";

/** Local storage locations — never upstream providers. */
const STORAGE_LOCATION_SOURCES = new Set([
  "keyword_metrics",
  "seo:keyword_metrics",
  "d1",
  "local_d1",
  "internal",
  "cache",
]);

/** Verified upstream providers that may be reported truthfully. */
const KNOWN_UPSTREAM_VOLUME_PROVIDERS = new Set([
  "mangools",
  "seranking",
  "google_ads_planner",
  "google_ads_keyword_planner",
  "google_ads",
  "serper",
  "dataforseo",
  "unknown",
]);

function canonicalProvider(value: string): string {
  return value === "unknown" ? VOLUME_PROVIDER_UNKNOWN : value;
}

/**
 * Normalizes a raw volume source string into a truthful upstream provider:
 * - storage table names (`keyword_metrics`, …) become `UNKNOWN` when a volume
 *   value exists, or `null` when it does not;
 * - verified upstream providers (`mangools`, `seranking`, `google_ads_planner`,
 *   `serper`, `dataforseo`, `UNKNOWN`) are preserved;
 * - composite strings like `mangools (R2 dataforseo-cache/mangools:kd)` are
 *   attributed to their head token;
 * - anything unverifiable becomes `UNKNOWN` (when a volume exists) or `null` —
 *   a provider name is never invented without provenance evidence.
 */
export function normalizeVolumeProviderSource(
  rawSource: string | null | undefined,
  options?: { hasVolume?: boolean },
): string | null {
  const trimmed = rawSource?.trim() ?? "";
  if (!trimmed) return null;
  const lowered = trimmed.toLowerCase();
  if (STORAGE_LOCATION_SOURCES.has(lowered)) {
    return options?.hasVolume ? VOLUME_PROVIDER_UNKNOWN : null;
  }
  if (KNOWN_UPSTREAM_VOLUME_PROVIDERS.has(lowered)) {
    return canonicalProvider(lowered);
  }
  const head = (lowered.split(" (")[0] ?? "").trim();
  if (head && KNOWN_UPSTREAM_VOLUME_PROVIDERS.has(head)) {
    return canonicalProvider(head);
  }
  return options?.hasVolume ? VOLUME_PROVIDER_UNKNOWN : null;
}

/**
 * Display variant: never prints a storage table name — shows the verified
 * provider, or `UNKNOWN` when a volume exists without verifiable provenance,
 * or `""` when there is no volume to attribute.
 */
export function normalizeVolumeProviderDisplay(
  rawSource: string | null | undefined,
  options?: { hasVolume?: boolean },
): string {
  return (
    normalizeVolumeProviderSource(rawSource, {
      hasVolume: options?.hasVolume ?? true,
    }) ?? ""
  );
}

/**
 * Truthful freshness from the volume observation timestamp:
 * `<= 14d` fresh, `<= 45d` aging, `> 45d` stale, missing/unparseable unknown.
 */
export function computeVolumeFreshness(
  observedAt: string | null | undefined,
  nowMs: number = Date.now(),
): VolumeFreshness {
  if (!observedAt) return "unknown";
  const parsedMs = Date.parse(observedAt);
  if (!Number.isFinite(parsedMs)) return "unknown";
  const ageDays = (nowMs - parsedMs) / 86_400_000;
  if (ageDays <= 14) return "fresh";
  if (ageDays <= 45) return "aging";
  return "stale";
}
