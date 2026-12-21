/**
 * Deterministic offline tests for Market-Level KD validation dataset,
 * blinded human review, calibration, holdout evaluation, and temporal
 * stability tooling. All fixtures are synthetic or genuine placeholders;
 * no live API/AI calls are made.
 */
import { describe, expect, it } from "vitest";
import { MARKET_LEVEL_KD_ENGINE_C_PIN } from "./market-level-kd-contract";
import { NATIVE_KD_VALIDATION_COHORT_60 } from "./native-kd-validation-cohort";
import {
  HoldoutContaminationError,
  evaluateLockedHoldoutPartition,
  evaluateTemporalStability,
  marketEvaluationRowSchema,
  protocolLockStateSchema,
  runCalibrationDiagnostics,
  runDevelopmentInvestigation,
} from "./market-level-calibration-tooling";
import {
  MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1,
  analyzeMarketReviewerDisagreement,
  assertBlindedWorkbookClean,
  computeMultiRaterKrippendorffAlphaOrdinal,
  marketHumanReviewSubmissionSchema,
  packageBlindedMarketReviewWorkbooks,
  validateMarketHumanSubmission,
} from "./market-level-human-review-tooling";
import {
  assignTopicalClustersDeterministic,
  buildMarketDatasetManifest,
  detectMarketDatasetLeakage,
  frozenMarketEvidenceRecordSchema,
  marketStudyCandidateSchema,
  normalizeAndDeduplicateMarketCandidates,
  sha256Canonical,
  stratifiedSampleAndAssignPartitions,
  validateFrozenEvidenceCompleteness,
  verifyMarketDatasetManifest,
} from "./market-level-dataset-tooling";
import type { MarketEvaluationRow } from "./market-level-calibration-tooling";
import type {
  MarketHumanReviewSubmission,
  MarketReviewCaseInput,
} from "./market-level-human-review-tooling";
import type { PartitionedMarketStudyCase } from "./market-level-dataset-tooling";

type CandidateFixture = Record<string, unknown>;

function makeCandidate(
  index: number,
  overrides: CandidateFixture = {},
): CandidateFixture {
  const padded = String(index).padStart(3, "0");
  const isEgypt = index % 2 === 0;
  const intents = ["informational", "commercial", "transactional"] as const;
  const strata = ["weak", "moderate", "strong"] as const;
  const tiers = ["head", "mid_tail", "long_tail"] as const;
  return {
    candidateId: `candidate-${padded}`,
    keyword: `market topic ${padded} alpha`,
    countryCode: isEgypt ? "EG" : "SA",
    locationCode: isEgypt ? 2818 : 2682,
    languageCode: "en",
    searchEngine: "google",
    device: "desktop",
    industry: "test_industry",
    declaredIntent: intents[index % 3],
    competitionStratum: strata[index % 3],
    tailTier: tiers[index % 3],
    queryShape: "english",
    clusterGroupId: `explicit-cluster-${Math.floor(index / 3)}`,
    serpTopDomains: [
      `cluster-${Math.floor(index / 3)}-a.example`,
      `cluster-${Math.floor(index / 3)}-b.example`,
      `cluster-${Math.floor(index / 3)}-c.example`,
    ],
    dataOrigin: "genuine_candidate",
    ...overrides,
  };
}

function makeCandidates(
  count: number,
  overrides: (index: number) => CandidateFixture = () => ({}),
): CandidateFixture[] {
  return Array.from({ length: count }, (_, index) => {
    const override = overrides(index);
    return { ...makeCandidate(index, override), ...override };
  });
}

function normalizedCandidates(fixtures: readonly unknown[]) {
  const result = normalizeAndDeduplicateMarketCandidates(fixtures);
  if (result.cohort60Contaminated.length > 0) {
    throw new Error("fixture unexpectedly overlaps cohort 60");
  }
  return result.accepted;
}

function partitionedGenuineDataset() {
  const accepted = normalizedCandidates(makeCandidates(12));
  const clustered = assignTopicalClustersDeterministic(accepted);
  return stratifiedSampleAndAssignPartitions(clustered, {
    seed: 424242,
    partitionTargets: { development: 6, calibration: 3, holdout: 3 },
  });
}

function allPartitionCases(
  partitions: Record<
    "development" | "calibration" | "holdout",
    PartitionedMarketStudyCase[]
  >,
): PartitionedMarketStudyCase[] {
  return [
    ...partitions.development,
    ...partitions.calibration,
    ...partitions.holdout,
  ];
}

function organicPositions(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    position: index + 1,
    url: `https://site-${index + 1}.example/page`,
    domain: `site-${index + 1}.example`,
  }));
}

function validEvidenceRecord(index: number, overrides: CandidateFixture = {}) {
  return {
    caseId: `evidence-${index}`,
    keyword: `evidence keyword ${index}`,
    serpEvidenceTimestamp: "2026-12-01T08:30:00Z",
    organicPositions: organicPositions(5),
    abstained: false,
    pageStructureCoveragePct: 92.5,
    score: 71,
    ...overrides,
  };
}

function reviewCaseInput(
  index: number,
  overrides: Partial<MarketReviewCaseInput> = {},
): MarketReviewCaseInput {
  const padded = String(index).padStart(3, "0");
  const isEgypt = index % 2 === 0;
  const partitions = ["development", "calibration", "holdout"] as const;
  return {
    caseId: `secret-case-${padded}`,
    keyword: `review keyword ${padded} alpha`,
    countryCode: isEgypt ? "EG" : "SA",
    locationCode: isEgypt ? 2818 : 2682,
    languageCode: index % 4 === 0 ? "ar" : "en",
    device: "desktop",
    declaredIntent: "commercial",
    partition: partitions[index % 3],
    serpEvidenceTimestamp: "2026-12-01T09:00:00Z",
    serpSnapshotRows: [
      {
        rank: 1,
        url: `https://first-${padded}.example/a`,
        domain: `first-${padded}.example`,
        title: "First result",
        wordCount: 900,
        h1Matched: true,
      },
      {
        rank: 2,
        url: `https://second-${padded}.example/b`,
        domain: `second-${padded}.example`,
        title: "Second result",
        wordCount: 600,
        h1Matched: false,
      },
    ],
    score: 88,
    experimentalScore: 84,
    numericKd: 55,
    partitionLeak: "development",
    competitionStratum: "strong",
    mangoolsKd: 60,
    serankingKd: 61,
    oprScore: 42,
    peerRatings: [1, 2, 3],
    projectId: "project-secret",
    targetDomain: "target-secret.example",
    gscProperty: "sc-domain:secret.example",
    ...overrides,
  };
}

function reviewWorkbookFixture() {
  const inputs = Array.from({ length: 10 }, (_, index) =>
    reviewCaseInput(index),
  );
  return packageBlindedMarketReviewWorkbooks(inputs, {
    seed: 918273,
    reviewerIds: ["reviewer-alpha", "reviewer-beta", "reviewer-gamma"],
  });
}

function submissionFromWorkbook(
  workbook: ReturnType<typeof reviewWorkbookFixture>["workbooks"][number],
  overrides: CandidateFixture = {},
) {
  return {
    protocolVersion: "market-level-human-review-v1",
    reviewerId: workbook.reviewerId,
    workbookSha256: workbook.workbookSha256,
    submittedAt: "2026-12-17T10:15:00Z",
    humanOnlyAttestation: true,
    noAiAssistanceAttestation: true,
    noExternalKdLookupAttestation: true,
    aiGenerated: false,
    responses: workbook.cases.map((item, index) => ({
      anonymousCaseId: item.anonymousCaseId,
      abstained: false,
      ordinalRating: (index % 5) + 1,
      evidenceSufficient: true,
      reviewerConfidence: 4,
      rationale: "sufficient SERP evidence",
    })),
    ...overrides,
  };
}

