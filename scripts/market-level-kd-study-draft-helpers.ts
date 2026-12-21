import { isRecordValue } from "./market-level-kd-study-shared";

export const OPTION_B_PARTITIONS = {
  development: 60,
  calibration: 60,
  holdout: 240,
} as const;
export const OPTION_B_TOTAL = 360;

const CONTAINER_KEYS = [
  "protocol",
  "study",
  "metadata",
  "studyDesign",
  "sampleDesign",
  "design",
  "manifest",
  "lockState",
  "clustering",
  "cohort60Controls",
  "acquisitionBudget",
  "providerBudgets",
  "evaluationPlan",
  "reviewProtocol",
] as const;

function containersOf(root: Record<string, unknown>) {
  const list = [root];
  for (const key of CONTAINER_KEYS) {
    const value = root[key];
    if (isRecordValue(value)) list.push(value);
  }
  return list;
}

export function findField(
  root: Record<string, unknown>,
  keys: readonly string[],
): unknown {
  const list = containersOf(root);
  for (const key of keys) {
    for (const container of list) {
      const value = container[key];
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

export function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (!isRecordValue(value)) return null;
  for (const key of ["target", "count", "value", "size", "n"]) {
    const nested = value[key];
    if (typeof nested === "number" && Number.isFinite(nested)) return nested;
  }
  return null;
}

export function findNumber(
  root: Record<string, unknown>,
  keys: readonly string[],
): number | null {
  return asNumber(findField(root, keys));
}

export function findString(
  root: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  const value = findField(root, keys);
  if (typeof value === "string") return value.trim();
  if (isRecordValue(value) && typeof value.id === "string") {
    return value.id.trim();
  }
  return null;
}

export function parsePartitionTargets(root: Record<string, unknown>) {
  const raw = findField(root, [
    "partitionTargets",
    "partitions",
    "partitionCaseCounts",
    "partitionCounts",
  ]);
  const source = isRecordValue(raw) ? raw : root;
  return {
    development: asNumber(
      source.development ??
        source.dev ??
        source.developmentCount ??
        root.developmentCount,
    ),
    calibration: asNumber(
      source.calibration ??
        source.cal ??
        source.calibrationCount ??
        root.calibrationCount,
    ),
    holdout: asNumber(
      source.holdout ?? source.holdoutCount ?? root.holdoutCount,
    ),
  };
}

export function isPartitionCountsObject(value: unknown): boolean {
  return isRecordValue(value);
}

export function extractBaseKeywordCount(root: Record<string, unknown>): number {
  const direct = findNumber(root, [
    "totalKeywords",
    "totalSampleSize",
    "totalSample",
    "sampleSize",
    "totalCaseCount",
    "n",
  ]);
  if (direct !== null) return direct;
  const targets = parsePartitionTargets(root);
  if (
    targets.development !== null &&
    targets.calibration !== null &&
    targets.holdout !== null
  ) {
    return targets.development + targets.calibration + targets.holdout;
  }
  return 0;
}

export function declaredObservationWaves(
  record: Record<string, unknown>,
): number | null {
  const wavesField = record.temporalWaves ?? record.observationWaves;
  if (Array.isArray(wavesField) && wavesField.length >= 1) {
    return wavesField.length;
  }
  const waveCount = asNumber(wavesField);
  if (waveCount !== null && waveCount >= 1) return waveCount;
  const followUpWaves = asNumber(
    record.followUpWaves ??
      record.temporalFollowUpWaves ??
      record.reSnapshotWaves,
  );
  if (followUpWaves !== null && followUpWaves >= 0) return followUpWaves + 1;
  return null;
}

export function extractTemporalFollowUpWaves(
  root: Record<string, unknown>,
): number {
  const explicit = findNumber(root, [
    "temporalFollowUpWaves",
    "followUpWaves",
    "reSnapshotWaves",
  ]);
  if (explicit !== null && explicit >= 0) return Math.floor(explicit);
  const waves = findField(root, ["temporalWaves", "observationWaves"]);
  if (Array.isArray(waves) && waves.length >= 1) {
    return Math.max(0, waves.length - 1);
  }
  return 2;
}

export function extractTemporalSampleSize(
  root: Record<string, unknown>,
): number {
  const found = findNumber(root, [
    "temporalSampleSize",
    "temporalSample",
    "temporalStabilitySampleSize",
    "temporalReSnapshotCount",
    "temporalStabilityKeywords",
  ]);
  return found ?? Math.ceil(extractBaseKeywordCount(root) * 0.25);
}
