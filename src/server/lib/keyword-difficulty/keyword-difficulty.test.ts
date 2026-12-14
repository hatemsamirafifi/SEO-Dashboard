import { describe, expect, it } from "vitest";
import {
  analyzeCachedSerpCompetition,
  assembleSeparatedKdEngines,
  assessSerpEvidenceQuality,
  buildOfflineCalibrationDataset,
  evaluateExperimentalKdModel,
  evaluateSharedUrlCreditEfficiency,
  extractConservativeRootDomain,
  extractExperimentalKdFeatures,
  normalizeMangoolsSerpForCompetition,
  normalizeRawSerpItemsForCompetition,
  normalizeUrlEvidenceKey,
  resolveDirectProviderKd,
} from "./index";
import type { MangoolsKdCalculationResult } from "@/server/lib/mangools/types";
import { VERIFIED_EGYPT_DESKTOP_FIXTURE } from "@/server/lib/mangools/fixtures/mangools-serp-fixture";
import { MangoolsClient } from "@/server/lib/mangools/client";

const FIXTURE_NOW = new Date("2026-11-30T12:00:00Z");

describe("URL Normalization for SERP evidence", () => {
  it("strips trailing slash on root domain, keeps http vs https separate, distinguishes subdomain/path/query", () => {
    const rootSlash = normalizeUrlEvidenceKey("https://GrassEgypt.com/");
    const rootNoSlash = normalizeUrlEvidenceKey("https://grassegypt.com");
    expect(rootSlash.valid).toBe(true);
    expect(rootSlash.canonicalUrl).toBe("https://grassegypt.com/");
    expect(rootSlash.canonicalUrl).toBe(rootNoSlash.canonicalUrl);
    expect(rootSlash.rootDomain).toBe("grassegypt.com");

    const httpRoot = normalizeUrlEvidenceKey("http://grassegypt.com/");
    expect(httpRoot.canonicalUrl).toBe("http://grassegypt.com/");
    expect(httpRoot.canonicalUrl).not.toBe(rootSlash.canonicalUrl);

    const sub = normalizeUrlEvidenceKey("https://blog.grassegypt.com/guide");
    expect(sub.canonicalUrl).toBe("https://blog.grassegypt.com/guide");
    expect(sub.rootDomain).toBe("grassegypt.com");

    const q1 = normalizeUrlEvidenceKey("https://site.com/p?id=1");
    const q2 = normalizeUrlEvidenceKey("https://site.com/p?id=2");
    const subPathSlash = normalizeUrlEvidenceKey("https://site.com/guide/");
    const subPathNoSlash = normalizeUrlEvidenceKey("https://site.com/guide");
    expect(q1.canonicalUrl).not.toBe(q2.canonicalUrl);
    expect(subPathSlash.canonicalUrl).not.toBe(subPathNoSlash.canonicalUrl);

    expect(extractConservativeRootDomain("www.example.co.uk")).toBe(
      "example.co.uk",
    );
  });

  it("rejects empty, null, and malformed URLs without fabricating hosts", () => {
    for (const bad of [
      "",
      "   ",
      null,
      undefined,
      "not a url",
      "javascript:alert(1)",
    ]) {
      const res = normalizeUrlEvidenceKey(bad);
      expect(res.valid).toBe(false);
      expect(res.canonicalUrl).toBeNull();
      expect(res.urlKind).toBe("missing_or_invalid");
    }
  });

  it("records urlKind and exactReturnedUrl verbatim without fabricating URL identity", () => {
    const root = normalizeUrlEvidenceKey("https://www.amazon.eg ");
    expect(root.valid).toBe(true);
    expect(root.urlKind).toBe("root_url");
    expect(root.exactReturnedUrl).toBe("https://www.amazon.eg");
    expect(root.canonicalUrl).toBe("https://www.amazon.eg/");

    // Root URL with a query string is a specific returned location.
    const rootWithQuery = normalizeUrlEvidenceKey(
      "https://site.example/?utm=1",
    );
    expect(rootWithQuery.urlKind).toBe("specific_page_url");
    expect(rootWithQuery.exactReturnedUrl).toBe(rootWithQuery.rawUrl);

    const page = normalizeUrlEvidenceKey(
      "https://www.niche.example/p/turf-20mm",
    );
    expect(page.urlKind).toBe("specific_page_url");
    expect(page.exactReturnedUrl).toBe("https://www.niche.example/p/turf-20mm");

    const malformed = normalizeUrlEvidenceKey("not a url");
    expect(malformed.urlKind).toBe("missing_or_invalid");
    expect(malformed.exactReturnedUrl).toBe("not a url");
    expect(malformed.canonicalUrl).toBeNull();
  });
});

describe("SERP Evidence Quality Gate", () => {
  it("cannot return high coverage when 10 organic items have only 9 valid URLs or missing RefDomains", () => {
    const items = Array.from({ length: 10 }, (_, idx) => ({
      rank: idx + 1,
      url: idx === 9 ? "" : `https://example-${idx}.com/page`,
      domain: idx === 9 ? "instagram.com" : `example-${idx}.com`,
      da: 20 + idx,
      pa: 18 + idx,
      lps: 25,
      refDomains: null,
    }));

    const quality = assessSerpEvidenceQuality({
      items,
      providerMeasuredAt: "2026-11-28T00:00:00Z",
      now: FIXTURE_NOW,
    });
    expect(quality.organicResultCount).toBe(10);
    expect(quality.validUrlCount).toBe(9);
    expect(quality.invalidOrMissingUrlCount).toBe(1);
    expect(quality.refDomainsCoverageCount).toBe(0);
    expect(quality.coverageCategory).not.toBe("high");
    expect(quality.missingMetricReasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining("RefDomains"),
        expect.stringContaining("URL"),
      ]),
    );
  });

  it("marks stale timestamps and incompatible scopes as degraded/insufficient", () => {
    const fullItems = Array.from({ length: 10 }, (_, idx) => ({
      rank: idx + 1,
      url: `https://site-${idx}.com/`,
      domain: `site-${idx}.com`,
      da: 30,
      pa: 25,
      lps: 20,
      refDomains: 15,
    }));

    const stale = assessSerpEvidenceQuality({
      items: fullItems,
      providerMeasuredAt: "2026-08-01T00:00:00Z",
      now: FIXTURE_NOW,
    });
    expect(stale.metricFreshness).toBe("stale");
    expect(stale.coverageCategory).toBe("partial");

    const wrongScope = assessSerpEvidenceQuality({
      items: fullItems,
      providerMeasuredAt: "2026-11-28T00:00:00Z",
      scopeCompatible: false,
      now: FIXTURE_NOW,
    });
    expect(wrongScope.coverageCategory).toBe("insufficient");
  });
});

