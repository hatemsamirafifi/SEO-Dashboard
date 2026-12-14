import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateAllPhase5bCandidates,
  evaluatePhase5bCandidate,
  PHASE_5B_CANDIDATE_SPECIFICATIONS,
} from "./phase-5b-candidates";
import { extractPhase5bFeatures } from "./phase-5b-features";
import {
  buildPhase5bKeywordResearchPreviewExtension,
  buildPhase5bSamReadOnlyPreviewExtension,
} from "./phase-5b-preview-contracts";
import {
  PHASE_5B_CANDIDATE_IDS,
  buildValidSerpInput,
} from "./phase-5b-test-fixtures";
import { PHASE_5B_DIFFICULTY_DEFINITION } from "./phase-5b-types";
import {
  analyzeGroupedValidationSplits,
  createPhase5bRealWorldValidationProtocol,
} from "./phase-5b-validation-protocol";

describe("Phase 5B — experimental KD definition, feature engineering, candidates & guards", () => {
  it("1. explicitly defines difficulty as relative competition pressure, distinct from feasibility & probability", () => {
    expect(PHASE_5B_DIFFICULTY_DEFINITION.measures).toContain(
      "relative organic competition pressure associated with entering Google's top 10",
    );
    expect(PHASE_5B_DIFFICULTY_DEFINITION.isProbabilityEstimate).toBe(false);
    expect(PHASE_5B_DIFFICULTY_DEFINITION.isTargetDomainPersonalized).toBe(
      false,
    );
    expect(PHASE_5B_DIFFICULTY_DEFINITION.calibrated).toBe(false);
    expect(Object.keys(PHASE_5B_CANDIDATE_SPECIFICATIONS)).toEqual([
      ...PHASE_5B_CANDIDATE_IDS,
    ]);
  });

  it("2. preserves numeric 0 vs missing null, never substitutes domain for page ILR, and applies Arabic-aware title matching", () => {
    const input = buildValidSerpInput({
      keyword: "شركات التسويق الرقمي",
      items: buildValidSerpInput().items.map((item, idx) =>
        idx === 0
          ? {
              ...item,
              url: "https://zero.example/blog/post",
              inlinkRank: 0,
              refDomains: 0,
              domainInlinkRank: 65,
              title: "دليل شركه التسويق الرقمى الشامل",
            }
          : idx === 1
            ? {
                ...item,
                url: "https://missing-page.example/guide",
                inlinkRank: null,
                refDomains: 25,
                domainInlinkRank: 75,
                title: "أسعار شركات تسويق رقمي في مصر",
              }
            : {
                ...item,
                inlinkRank: 22,
                domainInlinkRank: 45,
                refDomains: 12,
                title: "أفضل شركة تسويق إلكتروني",
              },
      ),
    });

    const features = extractPhase5bFeatures(input);
    expect(features.pageLevelLinkStrength.verifiedCount).toBe(9);
    expect(features.pageLevelLinkStrength.missingCount).toBe(1);
    expect(features.pageLevelLinkStrength.numericZeroCount).toBe(1);
    expect(features.referringDomainDistribution.verifiedZeroCount).toBe(1);
    // zero.example has domainInlinkRank 65 (>25), so refDomains=0 alone does NOT make it "weak".
    expect(
      features.weakCompetitorEvidence.opportunities.some((o) =>
        o.canonicalUrl.includes("zero.example"),
      ),
    ).toBe(false);
    // Arabic stem/alef/taa-marbuta/ya normalization matches title tokens.
    expect(
      features.titleRelevance.fullTokenCoverageCount,
    ).toBeGreaterThanOrEqual(2);
    // Domain-level missing page entry stays null at page level even with domainInlinkRank=75.
    const missingPage = features.competitors.find((c) =>
      c.canonicalUrl.includes("missing-page"),
    );
    expect(missingPage?.inlinkRank).toBeNull();
    expect(missingPage?.domainInlinkRank).toBe(75);
  });

  it("3. enforces every fail-closed abstention rule without ever defaulting to 0 or 50", () => {
    const base = buildValidSerpInput();

    const cases = [
      {
        name: "missing_required",
        input: {
          ...base,
          items: base.items.map((item) => ({ ...item, inlinkRank: null })),
        },
        expectedCode: "ABSTAIN_MISSING_REQUIRED_EVIDENCE",
      },
      {
        name: "low_coverage",
        input: {
          ...base,
          items: base.items.map((item, idx) =>
            idx < 3 ? { ...item, inlinkRank: null } : item,
          ),
        },
        expectedCode: "ABSTAIN_LOW_VERIFIED_PAGE_COVERAGE",
      },
      {
        name: "stale_authority",
        input: { ...base, authorityMeasuredAtUtc: "2026-11-01T12:00:00.000Z" },
        expectedCode: "ABSTAIN_STALE_AUTHORITY_EVIDENCE",
      },
      {
        name: "stale_serp",
        input: { ...base, serpMeasuredAtUtc: "2026-11-01T12:00:00.000Z" },
        expectedCode: "ABSTAIN_STALE_SERP_OBSERVATION",
      },
      {
        name: "temporal_skew",
        input: { ...base, authorityMeasuredAtUtc: "2026-12-03T12:00:00.000Z" },
        expectedCode: "ABSTAIN_TEMPORAL_SKEW_EXCEEDED",
      },
      {
        name: "uncertain_root_scope",
        input: {
          ...base,
          items: base.items.map((item, idx) =>
            idx === 0
              ? {
                  ...item,
                  url: "https://unverified-root.example/",
                  authorityScopeKind: undefined,
                  endpointSupportsHomepagePageScope: false,
                }
              : item,
          ),
        },
        expectedCode: "ABSTAIN_UNCERTAIN_ROOT_URL_SCOPE",
      },
      {
        name: "scope_mismatch",
        input: {
          ...base,
          expectedLocationCode: 2682,
          expectedDevice: "mobile" as const,
        },
        expectedCode: "ABSTAIN_SCOPE_INCOMPATIBLE",
      },
      {
        name: "conflicting_url_identity",
        input: {
          ...base,
          items: base.items.map((item, idx) =>
            idx === 7 ? { ...base.items[1], rank: 8, inlinkRank: 92 } : item,
          ),
        },
        expectedCode: "ABSTAIN_CONFLICTING_URL_IDENTITY",
      },
      {
        name: "unknown_semantics",
        input: { ...base, providerMetricSemanticsKnown: false },
        expectedCode: "ABSTAIN_UNKNOWN_PROVIDER_METRIC_SEMANTICS",
      },
    ] as const;

    for (const testCase of cases) {
      for (const candidateId of PHASE_5B_CANDIDATE_IDS) {
        const res = evaluatePhase5bCandidate(testCase.input, candidateId);
        expect(res.experimentalKd).toBeNull();
        expect(res.difficultyLabel).toBe("abstained");
        expect(res.triggeredAbstentionReasons).toContain(testCase.expectedCode);
        expect(res.confidenceTier).toBe("abstain");
        expect(res.productionEngineCStatus).toEqual({
          status: "inactive_blocked",
          activationAllowed: false,
          numericKd: null,
        });
      }
    }
  });

  it("4. satisfies all mathematical invariants: bounds, determinism, monotonicity, dedup, outlier resistance, rank sensitivity", () => {
    const baseInput = buildValidSerpInput();
    const baseResults = evaluateAllPhase5bCandidates(baseInput);
    const repeatResults = evaluateAllPhase5bCandidates(baseInput);

    // Determinism, finite bounds, and attested homepage support.
    for (const candidateId of PHASE_5B_CANDIDATE_IDS) {
      const r = baseResults[candidateId];
      expect(r.syntheticOnly).toBe(true);
      expect(r.calibrated).toBe(false);
      expect(r.experimentalKd).not.toBeNull();
      expect(r.experimentalKd!).toBeGreaterThanOrEqual(0);
      expect(r.experimentalKd!).toBeLessThanOrEqual(100);
      expect(Number.isFinite(r.experimentalKd!)).toBe(true);
      expect(r.rankAggregationComparison).toHaveLength(3);
      expect(repeatResults[candidateId]).toEqual(r);
    }

    // Harmless permutation invariance + deduplication of repeated canonical URL.
    const dupInput = buildValidSerpInput({
      items: [
        ...baseInput.items.slice(0, 9),
        { ...baseInput.items[1], rank: 10 },
      ],
    });
    const dupReversed = buildValidSerpInput({
      items: [...dupInput.items].toReversed(),
    });
    for (const candidateId of PHASE_5B_CANDIDATE_IDS) {
      const d1 = evaluatePhase5bCandidate(dupInput, candidateId);
      const d2 = evaluatePhase5bCandidate(dupReversed, candidateId);
      expect(d1.features.competitors).toHaveLength(9);
      expect(d1.features.duplicateUrlPositionCount).toBe(1);
      expect(d1.experimentalKd).toBe(d2.experimentalKd);
    }

    // Monotonicity: raising verified page ILR or domain ILR never reduces score.
    const strongerPage = buildValidSerpInput({
      items: baseInput.items.map((item) => ({
        ...item,
        inlinkRank: (item.inlinkRank ?? 0) + 20,
      })),
    });
    const strongerDomain = buildValidSerpInput({
      items: baseInput.items.map((item) => ({
        ...item,
        domainInlinkRank: (item.domainInlinkRank ?? 0) + 20,
      })),
    });
    for (const candidateId of PHASE_5B_CANDIDATE_IDS) {
      const baseKd = baseResults[candidateId].experimentalKd!;
      expect(
        evaluatePhase5bCandidate(strongerPage, candidateId).experimentalKd!,
      ).toBeGreaterThanOrEqual(baseKd);
      expect(
        evaluatePhase5bCandidate(strongerDomain, candidateId).experimentalKd!,
      ).toBeGreaterThanOrEqual(baseKd);
    }

    // Outlier resistance: massive #1 backlink outlier does not blow up median/quantile models.
    const spike = buildValidSerpInput({
      items: baseInput.items.map((item, idx) =>
        idx === 0 ? { ...item, inlinkRank: 99, refDomains: 10_000_000 } : item,
      ),
    });
    const spikeQuantile = evaluatePhase5bCandidate(
      spike,
      "quantile_pressure_v1",
    );
    expect(
      Math.abs(
        spikeQuantile.experimentalKd! -
          baseResults.quantile_pressure_v1.experimentalKd!,
      ),
    ).toBeLessThan(8);

    // Rank sensitivity: swapping #1 (weak) with #9 (strong) alters rank-aware models.
    const rankBase = buildValidSerpInput({
      items: baseInput.items.map((item, idx) =>
        idx === 0
          ? { ...item, inlinkRank: 10, domainInlinkRank: 18, refDomains: 2 }
          : idx === 8
            ? { ...item, inlinkRank: 85, domainInlinkRank: 90, refDomains: 900 }
            : item,
      ),
    });
    const rankSwapped = buildValidSerpInput({
      items: rankBase.items.map((item, idx) =>
        idx === 0
          ? { ...rankBase.items[8], rank: 1 }
          : idx === 8
            ? { ...rankBase.items[0], rank: 9 }
            : item,
      ),
    });
    const rAwareBase = evaluatePhase5bCandidate(
      rankBase,
      "rank_aware_weak_adjusted_v1",
    ).experimentalKd!;
    const rAwareSwap = evaluatePhase5bCandidate(
      rankSwapped,
      "rank_aware_weak_adjusted_v1",
    ).experimentalKd!;
    expect(rAwareSwap).toBeGreaterThan(rAwareBase);

    // Verified homepage root URL works ONLY with endpoint attestation.
    const homepageSerp = buildValidSerpInput({
      items: baseInput.items.map((item, idx) =>
        idx === 0
          ? {
              ...item,
              url: "https://verified-home.example/",
              authorityScopeKind: "exact_verified_homepage_url",
              endpointSupportsHomepagePageScope: true,
            }
          : item,
      ),
    });
    const homeRes = evaluatePhase5bCandidate(
      homepageSerp,
      "rank_aware_weak_adjusted_v1",
    );
    expect(homeRes.experimentalKd).not.toBeNull();
    expect(homeRes.evidenceCoverage.attestedHomepageUrls).toBe(1);
    expect(homeRes.evidenceCoverage.uncertainRootUrls).toBe(0);
  });

  it("5. builds extended KR & SAM synthetic previews, validates grouped splits, and confirms production isolation", () => {
    const score = evaluatePhase5bCandidate(
      buildValidSerpInput(),
      "rank_aware_weak_adjusted_v1",
    );
    const krExt = buildPhase5bKeywordResearchPreviewExtension({
      baseInput: {
        currentProviderKd: {
          available: true,
          numericKd: 44,
          providerLabel: "SE Ranking direct KD",
        },
        serpAvailability: {
          serpSnapshotAvailable: true,
          cacheOnlyEvidence: true,
        },
        uniqueCompetitorUrls: 10,
        evidenceCoverage: {
          uniqueUrlsEligible: 10,
          completeHitCount: 8,
          partialHitCount: 0,
        },
        missingEvidence: {
          missingUrlCount: 2,
          authorityOnlyUrlCount: 0,
          refdomainsOnlyUrlCount: 0,
          expiredOrInvalidCount: 0,
        },
        refreshRequests: { authorityRequests: 2, refdomainsRequests: 2 },
        licensing: { allowed: true, reason: null },
        billing: {
          allowed: false,
          protectiveBlockActive: true,
          committedLocalSpend: 528,
        },
      },
      syntheticResult: score,
      measurementTimestampUtc: "2026-12-06T12:00:00.000Z",
    });
    expect(krExt.basePreview.previewOnly).toBe(true);
    expect(krExt.basePreview.executionEligibility.executionAllowed).toBe(false);
    expect(
      krExt.phase5bSyntheticPresentation.experimentalIndependentScore,
    ).toBe(score.experimentalKd);
    expect(
      krExt.phase5bSyntheticPresentation.productionEngineC.numericKd,
    ).toBeNull();

    const samExt = buildPhase5bSamReadOnlyPreviewExtension({
      directProviderKd: {
        available: true,
        numericKd: 44,
        providerLabel: "SE Ranking direct KD",
      },
      historicalProviderKd: {
        available: true,
        numericKd: 41,
        providerMeasuredAtUtc: "2026-11-15T00:00:00.000Z",
      },
      cacheOnlyCompetitionAvailable: true,
      enrichmentRequests: { authorityRequests: 2, refdomainsRequests: 2 },
      syntheticResult: score,
      measurementTimestampUtc: "2026-12-06T12:00:00.000Z",
    });
    expect(samExt.baseSam.readOnly).toBe(true);
    expect(samExt.baseSam.externalAiProprietaryTransmissionAllowed).toBe(false);
    expect(samExt.phase5bSyntheticPresentation.productionEngineC.status).toBe(
      "inactive_blocked",
    );

    const protocol = createPhase5bRealWorldValidationProtocol();
    expect(
      protocol.humanAssessmentDesign.minimumIndependentRatersPerKeyword,
    ).toBe(2);
    expect(protocol.longitudinalOutcomeTracking.windowsDays).toEqual([
      30, 90, 180,
    ]);
    expect(protocol.mangoolsUsedAsTrainingTarget).toBe(false);

    const collapsed = analyzeGroupedValidationSplits([
      {
        keywordId: "k1",
        keyword: "a",
        locationCode: 2818,
        languageCode: "ar",
        topicCluster: "c1",
        intent: "commercial",
        rankingUrls: ["https://shared.example/x"],
        rankingDomains: ["shared.example"],
      },
      {
        keywordId: "k2",
        keyword: "b",
        locationCode: 2682,
        languageCode: "ar",
        topicCluster: "c2",
        intent: "commercial",
        rankingUrls: ["https://shared.example/x"],
        rankingDomains: ["shared.example"],
      },
      {
        keywordId: "k3",
        keyword: "c",
        locationCode: 2818,
        languageCode: "en",
        topicCluster: "c3",
        intent: "informational",
        rankingUrls: ["https://shared.example/x"],
        rankingDomains: ["shared.example"],
      },
      {
        keywordId: "k4",
        keyword: "d",
        locationCode: 2682,
        languageCode: "ar",
        topicCluster: "c4",
        intent: "transactional",
        rankingUrls: ["https://shared.example/x"],
        rankingDomains: ["shared.example"],
      },
    ]);
    expect(collapsed.splitFeasibleWithoutLeakage).toBe(false);
    expect(collapsed.infeasibilityReasons.length).toBeGreaterThan(0);

    // Structural production boundary check: neither cached-competition.ts nor index.ts exposes Phase 5B scorers.
    const kdIndexSrc = readFileSync(resolve(__dirname, "index.ts"), "utf8");
    const krCachedSrc = readFileSync(
      resolve(
        __dirname,
        "../../features/keywords/services/research/cached-competition.ts",
      ),
      "utf8",
    );
    expect(kdIndexSrc).not.toContain("phase-5b-candidates");
    expect(kdIndexSrc).not.toContain("phase-5b-benchmark");
    expect(krCachedSrc).not.toContain("phase-5b-candidates");
  });
});
