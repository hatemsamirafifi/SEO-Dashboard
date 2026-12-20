import {
  asNumber,
  declaredObservationWaves,
  extractBaseKeywordCount,
  extractTemporalSampleSize,
  findField,
  findNumber,
  OPTION_B_PARTITIONS,
  OPTION_B_TOTAL,
  parsePartitionTargets,
} from "./market-level-kd-study-draft-helpers";
import { isRecordValue } from "./market-level-kd-study-shared";

function parseRequestCounts(record: Record<string, unknown>): number[] {
  const keys = [
    "requests",
    "maxRequests",
    "plannedRequests",
    "estimatedRequests",
    "totalRequests",
    "maxRequestsPlanned",
    "count",
    "queries",
    "calls",
    "budget",
  ];
  const counts: number[] = [];
  for (const key of keys) {
    const value = asNumber(record[key]);
    if (value !== null) counts.push(value);
  }
  return counts;
}

function isExcludedProvider(
  provider: string,
  record: Record<string, unknown>,
  excludedNames: ReadonlySet<string>,
) {
  if (excludedNames.has(provider)) return true;
  if (
    /open.?page.?rank|^opr$|_opr|^opr_|dataforseo|seranking|mangools|google.?ads|keyword.?planner|third.?party|bright.?data|external.?ai/i.test(
      provider,
    )
  ) {
    return true;
  }
  if (
    record.enabled === false ||
    record.included === false ||
    record.excluded === true
  ) {
    return true;
  }
  const status = record.status ?? record.licensingStatus ?? record.mode;
  return (
    typeof status === "string" &&
    /prohibit|block|exclud|disabl|zero/i.test(status)
  );
}

function collectExcludedProviderNames(root: Record<string, unknown>) {
  const names = new Set<string>();
  const raw = findField(root, [
    "excludedProviders",
    "excludedProviderBudgets",
    "providerExclusions",
  ]);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") names.add(item);
      else if (isRecordValue(item)) {
        const name = item.provider ?? item.name ?? item.id;
        if (typeof name === "string") names.add(name);
      }
    }
  } else if (isRecordValue(raw)) {
    for (const key of Object.keys(raw)) names.add(key);
  }
  return names;
}

export function validateExcludedProviderRequests(
  root: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  const excludedNames = collectExcludedProviderNames(root);
  const budgets = findField(root, [
    "providerBudgets",
    "providers",
    "providerRequests",
    "providerLimits",
  ]);
  const entries: Array<[string, unknown]> = [];
  if (Array.isArray(budgets)) {
    for (const item of budgets) {
      if (isRecordValue(item)) {
        const name = item.provider ?? item.name ?? item.id;
        if (typeof name === "string") entries.push([name, item]);
      }
    }
  } else if (isRecordValue(budgets)) {
    for (const [name, value] of Object.entries(budgets)) {
      entries.push([name, value]);
    }
  }
  const excludedRaw = findField(root, [
    "excludedProviders",
    "excludedProviderBudgets",
    "providerExclusions",
  ]);
  if (Array.isArray(excludedRaw)) {
    for (const item of excludedRaw) {
      if (isRecordValue(item)) {
        const name = String(
          item.provider ?? item.name ?? item.id ?? "excluded",
        );
        entries.push([name, item]);
      }
    }
  } else if (isRecordValue(excludedRaw)) {
    for (const [name, value] of Object.entries(excludedRaw)) {
      entries.push([name, value]);
    }
  }
  for (const [provider, value] of entries) {
    if (typeof value === "number") {
      const isExcluded =
        excludedNames.has(provider) ||
        /opr|dataforseo|seranking|mangools/i.test(provider);
      if (isExcluded && value !== 0) {
        errors.push(`excluded provider ${provider} must have 0 requests`);
      }
      continue;
    }
    if (!isRecordValue(value)) continue;
    if (!isExcludedProvider(provider, value, excludedNames)) continue;
    if (parseRequestCounts(value).some((count) => count !== 0)) {
      errors.push(`excluded provider ${provider} must have 0 requests`);
    }
  }
  return errors;
}

export function findFabricatedClaims(root: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const walk = (value: unknown, location: string, depth: number) => {
    if (depth > 4) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) =>
        walk(item, `${location}[${index}]`, depth + 1),
      );
      return;
    }
    if (!isRecordValue(value)) return;
    for (const [key, child] of Object.entries(value)) {
      const childLocation = location ? `${location}.${key}` : key;
      if (/fabricat|invented/i.test(key)) {
        const clean =
          child === false ||
          child === null ||
          child === 0 ||
          child === undefined ||
          (typeof child === "string" &&
            /^(0|false|none|zero|)$/i.test(child.trim())) ||
          (Array.isArray(child) && child.length === 0);
        if (!clean && !isRecordValue(child)) {
          errors.push(
            `fabricated data flag ${childLocation} must be zero/false`,
          );
        }
      }
      walk(child, childLocation, depth + 1);
    }
  };
  walk(root, "", 0);
  return errors;
}

