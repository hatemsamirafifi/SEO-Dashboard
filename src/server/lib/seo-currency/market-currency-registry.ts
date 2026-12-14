/**
 * Market/currency registry for the INDEPENDENT `google_ads_keyword_planner`
 * SEO keyword research workflow. Global data only (country → accepted
 * currencies); it contains no organization state and no secrets.
 *
 * Target display currency is resolved from the RESEARCH TARGET MARKET
 * (Google Ads `locationCode` / ISO-3166 alpha-2 country). It is NEVER derived
 * from the research language (`languageCode`): an Arabic-language search for
 * the United States market must never be silently converted to SAR/EGP.
 *
 * Legacy Google Ads advertising settings and account currencies are entirely
 * out of scope for this module.
 */

export type MarketCurrencyEntry = {
  /** ISO-3166 alpha-2 country code (upper case). */
  countryCode: string;
  /** Google Ads geoTargetConstant id (e.g. 2818 → geoTargetConstants/2818). */
  locationCode: number;
  regionName: string;
  /** Primary currency (default target for `auto_market` display mode). */
  defaultCurrency: string;
  /** Every currency commonly accepted in the market (upper case ISO codes). */
  currencies: string[];
  hasMultipleCurrencies: boolean;
  /** Short human-readable explanation for multi-currency markets. */
  multiCurrencyNote: string | null;
  geoTargetResourceName: string;
};

const entry = (data: {
  countryCode: string;
  locationCode: number;
  regionName: string;
  defaultCurrency: string;
  currencies: string[];
  multiCurrencyNote?: string;
}): MarketCurrencyEntry => ({
  countryCode: data.countryCode,
  locationCode: data.locationCode,
  regionName: data.regionName,
  defaultCurrency: data.defaultCurrency,
  currencies: [...data.currencies],
  hasMultipleCurrencies: data.currencies.length > 1,
  multiCurrencyNote: data.multiCurrencyNote ?? null,
  geoTargetResourceName: `geoTargetConstants/${data.locationCode}`,
});

/** All markets the independent SEO Keyword Planner engine understands. */
const MARKET_CURRENCY_ENTRIES: readonly MarketCurrencyEntry[] = [
  entry({
    countryCode: "EG",
    locationCode: 2818,
    regionName: "Egypt",
    defaultCurrency: "EGP",
    currencies: ["EGP"],
  }),
  entry({
    countryCode: "SA",
    locationCode: 2682,
    regionName: "Saudi Arabia",
    defaultCurrency: "SAR",
    currencies: ["SAR"],
  }),
  entry({
    countryCode: "AE",
    locationCode: 2784,
    regionName: "United Arab Emirates",
    defaultCurrency: "AED",
    currencies: ["AED"],
  }),
  entry({
    countryCode: "KW",
    locationCode: 2414,
    regionName: "Kuwait",
    defaultCurrency: "KWD",
    currencies: ["KWD"],
  }),
  entry({
    countryCode: "QA",
    locationCode: 2634,
    regionName: "Qatar",
    defaultCurrency: "QAR",
    currencies: ["QAR"],
  }),
  entry({
    countryCode: "BH",
    locationCode: 2048,
    regionName: "Bahrain",
    defaultCurrency: "BHD",
    currencies: ["BHD"],
  }),
  entry({
    countryCode: "OM",
    locationCode: 2512,
    regionName: "Oman",
    defaultCurrency: "OMR",
    currencies: ["OMR"],
  }),
  entry({
    countryCode: "JO",
    locationCode: 2400,
    regionName: "Jordan",
    defaultCurrency: "JOD",
    currencies: ["JOD"],
  }),
  entry({
    countryCode: "MA",
    locationCode: 2504,
    regionName: "Morocco",
    defaultCurrency: "MAD",
    currencies: ["MAD"],
  }),
  entry({
    countryCode: "TN",
    locationCode: 2788,
    regionName: "Tunisia",
    defaultCurrency: "TND",
    currencies: ["TND"],
  }),
  entry({
    countryCode: "US",
    locationCode: 2840,
    regionName: "United States",
    defaultCurrency: "USD",
    currencies: ["USD"],
  }),
  entry({
    countryCode: "GB",
    locationCode: 2826,
    regionName: "United Kingdom",
    defaultCurrency: "GBP",
    currencies: ["GBP"],
  }),
  entry({
    countryCode: "DE",
    locationCode: 2276,
    regionName: "Germany",
    defaultCurrency: "EUR",
    currencies: ["EUR"],
  }),
  entry({
    countryCode: "FR",
    locationCode: 2250,
    regionName: "France",
    defaultCurrency: "EUR",
    currencies: ["EUR"],
  }),
  entry({
    countryCode: "ES",
    locationCode: 2724,
    regionName: "Spain",
    defaultCurrency: "EUR",
    currencies: ["EUR"],
  }),
  entry({
    countryCode: "IT",
    locationCode: 2380,
    regionName: "Italy",
    defaultCurrency: "EUR",
    currencies: ["EUR"],
  }),
  entry({
    countryCode: "NL",
    locationCode: 2528,
    regionName: "Netherlands",
    defaultCurrency: "EUR",
    currencies: ["EUR"],
  }),
  entry({
    countryCode: "CA",
    locationCode: 2124,
    regionName: "Canada",
    defaultCurrency: "CAD",
    currencies: ["CAD"],
  }),
  entry({
    countryCode: "AU",
    locationCode: 2036,
    regionName: "Australia",
    defaultCurrency: "AUD",
    currencies: ["AUD"],
  }),
  entry({
    countryCode: "IN",
    locationCode: 2356,
    regionName: "India",
    defaultCurrency: "INR",
    currencies: ["INR"],
  }),
  entry({
    countryCode: "JP",
    locationCode: 2392,
    regionName: "Japan",
    defaultCurrency: "JPY",
    currencies: ["JPY"],
  }),
  entry({
    countryCode: "BR",
    locationCode: 2076,
    regionName: "Brazil",
    defaultCurrency: "BRL",
    currencies: ["BRL"],
  }),
  entry({
    countryCode: "TR",
    locationCode: 2792,
    regionName: "Turkey",
    defaultCurrency: "TRY",
    currencies: ["TRY"],
  }),
  entry({
    countryCode: "CH",
    locationCode: 2756,
    regionName: "Switzerland",
    defaultCurrency: "CHF",
    currencies: ["CHF"],
  }),
  entry({
    countryCode: "SG",
    locationCode: 2702,
    regionName: "Singapore",
    defaultCurrency: "SGD",
    currencies: ["SGD"],
  }),
  entry({
    countryCode: "PA",
    locationCode: 2591,
    regionName: "Panama",
    defaultCurrency: "USD",
    currencies: ["PAB", "USD"],
    multiCurrencyNote:
      "Panama uses both the Panamanian balboa (PAB) and the US dollar (USD).",
  }),
  entry({
    countryCode: "CU",
    locationCode: 2192,
    regionName: "Cuba",
    defaultCurrency: "CUP",
    currencies: ["CUP", "USD"],
    multiCurrencyNote:
      "Cuba uses both the Cuban peso (CUP) and the US dollar (USD).",
  }),
  entry({
    countryCode: "LB",
    locationCode: 2422,
    regionName: "Lebanon",
    defaultCurrency: "LBP",
    currencies: ["LBP", "USD"],
    multiCurrencyNote:
      "Lebanon uses both the Lebanese pound (LBP) and the US dollar (USD).",
  }),
  entry({
    countryCode: "ZW",
    locationCode: 2716,
    regionName: "Zimbabwe",
    defaultCurrency: "USD",
    currencies: ["ZWG", "USD"],
    multiCurrencyNote:
      "Zimbabwe uses the Zimbabwe Gold (ZWG) alongside the widely accepted US dollar (USD).",
  }),
];