describe("Mode C Competition Engine & Empty-URL Safeguards", () => {
  it("analyzes normalized Serper/DataForSEO SERPs without generating synthetic numeric KD or false weak social labels", () => {
    const raw = normalizeRawSerpItemsForCompetition({
      keyword: "عشب صناعي",
      providerHint: "serper",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      fetchedAt: "2026-11-25T10:00:00Z",
      items: [
        {
          rank: 1,
          type: "organic",
          title: "تركيب عشب صناعي في مصر",
          url: "https://grassegypt.com/",
          domain: "grassegypt.com",
        },
        {
          rank: 2,
          type: "organic",
          title: "أسعار العشب الصناعي",
          url: "https://grassegypt.com/",
          domain: "grassegypt.com",
        },
        {
          rank: 3,
          type: "organic",
          title: "Instagram Reels",
          url: "https://www.instagram.com/reel/123",
          domain: "instagram.com",
        },
        { rank: 4, title: "People also ask", url: "", type: "people_also_ask" },
      ],
    });

    const assessment = analyzeCachedSerpCompetition(raw, { now: FIXTURE_NOW });
    expect(assessment.mode).toBe("serp_competition_only");
    expect(assessment.numericKdGenerated).toBe(false);
    expect(assessment.organicResultCount).toBe(3);
    expect(assessment.evidenceQuality.nonOrganicFilteredCount).toBe(1);
    expect(assessment.uniqueRankingUrlCount).toBe(2);
    expect(assessment.uniqueDomainCount).toBe(2);
    expect(assessment.repeatedRankingDomains).toHaveLength(1);
    expect(assessment.repeatedRankingDomains[0]).toMatchObject({
      domain: "grassegypt.com",
      occurrences: 2,
      ranks: [1, 2],
    });
    // Instagram row lacks PA/DA/RefDomains -> must NOT be labeled weak competitor!
    expect(assessment.availableWeakerPageEvidence).toHaveLength(0);
    expect(
      assessment.titleRelevance.exactKeywordMatches,
    ).toBeGreaterThanOrEqual(1);
    expect(
      assessment.titleRelevance.allTokensMatchedCount,
    ).toBeGreaterThanOrEqual(1);
  });

  it("analyzes cached Mangools SERP competition cleanly with Arabic items and weak-authority check only when metrics exist", () => {
    const client = new MangoolsClient({ apiKey: "test" });
    const parsed = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );
    const assessment = analyzeCachedSerpCompetition(
      normalizeMangoolsSerpForCompetition(parsed),
      { now: FIXTURE_NOW },
    );
    expect(assessment.numericKdGenerated).toBe(false);
    expect(assessment.organicResultCount).toBe(10);
    expect(assessment.uniqueDomainCount).toBe(10);
    // Synthetic EG fixture sets DA/PA, check weaker pages detected strictly from real numeric metrics
    expect(assessment.availableUrlAuthority).toHaveLength(10);
  });
});

describe("Direct KD Resolver & Experimental Model Abstention", () => {
  it("preserves KD = 0, never emits estimated_model, and refuses stale KD when fresh direct is requested", () => {
    const zeroResult: MangoolsKdCalculationResult = {
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      platform: "desktop",
      keywordDifficulty: 0,
      rankUpdatedAt: 1795470925,
      updatedAt: "2026-11-28T00:00:00Z",
      source: "mangools",
      status: "available",
      confidence: "provider_estimate",
      fromCache: true,
      stale: false,
      competitorMetrics: [
        {
          rank: 1,
          domain: "example.com",
          url: "https://example.com/",
          title: "عشب صناعي",
          description: "",
          da: 15,
          pa: 12,
          cf: 10,
          tf: 8,
          lps: 14,
          ev: 20,
          links: 3,
          fbShares: 0,
          refDomains: 2,
          refIps: 2,
        },
      ],
    };

    const resolvedFresh = resolveDirectProviderKd({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      mangoolsResult: zeroResult,
      now: FIXTURE_NOW,
    });
    expect(resolvedFresh.kdMode).toBe("direct_provider");
    expect(resolvedFresh.keywordDifficulty).toBe(0);
    expect(resolvedFresh.kdSourceLabel).toBe("Mangools");

    const resolvedStaleRejected = resolveDirectProviderKd({
      keyword: "عشب صناعي",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      mangoolsResult: {
        ...zeroResult,
        stale: true,
        updatedAt: "2026-08-01T00:00:00Z",
      },
      requireFreshDirect: true,
      now: FIXTURE_NOW,
    });
    expect(resolvedStaleRejected.kdMode).toBe("serp_competition_only");
    expect(resolvedStaleRejected.keywordDifficulty).toBeNull();
  });

  it("keeps experimental model unconditionally blocked from producing active numeric KD", () => {
    const quality = assessSerpEvidenceQuality({
      items: [
        {
          rank: 1,
          url: "https://a.com/",
          domain: "a.com",
          da: 20,
          pa: 15,
          cf: 12,
          tf: 10,
          lps: 18,
          links: 5,
          refDomains: 3,
        },
      ],
      providerMeasuredAt: "2026-11-29T00:00:00Z",
      now: FIXTURE_NOW,
    });
    const exp = evaluateExperimentalKdModel({
      items: [
        {
          rank: 1,
          url: "https://a.com/",
          domain: "a.com",
          da: 20,
          pa: 15,
          cf: 12,
          tf: 10,
          lps: 18,
          links: 5,
          refDomains: 3,
        },
      ],
      quality,
    });
    expect(exp.status).toBe("calibration_blocked");
    expect(exp.activationAllowed).toBe(false);
    expect(exp.estimatedKd).toBeNull();
    expect(exp.features.collinearityWarnings.length).toBeGreaterThan(0);
  });
});

describe("Offline Calibration Dataset & Credit Efficiency", () => {
  it("excludes SERP-less compkw/gap keywords, separates DataForSEO historical, and flags small n=2 dataset as unready", () => {
    const client = new MangoolsClient({ apiKey: "test" });
    const parsed1 = client.parseSerpResponse(
      VERIFIED_EGYPT_DESKTOP_FIXTURE,
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );
    const parsed2 = client.parseSerpResponse(
      {
        ...VERIFIED_EGYPT_DESKTOP_FIXTURE,
        serp: {
          ...VERIFIED_EGYPT_DESKTOP_FIXTURE.serp!,
          keyword: "شركة انشاء ملاعب صناعية",
          kw: "شركة انشاء ملاعب صناعية",
          rank: 12,
        },
      },
      "شركة انشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
    );

    const report = buildOfflineCalibrationDataset([
      {
        source: "mangools_direct_serp",
        keyword: parsed1.keyword,
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        providerKd: 18,
        providerMeasuredAt: parsed1.updatedAt,
        serpResult: parsed1,
      },
      {
        // Duplicate should deduplicate
        source: "mangools_direct_serp",
        keyword: "إنشاء ملاعب صناعية",
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        providerKd: 18,
        providerMeasuredAt: parsed1.updatedAt,
        serpResult: parsed1,
      },
      {
        source: "mangools_direct_serp",
        keyword: parsed2.keyword,
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        providerKd: 12,
        providerMeasuredAt: parsed2.updatedAt,
        serpResult: parsed2,
      },
      {
        source: "mangools_compkw_or_gap",
        keyword: "ملعب كرة قدم",
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        providerKd: 30,
        providerMeasuredAt: null,
        serpResult: null,
      },
      {
        source: "dataforseo_historical",
        keyword: "نجيل صناعي",
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        providerKd: 22,
        providerMeasuredAt: "2026-10-01T00:00:00Z",
      },
    ]);

    expect(report.eligibleCount).toBe(2);
    expect(report.calibrationReady).toBe(false);
    expect(report.historicalDataForSeoSeparatedCount).toBe(1);
    expect(report.excludedCount).toBeGreaterThanOrEqual(2);
    expect(report.holdoutLeakageWarnings.length).toBeGreaterThan(0);
  });

  it("measures shared URL authority reuse without claiming unverified credit savings", () => {
    const efficiency = evaluateSharedUrlCreditEfficiency([
      {
        keyword: "kw1",
        provider: "mangools",
        hasDirectProviderKd: true,
        items: [
          { url: "https://shared.example.com", hasUrlAuthority: true },
          { url: "https://unique1.example.com/", hasUrlAuthority: true },
        ],
      },
      {
        keyword: "kw2",
        provider: "serper",
        hasDirectProviderKd: false,
        items: [
          { url: "https://shared.example.com/", hasUrlAuthority: false },
          { url: "https://unique2.example.com/", hasUrlAuthority: false },
        ],
      },
    ]);

    expect(efficiency.totalSerpsInspected).toBe(2);
    expect(efficiency.unscoredSerpsCount).toBe(1);
    expect(efficiency.sharedUrlsAcrossMultipleSerps).toEqual([
      "https://shared.example.com/",
    ]);
    expect(efficiency.sharedUrlsReusableForUnscoredCount).toBe(1);
    expect(efficiency.unscoredEntriesCoveredByCachedAuthority).toBe(1);
    expect(efficiency.theoreticalMaxUrlCoverageRate).toBe(0.5);
  });
});

