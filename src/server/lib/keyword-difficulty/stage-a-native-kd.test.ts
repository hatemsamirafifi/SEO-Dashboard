import { describe, expect, it, vi } from "vitest";
import {
  buildStageANativeKdPilotPlan,
  computeStageAManifestAllocation,
  planStageAOprBulkBatches,
  STAGE_A_NATIVE_KD_MANIFEST,
} from "./stage-a-native-kd-manifest";
import {
  evaluateStageANativeKdCandidates,
  scoreArabicTitleAlignment,
} from "./stage-a-native-kd-models";
import { analyzePublicPageStructureSafely } from "./stage-a-page-structure";
import {
  buildLongitudinalEvaluationProtocol,
  createStageABlindedReviewPacket,
  evaluateStageAValidationComparison,
  runNativeKdMathematicalAudit,
} from "./stage-a-validation-harness";

function readFetchUrl(url: RequestInfo | URL): string {
  return typeof url === "string"
    ? url
    : url instanceof URL
      ? url.href
      : url.url;
}

function makeSyntheticSerpItems(options?: {
  rootPath?: string;
  oprScores?: (number | null)[];
  subdomainAtFirst?: boolean;
}) {
  const path = options?.rootPath ?? "/guide";
  return Array.from({ length: 10 }, (_, idx) => {
    const oprVal = options?.oprScores ? options.oprScores[idx] : 1.5;
    const isSub = options?.subdomainAtFirst && idx === 0;
    const host = isSub ? "blog.example.com" : `site${idx}.com`;
    return {
      rank: idx + 1,
      url: `https://${host}${path}`,
      title: idx < 5 ? "تجهيز ملاعب نجيل صناعي" : "مقالة عامة",
      inferredResultIntent: "commercial" as const,
      pageStructure: {
        wordCount: 950,
        h1Text: "تجهيز ملاعب نجيل صناعي",
        h1Count: 1,
        h2Count: 4,
        hasCanonical: true,
        hasStructuredData: true,
        internalLinkCount: 14,
        externalLinkCount: 2,
      },
      opr: {
        found: oprVal !== null,
        openPageRank: oprVal,
        globalRank:
          oprVal !== null
            ? Math.max(1000, Math.round(1e9 / Math.pow(10, oprVal)))
            : null,
        authorityWeightedReferringDomains:
          oprVal !== null ? Math.round(oprVal * 10) : null,
        authorityScope: isSub
          ? ("subdomain_host" as const)
          : ("registered_domain" as const),
        ...(isSub
          ? {
              subdomainFound: true,
              subdomainOpenPageRank: 0.4,
              subdomainGlobalRank: 80_000_000,
            }
          : {}),
      },
    };
  });
}