const ENTRY_BY_LOCATION_CODE = new Map<number, MarketCurrencyEntry>(
  MARKET_CURRENCY_ENTRIES.map((row) => [row.locationCode, row]),
);
const ENTRY_BY_COUNTRY_CODE = new Map<string, MarketCurrencyEntry>(
  MARKET_CURRENCY_ENTRIES.map((row) => [row.countryCode, row]),
);

/** Every currency code the engine can measure/convert (incl. non-market USD/KRW). */
const SUPPORTED_CURRENCY_CODES: ReadonlySet<string> = new Set([
  ...new Set(MARKET_CURRENCY_ENTRIES.flatMap((row) => row.currencies)),
  "KRW",
]);

/** Fails closed (`null`) for location codes outside the registry. */
export function resolveMarketCurrencyByLocationCode(
  locationCode: number,
): MarketCurrencyEntry | null {
  return ENTRY_BY_LOCATION_CODE.get(locationCode) ?? null;
}

/** Fails closed (`null`) for unknown country codes. */
export function resolveMarketCurrencyByCountryCode(
  countryCode: string,
): MarketCurrencyEntry | null {
  const normalized = countryCode.trim().toUpperCase();
  return ENTRY_BY_COUNTRY_CODE.get(normalized) ?? null;
}

/**
 * Snapshot (read-only) of all registry entries, used to derive dependent
 * market maps without exposing mutable internals.
 */
export function listSupportedMarketEntries(): MarketCurrencyEntry[] {
  return MARKET_CURRENCY_ENTRIES.map((row) => ({ ...row }));
}

/**
 * ISO-4217 minor-unit digits used for conversion rounding: `0` for
 * zero-decimal yen/won, `3` for three-decimal dinars/riyals, `2` default.
 */
export function getCurrencyMinorUnitDigits(currencyCode: string): number {
  const zeroDecimal = new Set(["JPY", "KRW"]);
  const threeDecimal = new Set(["KWD", "BHD", "OMR", "JOD", "TND"]);
  const code = currencyCode.trim().toUpperCase();
  if (zeroDecimal.has(code)) return 0;
  return threeDecimal.has(code) ? 3 : 2;
}

/** True for any 3-letter code the engine can validate as a measurable currency. */
export function isSupportedCurrencyCode(currencyCode: string): boolean {
  return SUPPORTED_CURRENCY_CODES.has(currencyCode.trim().toUpperCase());
}
