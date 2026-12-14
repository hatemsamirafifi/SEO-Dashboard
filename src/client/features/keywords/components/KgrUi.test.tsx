import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/serverFunctions/kgr", () => ({
  getCachedKgrHydrationFn: vi.fn(),
  previewKgrEnrichmentFn: vi.fn(),
  executeKgrEnrichmentFn: vi.fn(),
}));

import { calculateKgr, type KeywordKgrData } from "@/shared/kgr";
import {
  normalizeVolumeProviderDisplay,
  normalizeVolumeProviderSource,
} from "@/shared/kgr-volume-provenance";
import {
  KEYWORD_RESEARCH_HEADERS,
  keywordResearchExportRow,
} from "@/client/features/keywords/state/keywordControllerActions";
import {
  SAVED_KEYWORD_EXPORT_HEADERS,
  savedKeywordExportRow,
} from "@/client/features/saved-keywords/savedKeywordsUtils";
import {
  enrichRowsWithKgr,
  enrichSeedOverviewWithKgr,
} from "@/client/features/keywords/hooks/useKgrEnrichment";
import type { KeywordResearchRow, SavedKeywordRow } from "@/types/keywords";
import { KgrCell } from "./KgrCell";
import { KgrOverviewCard } from "./KgrOverviewCard";
import { CheckKgrModal } from "./CheckKgrModal";

const egProvenance = {
  provider: "brightdata",
  outboundQuery: "allintitle:لاندسكيب",
  countryCode: "eg",
  locationCode: 2818,
  languageCode: "ar",
  searchEngine: "google" as const,
  device: "desktop" as const,
  observedAt: "2026-12-07T00:00:00.000Z",
  confidence: "medium" as const,
  querySemanticsVersion: "v1-unquoted-allintitle",
};

