/**
 * Raw score computation helpers for the three Phase 5B scoring candidates
 * (`phase-5b-candidates.ts`).
 */
import {
  clamp01,
  clamp0To100,
  quantile,
  rankDecayWeightedMean,
  round2,
  round4,
  scaleLogPressure01,
  scoreTitleQueryAlignment,
} from "./phase-5b-math";
import type {
  Phase5bCandidateId,
  Phase5bFeatureContribution,
  Phase5bFeatureExtractionReport,
} from "./phase-5b-types";

export function computeCandidateRawScore(
  candidateId: Phase5bCandidateId,
  features: Phase5bFeatureExtractionReport,
  keyword: string,
): {
  rawScore: number;
  scoringContributions: Phase5bFeatureContribution[];
} {
  const pageVals = features.competitors
    .filter((c) => c.hasVerifiedPageScope && c.inlinkRank !== null)
    .map((c) => scaleLogPressure01(c.inlinkRank!, 100));
  const domainVals = features.competitors
    .filter((c) => c.domainInlinkRank !== null)
    .map((c) => scaleLogPressure01(c.domainInlinkRank!, 100));
  const refVals = features.competitors
    .filter((c) => c.hasVerifiedPageScope && c.refDomains !== null)
    .map((c) => scaleLogPressure01(c.refDomains!, 10_000));

  const titleOverlap = features.titleRelevance.meanTokenOverlapRatio ?? 0;
  const weakAll = features.weakCompetitorEvidence.weakShare ?? 0;
  const weakTop5 = features.weakCompetitorEvidence.top5WeakShare ?? weakAll;

  if (candidateId === "weighted_additive_v1") {
    const pageP = features.pageLevelLinkStrength.rankWeightedPressure01 ?? 0;
    const domainP = features.domainLevelLinkStrength.normalizedPressure01 ?? 0;
    const domainComponent = 0.4 * domainP + 0.6 * Math.max(0, domainP - pageP);
    const refP = features.referringDomainDistribution.normalizedPressure01 ?? 0;

    const cPage = 45 * pageP;
    const cDom = 20 * domainComponent;
    const cRef = 25 * refP;
    const cTitle = 10 * titleOverlap;
    const cWeak = -15 * weakAll;
    return {
      rawScore: clamp0To100(cPage + cDom + cRef + cTitle + cWeak),
      scoringContributions: [
        {
          group: "page_level_link_strength",
          weightOrRole: "weight=0.45 (rank-weighted)",
          rawSummary: `rankWeightedILR=${features.pageLevelLinkStrength.rankWeightedMean ?? "null"}`,
          normalizedSignal01: round4(pageP),
          scoreContributionPoints: round2(cPage),
          directionNote: "Primary verified page authority barrier.",
        },
        {
          group: "domain_level_link_strength",
          weightOrRole: "weight=0.20 (marginal overhang)",
          rawSummary: `medianDomainILR=${features.domainLevelLinkStrength.median ?? "null"}`,
          normalizedSignal01: round4(domainComponent),
          scoreContributionPoints: round2(cDom),
          directionNote:
            "Captures incremental domain overhang beyond page strength without double counting.",
        },
        {
          group: "referring_domain_distribution",
          weightOrRole: "weight=0.25 (median log1p)",
          rawSummary: `medianRefDomains=${features.referringDomainDistribution.medianRaw ?? "null"}`,
          normalizedSignal01: round4(refP),
          scoreContributionPoints: round2(cRef),
          directionNote: "Outlier-compressed median referring domain breadth.",
        },
        {
          group: "title_relevance",
          weightOrRole: "weight=0.10 (token overlap)",
          rawSummary: `meanTokenOverlap=${features.titleRelevance.meanTokenOverlapRatio ?? "null"}`,
          normalizedSignal01: round4(titleOverlap),
          scoreContributionPoints: round2(cTitle),
          directionNote:
            "Arabic-aware SERP targeting alignment (exact titles alone insufficient).",
        },
        {
          group: "weak_competitor_evidence",
          weightOrRole: "weight=-0.15 (relief)",
          rawSummary: `verifiedWeak=${features.weakCompetitorEvidence.weakCount}/${features.weakCompetitorEvidence.verifiedEvaluatedCount}`,
          normalizedSignal01: round4(weakAll),
          scoreContributionPoints: round2(cWeak),
          directionNote:
            "Bounded downward adjustment for verified multi-metric weak competitors.",
        },
      ],
    };
  }

  if (candidateId === "quantile_pressure_v1") {
    const q25Page = quantile(pageVals, 0.25) ?? 0;
    const medPage = quantile(pageVals, 0.5) ?? 0;
    const pageQ = 0.45 * q25Page + 0.55 * medPage;
    const medDom = quantile(domainVals, 0.5) ?? 0;
    const q75Dom = quantile(domainVals, 0.75) ?? medDom;
    const domQ = 0.6 * medDom + 0.4 * q75Dom;
    const medRef = quantile(refVals, 0.5) ?? 0;
    const q75Ref = quantile(refVals, 0.75) ?? medRef;
    const refQ = 0.65 * medRef + 0.35 * q75Ref;

    const cPage = 50 * pageQ;
    const cDom = 22 * domQ;
    const cRef = 20 * refQ;
    const cTitle = 8 * titleOverlap;
    const cWeak = -14 * weakAll;
    return {
      rawScore: clamp0To100(cPage + cDom + cRef + cTitle + cWeak),
      scoringContributions: [
        {
          group: "page_level_link_strength",
          weightOrRole: "weight=0.50 (Q25/Q50 barrier)",
          rawSummary: `Q25=${features.pageLevelLinkStrength.q25 ?? "null"}, med=${features.pageLevelLinkStrength.median ?? "null"}`,
          normalizedSignal01: round4(pageQ),
          scoreContributionPoints: round2(cPage),
          directionNote:
            "Weakest-quartile & median page threshold resists #1 spike dominance.",
        },
        {
          group: "domain_level_link_strength",
          weightOrRole: "weight=0.22 (Q50/Q75 environment)",
          rawSummary: `medDomain=${features.domainLevelLinkStrength.median ?? "null"}, Q75=${features.domainLevelLinkStrength.q75 ?? "null"}`,
          normalizedSignal01: round4(domQ),
          scoreContributionPoints: round2(cDom),
          directionNote:
            "Domain authority entrenchment across top half of SERP.",
        },
        {
          group: "referring_domain_distribution",
          weightOrRole: "weight=0.20 (Q50/Q75 log1p)",
          rawSummary: `medRef=${features.referringDomainDistribution.medianRaw ?? "null"}, Q75=${features.referringDomainDistribution.q75Raw ?? "null"}`,
          normalizedSignal01: round4(refQ),
          scoreContributionPoints: round2(cRef),
          directionNote:
            "Quantile link distribution caps extreme upper anomalies cleanly.",
        },
        {
          group: "title_relevance",
          weightOrRole: "weight=0.08",
          rawSummary: `meanTokenOverlap=${features.titleRelevance.meanTokenOverlapRatio ?? "null"}`,
          normalizedSignal01: round4(titleOverlap),
          scoreContributionPoints: round2(cTitle),
          directionNote: "Supporting Arabic-aware query alignment.",
        },
        {
          group: "weak_competitor_evidence",
          weightOrRole: "weight=-0.14 (relief)",
          rawSummary: `weakShare=${features.weakCompetitorEvidence.weakShare ?? "null"}`,
          normalizedSignal01: round4(weakAll),
          scoreContributionPoints: round2(cWeak),
          directionNote:
            "Quantile barrier reduction when verified weak competitors hold spots.",
        },
      ],
    };
  }

  // rank_aware_weak_adjusted_v1
  const rankPage = features.pageLevelLinkStrength.rankWeightedPressure01 ?? 0;
  const rankDomain =
    rankDecayWeightedMean(
      features.competitors
        .filter((c) => c.domainInlinkRank !== null)
        .map((c) => ({
          rank: c.bestRank,
          value: scaleLogPressure01(c.domainInlinkRank!, 100),
        })),
    ) ?? 0;
  const domainResidual =
    0.45 * rankDomain + 0.55 * Math.max(0, rankDomain - rankPage);
  const rankWinsorRef =
    features.referringDomainDistribution.rankWeightedWinsorizedPressure01 ?? 0;
  const rankTitle =
    rankDecayWeightedMean(
      features.competitors
        .filter((c) => Boolean(c.title))
        .map((c) => ({
          rank: c.bestRank,
          value: scoreTitleQueryAlignment(keyword, c.title).tokenOverlapRatio,
        })),
    ) ?? titleOverlap;
  const weightedWeak = clamp01(0.65 * weakTop5 + 0.35 * weakAll);

  const cPage = 46 * rankPage;
  const cDom = 20 * domainResidual;
  const cRef = 26 * rankWinsorRef;
  const cTitle = 8 * rankTitle;
  const cWeak = -18 * weightedWeak;
  return {
    rawScore: clamp0To100(cPage + cDom + cRef + cTitle + cWeak),
    scoringContributions: [
      {
        group: "page_level_link_strength",
        weightOrRole: "weight=0.46 (inverse-log2 rank decay)",
        rawSummary: `rankWeightedILR=${features.pageLevelLinkStrength.rankWeightedMean ?? "null"}`,
        normalizedSignal01: round4(rankPage),
        scoreContributionPoints: round2(cPage),
        directionNote:
          "Weights top #1-#5 ranking positions higher than #6-#10.",
      },
      {
        group: "domain_level_link_strength",
        weightOrRole: "weight=0.20 (rank-decay non-redundant)",
        rawSummary: `rankWeightedDomain=${features.domainLevelLinkStrength.rankWeightedMean ?? "null"}`,
        normalizedSignal01: round4(domainResidual),
        scoreContributionPoints: round2(cDom),
        directionNote:
          "Rank-weighted domain support avoiding full correlation double count.",
      },
      {
        group: "referring_domain_distribution",
        weightOrRole: "weight=0.26 (Winsorized rank decay)",
        rawSummary: `medianRef=${features.referringDomainDistribution.medianRaw ?? "null"}`,
        normalizedSignal01: round4(rankWinsorRef),
        scoreContributionPoints: round2(cRef),
        directionNote:
          "IQR-Winsorized before rank-decay aggregation so #1 spikes cannot hijack the SERP score.",
      },
      {
        group: "title_relevance",
        weightOrRole: "weight=0.08 (rank-weighted)",
        rawSummary: `rankTitleOverlap=${round4(rankTitle)}`,
        normalizedSignal01: round4(rankTitle),
        scoreContributionPoints: round2(cTitle),
        directionNote: "Top-rank intent/topic focus weighted by position.",
      },
      {
        group: "weak_competitor_evidence",
        weightOrRole: "weight=-0.18 (top-5 emphasis)",
        rawSummary: `top5Weak=${weakTop5}, allWeak=${weakAll}`,
        normalizedSignal01: round4(weightedWeak),
        scoreContributionPoints: round2(cWeak),
        directionNote: "Prioritizes verified weak openings inside ranks #1-#5.",
      },
    ],
  };
}
