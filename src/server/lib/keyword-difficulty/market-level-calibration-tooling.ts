/**
 * Offline calibration & locked holdout evaluation for Market-Level KD.
 * Development is read-only; calibration/holdout require an approved frozen
 * protocol (or tagged synthetic_test_fixture dry runs). Engine C stays pinned
 * inactive_blocked. No live calls, no fabricated outcomes.
 */
import { round4 } from "./phase-5b-math";
import {
  computeKendallTauB,
  computeSpearmanRho,
} from "./phase-5c-human-review";
import { MARKET_LEVEL_KD_ENGINE_C_PIN } from "./market-level-kd-contract";
import { sha256Canonical } from "./market-level-dataset-tooling";
import {
  HoldoutContaminationError,
  assertPartition,
  baselineSpearman,
  clusterBootstrapCi,
  computeOrdinalCalibrationMetrics,
  isScorable,
  missingEvidenceAnalysis,
  pairwiseOrderingAccuracy,
  parseRows,
  protocolLockStateSchema,
  scoreToBand,
  subgroupDiagnostics,
  validateOriginsAndLock,
  type MarketEvaluationRow,
  type MarketProtocolLockState,
} from "./market-level-calibration-diagnostics";

export * from "./market-level-calibration-diagnostics";

export function runDevelopmentInvestigation(
  rows: readonly MarketEvaluationRow[],
) {
  const parsed = parseRows(rows);
  assertPartition(parsed, "development");
  const scorable = parsed.filter(isScorable);
  return {
    partition: "development" as const,
    rowCount: parsed.length,
    clusterCount: new Set(parsed.map((row) => row.clusterGroupId)).size,
    scorableCount: scorable.length,
    abstainedCount: parsed.filter((row) => row.candidateScore === null).length,
    spearmanRho: computeSpearmanRho(
      scorable.map((row) => row.candidateScore),
      scorable.map((row) => row.humanConsensusOrdinal),
    ),
    kendallTauB: computeKendallTauB(
      scorable.map((row) => row.candidateScore),
      scorable.map((row) => row.humanConsensusOrdinal),
    ),
    titleBaselineSpearman: baselineSpearman(parsed, "titleBaselineScore"),
    domainDiversityBaselineSpearman: baselineSpearman(
      parsed,
      "domainDiversityBaselineScore",
    ),
    meanPageStructureCoveragePct:
      parsed.length > 0
        ? round4(
            parsed.reduce((sum, row) => sum + row.pageStructureCoveragePct, 0) /
              parsed.length,
          )
        : 0,
    readOnly: true as const,
    weightsMutated: false as const,
    productionThresholdsSelected: false as const,
    engineCState: MARKET_LEVEL_KD_ENGINE_C_PIN,
  };
}

export function runCalibrationDiagnostics(
  rows: readonly MarketEvaluationRow[],
  lockState: MarketProtocolLockState,
  options?: { syntheticDryRunOnly?: boolean; seed?: number },
) {
  const parsed = parseRows(rows);
  assertPartition(parsed, "calibration");
  const lock = protocolLockStateSchema.parse(lockState);
  const dryRun = options?.syntheticDryRunOnly === true;
  const { allSynthetic, lockApproved } = validateOriginsAndLock(
    parsed,
    lock,
    dryRun,
    "calibration",
  );
  const metrics = computeOrdinalCalibrationMetrics(parsed);
  return {
    partition: "calibration" as const,
    ...metrics,
    calibrationMetrics: metrics,
    isSyntheticTestRun: allSynthetic,
    validForProductionCalibration: lockApproved && !allSynthetic,
    protocolApprovalStatus: lock.protocolApprovalStatus,
    frozenProtocolSha256: lock.frozenProtocolSha256,
    weightsFitted: false as const,
    productionThresholdsSelected: false as const,
    construct: "general_market_level_competition" as const,
    isRankingProbabilityPrediction: false as const,
    humanAgreementProvesEmpiricalRanking: false as const,
    engineCState: MARKET_LEVEL_KD_ENGINE_C_PIN,
  };
}

