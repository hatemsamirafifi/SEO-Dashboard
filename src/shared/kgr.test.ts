import { describe, expect, it } from "vitest";
import {
  GOLDEN_OPPORTUNITIES_PRESET,
  KGR_QUERY_SEMANTICS_VERSION,
  buildAllintitleQuery,
  calculateKgr,
  formatKgrDisplay,
  isCompatibleCountry,
  isCompatibleLanguage,
  locationCodeToCountryCode,
  matchesGoldenOpportunitiesPreset,
  type KgrCountProvenance,
  type KgrVolumeProvenance,
} from "./kgr";

const egCountProv: KgrCountProvenance = {
  provider: "brightdata",
  outboundQuery: "allintitle:لاندسكيب",
  countryCode: "eg",
  locationCode: 2818,
  languageCode: "ar",
  searchEngine: "google",
  device: "desktop",
  observedAt: "2026-12-07T15:11:03.687Z",
  confidence: "medium",
  querySemanticsVersion: KGR_QUERY_SEMANTICS_VERSION,
};

const egVolProv: KgrVolumeProvenance = {
  source: "mangools",
  keyword: "لاندسكيب",
  countryCode: "eg",
  locationCode: 2818,
  languageCode: "ar",
  observedAt: "2026-11-28T23:55:16.027Z",
  freshness: "fresh",
};

