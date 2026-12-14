/**
 * Mangools initial market coverage (shared, client + server).
 *
 * On-demand KD lookups and their 0-credit cache hydration only operate on
 * Egypt (2818) and Saudi Arabia (2682) with Arabic results. The authoritative
 * provider config (IDs, error messages) lives in
 * `src/server/lib/mangools/markets.ts`; this shared subset gates client
 * behavior and cache-hydration prechecks without dragging server code into
 * the client bundle.
 */
export const MANGOOLS_LOCATION_CODES = [2818, 2682] as const;

export const MANGOOLS_LANGUAGE_CODES = ["ar"] as const;

export const MANGOOLS_DEFAULT_LANGUAGE = "ar";

export const MANGOOLS_PLATFORMS = ["desktop", "mobile"] as const;

export type MangoolsClientPlatform = (typeof MANGOOLS_PLATFORMS)[number];

export const MANGOOLS_DEFAULT_PLATFORM: MangoolsClientPlatform = "desktop";

/** Whether Mangools covers this market (language checked when provided). */
export function isMangoolsMarketSupported(
  locationCode: number,
  languageCode?: string,
): boolean {
  if (!(MANGOOLS_LOCATION_CODES as readonly number[]).includes(locationCode)) {
    return false;
  }
  if (languageCode === undefined) return true;
  return (MANGOOLS_LANGUAGE_CODES as readonly string[]).includes(languageCode);
}
