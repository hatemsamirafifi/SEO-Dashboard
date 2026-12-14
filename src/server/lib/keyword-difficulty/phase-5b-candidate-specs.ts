/**
 * Phase 5B — Candidate Model Specifications & Metadata.
 *
 * Documents mathematical assumptions, feature transformations, provisional
 * synthetic coefficients, known limitations, and outlier-resistance properties.
 */
import {
  PHASE_5B_EXPERIMENTAL_MODEL_SERIES,
  type Phase5bCandidateId,
} from "./phase-5b-types";

export type Phase5bCandidateSpecification = {
  candidateId: Phase5bCandidateId;
  modelVersion: string;
  label: string;
  mathematicalAssumptions: string[];
  featureTransformations: string[];
  provisionalCoefficients: Record<string, number>;
  knownLimitations: string[];
  outlierResistanceDesign: string;
};

export const PHASE_5B_CANDIDATE_SPECIFICATIONS: Record<
  Phase5bCandidateId,
  Phase5bCandidateSpecification
> = {
  weighted_additive_v1: {
    candidateId: "weighted_additive_v1",
    modelVersion: `${PHASE_5B_EXPERIMENTAL_MODEL_SERIES}/weighted-additive`,
    label: "Robust Weighted Additive Scoring",
    mathematicalAssumptions: [
      "Top-10 competition barrier behaves approximately linearly in log-compressed link strength and rank-decay page pressure.",
      "Domain strength adds marginal barrier only when it exceeds page strength (non-double-counted positive domain overhang).",
      "Verified weak-competitor share exerts bounded downward relief without allowing missing data to trigger relief.",
    ],
    featureTransformations: [
      "Page ILR: rank-weighted log1p pressure in [0, 1) (cap 100).",
      "Domain ILR: 0.40 * medianDomainP + 0.60 * max(0, medianDomainP - rankWeightedPageP).",
      "RefDomains: median log1p pressure in [0, 1) (cap 10,000).",
      "Title relevance: Arabic-aware stem/token overlap mean.",
    ],
    provisionalCoefficients: {
      pageStrengthWeight: 0.45,
      marginalDomainOverhangWeight: 0.2,
      refdomainsBreadthWeight: 0.25,
      titleRelevanceWeight: 0.1,
      weakCompetitorReliefPenalty: -0.15,
    },
    knownLimitations: [
      "Additive compensation can mask a skewed bimodal SERP (e.g., 3 giants + 7 weak pages) compared to quantile gates.",
      "Position changes on RefDomains affect median weakly when >50% of competitors sit below the inflection point.",
    ],
    outlierResistanceDesign:
      "Uses median RefDomains and log1p-asymptotic page/domain pressure instead of arithmetic means.",
  },
  quantile_pressure_v1: {
    candidateId: "quantile_pressure_v1",
    modelVersion: `${PHASE_5B_EXPERIMENTAL_MODEL_SERIES}/quantile-pressure`,
    label: "Quantile-Based Competitor Pressure Scoring",
    mathematicalAssumptions: [
      "Entering the top 10 is governed primarily by the weakest quartile (Q25) and typical (Q50) competitor resistance, while upper-half entrenchment (Q75) caps upside breakthrough.",
      "Order statistics isolate typical SERP toughness from single viral anomaly URLs.",
    ],
    featureTransformations: [
      "Page barrier: 0.45 * Q25(pageP) + 0.55 * Q50(pageP).",
      "Domain barrier: 0.60 * Q50(domainP) + 0.40 * Q75(domainP).",
      "RefDomains barrier: 0.65 * Q50(refP) + 0.35 * Q75(refP).",
      "Title relevance: mean Arabic/Latin token overlap ratio.",
    ],
    provisionalCoefficients: {
      pageQuantileBarrierWeight: 0.5,
      domainQuantileEnvironmentWeight: 0.22,
      refdomainsQuantileWeight: 0.2,
      titleRelevanceWeight: 0.08,
      weakCompetitorReliefPenalty: -0.14,
    },
    knownLimitations: [
      "Order statistics across top-10 unique URLs are insensitive to rank swaps that leave the set of top-10 values unchanged.",
    ],
    outlierResistanceDesign:
      "Upper quartile (Q75) completely caps top-10% viral spikes (e.g., #1 with 10M backlinks leaves Q25/Q50/Q75 bounded).",
  },
  rank_aware_weak_adjusted_v1: {
    candidateId: "rank_aware_weak_adjusted_v1",
    modelVersion: `${PHASE_5B_EXPERIMENTAL_MODEL_SERIES}/rank-aware-weak`,
    label: "Rank-Aware Robust Aggregation with Weak-Competitor Adjustments",
    mathematicalAssumptions: [
      "Higher SERP slots (#1-#5) carry super-linear competitive resistance via inverse-log2 rank decay.",
      "Winsorized rank-weighted RefDomains suppresses extreme viral spikes at #1 while staying sensitive to rank order shifts across #1-#10.",
      "Verified weak competitor openings inside Top 5 lower entry barriers more than openings at ranks #6-#10.",
    ],
    featureTransformations: [
      "Rank decay weights: w(r) = 1 / log2(r + 1) over deduplicated bestRank.",
      "Winsorized RefDomains: per-URL log pressure after upper IQR+median fence clipping.",
      "Rank-weighted title token alignment and weighted weak-competitor blend (0.65 * top5WeakShare + 0.35 * allWeakShare).",
    ],
    provisionalCoefficients: {
      rankDecayPageWeight: 0.46,
      rankDecayWinsorizedRefdomainsWeight: 0.26,
      rankDecayDomainResidualWeight: 0.2,
      rankDecayTitleRelevanceWeight: 0.08,
      weightedWeakCompetitorReliefPenalty: -0.18,
    },
    knownLimitations: [
      "Strongest assumption about inverse-log2 click/barrier decay; empirical decay steepness may differ across EG vs SA mobile SERPs.",
    ],
    outlierResistanceDesign:
      "Combines IQR/median Winsorization before rank-weighted averaging with bounded log1p saturation.",
  },
};
