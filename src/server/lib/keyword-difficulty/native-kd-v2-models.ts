/**
 * Native KD v2 — separately versioned experimental algorithms
 * (`native_serp_competition_v2`, `native_opr_enhanced_v2`).
 *
 * Weights are transparent engineering priors, never fitted to Stage A data.
 * OPR-derived scoring is hard-gated; Engine C stays `inactive_blocked`.
 */
import {
  CONFIDENCE_EXPLANATION,
  ENGINE_C_PIN,
  NATIVE_KD_LICENSING_DECISION,
  NATIVE_KD_OPR_V2_VERSION,
  NATIVE_KD_SERP_FEATURE_KEYS,
  NATIVE_KD_SERP_V2_VERSION,
  NATIVE_KD_SERP_V2_WEIGHTS,
  OPR_WINSOR_FLOOR,
  SERP_FEATURE_PROVENANCE_STATES,
  nativeKdV2InputSchema,
  nativeKdV2ItemSchema,
  serpFeatureProvenanceSchema,
  type NativeKdAbstentionReason,
  type NativeKdSerpFeatureKey,
  type NativeKdV2Input,
  type ParsedV2Input,
  type SerpFeatureProvenanceState,
  type V2Item,
} from "./native-kd-v2-schemas";
import {
  blendSerpFeatures,
  buildMissingnessSensitivity,
  computeSerpFeatures,
  evaluateSerpClickOpportunityPressure,
  rankWeightedCoverage,
  resolveItemIntent,
} from "./native-kd-v2-scoring";
import {
  clamp01,
  round2,
  round4,
  winsorizedRankWeightedMean,
} from "./phase-5b-math";

export {
  NATIVE_KD_LICENSING_DECISION,
  NATIVE_KD_OPR_V2_VERSION,
  NATIVE_KD_SERP_FEATURE_KEYS,
  NATIVE_KD_SERP_V2_VERSION,
  NATIVE_KD_SERP_V2_WEIGHTS,
  SERP_FEATURE_PROVENANCE_STATES,
  nativeKdV2InputSchema,
  nativeKdV2ItemSchema,
  serpFeatureProvenanceSchema,
  type NativeKdAbstentionReason,
  type NativeKdSerpFeatureKey,
  type NativeKdV2Input,
  type SerpFeatureProvenanceState,
};

function oprTransform(opr: number): number {
  return clamp01(Math.log1p(Math.max(0, opr) * 3) / Math.log1p(30));
}

function evaluateOprEnhancedV2(
  input: ParsedV2Input,
  rows: readonly V2Item[],
  serpScore: number | null,
  serpAbstained: boolean,
) {
  const base = {
    version: NATIVE_KD_OPR_V2_VERSION,
    oprTransform: "log1p(opr*3)/log1p(30)",
    globalRankIsNotTrafficRank: true as const,
    oprIsDomainOrHostNotUrlAuthority: true as const,
    globalRankNeverUsedInScoring: true as const,
    doesNotDoubleCountAuthorityWeightedReferringDomains: true as const,
    blendWeights: { serpV2: 0.55, authorityComponent: 0.45 },
  };
  const empty = {
    experimentalScore: null,
    oprCoveragePct: 0,
    authorityCoveragePct: 0,
    missingDomainCount: rows.length,
    domainAuthorityComponent01: null,
    graphReleaseDate: null,
    authorityScopeUsage: { registeredDomainCount: 0, subdomainHostCount: 0 },
  };
  if (!input.oprDerivedUseAuthorized) {
    return {
      ...base,
      ...empty,
      executionEligibility:
        "licensing_unresolved_derived_scoring_gated" as const,
      abstained: true,
      abstentionReason: "ABSTAIN_OPR_LICENSING_GATED" as const,
    };
  }
  if (serpAbstained || serpScore === null) {
    return {
      ...base,
      ...empty,
      executionEligibility: "authorized_research_evaluation" as const,
      abstained: true,
      abstentionReason: "ABSTAIN_INSUFFICIENT_SERP_EVIDENCE" as const,
    };
  }
  const oprRows = rows.flatMap((row) => {
    const opr = row.opr;
    if (!opr) return [];
    const useHost =
      opr.authorityScope === "subdomain_host" &&
      opr.subdomainFound === true &&
      typeof opr.subdomainOpenPageRank === "number";
    const value = useHost
      ? opr.subdomainOpenPageRank
      : opr.found
        ? opr.openPageRank
        : null;
    // Global Rank is carried for provenance only: it is a popularity rank, NOT a
    // traffic estimate, and it never enters the authority component.
    return typeof value === "number"
      ? [{ rank: row.rank, value, useHost }]
      : [];
  });
  const coveragePct =
    rows.length > 0 ? round2((oprRows.length / rows.length) * 100) : 0;
  const graphDates = rows
    .map((row) => row.opr?.graphReleaseDate ?? null)
    .filter((date): date is string => typeof date === "string")
    .toSorted();
  const shared = {
    ...base,
    oprCoveragePct: coveragePct,
    authorityCoveragePct: coveragePct,
    missingDomainCount: rows.length - oprRows.length,
    graphReleaseDate: graphDates.at(-1) ?? null,
    authorityScopeUsage: {
      registeredDomainCount: oprRows.filter((row) => !row.useHost).length,
      subdomainHostCount: oprRows.filter((row) => row.useHost).length,
    },
  };
  if (coveragePct < 50) {
    return {
      ...shared,
      experimentalScore: null,
      domainAuthorityComponent01: null,
      executionEligibility: "authorized_research_evaluation" as const,
      abstained: true,
      abstentionReason: "ABSTAIN_LOW_OPR_COVERAGE" as const,
    };
  }
  // OPR is a 0-10 scale, so the winsor floor is scale-appropriate (the helper's
  // link-count default of 100 would disable capping). A single viral 10.0
  // outlier therefore cannot dominate a low-authority SERP.
  const winsorized = winsorizedRankWeightedMean(
    oprRows.map((row) => ({ rank: row.rank, value: row.value })),
    OPR_WINSOR_FLOOR,
  );
  const authorityComponent01 = round4(oprTransform(winsorized ?? 0));
  return {
    ...shared,
    experimentalScore: round2(
      0.55 * serpScore + 0.45 * (100 * authorityComponent01),
    ),
    domainAuthorityComponent01: authorityComponent01,
    executionEligibility: "authorized_research_evaluation" as const,
    abstained: false,
    abstentionReason: null,
  };
}