function expectedWorkbook(
  workbook: ReturnType<typeof reviewWorkbookFixture>["workbooks"][number],
) {
  return {
    reviewerId: workbook.reviewerId,
    workbookSha256: workbook.workbookSha256,
    anonymousCaseIds: workbook.cases.map((item) => item.anonymousCaseId),
  };
}

function makeReviewerSubmission(
  reviewerId: string,
  ratings: ReadonlyArray<{ caseId: string; rating: number | null }>,
): MarketHumanReviewSubmission {
  const responses = ratings.map(({ caseId, rating }) =>
    rating === null
      ? {
          anonymousCaseId: caseId,
          abstained: true,
          ordinalRating: null,
          reviewerConfidence: 4,
          abstentionReason: "insufficient serp evidence",
        }
      : {
          anonymousCaseId: caseId,
          abstained: false,
          ordinalRating: rating,
          evidenceSufficient: true,
          reviewerConfidence: 4,
          rationale: "clear SERP",
        },
  );
  return marketHumanReviewSubmissionSchema.parse({
    protocolVersion: "market-level-human-review-v1",
    reviewerId,
    workbookSha256: "b".repeat(64),
    submittedAt: "2026-12-17T11:00:00Z",
    humanOnlyAttestation: true,
    noAiAssistanceAttestation: true,
    noExternalKdLookupAttestation: true,
    aiGenerated: false,
    responses,
  });
}

function disagreementSubmissions() {
  return [
    makeReviewerSubmission("reviewer-alpha", [
      { caseId: "case-a", rating: 3 },
      { caseId: "case-b", rating: 2 },
      { caseId: "case-c", rating: 4 },
      { caseId: "case-d", rating: null },
    ]),
    makeReviewerSubmission("reviewer-beta", [
      { caseId: "case-a", rating: 3 },
      { caseId: "case-b", rating: 4 },
      { caseId: "case-c", rating: null },
      { caseId: "case-d", rating: null },
    ]),
    makeReviewerSubmission("reviewer-gamma", [
      { caseId: "case-a", rating: 3 },
      { caseId: "case-b", rating: 3 },
      { caseId: "case-c", rating: 4 },
      { caseId: "case-d", rating: null },
    ]),
  ];
}

function makeEvaluationRow(
  index: number,
  overrides: Partial<MarketEvaluationRow> = {},
): MarketEvaluationRow {
  const padded = String(index).padStart(3, "0");
  const isEgypt = index % 2 === 0;
  return {
    caseId: `eval-case-${padded}`,
    clusterGroupId: `eval-cluster-${Math.floor(index / 2)}`,
    partition: "holdout",
    countryCode: isEgypt ? "EG" : "SA",
    languageCode: index % 4 < 2 ? "ar" : "en",
    industry: "test_industry",
    declaredIntent: "commercial",
    candidateScore: 90,
    titleBaselineScore: 10,
    domainDiversityBaselineScore: 20,
    humanConsensusOrdinal: 5,
    pageStructureCoveragePct: 95,
    dataOrigin: "genuine_study",
    ...overrides,
  };
}

function calibrationRows(): MarketEvaluationRow[] {
  const scores = [90, 70, 50, 30, 10];
  const humans = [5, 4, 3, 2, 1];
  return scores.map((score, index) =>
    makeEvaluationRow(index, {
      clusterGroupId: `cal-cluster-${index}`,
      partition: "calibration",
      candidateScore: score,
      humanConsensusOrdinal: humans[index],
    }),
  );
}

function holdoutRows(): MarketEvaluationRow[] {
  const scores = [90, 85, 70, 65, 50, 45, 30, 25];
  const humans = [5, 5, 4, 4, 3, 3, 2, 2];
  return scores.map((score, index) =>
    makeEvaluationRow(index, {
      clusterGroupId: `holdout-cluster-${Math.floor(index / 2)}`,
      partition: "holdout",
      candidateScore: score,
      titleBaselineScore: 100 - score,
      domainDiversityBaselineScore: 100 - score,
      humanConsensusOrdinal: humans[index],
      pageStructureCoveragePct: index === 0 ? 60 : 95,
    }),
  );
}

const approvedCalibrationLock = {
  protocolApprovalStatus: "approved_and_frozen" as const,
  frozenProtocolSha256: "f".repeat(64),
  holdoutUnlockedForFinalEval: false,
};
const approvedUnlockedLock = {
  protocolApprovalStatus: "approved_and_frozen" as const,
  frozenProtocolSha256: "f".repeat(64),
  holdoutUnlockedForFinalEval: true,
};
const draftLock = {
  protocolApprovalStatus: "draft_unapproved" as const,
  frozenProtocolSha256: null,
  holdoutUnlockedForFinalEval: false,
};

function cohortRowForSplit(split: "development" | "final_evaluation") {
  const row = NATIVE_KD_VALIDATION_COHORT_60.find(
    (item) => item.split === split,
  );
  if (!row) throw new Error(`no cohort row for split ${split}`);
  return row;
}

function cohortCandidate(
  candidateId: string,
  split: "development" | "final_evaluation",
  overrides: CandidateFixture = {},
) {
  const row = cohortRowForSplit(split);
  return {
    candidateId,
    keyword: row.keyword,
    countryCode: row.countryCode,
    locationCode: row.locationCode,
    languageCode: row.hl,
    searchEngine: "google",
    device: "unspecified",
    industry: row.niche,
    declaredIntent: row.intent,
    competitionStratum: row.competitionStrata,
    tailTier: row.tier,
    queryShape: row.queryShape,
    dataOrigin: "genuine_candidate",
    ...overrides,
  };
}

describe("market-level dataset intake normalization", () => {
  it("normalizes and deduplicates English and Arabic keywords", () => {
    const base = makeCandidate(1);
    const duplicate = makeCandidate(2, {
      keyword: "  MARKET   TOPIC   001   ALPHA ",
      countryCode: "SA",
      locationCode: 2682,
    });
    const arabic = makeCandidate(3, {
      keyword: "أفضل  عيادة  أسنان",
      languageCode: "ar",
    });
    const arabicVariant = makeCandidate(4, {
      keyword: "افضل عيادة اسنان",
      languageCode: "ar",
      countryCode: "SA",
      locationCode: 2682,
    });
    const result = normalizeAndDeduplicateMarketCandidates([
      base,
      duplicate,
      arabic,
      arabicVariant,
    ]);
    expect(result.accepted).toHaveLength(2);
    expect(result.duplicates).toHaveLength(2);
    expect(result.duplicates[0]?.duplicateOfCandidateId).toBe("candidate-001");
    expect(result.accepted[0]?.normalizedKeyword).toBe(
      "market topic 001 alpha",
    );
    expect(result.accepted[1]?.normalizedKeyword).toBe(
      result.accepted[1]?.normalizedKeyword.toLowerCase(),
    );
    expect(result.cohort60Contaminated).toHaveLength(0);
  });

  it("rejects Cohort-60 holdout and other split overlaps with contamination types", () => {
    const result = normalizeAndDeduplicateMarketCandidates([
      cohortCandidate("cohort-final", "final_evaluation"),
      cohortCandidate("cohort-dev", "development"),
      makeCandidate(1),
    ]);
    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0]?.candidateId).toBe("candidate-001");
    const types = result.cohort60Contaminated.map(
      (item) => item.contaminationType,
    );
    expect(types).toContain("legacy_cohort_60_holdout_contamination");
    expect(types).toContain("legacy_cohort_60_other_contamination");
    expect(result.cohort60Contaminated).toHaveLength(2);
  });

  it("exposes a strict candidate schema rejecting unknown fields", () => {
    expect(() =>
      marketStudyCandidateSchema.parse({ ...makeCandidate(1), unexpected: 1 }),
    ).toThrow();
  });
});

