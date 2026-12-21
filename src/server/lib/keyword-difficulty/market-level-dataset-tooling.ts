/**
 * Deterministic offline Validation Dataset Tooling for Market-Level KD.
 *
 * Public facade re-exporting the core schemas/helpers, cluster-atomic
 * partitioning, leakage detection, frozen evidence validation, and manifests.
 * Pure offline tooling: no network/AI calls, no fabricated evidence.
 */
export * from "./market-level-dataset-core";
export * from "./market-level-dataset-partition";
export * from "./market-level-dataset-integrity";
