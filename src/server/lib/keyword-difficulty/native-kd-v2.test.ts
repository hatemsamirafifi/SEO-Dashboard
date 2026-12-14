import { describe, expect, it } from "vitest";
import {
  inferNativeKdIntent,
  normalizeNativeKdText,
  scoreNativeKdRelevance,
  tokenizeNativeKdQuery,
} from "./native-kd-v2-arabic";
import {
  evaluateNativeKdV2,
  NATIVE_KD_LICENSING_DECISION,
  NATIVE_KD_OPR_V2_VERSION,
  NATIVE_KD_SERP_V2_VERSION,
  type NativeKdV2Input,
} from "./native-kd-v2-models";
import {
  assertZeroStageAOverlap,
  evaluateFiveWayCohortComparison,
  NATIVE_KD_VALIDATION_COHORT_60,
} from "./native-kd-validation-cohort";
import { STAGE_A_NATIVE_KD_MANIFEST } from "./stage-a-native-kd-manifest";

const UNVERIFIED_FEATURES: NativeKdV2Input["serpFeatureProvenance"] = {
  ads: "unverified",
  aiOverview: "not_returned",
  localPack: "unsupported",
  shopping: "unverified",
  featuredSnippet: "not_returned",
  knowledgeGraph: "unverified",
};

function makeItem(
  rank: number,
  overrides?: Partial<NativeKdV2Input["items"][number]>,
): NativeKdV2Input["items"][number] {
  return {
    rank,
    url: `https://site${rank}.example.com/services/padel-court-${rank}`,
    title: "أفضل شركات إنشاء ملاعب بادل في الرياض",
    inferredResultIntent: "commercial",
    pageStructure: {
      wordCount: 900,
      h1Text: "أفضل شركات إنشاء ملاعب بادل في الرياض",
      h1Count: 1,
      h2Count: 4,
      hasCanonical: true,
      hasStructuredData: true,
      internalLinkCount: 18,
      externalLinkCount: 3,
    },
    opr: {
      found: true,
      openPageRank: 2.4,
      globalRank: 450_000,
      authorityWeightedReferringDomains: 18,
      authorityScope: "registered_domain",
      graphReleaseDate: "2026-11-01",
    },
    ...overrides,
  };
}

function makeBaseInput(overrides?: Partial<NativeKdV2Input>): NativeKdV2Input {
  return {
    keyword: "أفضل شركات إنشاء ملاعب بادل في الرياض",
    locationCode: 2682,
    languageCode: "ar",
    declaredIntent: "commercial",
    serpObservedAt: "2026-12-09T00:00:00Z",
    serperDeviceProvenance: "default_unverified_no_device_param",
    serpFeatureProvenance: UNVERIFIED_FEATURES,
    oprAsOf: "2026-11-01",
    oprDerivedUseAuthorized: false,
    items: Array.from({ length: 10 }, (_, idx) => makeItem(idx + 1)),
    ...overrides,
  };
}

describe("native-kd-v2 Arabic & English normalization", () => {
  it("normalizes spelling variants and maps domain transliterations symmetrically", () => {
    const ar = tokenizeNativeKdQuery("إنشاء ملعب بادل ترتان");
    const en = tokenizeNativeKdQuery("padel tartan court");
    expect(ar).toContain("padel");
    expect(ar).toContain("tartan");
    expect(en).toContain("padel");
    expect(en).toContain("tartan");
    expect(normalizeNativeKdText("أفضل شركة نجيل صناعى")).toBe(
      normalizeNativeKdText("افضل شركه نجيل صناعي"),
    );
  });

  it("preserves Arabic negations and penalizes targets that drop negation", () => {
    const query = "تسليك مجاري بدون تكسير";
    const kept = scoreNativeKdRelevance(
      query,
      "خدمة تسليك مجاري بدون تكسير بالرياض",
    );
    const dropped = scoreNativeKdRelevance(
      query,
      "خدمة تسليك مجاري وتكسير بالرياض",
    );
    expect(kept.negationPreserved).toBe(true);
    expect(dropped.negationPreserved).toBe(false);
    expect(kept.relevance01).toBeGreaterThan(dropped.relevance01);
  });

  it("penalizes geographic mismatch between Riyadh and Cairo", () => {
    const query = "أفضل مركز علاج طبيعي في الرياض";
    const sameCity = scoreNativeKdRelevance(
      query,
      "أفضل مركز علاج طبيعي في الرياض",
    );
    const wrongCountry = scoreNativeKdRelevance(
      query,
      "أفضل مركز علاج طبيعي في القاهرة",
    );
    expect(sameCity.geoMatch01).toBe(1);
    expect(wrongCountry.geoMatch01).toBe(0);
    expect(sameCity.relevance01).toBeGreaterThan(wrongCountry.relevance01);
  });

  it("does not collapse unrelated Arabic words via aggressive suffix stemming", () => {
    const a = tokenizeNativeKdQuery("شركات");
    const b = tokenizeNativeKdQuery("شراكة");
    expect(a[0]).not.toBe(b[0]);
    expect(
      inferNativeKdIntent(
        "https://example.com/blog/guide",
        "دليل شامل كيف تختار",
      ),
    ).toBe("informational");
    expect(
      inferNativeKdIntent("https://example.com/plain", "عنوان محايد"),
    ).toBeNull();
  });
});