export function validateMultiWaveSerperBudget(
  root: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  const serper = findField(root, ["serper"]);
  if (!isRecordValue(serper)) return errors;
  const observationWaves = declaredObservationWaves(serper);
  if (observationWaves === null || observationWaves <= 1) return errors;
  const declaredRequests = asNumber(
    serper.totalRequests ??
      serper.requests ??
      serper.maxRequestCount ??
      serper.maxRequests,
  );
  if (declaredRequests === null) return errors;
  const temporalSampleSize = extractTemporalSampleSize(root);
  if (temporalSampleSize <= 0) return errors;
  const followUpWaves = observationWaves - 1;
  const minimumBaseRequests =
    extractBaseKeywordCount(root) + temporalSampleSize * followUpWaves;
  if (declaredRequests < minimumBaseRequests) {
    errors.push(
      `declared Serper totalRequests ${declaredRequests} omit one or more follow-up waves: ${observationWaves} observation waves (${followUpWaves} follow-up) at temporal sample ${temporalSampleSize} require at least ${minimumBaseRequests} base Serper requests`,
    );
  }
  return errors;
}

export function validateAcquisitionManifestDraft(raw: unknown) {
  if (!isRecordValue(raw)) {
    throw new Error("acquisition manifest must be an object");
  }
  const root = raw;
  const errors: string[] = [];
  const rawTargets = parsePartitionTargets(root);
  const targets = {
    development: rawTargets.development ?? 0,
    calibration: rawTargets.calibration ?? 0,
    holdout: rawTargets.holdout ?? 0,
  };
  const totalKeywords =
    findNumber(root, [
      "totalKeywords",
      "totalSample",
      "totalSampleSize",
      "sampleSize",
      "n",
    ]) ?? targets.development + targets.calibration + targets.holdout;
  const targetSum = targets.development + targets.calibration + targets.holdout;
  if (
    [targets.development, targets.calibration, targets.holdout].some(
      (value) => !Number.isInteger(value) || value < 0,
    )
  ) {
    errors.push("partitionTargets must be non-negative integers");
  }
  if (targetSum !== totalKeywords) {
    errors.push(
      `partition targets ${targets.development}+${targets.calibration}+${targets.holdout} do not equal totalKeywords ${totalKeywords}`,
    );
  }
  if (
    targets.development !== OPTION_B_PARTITIONS.development ||
    targets.calibration !== OPTION_B_PARTITIONS.calibration ||
    targets.holdout !== OPTION_B_PARTITIONS.holdout ||
    totalKeywords !== OPTION_B_TOTAL
  ) {
    errors.push("partition targets must implement Option B (60/60/240 = 360)");
  }
  const minimumIndependentClusters = findNumber(root, [
    "minimumIndependentClusters",
    "minIndependentClusters",
    "minimumClusterCount",
    "minClusters",
  ]);
  if (minimumIndependentClusters === null || minimumIndependentClusters < 240) {
    errors.push("minimumIndependentClusters must be >= 240");
  }
  const cohort60HoldoutReuseAllowed = findField(root, [
    "cohort60HoldoutReuseAllowed",
    "cohort60HoldoutReusePermitted",
    "allowCohort60HoldoutReuse",
  ]);
  if (cohort60HoldoutReuseAllowed !== false) {
    errors.push("cohort60HoldoutReuseAllowed must be false");
  }
  errors.push(...validateExcludedProviderRequests(root));
  errors.push(...validateMultiWaveSerperBudget(root));
  errors.push(...findFabricatedClaims(root));
  const manifestKindRaw = findField(root, ["manifestKind"]);
  if (
    manifestKindRaw !== undefined &&
    manifestKindRaw !== "market_level_acquisition_manifest_draft"
  ) {
    errors.push("manifestKind must be market_level_acquisition_manifest_draft");
  }
  return {
    valid: errors.length === 0,
    errors,
    manifestKind: "market_level_acquisition_manifest_draft",
    partitionTargets: targets,
    totalKeywords,
    minimumIndependentClusters,
    cohort60HoldoutReuseAllowed,
    excludedProvidersVerifiedZeroRequests: !errors.some((error) =>
      error.includes("excluded provider"),
    ),
    fabricatedSerpOrHumanData: errors.some((error) =>
      error.includes("fabricated"),
    ),
  };
}
