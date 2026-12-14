/**
 * Phase 5B — Explicit Abstention Rules & Reliability Confidence Evaluation.
 *
 * Fail-closed abstention: missing, below-threshold, stale, temporally skewed,
 * scope-incompatible, uncertain-root, identity-conflicting, or semantically
 * unknown observations abstain (`experimentalKd = null`), never defaulting to
 * `0` or `50`. Confidence is strictly an evidence-reliability metric, never a
 * ranking probability estimate.
 */
import {
  PHASE_5B_MAX_EVIDENCE_AGE_DAYS,
  PHASE_5B_MIN_COVERAGE_PCT,
} from "./phase-5b-scoring-spec";
import { round4 } from "./phase-5b-math";
import type {
  Phase5bAbstentionReasonCode,
  Phase5bAbstentionResult,
  Phase5bConfidenceTier,
  Phase5bFeatureExtractionReport,
} from "./phase-5b-types";

export const PHASE_5B_MAX_TEMPORAL_SKEW_HOURS = 24 as const;
const MIN_REQUIRED_VALID_POSITIONS = 5;

export function evaluatePhase5bAbstention(
  features: Phase5bFeatureExtractionReport,
  options?: {
    maxEvidenceAgeDays?: number;
    maxSerpToAuthoritySkewHours?: number;
  },
): Phase5bAbstentionResult {
  const maxAgeDays =
    options?.maxEvidenceAgeDays ?? PHASE_5B_MAX_EVIDENCE_AGE_DAYS;
  const maxSkewHours =
    options?.maxSerpToAuthoritySkewHours ?? PHASE_5B_MAX_TEMPORAL_SKEW_HOURS;
  const h = features.evidenceFreshnessAndCoverage;

  const triggered: Phase5bAbstentionReasonCode[] = [];
  const reasons: string[] = [];

  if (!h.marketCompatible || !h.deviceCompatible) {
    triggered.push("ABSTAIN_SCOPE_INCOMPATIBLE");
    reasons.push(
      "Market or device scope does not match the evaluated SERP observation.",
    );
  }
  if (h.unknownSemanticsCount > 0) {
    triggered.push("ABSTAIN_UNKNOWN_PROVIDER_METRIC_SEMANTICS");
    reasons.push(
      `${h.unknownSemanticsCount} competitor entry(ies) have unknown provider metric semantics.`,
    );
  }
  if (features.conflictingUrlIdentityCount > 0) {
    triggered.push("ABSTAIN_CONFLICTING_URL_IDENTITY");
    reasons.push(
      `Conflicting authority or scope records detected for canonical URL(s): ${features.conflictingUrls.join(", ")}.`,
    );
  }
  if (h.uncertainRootUrlCount > 0) {
    triggered.push("ABSTAIN_UNCERTAIN_ROOT_URL_SCOPE");
    reasons.push(
      `${h.uncertainRootUrlCount} host-root URL(s) lack verified page-level homepage attestation.`,
    );
  }
  if (
    features.validUrlPositionCount < MIN_REQUIRED_VALID_POSITIONS ||
    features.pageLevelLinkStrength.verifiedCount === 0 ||
    features.domainLevelLinkStrength.observedCount === 0 ||
    features.referringDomainDistribution.observedCount === 0
  ) {
    triggered.push("ABSTAIN_MISSING_REQUIRED_EVIDENCE");
    reasons.push(
      `Required evidence incomplete (validPositions=${features.validUrlPositionCount}, verifiedPage=${features.pageLevelLinkStrength.verifiedCount}, domainObs=${features.domainLevelLinkStrength.observedCount}, refObs=${features.referringDomainDistribution.observedCount}).`,
    );
  }
  if (h.verifiedPageAuthorityCoveragePct < PHASE_5B_MIN_COVERAGE_PCT) {
    triggered.push("ABSTAIN_LOW_VERIFIED_PAGE_COVERAGE");
    reasons.push(
      `Verified page-level authority coverage ${h.verifiedPageAuthorityCoveragePct}% is below the ${PHASE_5B_MIN_COVERAGE_PCT}% threshold.`,
    );
  }
  if (
    h.oldestAuthorityAgeDays === null ||
    h.oldestAuthorityAgeDays > maxAgeDays
  ) {
    triggered.push("ABSTAIN_STALE_AUTHORITY_EVIDENCE");
    reasons.push(
      h.oldestAuthorityAgeDays === null
        ? "Authority measurement timestamp is missing."
        : `Authority evidence is ${h.oldestAuthorityAgeDays} days old (max ${maxAgeDays} days).`,
    );
  }
  if (h.serpAgeDays === null || h.serpAgeDays > maxAgeDays) {
    triggered.push("ABSTAIN_STALE_SERP_OBSERVATION");
    reasons.push(
      h.serpAgeDays === null
        ? "SERP observation timestamp is missing."
        : `SERP snapshot is ${h.serpAgeDays} days old (max ${maxAgeDays} days).`,
    );
  }
  if (
    h.serpToAuthoritySkewHours === null ||
    h.serpToAuthoritySkewHours > maxSkewHours
  ) {
    triggered.push("ABSTAIN_TEMPORAL_SKEW_EXCEEDED");
    reasons.push(
      h.serpToAuthoritySkewHours === null
        ? "SERP-to-authority temporal skew cannot be verified."
        : `SERP-to-authority temporal skew ${h.serpToAuthoritySkewHours}h exceeds ${maxSkewHours}h.`,
    );
  }

  const abstain = triggered.length > 0;
  const rawConfidence = abstain
    ? Math.min(0.49, h.reliabilityScore01)
    : h.reliabilityScore01;
  const evidenceConfidence = round4(rawConfidence);

  let confidenceTier: Phase5bConfidenceTier = "abstain";
  if (!abstain) {
    confidenceTier =
      evidenceConfidence >= 0.85
        ? "high"
        : evidenceConfidence >= 0.65
          ? "moderate"
          : "low";
  }

  return {
    abstain,
    triggeredReasons: triggered,
    primaryAbstentionReason: triggered[0] ?? null,
    missingEvidenceReasons: reasons,
    evidenceConfidence,
    confidenceTier,
    confidenceNote:
      "Evidence reliability indicator only (derived from coverage, freshness, temporal alignment, and scope integrity). NOT a calibrated ranking probability.",
  };
}