describe("shared KGR domain model", () => {
  it("treats explicit zero count as valid GOLDEN when volume is in range", () => {
    const res = calculateKgr({ allintitleCount: 0, monthlySearchVolume: 100 });
    expect(res.status).toBe("AVAILABLE");
    expect(res.classification).toBe("GOLDEN");
    expect(res.kgr).toBe(0);
    expect(res.roundedKgr).toBe("0.00");
  });

  it("never converts missing count or missing volume to zero", () => {
    const missingCount = calculateKgr({
      allintitleCount: null,
      monthlySearchVolume: 100,
    });
    expect(missingCount.status).toBe("MISSING_ALLINTITLE_COUNT");
    expect(missingCount.kgr).toBeNull();
    expect(missingCount.classification).toBeNull();

    const missingVol = calculateKgr({
      allintitleCount: 10,
      monthlySearchVolume: undefined,
    });
    expect(missingVol.status).toBe("MISSING_VOLUME");
    expect(missingVol.kgr).toBeNull();
  });

  it("rejects invalid counts and zero/negative/above-250 volumes", () => {
    expect(
      calculateKgr({ allintitleCount: -1, monthlySearchVolume: 100 }).status,
    ).toBe("INVALID_COUNT");
    expect(
      calculateKgr({ allintitleCount: 1.5, monthlySearchVolume: 100 }).status,
    ).toBe("INVALID_COUNT");
    expect(
      calculateKgr({ allintitleCount: Number.NaN, monthlySearchVolume: 100 })
        .status,
    ).toBe("INVALID_COUNT");
    expect(
      calculateKgr({
        allintitleCount: Number.MAX_SAFE_INTEGER + 1,
        monthlySearchVolume: 100,
      }).status,
    ).toBe("INVALID_COUNT");

    expect(
      calculateKgr({ allintitleCount: 10, monthlySearchVolume: 0 }).status,
    ).toBe("ZERO_VOLUME");
    expect(
      calculateKgr({ allintitleCount: 1, monthlySearchVolume: -100 }).status,
    ).toBe("INVALID_VOLUME");
    const over250 = calculateKgr({
      allintitleCount: 25,
      monthlySearchVolume: 251,
    });
    expect(over250.status).toBe("OUTSIDE_TRADITIONAL_RANGE");
    expect(over250.kgr).toBeNull();
  });

  it("applies inclusive boundaries and classifies strictly before rounding", () => {
    expect(
      calculateKgr({ allintitleCount: 25, monthlySearchVolume: 100 })
        .classification,
    ).toBe("GOLDEN");
    expect(
      calculateKgr({ allintitleCount: 26, monthlySearchVolume: 100 })
        .classification,
    ).toBe("MODERATE");
    expect(
      calculateKgr({ allintitleCount: 100, monthlySearchVolume: 100 })
        .classification,
    ).toBe("MODERATE");
    expect(
      calculateKgr({ allintitleCount: 101, monthlySearchVolume: 100 })
        .classification,
    ).toBe("HIGH_COMPETITION");

    // 63 / 248 = 0.254032... -> MODERATE even though 2dp rounds to 0.25
    const beforeRoundModerate = calculateKgr({
      allintitleCount: 63,
      monthlySearchVolume: 248,
    });
    expect(beforeRoundModerate.classification).toBe("MODERATE");
    expect(beforeRoundModerate.roundedKgr).toBe("0.25");

    // 249 / 248 = 1.00403... -> HIGH_COMPETITION even though 2dp rounds to 1.00
    const beforeRoundHigh = calculateKgr({
      allintitleCount: 249,
      monthlySearchVolume: 248,
    });
    expect(beforeRoundHigh.classification).toBe("HIGH_COMPETITION");
    expect(beforeRoundHigh.roundedKgr).toBe("1.00");
  });

  it("never clamps very large ratios to 100 or converts to percentages", () => {
    const huge = calculateKgr({
      allintitleCount: 5000,
      monthlySearchVolume: 10,
    });
    expect(huge.status).toBe("AVAILABLE");
    expect(huge.classification).toBe("HIGH_COMPETITION");
    expect(huge.kgr).toBe(500);
    expect(huge.roundedKgr).toBe("500.00");
    expect(formatKgrDisplay(1234.567)).toBe("1234.57");
  });

  it("enforces country mismatch, language compatibility, stale volume, and provenance preservation", () => {
    const mismatch = calculateKgr({
      allintitleCount: 10,
      monthlySearchVolume: 100,
      expectedLocationCode: 2682, // SA
      expectedCountryCode: "sa",
      countProvenance: egCountProv, // EG 2818
      volumeProvenance: egVolProv,
    });
    expect(mismatch.status).toBe("MARKET_MISMATCH");

    expect(isCompatibleLanguage("ar", "ar-SA")).toBe(true);
    expect(isCompatibleLanguage("ar", "ar")).toBe(true);
    expect(isCompatibleLanguage("ar", "en")).toBe(false);
    expect(isCompatibleCountry("sa", "SA", "المملكة العربية السعودية")).toBe(
      true,
    );
    expect(isCompatibleCountry("sa", "EG", "مصر")).toBe(false);
    expect(locationCodeToCountryCode(2818)).toBe("eg");
    expect(locationCodeToCountryCode(2682)).toBe("sa");

    const stale = calculateKgr({
      allintitleCount: 75,
      monthlySearchVolume: 160,
      volumeFreshness: "stale",
      countProvenance: egCountProv,
      volumeProvenance: { ...egVolProv, freshness: "stale" },
    });
    expect(stale.status).toBe("STALE");
    expect(stale.isStale).toBe(true);
    expect(stale.countProvenance).toEqual(egCountProv);
    expect(stale.volumeProvenance?.source).toBe("mangools");

    // Supplemental pilot verified math
    const supp1 = calculateKgr({
      allintitleCount: 75,
      monthlySearchVolume: 160,
      expectedLocationCode: 2818,
      expectedCountryCode: "eg",
      expectedLanguageCode: "ar",
      countProvenance: egCountProv,
      volumeProvenance: egVolProv,
    });
    expect(supp1.status).toBe("AVAILABLE");
    expect(supp1.kgr).toBe(0.46875);
    expect(supp1.roundedKgr).toBe("0.47");
    expect(supp1.classification).toBe("MODERATE");
    expect(supp1.confidence).toBe("medium");
  });

  it("preserves exact unquoted Arabic query semantics and Golden Opportunities preset", () => {
    expect(buildAllintitleQuery("إنشاء ملاعب صناعية")).toBe(
      "allintitle:إنشاء ملاعب صناعية",
    );
    expect(buildAllintitleQuery("  شركة إنشاء ملاعب صناعية  ")).not.toContain(
      '"',
    );

    const goldenKgr = calculateKgr({
      allintitleCount: 10,
      monthlySearchVolume: 100,
    });
    expect(
      matchesGoldenOpportunitiesPreset({
        keywordDifficulty: 20,
        searchVolume: 100,
        kgr: goldenKgr,
      }),
    ).toBe(true);

    // Null KD must not match preset (never coerced to 0)
    expect(
      matchesGoldenOpportunitiesPreset({
        keywordDifficulty: null,
        searchVolume: 100,
        kgr: goldenKgr,
      }),
    ).toBe(false);

    // Volume below 20 does not match default Golden Opportunities preset
    expect(
      matchesGoldenOpportunitiesPreset(
        {
          keywordDifficulty: 10,
          searchVolume: 10,
          kgr: calculateKgr({ allintitleCount: 1, monthlySearchVolume: 10 }),
        },
        GOLDEN_OPPORTUNITIES_PRESET,
      ),
    ).toBe(false);
  });
});
