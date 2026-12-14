import { describe, expect, it } from "vitest";
import { buildOprNativeKdReadinessContract } from "./opr-native-kd-readiness";

describe("Open Page Rank offline Native KD readiness contract", () => {
  it("extracts orthogonalized OPR, SERP structure, Arabic title relevance, page signals, and first-party outcomes while keeping Engine C inactive_blocked", () => {
    const contract = buildOprNativeKdReadinessContract({
      keyword: "إنشاء ملاعب نجيل صناعي",
      locationCode: 2818,
      languageCode: "ar",
      device: "desktop",
      serpObservedAt: "2026-12-08T00:00:00.000Z",
      oprAsOf: "2026-11-01",
      items: [
        {
          rank: 1,
          url: "https://sports-ms.com/artificial-turf",
          title: "شركة إنشاء ملاعب نجيل صناعي في مصر",
          openPageRank: 1.2,
          globalRank: 30572410,
          authorityWeightedReferringDomains: 14,
          found: true,
          authorityScope: "registered_domain",
          pageStructuralSignals: {
            internalLinkDepth: 1,
            wordCount: 1450,
            hasExactQueryInH1: true,
          },
        },
        {
          rank: 2,
          url: "https://greengrasseg.com/",
          title: "ملاعب نجيل صناعي وترتان",
          openPageRank: 0.09,
          globalRank: 37672818,
          authorityWeightedReferringDomains: 0,
          found: true,
          authorityScope: "registered_domain",
          pageStructuralSignals: {
            internalLinkDepth: 0,
            wordCount: 900,
            hasExactQueryInH1: false,
          },
        },
        {
          rank: 3,
          url: "https://grassyardksa.com/padel",
          title: "تجهيز ملاعب بادل",
          openPageRank: null,
          globalRank: null,
          authorityWeightedReferringDomains: null,
          found: false,
          authorityScope: "registered_domain",
        },
      ],
      firstPartyOutcomes: {
        gscImpressions: 420,
        gscClicks: 38,
        gscAvgPosition: 4.2,
        rankTrackingBestPosition: 3,
      },
    });

    expect(contract.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
      calibrated: false,
    });
    expect(contract.guards).toMatchObject({
      mangoolsTrainingLabelsExcluded: true,
      kgrKeptSeparate: true,
      domainOprNeverTreatedAsPageAuthority: true,
      correlatedOprAndWeightedRefDomainsOrthogonalized: true,
      monthlyOprReleaseTrackedSeparatelyFromSerpTimestamp: true,
    });
    expect(contract.features.domainOpr.foundCount).toBe(2);
    expect(contract.features.domainOpr.missingCount).toBe(1);
    expect(contract.features.serpStructure.rootUrlCount).toBe(1);
    expect(contract.features.serpStructure.deepPageUrlCount).toBe(2);
    expect(
      contract.features.arabicTitleRelevance.meanTokenOverlapRatio,
    ).toBeGreaterThan(0);
    expect(
      contract.features.orthogonalWeightedBreadthResidual01,
    ).not.toBeNull();
    expect(contract.features.firstPartyOutcomes.hasGscOutcome).toBe(true);
    expect(contract.features.firstPartyOutcomes.hasRankTrackingOutcome).toBe(
      true,
    );
  });
});
