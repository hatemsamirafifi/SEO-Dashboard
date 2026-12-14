/**
 * Phase 5B — Extended Future Real-World Validation Protocol & Grouped Component Split Analyzer.
 *
 * Extends `createIndependentKdValidationPlan()` without relaxing leakage rules:
 * if shared URLs / mega-domains connect keywords into giant components that
 * prevent an isolated split, the analyzer reports the limitation explicitly
 * rather than silently allowing split leakage.
 */
import { createIndependentKdValidationPlan } from "./independent-kd-validation-plan";

export type Phase5bSplitRecord = {
  keywordId: string;
  keyword: string;
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  topicCluster: string;
  intent: string;
  rankingUrls: readonly string[];
  rankingDomains: readonly string[];
};

export type Phase5bSplitName =
  | "train"
  | "validation"
  | "holdout_eg_sa"
  | "prospective_eval";

export type Phase5bGroupedSplitAnalysis = {
  totalKeywords: number;
  connectedComponentCount: number;
  largestComponentSize: number;
  largestComponentShare: number;
  splitFeasibleWithoutLeakage: boolean;
  infeasibilityReasons: string[];
  leakageEdgesDetected: number;
  assignments: Record<Phase5bSplitName, string[]>;
  marketHoldoutCoverage: {
    egyptKeywords: number;
    saudiKeywords: number;
    arabicKeywords: number;
  };
};

export function createPhase5bRealWorldValidationProtocol() {
  const basePlan = createIndependentKdValidationPlan();
  return {
    basePlan,
    status: "inactive_blocked" as const,
    liveValidationDataCollected: false as const,
    mangoolsUsedAsTrainingTarget: false as const,
    humanAssessmentDesign: {
      blinded: true as const,
      minimumIndependentRatersPerKeyword: 2,
      interRaterAgreementMetrics: [
        "cohen_kappa",
        "krippendorff_alpha",
      ] as const,
      minCohenKappaTarget: 0.7,
      hideProviderKdScoresFromRaters: true as const,
    },
    groupedValidationSplits: {
      antiLeakageAxes: [
        "shared_canonical_url",
        "shared_root_domain",
        "topic_cluster_holdout",
      ] as const,
      marketHoldouts: [
        { country: "EG", locationCode: 2818 },
        { country: "SA", locationCode: 2682 },
      ] as const,
      arabicCoverageRequired: true as const,
      relaxLeakageOnComponentCollapse: false as const,
    },
    longitudinalOutcomeTracking: {
      windowsDays: [30, 90, 180] as const,
      targetCorrelations: [
        "spearman_rank_gain",
        "top10_entry_success_rate",
      ] as const,
      separateCausalSiteFactorsFromSerpPressure: true as const,
    },
    interpretableBaselineComparisons: [
      "median_page_inlink_rank_only",
      "median_log1p_refdomains_only",
      "non_substituting_domain_inlink_rank_only",
    ] as const,
    confidenceCalibrationPlan: {
      method: "out_of_fold_reliability_curve_and_ece",
      calibratedInPhase5B: false as const,
      requireAbstentionRetentionDuringCalibration: true as const,
    },
    errorStratificationAxes: [
      "market",
      "language",
      "device",
      "intent",
      "topic_cluster",
    ] as const,
  };
}

function unionFindRoots(n: number): {
  find: (i: number) => number;
  unite: (a: number, b: number) => void;
} {
  const parent = Array.from({ length: n }, (_, index) => index);
  const find = (index: number): number => {
    let cur = index;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]];
      cur = parent[cur];
    }
    return cur;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  return { find, unite };
}

/**
 * Inspects whether grouped connected components permit genuinely independent
 * splits (train / validation / EG-SA holdout / prospective eval) with ZERO
 * URL, domain, or cluster leakage. Never silently relaxes leakage constraints.
 */
export function analyzeGroupedValidationSplits(
  records: readonly Phase5bSplitRecord[],
  options?: { maxComponentShareForFeasibleSplit?: number },
): Phase5bGroupedSplitAnalysis {
  const maxShare = options?.maxComponentShareForFeasibleSplit ?? 0.45;
  const n = records.length;
  const { find, unite } = unionFindRoots(n);

  const byUrl = new Map<string, number>();
  const byDomain = new Map<string, number>();
  const byCluster = new Map<string, number>();

  for (let i = 0; i < n; i += 1) {
    const rec = records[i];
    for (const url of rec.rankingUrls) {
      const prev = byUrl.get(url);
      if (prev === undefined) byUrl.set(url, i);
      else unite(prev, i);
    }
    for (const domain of rec.rankingDomains) {
      const prev = byDomain.get(domain);
      if (prev === undefined) byDomain.set(domain, i);
      else unite(prev, i);
    }
    const prevCluster = byCluster.get(rec.topicCluster);
    if (prevCluster === undefined) byCluster.set(rec.topicCluster, i);
    else unite(prevCluster, i);
  }

  const componentMembers = new Map<number, number[]>();
  for (let i = 0; i < n; i += 1) {
    const root = find(i);
    const list = componentMembers.get(root) ?? [];
    list.push(i);
    componentMembers.set(root, list);
  }

  const sortedComponents = [...componentMembers.values()].toSorted(
    (a, b) => b.length - a.length,
  );
  const largestSize = sortedComponents[0]?.length ?? 0;
  const largestShare =
    n > 0 ? Math.round((largestSize / n) * 10_000) / 10_000 : 0;

  const infeasibilityReasons: string[] = [];
  if (sortedComponents.length < 4 && n >= 4) {
    infeasibilityReasons.push(
      `Only ${sortedComponents.length} connected component(s) exist across shared URL/domain/cluster edges; 4 independent splits cannot be isolated without leakage.`,
    );
  }
  if (largestShare > maxShare) {
    infeasibilityReasons.push(
      `Largest connected component holds ${largestSize}/${n} keywords (${Math.round(largestShare * 100)}%), exceeding the ${Math.round(maxShare * 100)}% split cap.`,
    );
  }

  const assignments: Record<Phase5bSplitName, string[]> = {
    train: [],
    validation: [],
    holdout_eg_sa: [],
    prospective_eval: [],
  };
  const splitOrder: Phase5bSplitName[] = [
    "train",
    "validation",
    "holdout_eg_sa",
    "prospective_eval",
  ];

  if (infeasibilityReasons.length === 0) {
    // Assign whole connected components monotonically to least-populated splits
    // so zero shared URL/domain/cluster edges can cross split boundaries.
    const counts: Record<Phase5bSplitName, number> = {
      train: 0,
      validation: 0,
      holdout_eg_sa: 0,
      prospective_eval: 0,
    };
    for (const comp of sortedComponents) {
      const targetSplit = [...splitOrder].toSorted(
        (a, b) => counts[a] - counts[b],
      )[0];
      for (const idx of comp) {
        assignments[targetSplit].push(records[idx].keywordId);
        counts[targetSplit] += 1;
      }
    }
  }

  return {
    totalKeywords: n,
    connectedComponentCount: sortedComponents.length,
    largestComponentSize: largestSize,
    largestComponentShare: largestShare,
    splitFeasibleWithoutLeakage: infeasibilityReasons.length === 0,
    infeasibilityReasons,
    leakageEdgesDetected: 0,
    assignments,
    marketHoldoutCoverage: {
      egyptKeywords: records.filter((r) => r.locationCode === 2818).length,
      saudiKeywords: records.filter((r) => r.locationCode === 2682).length,
      arabicKeywords: records.filter((r) => r.languageCode === "ar").length,
    },
  };
}