/**
 * Synthetic Phase 2C Part 2 Stage A-analog fixture: 8 organic rows, 7
 * metric-populated rows, 5 unique valid URLs (1 specific page + 4 host-root),
 * 2 repeated host-root URLs, and 1 missing URL at rank 3 (mirroring the
 * observed Stage A pattern of repeated host roots and a rank-3 gap). Used to
 * prove deduplicated URL evidence counts and calibration bucket placement.
 */
const STAGE_A_ANALOG_ITEMS = [
  {
    rank: 1,
    url: "https://www.tool-hub.example/",
    domain: "www.tool-hub.example",
    da: 22,
    pa: 18,
    cf: 15,
    tf: 12,
    lps: 18,
    ev: 40,
    links: 8,
    refDomains: 12,
  },
  {
    rank: 2,
    url: "https://www.amazon.example/",
    domain: "www.amazon.example",
    da: 41,
    pa: 30,
    cf: 28,
    tf: 21,
    lps: 34,
    ev: 900,
    links: 64000,
    refDomains: 5120,
  },
  // Missing URL row (Stage A rank-3 gap) — no usable URL or metrics.
  {
    rank: 3,
    url: "",
    domain: "marketplace-eg.example",
    da: null,
    pa: null,
    cf: null,
    tf: null,
    lps: null,
    ev: null,
    links: null,
    refDomains: null,
  },
  {
    rank: 4,
    url: "https://www.niche-shop.example/organic-turf-20mm",
    domain: "www.niche-shop.example",
    da: 9,
    pa: 11,
    cf: 8,
    tf: 6,
    lps: 8,
    ev: 45,
    links: 9,
    refDomains: 5,
  },
  {
    rank: 5,
    url: "https://www.jumia.example/",
    domain: "www.jumia.example",
    da: 35,
    pa: 26,
    cf: 24,
    tf: 18,
    lps: 28,
    ev: 620,
    links: 21000,
    refDomains: 1800,
  },
  {
    rank: 6,
    url: "https://www.directory-listings.example/",
    domain: "www.directory-listings.example",
    da: 14,
    pa: 10,
    cf: 11,
    tf: 7,
    lps: 9,
    ev: 15,
    links: 40,
    refDomains: 22,
  },
  // Repeated host-root returns (same canonical URL, new SERP positions).
  {
    rank: 7,
    url: "https://www.jumia.example/",
    domain: "www.jumia.example",
    da: 35,
    pa: 26,
    cf: 24,
    tf: 18,
    lps: 28,
    ev: 620,
    links: 21000,
    refDomains: 1800,
  },
  {
    rank: 8,
    url: "https://www.amazon.example/",
    domain: "www.amazon.example",
    da: 41,
    pa: 30,
    cf: 28,
    tf: 21,
    lps: 34,
    ev: 900,
    links: 64000,
    refDomains: 5120,
  },
];

