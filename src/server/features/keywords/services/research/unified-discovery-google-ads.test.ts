import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const mocks = vi.hoisted(() => ({
  getByProjectId: vi.fn(),
  getKeywordGroupMatches: vi.fn(),
}));

vi.mock(
  "@/server/features/google-ads/repositories/GoogleAdsConnectionRepository",
  () => ({
    GoogleAdsConnectionRepository: { getByProjectId: mocks.getByProjectId },
  }),
);
vi.mock(
  "@/server/features/google-ads/repositories/GoogleAdsPlannerKeywordRepository",
  () => ({
    GoogleAdsPlannerKeywordRepository: {
      getKeywordGroupMatches: mocks.getKeywordGroupMatches,
    },
  }),
);

import type { GoogleAdsPlannerStoredGroup } from "@/server/features/google-ads/repositories/GoogleAdsPlannerKeywordRepository";
import { mergeStoredGoogleAdsPlannerMetricsIntoMap } from "./unified-discovery-google-ads";
import { ensureUnifiedItem } from "./unified-discovery-sources";

describe("mergeStoredGoogleAdsPlannerMetricsIntoMap (offline stored Planner hydration)", () => {
  beforeEach(() => {
    mocks.getByProjectId.mockReset();
    mocks.getKeywordGroupMatches.mockReset();
  });

  it("preserves existing SE Ranking/Mangools values, surfaces close-variant sharedEstimate, and preserves 0 vs null", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    mocks.getByProjectId.mockResolvedValue({ customerId: "1234567890" });

    const canonicalGroup: GoogleAdsPlannerStoredGroup = {
      sourceFetchedAt: "2026-11-20T00:00:00.000Z",
      currencyCode: "EGP",
      record: {
        keyword: "إنشاء ملاعب صناعية",
        avgMonthlySearches: 320,
        competition: "MEDIUM",
        competitionIndex: 45,
        lowTopOfPageBidMicros: 2_500_000,
        highTopOfPageBidMicros: 8_000_000,
        monthlySearchVolumes: [],
        averageCpcMicros: null,
        closeVariants: [],
      },
    };
    const zeroGroup: GoogleAdsPlannerStoredGroup = {
      sourceFetchedAt: "2026-11-20T00:00:00.000Z",
      currencyCode: "EGP",
      record: {
        keyword: "كلمة صفرية",
        avgMonthlySearches: 0,
        competition: "LOW",
        competitionIndex: 0,
        lowTopOfPageBidMicros: null,
        highTopOfPageBidMicros: null,
        monthlySearchVolumes: [],
        averageCpcMicros: null,
        closeVariants: [],
      },
    };

    mocks.getKeywordGroupMatches.mockResolvedValue({
      canonical: new Map<string, GoogleAdsPlannerStoredGroup>([
        ["إنشاء ملاعب صناعية", canonicalGroup],
        ["كلمة صفرية", zeroGroup],
      ]),
      variants: new Map<string, GoogleAdsPlannerStoredGroup>([
        ["انشاء ملاعب صناعية", canonicalGroup],
      ]),
    });

    const map = new Map();
    const withExistingOrganic = ensureUnifiedItem(
      map,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
    );
    withExistingOrganic.searchVolume = 190; // SE Ranking existing value
    withExistingOrganic.cpc = 0.42;
    withExistingOrganic.keywordDifficulty = 18;
    withExistingOrganic.metricSources = {
      searchVolume: "seranking",
      cpc: "seranking",
      keywordDifficulty: "mangools",
    };

    const variantMissingVol = ensureUnifiedItem(
      map,
      "انشاء ملاعب صناعية",
      2818,
      "ar",
    );
    const zeroMissingVol = ensureUnifiedItem(map, "كلمة صفرية", 2818, "ar");

    await mergeStoredGoogleAdsPlannerMetricsIntoMap(map, {
      organizationId: "org_1",
      projectId: "proj_1",
      locationCode: 2818,
      lang: "ar",
    });

    // Organic values MUST remain untouched; Google Ads exposed alongside separately:
    expect(withExistingOrganic.searchVolume).toBe(190);
    expect(withExistingOrganic.metricSources.searchVolume).toBe("seranking");
    expect(withExistingOrganic.keywordDifficulty).toBe(18);
    expect(withExistingOrganic.googleAdsMetrics).toEqual({
      avgMonthlySearches: 320,
      competition: "MEDIUM",
      competitionIndex: 45,
      lowTopOfPageBid: 2.5,
      highTopOfPageBid: 8,
      observedAt: "2026-11-20T00:00:00.000Z",
      sharedEstimate: false,
      canonicalConcept: "إنشاء ملاعب صناعية",
      currencyCode: "EGP",
    });

    // Close-variant keeps sharedEstimate: true & canonicalConcept:
    expect(variantMissingVol.searchVolume).toBe(320);
    expect(variantMissingVol.metricSources.searchVolume).toBe(
      "google_ads_planner",
    );
    expect(variantMissingVol.googleAdsMetrics?.sharedEstimate).toBe(true);
    expect(variantMissingVol.googleAdsMetrics?.canonicalConcept).toBe(
      "إنشاء ملاعب صناعية",
    );

    // Numeric 0 is preserved, not coerced to null:
    expect(zeroMissingVol.searchVolume).toBe(0);
    expect(zeroMissingVol.googleAdsMetrics?.competitionIndex).toBe(0);
    expect(zeroMissingVol.googleAdsMetrics?.lowTopOfPageBid).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