describe("evaluateNativeKdV2 — mathematical quality & Stage A fixes", () => {
  it("keeps scores bounded, contributions additive, and Engine C pinned inactive_blocked", () => {
    const res = evaluateNativeKdV2(makeBaseInput());
    expect(res.versions).toEqual({
      serpOnly: NATIVE_KD_SERP_V2_VERSION,
      oprEnhanced: NATIVE_KD_OPR_V2_VERSION,
    });
    expect(res.isExperimental).toBe(true);
    expect(res.isValidatedKd).toBe(false);
    expect(res.engineCState).toEqual({
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    });
    expect(res.serpV2.abstained).toBe(false);
    expect(res.serpV2.experimentalScore).not.toBeNull();
    const score = res.serpV2.experimentalScore ?? -1;
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(100);

    const sumPts = res.serpV2.contributions.reduce(
      (s, c) => s + c.weightedPoints,
      0,
    );
    expect(Math.abs(score - sumPts)).toBeLessThanOrEqual(0.05);
  });

  it("caps bloated word counts so 5000-word bloat never outscores focused 900-word pages", () => {
    const focused = evaluateNativeKdV2(makeBaseInput());
    const bloated = evaluateNativeKdV2(
      makeBaseInput({
        items: Array.from({ length: 10 }, (_, idx) =>
          makeItem(idx + 1, {
            pageStructure: {
              wordCount: 5500,
              h1Text: "أفضل شركات إنشاء ملاعب بادل في الرياض",
              h1Count: 1,
              h2Count: 24,
              hasCanonical: true,
              hasStructuredData: true,
              internalLinkCount: 18,
              externalLinkCount: 3,
            },
          }),
        ),
      }),
    );
    expect(bloated.serpV2.featureValues.pageSpecificityStructure01).toBe(
      focused.serpV2.featureValues.pageSpecificityStructure01,
    );
  });

  it("discriminates strong vs weak all-unique deep-page SERPs (solves Stage A saturation)", () => {
    const strongTop3 = evaluateNativeKdV2(makeBaseInput());
    const weakUniqueDeep = evaluateNativeKdV2(
      makeBaseInput({
        items: Array.from({ length: 10 }, (_, idx) =>
          makeItem(idx + 1, {
            title: `مقال عام رقم ${idx + 1}`,
            inferredResultIntent: "informational",
            pageStructure: {
              wordCount: 250,
              h1Text: "مقال عام",
              h1Count: 1,
              h2Count: 1,
              hasCanonical: false,
              hasStructuredData: false,
              internalLinkCount: 2,
              externalLinkCount: 10,
            },
          }),
        ),
      }),
    );
    expect(
      strongTop3.serpV2.featureValues.topSlotCompetitionIntensity01,
    ).toBeGreaterThan(
      (weakUniqueDeep.serpV2.featureValues.topSlotCompetitionIntensity01 ?? 1) +
        0.3,
    );
    expect(strongTop3.serpV2.experimentalScore ?? 0).toBeGreaterThan(
      (weakUniqueDeep.serpV2.experimentalScore ?? 100) + 25,
    );
  });

  it("respects rank-position sensitivity (strong rank 1 > strong rank 10)", () => {
    const weakRow = (rank: number) =>
      makeItem(rank, {
        title: "صفحة عامة",
        inferredResultIntent: "informational",
        pageStructure: {
          wordCount: 150,
          h1Text: "صفحة عامة",
          h1Count: 0,
          h2Count: 0,
          hasCanonical: false,
          hasStructuredData: false,
          internalLinkCount: 0,
          externalLinkCount: 5,
        },
      });
    const topStrong = evaluateNativeKdV2(
      makeBaseInput({
        items: [
          makeItem(1),
          ...Array.from({ length: 9 }, (_, i) => weakRow(i + 2)),
        ],
      }),
    );
    const bottomStrong = evaluateNativeKdV2(
      makeBaseInput({
        items: [
          ...Array.from({ length: 9 }, (_, i) => weakRow(i + 1)),
          makeItem(10),
        ],
      }),
    );
    expect(topStrong.serpV2.experimentalScore ?? 0).toBeGreaterThan(
      bottomStrong.serpV2.experimentalScore ?? 100,
    );
  });

  it("abstains on insufficient SERP or page evidence and reports missingness bounds", () => {
    const tooFewSerps = evaluateNativeKdV2(
      makeBaseInput({
        items: [makeItem(1), makeItem(2), makeItem(3), makeItem(4)],
      }),
    );
    expect(tooFewSerps.serpV2.abstained).toBe(true);
    expect(tooFewSerps.serpV2.abstentionReason).toBe(
      "ABSTAIN_INSUFFICIENT_SERP_EVIDENCE",
    );
    expect(tooFewSerps.serpV2.experimentalScore).toBeNull();

    const tooFewPages = evaluateNativeKdV2(
      makeBaseInput({
        items: Array.from({ length: 10 }, (_, idx) =>
          makeItem(idx + 1, {
            pageStructure: idx === 0 ? makeItem(1).pageStructure : undefined,
          }),
        ),
      }),
    );
    expect(tooFewPages.serpV2.abstained).toBe(true);
    expect(tooFewPages.serpV2.abstentionReason).toBe(
      "ABSTAIN_INSUFFICIENT_PAGE_EVIDENCE",
    );

    const partialPages = evaluateNativeKdV2(
      makeBaseInput({
        items: Array.from({ length: 10 }, (_, idx) =>
          makeItem(idx + 1, {
            pageStructure:
              idx < 5 ? makeItem(idx + 1).pageStructure : undefined,
          }),
        ),
      }),
    );
    expect(partialPages.serpV2.abstained).toBe(false);
    expect(
      partialPages.serpV2.missingnessSensitivity.missingPagesNeverAssumedWeak,
    ).toBe(true);
    expect(
      partialPages.serpV2.missingnessSensitivity.worstCaseIfMissingWereStrong ??
        0,
    ).toBeGreaterThanOrEqual(
      partialPages.serpV2.missingnessSensitivity.worstCaseIfMissingWereWeak ??
        0,
    );
    expect(partialPages.serpV2.confidenceExplanation).toMatch(
      /NOT prediction accuracy/,
    );
  });

  it("preserves 5-state SERP feature provenance separately from organic difficulty", () => {
    const unverified = evaluateNativeKdV2(makeBaseInput());
    expect(unverified.serpClickOpportunityPressure.status).toBe("unverified");
    expect(unverified.serpClickOpportunityPressure.feedsOrganicDifficulty).toBe(
      false,
    );

    const crowded = evaluateNativeKdV2(
      makeBaseInput({
        serpFeatureProvenance: {
          ads: "detected",
          aiOverview: "detected",
          localPack: "detected",
          shopping: "explicitly_absent",
          featuredSnippet: "explicitly_absent",
          knowledgeGraph: "explicitly_absent",
        },
      }),
    );
    expect(crowded.serpClickOpportunityPressure.status).toBe("measured");
    expect(crowded.serpClickOpportunityPressure.score0To100).toBe(50);
    expect(crowded.serpV2.experimentalScore).toBe(
      unverified.serpV2.experimentalScore,
    );
  });

  it("gates OPR-enhanced scoring on licensing and expands low-authority EG/SA floor resolution", () => {
    expect(
      NATIVE_KD_LICENSING_DECISION.openPageRank.oprDerivedScoringAllowed,
    ).toBe(false);
    const gated = evaluateNativeKdV2(
      makeBaseInput({ oprDerivedUseAuthorized: false }),
    );
    expect(gated.oprEnhancedV2.abstained).toBe(true);
    expect(gated.oprEnhancedV2.abstentionReason).toBe(
      "ABSTAIN_OPR_LICENSING_GATED",
    );
    expect(gated.oprEnhancedV2.experimentalScore).toBeNull();

    const makeOprRun = (oprVal: number) =>
      evaluateNativeKdV2(
        makeBaseInput({
          oprDerivedUseAuthorized: true,
          items: Array.from({ length: 10 }, (_, idx) =>
            makeItem(idx + 1, {
              opr: {
                found: true,
                openPageRank: oprVal,
                globalRank: Math.round(10_000_000 / Math.max(0.05, oprVal)),
                authorityWeightedReferringDomains: Math.round(oprVal * 10),
                authorityScope: "registered_domain",
                graphReleaseDate: "2026-11-01",
              },
            }),
          ),
        }),
      );

    const low005 = makeOprRun(0.05);
    const mid08 = makeOprRun(0.8);
    const mid25 = makeOprRun(2.5);
    expect(mid08.oprEnhancedV2.domainAuthorityComponent01 ?? 0).toBeGreaterThan(
      (low005.oprEnhancedV2.domainAuthorityComponent01 ?? 0) + 0.25,
    );
    expect(mid25.oprEnhancedV2.domainAuthorityComponent01 ?? 0).toBeGreaterThan(
      (mid08.oprEnhancedV2.domainAuthorityComponent01 ?? 0) + 0.15,
    );

    const withOutlier = evaluateNativeKdV2(
      makeBaseInput({
        oprDerivedUseAuthorized: true,
        items: Array.from({ length: 10 }, (_, idx) =>
          makeItem(idx + 1, {
            opr: {
              found: true,
              openPageRank: idx === 0 ? 10 : 0.8,
              globalRank: idx === 0 ? 50 : 9_000_000,
              authorityWeightedReferringDomains: idx === 0 ? 5000 : 4,
              authorityScope: "registered_domain",
              graphReleaseDate: "2026-11-01",
            },
          }),
        ),
      }),
    );
    expect(
      withOutlier.oprEnhancedV2.domainAuthorityComponent01 ?? 1,
    ).toBeLessThan(0.65);
  });
});

