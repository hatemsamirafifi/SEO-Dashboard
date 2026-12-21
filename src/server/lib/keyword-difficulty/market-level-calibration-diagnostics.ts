/**
 * Shared schemas and offline metric diagnostics for Market-Level KD calibration
 * and locked holdout evaluation. No live calls, no fabricated outcomes.
 */
import { z } from "zod";
import { round4 } from "./phase-5b-math";
import {
  computeKendallTauB,
  computeSpearmanRho,
  computeWeightedCohensKappa,
} from "./phase-5c-human-review";
import {
  createMulberry32Seeder,
  type MarketDatasetPartition,
} from "./market-level-dataset-tooling";

export class HoldoutContaminationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HoldoutContaminationError";
  }
}

export const marketEvaluationRowSchema = z.strictObject({
  caseId: z.string().trim().min(1),
  clusterGroupId: z.string().trim().min(1),
  partition: z.enum(["development", "calibration", "holdout"]),
  countryCode: z.enum(["EG", "SA"]),
  languageCode: z.enum(["ar", "en"]),
  industry: z.string().trim().min(1),
  declaredIntent: z.enum(["informational", "commercial", "transactional"]),
  candidateScore: z.number().min(0).max(100).nullable(),
  titleBaselineScore: z.number().min(0).max(100).nullable(),
  domainDiversityBaselineScore: z.number().min(0).max(100).nullable(),
  humanConsensusOrdinal: z.number().int().min(1).max(5).nullable(),
  pageStructureCoveragePct: z.number().min(0).max(100),
  dataOrigin: z.enum(["genuine_study", "synthetic_test_fixture"]),
});

export type MarketEvaluationRow = z.output<typeof marketEvaluationRowSchema>;

export const protocolLockStateSchema = z.strictObject({
  protocolApprovalStatus: z.enum(["draft_unapproved", "approved_and_frozen"]),
  frozenProtocolSha256: z.string().nullable(),
  holdoutUnlockedForFinalEval: z.boolean(),
});

export type MarketProtocolLockState = z.output<typeof protocolLockStateSchema>;

export type ScorableRow = MarketEvaluationRow & {
  candidateScore: number;
  humanConsensusOrdinal: number;
};

export function isScorable(row: MarketEvaluationRow): row is ScorableRow {
  return row.candidateScore !== null && row.humanConsensusOrdinal !== null;
}

export function parseRows(
  rows: readonly MarketEvaluationRow[],
): MarketEvaluationRow[] {
  return rows.map((row) => marketEvaluationRowSchema.parse(row));
}

export function assertPartition(
  rows: readonly MarketEvaluationRow[],
  expected: MarketDatasetPartition,
): void {
  const offending = rows.filter((row) => row.partition !== expected);
  if (offending.length > 0) {
    throw new HoldoutContaminationError(
      `${expected} investigation received ${offending.length} ${offending[0]?.partition ?? "other"} row(s): ${offending
        .map((row) => row.caseId)
        .join(",")}`,
    );
  }
}

export function scoreToBand(score: number): number {
  return Math.min(5, Math.max(1, Math.floor(score / 20) + 1));
}

type OrdinalPair = { predicted: number; human: number };

export function scoredPairs(
  rows: readonly MarketEvaluationRow[],
): OrdinalPair[] {
  return rows.filter(isScorable).map((row) => ({
    predicted: scoreToBand(row.candidateScore),
    human: row.humanConsensusOrdinal,
  }));
}

export function computeOrdinalCalibrationMetrics(
  rows: readonly MarketEvaluationRow[],
) {
  const pairs = scoredPairs(rows);
  const count = pairs.length;
  let absoluteError = 0;
  let squaredError = 0;
  let exact = 0;
  let withinOne = 0;
  for (const pair of pairs) {
    const difference = Math.abs(pair.predicted - pair.human);
    absoluteError += difference;
    squaredError += (difference / 4) ** 2;
    if (difference === 0) exact += 1;
    if (difference <= 1) withinOne += 1;
  }
  let expectedCalibrationError = 0;
  for (let band = 1; band <= 5; band += 1) {
    const bandPairs = pairs.filter((pair) => pair.predicted === band);
    if (bandPairs.length === 0) continue;
    const meanHuman =
      bandPairs.reduce((sum, pair) => sum + pair.human, 0) / bandPairs.length;
    expectedCalibrationError +=
      (bandPairs.length / Math.max(1, count)) *
      (Math.abs(meanHuman - band) / 4);
  }
  const predicted = pairs.map((pair) => pair.predicted);
  const human = pairs.map((pair) => pair.human);
  const abstainedCount = rows.filter(
    (row) => row.candidateScore === null,
  ).length;
  return {
    totalCount: rows.length,
    scorableCount: count,
    abstainedCount,
    abstentionRate01:
      rows.length > 0 ? round4(abstainedCount / rows.length) : 0,
    ordinalMae: count > 0 ? round4(absoluteError / count) : 0,
    ordinalBrier: count > 0 ? round4(squaredError / count) : 0,
    expectedCalibrationError: round4(expectedCalibrationError),
    exactBandAccuracy: count > 0 ? round4(exact / count) : 0,
    within1BandAccuracy: count > 0 ? round4(withinOne / count) : 0,
    weightedCohensKappa:
      count > 0 ? computeWeightedCohensKappa(predicted, human, 5) : 0,
  };
}