describe("Phase 2C Part 2 — Stage A-analog URL evidence semantics", () => {
  it("preserves every organic row with original rank and classifies host-root authority as domain_or_uncertain_scope", () => {
    const quality = assessSerpEvidenceQuality({
      items: STAGE_A_ANALOG_ITEMS,
      providerMeasuredAt: "2026-11-28T00:00:00Z",
      now: FIXTURE_NOW,
    });

    expect(quality.organicResultCount).toBe(8);
    expect(quality.uniqueOrganicUrlCount).toBe(5);
    expect(quality.duplicateUrlCount).toBe(2);
    expect(quality.invalidOrMissingUrlCount).toBe(1);
    expect(quality.rootUrlCount).toBe(4);
    expect(quality.specificPageUrlCount).toBe(1);
    // 7 metric rows, but only 5 unique URLs can carry authority evidence.
    expect(quality.urlAuthorityCoverageCount).toBe(5);
    expect(quality.verifiedUrlLevelAuthorityCount).toBe(1);
    expect(quality.domainOrUncertainScopeAuthorityCount).toBe(4);
    expect(quality.refDomainsCoverageCount).toBe(5);

    // Every organic row preserved in original order with its original rank.
    const urlRows = quality.urlEvidenceRows ?? [];
    expect(urlRows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const missingRow = urlRows.find((r) => r.rank === 3);
    expect(missingRow).toMatchObject({
      canonicalUrl: null,
      exactReturnedUrl: null,
      urlKind: "missing_or_invalid",
      isDuplicateReturnedUrl: false,
      firstSeenRank: null,
      authorityScope: "unavailable",
    });
    const amazonSecond = urlRows.find((r) => r.rank === 8);
    expect(amazonSecond).toMatchObject({
      canonicalUrl: "https://www.amazon.example/",
      urlKind: "root_url",
      isDuplicateReturnedUrl: true,
      firstSeenRank: 2,
      authorityScope: "domain_or_uncertain_scope",
    });
    // Host-root URL authority is NEVER verified URL-level.
    for (const row of urlRows) {
      if (row.urlKind === "root_url") {
        expect(row.authorityScope).toBe("domain_or_uncertain_scope");
      }
    }
    const specificRow = urlRows.find((r) => r.rank === 4);
    expect(specificRow).toMatchObject({
      urlKind: "specific_page_url",
      authorityScope: "verified_url_level",
      isDuplicateReturnedUrl: false,
      firstSeenRank: null,
    });
    expect(quality.missingMetricReasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining("host-root URL"),
        expect.stringContaining("not verified specific-page authority"),
      ]),
    );
  });

  it("extracts three feature summaries where deduplication never double-counts repeated observations", () => {
    const features = extractExperimentalKdFeatures(STAGE_A_ANALOG_ITEMS);

    // Top-level fields derive from the deduplicated summary: 7 metric rows
    // collapse to 5 unique URLs, never 7 counts.
    expect(features.urlCountWithLps).toBe(5);
    expect(features.urlCountWithPaDa).toBe(5);
    expect(features.urlCountWithRefDomains).toBe(5);
    expect(features.medianLps).toBe(18);

    expect(features.deduplicatedReturnedUrls).toMatchObject({
      observationCount: 5,
      uniqueUrlCount: 5,
      urlCountWithLps: 5,
      urlCountWithPaDa: 5,
    });
    // Row-level summary explicitly tracks the extra observations (7 vs 5).
    expect(features.organicPositionWeighted).toMatchObject({
      observationCount: 7,
      uniqueUrlCount: 5,
      urlCountWithLps: 5,
    });
    // Only the single specific-page URL proves verified URL-level authority.
    expect(features.verifiedPageLevelAuthority).toMatchObject({
      observationCount: 1,
      uniqueUrlCount: 1,
      urlCountWithLps: 1,
      urlCountWithPaDa: 1,
    });
    expect(features.verifiedPageLevelAuthority.medianLps).toBe(8);
    expect(features.semanticsNotes.length).toBeGreaterThan(0);
    expect(features.collinearityWarnings.length).toBeGreaterThan(0);
  });

  it("keeps repeated host-root URLs out of weaker-page evidence and marks them domain_or_uncertain_scope", () => {
    const assessment = analyzeCachedSerpCompetition(
      {
        keyword: "organic artificial grass",
        provider: "mangools",
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        nonOrganicCount: 0,
        items: STAGE_A_ANALOG_ITEMS,
      },
      { now: FIXTURE_NOW },
    );

    expect(assessment.repeatedRankingDomains.map((d) => d.domain)).toEqual([
      "amazon.example",
      "jumia.example",
    ]);
    expect(assessment.repeatedRankingDomains[0]).toMatchObject({
      domain: "amazon.example",
      occurrences: 2,
      ranks: [2, 8],
    });

    const amazonEntry = assessment.availableUrlAuthority.find(
      (e) => e.urlKind === "root_url" && e.observedRanks.includes(2),
    );
    expect(amazonEntry).toBeDefined();
    expect(amazonEntry).toMatchObject({
      canonicalUrl: "https://www.amazon.example/",
      urlKind: "root_url",
      authorityScope: "domain_or_uncertain_scope",
      observedRanks: [2, 8],
      rank: 2,
    });

    // Host roots may numerically qualify (LPS <= 20) but their uncertain scope
    // excludes them: only the verified specific page can be reported.
    expect(assessment.availableWeakerPageEvidence).toHaveLength(1);
    expect(assessment.availableWeakerPageEvidence[0]).toMatchObject({
      canonicalUrl: "https://www.niche-shop.example/organic-turf-20mm",
      urlKind: "specific_page_url",
      authorityScope: "verified_url_level",
    });
    expect(
      assessment.availableWeakerPageEvidence.every(
        (e) => e.authorityScope === "verified_url_level",
      ),
    ).toBe(true);
    expect(assessment.limitations).toEqual(
      expect.arrayContaining([
        "Observed low authority metrics do not by themselves prove a page is easy to outrank.",
      ]),
    );
    expect(
      assessment.missingLinkEvidence.some((reason) =>
        reason.includes("host-root URL"),
      ),
    ).toBe(true);
  });

  it("excludes the Stage A analog from calibration-grade evidence while placing it in newAuthorityWithRefDomains and partialEvidence", () => {
    const legacyGateCandidate: MangoolsKdCalculationResult = {
      keyword: "legacy gate keyword",
      keywordDifficulty: 24,
      source: "mangools",
      status: "available",
      rankUpdatedAt: null,
      updatedAt: "2026-11-28T00:00:00Z",
      platform: "desktop",
      locationCode: 2818,
      languageCode: "ar",
      fromCache: true,
      confidence: "provider_estimate",
      competitorMetrics: Array.from({ length: 10 }, (_, i) => ({
        rank: i + 1,
        url: `https://legacy-site-${i}.com/product-${i}`,
        domain: `legacy-site-${i}.com`,
        title: `Legacy result ${i}`,
        description: "",
        da: 20,
        pa: 15,
        cf: 12,
        tf: 8,
        lps: 14,
        ev: 20,
        links: 30,
        fbShares: null,
        refDomains: null,
      })),
    };

    const stageAMangoolsResult: MangoolsKdCalculationResult = {
      keyword: "stage a analog keyword",
      keywordDifficulty: 20,
      source: "mangools",
      status: "available",
      rankUpdatedAt: null,
      updatedAt: "2026-11-28T00:00:00Z",
      platform: "desktop",
      locationCode: 2818,
      languageCode: "ar",
      fromCache: true,
      confidence: "provider_estimate",
      competitorMetrics: STAGE_A_ANALOG_ITEMS.map((item) => ({
        rank: item.rank,
        url: item.url,
        domain: item.domain,
        title: "Stage A analog",
        description: "",
        da: item.da,
        pa: item.pa,
        cf: item.cf,
        tf: item.tf,
        lps: item.lps,
        ev: item.ev,
        links: item.links,
        fbShares: null,
        refDomains: item.refDomains,
      })),
    };

    const report = buildOfflineCalibrationDataset([
      {
        source: "mangools_direct_serp",
        keyword: "legacy gate keyword",
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        providerKd: 24,
        providerMeasuredAt: "2026-11-28T00:00:00Z",
        serpResult: legacyGateCandidate,
      },
      {
        source: "mangools_direct_serp",
        keyword: "stage a analog keyword",
        locationCode: 2818,
        languageCode: "ar",
        device: "desktop",
        providerKd: 20,
        providerMeasuredAt: "2026-11-28T00:00:00Z",
        serpResult: stageAMangoolsResult,
      },
    ]);

    // Minimum 6-unique-URL evidence gate is preserved: 5 < 6 stays excluded.
    expect(report.eligibleCount).toBe(1);
    expect(report.eligibleSamples.map((s) => s.keyword)).toEqual([
      "legacy gate keyword",
    ]);
    expect(report.excludedSamples).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reason: "insufficient_url_authority_coverage",
        }),
      ]),
    );

    // Legacy candidate passes the minimum gate but lacks RefDomains.
    expect(report.legacyAuthorityWithoutRefDomains).toHaveLength(1);
    expect(report.legacyAuthorityWithoutRefDomains[0].sampleKey).toBe(
      report.eligibleSamples[0].sampleKey,
    );
    expect(report.calibrationGradeEvidence).toHaveLength(0);
    expect(report.calibrationReady).toBe(false);
    expect(report.minimumRequiredSamples).toBe(25);
    expect(report.thresholdNotice).toContain(
      "preliminary feasibility threshold",
    );

    // Stage A analog: partial evidence + carries RefDomains observations.
    expect(report.partialEvidence).toHaveLength(1);
    const partial = report.partialEvidence[0];
    expect(partial).toMatchObject({
      keyword: "stage a analog keyword",
      uniqueUrlCount: 5,
      rootUrlCount: 4,
      specificPageUrlCount: 1,
      verifiedUrlLevelAuthorityCount: 1,
      domainOrUncertainScopeAuthorityCount: 4,
      invalidOrMissingUrlCount: 1,
      exclusionReason: "insufficient_url_authority_coverage",
    });
    expect(report.newAuthorityWithRefDomains).toHaveLength(1);
    expect(report.newAuthorityWithRefDomains[0].keyword).toBe(
      "stage a analog keyword",
    );

    // Hard model-level guarantees never change.
    expect(report.calibrationStatus).toBe("calibration_blocked");
    expect(report.activationAllowed).toBe(false);
    expect(report.estimatedKd).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Phase 4A — five separated evidence dimensions & KD model abstention