export function evaluateNativeKdV2(rawInput: NativeKdV2Input) {
  const input = nativeKdV2InputSchema.parse(rawInput);
  const validRows = input.items.filter((item) => item.url.trim().length > 0);
  const pageRows = validRows.filter(
    (row) =>
      Boolean(row.pageStructure) && row.pageStructure?.wordCount !== null,
  );
  const serpCoverage01 = rankWeightedCoverage(validRows);
  const pageCoverage01 = rankWeightedCoverage(pageRows);
  const evidenceCoverage01 = round4(
    0.5 * serpCoverage01 + 0.5 * pageCoverage01,
  );
  const abstentionReason: NativeKdAbstentionReason | null =
    validRows.length < 5 || serpCoverage01 < 0.45
      ? "ABSTAIN_INSUFFICIENT_SERP_EVIDENCE"
      : pageRows.length < 2
        ? "ABSTAIN_INSUFFICIENT_PAGE_EVIDENCE"
        : pageCoverage01 < 0.35
          ? "ABSTAIN_LOW_PAGE_STRUCTURE_COVERAGE"
          : null;
  const abstained = abstentionReason !== null;
  const features = computeSerpFeatures(input, validRows, null);
  const blended = blendSerpFeatures(features);
  const experimentalScore = abstained ? null : blended.score;
  const contributions = abstained
    ? blended.contributions.map((entry) => ({
        ...entry,
        effectiveWeight: 0,
        weightedPoints: 0,
      }))
    : blended.contributions;
  const intentCoverage =
    validRows.length > 0
      ? validRows.filter((row) => resolveItemIntent(row) !== null).length /
        validRows.length
      : 0;
  const deviceFactor =
    input.serperDeviceProvenance === "default_unverified_no_device_param"
      ? 0.5
      : 1;
  const evidenceConfidence01 = round4(
    clamp01(
      0.45 * serpCoverage01 +
        0.35 * pageCoverage01 +
        0.1 * intentCoverage +
        0.1 * deviceFactor,
    ),
  );
  return {
    keyword: input.keyword,
    versions: {
      serpOnly: NATIVE_KD_SERP_V2_VERSION,
      oprEnhanced: NATIVE_KD_OPR_V2_VERSION,
    },
    isExperimental: true as const,
    isValidatedKd: false as const,
    calibrated: false as const,
    weightsAreTransparentPriors: true as const,
    weightsNeverFittedToStageA: true as const,
    engineCState: ENGINE_C_PIN,
    inputProvenance: {
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      declaredIntent: input.declaredIntent,
      serpObservedAt: input.serpObservedAt,
      serperDeviceProvenance: input.serperDeviceProvenance,
      oprAsOf: input.oprAsOf,
      oprDerivedUseAuthorized: input.oprDerivedUseAuthorized,
    },
    serpV2: {
      version: NATIVE_KD_SERP_V2_VERSION,
      experimentalScore,
      abstained,
      abstentionReason,
      weightSum01: blended.weightSum,
      featureValues: features,
      contributions,
      validRowCount: validRows.length,
      pageStructureRowCount: pageRows.length,
      rankWeightedSerpCoverage01: serpCoverage01,
      rankWeightedPageCoverage01: pageCoverage01,
      rankWeightedEvidenceCoverage01: evidenceCoverage01,
      evidenceCompleteness01: evidenceCoverage01,
      evidenceConfidence01,
      confidenceExplanation: CONFIDENCE_EXPLANATION,
      missingnessSensitivity: buildMissingnessSensitivity(
        input,
        validRows,
        experimentalScore,
      ),
    },
    serpClickOpportunityPressure: evaluateSerpClickOpportunityPressure(
      input.serpFeatureProvenance,
    ),
    oprEnhancedV2: evaluateOprEnhancedV2(
      input,
      validRows,
      experimentalScore,
      abstained,
    ),
  };
}
