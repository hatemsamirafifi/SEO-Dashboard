/**
 * Section 9 — Offline Native KD Research Readiness Contract (Open Page Rank +
 * First-Party / Open SERP Signals).
 *
 * Strictly offline feature-contract builder:
 * - Zero live API calls, zero Mangools training labels, zero KGR conflation.
 * - Keeps Engine C pinned `inactive_blocked` (`activationAllowed: false`,
 *   `numericKd: null`, `calibrated: false`).
 * - Separates domain-level OPR (`open_page_rank` + orthogonalized `globalRank` /
 *   residual breadth) from page-level structural evidence so correlated OPR
 *   and authority-weighted `referring_domains` are never double-counted.
 * - Preserves release cadence (`asOf`) independently from SERP observation time
 *   without misapplying the 24-hour SERP-to-backlink skew rule to monthly
 *   Common Crawl graph releases.
 */
import { z } from "zod";
import { normalizeOpenPageRankTarget } from "@/server/lib/openpagerank/normalize";
import {
  clamp01,
  equalMean,
  quantile,
  rankDecayWeightedMean,
  round4,
  scaleLogPressure01,
  scoreTitleQueryAlignment,
} from "./phase-5b-math";
import { normalizeUrlEvidenceKey } from "./url-normalizer";

export const oprSerpCompetitorFeatureInputSchema = z.object({
  rank: z.number().int().min(1).max(20),
  url: z.string().nullable(),
  title: z.string().nullable().optional(),
  openPageRank: z.number().min(0).max(10).nullable(),
  globalRank: z.number().int().min(1).nullable(),
  authorityWeightedReferringDomains: z.number().int().min(0).nullable(),
  found: z.boolean(),
  authorityScope: z.enum(["registered_domain", "subdomain_host"]),
  pageStructuralSignals: z
    .object({
      internalLinkDepth: z.number().int().min(0).nullable().optional(),
      wordCount: z.number().int().min(0).nullable().optional(),
      hasExactQueryInH1: z.boolean().nullable().optional(),
    })
    .optional(),
});

export const oprNativeKdReadinessInputSchema = z.object({
  keyword: z.string().min(1),
  locationCode: z.number().int().positive(),
  languageCode: z.string().min(2),
  device: z.enum(["desktop", "mobile"]),
  serpObservedAt: z.string().min(1).nullable(),
  oprAsOf: z.string().min(1).nullable(),
  items: z.array(oprSerpCompetitorFeatureInputSchema),
  firstPartyOutcomes: z
    .object({
      gscImpressions: z.number().int().min(0).nullable().optional(),
      gscClicks: z.number().int().min(0).nullable().optional(),
      gscAvgPosition: z.number().min(1).nullable().optional(),
      rankTrackingBestPosition: z.number().int().min(1).nullable().optional(),
    })
    .optional(),
});

export type OprNativeKdReadinessInput = z.input<
  typeof oprNativeKdReadinessInputSchema
>;

export type OprNativeKdFeatureContract = {
  contractVersion: "opr-native-kd-readiness-v1";
  offlineOnly: true;
  engineCState: {
    status: "inactive_blocked";
    activationAllowed: false;
    numericKd: null;
    calibrated: false;
  };
  guards: {
    mangoolsTrainingLabelsExcluded: true;
    kgrKeptSeparate: true;
    domainOprNeverTreatedAsPageAuthority: true;
    correlatedOprAndWeightedRefDomainsOrthogonalized: true;
    monthlyOprReleaseTrackedSeparatelyFromSerpTimestamp: true;
  };
  provenance: {
    keyword: string;
    locationCode: number;
    languageCode: string;
    device: "desktop" | "mobile";
    serpObservedAt: string | null;
    oprAsOf: string | null;
  };
  features: {
    domainOpr: {
      foundCount: number;
      missingCount: number;
      coveragePct: number;
      medianOpr: number | null;
      rankWeightedOprPressure01: number | null;
    };
    globalRankSignal: {
      rankWeightedInverseLogRank01: number | null;
      medianGlobalRank: number | null;
    };
    orthogonalWeightedBreadthResidual01: number | null;
    serpStructure: {
      organicCount: number;
      rootUrlCount: number;
      deepPageUrlCount: number;
      rootUrlShare01: number | null;
    };
    arabicTitleRelevance: {
      meanTokenOverlapRatio: number | null;
      rankWeightedTokenOverlapRatio: number | null;
    };
    domainDiversity: {
      uniqueRegisteredDomains: number;
      domainConcentrationRatio: number | null;
    };
    pageLevelStructuralEvidence: {
      verifiedPageRowsWithStructure: number;
      meanWordCount: number | null;
      note: "Strictly page-level crawl structure; isolated from domain-level OPR.";
    };
    firstPartyOutcomes: {
      hasGscOutcome: boolean;
      hasRankTrackingOutcome: boolean;
      gscImpressions: number | null;
      gscClicks: number | null;
      gscAvgPosition: number | null;
      rankTrackingBestPosition: number | null;
    };
  };
};

/**
 * Computes an orthogonalized domain-link breadth residual so `referring_domains`
 * (which is already combined into `open_page_rank` per OPR methodology) is
 * never double-counted alongside `open_page_rank`.
 */
function computeBreadthResidual01(
  oprScore: number,
  weightedRefDomains: number,
): number {
  const oprNorm = clamp01(oprScore / 10);
  const refNorm = scaleLogPressure01(weightedRefDomains, 10_000);
  // Excess breadth only above the rank pressure implied by OPR itself.
  return round4(Math.max(0, refNorm - oprNorm));
}