//
// Generic `coverageCategory` must NEVER represent 40% verified page-level
// evidence as "high" model suitability again. The KSA `عشب صناعي`
// (2682/ar/desktop) cached SERP is the canonical adversarial case: a 10/10
// organic SERP with full PA/DA/LPS/RefDomains coverage where only 4/10 URLs
// are verified specific pages and 6/10 are host-root URLs that carry only
// domain-level / uncertain-scope authority — plus per-source Moz/Majestic/rank
// timestamps that must be evaluated independently of the SERP snapshot date.
// ---------------------------------------------------------------------------

const KSA_ANALOG_NOW = FIXTURE_NOW; // 2026-11-30T12:00:00Z
const KSA_NOW_SEC = Math.floor(KSA_ANALOG_NOW.getTime() / 1000);
const KSA_NOW_MS = KSA_ANALOG_NOW.getTime();
const DAY_SECONDS = 86_400;

/**
 * Canonical KSA analog: 10 unique organic URLs (4 verified specific pages +
 * 6 host roots), every URL carrying populated PA/DA/LPS/RefDomains (including
 * numeric-0 measurements), and per-source metric timestamps where
 * Moz/Majestic/fb lag 28 days while rank is 1 day old.
 */
function buildKsaAnalogItems(): Array<{
  rank: number;
  url: string;
  domain: string;
  da: number | null;
  pa: number | null;
  cf: number | null;
  tf: number | null;
  lps: number | null;
  links: number | null;
  refDomains: number | null;
  metricTimestamps:
    | { mozTs: number; majesticTs: number; rankTs: number; fbTs: number }
    | undefined;
}> {
  const laggedTs = {
    mozTs: KSA_NOW_SEC - 28 * DAY_SECONDS,
    majesticTs: KSA_NOW_SEC - 28 * DAY_SECONDS,
    rankTs: KSA_NOW_SEC - 1 * DAY_SECONDS,
    fbTs: KSA_NOW_SEC - 28 * DAY_SECONDS,
  };
  // [url, da, pa, lps, refDomains]  — refs 0 on ranks 4 & 6 mirror the real
  // KSA snapshot where numeric 0 IS a populated measurement, not missing.
  const rows: Array<[string, number, number, number, number | null]> = [
    ["https://baytalebaa-sa.example/ar/grs01-004.html", 29, 25, 14, 1],
    ["https://mardod-saudi.example/dNQbld", 7, 19, 8, 1],
    ["https://seejad.example", 17, 42, 25, 3],
    ["https://haraj.example.sa/search/العشب الصناعي/", 47, 34, 20, 0],
    [
      "https://www.alsourayia.example/products/category/artificial",
      20,
      25,
      12,
      1,
    ],
    ["https://tnsyqhdayqalriyad.example", 11, 38, 19, 0],
    ["https://nabtuta.example", 4, 35, 16, 1],
    ["https://testahelha1.example", 8, 36, 30, 21],
    ["https://www.abyat.example", 29, 46, 27, 51],
    ["https://zr.example.sa", 20, 35, 31, 6],
  ];
  return rows.map(([url, da, pa, lps, refDomains], idx) => ({
    rank: idx + 1,
    url,
    domain: new URL(url).hostname,
    da,
    pa,
    cf: 12,
    tf: 9,
    lps,
    links: 30,
    refDomains,
    metricTimestamps: laggedTs,
  }));
}

