/**
 * Native KD Complete — out-of-sample 60-keyword independent validation cohort.
 *
 * 30 Egypt (`2818`) + 30 Saudi (`2682`), Arabic-primary with English, mixed,
 * transliterated, negated and brand queries, seven niches, three competition
 * strata, three tail tiers, three declared intents, and three equal 20-keyword
 * splits. `clusterGroupId` keeps overlapping SERPs inside one split.
 *
 * The cohort is data only: no labels, no scores, and no human judgement are
 * invented here. `evaluateFiveWayCohortComparison` accepts externally produced
 * blinded human observations and never fabricates a missing one.
 */
import { COHORT_PART_1 } from "./native-kd-validation-cohort-part1";
import { COHORT_PART_2 } from "./native-kd-validation-cohort-part2";
import { COHORT_PART_3 } from "./native-kd-validation-cohort-part3";
import {
  NATIVE_KD_VALIDATION_STATUS_LADDER,
  type NativeKdQueryShape,
  type NativeKdValidationCohortRow,
  type NativeKdValidationNiche,
  type NativeKdValidationSplit,
  type NativeKdValidationStatus,
} from "./native-kd-validation-cohort-types";
import {
  normalizeNativeKdText,
  tokenizeNativeKdQuery,
} from "./native-kd-v2-arabic";
import { round4 } from "./phase-5b-math";
import {
  computeKendallTauB,
  computeKrippendorffAlphaOrdinal,
  computeSpearmanRho,
  computeWeightedCohensKappa,
  evaluateValidationCriteria,
  PHASE_5C_PREREGISTERED_THRESHOLDS,
  type ValidationSampleObservation,
} from "./phase-5c-human-review";
import type { StageAManifestRow } from "./stage-a-native-kd-manifest";

export {
  NATIVE_KD_VALIDATION_STATUS_LADDER,
  type NativeKdQueryShape,
  type NativeKdValidationCohortRow,
  type NativeKdValidationNiche,
  type NativeKdValidationSplit,
  type NativeKdValidationStatus,
};

/** `val-01`..`val-60`: 20 development, 20 calibration, 20 final evaluation. */
export const NATIVE_KD_VALIDATION_COHORT_60: readonly NativeKdValidationCohortRow[] =
  [...COHORT_PART_1, ...COHORT_PART_2, ...COHORT_PART_3];

