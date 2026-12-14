/**
 * Phase 5B — Scoring & deterministic synthetic benchmark specification.
 *
 * Design contract ONLY for future shadow evaluation on synthetic fixtures:
 * 8 exact candidate feature groups with pure deterministic normalization into
 * [0, 1] pressure bounds, or `null` when missing (zero null-to-0 coercion, zero
 * weight fitting); deterministic monotonicity verification of feature pairs;
 * explicit confidence/abstention states — `userFacingNumericKd` is ALWAYS
 * `null` and Engine C stays `inactive_blocked` with `activationAllowed: false`;
 * and a benchmark spec with grouped validation splits, measurable acceptance
 * criteria, and hard guards: never trained on real SE Ranking or Mangools
 * data, no production weights fitted.
 */
import { z } from "zod";

export const PHASE_5B_CANDIDATE_FEATURE_GROUPS = [
  "page_level_link_strength",
  "domain_level_link_strength",
  "referring_domain_distribution",
  "weak_competitor_evidence",
  "domain_diversity",
  "search_intent_alignment",
  "title_relevance",
  "evidence_freshness_and_coverage",
] as const;

export type Phase5bCandidateFeatureGroup =
  (typeof PHASE_5B_CANDIDATE_FEATURE_GROUPS)[number];

export const phase5bSyntheticFeatureObservationsSchema = z.object({
  pageLevelLinkStrengthRaw: z.number().min(0).nullable(),
  domainLevelLinkStrengthRaw: z.number().min(0).nullable(),
  referringDomainDistributionRaw: z.number().min(0).nullable(),
  weakCompetitorEvidenceRaw: z.number().min(0).nullable(),
  domainDiversityRaw: z.number().min(0).nullable(),
  searchIntentAlignmentRaw: z.number().min(0).nullable(),
  titleRelevanceRaw: z.number().min(0).nullable(),
  evidenceFreshnessAndCoverageRaw: z.number().min(0).nullable(),
});

export type Phase5bSyntheticFeatureObservations = z.input<
  typeof phase5bSyntheticFeatureObservationsSchema
>;

type FeatureGroupSpec = {
  group: Phase5bCandidateFeatureGroup;
  rawField: keyof Phase5bSyntheticFeatureObservations;
  transform: "log1p_ceiling" | "ratio_0_1";
  ceiling: number | null;
  monotonicDirection:
    | "pressure_increases_with_raw"
    | "pressure_decreases_with_raw";
  description: string;
};

/**
 * Deterministic transforms per group. `log1p_ceiling` maps non-negative raw
 * evidence with `log1p(raw)/log1p(ceiling)`; `ratio_0_1` maps an inherent
 * 0..1 ratio. Decreasing groups invert to pressure (`1 - clamped`).
 */
const PHASE_5B_FEATURE_GROUP_SPECS: readonly FeatureGroupSpec[] = [
  {
    group: "page_level_link_strength",
    rawField: "pageLevelLinkStrengthRaw",
    transform: "log1p_ceiling",
    ceiling: 100_000,
    monotonicDirection: "pressure_increases_with_raw",
    description:
      "Aggregate seranking_inlink_rank page-level evidence; stronger page links raise pressure. Numeric 0 is a measured value, never proof a page is easy to outrank.",
  },
  {
    group: "domain_level_link_strength",
    rawField: "domainLevelLinkStrengthRaw",
    transform: "log1p_ceiling",
    ceiling: 1_000_000,
    monotonicDirection: "pressure_increases_with_raw",
    description:
      "Aggregate seranking_domain_inlink_rank domain-level evidence; domain strength never substitutes for missing page-level evidence.",
  },
  {
    group: "referring_domain_distribution",
    rawField: "referringDomainDistributionRaw",
    transform: "log1p_ceiling",
    ceiling: 10_000,
    monotonicDirection: "pressure_increases_with_raw",
    description:
      "Aggregate seranking_refdomains_url referring-domain counts; numeric 0 is a measured value.",
  },
  {
    group: "weak_competitor_evidence",
    rawField: "weakCompetitorEvidenceRaw",
    transform: "ratio_0_1",
    ceiling: null,
    monotonicDirection: "pressure_decreases_with_raw",
    description:
      "Share (0..1) of top competitors with weak/zero page-level evidence; a higher share LOWERS pressure.",
  },
  {
    group: "domain_diversity",
    rawField: "domainDiversityRaw",
    transform: "log1p_ceiling",
    ceiling: 1_000,
    monotonicDirection: "pressure_increases_with_raw",
    description:
      "Distinct ranking domains on the SERP; more distinct strong domains raise pressure.",
  },
  {
    group: "search_intent_alignment",
    rawField: "searchIntentAlignmentRaw",
    transform: "ratio_0_1",
    ceiling: null,
    monotonicDirection: "pressure_increases_with_raw",
    description:
      "Intent alignment score (0..1) of the SERP with the target's commercial/transactional pressure.",
  },
  {
    group: "title_relevance",
    rawField: "titleRelevanceRaw",
    transform: "ratio_0_1",
    ceiling: null,
    monotonicDirection: "pressure_increases_with_raw",
    description:
      "Exact/partial target-match title share (0..1) across evaluated titles.",
  },
  {
    group: "evidence_freshness_and_coverage",
    rawField: "evidenceFreshnessAndCoverageRaw",
    transform: "ratio_0_1",
    ceiling: null,
    monotonicDirection: "pressure_increases_with_raw",
    description:
      "Evidence freshness & coverage score (0..1); missing coverage stays null and triggers abstention, never 0.",
  },
];

