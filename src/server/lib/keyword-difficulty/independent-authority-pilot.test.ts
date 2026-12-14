import { describe, expect, it } from "vitest";
import {
  buildIndependentAuthorityPilotBudget,
  canonicalizeSerpPilotUrl,
  parseAndMergeIndependentAuthorityPilotBatch,
  selectCoherentOfflinePilotManifest,
  type SerpPilotScopeInput,
} from "./independent-authority-pilot";

const ORG = "org-pilot-1";

function makeScope(
  overrides: Partial<SerpPilotScopeInput> & {
    keyword: string;
    rows: Array<{ position: number; url: string }>;
  },
): SerpPilotScopeInput {
  return {
    organizationId: ORG,
    projectId: `proj-${overrides.keyword}`,
    projectName: `Project ${overrides.keyword}`,
    locationCode: 2818,
    languageCode: "ar",
    device: "desktop",
    runId: `run-${overrides.keyword}`,
    observedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("canonicalizeSerpPilotUrl", () => {
  it("strips srsltid, gclid, fbclid, and utm_* tracking params", () => {
    for (const param of [
      "srsltid",
      "gclid",
      "fbclid",
      "utm_source",
      "utm_medium",
      "utm_campaign",
    ]) {
      const result = canonicalizeSerpPilotUrl(
        `https://shop.eg/products/gym?${param}=TRACKING-VALUE&page=2`,
      );
      expect(result.valid).toBe(true);
      expect(result.canonicalUrl).toBe("https://shop.eg/products/gym?page=2");
    }
  });

  it("preserves scheme, www. host, path, and functional query params", () => {
    const result = canonicalizeSerpPilotUrl(
      "https://www.shop.eg/products/gym-flooring?page=2&srsltid=abc&sort=asc",
    );
    expect(result.canonicalUrl).toBe(
      "https://www.shop.eg/products/gym-flooring?page=2&sort=asc",
    );
    expect(result.hostname).toBe("www.shop.eg");
  });

  it("classifies urlKind so only specific_page_url qualifies for batching", () => {
    expect(
      canonicalizeSerpPilotUrl("https://shop.eg/products/gym?page=2").urlKind,
    ).toBe("specific_page_url");
    expect(canonicalizeSerpPilotUrl("https://shop.eg/").urlKind).toBe(
      "root_url",
    );
  });

  it("reclassifies a root page whose only query was tracking dust as root_url", () => {
    const result = canonicalizeSerpPilotUrl("https://shop.eg/?srsltid=987");
    expect(result.canonicalUrl).toBe("https://shop.eg/");
    expect(result.urlKind).toBe("root_url");
  });

  it("returns missing_or_invalid for empty or malformed inputs", () => {
    expect(canonicalizeSerpPilotUrl("").urlKind).toBe("missing_or_invalid");
    expect(canonicalizeSerpPilotUrl(null).urlKind).toBe("missing_or_invalid");
    expect(canonicalizeSerpPilotUrl("not a url").urlKind).toBe(
      "missing_or_invalid",
    );
  });
});

describe("selectCoherentOfflinePilotManifest", () => {
  function buildSyntheticScopes(): SerpPilotScopeInput[] {
    // Two KSA scopes (required) sharing some URLs.
    const ksaShared = [
      "https://sports-sa.example/products/football-shoes?srsltid=K1",
      "https://kooora-sa.example/futsal-guide",
    ];
    const ksaScopes: SerpPilotScopeInput[] = [
      makeScope({
        keyword: "جزم رياضية كرة القدم",
        locationCode: 2682,
        projectName: "Saudi Store",
        projectId: "proj-ksa-1",
        rows: ksaShared
          .concat(["https://www.nike-sa.example/football-jersey"])
          .map((url, index) => ({ position: index + 1, url })),
      }),
      makeScope({
        keyword: "جزمة كرة قدم",
        locationCode: 2682,
        projectName: "Saudi Store",
        projectId: "proj-ksa-1",
        rows: ksaShared
          .concat(["https://adidas-sa.example/cleats"])
          .map((url, index) => ({ position: index + 1, url })),
      }),
    ];

    // Egyptian scopes cluster around overlapping URL sets so a tight cohort
    // exists. All 18 plus the 2 KSA scopes stay well under 100 unique URLs.
    const egScopes: SerpPilotScopeInput[] = [];
    for (let i = 1; i <= 19; i += 1) {
      const shared = [
        "https://ar.wikipedia.org/wiki/ملعب_كرة_قدم",
        "https://sportech-eg.com/futsal",
        "https://www.facebook.eg/shared-page",
      ];
      const unique = [
        `https://shop${i}.eg/products/artificial-grass-turf`,
        i <= 18
          ? `https://sportech-eg.com/futsal-hall-${Math.min(i, 10)}`
          : "https://outlier-candidate.example/page",
      ];
      egScopes.push(
        makeScope({
          keyword: `عشب صناعي ${i}`,
          projectName: `Egypt Project ${((i - 1) % 3) + 1}`,
          projectId: `proj-eg-${((i - 1) % 3) + 1}`,
          rows: shared
            .concat(unique)
            .map((url, index) => ({ position: index + 1, url })),
        }),
      );
    }
    return [...ksaScopes, ...egScopes];
  }

  it("selects exactly 18 Egypt + 2 KSA scopes coherently within 100 unique URLs", () => {
    const manifest = selectCoherentOfflinePilotManifest({
      scopes: buildSyntheticScopes(),
      evaluatedAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(manifest.scopes).toHaveLength(20);
    const ksaSelected = manifest.scopes.filter(
      (scope) => scope.locationCode === 2682,
    );
    const egSelected = manifest.scopes.filter(
      (scope) => scope.locationCode === 2818,
    );
    expect(ksaSelected).toHaveLength(2);
    expect(egSelected).toHaveLength(18);
    expect(manifest.selectionComplete).toBe(true);
    expect(manifest.uniqueSpecificUrlCount).toBeLessThanOrEqual(100);
    expect(manifest.batchTargetUrls).toHaveLength(
      manifest.uniqueSpecificUrlCount,
    );
  });

  it("never truncates a keyword's SERP URL list mid-cohort", () => {
    const scopes = buildSyntheticScopes();
    const manifest = selectCoherentOfflinePilotManifest({
      scopes,
      evaluatedAt: new Date("2026-12-01T00:00:00.000Z"),
    });
    for (const selected of manifest.scopes) {
      const original = scopes.find(
        (scope) =>
          scope.keyword === selected.keyword &&
          scope.locationCode === selected.locationCode,
      );
      expect(original).toBeDefined();
      if (!original) {
        throw new Error(`Missing original scope for ${selected.keyword}`);
      }
      // Every original row appears in the manifest with its position kept.
      expect(selected.entries).toHaveLength(original.rows.length);
      for (const row of original.rows) {
        const entry = selected.entries.find((e) => e.position === row.position);
        expect(entry?.rawUrl).toBe(row.url);
      }
    }
  });

  it("excludes root URLs from batching while preserving them in the manifest", () => {
    const scopes = [
      makeScope({
        keyword: "جمنازيوم",
        rows: [
          { position: 1, url: "https://gymcenter.eg/" },
          { position: 2, url: "https://gymcenter.eg/products/dumbbells" },
          { position: 3, url: "broken url" },
        ],
      }),
      makeScope({
        keyword: "جمنازيوم منزلي",
        rows: [
          { position: 1, url: "https://fitness.eg/home-gym" },
          { position: 2, url: "https://fitness.eg/" },
        ],
      }),
    ];
    const manifest = selectCoherentOfflinePilotManifest({
      scopes,
      ksaScopeCount: 0,
      egyptScopeCount: 2,
      evaluatedAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(
      manifest.scopes.every(
        (scope) => scope.entries.length === scope.rows.length,
      ),
    ).toBe(true);
    // Only specific pages became batch targets.
    expect(manifest.batchTargetUrls).toEqual([
      "https://fitness.eg/home-gym",
      "https://gymcenter.eg/products/dumbbells",
    ]);
    expect(manifest.uniqueSpecificUrlCount).toBe(2);
    expect(manifest.skippedRootUrlCount).toBe(2);
    expect(manifest.skippedInvalidUrlCount).toBe(1);
  });

  it("collapses URLs that differ only by ephemeral tracking params across scopes", () => {
    const manifest = selectCoherentOfflinePilotManifest({
      scopes: [
        makeScope({
          keyword: "عشب صناعي أ",
          rows: [
            {
              position: 1,
              url: "https://turf.eg/grass?utm_source=google&srsltid=1",
            },
          ],
        }),
        makeScope({
          keyword: "عشب صناعي ب",
          rows: [
            {
              position: 1,
              url: "https://turf.eg/grass?utm_source=bing&gclid=zz",
            },
          ],
        }),
        makeScope({
          keyword: "عشب صناعي ج",
          rows: [{ position: 1, url: "https://turf.eg/grass" }],
        }),
      ],
      ksaScopeCount: 0,
      egyptScopeCount: 3,
      evaluatedAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(manifest.batchTargetUrls).toEqual(["https://turf.eg/grass"]);
    expect(manifest.uniqueSpecificUrlCount).toBe(1);
    expect(manifest.rawSpecificPageRowCount).toBe(3);
    expect(manifest.inputScopeCount).toBe(3); // dedup does not drop distinct runs
  });

  it("computes freshness, historical age, and the non-contemporaneous warning", () => {
    const manifest = selectCoherentOfflinePilotManifest({
      scopes: [
        makeScope({
          keyword: "وو",
          observedAt: "2026-10-20T00:00:00.000Z",
          rows: [{ position: 1, url: "https://old.eg/page" }],
        }),
        makeScope({
          keyword: "ووو",
          observedAt: "2026-11-15T00:00:00.000Z",
          rows: [{ position: 1, url: "https://newer.eg/page" }],
        }),
      ],
      ksaScopeCount: 0,
      egyptScopeCount: 2,
      evaluatedAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(manifest.oldestObservedAt).toBe("2026-10-20T00:00:00.000Z");
    expect(manifest.newestObservedAt).toBe("2026-11-15T00:00:00.000Z");
    expect(manifest.minAgeDays).toBe(16);
    expect(manifest.maxAgeDays).toBe(42);
    expect(manifest.isHistoricalNonContemporaneous).toBe(true);
    expect(
      manifest.warnings.some((w) => /NOT contemporaneous evidence/i.test(w)),
    ).toBe(true);
  });

  it("marks the cohort incomplete instead of exceeding the URL budget", () => {
    // urlBudget: 3; KSA scope (2 unique) + two disjoint Egypt scopes (2 and 1
    // unique) never all fit: only one Egypt scope can join.
    const manifest = selectCoherentOfflinePilotManifest({
      scopes: [
        makeScope({
          keyword: "كلمة خليجية",
          locationCode: 2682,
          rows: [
            { position: 1, url: "https://sa1.example/football" },
            { position: 2, url: "https://sa1.example/jersey" },
          ],
        }),
        makeScope({
          keyword: "عشب أ",
          rows: [{ position: 1, url: "https://a.eg/turf" }],
        }),
        makeScope({
          keyword: "عشب ب",
          rows: [{ position: 1, url: "https://b.eg/turf" }],
        }),
      ],
      ksaScopeCount: 1,
      egyptScopeCount: 2,
      maxUniqueSpecificUrls: 3,
      evaluatedAt: new Date("2026-12-01T00:00:00.000Z"),
    });

    expect(manifest.selectionComplete).toBe(false);
    expect(manifest.uniqueSpecificUrlCount).toBeLessThanOrEqual(3);
    // At least the 2-URL KSA scope plus nothing else beyond budget fits, or
    // one Egypt scope replaced it: either way every selected scope is intact.
    expect(manifest.scopes.every((scope) => scope.entries.length >= 1)).toBe(
      true,
    );
    expect(manifest.warnings.some((w) => /limit|budget|cohort/i.test(w))).toBe(
      true,
    );
  });
});

describe("buildIndependentAuthorityPilotBudget", () => {
  it("prices the bounded pilot at 10 authority + 2 refdomains credits per URL", () => {
    const budget = buildIndependentAuthorityPilotBudget({
      uniqueUrlCount: 100,
    });
    expect(budget).toEqual({
      uniqueUrlCount: 100,
      maxUniqueUrls: 100,
      authorityBatches: 1,
      refdomainsBatches: 1,
      entitlementPreflights: 1,
      maxHttpRequests: 3,
      authorityCredits: 1000,
      refdomainsCredits: 200,
      combinedCreditsPerUrl: 12,
      estimatedTotalDataApiCredits: 1200,
      maxDataApiCredits: 1200,
      serperCredits: 0,
      mangoolsCredits: 0,
      retries: 0,
      subjectToProtectedWorkflowVerification: true,
    });
  });

  it("prices smaller cohorts proportionally", () => {
    const budget = buildIndependentAuthorityPilotBudget({ uniqueUrlCount: 58 });
    expect(budget.authorityCredits).toBe(580);
    expect(budget.refdomainsCredits).toBe(116);
    expect(budget.estimatedTotalDataApiCredits).toBe(696);
    expect(budget.maxHttpRequests).toBe(3);
  });

  it("rejects cohorts above the 100-URL cap or the 1200-credit cap", () => {
    expect(() =>
      buildIndependentAuthorityPilotBudget({ uniqueUrlCount: 101 }),
    ).toThrow(/batch cap/i);
    expect(() =>
      buildIndependentAuthorityPilotBudget({ uniqueUrlCount: -1 }),
    ).toThrow(/Invalid uniqueUrlCount/i);
  });
});

describe("parseAndMergeIndependentAuthorityPilotBatch", () => {
  const orgScope = makeScope({
    keyword: "عشب صناعي أ",
    rows: [
      { position: 1, url: "https://turf.eg/grass?srsltid=NOISE" },
      { position: 2, url: "https://turf.eg/grass" }, // duplicate canonical URL
      { position: 3, url: "https://sports-eg.com/futsal-cage" },
      { position: 4, url: "https://wikipedia-eg.org/wiki/ملعب" },
    ],
  });
  const foreignScope: SerpPilotScopeInput = {
    ...makeScope({
      keyword: "عشب صناعي ب",
      rows: [{ position: 1, url: "https://foreign.eg/page" }],
    }),
    organizationId: "org-someone-else",
  };

  const canonicalManifest = selectCoherentOfflinePilotManifest({
    scopes: [orgScope],
    ksaScopeCount: 0,
    egyptScopeCount: 1,
    evaluatedAt: new Date("2026-12-01T00:00:00.000Z"),
  });
  const foreignManifest = selectCoherentOfflinePilotManifest({
    scopes: [foreignScope],
    ksaScopeCount: 0,
    egyptScopeCount: 1,
    evaluatedAt: new Date("2026-12-01T00:00:00.000Z"),
  });
  const manifestEntries = [
    ...canonicalManifest.scopes,
    ...foreignManifest.scopes,
  ];

  const requested = canonicalManifest.batchTargetUrls;
  // turf page + futsal page + wiki page
  const turf = requested.find((url) => url.includes("turf.eg")) ?? "";
  const futsal = requested.find((url) => url.includes("sports-eg.com")) ?? "";
  const wiki = requested.find((url) => url.includes("wikipedia")) ?? "";

  const buildMockResponses = (): {
    authorityRawResponse: unknown;
    refdomainsRawResponse: unknown;
  } => ({
    // turf: complete with numeric values; sports: 0-valued page authority,
    // arriving with utm dust that must be stripped for exact matching;
    // wiki: measured refdomains but missing (null) authority values.
    // Plus one unrequested target exercising mismatch reporting.
    authorityRawResponse: {
      passthrough_upstream_field: "tolerated",
      pages: [
        {
          url: `${futsal}?utm_source=serp`,
          inlink_rank: 0,
          domain_inlink_rank: 12,
        },
        { url: turf, inlink_rank: 41, domain_inlink_rank: 58 },
        { url: wiki, inlink_rank: null, domain_inlink_rank: null },
        { url: "https://unrequested.example/other-page", inlink_rank: 99 },
      ],
    },
    refdomainsRawResponse: {
      metrics: [
        { target: turf, refdomains: "173" },
        { target: futsal, refdomains: 0 },
        { target: wiki, refdomains: 7 },
        { target: "https://unrequested.example/other-page", refdomains: 5 },
      ],
    },
  });

  it("performs the full 11-check mocked verification contract", () => {
    const mocked = buildMockResponses();
    const merged = parseAndMergeIndependentAuthorityPilotBatch({
      organizationId: ORG,
      manifestEntries,
      ...mocked,
      fetchedAt: new Date("2026-12-01T12:00:00.000Z"),
    });

    // (1) Organization isolation: the other-organization scope is skipped and
    // never contributes targets.
    expect(merged.organizationId).toBe(ORG);
    expect(merged.skippedWrongOrgCount).toBe(1);
    expect(merged.includedScopeCount).toBe(1);
    expect(
      merged.records.every((r) => !r.canonicalUrl.includes("foreign.eg")),
    ).toBe(true);

    // (2) Batch deduplication: 4 raw positions (turf duplicated) vs 3 unique
    // requested URLs.
    expect(merged.rawPositionCount).toBe(4);
    expect(merged.uniqueRequestedUrlCount).toBe(3);
    expect(merged.rawPositionCount).toBeGreaterThan(
      merged.uniqueRequestedUrlCount,
    );

    // (1) Exact canonical URL matching (tracking dust stripped on both sides).
    expect(merged.matchedAuthorityUrlCount).toBe(3);
    expect(merged.matchedRefdomainsUrlCount).toBe(3);
    expect(merged.missingAuthorityUrls).toEqual([]);
    expect(merged.missingRefdomainsUrls).toEqual([]);

    // (8) Response target mismatch reported, never silently merged.
    expect(merged.unexpectedAuthorityTargets).toEqual([
      "https://unrequested.example/other-page",
    ]);
    expect(merged.unexpectedRefdomainsTargets).toEqual([
      "https://unrequested.example/other-page",
    ]);

    // (3) Page authority, (4) domain authority, (5) referring domains.
    const turfRecord = merged.records.find((r) => r.canonicalUrl === turf);
    expect(turfRecord?.inlinkRank).toBe(41);
    expect(turfRecord?.domainInlinkRank).toBe(58);
    expect(turfRecord?.refDomains).toBe(173);
    expect(turfRecord?.completeness).toBe("complete");

    // (6) Numeric zero preserved as 0 (never null) for both authority and
    // refdomains.
    const futsalRecord = merged.records.find((r) => r.canonicalUrl === futsal);
    expect(futsalRecord?.inlinkRank).toBe(0);
    expect(futsalRecord?.domainInlinkRank).toBe(12);
    expect(futsalRecord?.refDomains).toBe(0);
    expect(futsalRecord?.completeness).toBe("complete");

    // (7) Missing measurements stay null.
    const wikiRecord = merged.records.find((r) => r.canonicalUrl === wiki);
    expect(wikiRecord?.inlinkRank).toBeNull();
    expect(wikiRecord?.domainInlinkRank).toBeNull();
    expect(wikiRecord?.refDomains).toBe(7);
    expect(wikiRecord?.completeness).toBe("complete");

    // (10) Provider provenance recorded verbatim.
    expect(merged.provenance).toEqual({
      provider: "seranking",
      authorityEndpoint: "/v1/backlinks/authority",
      refdomainsEndpoint: "/v1/backlinks/refdomains/count",
      metricSystem: "seranking_inlink_rank",
      notEquivalentTo: ["moz_pa", "moz_da", "mangools_lps"],
    });
    expect(merged.fetchedAt).toBe("2026-12-01T12:00:00.000Z");

    // Engine C stays blocked; no numeric KD anywhere.
    expect(merged.engineCStatus).toBe("inactive_blocked");
    expect(merged.numericKd).toBeNull();
    expect(merged.activationAllowed).toBe(false);
  });

  it("reports partial_authority_only, partial_refdomains_only, and missing completeness classes", () => {
    const mocked = buildMockResponses();
    const authority = mocked.authorityRawResponse as { pages: unknown[] };
    const refdomains = mocked.refdomainsRawResponse as { metrics: unknown[] };
    // futsal loses its refdomains row -> partial_authority_only.
    refdomains.metrics = refdomains.metrics.filter(
      (item) => (item as { target: string }).target !== futsal,
    );
    // wiki loses its authority page -> partial_refdomains_only.
    authority.pages = authority.pages.filter(
      (page) => !(page as { url: string }).url.startsWith(wiki),
    );
    // turf loses both -> missing.
    refdomains.metrics = refdomains.metrics.filter(
      (item) => (item as { target: string }).target !== turf,
    );
    authority.pages = authority.pages.filter(
      (page) => (page as { url: string }).url !== turf,
    );

    const merged = parseAndMergeIndependentAuthorityPilotBatch({
      organizationId: ORG,
      manifestEntries,
      authorityRawResponse: authority,
      refdomainsRawResponse: refdomains,
      fetchedAt: "2026-12-01T09:00:00.000Z",
    });

    const byUrl = new Map(merged.records.map((r) => [r.canonicalUrl, r]));
    expect(byUrl.get(futsal)?.completeness).toBe("partial_authority_only");
    expect(byUrl.get(futsal)?.refDomains).toBeNull();
    expect(byUrl.get(futsal)?.inlinkRank).toBe(0);
    expect(byUrl.get(wiki)?.completeness).toBe("partial_refdomains_only");
    expect(byUrl.get(wiki)?.inlinkRank).toBeNull();
    expect(byUrl.get(turf)?.completeness).toBe("missing");
    expect(merged.missingAuthorityUrls).toContain(wiki);
    expect(merged.missingRefdomainsUrls).toContain(futsal);
    expect(merged.missingAuthorityUrls).toContain(turf);
    expect(merged.missingRefdomainsUrls).toContain(turf);
    // Engine C remains blocked with no numeric KD, even on partial evidence.
    expect(merged.engineCStatus).toBe("inactive_blocked");
    expect(merged.numericKd).toBeNull();
  });

  it("rejects malformed upstream payloads instead of guessing", () => {
    expect(() =>
      parseAndMergeIndependentAuthorityPilotBatch({
        organizationId: ORG,
        manifestEntries,
        authorityRawResponse: { not_pages: true },
        refdomainsRawResponse: { metrics: [] },
        fetchedAt: new Date(),
      }),
    ).toThrow();
    expect(() =>
      parseAndMergeIndependentAuthorityPilotBatch({
        organizationId: ORG,
        manifestEntries,
        authorityRawResponse: { pages: [] },
        refdomainsRawResponse: { not_metrics: true },
        fetchedAt: new Date(),
      }),
    ).toThrow();
  });
});
