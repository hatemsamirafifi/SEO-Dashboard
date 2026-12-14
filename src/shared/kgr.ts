export const KGR_GOLDEN_MAX_INCLUSIVE = 0.25;
export const KGR_MODERATE_MAX_INCLUSIVE = 1;
export const KGR_TRADITIONAL_VOLUME_MAX = 250;
export const KGR_QUERY_SEMANTICS_VERSION = "v1-unquoted-allintitle";
export const KGR_DEFAULT_CACHE_TTL_SECONDS = 2_592_000; // 30 days

export const GOLDEN_OPPORTUNITIES_PRESET = {
  maxKd: 25,
  maxKgr: 0.25,
  minVolume: 20,
  maxVolume: 250,
} as const;

export type KgrClassification = "GOLDEN" | "MODERATE" | "HIGH_COMPETITION";

export type KgrStatus =
  | "AVAILABLE"
  | "NOT_CHECKED"
  | "MISSING_VOLUME"
  | "ZERO_VOLUME"
  | "INVALID_VOLUME"
  | "OUTSIDE_TRADITIONAL_RANGE"
  | "MISSING_ALLINTITLE_COUNT"
  | "INVALID_COUNT"
  | "UNVERIFIED_COUNT"
  | "QUERY_MISMATCH"
  | "MARKET_MISMATCH"
  | "STALE"
  | "PROVIDER_DISABLED"
  | "AUTH_REQUIRED"
  | "BUDGET_EXHAUSTED"
  | "BILLING_UNCERTAIN"
  | "RATE_LIMITED"
  | "PROVIDER_ERROR";

export type KgrConfidence = "high" | "medium" | "low" | "unavailable";

export type KgrCacheStatus = "hit" | "miss" | "stored" | "stale";

export type KgrCountProvenance = {
  provider: string;
  outboundQuery: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
  searchEngine: "google";
  device: "desktop";
  observedAt: string | null;
  confidence: KgrConfidence;
  querySemanticsVersion: string;
};

export type KgrVolumeProvenance = {
  source: string | null;
  keyword: string;
  countryCode: string | null;
  locationCode: number;
  languageCode: string;
  observedAt: string | null;
  freshness: "fresh" | "aging" | "stale" | "missing";
};

export type KeywordKgrData = {
  status: KgrStatus;
  classification: KgrClassification | null;
  /** Unrounded ratio (`allintitleCount / monthlySearchVolume`). Never clamped to 100. */
  kgr: number | null;
  /** Presentation string rounded to 2 decimals. Never used for classification. */
  roundedKgr: string | null;
  allintitleCount: number | null;
  monthlySearchVolume: number | null;
  confidence: KgrConfidence;
  cacheStatus: KgrCacheStatus | null;
  isStale: boolean;
  reason: string | null;
  countProvenance: KgrCountProvenance | null;
  volumeProvenance: KgrVolumeProvenance | null;
};

const LOCATION_CODE_TO_COUNTRY: Record<number, string> = {
  2818: "eg",
  2682: "sa",
  2784: "ae",
  2840: "us",
  2826: "gb",
  2124: "ca",
  2036: "au",
  2276: "de",
  2250: "fr",
  2724: "es",
  2380: "it",
  2528: "nl",
  2414: "kw",
  2634: "qa",
  2048: "bh",
  2512: "om",
  2400: "jo",
  2422: "lb",
  2504: "ma",
  2788: "tn",
  2012: "dz",
  2368: "iq",
};

const COUNTRY_NAMES_BY_CODE: Record<string, string[]> = {
  eg: ["eg", "egypt", "مصر"],
  sa: ["sa", "saudi arabia", "ksa", "المملكة العربية السعودية", "السعودية"],
  ae: ["ae", "united arab emirates", "uae", "الإمارات العربية المتحدة"],
  us: ["us", "usa", "united states"],
  gb: ["gb", "uk", "united kingdom"],
};

export function locationCodeToCountryCode(locationCode: number): string | null {
  return LOCATION_CODE_TO_COUNTRY[locationCode] ?? null;
}

/**
 * Builds the exact unquoted Google `allintitle:` query without modifying Arabic characters.
 */
export function buildAllintitleQuery(keyword: string): string {
  const trimmed = keyword.normalize("NFC").trim();
  return `allintitle:${trimmed}`;
}

export function isCompatibleLanguage(
  requestedLang: string,
  observedLang: string | null | undefined,
): boolean {
  if (!observedLang) return false;
  const req = requestedLang.trim().toLowerCase();
  const obs = observedLang.trim().toLowerCase();
  if (!req || !obs) return false;
  if (req === obs) return true;
  // Accept regional tags like `ar-SA` or `ar-EG` when requesting base `ar`.
  const reqBase = req.split("-")[0];
  const obsBase = obs.split("-")[0];
  return Boolean(reqBase && reqBase === obsBase);
}