describe("deterministic topical clustering", () => {
  it("preserves explicit cluster ids and merges unclustered topic/domain overlaps", () => {
    const accepted = normalizedCandidates([
      makeCandidate(1, {
        keyword: "alpha beta gamma explicit",
        clusterGroupId: "explicit-group",
      }),
      makeCandidate(2, {
        keyword: "alpha beta gamma delta",
        clusterGroupId: undefined,
      }),
      makeCandidate(3, {
        keyword: "alpha beta gamma epsilon",
        clusterGroupId: undefined,
      }),
      makeCandidate(4, {
        keyword: "zeta omega independent",
        clusterGroupId: undefined,
        serpTopDomains: ["one.example"],
      }),
      makeCandidate(5, {
        keyword: "unrelated qwerty words",
        clusterGroupId: undefined,
        serpTopDomains: [
          "shared-a.example",
          "shared-b.example",
          "shared-c.example",
        ],
      }),
      makeCandidate(6, {
        keyword: "different unique tokens",
        clusterGroupId: undefined,
        serpTopDomains: [
          "shared-a.example",
          "shared-b.example",
          "shared-c.example",
        ],
      }),
    ]);
    const clustered = assignTopicalClustersDeterministic(accepted);
    expect(clustered[0]?.clusterGroupId).toBe("explicit-group");
    expect(clustered[1]?.clusterGroupId).toBe(clustered[2]?.clusterGroupId);
    expect(clustered[1]?.clusterGroupId).toMatch(/^cluster-\d{4}$/u);
    expect(clustered[3]?.clusterGroupId).not.toBe(clustered[1]?.clusterGroupId);
    expect(clustered[4]?.clusterGroupId).toBe(clustered[5]?.clusterGroupId);
    expect(clustered[4]?.clusterGroupId).not.toBe(clustered[1]?.clusterGroupId);
    const secondRun = assignTopicalClustersDeterministic(accepted);
    expect(secondRun.map((item) => item.clusterGroupId)).toEqual(
      clustered.map((item) => item.clusterGroupId),
    );
  });
});

describe("stratified cluster-atomic partitioning", () => {
  it("assigns exact targets without splitting clusters and is deterministic", () => {
    const clustered = assignTopicalClustersDeterministic(
      normalizedCandidates(makeCandidates(12)),
    );
    const options = {
      seed: 771122,
      partitionTargets: { development: 6, calibration: 3, holdout: 3 },
    };
    const partitions = stratifiedSampleAndAssignPartitions(clustered, options);
    expect(partitions.development).toHaveLength(6);
    expect(partitions.calibration).toHaveLength(3);
    expect(partitions.holdout).toHaveLength(3);
    const cases = allPartitionCases(partitions);
    expect(cases).toHaveLength(12);
    const partitionByCluster = new Map<string, Set<string>>();
    for (const item of cases) {
      const set = partitionByCluster.get(item.clusterGroupId) ?? new Set();
      set.add(item.partition);
      partitionByCluster.set(item.clusterGroupId, set);
    }
    for (const set of partitionByCluster.values()) {
      expect(set.size).toBe(1);
    }
    const secondRun = stratifiedSampleAndAssignPartitions(clustered, options);
    expect(allPartitionCases(secondRun)).toEqual(cases);
  });

  it("rejects synthetic fixtures unless explicitly allowed and always rejects mixed origins", () => {
    const synthetic = normalizedCandidates(
      makeCandidates(6, () => ({ dataOrigin: "synthetic_test_fixture" })),
    );
    const clusteredSynthetic = assignTopicalClustersDeterministic(synthetic);
    const targets = { development: 3, calibration: 2, holdout: 1 };
    expect(() =>
      stratifiedSampleAndAssignPartitions(clusteredSynthetic, {
        seed: 1,
        partitionTargets: targets,
      }),
    ).toThrow();
    expect(() =>
      stratifiedSampleAndAssignPartitions(clusteredSynthetic, {
        seed: 1,
        partitionTargets: targets,
        allowSyntheticFixturesForTests: true,
      }),
    ).not.toThrow();

    const mixed = normalizedCandidates([
      makeCandidate(1),
      makeCandidate(2, { dataOrigin: "synthetic_test_fixture" }),
    ]);
    const clusteredMixed = assignTopicalClustersDeterministic(mixed);
    expect(() =>
      stratifiedSampleAndAssignPartitions(clusteredMixed, {
        seed: 1,
        partitionTargets: { development: 1, calibration: 1, holdout: 0 },
        allowSyntheticFixturesForTests: true,
      }),
    ).toThrow();
  });

  it("rejects non-integer, negative, or non-summing targets", () => {
    const clustered = assignTopicalClustersDeterministic(
      normalizedCandidates(makeCandidates(6)),
    );
    expect(() =>
      stratifiedSampleAndAssignPartitions(clustered, {
        seed: 1,
        partitionTargets: { development: 2, calibration: 2, holdout: 1 },
      }),
    ).toThrow();
    expect(() =>
      stratifiedSampleAndAssignPartitions(clustered, {
        seed: 1,
        partitionTargets: { development: 3, calibration: 2, holdout: 1.5 },
      }),
    ).toThrow();
  });
});

describe("market dataset leakage detection", () => {
  it("reports a clean genuine dataset", () => {
    const cases = allPartitionCases(partitionedGenuineDataset());
    const leakage = detectMarketDatasetLeakage(cases);
    expect(leakage.clean).toBe(true);
    expect(leakage.crossPartitionKeywordDuplicates).toEqual([]);
    expect(leakage.splitClusterGroupIds).toEqual([]);
    expect(leakage.cohort60HoldoutOverlaps).toEqual([]);
    expect(leakage.cohort60OtherOverlaps).toEqual([]);
    expect(leakage.crossPartitionDomainOverlapRate01).toBe(0);
    expect(leakage.mixedOrSyntheticViolation).toBe(false);
  });

  it("detects cross-partition keyword duplicates, split clusters, and cohort overlaps", () => {
    const partitions = partitionedGenuineDataset();
    const cases = allPartitionCases(partitions);
    const baseDevelopment = partitions.development[0];
    const baseHoldout = partitions.holdout[0];
    if (!baseDevelopment || !baseHoldout) {
      throw new Error("missing base partitions");
    }
    const duplicatedKeyword: PartitionedMarketStudyCase = {
      ...baseDevelopment,
      candidateId: "duplicate-keyword-case",
      clusterGroupId: "fresh-cluster-dup",
      partition: "holdout",
    };
    const splitCluster: PartitionedMarketStudyCase = {
      ...baseDevelopment,
      candidateId: "split-cluster-case",
      keyword: "entirely different split keyword",
      normalizedKeyword: "entirely different split keyword",
      partition: "calibration",
    };
    const holdoutCohortRow = cohortRowForSplit("final_evaluation");
    const cohortHoldout: PartitionedMarketStudyCase = {
      ...baseHoldout,
      candidateId: "cohort-holdout-case",
      keyword: holdoutCohortRow.keyword,
      normalizedKeyword: "",
      countryCode: holdoutCohortRow.countryCode,
      languageCode: holdoutCohortRow.hl,
      clusterGroupId: "cohort-holdout-cluster",
    };
    const otherCohortRow = cohortRowForSplit("development");
    const cohortOther: PartitionedMarketStudyCase = {
      ...baseHoldout,
      candidateId: "cohort-other-case",
      keyword: otherCohortRow.keyword,
      normalizedKeyword: "",
      countryCode: otherCohortRow.countryCode,
      languageCode: otherCohortRow.hl,
      clusterGroupId: "cohort-other-cluster",
    };
    const leakage = detectMarketDatasetLeakage([
      ...cases,
      duplicatedKeyword,
      splitCluster,
      cohortHoldout,
      cohortOther,
    ]);
    expect(leakage.clean).toBe(false);
    expect(leakage.crossPartitionKeywordDuplicates.length).toBeGreaterThan(0);
    expect(leakage.splitClusterGroupIds).toContain(
      baseDevelopment.clusterGroupId,
    );
    expect(leakage.cohort60HoldoutOverlaps.length).toBeGreaterThan(0);
    expect(leakage.cohort60OtherOverlaps.length).toBeGreaterThan(0);
  });

  it("flags synthetic or mixed origins as a violation", () => {
    const syntheticAccepted = normalizedCandidates(
      makeCandidates(12, () => ({ dataOrigin: "synthetic_test_fixture" })),
    );
    const clustered = assignTopicalClustersDeterministic(syntheticAccepted);
    const partitions = stratifiedSampleAndAssignPartitions(clustered, {
      seed: 5,
      partitionTargets: { development: 6, calibration: 3, holdout: 3 },
      allowSyntheticFixturesForTests: true,
    });
    const syntheticLeakage = detectMarketDatasetLeakage(
      allPartitionCases(partitions),
    );
    expect(syntheticLeakage.mixedOrSyntheticViolation).toBe(true);
    expect(syntheticLeakage.clean).toBe(false);

    const genuine = allPartitionCases(partitionedGenuineDataset());
    const oneSynthetic = allPartitionCases(partitions)[0];
    if (!oneSynthetic) throw new Error("missing synthetic case");
    const mixedLeakage = detectMarketDatasetLeakage([...genuine, oneSynthetic]);
    expect(mixedLeakage.mixedOrSyntheticViolation).toBe(true);
  });
});