export function evaluateLockedHoldoutPartition(
  rows: readonly MarketEvaluationRow[],
  lockState: MarketProtocolLockState,
  options?: {
    bootstrapIterations?: number;
    seed?: number;
    syntheticDryRunOnly?: boolean;
  },
) {
  const parsed = parseRows(rows);
  assertPartition(parsed, "holdout");
  const lock = protocolLockStateSchema.parse(lockState);
  const dryRun = options?.syntheticDryRunOnly === true;
  const { allSynthetic } = validateOriginsAndLock(
    parsed,
    lock,
    dryRun,
    "holdout",
  );
  const approvedUnlocked =
    lock.protocolApprovalStatus === "approved_and_frozen" &&
    lock.holdoutUnlockedForFinalEval &&
    Boolean(lock.frozenProtocolSha256);
  if (!dryRun && !approvedUnlocked) {
    throw new HoldoutContaminationError(
      "holdout is locked until protocolApprovalStatus is approved_and_frozen, a frozen SHA-256 exists, and holdoutUnlockedForFinalEval is true",
    );
  }
  const scorable = parsed.filter(isScorable);
  const calibrationMetrics = computeOrdinalCalibrationMetrics(parsed);
  const spearmanRho = computeSpearmanRho(
    scorable.map((row) => row.candidateScore),
    scorable.map((row) => row.humanConsensusOrdinal),
  );
  const titleBaselineSpearman = baselineSpearman(parsed, "titleBaselineScore");
  const domainDiversityBaselineSpearman = baselineSpearman(
    parsed,
    "domainDiversityBaselineScore",
  );
  const subgroup = (subset: readonly MarketEvaluationRow[]) =>
    subgroupDiagnostics(subset);
  const reportBase = {
    partition: "holdout" as const,
    rankMetrics: {
      scorableCount: scorable.length,
      spearmanRho,
      kendallTauB: computeKendallTauB(
        scorable.map((row) => row.candidateScore),
        scorable.map((row) => row.humanConsensusOrdinal),
      ),
      pairwiseOrderingAccuracy: pairwiseOrderingAccuracy(scorable),
      clusterAwareBootstrapCi95: clusterBootstrapCi(
        scorable,
        options?.bootstrapIterations ?? 200,
        options?.seed ?? 20261217,
      ),
      titleBaselineSpearman,
      domainDiversityBaselineSpearman,
      exceedsBothBaselines:
        spearmanRho > titleBaselineSpearman &&
        spearmanRho > domainDiversityBaselineSpearman,
    },
    calibrationMetrics,
    subgroups: {
      market: {
        EG: subgroup(parsed.filter((row) => row.countryCode === "EG")),
        SA: subgroup(parsed.filter((row) => row.countryCode === "SA")),
      },
      language: {
        ar: subgroup(parsed.filter((row) => row.languageCode === "ar")),
        en: subgroup(parsed.filter((row) => row.languageCode === "en")),
      },
      marketLanguage: {
        EG_ar: subgroup(
          parsed.filter(
            (row) => row.countryCode === "EG" && row.languageCode === "ar",
          ),
        ),
        EG_en: subgroup(
          parsed.filter(
            (row) => row.countryCode === "EG" && row.languageCode === "en",
          ),
        ),
        SA_ar: subgroup(
          parsed.filter(
            (row) => row.countryCode === "SA" && row.languageCode === "ar",
          ),
        ),
        SA_en: subgroup(
          parsed.filter(
            (row) => row.countryCode === "SA" && row.languageCode === "en",
          ),
        ),
      },
    },
    missingEvidenceAnalysis: missingEvidenceAnalysis(parsed),
    isSyntheticTestRun: allSynthetic,
    construct: "general_market_level_competition" as const,
    isRankingProbabilityPrediction: false as const,
    humanAgreementProvesEmpiricalRanking: false as const,
    engineCState: MARKET_LEVEL_KD_ENGINE_C_PIN,
    validForProductionActivation: false as const,
  };
  return { ...reportBase, reportSha256: sha256Canonical(reportBase) };
}

export function evaluateTemporalStability(
  t1Rows: readonly MarketEvaluationRow[],
  t2Rows: readonly MarketEvaluationRow[],
) {
  const t1 = parseRows(t1Rows);
  const t2 = parseRows(t2Rows);
  const t2ByCase = new Map(t2.map((row) => [row.caseId, row]));
  const matched = t1.filter((row) => t2ByCase.has(row.caseId));
  const pairs = matched.flatMap((first) => {
    const second = t2ByCase.get(first.caseId);
    if (
      !second ||
      first.candidateScore === null ||
      second.candidateScore === null
    ) {
      return [];
    }
    return [[first.candidateScore, second.candidateScore] as const];
  });
  const drifts = pairs.map((pair) => Math.abs(pair[0] - pair[1]));
  const bandFlips = pairs.filter(
    (pair) => scoreToBand(pair[0]) !== scoreToBand(pair[1]),
  ).length;
  return {
    t1Count: t1.length,
    t2Count: t2.length,
    matchedCount: matched.length,
    scorableMatchedCount: pairs.length,
    spearmanRho: computeSpearmanRho(
      pairs.map((pair) => pair[0]),
      pairs.map((pair) => pair[1]),
    ),
    meanAbsDrift:
      drifts.length > 0
        ? round4(drifts.reduce((sum, value) => sum + value, 0) / drifts.length)
        : 0,
    maxAbsDrift: drifts.length > 0 ? round4(Math.max(...drifts)) : 0,
    bandFlipRate01: pairs.length > 0 ? round4(bandFlips / pairs.length) : 0,
  };
}
