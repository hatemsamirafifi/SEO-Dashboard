/**
 * Deterministic cluster-atomic stratified partitioning for Market-Level KD.
 */
import {
  createMulberry32Seeder,
  shuffleDeterministic,
  type ClusteredMarketStudyCandidate,
  type MarketDatasetPartition,
  type NormalizedMarketStudyCandidate,
  type PartitionedMarketStudyCase,
} from "./market-level-dataset-core";

function sortPartitionedCases(
  a: PartitionedMarketStudyCase,
  b: PartitionedMarketStudyCase,
): number {
  return a.candidateId.localeCompare(b.candidateId);
}

function stratumSignature(item: NormalizedMarketStudyCandidate): string {
  return `${item.countryCode}:${item.languageCode}:${item.declaredIntent}:${item.competitionStratum}`;
}

type ClusterBlock = {
  clusterGroupId: string;
  cases: NormalizedMarketStudyCandidate[];
  size: number;
  signatureCounts: Map<string, number>;
  primarySignature: string;
};

function buildBlocks(candidates: readonly ClusteredMarketStudyCandidate[]) {
  const grouped = new Map<string, NormalizedMarketStudyCandidate[]>();
  for (const item of candidates) {
    const bucket = grouped.get(item.clusterGroupId) ?? [];
    bucket.push(item);
    grouped.set(item.clusterGroupId, bucket);
  }
  return [...grouped.entries()].map(([clusterGroupId, cases]) => {
    const signatureCounts = new Map<string, number>();
    for (const item of cases) {
      const signature = stratumSignature(item);
      signatureCounts.set(signature, (signatureCounts.get(signature) ?? 0) + 1);
    }
    const primarySignature =
      [...signatureCounts.entries()].toSorted(
        (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
      )[0]?.[0] ?? "unknown";
    return {
      clusterGroupId,
      cases: cases.toSorted((a, b) =>
        a.candidateId.localeCompare(b.candidateId),
      ),
      size: cases.length,
      signatureCounts,
      primarySignature,
    };
  });
}

export function stratifiedSampleAndAssignPartitions(
  candidates: readonly ClusteredMarketStudyCandidate[],
  options: {
    seed: number;
    partitionTargets: {
      development: number;
      calibration: number;
      holdout: number;
    };
    allowSyntheticFixturesForTests?: boolean;
  },
): Record<MarketDatasetPartition, PartitionedMarketStudyCase[]> {
  const hasSynthetic = candidates.some(
    (item) => item.dataOrigin === "synthetic_test_fixture",
  );
  const hasGenuine = candidates.some(
    (item) => item.dataOrigin === "genuine_candidate",
  );
  if (hasSynthetic && hasGenuine) {
    throw new Error(
      "mixed genuine_candidate and synthetic_test_fixture origins",
    );
  }
  if (hasSynthetic && options.allowSyntheticFixturesForTests !== true) {
    throw new Error(
      "synthetic fixtures require allowSyntheticFixturesForTests",
    );
  }
  const targets = options.partitionTargets;
  const targetValues = [
    targets.development,
    targets.calibration,
    targets.holdout,
  ];
  if (targetValues.some((value) => !Number.isInteger(value) || value < 0)) {
    throw new Error("partitionTargets must be non-negative integers");
  }
  if (
    targetValues.reduce((sum, value) => sum + value, 0) !== candidates.length
  ) {
    throw new Error("partitionTargets must sum to candidate count");
  }
  const blocks = buildBlocks(candidates);
  const random = createMulberry32Seeder(options.seed);
  const bySignature = new Map<string, ClusterBlock[]>();
  for (const block of blocks) {
    const bucket = bySignature.get(block.primarySignature) ?? [];
    bucket.push(block);
    bySignature.set(block.primarySignature, bucket);
  }
  const orderedBlocks: ClusterBlock[] = [];
  for (const signature of [...bySignature.keys()].toSorted()) {
    const shuffled = shuffleDeterministic(
      bySignature.get(signature) ?? [],
      random,
    );
    orderedBlocks.push(...shuffled.toSorted((a, b) => b.size - a.size));
  }
  const partitions: MarketDatasetPartition[] = [
    "development",
    "calibration",
    "holdout",
  ];
  const assignedCounts: Record<MarketDatasetPartition, number> = {
    development: 0,
    calibration: 0,
    holdout: 0,
  };
  const signatureTotals = new Map<string, number>();
  for (const item of candidates) {
    const signature = stratumSignature(item);
    signatureTotals.set(signature, (signatureTotals.get(signature) ?? 0) + 1);
  }
  const signatureAssigned = new Map<
    string,
    Record<MarketDatasetPartition, number>
  >();
  const casesByPartition = new Map<
    MarketDatasetPartition,
    PartitionedMarketStudyCase[]
  >(partitions.map((partition) => [partition, []]));
  for (const block of orderedBlocks) {
    const eligible = partitions.filter(
      (partition) =>
        targets[partition] - assignedCounts[partition] >= block.size,
    );
    const pool = eligible.length > 0 ? eligible : partitions;
    let chosen: MarketDatasetPartition = pool[0] ?? "development";
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const partition of pool) {
      const remaining = targets[partition] - assignedCounts[partition];
      let score =
        eligible.length > 0
          ? remaining / Math.max(1, targets[partition])
          : remaining;
      for (const [signature, count] of block.signatureCounts) {
        const totalInSignature = signatureTotals.get(signature) ?? 1;
        const assignedRecord = signatureAssigned.get(signature) ?? {
          development: 0,
          calibration: 0,
          holdout: 0,
        };
        const desired =
          totalInSignature *
          (targets[partition] / Math.max(1, candidates.length));
        score +=
          (count / totalInSignature) *
          ((desired - assignedRecord[partition]) / Math.max(1, desired));
      }
      if (score > bestScore + 1e-12) {
        bestScore = score;
        chosen = partition;
      }
    }
    assignedCounts[chosen] += block.size;
    for (const [signature, count] of block.signatureCounts) {
      const record = signatureAssigned.get(signature) ?? {
        development: 0,
        calibration: 0,
        holdout: 0,
      };
      record[chosen] += count;
      signatureAssigned.set(signature, record);
    }
    const bucket = casesByPartition.get(chosen) ?? [];
    for (const item of block.cases) {
      bucket.push({
        ...item,
        clusterGroupId: block.clusterGroupId,
        serpTopDomains: [...(item.serpTopDomains ?? [])],
        partition: chosen,
      });
    }
    casesByPartition.set(chosen, bucket);
  }
  return {
    development: (casesByPartition.get("development") ?? []).toSorted(
      sortPartitionedCases,
    ),
    calibration: (casesByPartition.get("calibration") ?? []).toSorted(
      sortPartitionedCases,
    ),
    holdout: (casesByPartition.get("holdout") ?? []).toSorted(
      sortPartitionedCases,
    ),
  };
}