function tokenJaccard(a: readonly string[], b: readonly string[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  const intersection = [...setA].filter((token) => setB.has(token)).length;
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 1;
}

/**
 * Proves the validation cohort is out-of-sample: throws on an exact normalized
 * duplicate or on token Jaccard >= 0.85 against any Stage A manifest keyword.
 */
export function assertZeroStageAOverlap(
  cohort: readonly NativeKdValidationCohortRow[],
  stageAManifest: readonly StageAManifestRow[],
) {
  const stageARows = stageAManifest.map((row) => ({
    id: row.id,
    normalized: normalizeNativeKdText(row.keyword),
    tokens: tokenizeNativeKdQuery(row.keyword),
  }));
  let maxTokenJaccard = 0;
  for (const row of cohort) {
    const normalized = normalizeNativeKdText(row.keyword);
    const tokens = tokenizeNativeKdQuery(row.keyword);
    for (const stageA of stageARows) {
      if (normalized === stageA.normalized) {
        throw new Error(
          `Cohort row ${row.id} exactly duplicates Stage A row ${stageA.id}: "${row.keyword}"`,
        );
      }
      const jaccard = tokenJaccard(tokens, stageA.tokens);
      maxTokenJaccard = Math.max(maxTokenJaccard, jaccard);
      if (jaccard >= 0.85) {
        throw new Error(
          `Cohort row ${row.id} overlaps Stage A row ${stageA.id} at token Jaccard ${jaccard.toFixed(3)} (>= 0.85)`,
        );
      }
    }
  }
  return {
    ok: true as const,
    checkedRows: cohort.length,
    stageARows: stageAManifest.length,
    exactMatchCount: 0 as const,
    maxTokenJaccard: round4(maxTokenJaccard),
    threshold: 0.85 as const,
  };
}

const SPLIT_ORDER: readonly NativeKdValidationSplit[] = [
  "development",
  "calibration",
  "final_evaluation",
];

function trackFor(
  label: string,
  split: NativeKdValidationSplit | "pooled",
  observations: readonly ValidationSampleObservation[],
) {
  return {
    label,
    split,
    sampleCount: observations.length,
    metrics:
      observations.length > 0 ? evaluateValidationCriteria(observations) : null,
  };
}

/**
 * Five-way cohort comparison over externally supplied blinded human labels:
 * development, calibration, out-of-sample final evaluation, pooled, and the
 * pooled-versus-simple-baselines track. Missing labels are reported as pending,
 * never synthesized.
 */
export function evaluateFiveWayCohortComparison(input: {
  cohort: readonly NativeKdValidationCohortRow[];
  observations: readonly ValidationSampleObservation[];
}) {
  const splitByCluster = new Map(
    input.cohort.map((row) => [row.clusterGroupId, row.split]),
  );
  const buckets: Record<
    NativeKdValidationSplit,
    ValidationSampleObservation[]
  > = {
    development: [],
    calibration: [],
    final_evaluation: [],
  };
  let unclassified = 0;
  for (const observation of input.observations) {
    const split = splitByCluster.get(observation.clusterGroup);
    if (!split) {
      unclassified += 1;
      continue;
    }
    buckets[split].push(observation);
  }
  const pooled = input.observations;
  const pooledMetrics =
    pooled.length > 0 ? evaluateValidationCriteria(pooled) : null;
  const rater1 = pooled.map((observation) => observation.rater1Ordinal);
  const rater2 = pooled.map((observation) => observation.rater2Ordinal);
  const interRater =
    pooled.length >= 2
      ? {
          weightedCohensKappa: computeWeightedCohensKappa(rater1, rater2),
          krippendorffAlphaOrdinal: computeKrippendorffAlphaOrdinal(
            rater1,
            rater2,
          ),
          spearmanRhoBetweenRaters: computeSpearmanRho(rater1, rater2),
          kendallTauBBetweenRaters: computeKendallTauB(rater1, rater2),
        }
      : null;

  const meetsHumanAgreement =
    interRater !== null &&
    interRater.weightedCohensKappa >=
      PHASE_5C_PREREGISTERED_THRESHOLDS.minWeightedCohensKappaInterRater &&
    interRater.krippendorffAlphaOrdinal >=
      PHASE_5C_PREREGISTERED_THRESHOLDS.minKrippendorffAlphaOrdinal;
  const meetsCandidateCorrelation =
    pooledMetrics !== null &&
    pooledMetrics.spearmanRho >=
      PHASE_5C_PREREGISTERED_THRESHOLDS.minSpearmanRhoVsHuman &&
    pooledMetrics.kendallTauB >=
      PHASE_5C_PREREGISTERED_THRESHOLDS.minKendallTauBVsHuman;

  const status: NativeKdValidationStatus =
    pooled.length === 0 || interRater === null
      ? "validation_pending_human_review"
      : meetsHumanAgreement && meetsCandidateCorrelation
        ? "validation_pending_longitudinal"
        : "validation_pending_independent_cohort";

  return {
    cohortSize: input.cohort.length,
    humanLabelsPresent: pooled.length > 0,
    humanLabelSource: "external_independent_blinded_human_review_only" as const,
    aiGeneratedLabelsAccepted: false as const,
    labelsSuppliedCount: pooled.length,
    unclassifiedObservationCount: unclassified,
    status,
    statusLadder: NATIVE_KD_VALIDATION_STATUS_LADDER,
    validToClaimProductionAccuracy: false as const,
    engineCState: {
      status: "inactive_blocked" as const,
      activationAllowed: false as const,
      numericKd: null,
    },
    interRaterAgreement: interRater,
    fiveWayComparison: [
      trackFor("serpV2_development", "development", buckets.development),
      trackFor("serpV2_calibration", "calibration", buckets.calibration),
      trackFor(
        "serpV2_final_evaluation_out_of_sample",
        "final_evaluation",
        buckets.final_evaluation,
      ),
      trackFor("serpV2_pooled", "pooled", pooled),
      {
        label: "serpV2_pooled_vs_simple_baselines",
        split: "pooled" as const,
        sampleCount: pooled.length,
        metrics: pooledMetrics,
        exceedsBothSimpleBaselines:
          pooledMetrics?.baselines.exceedsBothBaselines ?? null,
      },
    ],
    splitCoverage: SPLIT_ORDER.map((split) => ({
      split,
      observed: buckets[split].length,
    })),
  };
}
