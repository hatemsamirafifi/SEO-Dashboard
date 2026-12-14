import { MangoolsUnsupportedMarketError } from "./errors";
import type {
  MangoolsMarketConfig,
  MangoolsPlatform,
  MangoolsPlatformId,
} from "./types";

/**
 * Mangools initial market coverage: Egypt (2818) and Saudi Arabia (2682).
 * Language: Arabic (1019 in Google/Mangools ID, "ar" in OpenSEO).
 */
export const MANGOOLS_SUPPORTED_MARKETS: Record<number, MangoolsMarketConfig> =
  {
    2818: {
      locationCode: 2818,
      locationId: 2818,
      countryCode: "EG",
      countryName: "Egypt",
      languageCode: "ar",
      languageId: 1019,
    },
    2682: {
      locationCode: 2682,
      locationId: 2682,
      countryCode: "SA",
      countryName: "Saudi Arabia",
      languageCode: "ar",
      languageId: 1019,
    },
  };

export function resolveMangoolsMarket(
  locationCode: number,
  languageCode = "ar",
): MangoolsMarketConfig {
  const market = MANGOOLS_SUPPORTED_MARKETS[locationCode];
  if (!market) {
    throw new MangoolsUnsupportedMarketError(
      `Mangools difficulty lookup currently supports Egypt (2818) and Saudi Arabia (2682). Location code ${locationCode} is not supported.`,
    );
  }
  if (
    languageCode !== "ar" &&
    languageCode !== "ara" &&
    languageCode !== "1019"
  ) {
    throw new MangoolsUnsupportedMarketError(
      `Mangools initial regional support requires Arabic language (ar). Received '${languageCode}'.`,
    );
  }
  return market;
}

export function resolveMangoolsPlatformId(
  platform: MangoolsPlatform = "desktop",
): MangoolsPlatformId {
  return platform === "mobile" ? 2 : 1;
}

export function resolveMangoolsPlatformFromId(
  platformId: number,
): MangoolsPlatform {
  return platformId === 2 ? "mobile" : "desktop";
}
