import {
  detectMarketDatasetLeakage,
  normalizeAndDeduplicateMarketCandidates,
  verifyMarketDatasetManifest,
  type MarketDatasetPartition,
  type PartitionedMarketStudyCase,
} from "../src/server/lib/keyword-difficulty/market-level-dataset-tooling";
import { isRecordValue } from "./market-level-kd-study-shared";

function pickUnion<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === "string" && allowed.includes(value as T)
    ? (value as T)
    : fallback;
}

export function parsePartitionedCases(
  rawCases: readonly unknown[],
): PartitionedMarketStudyCase[] {
  return rawCases.map((raw, index) => {
    if (!isRecordValue(raw)) {
      throw new Error(`compiled case[${index}] must be an object`);
    }
    const candidateId = raw.candidateId ?? raw.caseId ?? `case-${index + 1}`;
    const keyword = raw.keyword;
    if (typeof candidateId !== "string" || typeof keyword !== "string") {
      throw new Error(
        `compiled case[${index}] requires candidateId and keyword`,
      );
    }
    const serpTopDomains = Array.isArray(raw.serpTopDomains)
      ? raw.serpTopDomains.filter(
          (domain): domain is string => typeof domain === "string",
        )
      : [];
    return {
      ...raw,
      candidateId,
      keyword,
      countryCode: pickUnion(raw.countryCode, ["EG", "SA"], "EG"),
      locationCode: raw.locationCode === 2682 ? 2682 : 2818,
      languageCode: pickUnion(raw.languageCode, ["ar", "en"], "en"),
      searchEngine: "google",
      device: pickUnion(
        raw.device,
        ["desktop", "mobile", "unspecified"],
        "unspecified",
      ),
      industry:
        typeof raw.industry === "string" && raw.industry.trim().length > 0
          ? raw.industry
          : "unspecified",
      declaredIntent: pickUnion(
        raw.declaredIntent,
        ["informational", "commercial", "transactional"],
        "informational",
      ),
      competitionStratum: pickUnion(
        raw.competitionStratum,
        ["weak", "moderate", "strong"],
        "moderate",
      ),
      tailTier: pickUnion(
        raw.tailTier,
        ["head", "mid_tail", "long_tail"],
        "mid_tail",
      ),
      queryShape: pickUnion(
        raw.queryShape,
        [
          "arabic_primary",
          "english",
          "mixed_transliterated",
          "negated",
          "brand",
        ],
        "english",
      ),
      dataOrigin: pickUnion(
        raw.dataOrigin,
        ["genuine_candidate", "synthetic_test_fixture"],
        "genuine_candidate",
      ),
      normalizedKeyword:
        typeof raw.normalizedKeyword === "string"
          ? raw.normalizedKeyword
          : keyword.trim().toLowerCase(),
      clusterGroupId:
        typeof raw.clusterGroupId === "string"
          ? raw.clusterGroupId
          : `cluster-${String(index + 1).padStart(4, "0")}`,
      serpTopDomains,
      partition: pickUnion<MarketDatasetPartition>(
        raw.partition,
        ["development", "calibration", "holdout"],
        "development",
      ),
    };
  });
}

export function validateCompiledDataset(
  manifestRaw: unknown,
  casesRaw: readonly unknown[],
  candidatesRaw: readonly unknown[] | null,
) {
  const typedCases = parsePartitionedCases(casesRaw);
  const leakage = detectMarketDatasetLeakage(typedCases);
  let manifestVerification: { valid: boolean; mismatches: string[] };
  try {
    if (!isRecordValue(manifestRaw)) {
      throw new Error("manifest must be an object");
    }
    manifestVerification = verifyMarketDatasetManifest(
      manifestRaw as Parameters<typeof verifyMarketDatasetManifest>[0],
      typedCases,
    );
  } catch (error) {
    manifestVerification = {
      valid: false,
      mismatches: [
        `manifest verification failed: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  const projection = (candidatesRaw ?? casesRaw).map((raw, index) => {
    const item = isRecordValue(raw) ? raw : {};
    return {
      candidateId: item.candidateId ?? `case-${index + 1}`,
      keyword: item.keyword,
      countryCode: item.countryCode,
      locationCode: item.locationCode,
      languageCode: item.languageCode,
      searchEngine: item.searchEngine ?? "google",
      device: item.device ?? "unspecified",
      industry: item.industry ?? "unspecified",
      declaredIntent: item.declaredIntent ?? "informational",
      competitionStratum: item.competitionStratum ?? "moderate",
      tailTier: item.tailTier ?? "mid_tail",
      queryShape: item.queryShape ?? "english",
      clusterGroupId: item.clusterGroupId,
      serpTopDomains: item.serpTopDomains,
      dataOrigin: item.dataOrigin ?? "genuine_candidate",
    };
  });
  let normalization = {
    acceptedCount: 0,
    duplicateCount: 0,
    cohort60ContaminatedCount: 0,
  };
  const errors: string[] = [];
  try {
    const normalized = normalizeAndDeduplicateMarketCandidates(projection);
    normalization = {
      acceptedCount: normalized.accepted.length,
      duplicateCount: normalized.duplicates.length,
      cohort60ContaminatedCount: normalized.cohort60Contaminated.length,
    };
    if (normalized.duplicates.length > 0) {
      errors.push(
        `duplicate candidates detected: ${normalized.duplicates.length}`,
      );
    }
    if (normalized.cohort60Contaminated.length > 0) {
      errors.push(
        `Cohort-60 contamination detected: ${normalized.cohort60Contaminated.length}`,
      );
    }
  } catch (error) {
    errors.push(
      `candidate normalization failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!leakage.clean) errors.push("dataset leakage detected");
  if (!manifestVerification.valid) errors.push("manifest verification failed");
  return {
    valid: errors.length === 0,
    errors,
    leakage,
    manifestVerification,
    normalization,
  };
}