describe("frozen market evidence completeness", () => {
  it("accepts valid evidence records and computes coverage", () => {
    const result = validateFrozenEvidenceCompleteness([
      validEvidenceRecord(1, { pageStructureCoveragePct: 90 }),
      validEvidenceRecord(2, {
        pageStructureCoveragePct: 70,
        organicPositions: organicPositions(3),
        abstained: true,
        abstentionReason: "insufficient_serp_positions",
        score: null,
      }),
    ]);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.recordCount).toBe(2);
    expect(result.organicSufficientCount).toBe(1);
    expect(result.abstainedCount).toBe(1);
    expect(result.scorableCount).toBe(1);
    expect(result.pageStructureCoveragePctByCase).toEqual({
      "evidence-1": 90,
      "evidence-2": 70,
    });
    expect(result.overallPageStructureCoveragePct).toBe(80);
  });

  it("rejects insufficient organic positions without abstention and score claims", () => {
    const noAbstention = validateFrozenEvidenceCompleteness([
      validEvidenceRecord(1, {
        organicPositions: organicPositions(4),
        score: undefined,
      }),
    ]);
    expect(noAbstention.valid).toBe(false);

    const abstainedWithoutReason = validateFrozenEvidenceCompleteness([
      validEvidenceRecord(2, {
        organicPositions: organicPositions(3),
        abstained: true,
        score: null,
      }),
    ]);
    expect(abstainedWithoutReason.valid).toBe(false);

    const scoredAbstention = validateFrozenEvidenceCompleteness([
      validEvidenceRecord(3, {
        organicPositions: organicPositions(3),
        abstained: true,
        abstentionReason: "insufficient_serp_positions",
        score: 55,
      }),
    ]);
    expect(scoredAbstention.valid).toBe(false);
    expect(
      scoredAbstention.errors.some((error) => error.includes("score")),
    ).toBe(true);
  });

  it("rejects forbidden fields, invalid timestamps, duplicate positions, and schema violations", () => {
    const forbidden = validateFrozenEvidenceCompleteness([
      { ...validEvidenceRecord(1), oprScore: 50 },
    ]);
    expect(forbidden.valid).toBe(false);
    expect(forbidden.errors.some((error) => error.includes("oprScore"))).toBe(
      true,
    );

    const badTimestamp = validateFrozenEvidenceCompleteness([
      validEvidenceRecord(2, { serpEvidenceTimestamp: "2026-99-99" }),
    ]);
    expect(badTimestamp.valid).toBe(false);

    const duplicatePositions = validateFrozenEvidenceCompleteness([
      validEvidenceRecord(3, {
        organicPositions: [
          { position: 1, url: "https://a.example", domain: "a.example" },
          { position: 1, url: "https://b.example", domain: "b.example" },
          { position: 2, url: "https://c.example", domain: "c.example" },
          { position: 3, url: "https://d.example", domain: "d.example" },
          { position: 4, url: "https://e.example", domain: "e.example" },
        ],
      }),
    ]);
    expect(duplicatePositions.valid).toBe(false);

    const forbiddenSchemaField = frozenMarketEvidenceRecordSchema.safeParse({
      ...validEvidenceRecord(4),
      mangoolsKd: 42,
    });
    expect(forbiddenSchemaField.success).toBe(false);
  });
});

