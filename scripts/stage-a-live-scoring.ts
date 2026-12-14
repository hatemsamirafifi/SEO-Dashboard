/**
 * Stage A Native SERP KD Candidate A scoring (`candidate_a_only`).
 *
 * Builds the Candidate A model input from observed organic results plus bounded
 * page-structure evidence, then evaluates three variants: observed, without
 * page structure, and without SERP-feature crowding. Candidate B / OPR remain
 * synthetic-only (`oprDerivedUseAuthorization: false`, no OPR request).
 */
import type { SafePageStructureResult } from "@/server/lib/keyword-difficulty/stage-a-page-structure";
import type { StageAManifestRow } from "@/server/lib/keyword-difficulty/stage-a-native-kd-manifest";
import {
  evaluateStageANativeKdCandidates,
  type StageANativeKdInput,
} from "@/server/lib/keyword-difficulty/stage-a-native-kd-models";
import { normalizeUrl } from "@/server/lib/audit/url-utils";
import {
  EMPTY_SERP_FEATURES,
  inferResultIntent,
  type OrganicItem,
  type SerpFeatures,
} from "./stage-a-live-report-helpers";

export type KeywordScoringResult = {
  keywordId: string;
  keyword: string;
  countryCode: string;
  languageCode: string;
  declaredIntent: string;
  serpObservedAt: string;
  serperDeviceProvenance: string;
  serpFeatures: SerpFeatures;
  organicResultCount: number;
  candidateA: {
    score: number | null;
    abstained: boolean;
    abstentionReason: string | null;
    evidenceConfidence01: number;
    pageStructureCoveragePct: number;
    rootUrlShare01: number | null;
    deepPageShare01: number | null;
    contributions: unknown[];
    missingFeatures: string[];
  };
  baselineTitleRelevance: { score: number | null };
  counterfactuals: {
    withoutPageStructure: {
      score: number | null;
      delta: number | null;
      pageStructuralStrengthEffectiveWeightObserved: number | null;
      pageStructuralStrengthEffectiveWeightWithoutPageStructure: number | null;
    };
    withoutSerpFeatureCrowding: {
      score: number | null;
      delta: number | null;
      serpCompositionPressureObserved: number | null;
      serpCompositionPressureWithoutCrowding: number | null;
    };
  };
};

type ModelItem = StageANativeKdInput["items"][number];
type Evaluation = ReturnType<typeof evaluateStageANativeKdCandidates>;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function scoreDelta(
  observed: number | null,
  counterfactual: number | null,
): number | null {
  if (observed === null || counterfactual === null) return null;
  return round2(observed - counterfactual);
}

function featureValue(evaluation: Evaluation, feature: string): number | null {
  const match = evaluation.candidateA.contributions.find(
    (entry) => entry.feature === feature,
  );
  return match ? match.normalized01 : null;
}

function featureEffectiveWeight(
  evaluation: Evaluation,
  feature: string,
): number | null {
  const match = evaluation.candidateA.contributions.find(
    (entry) => entry.feature === feature,
  );
  return match ? match.effectiveWeight : null;
}

function toModelItem(
  item: OrganicItem,
  byUrl: ReadonlyMap<string, SafePageStructureResult>,
): ModelItem {
  const key = normalizeUrl(item.url);
  const page = key ? byUrl.get(key) : undefined;
  const pageStructure =
    page && page.status === "ok"
      ? {
          wordCount: page.features.wordCount,
          h1Text: page.features.h1Text,
          h1Count: page.features.h1Count,
          h2Count: page.features.h2Count,
          hasCanonical: page.features.hasCanonical,
          hasStructuredData: page.features.hasStructuredData,
          internalLinkCount: page.features.internalLinkCount,
          externalLinkCount: page.features.externalLinkCount,
        }
      : null;
  const base: ModelItem = {
    rank: item.rank,
    url: item.url,
    title: item.title,
    inferredResultIntent: inferResultIntent(item.url, item.title),
  };
  return pageStructure ? { ...base, pageStructure } : base;
}

function stripPageStructure(item: ModelItem): ModelItem {
  return {
    rank: item.rank,
    url: item.url,
    title: item.title,
    inferredResultIntent: item.inferredResultIntent,
  };
}

export function buildKeywordScoringResult(input: {
  row: StageAManifestRow;
  serpObservedAt: string;
  serpFeatures: SerpFeatures;
  items: readonly OrganicItem[];
  byUrl: ReadonlyMap<string, SafePageStructureResult>;
}): KeywordScoringResult {
  const modelItems = input.items.map((item) => toModelItem(item, input.byUrl));
  const baseInput: StageANativeKdInput = {
    keyword: input.row.keyword,
    locationCode: input.row.locationCode,
    languageCode: input.row.hl,
    declaredIntent: input.row.intent,
    serpObservedAt: input.serpObservedAt,
    serperDeviceProvenance: input.row.serperDeviceProvenance,
    serpFeatures: input.serpFeatures,
    oprAsOf: null,
    oprDerivedUseAuthorized: false,
    items: modelItems,
  };
  const observed = evaluateStageANativeKdCandidates(baseInput);
  const withoutPageStructure = evaluateStageANativeKdCandidates({
    ...baseInput,
    items: modelItems.map(stripPageStructure),
  });
  const withoutSerpFeatureCrowding = evaluateStageANativeKdCandidates({
    ...baseInput,
    serpFeatures: EMPTY_SERP_FEATURES,
  });

  return {
    keywordId: input.row.id,
    keyword: input.row.keyword,
    countryCode: input.row.countryCode,
    languageCode: input.row.hl,
    declaredIntent: input.row.intent,
    serpObservedAt: input.serpObservedAt,
    serperDeviceProvenance: input.row.serperDeviceProvenance,
    serpFeatures: input.serpFeatures,
    organicResultCount: input.items.length,
    candidateA: {
      score: observed.candidateA.score,
      abstained: observed.candidateA.abstained,
      abstentionReason: observed.candidateA.abstentionReason,
      evidenceConfidence01: observed.candidateA.evidenceConfidence01,
      pageStructureCoveragePct: observed.candidateA.pageStructureCoveragePct,
      rootUrlShare01: observed.candidateA.rootUrlShare01,
      deepPageShare01: observed.candidateA.deepPageShare01,
      contributions: observed.candidateA.contributions,
      missingFeatures: observed.candidateA.contributions
        .filter((entry) => entry.normalized01 === null)
        .map((entry) => entry.feature),
    },
    baselineTitleRelevance: { score: observed.baselines.titleRelevance.score },
    counterfactuals: {
      withoutPageStructure: {
        score: withoutPageStructure.candidateA.score,
        delta: scoreDelta(
          observed.candidateA.score,
          withoutPageStructure.candidateA.score,
        ),
        pageStructuralStrengthEffectiveWeightObserved: featureEffectiveWeight(
          observed,
          "pageStructuralStrength01",
        ),
        pageStructuralStrengthEffectiveWeightWithoutPageStructure:
          featureEffectiveWeight(
            withoutPageStructure,
            "pageStructuralStrength01",
          ),
      },
      withoutSerpFeatureCrowding: {
        score: withoutSerpFeatureCrowding.candidateA.score,
        delta: scoreDelta(
          observed.candidateA.score,
          withoutSerpFeatureCrowding.candidateA.score,
        ),
        serpCompositionPressureObserved: featureValue(
          observed,
          "serpCompositionPressure01",
        ),
        serpCompositionPressureWithoutCrowding: featureValue(
          withoutSerpFeatureCrowding,
          "serpCompositionPressure01",
        ),
      },
    },
  };
}
