/**
 * Phase 5B — Feature Group Extraction Helpers for Groups A–D (Link Strength &
 * Weak Competitor Opportunities) (`phase-5b-feature-groups.ts`).
 */
import {
  quantile,
  rankDecayWeightedMean,
  round2,
  round4,
  scaleLogPressure01,
  winsorizedRankWeightedMean,
} from "./phase-5b-math";
import type {
  Phase5bDeduplicatedCompetitor,
  Phase5bFeatureExtractionReport,
  Phase5bWeakOpportunity,
} from "./phase-5b-types";

const PAGE_SCALE_CAP = 100;
const DOMAIN_SCALE_CAP = 100;
const REFDOMAINS_SCALE_CAP = 10_000;
const HIGH_AUTHORITY_DOMAIN_THRESHOLD = 60;
const WEAK_PAGE_INLINK_MAX = 15;
const WEAK_DOMAIN_INLINK_MAX = 25;
const WEAK_REFDOMAINS_MAX = 3;

export function summarizeLinkAndWeakGroups(
  competitors: readonly Phase5bDeduplicatedCompetitor[],
): Pick<
  Phase5bFeatureExtractionReport,
  | "pageLevelLinkStrength"
  | "domainLevelLinkStrength"
  | "referringDomainDistribution"
  | "weakCompetitorEvidence"