describe("market dataset manifest", () => {
  it("builds deterministic canonical digests and detects tampering", () => {
    const cases = allPartitionCases(partitionedGenuineDataset());
    const config = {
      studyId: "market-study-1",
      protocolVersion: "market-level-kd-validation-v1",
      seed: 12345,
    };
    const manifest = buildMarketDatasetManifest(cases, config);
    expect(manifest.studyId).toBe("market-study-1");
    expect(manifest.protocolVersion).toBe("market-level-kd-validation-v1");
    expect(manifest.seed).toBe(12345);
    expect(manifest.totalCaseCount).toBe(12);
    expect(manifest.partitionCaseCounts).toEqual({
      development: 6,
      calibration: 3,
      holdout: 3,
    });
    expect(manifest.totalClusterCount).toBe(4);
    expect(manifest.datasetSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(manifest.partitionSha256.holdout).toMatch(/^[0-9a-f]{64}$/u);
    expect(verifyMarketDatasetManifest(manifest, cases)).toEqual({
      valid: true,
      mismatches: [],
    });

    const rotated = [...cases].toReversed();
    const rotatedManifest = buildMarketDatasetManifest(rotated, config);
    expect(rotatedManifest.datasetSha256).toBe(manifest.datasetSha256);
    expect(verifyMarketDatasetManifest(manifest, rotated).valid).toBe(true);

    const tampered = {
      ...manifest,
      datasetSha256: "0".repeat(64),
      partitionCaseCounts: { ...manifest.partitionCaseCounts, holdout: 99 },
    };
    const verification = verifyMarketDatasetManifest(tampered, cases);
    expect(verification.valid).toBe(false);
    expect(verification.mismatches).toContain("datasetSha256");
    expect(verification.mismatches).toContain("partitionCaseCounts.holdout");
  });

  it("produces canonical SHA-256 independent of property insertion order", () => {
    const first = sha256Canonical({ b: 1, a: { d: 2, c: 3 } });
    const second = sha256Canonical({ a: { c: 3, d: 2 }, b: 1 });
    expect(first).toBe(second);
  });
});

describe("blinded 3-reviewer workbooks", () => {
  it("exposes the v1 protocol constant", () => {
    expect(MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.studyId).toBe(
      "market-level-kd-validation-v1",
    );
    expect(MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.protocolVersion).toBe(
      "market-level-human-review-v1",
    );
    expect(MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.reviewerCount).toBe(3);
    expect(MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.adjudicatorCount).toBe(1);
    expect(
      MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.ordinalScaleDefinitions,
    ).toHaveLength(5);
    for (const entry of MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.ordinalScaleDefinitions) {
      expect(entry.definition).toContain(
        "NOT a website-specific ranking probability",
      );
    }
    expect(
      MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.primaryAgreementStatistic,
    ).toBe("krippendorff_alpha_ordinal_3_rater");
    expect(MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.thresholds).toEqual({
      minKrippendorffAlphaOrdinal: 0.65,
      minMeanWeightedKappa: 0.7,
      maxAbstentionRate01: 0.2,
    });
    expect(MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.adjudicationTriggers).toEqual({
      minOrdinalSpread: 2,
      anyAbstentionDisagreement: true,
    });
  });

  it("packages anonymized shuffled workbooks with blank responses and zero leakage", () => {
    const packaged = reviewWorkbookFixture();
    expect(packaged.protocolVersion).toBe("market-level-human-review-v1");
    expect(packaged.reviewerCount).toBe(3);
    expect(packaged.workbooks).toHaveLength(3);
    const serializedWorkbooks = JSON.stringify(packaged.workbooks);
    const forbiddenStrings = [
      "secret-case-",
      "project-secret",
      "target-secret.example",
      "sc-domain:secret.example",
      '"score"',
      '"partition"',
      '"competitionStratum"',
      '"mangoolsKd"',
      '"serankingKd"',
      '"oprScore"',
      '"peerRatings"',
    ];
    for (const forbidden of forbiddenStrings) {
      expect(serializedWorkbooks.includes(forbidden)).toBe(false);
    }
    const orderKeys = packaged.workbooks.map((workbook) =>
      workbook.cases.map((item) => item.anonymousCaseId).join("|"),
    );
    expect(new Set(orderKeys).size).toBe(3);
    for (const workbook of packaged.workbooks) {
      expect(() => assertBlindedWorkbookClean(workbook)).not.toThrow();
      expect(workbook.workbookSha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(workbook.cases).toHaveLength(10);
      expect(
        workbook.cases.map((item) => item.anonymousCaseId).toSorted(),
      ).toEqual(
        Array.from(
          { length: 10 },
          (_, index) => `MLKD-${String(index + 1).padStart(4, "0")}`,
        ),
      );
      for (const item of workbook.cases) {
        expect(item.ordinalRating).toBeNull();
        expect(item.abstained).toBe(false);
        expect(item.evidenceSufficient).toBeNull();
        expect(item.reviewerConfidence).toBeNull();
        expect(item.rationale).toBe("");
      }
    }
    expect(packaged.sealedKey.byAnonymousCaseId["MLKD-0001"]?.caseId).toBe(
      "secret-case-000",
    );
    expect(
      packaged.sealedKey.byCaseId["secret-case-000"]?.anonymousCaseId,
    ).toBe("MLKD-0001");
    expect(packaged.workbooks[0]?.reviewerId).toBe("reviewer-alpha");
    expect(packaged.workbooks[1]?.reviewerId).toBe("reviewer-beta");
    expect(packaged.workbooks[2]?.reviewerId).toBe("reviewer-gamma");
  });

  it("is deterministic for a given seed and varies with another seed", () => {
    const first = reviewWorkbookFixture();
    const second = reviewWorkbookFixture();
    expect(second.workbooks.map((item) => item.workbookSha256)).toEqual(
      first.workbooks.map((item) => item.workbookSha256),
    );
    const other = packageBlindedMarketReviewWorkbooks(
      Array.from({ length: 10 }, (_, index) => reviewCaseInput(index)),
      {
        seed: 555555,
        reviewerIds: ["r1", "r2", "r3"],
      },
    );
    expect(
      other.workbooks.some(
        (workbook) =>
          !first.workbooks.some(
            (original) => original.workbookSha256 === workbook.workbookSha256,
          ),
      ),
    ).toBe(true);
  });

  it("rejects tampered workbooks with leakage keys or non-blank ratings", () => {
    const packaged = reviewWorkbookFixture();
    const workbook = packaged.workbooks[0];
    if (!workbook) throw new Error("missing workbook");
    const withLeak = {
      ...workbook,
      cases: workbook.cases.map((item, index) =>
        index === 0 ? { ...item, score: 80 } : item,
      ),
    };
    expect(() => assertBlindedWorkbookClean(withLeak)).toThrow();
    const withRating = {
      ...workbook,
      cases: workbook.cases.map((item, index) =>
        index === 0 ? { ...item, ordinalRating: 4 } : item,
      ),
    };
    expect(() => assertBlindedWorkbookClean(withRating)).toThrow();
    const nestedLeak = {
      ...workbook,
      cases: workbook.cases.map((item, index) =>
        index === 0
          ? {
              ...item,
              serpSnapshotRows: [
                { ...item.serpSnapshotRows[0], mangoolsKd: 50 },
              ],
            }
          : item,
      ),
    };
    expect(() => assertBlindedWorkbookClean(nestedLeak)).toThrow();
  });
});

describe("human review submission validation", () => {
  it("accepts a valid attested submission for the expected workbook", () => {
    const packaged = reviewWorkbookFixture();
    const workbook = packaged.workbooks[0];
    if (!workbook) throw new Error("missing workbook");
    const result = validateMarketHumanSubmission(
      submissionFromWorkbook(workbook),
      expectedWorkbook(workbook),
    );
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.submission?.reviewerId).toBe("reviewer-alpha");
  });

  it("rejects missing, duplicate, unexpected case IDs, hash/reviewer mismatch, and bad date", () => {
    const packaged = reviewWorkbookFixture();
    const workbook = packaged.workbooks[0];
    if (!workbook) throw new Error("missing workbook");
    const expected = expectedWorkbook(workbook);
    const valid = submissionFromWorkbook(workbook);
    const responses = Array.isArray(valid.responses) ? valid.responses : [];

    const missing = validateMarketHumanSubmission(
      { ...valid, responses: responses.slice(1) },
      expected,
    );
    expect(missing.valid).toBe(false);
    expect(missing.errors.some((error) => error.includes("missing"))).toBe(
      true,
    );

    const duplicate = validateMarketHumanSubmission(
      { ...valid, responses: [...responses, responses[0]] },
      expected,
    );
    expect(duplicate.valid).toBe(false);
    expect(duplicate.errors.some((error) => error.includes("duplicate"))).toBe(
      true,
    );

    const unexpected = validateMarketHumanSubmission(
      {
        ...valid,
        responses: [
          ...responses,
          { ...responses[0], anonymousCaseId: "MLKD-9999" },
        ],
      },
      expected,
    );
    expect(unexpected.valid).toBe(false);
    expect(
      unexpected.errors.some((error) => error.includes("unexpected")),
    ).toBe(true);

    const hashMismatch = validateMarketHumanSubmission(
      { ...valid, workbookSha256: "c".repeat(64) },
      expected,
    );
    expect(hashMismatch.valid).toBe(false);
    expect(hashMismatch.errors).toContain("workbookSha256 mismatch");

    const reviewerMismatch = validateMarketHumanSubmission(
      { ...valid, reviewerId: "reviewer-beta" },
      expected,
    );
    expect(reviewerMismatch.valid).toBe(false);
    expect(reviewerMismatch.errors).toContain("reviewerId mismatch");

    const badDate = validateMarketHumanSubmission(
      { ...valid, submittedAt: "17/12/2026" },
      expected,
    );
    expect(badDate.valid).toBe(false);
  });

  it("rejects false attestations, AI generation, and invalid rating/abstention combinations", () => {
    const packaged = reviewWorkbookFixture();
    const workbook = packaged.workbooks[0];
    if (!workbook) throw new Error("missing workbook");
    const expected = expectedWorkbook(workbook);
    const valid = submissionFromWorkbook(workbook);
    const responses = Array.isArray(valid.responses) ? valid.responses : [];
    const firstResponse = responses[0];
    if (!firstResponse) throw new Error("missing response");

    const invalidCases: unknown[] = [
      { ...valid, humanOnlyAttestation: false },
      { ...valid, noAiAssistanceAttestation: false },
      { ...valid, noExternalKdLookupAttestation: false },
      { ...valid, aiGenerated: true },
      { ...valid, submittedAt: "not-an-iso-date" },
      {
        ...valid,
        responses: [
          { ...firstResponse, ordinalRating: 6 },
          ...responses.slice(1),
        ],
      },
      {
        ...valid,
        responses: [
          { ...firstResponse, ordinalRating: 3, evidenceSufficient: false },
          ...responses.slice(1),
        ],
      },
      {
        ...valid,
        responses: [
          { ...firstResponse, reviewConfidence: 0 },
          ...responses.slice(1),
        ],
      },
      {
        ...valid,
        responses: [
          {
            anonymousCaseId: firstResponse.anonymousCaseId,
            abstained: true,
            ordinalRating: 3,
            reviewerConfidence: 3,
            abstentionReason: "insufficient evidence",
          },
          ...responses.slice(1),
        ],
      },
      {
        ...valid,
        responses: [
          {
            anonymousCaseId: firstResponse.anonymousCaseId,
            abstained: true,
            ordinalRating: null,
            reviewerConfidence: 3,
          },
          ...responses.slice(1),
        ],
      },
    ];
    for (const invalid of invalidCases) {
      const validation = validateMarketHumanSubmission(invalid, expected);
      expect(validation.valid).toBe(false);
    }
    const invalidConfidence = validateMarketHumanSubmission(
      {
        ...valid,
        responses: [
          { ...firstResponse, reviewerConfidence: 9 },
          ...responses.slice(1),
        ],
      },
      expected,
    );
    expect(invalidConfidence.valid).toBe(false);
  });
});

describe("multi-rater ordinal Krippendorff alpha", () => {
  it("returns 1 for perfect agreement and handles null/abstention units", () => {
    const perfect = computeMultiRaterKrippendorffAlphaOrdinal([
      [1, 1, 1],
      [2, 2, 2],
      [3, 3, 3],
      [4, 4, 4],
      [5, 5, 5],
    ]);
    expect(perfect).toBe(1);
    const withNulls = computeMultiRaterKrippendorffAlphaOrdinal([
      [2, 2, 2],
      [null, 4, 4],
      [null, null, null],
      [1, 1, null],
    ]);
    expect(withNulls).toBe(1);
  });

  it("computes an exact partial-disagreement ordinal alpha matching the coincidence formula", () => {
    const matrix = [
      [1, 1, 1],
      [2, 2, 2],
      [3, 3, 2],
      [4, 4, 4],
      [5, 5, 5],
    ];
    const alpha = computeMultiRaterKrippendorffAlphaOrdinal(matrix);
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThan(1);
    expect(alpha).toBe(0.9687);

    const twoRater = computeMultiRaterKrippendorffAlphaOrdinal([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
    ]);
    expect(twoRater).toBe(1);
  });

  it("rejects fewer than two raters, ragged matrices, and non-ordinal values", () => {
    expect(() =>
      computeMultiRaterKrippendorffAlphaOrdinal([[1], [2]]),
    ).toThrow();
    expect(() =>
      computeMultiRaterKrippendorffAlphaOrdinal([[1, 2], [3]]),
    ).toThrow();
    expect(() =>
      computeMultiRaterKrippendorffAlphaOrdinal([
        [0, 1],
        [2, 2],
      ]),
    ).toThrow();
    expect(() =>
      computeMultiRaterKrippendorffAlphaOrdinal([
        [1.5, 2],
        [2, 2],
      ]),
    ).toThrow();
  });
});

describe("reviewer disagreement analysis and adjudication", () => {
  it("validates three distinct reviewers and computes agreement diagnostics", () => {
    const submissions = disagreementSubmissions();
    expect(() =>
      analyzeMarketReviewerDisagreement(submissions.slice(0, 2)),
    ).toThrow();
    const duplicateReviewers = [
      submissions[0],
      submissions[0],
      submissions[2],
    ].filter((item): item is MarketHumanReviewSubmission => Boolean(item));
    expect(() =>
      analyzeMarketReviewerDisagreement(duplicateReviewers),
    ).toThrow();

    const analysis = analyzeMarketReviewerDisagreement(submissions);
    expect(analysis.reviewerCount).toBe(3);
    expect(analysis.caseCount).toBe(4);
    expect(analysis.krippendorffAlphaOrdinal).toBeGreaterThanOrEqual(-1);
    expect(analysis.krippendorffAlphaOrdinal).toBeLessThanOrEqual(1);
    expect(Object.keys(analysis.pairwiseWeightedKappa).toSorted()).toEqual([
      "r1_r2",
      "r1_r3",
      "r2_r3",
    ]);
    expect(analysis.meanPairwiseWeightedKappa).toBe(
      Math.round(
        ((analysis.pairwiseWeightedKappa.r1_r2 +
          analysis.pairwiseWeightedKappa.r1_r3 +
          analysis.pairwiseWeightedKappa.r2_r3) /
          3) *
          10000,
      ) / 10000,
    );
    expect(analysis.exactAgreementRate).toBeGreaterThanOrEqual(0);
    expect(analysis.within1BandAgreementRate).toBeGreaterThanOrEqual(
      analysis.exactAgreementRate,
    );
    expect(analysis.perReviewerAbstentionRate).toEqual({
      "reviewer-alpha": 0.25,
      "reviewer-beta": 0.5,
      "reviewer-gamma": 0.25,
    });
    expect(analysis.overallAbstentionRate01).toBe(0.3333);
    expect(analysis.adjudicationRequiredCaseIds.toSorted()).toEqual([
      "case-b",
      "case-c",
    ]);
    expect(analysis.adjudicationApplied).toBe(false);
    expect(analysis.unresolvedAdjudicationCaseIds).toEqual([]);
    expect(analysis.finalConsensusOrdinals).toEqual({
      "case-a": 3,
      "case-b": null,
      "case-c": null,
      "case-d": null,
    });
    expect(analysis.humanAgreementProvesEmpiricalRanking).toBe(false);
    expect(analysis.meetsProtocolThresholds).toEqual({
      alphaPassed: analysis.krippendorffAlphaOrdinal >= 0.65,
      meanWeightedKappaPassed: analysis.meanPairwiseWeightedKappa >= 0.7,
      abstentionRatePassed: analysis.overallAbstentionRate01 <= 0.2,
    });
  });

  it("requires human-only blinded adjudication attestations and fills only supplied decisions", () => {
    const submissions = disagreementSubmissions();
    const partialAdjudication = {
      adjudicatorId: "adjudicator-1",
      humanOnlyAttestation: true,
      noAiAssistanceAttestation: true,
      blindedToModelAndProviderScores: true,
      decisions: [{ anonymousCaseId: "case-b", finalOrdinal: 3 }],
    };
    const partial = analyzeMarketReviewerDisagreement(
      submissions,
      partialAdjudication,
    );
    expect(partial.adjudicationApplied).toBe(true);
    expect(partial.adjudicatorId).toBe("adjudicator-1");
    expect(partial.finalConsensusOrdinals["case-b"]).toBe(3);
    expect(partial.finalConsensusOrdinals["case-c"]).toBeNull();
    expect(partial.unresolvedAdjudicationCaseIds).toEqual(["case-c"]);

    const fullAdjudication = {
      ...partialAdjudication,
      decisions: [
        { anonymousCaseId: "case-b", finalOrdinal: 3 },
        { anonymousCaseId: "case-c", finalOrdinal: 4, rationale: "clear" },
      ],
    };
    const full = analyzeMarketReviewerDisagreement(
      submissions,
      fullAdjudication,
    );
    expect(full.finalConsensusOrdinals).toEqual({
      "case-a": 3,
      "case-b": 3,
      "case-c": 4,
      "case-d": null,
    });
    expect(full.unresolvedAdjudicationCaseIds).toEqual([]);

    const explicitAbstain = analyzeMarketReviewerDisagreement(submissions, {
      ...partialAdjudication,
      decisions: [
        { anonymousCaseId: "case-b", finalOrdinal: null, abstained: true },
      ],
    });
    expect(explicitAbstain.finalConsensusOrdinals["case-b"]).toBeNull();

    const invalidAdjudications = [
      { ...partialAdjudication, humanOnlyAttestation: false },
      { ...partialAdjudication, noAiAssistanceAttestation: false },
      { ...partialAdjudication, blindedToModelAndProviderScores: false },
      {
        ...partialAdjudication,
        decisions: [
          {
            anonymousCaseId: "case-b",
            finalOrdinal: 3,
            abstained: true,
          },
        ],
      },
      {
        ...partialAdjudication,
        decisions: [{ anonymousCaseId: "case-b", finalOrdinal: 9 }],
      },
    ];
    for (const invalid of invalidAdjudications) {
      expect(() =>
        analyzeMarketReviewerDisagreement(submissions, invalid),
      ).toThrow();
    }
  });
});

describe("development, calibration, and locked holdout evaluation", () => {
  it("keeps development investigation read-only and rejects non-development rows", () => {
    const development = calibrationRows().map((row) => ({
      ...row,
      partition: "development" as const,
    }));
    const result = runDevelopmentInvestigation(development);
    expect(result.readOnly).toBe(true);
    expect(result.weightsMutated).toBe(false);
    expect(result.productionThresholdsSelected).toBe(false);
    expect(result.engineCState).toEqual(MARKET_LEVEL_KD_ENGINE_C_PIN);
    expect(result.spearmanRho).toBe(1);

    const contaminated = [
      ...development,
      {
        ...calibrationRows()[0],
        partition: "calibration" as const,
      },
    ];
    expect(() => runDevelopmentInvestigation(contaminated)).toThrow(
      HoldoutContaminationError,
    );
  });

  it("blocks calibration on draft lock, contaminated partitions, and synthetic mismatches", () => {
    const rows = calibrationRows();
    expect(() => runCalibrationDiagnostics(rows, draftLock)).toThrow(
      HoldoutContaminationError,
    );
    expect(() =>
      runCalibrationDiagnostics(
        [{ ...rows[0], partition: "holdout" }],
        approvedCalibrationLock,
      ),
    ).toThrow(HoldoutContaminationError);

    const synthetic = rows.map((row) => ({
      ...row,
      dataOrigin: "synthetic_test_fixture" as const,
    }));
    expect(() =>
      runCalibrationDiagnostics(synthetic, approvedCalibrationLock),
    ).toThrow(HoldoutContaminationError);
    expect(() =>
      runCalibrationDiagnostics(rows, draftLock, { syntheticDryRunOnly: true }),
    ).toThrow(HoldoutContaminationError);
    const mixed = [
      rows[0],
      {
        ...rows[1],
        dataOrigin: "synthetic_test_fixture" as const,
      },
    ];
    expect(() =>
      runCalibrationDiagnostics(mixed, approvedCalibrationLock),
    ).toThrow(HoldoutContaminationError);
  });

  it("allows approved frozen calibration and synthetic dry runs with pinned construct flags", () => {
    const rows = calibrationRows();
    const result = runCalibrationDiagnostics(rows, approvedCalibrationLock);
    expect(result.partition).toBe("calibration");
    expect(result.isSyntheticTestRun).toBe(false);
    expect(result.validForProductionCalibration).toBe(true);
    expect(result.ordinalMae).toBe(0);
    expect(result.ordinalBrier).toBe(0);
    expect(result.expectedCalibrationError).toBe(0);
    expect(result.exactBandAccuracy).toBe(1);
    expect(result.within1BandAccuracy).toBe(1);
    expect(result.weightedCohensKappa).toBe(1);
    expect(result.abstentionRate01).toBe(0);
    expect(result.weightsFitted).toBe(false);
    expect(result.productionThresholdsSelected).toBe(false);
    expect(result.construct).toBe("general_market_level_competition");
    expect(result.isRankingProbabilityPrediction).toBe(false);
    expect(result.humanAgreementProvesEmpiricalRanking).toBe(false);
    expect(result.engineCState).toEqual(MARKET_LEVEL_KD_ENGINE_C_PIN);
    expect(result.calibrationMetrics.ordinalMae).toBe(0);

    const synthetic = rows.map((row, index) => ({
      ...row,
      dataOrigin: "synthetic_test_fixture" as const,
      candidateScore: index === 0 ? null : row.candidateScore,
      humanConsensusOrdinal: index === 0 ? null : row.humanConsensusOrdinal,
    }));
    const dryRun = runCalibrationDiagnostics(synthetic, draftLock, {
      syntheticDryRunOnly: true,
    });
    expect(dryRun.isSyntheticTestRun).toBe(true);
    expect(dryRun.validForProductionCalibration).toBe(false);
    expect(dryRun.abstentionRate01).toBe(0.2);
    expect(dryRun.engineCState.activationAllowed).toBe(false);
  });

  it("computes nontrivial calibration errors for a mismatched row", () => {
    const rows = calibrationRows().map((row, index) =>
      index === 0
        ? {
            ...row,
            candidateScore: 10,
            humanConsensusOrdinal: 5,
            pageStructureCoveragePct: 55,
          }
        : row,
    );
    const result = runCalibrationDiagnostics(rows, approvedCalibrationLock);
    expect(result.ordinalMae).toBe(0.8);
    expect(result.ordinalBrier).toBe(0.2);
    expect(result.exactBandAccuracy).toBe(0.8);
    expect(result.within1BandAccuracy).toBe(0.8);
    expect(result.expectedCalibrationError).toBe(0.2);
  });

  it("hard-blocks holdout unless approved, frozen, and unlocked, while allowing tagged synthetic dry runs", () => {
    const rows = holdoutRows();
    expect(() => evaluateLockedHoldoutPartition(rows, draftLock)).toThrow(
      HoldoutContaminationError,
    );
    expect(() =>
      evaluateLockedHoldoutPartition(rows, {
        ...approvedUnlockedLock,
        holdoutUnlockedForFinalEval: false,
      }),
    ).toThrow(HoldoutContaminationError);
    expect(() =>
      evaluateLockedHoldoutPartition(rows, {
        ...approvedUnlockedLock,
        frozenProtocolSha256: null,
      }),
    ).toThrow(HoldoutContaminationError);
    expect(() =>
      evaluateLockedHoldoutPartition(
        [{ ...rows[0], partition: "development" }],
        approvedUnlockedLock,
      ),
    ).toThrow(HoldoutContaminationError);
    expect(() => evaluateLockedHoldoutPartition([], draftLock)).toThrow(
      HoldoutContaminationError,
    );
    expect(() =>
      evaluateLockedHoldoutPartition([], draftLock, {
        syntheticDryRunOnly: true,
      }),
    ).toThrow(HoldoutContaminationError);

    const synthetic = rows.map((row) => ({
      ...row,
      dataOrigin: "synthetic_test_fixture" as const,
    }));
    const dryRun = evaluateLockedHoldoutPartition(synthetic, draftLock, {
      syntheticDryRunOnly: true,
      bootstrapIterations: 20,
      seed: 7,
    });
    expect(dryRun.isSyntheticTestRun).toBe(true);
    expect(dryRun.validForProductionActivation).toBe(false);
    expect(dryRun.engineCState).toEqual(MARKET_LEVEL_KD_ENGINE_C_PIN);
  });

  it("evaluates locked holdout rank metrics, calibration, subgroups, missing evidence, and report hash", () => {
    const rows = holdoutRows();
    const report = evaluateLockedHoldoutPartition(rows, approvedUnlockedLock, {
      bootstrapIterations: 100,
      seed: 20261217,
    });
    expect(report.partition).toBe("holdout");
    expect(report.rankMetrics.scorableCount).toBe(8);
    expect(report.rankMetrics.spearmanRho).toBeGreaterThan(0.9);
    expect(report.rankMetrics.kendallTauB).toBeGreaterThan(0.8);
    expect(report.rankMetrics.pairwiseOrderingAccuracy).toBe(1);
    expect(
      report.rankMetrics.clusterAwareBootstrapCi95.low,
    ).toBeLessThanOrEqual(report.rankMetrics.clusterAwareBootstrapCi95.high);
    expect(
      report.rankMetrics.clusterAwareBootstrapCi95.low,
    ).toBeGreaterThanOrEqual(-1);
    expect(
      report.rankMetrics.clusterAwareBootstrapCi95.high,
    ).toBeLessThanOrEqual(1);
    expect(report.rankMetrics.titleBaselineSpearman).toBeLessThan(-0.9);
    expect(report.rankMetrics.domainDiversityBaselineSpearman).toBeLessThan(
      -0.9,
    );
    expect(report.rankMetrics.exceedsBothBaselines).toBe(true);
    expect(report.calibrationMetrics.exactBandAccuracy).toBe(1);
    expect(report.calibrationMetrics.ordinalMae).toBe(0);
    expect(report.calibrationMetrics.ordinalBrier).toBe(0);
    expect(report.calibrationMetrics.expectedCalibrationError).toBe(0);
    expect(report.calibrationMetrics.weightedCohensKappa).toBe(1);

    for (const subgroup of [
      report.subgroups.market.EG,
      report.subgroups.market.SA,
      report.subgroups.language.ar,
      report.subgroups.language.en,
    ]) {
      expect(subgroup.subgroupDiagnosticOnly).toBe(true);
      expect(subgroup.n).toBe(4);
      expect(subgroup.ciWidthNote).toContain("diagnostic");
    }
    for (const subgroup of [
      report.subgroups.marketLanguage.EG_ar,
      report.subgroups.marketLanguage.EG_en,
      report.subgroups.marketLanguage.SA_ar,
      report.subgroups.marketLanguage.SA_en,
    ]) {
      expect(subgroup.subgroupDiagnosticOnly).toBe(true);
      expect(subgroup.n).toBe(2);
      expect(subgroup.ciWidthNote).toContain("diagnostic");
    }
    expect(report.missingEvidenceAnalysis.totalCount).toBe(8);
    expect(report.missingEvidenceAnalysis.scorableCount).toBe(8);
    expect(report.missingEvidenceAnalysis.abstainedCount).toBe(0);
    expect(report.missingEvidenceAnalysis.coverageBelow80Count).toBe(1);
    expect(report.missingEvidenceAnalysis.coverageAtLeast80Count).toBe(7);
    expect(report.missingEvidenceAnalysis.bestCaseOrdinalMae).toBe(0);
    expect(report.missingEvidenceAnalysis.worstCaseOrdinalMae).toBe(0);

    expect(report.isSyntheticTestRun).toBe(false);
    expect(report.construct).toBe("general_market_level_competition");
    expect(report.isRankingProbabilityPrediction).toBe(false);
    expect(report.humanAgreementProvesEmpiricalRanking).toBe(false);
    expect(report.validForProductionActivation).toBe(false);
    expect(report.engineCState).toEqual(MARKET_LEVEL_KD_ENGINE_C_PIN);
    expect(report.reportSha256).toMatch(/^[0-9a-f]{64}$/u);
    const reportBody = Object.fromEntries(
      Object.entries(report).filter(([key]) => key !== "reportSha256"),
    );
    expect(reportSha256Hash(reportBody)).toBe(report.reportSha256);
    expect(
      evaluateLockedHoldoutPartition(rows, approvedUnlockedLock, {
        bootstrapIterations: 100,
        seed: 20261217,
      }).reportSha256,
    ).toBe(report.reportSha256);
  });

  it("accounts for abstained rows in holdout missing-evidence bounds", () => {
    const rows = holdoutRows();
    const withAbstention = rows.map((row, index) =>
      index === 0
        ? {
            ...row,
            candidateScore: null,
            humanConsensusOrdinal: null,
            pageStructureCoveragePct: 55,
          }
        : row,
    );
    const report = evaluateLockedHoldoutPartition(
      withAbstention,
      approvedUnlockedLock,
      { bootstrapIterations: 10, seed: 99 },
    );
    expect(report.missingEvidenceAnalysis.totalCount).toBe(8);
    expect(report.missingEvidenceAnalysis.scorableCount).toBe(7);
    expect(report.missingEvidenceAnalysis.abstainedCount).toBe(1);
    expect(report.missingEvidenceAnalysis.abstentionRate01).toBe(0.125);
    expect(report.missingEvidenceAnalysis.coverageBelow80Count).toBe(1);
    expect(report.missingEvidenceAnalysis.worstCaseOrdinalMae).toBe(0.5);
    expect(report.missingEvidenceAnalysis.bestCaseOrdinalBrier).toBe(0);
    expect(report.missingEvidenceAnalysis.worstCaseOrdinalBrier).toBe(0.125);
    expect(report.missingEvidenceAnalysis.worstCaseOrdinalMae).toBeGreaterThan(
      report.missingEvidenceAnalysis.bestCaseOrdinalMae,
    );
  });

  it("validates evaluation row and lock state schemas strictly", () => {
    expect(marketEvaluationRowSchema.safeParse(holdoutRows()[0]).success).toBe(
      true,
    );
    expect(
      marketEvaluationRowSchema.safeParse({
        ...holdoutRows()[0],
        candidateScore: 101,
      }).success,
    ).toBe(false);
    expect(
      marketEvaluationRowSchema.safeParse({
        ...holdoutRows()[0],
        unexpected: true,
      }).success,
    ).toBe(false);
    expect(protocolLockStateSchema.safeParse(draftLock).success).toBe(true);
    expect(
      protocolLockStateSchema.safeParse({
        ...draftLock,
        protocolApprovalStatus: "unknown",
      }).success,
    ).toBe(false);
  });
});

describe("temporal stability evaluation", () => {
  it("matches by caseId and computes drift and band flip metrics", () => {
    const t1Rows = [
      makeEvaluationRow(1, {
        caseId: "stable-1",
        partition: "development",
        candidateScore: 10,
        humanConsensusOrdinal: 1,
      }),
      makeEvaluationRow(2, {
        caseId: "stable-2",
        partition: "development",
        candidateScore: 50,
        humanConsensusOrdinal: 3,
      }),
      makeEvaluationRow(3, {
        caseId: "stable-3",
        partition: "development",
        candidateScore: 90,
        humanConsensusOrdinal: 5,
      }),
      makeEvaluationRow(4, {
        caseId: "stable-4",
        partition: "development",
        candidateScore: null,
        humanConsensusOrdinal: null,
      }),
    ];
    const t2Rows = [
      makeEvaluationRow(1, {
        caseId: "stable-1",
        partition: "development",
        candidateScore: 10,
        humanConsensusOrdinal: 1,
      }),
      makeEvaluationRow(2, {
        caseId: "stable-2",
        partition: "development",
        candidateScore: 70,
        humanConsensusOrdinal: 4,
      }),
      makeEvaluationRow(3, {
        caseId: "stable-3",
        partition: "development",
        candidateScore: 90,
        humanConsensusOrdinal: 5,
      }),
      makeEvaluationRow(4, {
        caseId: "stable-4",
        partition: "development",
        candidateScore: null,
        humanConsensusOrdinal: null,
      }),
      makeEvaluationRow(5, {
        caseId: "only-in-t2",
        partition: "development",
        candidateScore: 40,
        humanConsensusOrdinal: 2,
      }),
    ];
    const stability = evaluateTemporalStability(t1Rows, t2Rows);
    expect(stability.t1Count).toBe(4);
    expect(stability.t2Count).toBe(5);
    expect(stability.matchedCount).toBe(4);
    expect(stability.scorableMatchedCount).toBe(3);
    expect(stability.spearmanRho).toBe(1);
    expect(stability.meanAbsDrift).toBe(6.6667);
    expect(stability.maxAbsDrift).toBe(20);
    expect(stability.bandFlipRate01).toBe(0.3333);
  });
});

function reportSha256Hash(value: unknown): string {
  return sha256Canonical(value);
}