export function isCompatibleCountry(
  expectedCountryCode: string,
  observedCountryCode: string | null | undefined,
  observedCountryName?: string | null,
): boolean {
  const expected = expectedCountryCode.trim().toLowerCase();
  if (!expected) return false;
  const code = observedCountryCode?.trim().toLowerCase() ?? null;
  const name = observedCountryName?.trim().toLowerCase() ?? null;
  if (!code && !name) return false;
  if (code && code !== expected) return false;
  if (name) {
    const knownNames = COUNTRY_NAMES_BY_CODE[expected];
    if (knownNames && !knownNames.includes(name)) return false;
  }
  return true;
}

type ParsedSafeInt =
  | { kind: "ok"; value: number }
  | { kind: "missing" }
  | { kind: "invalid"; reason: string };

function parseSafeNonNegativeInt(value: unknown): ParsedSafeInt {
  if (value === null || value === undefined) return { kind: "missing" };
  if (typeof value !== "number")
    return { kind: "invalid", reason: "NOT_A_NUMBER" };
  if (!Number.isFinite(value)) return { kind: "invalid", reason: "NOT_FINITE" };
  if (!Number.isInteger(value))
    return { kind: "invalid", reason: "NOT_INTEGER" };
  if (value < 0) return { kind: "invalid", reason: "NEGATIVE" };
  if (!Number.isSafeInteger(value))
    return { kind: "invalid", reason: "UNSAFE_INTEGER" };
  return { kind: "ok", value };
}

export function classifyKgrRatio(ratio: number): KgrClassification {
  if (ratio <= KGR_GOLDEN_MAX_INCLUSIVE) return "GOLDEN";
  if (ratio <= KGR_MODERATE_MAX_INCLUSIVE) return "MODERATE";
  return "HIGH_COMPETITION";
}

export function formatKgrDisplay(
  ratio: number | null | undefined,
): string | null {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio))
    return null;
  return ratio.toFixed(2);
}

export type CalculateKgrInput = {
  allintitleCount: unknown;
  monthlySearchVolume: unknown;
  /** Explicit terminal/operational status from count retrieval if count could not be verified. */
  countStatus?: KgrStatus | null;
  countReason?: string | null;
  countStale?: boolean;
  volumeFreshness?: "fresh" | "aging" | "stale" | "missing";
  expectedCountryCode?: string | null;
  expectedLocationCode?: number | null;
  expectedLanguageCode?: string | null;
  countProvenance?: KgrCountProvenance | null;
  volumeProvenance?: KgrVolumeProvenance | null;
  cacheStatus?: KgrCacheStatus | null;
};

type BaseKgrMeta = {
  cacheStatus: KgrCacheStatus | null;
  isStale: boolean;
  countProvenance: KgrCountProvenance | null;
  volumeProvenance: KgrVolumeProvenance | null;
};

function unavailableKgr(
  baseMeta: BaseKgrMeta,
  status: KgrStatus,
  reason: string | null,
  opts?: {
    allintitleCount?: number | null;
    monthlySearchVolume?: number | null;
    confidence?: KgrConfidence;
  },
): KeywordKgrData {
  return {
    ...baseMeta,
    status,
    classification: null,
    kgr: null,
    roundedKgr: null,
    allintitleCount: opts?.allintitleCount ?? null,
    monthlySearchVolume: opts?.monthlySearchVolume ?? null,
    confidence: opts?.confidence ?? "unavailable",
    reason,
  };
}

function validateProvenanceContext(
  input: CalculateKgrInput,
  baseMeta: BaseKgrMeta,
): KeywordKgrData | null {
  const { countProvenance, volumeProvenance } = baseMeta;
  if (countProvenance) {
    if (
      input.expectedLocationCode != null &&
      countProvenance.locationCode !== input.expectedLocationCode
    ) {
      return unavailableKgr(
        baseMeta,
        "MARKET_MISMATCH",
        "COUNT_LOCATION_MISMATCH",
      );
    }
    if (
      input.expectedCountryCode &&
      !isCompatibleCountry(
        input.expectedCountryCode,
        countProvenance.countryCode,
      )
    ) {
      return unavailableKgr(
        baseMeta,
        "MARKET_MISMATCH",
        "COUNT_COUNTRY_MISMATCH",
      );
    }
    if (
      input.expectedLanguageCode &&
      !isCompatibleLanguage(
        input.expectedLanguageCode,
        countProvenance.languageCode,
      )
    ) {
      return unavailableKgr(
        baseMeta,
        "MARKET_MISMATCH",
        "COUNT_LANGUAGE_MISMATCH",
      );
    }
  }
  if (volumeProvenance) {
    if (
      input.expectedLocationCode != null &&
      volumeProvenance.locationCode !== input.expectedLocationCode
    ) {
      return unavailableKgr(
        baseMeta,
        "MARKET_MISMATCH",
        "VOLUME_LOCATION_MISMATCH",
      );
    }
    if (
      input.expectedLanguageCode &&
      !isCompatibleLanguage(
        input.expectedLanguageCode,
        volumeProvenance.languageCode,
      )
    ) {
      return unavailableKgr(
        baseMeta,
        "MARKET_MISMATCH",
        "VOLUME_LANGUAGE_MISMATCH",
      );
    }
  }
  return null;
}

