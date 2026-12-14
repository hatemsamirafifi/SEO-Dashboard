/**
 * Stage A Native SERP KD report + blinded review packets (`candidate_a_only`).
 *
 * Aggregates per-keyword Candidate A results, counterfactual sensitivity, and
 * SERP feature presence into the experimental scoring report, and builds the
 * blinded human-review packet (scores/confidence/contributions excluded).
 * Observed sample statistics are never described as theoretical score limits.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { computeSpearmanRho } from "@/server/lib/keyword-difficulty/phase-5c-human-review";
import { STAGE_A_NATIVE_KD_MANIFEST } from "@/server/lib/keyword-difficulty/stage-a-native-kd-manifest";
import { createStageABlindedReviewPacket } from "@/server/lib/keyword-difficulty/stage-a-validation-harness";
import type { StageAManifestRow } from "@/server/lib/keyword-difficulty/stage-a-native-kd-manifest";
import {
  STAGE_A_APPROVAL_DIGEST_SHA256,
  STAGE_A_MAX_CRAWLER_HTTP_REQUESTS,
  STAGE_A_MAX_SERPER_REQUESTS,
  STAGE_A_MAX_UNIQUE_CRAWL_URLS,
  STAGE_A_ORGANIZATION_ID,
  STAGE_A_PROJECT_ID,
  STAGE_A_SERPER_DEVICE_PROVENANCE,
  STAGE_A_SERPER_ENDPOINT,
  STAGE_A_VALIDATION_STATUS,
  type OrganicItem,
  type SerpCrawlResult,
  type SerperQuotaSnapshot,
} from "./stage-a-live-report-helpers";
import type { KeywordScoringResult } from "./stage-a-live-scoring";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return round2(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function pluck<T>(
  items: readonly T[],
  pick: (item: T) => number | null,
): number[] {
  const out: number[] = [];
  for (const item of items) {
    const value = pick(item);
    if (value !== null) out.push(value);
  }
  return out;
}

function countBy(
  items: readonly KeywordScoringResult[],
  pick: (item: KeywordScoringResult) => boolean,
): number {
  return items.filter(pick).length;
}

export type StageAReportInput = {
  generatedAt: string;
  startedAt: string;
  finishedAt: string;
  databasePath: string;
  accountHash: string | null;
  quotaBefore: SerperQuotaSnapshot;
  serperRun: {
    requestsSent: number;
    creditsReportedTotal: number;
    creditsFallbackCount: number;
    stopped: {
      reason: string;
      httpStatus: number | null;
      keywordId: string | null;
    } | null;
  };
  crawl: SerpCrawlResult;
  keywordResults: readonly KeywordScoringResult[];
};

export function buildStageAReport(input: StageAReportInput) {
  const results = input.keywordResults;
  const observedScores = pluck(results, (result) => result.candidateA.score);
  const titleScores = pluck(
    results,
    (result) => result.baselineTitleRelevance.score,
  );
  const observedMean = mean(observedScores);
  const titleMean = mean(titleScores);
  const pageDeltas = pluck(
    results,
    (result) => result.counterfactuals.withoutPageStructure.delta,
  );
  const crowdingDeltas = pluck(
    results,
    (result) => result.counterfactuals.withoutSerpFeatureCrowding.delta,
  );
  const organicOnlyScores = pluck(
    results,
    (result) => result.counterfactuals.withoutSerpFeatureCrowding.score,
  );
  const withoutPageStructureScores = pluck(
    results,
    (result) => result.counterfactuals.withoutPageStructure.score,
  );
  const paired = results.flatMap((result) =>
    result.candidateA.score !== null &&
    result.baselineTitleRelevance.score !== null
      ? [
          {
            candidate: result.candidateA.score,
            title: result.baselineTitleRelevance.score,
          },
        ]
      : [],
  );

  return {
    script: "run-stage-a-native-serp-pilot",
    planVersion: "stage-a-native-kd-v1",
    executionMode: "candidate_a_only" as const,
    validationStatus: STAGE_A_VALIDATION_STATUS,
    engineCState: {
      status: "inactive_blocked" as const,
      activationAllowed: false as const,
      numericKd: null,
    },
    generatedAt: input.generatedAt,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    approvalDigestSha256: STAGE_A_APPROVAL_DIGEST_SHA256,
    database: {
      path: input.databasePath,
      sqliteEngine: "node:sqlite DatabaseSync",
      busyTimeoutMs: 5000,
    },
    serper: {
      provider: "serper",
      endpoint: STAGE_A_SERPER_ENDPOINT,
      deviceProvenance: STAGE_A_SERPER_DEVICE_PROVENANCE,
      deviceParamSent: false,
      requestsSent: input.serperRun.requestsSent,
      requestCap: STAGE_A_MAX_SERPER_REQUESTS,
      creditsReportedTotal: input.serperRun.creditsReportedTotal,
      creditsFallbackCount: input.serperRun.creditsFallbackCount,
      stopped: input.serperRun.stopped,
      accountHash: input.accountHash,
      projectId: STAGE_A_PROJECT_ID,
      organizationId: STAGE_A_ORGANIZATION_ID,
      quotaBefore: input.quotaBefore,
    },
    externalProviderRequests: {
      seRanking: 0 as const,
      mangools: 0 as const,
      brightData: 0 as const,
      externalAi: 0 as const,
      openPageRank: 0 as const,
    },
    candidateBAndOprBaseline: {
      syntheticOnly: true as const,
      oprDerivedUseAuthorized: false as const,
      note: "Candidate B and the OPR domain-authority baseline are evaluated synthetic-only; no OPR, SE Ranking, Mangools, Bright Data, or External AI request is made.",
    },
    crawler: {
      uniqueUrls: input.crawl.uniqueUrls.length,
      uniqueUrlCap: STAGE_A_MAX_UNIQUE_CRAWL_URLS,
      httpRequests: input.crawl.crawlerHttpRequests,
      httpRequestCap: STAGE_A_MAX_CRAWLER_HTTP_REQUESTS,
      capReached: input.crawl.capReached,
      overflowUrlCount: input.crawl.overflowUrlCount,
      breakdownByStatus: input.crawl.breakdown,
      rawHtmlArchived: false as const,
    },
    observedScoreRangeNote:
      "Observed 20-keyword Stage A scores describe this sample only; they are not theoretical minimum or maximum limits of the scoring scale.",
    clickOpportunityVsOrganicCompetition: {
      note: "Counterfactual removes SERP feature crowding (all feature booleans false) to isolate pure organic ranking competition from click-opportunity crowding.",
      observedMeanScore: observedMean,
      organicOnlyMeanScore: mean(organicOnlyScores),
      meanDelta: mean(crowdingDeltas),
      keywordsWhereCrowdingRaisesScore: crowdingDeltas.filter(
        (delta) => delta > 0,
      ).length,
      keywordsWhereCrowdingLowersScore: crowdingDeltas.filter(
        (delta) => delta < 0,
      ).length,
      keywordsWithNoScoreChange: crowdingDeltas.filter((delta) => delta === 0)
        .length,
      serpFeaturePresence: {
        hasAds: countBy(results, (result) => result.serpFeatures.hasAds),
        hasLocalPack: countBy(
          results,
          (result) => result.serpFeatures.hasLocalPack,
        ),
        hasShopping: countBy(
          results,
          (result) => result.serpFeatures.hasShopping,
        ),
        hasAiOverview: countBy(
          results,
          (result) => result.serpFeatures.hasAiOverview,
        ),
        hasKnowledgeGraph: countBy(
          results,
          (result) => result.serpFeatures.hasKnowledgeGraph,
        ),
        hasFeaturedSnippet: countBy(
          results,
          (result) => result.serpFeatures.hasFeaturedSnippet,
        ),
      },
    },
    missingFeatureSensitivity: {
      note: "Counterfactual drops pageStructure entirely to measure missing-feature renormalization shift.",
      keywordsWithPageStructure: countBy(
        results,
        (result) => result.candidateA.pageStructureCoveragePct > 0,
      ),
      observedMeanScore: observedMean,
      withoutPageStructureMeanScore: mean(withoutPageStructureScores),
      meanDelta: mean(pageDeltas),
      maxAbsDelta:
        pageDeltas.length > 0
          ? round2(Math.max(...pageDeltas.map((delta) => Math.abs(delta))))
          : null,
      renormalizationNote:
        "Effective weights renormalize over available features; pageStructuralStrength01 drops out when page structure is missing.",
    },
    candidateAVsTitleBaseline: {
      candidateVersion: "native_serp_competition_v1" as const,
      baselineVersion: "baseline_title_relevance_v1" as const,
      pairedKeywordCount: paired.length,
      spearmanRho:
        paired.length >= 2
          ? computeSpearmanRho(
              paired.map((entry) => entry.candidate),
              paired.map((entry) => entry.title),
            )
          : null,
      meanCandidateAScore: observedMean,
      meanTitleBaselineScore: titleMean,
      meanScoreGap:
        observedMean !== null && titleMean !== null
          ? round2(observedMean - titleMean)
          : null,
      note: "Rank correlation on this 20-keyword sample is feasibility evidence only, not production accuracy.",
    },
    keywordResults: results,
  };
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function buildStageABlindedPacket(
  keywordSerps: readonly {
    row: StageAManifestRow;
    items: readonly OrganicItem[];
  }[],
) {
  const evidence = new Map<
    string,
    Array<{ rank: number; url: string; domain: string; title: string }>
  >();
  for (const entry of keywordSerps) {
    evidence.set(
      entry.row.id,
      entry.items.map((item) => ({
        rank: item.rank,
        url: item.url,
        domain: hostnameOf(item.url),
        title: item.title ?? "",
      })),
    );
  }
  return {
    ...createStageABlindedReviewPacket(STAGE_A_NATIVE_KD_MANIFEST, evidence),
    validationStatus: STAGE_A_VALIDATION_STATUS,
  };
}

export function writeStageAArtifacts(
  outDir: string,
  report: unknown,
  packet: unknown,
): { reportPath: string; packetPath: string } {
  mkdirSync(outDir, { recursive: true });
  const reportPath = path.join(
    outDir,
    "stage-a-experimental-scoring-report.json",
  );
  const packetPath = path.join(
    outDir,
    "stage-a-blinded-human-review-packets.json",
  );
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(packetPath, `${JSON.stringify(packet, null, 2)}\n`, "utf8");
  return { reportPath, packetPath };
}