function specByGroup(group: Phase5bCandidateFeatureGroup): FeatureGroupSpec {
  const spec = PHASE_5B_FEATURE_GROUP_SPECS.find(
    (entry) => entry.group === group,
  );
  if (!spec)
    throw new Error(`Unknown Phase 5B feature group: ${String(group)}`);
  return spec;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Deterministic per-group raw -> [0,1] pressure normalization; null stays null. */
function normalizeRawForSpec(
  spec: FeatureGroupSpec,
  raw: number | null,
): number | null {
  if (raw === null) return null;
  const clamped =
    spec.transform === "ratio_0_1"
      ? clamp01(raw)
      : clamp01(Math.log1p(raw) / Math.log1p(spec.ceiling ?? 1));
  return spec.monotonicDirection === "pressure_increases_with_raw"
    ? clamped
    : 1 - clamped;
}

export type Phase5bNormalizedFeatureGroup = {
  group: Phase5bCandidateFeatureGroup;
  rawInput: number | null;
  normalizedPressure: number | null;
  transform: FeatureGroupSpec["transform"];
  monotonicDirection: FeatureGroupSpec["monotonicDirection"];
  userFacingNumericKd: null;
};

export type Phase5bNormalizedFeatureGroups = {
  groups: Phase5bNormalizedFeatureGroup[];
  missingGroupCount: number;
  nullNeverCoercedToZero: true;
  weightsFitted: false;
  userFacingNumericKd: null;
};

/** Pure deterministic normalization of all 8 feature groups; missing stays null. */
export function normalizePhase5bSyntheticFeatureGroups(
  input: z.input<typeof phase5bSyntheticFeatureObservationsSchema>,
): Phase5bNormalizedFeatureGroups {
  const parsed = phase5bSyntheticFeatureObservationsSchema.parse(input);
  const groups = PHASE_5B_FEATURE_GROUP_SPECS.map((spec) => {
    const raw = parsed[spec.rawField];
    return {
      group: spec.group,
      rawInput: raw,
      normalizedPressure: normalizeRawForSpec(spec, raw),
      transform: spec.transform,
      monotonicDirection: spec.monotonicDirection,
      userFacingNumericKd: null,
    } satisfies Phase5bNormalizedFeatureGroup;
  });
  return {
    groups,
    missingGroupCount: groups.filter(
      (group) => group.normalizedPressure === null,
    ).length,
    nullNeverCoercedToZero: true,
    weightsFitted: false,
    userFacingNumericKd: null,
  };
}

export type Phase5bMonotonicityViolation = {
  group: Phase5bCandidateFeatureGroup;
  rawA: number;
  rawB: number;
  normalizedPressureA: number | null;
  normalizedPressureB: number | null;
};

export type Phase5bMonotonicityVerification = {
  checkedPairs: number;
  passedPairs: number;
  monotonicityPassRate: number;
  violatedFeaturePairs: Phase5bMonotonicityViolation[];
  userFacingNumericKd: null;
  engineCStatus: "inactive_blocked";
  activationAllowed: false;
};

const LOG1P_PROBE_RAWS = [
  0, 1, 10, 100, 1_000, 10_000, 100_000, 1_000_000, 10_000_000,
] as const;
const RATIO_PROBE_RAWS = [0, 0.125, 0.25, 0.5, 0.75, 1] as const;

/**
 * Deterministically verifies monotonic feature pairs: increasing stronger
 * link/authority inputs never reduce normalized pressure (and decreasing
 * groups never gain pressure with their raw input).
 */
export function verifyPhase5bFeatureMonotonicity(): Phase5bMonotonicityVerification {
  let checkedPairs = 0;
  let passedPairs = 0;
  const violated: Phase5bMonotonicityViolation[] = [];
  for (const spec of PHASE_5B_FEATURE_GROUP_SPECS) {
    const probes =
      spec.transform === "ratio_0_1" ? RATIO_PROBE_RAWS : LOG1P_PROBE_RAWS;
    for (let index = 0; index < probes.length - 1; index += 1) {
      checkedPairs += 1;
      const rawA = probes[index];
      const rawB = probes[index + 1];
      const pressureA = normalizeRawForSpec(spec, rawA);
      const pressureB = normalizeRawForSpec(spec, rawB);
      const passed =
        pressureA !== null &&
        pressureB !== null &&
        (spec.monotonicDirection === "pressure_increases_with_raw"
          ? pressureA <= pressureB
          : pressureA >= pressureB);
      if (passed) passedPairs += 1;
      else
        violated.push({
          group: spec.group,
          rawA,
          rawB,
          normalizedPressureA: pressureA,
          normalizedPressureB: pressureB,
        });
    }
  }
  return {
    checkedPairs,
    passedPairs,
    monotonicityPassRate: checkedPairs > 0 ? passedPairs / checkedPairs : 1,
    violatedFeaturePairs: violated,
    userFacingNumericKd: null,
    engineCStatus: "inactive_blocked",
    activationAllowed: false,
  };
}

export const PHASE_5B_ABSTENTION_STATES = [
  "ABSTAIN_ENGINE_INACTIVE_BLOCKED",
  "ABSTAIN_LOW_COVERAGE",
  "ABSTAIN_STALE_EVIDENCE",
  "READY_FOR_SHADOW_EVAL_ONLY_NO_NUMERIC_KD",
] as const;

export type Phase5bAbstentionState =
  (typeof PHASE_5B_ABSTENTION_STATES)[number];

/** Coverage floor mirrors the Phase 4F validation plan (80% specific-page coverage). */
export const PHASE_5B_MIN_COVERAGE_PCT = 80 as const;
export const PHASE_5B_MAX_EVIDENCE_AGE_DAYS = 14 as const;

export type Phase5bConfidenceAndAbstention = {
  triggeredAbstentionStates: Phase5bAbstentionState[];
  primaryAbstentionState: Phase5bAbstentionState;
  reasons: string[];
  userFacingNumericKd: null;
  engineCStatus: "inactive_blocked";
  activationAllowed: false;
  shadowEvaluationOnly: true;
};

/**
 * Explicit confidence/abstention evaluation. Engine C is inactive_blocked,
 * so `userFacingNumericKd` is ALWAYS null and every outcome stays
 * shadow-evaluation-only regardless of coverage or freshness.
 */
export function evaluatePhase5bConfidenceAndAbstention(input: {
  engineActivationGatesPassed?: boolean;
  specificPageCoveragePct: number | null;
  evidenceAgeDays: number | null;
}): Phase5bConfidenceAndAbstention {
  const parsed = z
    .object({
      engineActivationGatesPassed: z.boolean().default(false),
      specificPageCoveragePct: z.number().min(0).max(100).nullable(),
      evidenceAgeDays: z.number().min(0).nullable(),
    })
    .parse(input);
  const triggered: Phase5bAbstentionState[] = [];
  const reasons: string[] = [];
  if (!parsed.engineActivationGatesPassed) {
    triggered.push("ABSTAIN_ENGINE_INACTIVE_BLOCKED");
    reasons.push(
      "Engine C is inactive_blocked pending written confirmation, independent validation, and legal clearance.",
    );
  }
  if (
    parsed.specificPageCoveragePct === null ||
    parsed.specificPageCoveragePct < PHASE_5B_MIN_COVERAGE_PCT
  ) {
    triggered.push("ABSTAIN_LOW_COVERAGE");
    reasons.push(
      parsed.specificPageCoveragePct === null
        ? "Specific-page coverage is unknown; abstain instead of guessing."
        : `Specific-page coverage ${parsed.specificPageCoveragePct}% is below the ${PHASE_5B_MIN_COVERAGE_PCT}% floor.`,
    );
  }
  if (
    parsed.evidenceAgeDays === null ||
    parsed.evidenceAgeDays > PHASE_5B_MAX_EVIDENCE_AGE_DAYS
  ) {
    triggered.push("ABSTAIN_STALE_EVIDENCE");
    reasons.push(
      parsed.evidenceAgeDays === null
        ? "Evidence age is unknown; abstain instead of guessing."
        : `Evidence is ${parsed.evidenceAgeDays} days old (max ${PHASE_5B_MAX_EVIDENCE_AGE_DAYS}).`,
    );
  }
  if (triggered.length === 0) {
    triggered.push("READY_FOR_SHADOW_EVAL_ONLY_NO_NUMERIC_KD");
    reasons.push(
      "Coverage and freshness satisfy the shadow-evaluation floor; still NO numeric KD, shadow evaluation only.",
    );
  }
  return {
    triggeredAbstentionStates: triggered,
    primaryAbstentionState: triggered[0],
    reasons,
    userFacingNumericKd: null,
    engineCStatus: "inactive_blocked",
    activationAllowed: false,
    shadowEvaluationOnly: true,
  };
}

export const phase5bBenchmarkSpecSchema = z.object({
  specVersion: z.literal("v1"),
  status: z.literal("inactive_blocked"),
  activationAllowed: z.literal(false),
  userFacingNumericKd: z.null(),
  syntheticFixturesOnly: z.literal(true),
  groupedValidationSplit: z.object({
    groupSplitKeys: z.tuple([
      z.literal("shared_ranking_url"),
      z.literal("ranking_domain"),
      z.literal("topic_cluster"),
      z.literal("market_language"),
    ]),
    zeroSplitLeakageRequired: z.literal(true),
    splitLeakageMaxAllowed: z.literal(0),
    preventSameKeywordVariantAcrossSplits: z.literal(true),
    preventSharedRankingUrlAcrossSplits: z.literal(true),
  }),
  acceptanceCriteria: z.object({
    monotonicityPassRateRequired: z.literal(1),
    abstentionComplianceRequired: z.literal(1),
    splitLeakageMaxAllowed: z.literal(0),
    minSpearmanSyntheticOrder: z.literal(0.85),
    minCohenKappaHumanAgreement: z.literal(0.7),
    minProspectiveRankCorrelation: z.literal(0.4),
  }),
  hardGuards: z.object({
    trainedOnRealSeRankingData: z.literal(false),
    trainedOnRealMangoolsData: z.literal(false),
    productionWeightsFitted: z.literal(false),
    userFacingNumericKd: z.null(),
    mangoolsCalibrationProhibited: z.literal(true),
    shadowEvaluationOnly: z.literal(true),
  }),
});

export type Phase5bBenchmarkSpec = z.infer<typeof phase5bBenchmarkSpecSchema>;

/** Builds the deterministic Phase 5B synthetic benchmark specification. */
export function createPhase5bBenchmarkSpec(): Phase5bBenchmarkSpec {
  return phase5bBenchmarkSpecSchema.parse({
    specVersion: "v1",
    status: "inactive_blocked",
    activationAllowed: false,
    userFacingNumericKd: null,
    syntheticFixturesOnly: true,
    groupedValidationSplit: {
      groupSplitKeys: [
        "shared_ranking_url",
        "ranking_domain",
        "topic_cluster",
        "market_language",
      ],
      zeroSplitLeakageRequired: true,
      splitLeakageMaxAllowed: 0,
      preventSameKeywordVariantAcrossSplits: true,
      preventSharedRankingUrlAcrossSplits: true,
    },
    acceptanceCriteria: {
      monotonicityPassRateRequired: 1,
      abstentionComplianceRequired: 1,
      splitLeakageMaxAllowed: 0,
      minSpearmanSyntheticOrder: 0.85,
      minCohenKappaHumanAgreement: 0.7,
      minProspectiveRankCorrelation: 0.4,
    },
    hardGuards: {
      trainedOnRealSeRankingData: false,
      trainedOnRealMangoolsData: false,
      productionWeightsFitted: false,
      userFacingNumericKd: null,
      mangoolsCalibrationProhibited: true,
      shadowEvaluationOnly: true,
    },
  });
}

/** Re-exported for consumers that classify groups per keyword. */
export { specByGroup as phase5bFeatureGroupSpecByGroup };