export function calculateKgr(input: CalculateKgrInput): KeywordKgrData {
  const countProvenance = input.countProvenance ?? null;
  const volumeProvenance = input.volumeProvenance ?? null;
  const baseMeta: BaseKgrMeta = {
    cacheStatus: input.cacheStatus ?? null,
    isStale: Boolean(input.countStale) || input.volumeFreshness === "stale",
    countProvenance,
    volumeProvenance,
  };

  const mismatch = validateProvenanceContext(input, baseMeta);
  if (mismatch) return mismatch;

  const volPreview = parseSafeNonNegativeInt(input.monthlySearchVolume);
  const safeVol = volPreview.kind === "ok" ? volPreview.value : null;

  if (input.countStatus && input.countStatus !== "AVAILABLE") {
    return unavailableKgr(
      baseMeta,
      input.countStatus,
      input.countReason ?? input.countStatus,
      { monthlySearchVolume: safeVol },
    );
  }

  const parsedCount = parseSafeNonNegativeInt(input.allintitleCount);
  if (parsedCount.kind === "missing") {
    return unavailableKgr(
      baseMeta,
      "MISSING_ALLINTITLE_COUNT",
      input.countReason ?? "COUNT_ABSENT",
      { monthlySearchVolume: safeVol },
    );
  }
  if (parsedCount.kind === "invalid") {
    return unavailableKgr(baseMeta, "INVALID_COUNT", parsedCount.reason, {
      monthlySearchVolume: safeVol,
    });
  }

  if (baseMeta.isStale) {
    return unavailableKgr(
      baseMeta,
      "STALE",
      input.countStale ? "STALE_COUNT_OBSERVATION" : "STALE_VOLUME_OBSERVATION",
      {
        allintitleCount: parsedCount.value,
        monthlySearchVolume: safeVol,
        confidence: countProvenance?.confidence ?? "unavailable",
      },
    );
  }

  if (input.volumeFreshness === "missing" || volPreview.kind === "missing") {
    return unavailableKgr(baseMeta, "MISSING_VOLUME", "VOLUME_ABSENT", {
      allintitleCount: parsedCount.value,
      confidence: countProvenance?.confidence ?? "medium",
    });
  }
  if (volPreview.kind === "invalid") {
    return unavailableKgr(baseMeta, "INVALID_VOLUME", volPreview.reason, {
      allintitleCount: parsedCount.value,
      confidence: countProvenance?.confidence ?? "medium",
    });
  }
  if (volPreview.value === 0) {
    return unavailableKgr(baseMeta, "ZERO_VOLUME", "VOLUME_ZERO", {
      allintitleCount: parsedCount.value,
      monthlySearchVolume: 0,
      confidence: countProvenance?.confidence ?? "medium",
    });
  }
  if (volPreview.value > KGR_TRADITIONAL_VOLUME_MAX) {
    return unavailableKgr(
      baseMeta,
      "OUTSIDE_TRADITIONAL_RANGE",
      "VOLUME_ABOVE_250",
      {
        allintitleCount: parsedCount.value,
        monthlySearchVolume: volPreview.value,
        confidence: countProvenance?.confidence ?? "medium",
      },
    );
  }

  const ratio = parsedCount.value / volPreview.value;
  return {
    ...baseMeta,
    status: "AVAILABLE",
    classification: classifyKgrRatio(ratio),
    kgr: ratio,
    roundedKgr: formatKgrDisplay(ratio),
    allintitleCount: parsedCount.value,
    monthlySearchVolume: volPreview.value,
    confidence: countProvenance?.confidence ?? "medium",
    reason: null,
  };
}

export function matchesGoldenOpportunitiesPreset(
  row: {
    keywordDifficulty?: number | null;
    searchVolume?: number | null;
    kgr?: KeywordKgrData | null;
  },
  preset: {
    maxKd: number;
    maxKgr: number;
    minVolume: number;
    maxVolume: number;
  } = GOLDEN_OPPORTUNITIES_PRESET,
): boolean {
  if (row.keywordDifficulty == null || row.keywordDifficulty > preset.maxKd)
    return false;
  if (
    row.searchVolume == null ||
    row.searchVolume < preset.minVolume ||
    row.searchVolume > preset.maxVolume
  ) {
    return false;
  }
  if (!row.kgr || row.kgr.status !== "AVAILABLE" || row.kgr.kgr === null)
    return false;
  return row.kgr.kgr <= preset.maxKgr;
}
