/**
 * Native KD Governance Contract (replaces hardcoded live Stage A dataset).
 *
 * Production TypeScript source no longer embeds any permanent provider-derived
 * live rows (`STAGE_A_HARDCODED_EVIDENCE_REMOVED = true`). Governed retained
 * results are stored and served strictly through `NativeKdEvidenceRepository`
 * under explicit retention, expiration, and organization/project isolation.
 */

export type StageAExperimentalContribution = {
  readonly feature: string;
  readonly rawValue: number | null;
  readonly normalized01: number | null;
  readonly baseWeight: number;
  readonly effectiveWeight: number;
  readonly weightedPoints: number;
  readonly provenanceNote: string;
};

export type StageAExperimentalSnapshotRecord = {
  readonly keyword: string;
  readonly countryCode: "EG" | "SA";
  readonly locationCode: 2818 | 2682;
  readonly languageCode: "ar" | "en";
  readonly declaredIntent: "commercial" | "transactional" | "informational";
  readonly serpObservedAt: string;
  readonly serperDeviceProvenance: "default_unverified_no_device_param";
  readonly organicResultCount: number;
  readonly score: number | null;
  readonly abstained: boolean;
  readonly abstentionReason: string | null;
  readonly evidenceConfidence01: number;
  readonly pageStructureCoveragePct: number;
  readonly contributions: readonly StageAExperimentalContribution[];
  readonly missingFeatures: readonly string[];
};

export const STAGE_A_HARDCODED_EVIDENCE_REMOVED = true as const;

export const STAGE_A_EXPERIMENTAL_GOVERNANCE = {
  modelVersion: "native_serp_competition_v2" as const,
  legacyStageAModelVersion: "native_serp_competition_v1" as const,
  snapshotDate: "2026-12-08" as const,
  hardcodedLiveEvidenceRemoved: true as const,
  storageBackedByGovernedRepository: true as const,
  validationStatus: "validation_pending_human_review" as const,
  serpFeatureDetectionStatus:
    "not_detected_in_serper_search_payload_unverified" as const,
  rawHtmlArchived: false as const,
  autoRefreshAllowed: false as const,
  externalAiTransmissionAllowed: false as const,
  isValidatedKd: false as const,
  engineCState: {
    status: "inactive_blocked" as const,
    activationAllowed: false as const,
    numericKd: null,
  },
} as const;

export type StageAExperimentalGovernance =
  typeof STAGE_A_EXPERIMENTAL_GOVERNANCE;
export type StageAExperimentalEngineCState =
  (typeof STAGE_A_EXPERIMENTAL_GOVERNANCE)["engineCState"];

/** Empty by governance policy — zero live Stage A records embedded in source. */
export const STAGE_A_EXPERIMENTAL_PREVIEW_RECORDS: readonly StageAExperimentalSnapshotRecord[] =
  [];