describe("60-keyword independent validation cohort", () => {
  it("contains 60 balanced EG/SA keywords with zero overlap against frozen Stage A", () => {
    expect(NATIVE_KD_VALIDATION_COHORT_60).toHaveLength(60);
    expect(
      NATIVE_KD_VALIDATION_COHORT_60.filter((r) => r.countryCode === "EG"),
    ).toHaveLength(30);
    expect(
      NATIVE_KD_VALIDATION_COHORT_60.filter((r) => r.countryCode === "SA"),
    ).toHaveLength(30);
    expect(
      NATIVE_KD_VALIDATION_COHORT_60.filter((r) => r.hl === "en").length,
    ).toBeGreaterThanOrEqual(6);
    expect(
      NATIVE_KD_VALIDATION_COHORT_60.filter((r) => r.split === "development"),
    ).toHaveLength(20);
    expect(
      NATIVE_KD_VALIDATION_COHORT_60.filter((r) => r.split === "calibration"),
    ).toHaveLength(20);
    expect(
      NATIVE_KD_VALIDATION_COHORT_60.filter(
        (r) => r.split === "final_evaluation",
      ),
    ).toHaveLength(20);

    const overlap = assertZeroStageAOverlap(
      NATIVE_KD_VALIDATION_COHORT_60,
      STAGE_A_NATIVE_KD_MANIFEST,
    );
    expect(overlap.ok).toBe(true);
    expect(overlap.exactMatchCount).toBe(0);
    expect(overlap.maxTokenJaccard).toBeLessThan(0.85);

    const pending = evaluateFiveWayCohortComparison({
      cohort: NATIVE_KD_VALIDATION_COHORT_60,
      observations: [],
    });
    expect(pending.status).toBe("validation_pending_human_review");
    expect(pending.humanLabelsPresent).toBe(false);
    expect(pending.validToClaimProductionAccuracy).toBe(false);
    expect(pending.engineCState.status).toBe("inactive_blocked");
  });
});
