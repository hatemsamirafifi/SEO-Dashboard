import { describe, expect, it } from "vitest";
import {
  buildProposed300KeywordManifest,
  partitionValidationSplitsWithHoldout,
} from "./phase-5c-validation-manifest";
import {
  createBlindedHumanReviewTemplate,
  evaluateValidationCriteria,
  PHASE_5C_PREREGISTERED_THRESHOLDS,
} from "./phase-5c-human-review";
import {
  buildPhase5cLicensingAuthorizationState,
  buildPhase5cValidationResultContract,
  createLongitudinalMonitoringProtocol,
  planFutureBoundedLiveValidationCost,
} from "./phase-5c-readiness-contracts";

describe("Phase 5C — Validation manifest, human review, metrics, longitudinal & KR/SAM contracts", () => {
  it("1. builds a balanced 300-keyword validation manifest (150 EG, 150 SA, 6 niches, Arabic primary) with zero live data", () => {
    const manifest = buildProposed300KeywordManifest();
    expect(manifest.designTargetOnly).toBe(true);
    expect(manifest.statisticalSufficiencyProven).toBe(false);
    expect(manifest.liveSerpsCollected).toBe(false);
    expect(manifest.authorityMetricsCollected).toBe(false);
    expect(manifest.totalKeywords).toBe(300);
    expect(manifest.allocation.egyptCount).toBe(150);
    expect(manifest.allocation.saudiCount).toBe(150);
    expect(manifest.allocation.arabicCount).toBe(240);
    expect(manifest.allocation.englishCount).toBe(60);
    expect(manifest.allocation.desktopCount).toBe(150);
    expect(manifest.allocation.mobileCount).toBe(150);
    expect(Object.values(manifest.allocation.byNiche)).toEqual([
      50, 50, 50, 50, 50, 50,
    ]);

    // Grouped split partitioning across all 6 niches (50/300 = 16.7% max share) preserves zero leakage.
    const isolated = manifest.keywords.map((kw) => ({
      keywordId: kw.anonymousKeywordId,
      keyword: kw.keywordText,
      locationCode: kw.locationCode,
      languageCode: kw.languageCode,
      topicCluster: kw.niche,
      intent: kw.intent,
      rankingUrls: [
        `https://${kw.representativeDomainHint}/${kw.anonymousKeywordId}`,
      ],
      rankingDomains: [kw.representativeDomainHint],
    }));
    const split = partitionValidationSplitsWithHoldout(isolated);
    expect(split.splitFeasibleWithoutLeakage).toBe(true);
    expect(split.leakageEdgesDetected).toBe(0);
    expect(split.partitions.untouchedFinalTest.length).toBeGreaterThan(0);
  });

  it("2. enforces blinded human review template and computes exact pre-registered metrics & baselines", () => {
    const review = createBlindedHumanReviewTemplate({
      anonymousKeywordId: "p5c-kw-001",
      market: 2818,
      language: "ar",
      device: "desktop",
      searchIntent: "commercial",
      rankingCompetitionEvidence: [
        {
          rank: 1,
          url: "https://site-a.example/p1",
          domain: "site-a.example",
          title: "افضل ملاعب البادل",
          contentType: "commercial",
          inlinkRank: 34,
          domainInlinkRank: 52,
          refDomains: 28,
        },
      ],
    });
    expect(review.hiddenFromRater).toContain("experimentalOpenSeoKd");
    expect(review.hiddenFromRater).toContain("mangoolsKd");
    expect(review.aiGeneratedLabelsProhibited).toBe(true);
    expect(review.minimumRatersPerKeyword).toBe(2);

    const syntheticValidationObs = [
      {
        keywordId: "k1",
        clusterGroup: "c1",
        market: 2818 as const,
        intent: "commercial",
        rater1Ordinal: 1,
        rater2Ordinal: 1,
        adjudicatedHumanOrdinal: 1,
        candidateScore: 15,
        candidateConfidence: 0.96,
        baselineMedianPageIlr: 12,
        baselineMedianRefDomains: 2,
      },
      {
        keywordId: "k2",
        clusterGroup: "c2",
        market: 2682 as const,
        intent: "commercial",
        rater1Ordinal: 2,
        rater2Ordinal: 2,
        adjudicatedHumanOrdinal: 2,
        candidateScore: 32,
        candidateConfidence: 0.94,
        baselineMedianPageIlr: 25,
        baselineMedianRefDomains: 15,
      },
      {
        keywordId: "k3",
        clusterGroup: "c3",
        market: 2818 as const,
        intent: "informational",
        rater1Ordinal: 3,
        rater2Ordinal: 3,
        adjudicatedHumanOrdinal: 3,
        candidateScore: 52,
        candidateConfidence: 0.91,
        baselineMedianPageIlr: 22,
        baselineMedianRefDomains: 40,
      },
      {
        keywordId: "k4",
        clusterGroup: "c4",
        market: 2682 as const,
        intent: "transactional",
        rater1Ordinal: 4,
        rater2Ordinal: 4,
        adjudicatedHumanOrdinal: 4,
        candidateScore: 71,
        candidateConfidence: 0.93,
        baselineMedianPageIlr: 68,
        baselineMedianRefDomains: 300,
      },
      {
        keywordId: "k5",
        clusterGroup: "c5",
        market: 2818 as const,
        intent: "commercial",
        rater1Ordinal: 5,
        rater2Ordinal: 5,
        adjudicatedHumanOrdinal: 5,
        candidateScore: 84,
        candidateConfidence: 0.97,
        baselineMedianPageIlr: 60,
        baselineMedianRefDomains: 250,
      },
    ];
    const stats = evaluateValidationCriteria(syntheticValidationObs, {
      bootstrapIterations: 40,
    });
    expect(stats.spearmanRho).toBe(1);
    expect(stats.kendallTauB).toBe(1);
    expect(stats.pairwiseOrderingAccuracy).toBe(1);
    expect(stats.interRaterWeightedKappa).toBe(1);
    expect(stats.interRaterKrippendorffAlpha).toBe(1);
    expect(stats.baselines.exceedsBothBaselines).toBe(true);
    expect(
      PHASE_5C_PREREGISTERED_THRESHOLDS.syntheticAgreementIsNotRealAccuracy,
    ).toBe(true);
  });

  it("3. encodes longitudinal 30/90/180d spec, blocked licensing/cost plan, and production-null result contract", () => {
    const longitudinal = createLongitudinalMonitoringProtocol();
    expect(longitudinal.observationWindowsDays).toEqual([30, 90, 180]);
    expect(longitudinal.causalityClaimed).toBe(false);
    expect(longitudinal.mutatesRankTrackingOrGsc).toBe(false);

    const auth = buildPhase5cLicensingAuthorizationState();
    expect(auth.writtenConfirmationReceived).toBe(false);
    expect(auth.technicalCachingEqualsLegalAuthorization).toBe(false);
    expect(auth.gates).toHaveLength(6);

    const costPlan = planFutureBoundedLiveValidationCost({
      keywordCount: 300,
      protectiveBillingBlockActive: true,
    });
    expect(costPlan.dryRunOnly).toBe(true);
    expect(costPlan.executedRequests).toBe(0);
    expect(costPlan.executionAllowed).toBe(false);
    expect(costPlan.worstCaseSeRankingCredits).toBe(36_000);
    expect(costPlan.expectedSeRankingCreditsAfterDedup).toBe(23_400);

    const uiContract = buildPhase5cValidationResultContract({
      modelVersion: "phase-5b-synthetic-exp-v1/rank-aware-weak",
      syntheticExperimentalScore: 46.73,
      organicPositionCoveragePct: 100,
      verifiedPageAuthorityCoveragePct: 100,
      confidenceTier: "high",
      abstentionReason: null,
      competitorStrengthExplanations: [
        {
          group: "page_level_link_strength",
          summary: "ILR=22.91",
          contributionPoints: 28.52,
        },
      ],
      estimatedRefreshCost: {
        authorityRequests: 10,
        refdomainsRequests: 10,
        estimatedCredits: 120,
      },
    });
    expect(uiContract.productionIndependentKd).toBeNull();
    expect(uiContract.engineCStatus).toBe("inactive_blocked");
    expect(uiContract.difficultyScore.productionNumericKd).toBeNull();
    expect(uiContract.difficultyScore.syntheticOnly).toBe(true);
    expect(uiContract.activeSamModified).toBe(false);
    expect(uiContract.newPaidMcpRoutesExposed).toBe(false);
  });
});