describe("Phase 4A — separated evidence dimensions (verified page-level coverage caps generic coverage)", () => {
  it("KSA analog 10/10 SERP with 4/10 (40%) verified specific-page authority is NEVER high coverage and NEVER suitable for numeric KD", () => {
    const quality = assessSerpEvidenceQuality({
      items: buildKsaAnalogItems(),
      providerMeasuredAt: "2026-11-30T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });

    // Separated dimension 1 — SERP completeness: 10/10 rows, 10 unique valid URLs.
    expect(quality.serpCompleteness?.status).toBe("complete");
    expect(quality.serpCompleteness).toMatchObject({
      organicResultCount: 10,
      validUrlCount: 10,
      invalidOrMissingUrlCount: 0,
      uniqueOrganicUrlCount: 10,
      duplicateUrlCount: 0,
    });
    // Separated dimension 2 — authority metric completeness: every URL covered
    // (numeric 0 counts as populated).
    expect(quality.authorityMetricCompleteness?.status).toBe("complete");
    expect(quality.authorityMetricCompleteness).toMatchObject({
      urlAuthorityCoverageCount: 10,
      lpsCoverageCount: 10,
      refDomainsCoverageCount: 10,
    });
    // Separated dimension 3 — verified page-level authority: exactly 4/10 = 40%.
    expect(quality.verifiedPageAuthorityCoverage).toMatchObject({
      status: "partial",
      specificPageUrlCount: 4,
      verifiedUrlLevelAuthorityCount: 4,
      rootUrlCount: 6,
      domainOrUncertainScopeAuthorityCount: 6,
      verifiedUrlRatio: 0.4,
      verifiedUrlPercent: 40,
    });
    // Separated dimension 4 — individual metric freshness: independent of the
    // SERP snapshot date; moz/majestic/fb lag 28d (fresh at 30d threshold) and
    // rank is 1d old, all observed on 10/10 rows.
    const freshness = quality.individualMetricFreshness;
    expect(freshness?.status).toBe("fresh");
    expect(freshness?.maxFreshDays).toBe(30);
    expect(freshness?.serpMeasurementAgeDays).not.toBeNull();
    expect(freshness?.serpMeasurementAgeDays as number).toBeLessThan(0.1);
    expect(freshness?.sources.moz).toMatchObject({
      observedCount: 10,
      missingCount: 0,
      staleCount: 0,
      status: "fresh",
    });
    expect(freshness?.sources.moz?.oldestAgeDays).toBeCloseTo(28, 1);
    expect(freshness?.sources.rank?.oldestAgeDays).toBeCloseTo(1, 1);
    expect(freshness?.sources.fb?.status).toBe("fresh");
    // Separated dimension 5 — KD model suitability: limited candidate only,
    // never a numeric-KD permission.
    expect(quality.independentKdModelSuitability?.status).toBe(
      "limited_candidate",
    );
    expect(quality.independentKdModelSuitability?.suitableForNumericKd).toBe(
      false,
    );
    expect(
      quality.independentKdModelSuitability?.reasons.some((reason) =>
        reason.includes(
          "Verified page-level authority coverage is partial: 4/10",
        ),
      ),
    ).toBe(true);

    // THE CRITICAL CORRECTION: generic coverage MUST be "partial" (never "high")
    // even though SERP + authority-metric completeness hold and SERP
    // measurement is fresh.
    expect(quality.coverageCategory).toBe("partial");
    expect(quality.coverageCategory).not.toBe("high");
    expect(quality.missingMetricReasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "Verified page-level authority covers only 4/10 unique URL(s) (40%)",
        ),
        expect.stringContaining("host-root URL"),
        // Independent metric lag notes (28d vs ~0d SERP measurement), recorded
        // per source without conflating with the SERP creation date.
        expect.stringContaining("Moz metrics are independently"),
        expect.stringContaining("Majestic metrics are independently"),
        expect.stringContaining("Facebook metrics are independently"),
      ]),
    );
    // No stale reason: 28d < maxFreshDays 30d, so staleness is separate from lag.
    expect(quality.missingMetricReasons).not.toEqual(
      expect.arrayContaining([
        expect.stringContaining("metric timestamps are stale"),
      ]),
    );
    // Rank metrics do NOT lag the SERP snapshot by > 7d → no rank-lag note.
    expect(quality.missingMetricReasons).not.toEqual(
      expect.arrayContaining([
        expect.stringContaining("Rank metrics are independently"),
      ]),
    );
  });

  it("KSA analog routed through the competition engine keeps the separated verdicts", () => {
    const assessment = analyzeCachedSerpCompetition(
      {
        keyword: "عشب صناعي KSA analog",
        provider: "mangools",
        locationCode: 2682,
        languageCode: "ar",
        device: "desktop",
        providerMeasuredAt: "2026-11-30T12:00:00.000Z",
        nonOrganicCount: 2,
        items: buildKsaAnalogItems(),
      },
      { now: KSA_ANALOG_NOW },
    );
    const quality = assessment.evidenceQuality;
    expect(quality.coverageCategory).toBe("partial");
    expect(quality.verifiedPageAuthorityCoverage?.verifiedUrlPercent).toBe(40);
    expect(quality.independentKdModelSuitability?.suitableForNumericKd).toBe(
      false,
    );
    expect(assessment.numericKdGenerated).toBe(false);
  });

  it("10/10 verified specific-page coverage with fresh per-source timestamps reaches suitable_candidate but still never numeric KD", () => {
    const nowSec = KSA_NOW_SEC;
    const items = Array.from({ length: 10 }, (_, idx) => ({
      rank: idx + 1,
      url: `https://verified-sa-${idx}.example/products/artificial-grass-${idx}`,
      domain: `verified-sa-${idx}.example`,
      da: 12 + idx,
      pa: 10 + idx,
      lps: 15,
      refDomains: idx === 2 ? 0 : 4,
      metricTimestamps: {
        mozTs: nowSec - DAY_SECONDS,
        majesticTs: nowSec - DAY_SECONDS,
        rankTs: nowSec - DAY_SECONDS,
        fbTs: nowSec - DAY_SECONDS,
      },
    }));
    const quality = assessSerpEvidenceQuality({
      items,
      providerMeasuredAt: "2026-11-30T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });
    expect(quality.serpCompleteness?.status).toBe("complete");
    expect(quality.authorityMetricCompleteness?.status).toBe("complete");
    expect(quality.verifiedPageAuthorityCoverage?.status).toBe("high");
    expect(quality.verifiedPageAuthorityCoverage?.verifiedUrlRatio).toBe(1);
    expect(quality.individualMetricFreshness?.status).toBe("fresh");
    expect(quality.independentKdModelSuitability?.status).toBe(
      "suitable_candidate",
    );
    expect(quality.independentKdModelSuitability?.suitableForNumericKd).toBe(
      false,
    );
    expect(quality.coverageCategory).toBe("high");
    // No verified-coverage cap note when coverage is genuinely high.
    expect(quality.missingMetricReasons).not.toEqual(
      expect.arrayContaining([
        expect.stringContaining("Verified page-level authority covers only"),
      ]),
    );
  });

  it("treats numeric 0 as populated and null as missing for authority metric completeness", () => {
    const makeItems = (
      overrides: (idx: number) => {
        lps: number | null;
        refDomains: number | null;
      },
    ) =>
      Array.from({ length: 10 }, (_, idx) => {
        const o = overrides(idx);
        return {
          rank: idx + 1,
          url: `https://zeros-${idx}.example/p/turf-${idx}`,
          domain: `zeros-${idx}.example`,
          da: 20,
          pa: 18,
          lps: o.lps,
          refDomains: o.refDomains,
          metricTimestamps: {
            mozTs: KSA_NOW_SEC - DAY_SECONDS,
            majesticTs: KSA_NOW_SEC - DAY_SECONDS,
            rankTs: KSA_NOW_SEC - DAY_SECONDS,
            fbTs: KSA_NOW_SEC - DAY_SECONDS,
          },
        };
      });

    // Numeric 0 populates: one LPS=0 and two RefDomains=0 stay covered.
    const zeroPopulated = assessSerpEvidenceQuality({
      items: makeItems((idx) => ({
        lps: idx === 0 ? 0 : 14,
        refDomains: idx < 2 ? 0 : 7,
      })),
      providerMeasuredAt: "2026-11-30T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });
    expect(zeroPopulated.authorityMetricCompleteness).toMatchObject({
      status: "complete",
      lpsCoverageCount: 10,
      refDomainsCoverageCount: 10,
    });

    // null is missing: one LPS=null drops LPS coverage to 9/10 → partial.
    const lpsNull = assessSerpEvidenceQuality({
      items: makeItems((idx) => ({
        lps: idx === 5 ? null : 14,
        refDomains: 7,
      })),
      providerMeasuredAt: "2026-11-30T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });
    expect(lpsNull.authorityMetricCompleteness?.status).toBe("partial");
    expect(lpsNull.authorityMetricCompleteness?.lpsCoverageCount).toBe(9);
    expect(lpsNull.coverageCategory).toBe("partial");
    expect(lpsNull.missingMetricReasons).toEqual(
      expect.arrayContaining([expect.stringContaining("URL LPS covers 9/10")]),
    );

    // All three families missing (0/0/0) → separated dimension shows
    // insufficient even while legacy row-completeness stays partial.
    const noMetrics = assessSerpEvidenceQuality({
      items: Array.from({ length: 10 }, (_, idx) => ({
        rank: idx + 1,
        url: `https://zeros-${idx}.example/p/turf-${idx}`,
        domain: `zeros-${idx}.example`,
        da: null,
        pa: null,
        lps: null,
        refDomains: null,
      })),
      providerMeasuredAt: "2026-11-30T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });
    expect(noMetrics.authorityMetricCompleteness).toMatchObject({
      status: "insufficient",
      urlAuthorityCoverageCount: 0,
      lpsCoverageCount: 0,
      refDomainsCoverageCount: 0,
    });
    expect(noMetrics.serpCompleteness?.status).toBe("complete");
    expect(noMetrics.independentKdModelSuitability?.status).toBe("unsuitable");
  });

  it("stale and mixed per-source timestamps block suitable_candidate without being conflated with the SERP snapshot", () => {
    // Uses the outer KSA_NOW_SEC fixture anchor so the helper stays
    // test-scoped and deterministic (unicorn/consistent-function-scoping).
    const staleTs = KSA_NOW_SEC - 45 * DAY_SECONDS;
    const freshTs = KSA_NOW_SEC - DAY_SECONDS;
    const makeItems = (
      overrides: (idx: number) =>
        | Partial<{
            mozTs: number;
            majesticTs: number;
            rankTs: number;
            fbTs: number;
          }>
        | undefined,
    ) =>
      Array.from({ length: 10 }, (_, idx) => {
        const overridden = overrides(idx);
        return {
          rank: idx + 1,
          url: `https://fresh-ts-${idx}.example/p/turf-${idx}`,
          domain: `fresh-ts-${idx}.example`,
          da: 20,
          pa: 18,
          lps: 14,
          refDomains: 7,
          // `undefined` override => the row carries NO metricTimestamps at all
          // (missing source observation); otherwise defaults + overrides.
          metricTimestamps:
            overridden === undefined
              ? undefined
              : {
                  mozTs: freshTs,
                  majesticTs: freshTs,
                  rankTs: freshTs,
                  fbTs: freshTs,
                  ...overridden,
                },
        };
      });

    // (a) Every source stale (45d): top-level freshness is "stale" → coverage
    // capped at partial (high gate requires non-stale independent freshness).
    const allStale = assessSerpEvidenceQuality({
      items: makeItems(() => ({
        mozTs: staleTs,
        majesticTs: staleTs,
        rankTs: staleTs,
        fbTs: staleTs,
      })),
      providerMeasuredAt: "2026-11-30T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });
    expect(allStale.individualMetricFreshness?.status).toBe("stale");
    expect(allStale.individualMetricFreshness?.sources.moz?.status).toBe(
      "stale",
    );
    expect(allStale.individualMetricFreshness?.sources.rank?.staleCount).toBe(
      10,
    );
    expect(allStale.coverageCategory).toBe("partial");
    expect(allStale.independentKdModelSuitability?.status).toBe("unsuitable");
    expect(allStale.missingMetricReasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "Moz metric timestamps are stale for 10/10 observed URL(s) (older than 30 days)",
        ),
        expect.stringContaining(
          "Rank metric timestamps are stale for 10/10 observed URL(s) (older than 30 days)",
        ),
      ]),
    );

    // (b) Mixed: moz/majestic/fb stale (45d) while rank is fresh (1d) → "mixed"
    // top level; source statuses stay independent; missing timestamps count.
    const mixedHalfPresent = assessSerpEvidenceQuality({
      items: makeItems((idx) =>
        idx < 8
          ? {
              mozTs: KSA_NOW_SEC - 45 * DAY_SECONDS,
              majesticTs: KSA_NOW_SEC - 45 * DAY_SECONDS,
              rankTs: KSA_NOW_SEC - DAY_SECONDS,
              fbTs: KSA_NOW_SEC - 45 * DAY_SECONDS,
            }
          : undefined,
      ),
      providerMeasuredAt: "2026-11-30T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });
    const mixedSources = mixedHalfPresent.individualMetricFreshness?.sources;
    expect(mixedHalfPresent.individualMetricFreshness?.status).toBe("mixed");
    expect(mixedSources?.moz?.staleCount).toBe(8);
    expect(mixedSources?.moz?.missingCount).toBe(2);
    expect(mixedSources?.moz?.status).toBe("stale");
    expect(mixedSources?.rank?.status).toBe("fresh");
    expect(mixedSources?.rank?.missingCount).toBe(2);
    // The suitable_candidate gate blocks only strictly "stale" freshness
    // (spec: `individualMetricFreshness.status !== "stale"`), so mixed
    // freshness with otherwise complete evidence still reads as a candidate
    // — never a numeric-KD permission though.
    expect(mixedHalfPresent.independentKdModelSuitability?.status).toBe(
      "suitable_candidate",
    );
    expect(
      mixedHalfPresent.independentKdModelSuitability?.suitableForNumericKd,
    ).toBe(false);
    expect(mixedHalfPresent.missingMetricReasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "Moz metric timestamps are stale for 8/8 observed URL(s)",
        ),
      ]),
    );
  });

  it("evaluates metric timestamps independently of provider measured date and accepts Unix seconds and milliseconds", () => {
    const items = Array.from({ length: 10 }, (_, idx) => ({
      rank: idx + 1,
      url: `https://units-${idx}.example/p/turf-${idx}`,
      domain: `units-${idx}.example`,
      da: 20,
      pa: 18,
      lps: 14,
      refDomains: 7,
      metricTimestamps: {
        // Seconds for moz/majestic, milliseconds for rank/fb.
        mozTs: KSA_NOW_SEC - 20 * DAY_SECONDS,
        majesticTs: KSA_NOW_MS - 20 * DAY_SECONDS * 1000,
        rankTs: KSA_NOW_SEC - DAY_SECONDS,
        fbTs: KSA_NOW_MS - DAY_SECONDS * 1000,
      },
    }));
    // SERP-level measurement is STALE (96 days) — item-level metric timestamps
    // are evaluated independently and stay fresh (20d).
    const quality = assessSerpEvidenceQuality({
      items,
      providerMeasuredAt: "2026-08-26T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });
    const sources = quality.individualMetricFreshness?.sources;
    expect(quality.individualMetricFreshness?.status).toBe("fresh");
    expect(
      quality.individualMetricFreshness?.serpMeasurementAgeDays,
    ).toBeCloseTo(96, 0);
    expect(sources?.moz?.status).toBe("fresh");
    expect(sources?.moz?.oldestAgeDays).toBeCloseTo(20, 1);
    expect(sources?.moz?.oldestTimestamp).toBe(KSA_NOW_SEC - 20 * DAY_SECONDS);
    expect(sources?.majestic?.oldestTimestamp).toBe(
      KSA_NOW_MS - 20 * DAY_SECONDS * 1000,
    );
    expect(sources?.fb?.oldestAgeDays).toBeCloseTo(1, 1);
    // SERP-level staleness still caps generic coverage (allUrlsComplete false).
    expect(quality.coverageCategory).toBe("partial");
  });

  it("orders oldestTimestamp (largest age) and newestTimestamp (smallest age) when items have mixed ages", () => {
    const olderTs = KSA_NOW_SEC - 27 * DAY_SECONDS;
    const newerTs = KSA_NOW_SEC - 1 * DAY_SECONDS;
    const items = Array.from({ length: 10 }, (_, idx) => ({
      rank: idx + 1,
      url: `https://spread-${idx}.example/p/item-${idx}`,
      domain: `spread-${idx}.example`,
      da: 20,
      pa: 18,
      lps: 14,
      refDomains: 5,
      metricTimestamps: {
        mozTs: idx === 2 ? olderTs : newerTs,
        majesticTs: idx === 2 ? olderTs : newerTs,
        rankTs: newerTs,
        fbTs: idx === 8 ? olderTs : newerTs,
      },
    }));
    const quality = assessSerpEvidenceQuality({
      items,
      providerMeasuredAt: "2026-11-30T12:00:00.000Z",
      now: KSA_ANALOG_NOW,
    });
    const moz = quality.individualMetricFreshness?.sources.moz;
    expect(moz?.oldestTimestamp).toBe(olderTs);
    expect(moz?.newestTimestamp).toBe(newerTs);
    expect(moz?.oldestAgeDays).toBeCloseTo(27, 1);
    expect(moz?.newestAgeDays).toBeCloseTo(1, 1);
    expect(quality.missingMetricReasons).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Moz metrics are independently"),
        expect.stringContaining("Majestic metrics are independently"),
        expect.stringContaining("Facebook metrics are independently"),
      ]),
    );
  });

  it("forwards per-item metricTimestamps from Mangools normalization into evidence quality", () => {
    const mangoolsResult: MangoolsKdCalculationResult = {
      keyword: "عشب صناعي KSA analog",
      keywordDifficulty: 13,
      source: "mangools",
      status: "available",
      rankUpdatedAt: KSA_NOW_SEC,
      updatedAt: "2026-11-30T12:00:00.000Z",
      platform: "desktop",
      locationCode: 2682,
      languageCode: "ar",
      fromCache: true,
      confidence: "provider_estimate",
      competitorMetrics: buildKsaAnalogItems().map((item, idx) => ({
        rank: item.rank,
        url: item.url,
        domain: item.domain,
        title: "KSA analog",
        description: "",
        da: item.da,
        pa: item.pa,
        cf: item.cf,
        tf: item.tf,
        lps: item.lps,
        ev: null,
        links: item.links,
        fbShares: null,
        refDomains: item.refDomains,
        metricTimestamps: idx === 9 ? null : item.metricTimestamps,
      })),
    };
    const normalized = normalizeMangoolsSerpForCompetition(mangoolsResult);
    expect(normalized.items[0]?.metricTimestamps).toEqual({
      mozTs: KSA_NOW_SEC - 28 * DAY_SECONDS,
      majesticTs: KSA_NOW_SEC - 28 * DAY_SECONDS,
      rankTs: KSA_NOW_SEC - DAY_SECONDS,
      fbTs: KSA_NOW_SEC - 28 * DAY_SECONDS,
    });
    // Missing provider timestamps forward as null (never fabricated).
    expect(normalized.items[9]?.metricTimestamps).toBeNull();

    const assessment = analyzeCachedSerpCompetition(normalized, {
      expectedScope: {
        locationCode: 2682,
        languageCode: "ar",
        device: "desktop",
      },
      now: KSA_ANALOG_NOW,
    });
    const freshness = assessment.evidenceQuality.individualMetricFreshness;
    expect(freshness?.sources.moz?.observedCount).toBe(9);
    expect(freshness?.sources.moz?.missingCount).toBe(1);
    expect(freshness?.sources.rank?.observedCount).toBe(9);
    expect(freshness?.status).toBe("fresh");
    expect(
      assessment.evidenceQuality.verifiedPageAuthorityCoverage?.status,
    ).toBe("partial");
    expect(assessment.evidenceQuality.coverageCategory).toBe("partial");
  });

  it("keeps model abstention unconditional: Engine C stays inactive_blocked with numericKd null for the KSA analog", () => {
    const mangoolsResult: MangoolsKdCalculationResult = {
      keyword: "عشب صناعي KSA analog",
      keywordDifficulty: 13,
      source: "mangools",
      status: "available",
      rankUpdatedAt: KSA_NOW_SEC,
      updatedAt: "2026-11-30T12:00:00.000Z",
      platform: "desktop",
      locationCode: 2682,
      languageCode: "ar",
      fromCache: true,
      confidence: "provider_estimate",
      competitorMetrics: buildKsaAnalogItems().map((item) => ({
        rank: item.rank,
        url: item.url,
        domain: item.domain,
        title: "KSA analog",
        description: "",
        da: item.da,
        pa: item.pa,
        cf: item.cf,
        tf: item.tf,
        lps: item.lps,
        ev: null,
        links: item.links,
        fbShares: null,
        refDomains: item.refDomains,
        metricTimestamps: item.metricTimestamps ?? null,
      })),
    };
    const resolution = resolveDirectProviderKd({
      keyword: "عشب صناعي KSA analog",
      locationCode: 2682,
      languageCode: "ar",
      device: "desktop",
      mangoolsResult,
      now: KSA_ANALOG_NOW,
    });
    // Direct Mangools KD stays Engine A's job (direct_provider, KD 13).
    expect(resolution.kdMode).toBe("direct_provider");
    expect(resolution.keywordDifficulty).toBe(13);
    expect(
      resolution.competitionAssessment?.evidenceQuality.coverageCategory,
    ).toBe("partial");
    expect(
      resolution.competitionAssessment?.evidenceQuality
        .independentKdModelSuitability?.suitableForNumericKd,
    ).toBe(false);

    const engines = assembleSeparatedKdEngines(resolution);
    expect(engines.engineC.status).toBe("inactive_blocked");
    expect(engines.engineC.activationAllowed).toBe(false);
    expect(engines.engineC.numericKd).toBeNull();
    expect(engines.engineC.licensingGate.status).toBe(
      "blocked_pending_written_confirmation",
    );
    expect(engines.engineC.licensingGate.writtenConfirmationReceived).toBe(
      false,
    );
  });

  it("abstains from numeric KD across all three suitability verdicts", () => {
    const candidateReports = [
      // suitable_candidate path: 10/10 verified specific pages, all fresh.
      assessSerpEvidenceQuality({
        items: Array.from({ length: 10 }, (_, idx) => ({
          rank: idx + 1,
          url: `https://abstain-a-${idx}.example/p/turf-${idx}`,
          domain: `abstain-a-${idx}.example`,
          da: 20,
          pa: 18,
          lps: 14,
          refDomains: 7,
          metricTimestamps: {
            mozTs: KSA_NOW_SEC - DAY_SECONDS,
            majesticTs: KSA_NOW_SEC - DAY_SECONDS,
            rankTs: KSA_NOW_SEC - DAY_SECONDS,
            fbTs: KSA_NOW_SEC - DAY_SECONDS,
          },
        })),
        providerMeasuredAt: "2026-11-30T12:00:00.000Z",
        now: KSA_ANALOG_NOW,
      }),
      // limited_candidate path: KSA analog (40% verified page-level coverage).
      assessSerpEvidenceQuality({
        items: buildKsaAnalogItems(),
        providerMeasuredAt: "2026-11-30T12:00:00.000Z",
        now: KSA_ANALOG_NOW,
      }),
      // unsuitable path: single root URL, no per-source timestamps.
      assessSerpEvidenceQuality({
        items: [
          {
            rank: 1,
            url: "https://a.com/",
            domain: "a.com",
            da: 20,
            pa: 15,
            lps: 18,
            refDomains: 3,
          },
        ],
        providerMeasuredAt: "2026-11-29T00:00:00Z",
        now: KSA_ANALOG_NOW,
      }),
    ];
    expect(
      candidateReports.map((r) => r.independentKdModelSuitability?.status),
    ).toEqual(["suitable_candidate", "limited_candidate", "unsuitable"]);
    for (const report of candidateReports) {
      expect(report.independentKdModelSuitability?.suitableForNumericKd).toBe(
        false,
      );
      expect(
        report.independentKdModelSuitability?.reasons.length,
      ).toBeGreaterThan(0);
    }
  });
});
