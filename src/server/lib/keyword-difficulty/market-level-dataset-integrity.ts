/**
 * Leakage detection, frozen-evidence completeness, and SHA-256 manifests.
 */
import { z } from "zod";
import { round4 } from "./phase-5b-math";
import { normalizeMarketKdKeyword } from "./market-level-kd-contract";
import {
  cohortSplitForKey,
  countryCodeSchema,
  domainsOf,
  isRecord,
  isValidIsoTimestamp,
  languageCodeSchema,
  locationCodeSchema,
  sha256Canonical,
  type MarketDatasetPartition,
  type PartitionedMarketStudyCase,
} from "./market-level-dataset-core";

export function detectMarketDatasetLeakage(
  cases: readonly PartitionedMarketStudyCase[],
) {
  const keywordPartitions = new Map<string, Set<MarketDatasetPartition>>();
  const clusterPartitions = new Map<string, Set<MarketDatasetPartition>>();
  const domainPartitions = new Map<string, Set<MarketDatasetPartition>>();
  const cohort60HoldoutOverlaps: string[] = [];
  const cohort60OtherOverlaps: string[] = [];
  const origins = new Set<string>();
  const record = (
    map: Map<string, Set<MarketDatasetPartition>>,
    key: string,
    partition: MarketDatasetPartition,
  ): void => {
    const set = map.get(key) ?? new Set<MarketDatasetPartition>();
    set.add(partition);
    map.set(key, set);
  };
  for (const item of cases) {
    origins.add(item.dataOrigin);
    const normalized =
      item.normalizedKeyword ||
      normalizeMarketKdKeyword(item.keyword, item.languageCode);
    const key = `${item.countryCode}:${item.languageCode}:${normalized}`;
    record(keywordPartitions, key, item.partition);
    record(clusterPartitions, item.clusterGroupId, item.partition);
    for (const domain of domainsOf(item.serpTopDomains)) {
      record(domainPartitions, domain, item.partition);
    }
    const split = cohortSplitForKey(key);
    if (split === "final_evaluation") {
      cohort60HoldoutOverlaps.push(`${item.candidateId}:${key}`);
    } else if (split !== undefined) {
      cohort60OtherOverlaps.push(`${item.candidateId}:${key}`);
    }
  }
  const crossPartitionKeywordDuplicates = [...keywordPartitions.entries()]
    .filter(([, set]) => set.size > 1)
    .map(([key]) => key)
    .toSorted();
  const splitClusterGroupIds = [...clusterPartitions.entries()]
    .filter(([, set]) => set.size > 1)
    .map(([key]) => key)
    .toSorted();
  const overlapping = [...domainPartitions.values()].filter(
    (set) => set.size > 1,
  ).length;
  const crossPartitionDomainOverlapRate01 =
    domainPartitions.size > 0 ? round4(overlapping / domainPartitions.size) : 0;
  const mixedOrSyntheticViolation =
    origins.size > 1 || origins.has("synthetic_test_fixture");
  return {
    clean:
      crossPartitionKeywordDuplicates.length === 0 &&
      splitClusterGroupIds.length === 0 &&
      cohort60HoldoutOverlaps.length === 0 &&
      cohort60OtherOverlaps.length === 0 &&
      !mixedOrSyntheticViolation,
    crossPartitionKeywordDuplicates,
    splitClusterGroupIds,
    cohort60HoldoutOverlaps,
    cohort60OtherOverlaps,
    crossPartitionDomainOverlapRate01,
    mixedOrSyntheticViolation,
  };
}

const FORBIDDEN_EVIDENCE_FIELDS = new Set([
  "opr",
  "oprScore",
  "oprDomainStrength01",
  "inlinkRank",
  "domainInlinkRank",
  "refDomains",
  "mangoolsKd",
  "serankingKd",
  "serankingAuthority",
  "projectId",
  "organizationId",
  "userId",
  "targetDomain",
  "domainOwnership",
  "gscProperty",
  "fabricated",
  "fabricatedOrganicPositions",
  "estimatedOrganicCount",
  "inventedSerpRows",
]);

const organicPositionSchema = z
  .strictObject({
    position: z.number().int().min(1).optional(),
    rank: z.number().int().min(1).optional(),
    url: z.string().trim().min(1),
    domain: z.string().trim().min(1),
  })
  .refine(
    (item) => (item.position ?? item.rank) !== undefined,
    "organic position requires position or rank",
  );

export const frozenMarketEvidenceRecordSchema = z.strictObject({
  caseId: z.string().trim().min(1),
  keyword: z.string().trim().min(1).optional(),
  countryCode: countryCodeSchema.optional(),
  languageCode: languageCodeSchema.optional(),
  locationCode: locationCodeSchema.optional(),
  serpEvidenceTimestamp: z
    .string()
    .trim()
    .min(1)
    .refine(isValidIsoTimestamp, "invalid_iso_timestamp"),
  organicPositions: z.array(organicPositionSchema),
  abstained: z.boolean().default(false),
  abstentionReason: z
    .literal("insufficient_serp_positions")
    .nullable()
    .optional(),
  pageStructureCoveragePct: z.number().min(0).max(100),
  score: z.number().min(0).max(100).nullable().optional(),
  dataOrigin: z.enum(["genuine_study", "synthetic_test_fixture"]).optional(),
});