> {
  const uniqueCount = competitors.length;

  // Group A: Page-level InLink Rank (strictly verified page scope; numeric 0 != null).
  const pageObs = competitors.filter(
    (c) => c.hasVerifiedPageScope && c.inlinkRank !== null,
  );
  const pageValues = pageObs.map((c) => c.inlinkRank!);
  const pageMed = quantile(pageValues, 0.5);
  const pageQ25 = quantile(pageValues, 0.25);
  const pageQ75 = quantile(pageValues, 0.75);
  const pageWeighted = rankDecayWeightedMean(
    pageObs.map((c) => ({ rank: c.bestRank, value: c.inlinkRank! })),
  );
  const pageWeightedPressure = rankDecayWeightedMean(
    pageObs.map((c) => ({
      rank: c.bestRank,
      value: scaleLogPressure01(c.inlinkRank!, PAGE_SCALE_CAP),
    })),
  );

  // Group B: Domain-level InLink Rank (never fills missing page ILR).
  const domainObs = competitors.filter((c) => c.domainInlinkRank !== null);
  const domainValues = domainObs.map((c) => c.domainInlinkRank!);
  const domainMed = quantile(domainValues, 0.5);
  const domainQ25 = quantile(domainValues, 0.25);
  const domainQ75 = quantile(domainValues, 0.75);
  const domainWeighted = rankDecayWeightedMean(
    domainObs.map((c) => ({ rank: c.bestRank, value: c.domainInlinkRank! })),
  );
  const domainGapValues = competitors
    .filter(
      (c) =>
        c.hasVerifiedPageScope &&
        c.inlinkRank !== null &&
        c.domainInlinkRank !== null,
    )
    .map((c) => c.domainInlinkRank! - c.inlinkRank!);
  const domainGapMed = quantile(domainGapValues, 0.5);
  const uniqueDomainBestStrength = new Map<string, number>();
  for (const comp of domainObs) {
    const prev = uniqueDomainBestStrength.get(comp.rootDomain);
    if (prev === undefined || comp.domainInlinkRank! > prev) {
      uniqueDomainBestStrength.set(comp.rootDomain, comp.domainInlinkRank!);
    }
  }
  const highAuthDomains = [...uniqueDomainBestStrength.values()].filter(
    (v) => v >= HIGH_AUTHORITY_DOMAIN_THRESHOLD,
  ).length;

  // Group C: Referring domains (verified page-level scope only; numeric 0 preserved separately).
  const refObs = competitors.filter(
    (c) => c.hasVerifiedPageScope && c.refDomains !== null,
  );
  const refValues = refObs.map((c) => c.refDomains!);
  const refLogs = refValues.map((v) => Math.log1p(v));
  const refQ25Log = quantile(refLogs, 0.25);
  const refQ75Log = quantile(refLogs, 0.75);
  const refMedLog = quantile(refLogs, 0.5);
  const refMed = quantile(refValues, 0.5);
  const refQ75 = quantile(refValues, 0.75);
  const refWinsorizedP = winsorizedRankWeightedMean(
    refObs.map((c) => ({ rank: c.bestRank, value: c.refDomains! })),
    150,
  );

  // Group D: Verified weak competitor opportunities (requires complete verified metrics).
  const weakEvaluated = competitors.filter(
    (c) =>
      c.hasVerifiedPageScope &&
      c.inlinkRank !== null &&
      c.domainInlinkRank !== null &&
      c.refDomains !== null,
  );
  const opportunities: Phase5bWeakOpportunity[] = [];
  for (const comp of weakEvaluated) {
    if (
      comp.inlinkRank! <= WEAK_PAGE_INLINK_MAX &&
      comp.domainInlinkRank! <= WEAK_DOMAIN_INLINK_MAX &&
      comp.refDomains! <= WEAK_REFDOMAINS_MAX
    ) {
      opportunities.push({
        canonicalUrl: comp.canonicalUrl,
        bestRank: comp.bestRank,
        inlinkRank: comp.inlinkRank!,
        domainInlinkRank: comp.domainInlinkRank!,
        refDomains: comp.refDomains!,
        reason: `Verified weak competitor at rank #${comp.bestRank} (ILR=${comp.inlinkRank}, DomainILR=${comp.domainInlinkRank}, RefDomains=${comp.refDomains})`,
      });
    }
  }
  const top5WeakEvalCount = weakEvaluated.filter((c) => c.bestRank <= 5).length;
  const top5WeakHits = opportunities.filter((opp) => opp.bestRank <= 5).length;

  return {
    pageLevelLinkStrength: {
      verifiedCount: pageObs.length,
      missingCount: competitors.filter(
        (c) => c.hasVerifiedPageScope && c.inlinkRank === null,
      ).length,
      numericZeroCount: pageValues.filter((v) => v === 0).length,
      median: pageMed !== null ? round2(pageMed) : null,
      q25: pageQ25 !== null ? round2(pageQ25) : null,
      q75: pageQ75 !== null ? round2(pageQ75) : null,
      strongest: pageValues.length > 0 ? Math.max(...pageValues) : null,
      weakest: pageValues.length > 0 ? Math.min(...pageValues) : null,
      rankWeightedMean: pageWeighted !== null ? round2(pageWeighted) : null,
      normalizedPressure01:
        pageMed !== null
          ? round4(scaleLogPressure01(pageMed, PAGE_SCALE_CAP))
          : null,
      rankWeightedPressure01:
        pageWeightedPressure !== null ? round4(pageWeightedPressure) : null,
    },
    domainLevelLinkStrength: {
      observedCount: domainObs.length,
      missingCount: uniqueCount - domainObs.length,
      numericZeroCount: domainValues.filter((v) => v === 0).length,
      median: domainMed !== null ? round2(domainMed) : null,
      q25: domainQ25 !== null ? round2(domainQ25) : null,
      q75: domainQ75 !== null ? round2(domainQ75) : null,
      highAuthorityDomainShare:
        uniqueDomainBestStrength.size > 0
          ? round4(highAuthDomains / uniqueDomainBestStrength.size)
          : null,
      medianPageVsDomainGap:
        domainGapMed !== null ? round2(domainGapMed) : null,
      rankWeightedMean: domainWeighted !== null ? round2(domainWeighted) : null,
      normalizedPressure01:
        domainMed !== null
          ? round4(scaleLogPressure01(domainMed, DOMAIN_SCALE_CAP))
          : null,
    },
    referringDomainDistribution: {
      observedCount: refObs.length,
      missingCount: competitors.filter(
        (c) => c.hasVerifiedPageScope && c.refDomains === null,
      ).length,
      verifiedZeroCount: refValues.filter((v) => v === 0).length,
      medianRaw: refMed !== null ? round2(refMed) : null,
      q75Raw: refQ75 !== null ? round2(refQ75) : null,
      medianLog1p: refMedLog !== null ? round4(refMedLog) : null,
      iqrLog1p:
        refQ75Log !== null && refQ25Log !== null
          ? round4(Math.max(0, refQ75Log - refQ25Log))
          : null,
      rankWeightedWinsorizedPressure01:
        refWinsorizedP !== null
          ? round4(scaleLogPressure01(refWinsorizedP, REFDOMAINS_SCALE_CAP))
          : null,
      normalizedPressure01:
        refMed !== null
          ? round4(scaleLogPressure01(refMed, REFDOMAINS_SCALE_CAP))
          : null,
    },
    weakCompetitorEvidence: {
      verifiedEvaluatedCount: weakEvaluated.length,
      weakCount: opportunities.length,
      weakShare:
        weakEvaluated.length > 0
          ? round4(opportunities.length / weakEvaluated.length)
          : null,
      top5WeakShare:
        top5WeakEvalCount > 0 ? round4(top5WeakHits / top5WeakEvalCount) : null,
      opportunities,
      normalizedRelief01:
        weakEvaluated.length > 0
          ? round4(opportunities.length / weakEvaluated.length)
          : null,
    },
  };
}