describe("KGR UI components and CSV export", () => {
  it("renders GOLDEN, MODERATE, HIGH_COMPETITION, OUTSIDE_TRADITIONAL_RANGE, UNVERIFIED_COUNT, STALE, and NOT_CHECKED states with LTR bidi ratios", () => {
    const golden = calculateKgr({
      allintitleCount: 0,
      monthlySearchVolume: 100,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
    });
    const goldenHtml = renderToStaticMarkup(
      <KgrCell keyword="لاندسكيب" kgr={golden} onCheckKgr={vi.fn()} />,
    );
    expect(goldenHtml).toContain('dir="ltr"');
    expect(goldenHtml).toContain("0.00");
    expect(goldenHtml).toContain("Golden");
    expect(goldenHtml).toContain('data-kgr-classification="GOLDEN"');

    const moderate = calculateKgr({
      allintitleCount: 75,
      monthlySearchVolume: 160,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
    });
    const moderateHtml = renderToStaticMarkup(
      <KgrCell keyword="لاندسكيب" kgr={moderate} />,
    );
    expect(moderateHtml).toContain("0.47");
    expect(moderateHtml).toContain("Moderate");
    expect(moderateHtml).toContain("not a Google ranking factor");

    const high = calculateKgr({
      allintitleCount: 291,
      monthlySearchVolume: 90,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
    });
    expect(
      renderToStaticMarkup(<KgrCell keyword="شركات لاند سكيب" kgr={high} />),
    ).toContain("3.23");

    const outside = calculateKgr({
      allintitleCount: 50,
      monthlySearchVolume: 400,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
    });
    expect(
      renderToStaticMarkup(<KgrCell keyword="big volume" kgr={outside} />),
    ).toContain("Vol &gt; 250");

    const unverified: KeywordKgrData = calculateKgr({
      allintitleCount: null,
      monthlySearchVolume: 170,
      countStatus: "UNVERIFIED_COUNT",
      countReason: "EMPTY_HTTP_200_BODY",
      countProvenance: egProvenance,
    });
    expect(
      renderToStaticMarkup(
        <KgrCell keyword="نجيل صناعي للحوائط" kgr={unverified} />,
      ),
    ).toContain("Unverified");

    const stale = calculateKgr({
      allintitleCount: 20,
      monthlySearchVolume: 100,
      countStale: true,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
    });
    expect(
      renderToStaticMarkup(<KgrCell keyword="stale kw" kgr={stale} />),
    ).toContain("Stale");

    const notCheckedHtml = renderToStaticMarkup(
      <KgrCell keyword="unchecked kw" kgr={null} onCheckKgr={vi.fn()} />,
    );
    expect(notCheckedHtml).toContain('data-kgr-status="NOT_CHECKED"');
    expect(notCheckedHtml).toContain("Check");
  });

  it("renders KgrOverviewCard clearly separate from KD with heuristic disclaimer", () => {
    const kgr = calculateKgr({
      allintitleCount: 63,
      monthlySearchVolume: 210,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: {
        ...egProvenance,
        outboundQuery: "allintitle:تكلفة إنشاء ملعب خماسي",
      },
      volumeProvenance: {
        source: "mangools",
        keyword: "تكلفة إنشاء ملعب خماسي",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        observedAt: "2026-12-01T00:00:00.000Z",
        freshness: "fresh",
      },
      cacheStatus: "stored",
    });
    const html = renderToStaticMarkup(
      <dl>
        <KgrOverviewCard
          keyword="تكلفة إنشاء ملعب خماسي"
          kgr={kgr}
          searchVolume={210}
          onCheckKgr={vi.fn()}
        />
      </dl>,
    );
    expect(html).toContain("Keyword Golden Ratio (KGR)");
    expect(html).toContain("0.30");
    expect(html).toContain("Moderate");
    expect(html).toContain("allintitle:");
    expect(html).toContain("63");
    expect(html).toContain("Separate from KD");
    expect(html).toContain("not a Google ranking factor");
    expect(html).toContain("volume: mangools");
    expect(html).toContain("fresh");
    expect(html).toContain("cache: stored");
  });

  it("surfaces count/volume provenance and cache freshness in KgrCell and KgrOverviewCard", () => {
    const kgr = calculateKgr({
      allintitleCount: 63,
      monthlySearchVolume: 210,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
      volumeProvenance: {
        source: "seranking",
        keyword: "لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        observedAt: "2026-12-01T00:00:00.000Z",
        freshness: "aging",
      },
      cacheStatus: "hit",
    });
    const cellHtml = renderToStaticMarkup(
      <KgrCell keyword="لاندسكيب" kgr={kgr} />,
    );
    expect(cellHtml).toContain("Count provider: brightdata");
    expect(cellHtml).toContain("Count observed: 2026-12-07T00:00:00.000Z");
    expect(cellHtml).toContain("Volume provider: seranking");
    expect(cellHtml).toContain("freshness: aging");
    expect(cellHtml).toContain("Volume observed: 2026-12-01T00:00:00.000Z");
    expect(cellHtml).toContain("Cache: hit");
    expect(cellHtml).toContain("not a Google ranking factor");

    const cardHtml = renderToStaticMarkup(
      <dl>
        <KgrOverviewCard
          keyword="لاندسكيب"
          kgr={kgr}
          searchVolume={210}
          onCheckKgr={vi.fn()}
        />
      </dl>,
    );
    expect(cardHtml).toContain("volume: seranking");
    expect(cardHtml).toContain("aging");
    expect(cardHtml).toContain("cache: hit");

    const stale = calculateKgr({
      allintitleCount: 20,
      monthlySearchVolume: 100,
      countStale: true,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
      cacheStatus: "stale",
    });
    const staleCellHtml = renderToStaticMarkup(
      <KgrCell keyword="stale kw" kgr={stale} />,
    );
    expect(staleCellHtml).toContain("Cache: stale");
    expect(staleCellHtml).toContain("Stale warning");

    const staleCardHtml = renderToStaticMarkup(
      <dl>
        <KgrOverviewCard
          keyword="stale kw"
          kgr={stale}
          searchVolume={100}
          onCheckKgr={vi.fn()}
        />
      </dl>,
    );
    expect(staleCardHtml).toContain("cache: stale");
  });

  it("never renders a storage table name as the volume provider — UNKNOWN or the verified upstream provider only", () => {
    // Storage locations are never upstream providers.
    expect(
      normalizeVolumeProviderSource("keyword_metrics", { hasVolume: true }),
    ).toBe("UNKNOWN");
    expect(
      normalizeVolumeProviderSource("keyword_metrics", { hasVolume: false }),
    ).toBeNull();
    expect(normalizeVolumeProviderDisplay("keyword_metrics")).toBe("UNKNOWN");
    // Verified upstream providers are preserved truthfully.
    expect(normalizeVolumeProviderDisplay("mangools")).toBe("mangools");
    expect(normalizeVolumeProviderDisplay("google_ads_planner")).toBe(
      "google_ads_planner",
    );
    expect(normalizeVolumeProviderDisplay("seranking")).toBe("seranking");
    expect(normalizeVolumeProviderDisplay(null)).toBe("");

    // A provenance source of "keyword_metrics" renders as UNKNOWN in the
    // KgrCell tooltip and the KgrOverviewCard provenance line.
    const storageSourced = calculateKgr({
      allintitleCount: 75,
      monthlySearchVolume: 160,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
      volumeProvenance: {
        source: "keyword_metrics",
        keyword: "لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        observedAt: "2026-12-01T00:00:00.000Z",
        freshness: "fresh",
      },
      cacheStatus: "stored",
    });
    const cellHtml = renderToStaticMarkup(
      <KgrCell keyword="لاندسكيب" kgr={storageSourced} />,
    );
    expect(cellHtml).toContain("Volume provider: UNKNOWN");
    expect(cellHtml).not.toContain("keyword_metrics");

    const cardHtml = renderToStaticMarkup(
      <dl>
        <KgrOverviewCard
          keyword="لاندسكيب"
          kgr={storageSourced}
          searchVolume={160}
          onCheckKgr={vi.fn()}
        />
      </dl>,
    );
    expect(cardHtml).toContain("volume: UNKNOWN");
    expect(cardHtml).not.toContain("keyword_metrics");

    // Verified upstream provenance renders the provider name truthfully.
    const mangoolsSourced = calculateKgr({
      allintitleCount: 75,
      monthlySearchVolume: 160,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
      volumeProvenance: {
        source: "mangools",
        keyword: "لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
        observedAt: "2026-12-01T00:00:00.000Z",
        freshness: "fresh",
      },
      cacheStatus: "stored",
    });
    expect(
      renderToStaticMarkup(
        <KgrCell keyword="لاندسكيب" kgr={mangoolsSourced} />,
      ),
    ).toContain("Volume provider: mangools");
    expect(
      renderToStaticMarkup(
        <dl>
          <KgrOverviewCard
            keyword="لاندسكيب"
            kgr={mangoolsSourced}
            searchVolume={160}
            onCheckKgr={vi.fn()}
          />
        </dl>,
      ),
    ).toContain("volume: mangools");
  });

  it("renders CheckKgrModal dialog with RTL-compatible markup and preview title", () => {
    const html = renderToStaticMarkup(
      <div dir="rtl">
        <CheckKgrModal
          isOpen={true}
          onClose={vi.fn()}
          projectId="proj_1"
          locationCode={2818}
          languageCode="ar"
          items={[{ keyword: "لاندسكيب", searchVolume: 160 }]}
          onSuccess={vi.fn()}
        />
      </div>,
    );
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("Check Keyword Golden Ratio (KGR)");
    expect(html).toContain("Confirm KGR Check (0 req)");
  });

  it("hydrates rows and seedOverview with KGR map without mutating KD", () => {
    const row: KeywordResearchRow = {
      keyword: "لاندسكيب",
      searchVolume: 160,
      trend: [],
      keywordDifficulty: 18,
      cpc: 0.4,
      competition: 0.2,
      intent: "commercial",
    };
    const kgr = calculateKgr({
      allintitleCount: 75,
      monthlySearchVolume: 160,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
    });
    const map = new Map([["لاندسكيب", kgr]]);
    const hydrated = enrichRowsWithKgr([row], map);
    expect(hydrated[0].keywordDifficulty).toBe(18);
    expect(hydrated[0].kgr?.kgr).toBeCloseTo(0.46875);

    const overview = enrichSeedOverviewWithKgr(
      {
        keyword: "لاندسكيب",
        exactMatchFound: true,
        metricsStatus: "available",
        row,
      },
      map,
    );
    expect(overview?.row?.kgr?.classification).toBe("MODERATE");
  });

  it("exports all 10 KGR CSV columns with verified explicit 0 and blank unavailable metrics", () => {
    const zeroKgr = calculateKgr({
      allintitleCount: 0,
      monthlySearchVolume: 100,
      expectedCountryCode: "eg",
      expectedLocationCode: 2818,
      expectedLanguageCode: "ar",
      countProvenance: egProvenance,
    });
    const unverifiedKgr = calculateKgr({
      allintitleCount: null,
      monthlySearchVolume: 170,
      countStatus: "UNVERIFIED_COUNT",
      countReason: "EMPTY_HTTP_200_BODY",
      countProvenance: egProvenance,
    });

    const kgrColumns = [
      "KGR",
      "KGR Classification",
      "KGR Status",
      "Allintitle Count",
      "Count Provider",
      "Count Observed At",
      "Volume Provider",
      "Volume Observed At",
      "KGR Confidence",
      "KGR Outbound Query",
    ];
    // Research CSV: 14 legacy/currency columns then the 10 KGR columns.
    expect(KEYWORD_RESEARCH_HEADERS).toHaveLength(24);
    expect(KEYWORD_RESEARCH_HEADERS.slice(14, 24)).toEqual(kgrColumns);
    // Saved-keywords CSV aligns 1-to-1 with the same KGR columns.
    expect(SAVED_KEYWORD_EXPORT_HEADERS).toHaveLength(18);
    expect(SAVED_KEYWORD_EXPORT_HEADERS.slice(6, 16)).toEqual(kgrColumns);

    const verifiedRow: KeywordResearchRow = {
      keyword: "zero allintitle",
      searchVolume: 100,
      trend: [],
      keywordDifficulty: 10,
      cpc: 0.5,
      competition: 0.1,
      intent: "commercial",
      kgr: zeroKgr,
    };
    const unverifiedRow: KeywordResearchRow = {
      keyword: "نجيل صناعي للحوائط",
      searchVolume: 170,
      trend: [],
      keywordDifficulty: 15,
      cpc: 0.5,
      competition: 0.2,
      intent: "commercial",
      attribution: [
        {
          source: "seranking",
          keyword: "نجيل صناعي للحوائط",
          observedAt: "2026-12-06T00:00:00.000Z",
          cacheStatus: "hit",
          confidence: "observed",
        },
      ],
      kgr: unverifiedKgr,
    };

    const verifiedCsv = keywordResearchExportRow(verifiedRow);
    expect(verifiedCsv.length).toBe(KEYWORD_RESEARCH_HEADERS.length);
    expect(verifiedCsv[14]).toBe(0); // KGR: explicit verified 0
    expect(verifiedCsv[15]).toBe("GOLDEN");
    expect(verifiedCsv[16]).toBe("AVAILABLE");
    expect(verifiedCsv[17]).toBe(0); // Allintitle Count: explicit verified 0
    expect(verifiedCsv[18]).toBe("brightdata");
    expect(verifiedCsv[19]).toBe("2026-12-07T00:00:00.000Z");
    expect(verifiedCsv[20]).toBe(""); // no volume provenance or attribution
    expect(verifiedCsv[21]).toBe("");
    expect(verifiedCsv[22]).toBe("medium");
    expect(verifiedCsv[23]).toBe("allintitle:لاندسكيب");

    const unverifiedCsv = keywordResearchExportRow(unverifiedRow);
    expect(unverifiedCsv.length).toBe(KEYWORD_RESEARCH_HEADERS.length);
    expect(unverifiedCsv[14]).toBe(""); // unavailable KGR stays blank, never 0
    expect(unverifiedCsv[15]).toBe("");
    expect(unverifiedCsv[16]).toBe("UNVERIFIED_COUNT");
    expect(unverifiedCsv[17]).toBe("");
    expect(unverifiedCsv[18]).toBe("brightdata");
    expect(unverifiedCsv[19]).toBe("2026-12-07T00:00:00.000Z");
    expect(unverifiedCsv[20]).toBe("seranking"); // attribution fallback
    expect(unverifiedCsv[21]).toBe("2026-12-06T00:00:00.000Z");
    expect(unverifiedCsv[22]).toBe("unavailable");
    expect(unverifiedCsv[23]).toBe("allintitle:لاندسكيب");

    const savedVerifiedRow: SavedKeywordRow = {
      id: "sk_2",
      projectId: "proj_1",
      keyword: "zero allintitle",
      locationCode: 2818,
      languageCode: "ar",
      createdAt: "2026-12-07T00:00:00.000Z",
      searchVolume: 100,
      cpc: 0.5,
      competition: 0.1,
      keywordDifficulty: 10,
      intent: "commercial",
      monthlySearches: [],
      fetchedAt: "2026-12-07T00:00:00.000Z",
      tags: [],
      kgr: zeroKgr,
    };
    const savedVerifiedCsv = savedKeywordExportRow(savedVerifiedRow);
    expect(savedVerifiedCsv.length).toBe(SAVED_KEYWORD_EXPORT_HEADERS.length);
    const savedIdx = (name: string) =>
      SAVED_KEYWORD_EXPORT_HEADERS.indexOf(name);
    expect(savedVerifiedCsv[savedIdx("KGR")]).toBe(0);
    expect(savedVerifiedCsv[savedIdx("KGR Classification")]).toBe("GOLDEN");
    expect(savedVerifiedCsv[savedIdx("KGR Status")]).toBe("AVAILABLE");
    expect(savedVerifiedCsv[savedIdx("Allintitle Count")]).toBe(0);
    expect(savedVerifiedCsv[savedIdx("Count Provider")]).toBe("brightdata");
    expect(savedVerifiedCsv[savedIdx("Count Observed At")]).toBe(
      "2026-12-07T00:00:00.000Z",
    );
    // No planner estimate and no verified upstream provenance: the stored
    // volume reports UNKNOWN truthfully — never the keyword_metrics table.
    expect(savedVerifiedCsv[savedIdx("Volume Provider")]).toBe("UNKNOWN");
    expect(savedVerifiedCsv[savedIdx("Volume Observed At")]).toBe(
      "2026-12-07T00:00:00.000Z",
    );
    expect(savedVerifiedCsv[savedIdx("KGR Confidence")]).toBe("medium");
    expect(savedVerifiedCsv[savedIdx("KGR Outbound Query")]).toBe(
      "allintitle:لاندسكيب",
    );
    expect(savedVerifiedCsv[savedIdx("Tags")]).toBe("");
    expect(savedVerifiedCsv[savedIdx("Fetched At")]).toBe(
      "2026-12-07T00:00:00.000Z",
    );

    const savedRow: SavedKeywordRow = {
      id: "sk_1",
      projectId: "proj_1",
      keyword: "نجيل صناعي للحوائط",
      locationCode: 2818,
      languageCode: "ar",
      createdAt: "2026-12-07T00:00:00.000Z",
      searchVolume: 170,
      cpc: 0.5,
      competition: 0.2,
      keywordDifficulty: 15,
      intent: "commercial",
      monthlySearches: [],
      fetchedAt: "2026-12-07T00:00:00.000Z",
      tags: [],
      googleAdsPlanner: {
        canonicalKeyword: "نجيل صناعي للحوائط",
        isCanonical: true,
        sharedEstimate: false,
        searchVolume: 170,
        cpc: 0.5,
        lowTopOfPageBid: 0.2,
        highTopOfPageBid: 0.9,
        competitionLevel: "MEDIUM",
        competitionIndex: 40,
        currencyCode: "EGP",
        fetchedAt: "2026-12-05T00:00:00.000Z",
        monthlySearches: [],
      },
      kgr: unverifiedKgr,
    };
    const savedCsv = savedKeywordExportRow(savedRow);
    expect(savedCsv.length).toBe(SAVED_KEYWORD_EXPORT_HEADERS.length);
    expect(savedCsv[savedIdx("KGR")]).toBe("");
    expect(savedCsv[savedIdx("KGR Classification")]).toBe("");
    expect(savedCsv[savedIdx("KGR Status")]).toBe("UNVERIFIED_COUNT");
    expect(savedCsv[savedIdx("Allintitle Count")]).toBe("");
    expect(savedCsv[savedIdx("Count Provider")]).toBe("brightdata");
    expect(savedCsv[savedIdx("Count Observed At")]).toBe(
      "2026-12-07T00:00:00.000Z",
    );
    // Stored planner estimate wins over the generic keyword_metrics fallback.
    expect(savedCsv[savedIdx("Volume Provider")]).toBe("google_ads_planner");
    expect(savedCsv[savedIdx("Volume Observed At")]).toBe(
      "2026-12-05T00:00:00.000Z",
    );
    expect(savedCsv[savedIdx("KGR Confidence")]).toBe("unavailable");
    expect(savedCsv[savedIdx("KGR Outbound Query")]).toBe(
      "allintitle:لاندسكيب",
    );
    expect(savedCsv[savedIdx("Tags")]).toBe("");
    expect(savedCsv[savedIdx("Fetched At")]).toBe("2026-12-07T00:00:00.000Z");
  });
});