export function clusterBootstrapCi(
  rows: readonly ScorableRow[],
  iterations: number,
  seed: number,
): { low: number; high: number } {
  const grouped = new Map<string, ScorableRow[]>();
  for (const row of rows) {
    const bucket = grouped.get(row.clusterGroupId) ?? [];
    bucket.push(row);
    grouped.set(row.clusterGroupId, bucket);
  }
  const groups = [...grouped.values()].toSorted((a, b) =>
    (a[0]?.clusterGroupId ?? "").localeCompare(b[0]?.clusterGroupId ?? ""),
  );
  const pointEstimate = computeSpearmanRho(
    rows.map((row) => row.candidateScore),
    rows.map((row) => row.humanConsensusOrdinal),
  );
  if (groups.length < 2 || iterations <= 0) {
    return { low: pointEstimate, high: pointEstimate };
  }
  const random = createMulberry32Seeder(seed);
  const estimates: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const sample: ScorableRow[] = [];
    for (let draw = 0; draw < groups.length; draw += 1) {
      const index = Math.floor(random() * groups.length);
      sample.push(...(groups[index] ?? []));
    }
    estimates.push(
      computeSpearmanRho(
        sample.map((row) => row.candidateScore),
        sample.map((row) => row.humanConsensusOrdinal),
      ),
    );
  }
  const sorted = estimates.toSorted((a, b) => a - b);
  return {
    low: round4(sorted[Math.floor(sorted.length * 0.025)] ?? pointEstimate),
    high: round4(
      sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.975))] ??
        pointEstimate,
    ),
  };
}

export function pairwiseOrderingAccuracy(rows: readonly ScorableRow[]): number {
  let comparable = 0;
  let correct = 0;
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      const humanDifference =
        rows[i].humanConsensusOrdinal - rows[j].humanConsensusOrdinal;
      if (humanDifference === 0) continue;
      comparable += 1;
      if (
        (rows[i].candidateScore - rows[j].candidateScore) * humanDifference >
        0
      ) {
        correct += 1;
      }
    }
  }
  return comparable > 0 ? round4(correct / comparable) : 0;
}

export function baselineSpearman(
  rows: readonly MarketEvaluationRow[],
  baseline: "titleBaselineScore" | "domainDiversityBaselineScore",
): number {
  const pairs = rows.flatMap((row) => {
    const value = row[baseline];
    if (!isScorable(row) || value === null) return [];
    return [[value, row.humanConsensusOrdinal] as const];
  });
  return computeSpearmanRho(
    pairs.map((pair) => pair[0]),
    pairs.map((pair) => pair[1]),
  );
}

export function subgroupDiagnostics(rows: readonly MarketEvaluationRow[]) {
  const scorable = rows.filter(isScorable);
  return {
    subgroupDiagnosticOnly: true as const,
    n: scorable.length,
    totalCount: rows.length,
    spearmanRho: computeSpearmanRho(
      scorable.map((row) => row.candidateScore),
      scorable.map((row) => row.humanConsensusOrdinal),
    ),
    kendallTauB: computeKendallTauB(
      scorable.map((row) => row.candidateScore),
      scorable.map((row) => row.humanConsensusOrdinal),
    ),
    ciWidthNote: `Subgroup diagnostic only (n=${scorable.length}); bootstrap CI width is expected to be wide and is not confirmatory.`,
  };
}

export function missingEvidenceAnalysis(rows: readonly MarketEvaluationRow[]) {
  const pairs = scoredPairs(rows);
  const totalCount = rows.length;
  const scorableCount = pairs.length;
  const abstainedCount = rows.filter(
    (row) => row.candidateScore === null,
  ).length;
  const missingCount = totalCount - scorableCount;
  let absoluteError = 0;
  let squaredError = 0;
  for (const pair of pairs) {
    const difference = Math.abs(pair.predicted - pair.human);
    absoluteError += difference;
    squaredError += (difference / 4) ** 2;
  }
  return {
    totalCount,
    scorableCount,
    abstainedCount,
    abstentionRate01: totalCount > 0 ? round4(abstainedCount / totalCount) : 0,
    coverageBelow80Count: rows.filter(
      (row) => row.pageStructureCoveragePct < 80,
    ).length,
    coverageAtLeast80Count: rows.filter(
      (row) => row.pageStructureCoveragePct >= 80,
    ).length,
    bestCaseOrdinalMae: totalCount > 0 ? round4(absoluteError / totalCount) : 0,
    worstCaseOrdinalMae:
      totalCount > 0
        ? round4((absoluteError + 4 * missingCount) / totalCount)
        : 0,
    bestCaseOrdinalBrier:
      totalCount > 0 ? round4(squaredError / totalCount) : 0,
    worstCaseOrdinalBrier:
      totalCount > 0 ? round4((squaredError + missingCount) / totalCount) : 0,
  };
}

export function validateOriginsAndLock(
  rows: readonly MarketEvaluationRow[],
  lockState: MarketProtocolLockState,
  syntheticDryRunOnly: boolean,
  mode: "calibration" | "holdout",
): { allSynthetic: boolean; lockApproved: boolean } {
  const origins = new Set(rows.map((row) => row.dataOrigin));
  if (origins.size > 1) {
    throw new HoldoutContaminationError("mixed dataOrigin rows are forbidden");
  }
  const allSynthetic = origins.has("synthetic_test_fixture");
  if (syntheticDryRunOnly && !allSynthetic) {
    throw new HoldoutContaminationError(
      "syntheticDryRunOnly requires synthetic_test_fixture rows only",
    );
  }
  if (!syntheticDryRunOnly && allSynthetic) {
    throw new HoldoutContaminationError(
      "synthetic_test_fixture rows require tagged syntheticDryRunOnly",
    );
  }
  const lockApproved =
    lockState.protocolApprovalStatus === "approved_and_frozen" &&
    Boolean(lockState.frozenProtocolSha256);
  if (!syntheticDryRunOnly && !lockApproved) {
    throw new HoldoutContaminationError(
      `${mode} requires an approved_and_frozen protocol with a frozen SHA-256`,
    );
  }
  return { allSynthetic, lockApproved };
}
