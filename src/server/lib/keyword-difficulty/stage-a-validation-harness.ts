/**
 * Stage A Independent 4-Way Validation & Longitudinal Evaluation Harness.
 *
 * Compares Candidate A (Native SERP), Candidate B (OPR Enhanced, if authorized),
 * Simple Title-Relevance Baseline, and Simple Domain-Authority Baseline (if authorized)
 * against blinded human-review annotations from >= 2 independent human reviewers.
 *
 * Never fits weights to Mangools/SE Ranking KD, rejects AI-generated ground-truth
 * labels, keeps longitudinal GSC/Rank Tracking strictly separate, never claims
 * production accuracy from 20 keywords, and keeps Engine C `inactive_blocked`.
 */
import { z } from "zod";
import { round2, round4 } from "./phase-5b-math";
import {
  computeKendallTauB,
  computeKrippendorffAlphaOrdinal,
  computeSpearmanRho,
  computeWeightedCohensKappa,
} from "./phase-5c-human-review";
import type { StageAManifestRow } from "./stage-a-native-kd-manifest";
import {
  BASELINE_DOMAIN_AUTHORITY_VERSION,
  BASELINE_TITLE_RELEVANCE_VERSION,
  NATIVE_KD_CANDIDATE_A_VERSION,
  NATIVE_KD_CANDIDATE_B_VERSION,
} from "./stage-a-native-kd-models";
import {
  buildLongitudinalEvaluationProtocol,
  runNativeKdMathematicalAudit,
} from "./stage-a-validation-audit";

export { buildLongitudinalEvaluationProtocol, runNativeKdMathematicalAudit };

export const stageAHumanObservationSchema = z.object({
  keywordId: z.string().min(1),
  isAiGeneratedLabel: z.literal(false),
  raterOrdinals: z.array(z.number().int().min(1).max(5)).min(2),
  adjudicatedHumanOrdinal: z.number().int().min(1).max(5),
  adjudicatorBlinded: z.literal(true),
  candidateAScore: z.number().min(0).max(100).nullable(),
  candidateBScore: z.number().min(0).max(100).nullable(),
  titleBaselineScore: z.number().min(0).max(100).nullable(),
  domainBaselineScore: z.number().min(0).max(100).nullable(),
  oprMissingRate01: z.number().min(0).max(1),
  pageStructureMissingRate01: z.number().min(0).max(1),
});

export type StageAHumanObservation = z.infer<
  typeof stageAHumanObservationSchema
>;

export function createStageABlindedReviewPacket(
  manifest: readonly StageAManifestRow[],
  serpEvidenceByKeywordId: ReadonlyMap<
    string,
    Array<{ rank: number; url: string; domain: string; title: string }>
  >,
) {
  return {
    protocolVersion: "stage-a-blinded-human-review-v1" as const,
    aiGeneratedLabelsProhibited: true as const,
    minimumIndependentHumanRaters: 2 as const,
    ordinalScale: [1, 2, 3, 4, 5] as const,
    hiddenFieldsFromReviewers: [
      "candidateAScore",
      "candidateBScore",
      "titleBaselineScore",
      "domainBaselineScore",
      "mangoolsKd",
      "serankingKd",
      "peerReviewerRatings",
    ] as const,
    adjudicationTrigger: {
      ordinalDifferenceAtLeast: 2 as const,
      abstentionDisagreement: true as const,
      adjudicatorBlindedToAllModelAndProviderScores: true as const,
    },
    items: manifest.map((entry) => ({
      keywordId: entry.id,
      keyword: entry.keyword,
      countryCode: entry.countryCode,
      locationCode: entry.locationCode,
      languageCode: entry.hl,
      serperDeviceProvenance: entry.serperDeviceProvenance,
      declaredIntent: entry.intent,
      serpSnapshotRows: serpEvidenceByKeywordId.get(entry.id) ?? [],
      raterSubmissions: [] as Array<{
        reviewerId: string;
        ordinalDifficulty:
          | 1
          | 2
          | 3
          | 4
          | 5
          | "uncertain_insufficient_evidence";
        rationale: string;
      }>,
    })),
  };
}