describe("Stage A Native KD Candidate Models & Math Audit", () => {
  it("keeps the entire Candidate A output invariant to OPR inputs and abstains on insufficient SERP evidence", () => {
    const serp = {
      keyword: "تجهيز ملاعب صناعية",
      locationCode: 2682 as const,
      languageCode: "ar" as const,
      declaredIntent: "commercial" as const,
      serpObservedAt: "2026-12-08T19:00:00Z",
      serperDeviceProvenance: "verified_desktop" as const,
      serpFeatures: {},
    };
    const enriched = makeSyntheticSerpItems({
      subdomainAtFirst: true,
      oprScores: [0, 1, 2, 3, 4, 5, 6, 7, 8, 10],
    });
    const stripped = enriched.map(({ opr: _opr, ...row }) => row);
    const withoutOpr = evaluateStageANativeKdCandidates({
      ...serp,
      items: stripped,
      oprAsOf: null,
    });
    const withOpr = evaluateStageANativeKdCandidates({
      ...serp,
      items: enriched,
      oprAsOf: "2026-12-08",
      oprDerivedUseAuthorized: true,
    });
    expect(withoutOpr.candidateA.score).not.toBeNull();
    expect(withOpr.candidateA).toEqual(withoutOpr.candidateA);
    expect(withoutOpr.candidateB.score).toBeNull();
    const sparse = evaluateStageANativeKdCandidates({
      ...serp,
      items: enriched.slice(0, 4),
      oprAsOf: "2026-12-08",
      oprDerivedUseAuthorized: false,
    });
    expect(sparse.candidateA).toMatchObject({
      score: null,
      abstained: true,
      abstentionReason: "ABSTAIN_INSUFFICIENT_SERP_POSITIONS",
    });
    expect(sparse.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
  });

  it("passes all mathematical sanity properties without stretching scores or leaking Engine C", () => {
    const audit = runNativeKdMathematicalAudit();
    expect(audit.checks).toEqual({
      monotonicityHighExceedsLow: true,
      rankPositionSensitivity: true,
      lowAuthorityFloorDifferentiation: true,
      missingOprAbstainsCleanly: true,
      arabicMorphologyMatchWorks: true,
      confidenceSeparatedFromDifficulty: true,
      explainableAdditivity: true,
    });
    expect(audit.attainableRanges.candidateA.artificiallyStretched).toBe(false);
    expect(audit.attainableRanges.candidateB.artificiallyStretched).toBe(false);
    expect(audit.attainableRanges.candidateA.min).toBeGreaterThan(0);
    expect(audit.attainableRanges.candidateA.max).toBeLessThan(100);
  });

  it("treats Arabic morphology variants accurately and treats root vs deep-page format symmetrically", () => {
    const morph = scoreArabicTitleAlignment(
      "تجهيز ملاعب صناعية",
      "افضل شركات لتجهيز الملاعب الصناعيه بالرياض",
    );
    expect(morph.stemTokenOverlapRatio).toBe(1);
    expect(morph.alignment01).toBeGreaterThan(0.7);

    const commonArgs = {
      keyword: "تجهيز ملاعب صناعية",
      locationCode: 2682 as const,
      languageCode: "ar" as const,
      declaredIntent: "commercial" as const,
      serpObservedAt: "2026-12-08T19:00:00Z",
      serperDeviceProvenance: "default_unverified_no_device_param" as const,
      serpFeatures: {
        hasAds: false,
        hasLocalPack: false,
        hasShopping: false,
        hasAiOverview: false,
        hasKnowledgeGraph: false,
        hasFeaturedSnippet: false,
      },
      oprAsOf: "2026-11-01",
      oprDerivedUseAuthorized: false,
    };

    const allRoot = evaluateStageANativeKdCandidates({
      ...commonArgs,
      items: makeSyntheticSerpItems({ rootPath: "/" }),
    });
    const allDeep = evaluateStageANativeKdCandidates({
      ...commonArgs,
      items: makeSyntheticSerpItems({ rootPath: "/turf-guide" }),
    });

    expect(allRoot.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(allRoot.candidateA.score).toBe(allDeep.candidateA.score);
    expect(allRoot.candidateA.rootUrlShare01).toBe(1);
    expect(allDeep.candidateA.deepPageShare01).toBe(1);
    expect(allRoot.candidateB.executionEligibility).toBe(
      "synthetic_only_pending_licensing_decision",
    );
  });

  it("uses subdomain host authority when applicable and resists extreme authority outliers", () => {
    const subEval = evaluateStageANativeKdCandidates({
      keyword: "تجهيز ملاعب صناعية",
      locationCode: 2682,
      languageCode: "ar",
      declaredIntent: "commercial",
      serpObservedAt: "2026-12-08T19:00:00Z",
      serperDeviceProvenance: "verified_desktop",
      serpFeatures: {
        hasAds: false,
        hasLocalPack: false,
        hasShopping: false,
        hasAiOverview: false,
        hasKnowledgeGraph: false,
        hasFeaturedSnippet: false,
      },
      oprAsOf: "2026-11-01",
      oprDerivedUseAuthorized: true,
      items: makeSyntheticSerpItems({ subdomainAtFirst: true }),
    });
    expect(subEval.candidateB.hostLevelUsedCount).toBe(1);
    expect(subEval.candidateB.executionEligibility).toBe(
      "authorized_stage_a_research",
    );

    const normal = evaluateStageANativeKdCandidates({
      keyword: "تجهيز ملاعب صناعية",
      locationCode: 2682,
      languageCode: "ar",
      declaredIntent: "commercial",
      serpObservedAt: "2026-12-08T19:00:00Z",
      serperDeviceProvenance: "verified_desktop",
      serpFeatures: {
        hasAds: false,
        hasLocalPack: false,
        hasShopping: false,
        hasAiOverview: false,
        hasKnowledgeGraph: false,
        hasFeaturedSnippet: false,
      },
      oprAsOf: "2026-11-01",
      oprDerivedUseAuthorized: true,
      items: makeSyntheticSerpItems({
        oprScores: [1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5],
      }),
    });
    const singleOutlier = evaluateStageANativeKdCandidates({
      keyword: "تجهيز ملاعب صناعية",
      locationCode: 2682,
      languageCode: "ar",
      declaredIntent: "commercial",
      serpObservedAt: "2026-12-08T19:00:00Z",
      serperDeviceProvenance: "verified_desktop",
      serpFeatures: {
        hasAds: false,
        hasLocalPack: false,
        hasShopping: false,
        hasAiOverview: false,
        hasKnowledgeGraph: false,
        hasFeaturedSnippet: false,
      },
      oprAsOf: "2026-11-01",
      oprDerivedUseAuthorized: true,
      items: makeSyntheticSerpItems({
        oprScores: [1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 9.8],
      }),
    });
    const diff =
      (singleOutlier.candidateB.score ?? 0) - (normal.candidateB.score ?? 0);
    expect(diff).toBeGreaterThan(0);
    expect(diff).toBeLessThan(8);
  });
});

describe("Stage A Manifest, Budget, and Licensing Envelope", () => {
  it("reports corrected exact manifest allocations, dry-run budget caps, and deduplicated OPR chunking", () => {
    const alloc = computeStageAManifestAllocation(STAGE_A_NATIVE_KD_MANIFEST);
    expect(alloc).toMatchObject({
      totalKeywords: 20,
      egyptCount: 10,
      saudiCount: 10,
      arabicCount: 18,
      englishCount: 2,
      crossNicheCount: 9,
      byNiche: {
        sports_construction: 11,
        healthcare: 3,
        real_estate: 2,
        local_services: 2,
        ecommerce: 2,
      },
      byIntent: { informational: 5, commercial: 8, transactional: 7 },
      byTier: { head: 5, mid_tail: 8, long_tail: 7 },
      deviceProvenance: "default_unverified_no_device_param",
    });

    const plan = buildStageANativeKdPilotPlan();
    expect(plan.dryRunOnly).toBe(true);
    expect(plan.executedRequests).toBe(0);
    expect(plan.executionMode).toBe("candidate_a_only");
    expect(plan.authorizationCaps).toEqual({
      serperSearchRequestsMax: 20,
      oprUniqueRegisteredDomainsMax: 200,
      oprBulkRequestsMax: 2,
      oprIncludeHistory: false,
      oprProcessingMode: "request_scoped_no_persistent_mirror",
      maxPaidExpenditureUsd: 0,
      seRankingRequests: 0,
      mangoolsRequests: 0,
      brightDataRequests: 0,
      externalAiRequests: 0,
    });
    expect(plan.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(plan.approvalEnvelope.approvalDigestSha256).toMatch(
      /^[a-f0-9]{64}$/u,
    );

    const urls = Array.from(
      { length: 240 },
      (_, i) => `https://www.dom${i % 150}.com/page-${i}`,
    );
    const batches = planStageAOprBulkBatches(urls);
    expect(batches.uniqueRegisteredDomains).toHaveLength(150);
    expect(batches.bulkRequestCount).toBe(2);
    expect(batches.includeHistory).toBe(false);
    expect(batches.exceedsCap).toBe(false);
  });
});

describe("Stage A Safe Public Page Structural Analyzer", () => {
  it("enforces SSRF guards, robots.txt disallow, redirect caps, byte bounds, and anti-bot abstention without archiving HTML", async () => {
    const ssrfRes = await analyzePublicPageStructureSafely({
      url: "http://127.0.0.1/admin",
      keyword: "ملاعب",
      minHostSpacingMs: 0,
    });
    expect(ssrfRes.status).toBe("ssrf_blocked");
    expect(ssrfRes.features.wordCount).toBeNull();

    const robotsFetch = vi.fn(async (url: RequestInfo | URL) => {
      const s = readFetchUrl(url);
      if (s.endsWith("/robots.txt")) {
        return new Response("User-agent: *\nDisallow: /private/\n", {
          status: 200,
        });
      }
      return new Response("<html><title>Blocked</title></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    const robotsRes = await analyzePublicPageStructureSafely({
      url: "https://public.example/private/page",
      keyword: "ملاعب",
      fetchFn: robotsFetch as typeof fetch,
      minHostSpacingMs: 0,
    });
    expect(robotsRes.status).toBe("robots_disallowed");
    expect(robotsRes.robotsAllowed).toBe(false);
    expect(robotsFetch).toHaveBeenCalledTimes(1);

    const redirectSsrfFetch = vi.fn(async (url: RequestInfo | URL) => {
      const s = readFetchUrl(url);
      if (s.endsWith("/robots.txt")) return new Response("", { status: 404 });
      return new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data" },
      });
    });
    const redirBlocked = await analyzePublicPageStructureSafely({
      url: "https://redirect.example/start",
      keyword: "ملاعب",
      fetchFn: redirectSsrfFetch as typeof fetch,
      minHostSpacingMs: 0,
    });
    expect(redirBlocked.status).toBe("ssrf_blocked");

    const wafFetch = vi.fn(async (url: RequestInfo | URL) => {
      const s = readFetchUrl(url);
      if (s.endsWith("/robots.txt")) return new Response("", { status: 404 });
      return new Response("Just a moment... cf-browser-verification", {
        status: 403,
        headers: { "content-type": "text/html", "cf-mitigated": "challenge" },
      });
    });
    const wafBlocked = await analyzePublicPageStructureSafely({
      url: "https://protected.example/page",
      keyword: "ملاعب",
      fetchFn: wafFetch as typeof fetch,
      minHostSpacingMs: 0,
    });
    expect(wafBlocked.status).toBe("access_blocked");
    expect(wafBlocked.features.wordCount).toBeNull();
    expect(wafFetch).toHaveBeenCalledTimes(2); // robots + single page try, 0 bypass retries

    const okHtml = `<html><head><title>ملعب نجيل</title><link rel="canonical" href="https://valid.example/p"/><script type="application/ld+json">{}</script></head><body><h1>تجهيز ملاعب نجيل صناعي</h1><h2>المقاسات</h2><p>${"كلمة ".repeat(50)}</p><a href="/about">a</a><a href="https://other.example">b</a></body></html>`;
    const okFetch = vi.fn(async (url: RequestInfo | URL) => {
      const s = readFetchUrl(url);
      if (s.endsWith("/robots.txt"))
        return new Response("User-agent: *\nAllow: /\n", { status: 200 });
      return new Response(okHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });
    const okRes = await analyzePublicPageStructureSafely({
      url: "https://valid.example/p",
      keyword: "تجهيز ملاعب",
      fetchFn: okFetch as typeof fetch,
      minHostSpacingMs: 0,
      maxBytes: 262_144,
    });
    expect(okRes.status).toBe("ok");
    expect(okRes.rawHtmlArchived).toBe(false);
    expect(okRes.features.hasCanonical).toBe(true);
    expect(okRes.features.hasStructuredData).toBe(true);
    expect(okRes.features.internalLinkCount).toBe(1);
    expect(okRes.features.externalLinkCount).toBe(1);
    expect(okRes.features.wordCount).toBeGreaterThan(40);
  });
});

describe("Stage A Validation Harness & Longitudinal Protocol", () => {
  it("computes 4-way evaluation, enforces blinded human review, and excludes Candidate B unless authorized", () => {
    const packet = createStageABlindedReviewPacket(
      STAGE_A_NATIVE_KD_MANIFEST,
      new Map(),
    );
    expect(packet.aiGeneratedLabelsProhibited).toBe(true);
    expect(packet.minimumIndependentHumanRaters).toBe(2);
    expect(packet.items).toHaveLength(20);

    const observations = [
      {
        keywordId: "sta-01",
        isAiGeneratedLabel: false as const,
        raterOrdinals: [1, 2],
        adjudicatedHumanOrdinal: 1,
        adjudicatorBlinded: true as const,
        candidateAScore: 22,
        candidateBScore: 18,
        titleBaselineScore: 20,
        domainBaselineScore: 12,
        oprMissingRate01: 0.1,
        pageStructureMissingRate01: 0.2,
      },
      {
        keywordId: "sta-02",
        isAiGeneratedLabel: false as const,
        raterOrdinals: [2, 2],
        adjudicatedHumanOrdinal: 2,
        adjudicatorBlinded: true as const,
        candidateAScore: 35,
        candidateBScore: 31,
        titleBaselineScore: 30,
        domainBaselineScore: 25,
        oprMissingRate01: 0.1,
        pageStructureMissingRate01: 0.2,
      },
      {
        keywordId: "sta-03",
        isAiGeneratedLabel: false as const,
        raterOrdinals: [3, 4],
        adjudicatedHumanOrdinal: 4,
        adjudicatorBlinded: true as const,
        candidateAScore: 58,
        candidateBScore: 60,
        titleBaselineScore: 45,
        domainBaselineScore: 55,
        oprMissingRate01: 0.2,
        pageStructureMissingRate01: 0.3,
      },
      {
        keywordId: "sta-04",
        isAiGeneratedLabel: false as const,
        raterOrdinals: [5, 5],
        adjudicatedHumanOrdinal: 5,
        adjudicatorBlinded: true as const,
        candidateAScore: 74,
        candidateBScore: 79,
        titleBaselineScore: 50,
        domainBaselineScore: 70,
        oprMissingRate01: 0.0,
        pageStructureMissingRate01: 0.1,
      },
    ];

    const restricted = evaluateStageAValidationComparison({
      observations,
      oprDerivedUseAuthorized: false,
    });
    expect(restricted.feasibilityValidationOnly).toBe(true);
    expect(restricted.productionAccuracyClaimed).toBe(false);
    expect(restricted.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(restricted.models.candidateA.spearmanRho).toBe(1);
    expect(restricted.models.candidateB.excludedSyntheticOnly).toBe(true);
    expect(
      restricted.models.domainAuthorityBaseline.excludedSyntheticOnly,
    ).toBe(true);

    const authorized = evaluateStageAValidationComparison({
      observations,
      oprDerivedUseAuthorized: true,
    });
    expect(authorized.models.candidateB.excludedSyntheticOnly).toBe(false);
    expect(authorized.interRaterAgreement.weightedCohensKappa).toBeGreaterThan(
      0.8,
    );

    const longitudinal = buildLongitudinalEvaluationProtocol();
    expect(longitudinal.separateFromBlindedHumanReview).toBe(true);
    expect(longitudinal.mangoolsExcludedFromEvaluation).toBe(true);
    expect(longitudinal.kgrKeptSeparate).toBe(true);
  });
});