export function buildOprNativeKdReadinessContract(
  rawInput: OprNativeKdReadinessInput,
): OprNativeKdFeatureContract {
  const input = oprNativeKdReadinessInputSchema.parse(rawInput);

  const validItems = input.items.filter((i) => i.url !== null);
  const foundOprEntries = input.items.filter(
    (i) => i.found && typeof i.openPageRank === "number",
  );
  const oprScores = foundOprEntries.map((i) => i.openPageRank!);
  const rankWeightedOpr = rankDecayWeightedMean(
    foundOprEntries.map((i) => ({
      rank: i.rank,
      value: clamp01(i.openPageRank! / 10),
    })),
  );

  const rankEntries = input.items.filter(
    (i) => i.found && typeof i.globalRank === "number",
  );
  const medianGlobalRank = quantile(
    rankEntries.map((i) => i.globalRank!),
    0.5,
  );
  const rankWeightedGlobal = rankDecayWeightedMean(
    rankEntries.map((i) => ({
      rank: i.rank,
      value: clamp01(1 - Math.log10(Math.max(1, i.globalRank!)) / 9),
    })),
  );

  const residualEntries = input.items.filter(
    (i) =>
      i.found &&
      typeof i.openPageRank === "number" &&
      typeof i.authorityWeightedReferringDomains === "number",
  );
  const breadthResidual = rankDecayWeightedMean(
    residualEntries.map((i) => ({
      rank: i.rank,
      value: computeBreadthResidual01(
        i.openPageRank!,
        i.authorityWeightedReferringDomains!,
      ),
    })),
  );

  let rootUrlCount = 0;
  let deepPageUrlCount = 0;
  const uniqueRegistered = new Set<string>();
  const titleOverlaps: Array<{ rank: number; value: number }> = [];

  for (const item of input.items) {
    const urlNorm = normalizeUrlEvidenceKey(item.url);
    if (urlNorm.valid) {
      if (urlNorm.urlKind === "root_url") rootUrlCount += 1;
      else deepPageUrlCount += 1;
    }
    if (item.url) {
      const targetNorm = normalizeOpenPageRankTarget(item.url);
      if (targetNorm.registeredDomain) {
        uniqueRegistered.add(targetNorm.registeredDomain);
      }
    }
    if (item.title) {
      const align = scoreTitleQueryAlignment(input.keyword, item.title);
      titleOverlaps.push({ rank: item.rank, value: align.tokenOverlapRatio });
    }
  }

  const structuredRows = input.items.filter(
    (i) => typeof i.pageStructuralSignals?.wordCount === "number",
  );
  const meanWordCount = equalMean(
    structuredRows.map((i) => i.pageStructuralSignals!.wordCount!),
  );

  return {
    contractVersion: "opr-native-kd-readiness-v1",
    offlineOnly: true,
    engineCState: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
      calibrated: false,
    },
    guards: {
      mangoolsTrainingLabelsExcluded: true,
      kgrKeptSeparate: true,
      domainOprNeverTreatedAsPageAuthority: true,
      correlatedOprAndWeightedRefDomainsOrthogonalized: true,
      monthlyOprReleaseTrackedSeparatelyFromSerpTimestamp: true,
    },
    provenance: {
      keyword: input.keyword,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      device: input.device,
      serpObservedAt: input.serpObservedAt,
      oprAsOf: input.oprAsOf,
    },
    features: {
      domainOpr: {
        foundCount: foundOprEntries.length,
        missingCount: input.items.length - foundOprEntries.length,
        coveragePct:
          input.items.length > 0
            ? round4((foundOprEntries.length / input.items.length) * 100)
            : 0,
        medianOpr: quantile(oprScores, 0.5),
        rankWeightedOprPressure01:
          rankWeightedOpr !== null ? round4(rankWeightedOpr) : null,
      },
      globalRankSignal: {
        rankWeightedInverseLogRank01:
          rankWeightedGlobal !== null ? round4(rankWeightedGlobal) : null,
        medianGlobalRank,
      },
      orthogonalWeightedBreadthResidual01:
        breadthResidual !== null ? round4(breadthResidual) : null,
      serpStructure: {
        organicCount: validItems.length,
        rootUrlCount,
        deepPageUrlCount,
        rootUrlShare01:
          validItems.length > 0
            ? round4(rootUrlCount / validItems.length)
            : null,
      },
      arabicTitleRelevance: {
        meanTokenOverlapRatio:
          titleOverlaps.length > 0
            ? round4(equalMean(titleOverlaps.map((t) => t.value)) ?? 0)
            : null,
        rankWeightedTokenOverlapRatio:
          titleOverlaps.length > 0
            ? round4(rankDecayWeightedMean(titleOverlaps) ?? 0)
            : null,
      },
      domainDiversity: {
        uniqueRegisteredDomains: uniqueRegistered.size,
        domainConcentrationRatio:
          validItems.length > 0
            ? round4(uniqueRegistered.size / validItems.length)
            : null,
      },
      pageLevelStructuralEvidence: {
        verifiedPageRowsWithStructure: structuredRows.length,
        meanWordCount: meanWordCount !== null ? round4(meanWordCount) : null,
        note: "Strictly page-level crawl structure; isolated from domain-level OPR.",
      },
      firstPartyOutcomes: {
        hasGscOutcome:
          input.firstPartyOutcomes?.gscImpressions != null ||
          input.firstPartyOutcomes?.gscAvgPosition != null,
        hasRankTrackingOutcome:
          input.firstPartyOutcomes?.rankTrackingBestPosition != null,
        gscImpressions: input.firstPartyOutcomes?.gscImpressions ?? null,
        gscClicks: input.firstPartyOutcomes?.gscClicks ?? null,
        gscAvgPosition: input.firstPartyOutcomes?.gscAvgPosition ?? null,
        rankTrackingBestPosition:
          input.firstPartyOutcomes?.rankTrackingBestPosition ?? null,
      },
    },
  };
}