function evaluateSingleModel(
  modelVersion: string,
  rows: readonly { score: number | null; humanOrdinal: number }[],
) {
  const total = rows.length;
  const scorable = rows.filter(
    (r): r is { score: number; humanOrdinal: number } => r.score !== null,
  );
  const abstainedCount = total - scorable.length;
  const scores = scorable.map((r) => r.score);
  const ordinals = scorable.map((r) => r.humanOrdinal);

  let pairsTotal = 0;
  let pairsCorrect = 0;
  for (let i = 0; i < scorable.length; i += 1) {
    for (let j = i + 1; j < scorable.length; j += 1) {
      const hDiff = scorable[i].humanOrdinal - scorable[j].humanOrdinal;
      if (hDiff === 0) continue;
      pairsTotal += 1;
      if ((scorable[i].score - scorable[j].score) * hDiff > 0) {
        pairsCorrect += 1;
      }
    }
  }

  return {
    modelVersion,
    sampleCount: total,
    scorableCount: scorable.length,
    abstainedCount,
    abstentionRatePct: total > 0 ? round2((abstainedCount / total) * 100) : 0,
    spearmanRho:
      scorable.length >= 2 ? computeSpearmanRho(scores, ordinals) : 0,
    kendallTauB:
      scorable.length >= 2 ? computeKendallTauB(scores, ordinals) : 0,
    pairwiseOrderingAccuracy:
      pairsTotal > 0 ? round4(pairsCorrect / pairsTotal) : 0,
  };
}

export function evaluateStageAValidationComparison(input: {
  observations: readonly StageAHumanObservation[];
  oprDerivedUseAuthorized: boolean;
}) {
  const parsed = input.observations.map((o) =>
    stageAHumanObservationSchema.parse(o),
  );
  const rater1 = parsed.map((o) => o.raterOrdinals[0]);
  const rater2 = parsed.map((o) => o.raterOrdinals[1]);

  const meanOprMissingPct =
    parsed.length > 0
      ? round2(
          (parsed.reduce((s, o) => s + o.oprMissingRate01, 0) / parsed.length) *
            100,
        )
      : 0;
  const meanPageMissingPct =
    parsed.length > 0
      ? round2(
          (parsed.reduce((s, o) => s + o.pageStructureMissingRate01, 0) /
            parsed.length) *
            100,
        )
      : 0;

  const candidateAMetrics = evaluateSingleModel(
    NATIVE_KD_CANDIDATE_A_VERSION,
    parsed.map((o) => ({
      score: o.candidateAScore,
      humanOrdinal: o.adjudicatedHumanOrdinal,
    })),
  );
  const titleBaselineMetrics = evaluateSingleModel(
    BASELINE_TITLE_RELEVANCE_VERSION,
    parsed.map((o) => ({
      score: o.titleBaselineScore,
      humanOrdinal: o.adjudicatedHumanOrdinal,
    })),
  );

  const candidateBMetrics = input.oprDerivedUseAuthorized
    ? {
        excludedSyntheticOnly: false as const,
        ...evaluateSingleModel(
          NATIVE_KD_CANDIDATE_B_VERSION,
          parsed.map((o) => ({
            score: o.candidateBScore,
            humanOrdinal: o.adjudicatedHumanOrdinal,
          })),
        ),
      }
    : {
        excludedSyntheticOnly: true as const,
        modelVersion: NATIVE_KD_CANDIDATE_B_VERSION,
        reason:
          "OPR derived KD evaluation not authorized under current licensing sign-off; retained synthetic-only.",
      };

  const domainBaselineMetrics = input.oprDerivedUseAuthorized
    ? {
        excludedSyntheticOnly: false as const,
        ...evaluateSingleModel(
          BASELINE_DOMAIN_AUTHORITY_VERSION,
          parsed.map((o) => ({
            score: o.domainBaselineScore,
            humanOrdinal: o.adjudicatedHumanOrdinal,
          })),
        ),
      }
    : {
        excludedSyntheticOnly: true as const,
        modelVersion: BASELINE_DOMAIN_AUTHORITY_VERSION,
        reason:
          "OPR domain-authority baseline excluded pending derived-use authorization.",
      };

  return {
    feasibilityValidationOnly: true as const,
    productionAccuracyClaimed: false as const,
    sampleKeywordLimitNote:
      "20-keyword Stage A sample evaluates feasibility & ranking stability only; insufficient for production calibration or global accuracy claims.",
    engineCState: {
      status: "inactive_blocked" as const,
      activationAllowed: false as const,
      numericKd: null,
    },
    interRaterAgreement: {
      reviewerCountPerKeyword: 2,
      weightedCohensKappa:
        parsed.length > 0 ? computeWeightedCohensKappa(rater1, rater2) : 0,
      krippendorffAlphaOrdinal:
        parsed.length >= 2
          ? computeKrippendorffAlphaOrdinal(rater1, rater2)
          : 0,
    },
    missingness: {
      meanOprMissingnessPct: meanOprMissingPct,
      meanPageStructureMissingnessPct: meanPageMissingPct,
    },
    models: {
      candidateA: candidateAMetrics,
      candidateB: candidateBMetrics,
      titleRelevanceBaseline: titleBaselineMetrics,
      domainAuthorityBaseline: domainBaselineMetrics,
    },
  };
}
