import { describe, expect, it } from "vitest";
import {
  createPhase5bBenchmarkSpec,
  evaluatePhase5bConfidenceAndAbstention,
  normalizePhase5bSyntheticFeatureGroups,
  PHASE_5B_CANDIDATE_FEATURE_GROUPS,
  PHASE_5B_MIN_COVERAGE_PCT,
  verifyPhase5bFeatureMonotonicity,
} from "./phase-5b-scoring-spec";

describe("Phase 5B — scoring spec & deterministic synthetic benchmark specification", () => {
  it("1. declares exactly the 8 candidate feature groups in canonical order", () => {
    expect(PHASE_5B_CANDIDATE_FEATURE_GROUPS).toEqual([
      "page_level_link_strength",
      "domain_level_link_strength",
      "referring_domain_distribution",
      "weak_competitor_evidence",
      "domain_diversity",
      "search_intent_alignment",
      "title_relevance",
      "evidence_freshness_and_coverage",
    ]);
  });

  it("2. normalizes deterministically into [0,1] pressure bounds, keeping missing as null (never 0)", () => {
    const normalized = normalizePhase5bSyntheticFeatureGroups({
      pageLevelLinkStrengthRaw: 99_999,
      domainLevelLinkStrengthRaw: 0,
      referringDomainDistributionRaw: 10,
      weakCompetitorEvidenceRaw: 0.25,
      domainDiversityRaw: null,
      searchIntentAlignmentRaw: 0.6,
      titleRelevanceRaw: 1,
      evidenceFreshnessAndCoverageRaw: 0.9,
    });

    expect(normalized.userFacingNumericKd).toBeNull();
    expect(normalized.weightsFitted).toBe(false);
    expect(normalized.nullNeverCoercedToZero).toBe(true);
    expect(normalized.groups).toHaveLength(8);

    const byGroup = new Map(
      normalized.groups.map((group) => [group.group, group]),
    );
    // log1p normalization is bounded in (0, 1] and increasing.
    expect(
      byGroup.get("page_level_link_strength")!.normalizedPressure,
    ).toBeCloseTo(1, 5);
    expect(byGroup.get("domain_level_link_strength")!.normalizedPressure).toBe(
      0,
    );
    expect(
      byGroup.get("referring_domain_distribution")!.normalizedPressure,
    ).toBeGreaterThan(0);
    expect(
      byGroup.get("referring_domain_distribution")!.normalizedPressure,
    ).toBeLessThan(1);
    // Decreasing group inverts to pressure.
    expect(
      byGroup.get("weak_competitor_evidence")!.normalizedPressure,
    ).toBeCloseTo(0.75, 10);
    expect(
      byGroup.get("search_intent_alignment")!.normalizedPressure,
    ).toBeCloseTo(0.6, 10);
    expect(byGroup.get("title_relevance")!.normalizedPressure).toBe(1);
    expect(
      byGroup.get("evidence_freshness_and_coverage")!.normalizedPressure,
    ).toBeCloseTo(0.9, 10);
    // Missing stays null — never coerced to 0.
    expect(byGroup.get("domain_diversity")!.normalizedPressure).toBeNull();
    expect(normalized.missingGroupCount).toBe(1);

    // Deterministic: identical input, identical output.
    const repeat = normalizePhase5bSyntheticFeatureGroups({
      pageLevelLinkStrengthRaw: 99_999,
      domainLevelLinkStrengthRaw: 0,
      referringDomainDistributionRaw: 10,
      weakCompetitorEvidenceRaw: 0.25,
      domainDiversityRaw: null,
      searchIntentAlignmentRaw: 0.6,
      titleRelevanceRaw: 1,
      evidenceFreshnessAndCoverageRaw: 0.9,
    });
    expect(repeat).toEqual(normalized);
  });

  it("3. verifies deterministic monotonic feature pairs with a perfect pass rate", () => {
    const verification = verifyPhase5bFeatureMonotonicity();
    expect(verification.checkedPairs).toBeGreaterThan(0);
    expect(verification.violatedFeaturePairs).toEqual([]);
    expect(verification.monotonicityPassRate).toBe(1);
    expect(verification.userFacingNumericKd).toBeNull();
    expect(verification.engineCStatus).toBe("inactive_blocked");
    expect(verification.activationAllowed).toBe(false);

    // Explicit stronger-input pair: increasing link strength never reduces pressure.
    const low = normalizePhase5bSyntheticFeatureGroups({
      pageLevelLinkStrengthRaw: 10,
      domainLevelLinkStrengthRaw: 10,
      referringDomainDistributionRaw: 10,
      weakCompetitorEvidenceRaw: 0.5,
      domainDiversityRaw: 10,
      searchIntentAlignmentRaw: 0.5,
      titleRelevanceRaw: 0.5,
      evidenceFreshnessAndCoverageRaw: 0.5,
    });
    const high = normalizePhase5bSyntheticFeatureGroups({
      pageLevelLinkStrengthRaw: 10_000,
      domainLevelLinkStrengthRaw: 10_000,
      referringDomainDistributionRaw: 10_000,
      weakCompetitorEvidenceRaw: 0.5,
      domainDiversityRaw: 10_000,
      searchIntentAlignmentRaw: 0.5,
      titleRelevanceRaw: 0.5,
      evidenceFreshnessAndCoverageRaw: 0.5,
    });
    for (const group of [
      "page_level_link_strength",
      "domain_level_link_strength",
      "referring_domain_distribution",
      "domain_diversity",
    ] as const) {
      const lowPressure = low.groups.find(
        (entry) => entry.group === group,
      )!.normalizedPressure;
      const highPressure = high.groups.find(
        (entry) => entry.group === group,
      )!.normalizedPressure;
      expect(highPressure).toBeGreaterThan(lowPressure ?? 0);
    }
    // Increasing weak-competitor share never increases pressure.
    const weakLow = normalizePhase5bSyntheticFeatureGroups({
      pageLevelLinkStrengthRaw: null,
      domainLevelLinkStrengthRaw: null,
      referringDomainDistributionRaw: null,
      weakCompetitorEvidenceRaw: 0.1,
      domainDiversityRaw: null,
      searchIntentAlignmentRaw: null,
      titleRelevanceRaw: null,
      evidenceFreshnessAndCoverageRaw: null,
    });
    const weakHigh = normalizePhase5bSyntheticFeatureGroups({
      pageLevelLinkStrengthRaw: null,
      domainLevelLinkStrengthRaw: null,
      referringDomainDistributionRaw: null,
      weakCompetitorEvidenceRaw: 0.9,
      domainDiversityRaw: null,
      searchIntentAlignmentRaw: null,
      titleRelevanceRaw: null,
      evidenceFreshnessAndCoverageRaw: null,
    });
    const weakLowPressure = weakLow.groups.find(
      (entry) => entry.group === "weak_competitor_evidence",
    )!.normalizedPressure;
    const weakHighPressure = weakHigh.groups.find(
      (entry) => entry.group === "weak_competitor_evidence",
    )!.normalizedPressure;
    expect(weakHighPressure!).toBeLessThan(weakLowPressure!);
  });

  it("4. evaluates the four explicit abstention states and never emits a numeric KD", () => {
    const engineBlocked = evaluatePhase5bConfidenceAndAbstention({
      specificPageCoveragePct: 95,
      evidenceAgeDays: 1,
    });
    expect(engineBlocked.primaryAbstentionState).toBe(
      "ABSTAIN_ENGINE_INACTIVE_BLOCKED",
    );
    expect(engineBlocked.triggeredAbstentionStates).toContain(
      "ABSTAIN_ENGINE_INACTIVE_BLOCKED",
    );
    expect(engineBlocked.userFacingNumericKd).toBeNull();
    expect(engineBlocked.engineCStatus).toBe("inactive_blocked");
    expect(engineBlocked.activationAllowed).toBe(false);
    expect(engineBlocked.shadowEvaluationOnly).toBe(true);

    const lowCoverage = evaluatePhase5bConfidenceAndAbstention({
      engineActivationGatesPassed: true,
      specificPageCoveragePct: PHASE_5B_MIN_COVERAGE_PCT - 5,
      evidenceAgeDays: 1,
    });
    expect(lowCoverage.primaryAbstentionState).toBe("ABSTAIN_LOW_COVERAGE");
    expect(lowCoverage.userFacingNumericKd).toBeNull();

    const stale = evaluatePhase5bConfidenceAndAbstention({
      engineActivationGatesPassed: true,
      specificPageCoveragePct: 95,
      evidenceAgeDays: 30,
    });
    expect(stale.primaryAbstentionState).toBe("ABSTAIN_STALE_EVIDENCE");

    const unknownCoverage = evaluatePhase5bConfidenceAndAbstention({
      engineActivationGatesPassed: true,
      specificPageCoveragePct: null,
      evidenceAgeDays: null,
    });
    expect(unknownCoverage.triggeredAbstentionStates).toContain(
      "ABSTAIN_LOW_COVERAGE",
    );
    expect(unknownCoverage.triggeredAbstentionStates).toContain(
      "ABSTAIN_STALE_EVIDENCE",
    );

    const ready = evaluatePhase5bConfidenceAndAbstention({
      engineActivationGatesPassed: true,
      specificPageCoveragePct: 95,
      evidenceAgeDays: 2,
    });
    expect(ready.triggeredAbstentionStates).toEqual([
      "READY_FOR_SHADOW_EVAL_ONLY_NO_NUMERIC_KD",
    ]);
    expect(ready.primaryAbstentionState).toBe(
      "READY_FOR_SHADOW_EVAL_ONLY_NO_NUMERIC_KD",
    );
    // Even the READY state emits no numeric KD and never allows activation.
    expect(ready.userFacingNumericKd).toBeNull();
    expect(ready.engineCStatus).toBe("inactive_blocked");
    expect(ready.activationAllowed).toBe(false);
  });

  it("5. builds the benchmark spec with grouped splits, acceptance criteria, and hard guards", () => {
    const spec = createPhase5bBenchmarkSpec();
    expect(spec.status).toBe("inactive_blocked");
    expect(spec.activationAllowed).toBe(false);
    expect(spec.userFacingNumericKd).toBeNull();
    expect(spec.syntheticFixturesOnly).toBe(true);
    expect(spec.groupedValidationSplit.groupSplitKeys).toEqual([
      "shared_ranking_url",
      "ranking_domain",
      "topic_cluster",
      "market_language",
    ]);
    expect(spec.groupedValidationSplit.zeroSplitLeakageRequired).toBe(true);
    expect(spec.groupedValidationSplit.splitLeakageMaxAllowed).toBe(0);
    expect(
      spec.groupedValidationSplit.preventSharedRankingUrlAcrossSplits,
    ).toBe(true);
    expect(spec.acceptanceCriteria).toEqual({
      monotonicityPassRateRequired: 1,
      abstentionComplianceRequired: 1,
      splitLeakageMaxAllowed: 0,
      minSpearmanSyntheticOrder: 0.85,
      minCohenKappaHumanAgreement: 0.7,
      minProspectiveRankCorrelation: 0.4,
    });
    expect(spec.hardGuards).toEqual({
      trainedOnRealSeRankingData: false,
      trainedOnRealMangoolsData: false,
      productionWeightsFitted: false,
      userFacingNumericKd: null,
      mangoolsCalibrationProhibited: true,
      shadowEvaluationOnly: true,
    });
  });
});