export function validateFrozenEvidenceCompleteness(
  records: readonly unknown[],
) {
  const errors: string[] = [];
  const pageStructureCoveragePctByCase: Record<string, number> = {};
  let organicSufficientCount = 0;
  let abstainedCount = 0;
  let scorableCount = 0;
  let coverageSum = 0;
  let coverageCount = 0;
  records.forEach((raw, index) => {
    if (isRecord(raw)) {
      for (const key of Object.keys(raw)) {
        if (FORBIDDEN_EVIDENCE_FIELDS.has(key)) {
          errors.push(`record[${index}]: forbidden field "${key}"`);
        }
      }
    }
    const parsed = frozenMarketEvidenceRecordSchema.safeParse(raw);
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "$"}: ${issue.message}`)
        .join("; ");
      errors.push(`record[${index}]: ${message}`);
      return;
    }
    const item = parsed.data;
    const organicCount = item.organicPositions.length;
    const positions = item.organicPositions.map(
      (position) => position.position ?? position.rank ?? 0,
    );
    if (new Set(positions).size !== positions.length) {
      errors.push(`record[${index}]: duplicate organic positions`);
    }
    if (organicCount < 5) {
      if (!item.abstained) {
        errors.push(
          `record[${index}]: <5 organic positions without abstention`,
        );
      } else if (item.abstentionReason !== "insufficient_serp_positions") {
        errors.push(
          `record[${index}]: abstention requires insufficient_serp_positions`,
        );
      }
    } else if (item.abstained) {
      errors.push(`record[${index}]: abstained despite >=5 organic positions`);
    }
    if (
      item.score !== null &&
      item.score !== undefined &&
      (organicCount < 5 || item.abstained)
    ) {
      errors.push(
        `record[${index}]: score rejected with insufficient evidence`,
      );
    }
    if (organicCount >= 5 && !item.abstained) organicSufficientCount += 1;
    if (item.abstained) abstainedCount += 1;
    if (item.score !== null && item.score !== undefined) scorableCount += 1;
    pageStructureCoveragePctByCase[item.caseId] = item.pageStructureCoveragePct;
    coverageSum += item.pageStructureCoveragePct;
    coverageCount += 1;
  });
  return {
    valid: errors.length === 0,
    errors,
    recordCount: records.length,
    organicSufficientCount,
    abstainedCount,
    scorableCount,
    pageStructureCoveragePctByCase,
    overallPageStructureCoveragePct:
      coverageCount > 0 ? round4(coverageSum / coverageCount) : 0,
  };
}

function manifestSortKey(item: PartitionedMarketStudyCase): string {
  return `${item.partition}:${item.candidateId}:${item.countryCode}:${item.languageCode}:${item.normalizedKeyword}`;
}

export function buildMarketDatasetManifest(
  cases: readonly PartitionedMarketStudyCase[],
  config: { studyId: string; protocolVersion: string; seed: number },
) {
  const sorted = [...cases].toSorted((a, b) =>
    manifestSortKey(a).localeCompare(manifestSortKey(b)),
  );
  const digestFor = (partition: MarketDatasetPartition) =>
    sha256Canonical(sorted.filter((item) => item.partition === partition));
  const statsFor = (partition: MarketDatasetPartition) => {
    const rows = sorted.filter((item) => item.partition === partition);
    return {
      count: rows.length,
      clusterCount: new Set(rows.map((item) => item.clusterGroupId)).size,
    };
  };
  const development = statsFor("development");
  const calibration = statsFor("calibration");
  const holdout = statsFor("holdout");
  return {
    studyId: config.studyId,
    protocolVersion: config.protocolVersion,
    seed: config.seed,
    datasetSha256: sha256Canonical(sorted),
    partitionSha256: {
      development: digestFor("development"),
      calibration: digestFor("calibration"),
      holdout: digestFor("holdout"),
    },
    totalCaseCount: sorted.length,
    totalClusterCount: new Set(sorted.map((item) => item.clusterGroupId)).size,
    partitionCaseCounts: {
      development: development.count,
      calibration: calibration.count,
      holdout: holdout.count,
    },
    partitionClusterCounts: {
      development: development.clusterCount,
      calibration: calibration.clusterCount,
      holdout: holdout.clusterCount,
    },
  };
}

export function verifyMarketDatasetManifest(
  manifest: ReturnType<typeof buildMarketDatasetManifest>,
  cases: readonly PartitionedMarketStudyCase[],
) {
  const expected = buildMarketDatasetManifest(cases, {
    studyId: manifest.studyId,
    protocolVersion: manifest.protocolVersion,
    seed: manifest.seed,
  });
  const mismatches: string[] = [];
  if (manifest.datasetSha256 !== expected.datasetSha256) {
    mismatches.push("datasetSha256");
  }
  for (const partition of ["development", "calibration", "holdout"] as const) {
    if (
      manifest.partitionSha256[partition] !==
      expected.partitionSha256[partition]
    ) {
      mismatches.push(`partitionSha256.${partition}`);
    }
    if (
      manifest.partitionCaseCounts[partition] !==
      expected.partitionCaseCounts[partition]
    ) {
      mismatches.push(`partitionCaseCounts.${partition}`);
    }
    if (
      manifest.partitionClusterCounts[partition] !==
      expected.partitionClusterCounts[partition]
    ) {
      mismatches.push(`partitionClusterCounts.${partition}`);
    }
  }
  if (manifest.totalCaseCount !== expected.totalCaseCount) {
    mismatches.push("totalCaseCount");
  }
  if (manifest.totalClusterCount !== expected.totalClusterCount) {
    mismatches.push("totalClusterCount");
  }
  return { valid: mismatches.length === 0, mismatches };
}
