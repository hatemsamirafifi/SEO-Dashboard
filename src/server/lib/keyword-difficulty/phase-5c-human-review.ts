/**
 * Phase 5C — Blinded Human Assessment Workflow & Pre-Registered Statistical Metrics.
 *
 * Enforces strict blinding (hides OpenSEO KD, Mangools KD, other provider KD,
 * and peer rater assessments before submission), requires >= 2 independent raters
 * + explicit adjudication, prohibits AI-generated synthetic ground truth, and
 * implements pre-registered evaluation statistics (Spearman, Kendall tau-b,
 * pairwise accuracy, weighted Cohen's kappa, Krippendorff's alpha, grouped
 * bootstrap CIs, and interpretable baseline comparisons).
 */
import { z } from "zod";
import { round4 } from "./phase-5b-math";
import type { Phase5bQueryIntent } from "./phase-5b-types";

export const PHASE_5C_ORDINAL_BANDS = [1, 2, 3, 4, 5] as const;

export const blindedHumanReviewTemplateSchema = z.object({
  templateVersion: z.literal("phase-5c-human-review-v1"),
  anonymousKeywordId: z.string().min(1),
  market: z.union([z.literal(2818), z.literal(2682)]),
  language: z.enum(["ar", "en"]),
  device: z.enum(["desktop", "mobile"]),
  searchIntent: z.string().min(1),
  hiddenFromRater: z.tuple([
    z.literal("experimentalOpenSeoKd"),
    z.literal("mangoolsKd"),
    z.literal("otherProviderDifficultyScores"),
    z.literal("peerRaterAssessmentsBeforeSubmission"),
  ]),
  aiGeneratedLabelsProhibited: z.literal(true),
  minimumRatersPerKeyword: z.literal(2),
  rankingCompetitionEvidence: z.array(
    z.object({
      rank: z.number().int().min(1).max(10),
      url: z.string().min(1),
      domain: z.string().min(1),
      title: z.string(),
      contentType: z.string().nullable(),
      inlinkRank: z.number().min(0).nullable(),
      domainInlinkRank: z.number().min(0).nullable(),
      refDomains: z.number().int().min(0).nullable(),
    }),
  ),
  ratingFields: z.object({
    ordinalDifficultyRating: z
      .union([
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
        z.literal("uncertain_insufficient_evidence"),
      ])
      .nullable(),
    pairwiseDifficultyComparison: z
      .enum(["target_harder", "peer_harder", "roughly_equal", "uncertain"])
      .nullable(),
    reviewerConfidence: z.number().int().min(1).max(5).nullable(),
    reasoningNotes: z.string(),
  }),
  adjudicationPolicy: z.object({
    triggerWhenOrdinalDiffAtLeast: z.literal(2),
    triggerWhenAbstentionDisagrees: z.literal(true),
    adjudicatorBlindedToProviderScores: z.literal(true),
  }),
});

export type BlindedHumanReviewTemplate = z.infer<
  typeof blindedHumanReviewTemplateSchema
>;

export function createBlindedHumanReviewTemplate(input: {
  anonymousKeywordId: string;
  market: 2818 | 2682;
  language: "ar" | "en";
  device: "desktop" | "mobile";
  searchIntent: Phase5bQueryIntent;
  rankingCompetitionEvidence: BlindedHumanReviewTemplate["rankingCompetitionEvidence"];
}): BlindedHumanReviewTemplate {
  return blindedHumanReviewTemplateSchema.parse({
    templateVersion: "phase-5c-human-review-v1",
    anonymousKeywordId: input.anonymousKeywordId,
    market: input.market,
    language: input.language,
    device: input.device,
    searchIntent: input.searchIntent,
    hiddenFromRater: [
      "experimentalOpenSeoKd",
      "mangoolsKd",
      "otherProviderDifficultyScores",
      "peerRaterAssessmentsBeforeSubmission",
    ],
    aiGeneratedLabelsProhibited: true,
    minimumRatersPerKeyword: 2,
    rankingCompetitionEvidence: input.rankingCompetitionEvidence,
    ratingFields: {
      ordinalDifficultyRating: null,
      pairwiseDifficultyComparison: null,
      reviewerConfidence: null,
      reasoningNotes: "",
    },
    adjudicationPolicy: {
      triggerWhenOrdinalDiffAtLeast: 2,
      triggerWhenAbstentionDisagrees: true,
      adjudicatorBlindedToProviderScores: true,
    },
  });
}

export const PHASE_5C_PREREGISTERED_THRESHOLDS = {
  minSpearmanRhoVsHuman: 0.65,
  minKendallTauBVsHuman: 0.5,
  minPairwiseOrderingAccuracy: 0.78,
  minWeightedCohensKappaInterRater: 0.7,
  minKrippendorffAlphaOrdinal: 0.65,
  maxConfidenceErrorCorrelation: -0.15,
  maxPermittedAbstentionRatePct: 25,
  requireExceedsSimplePageAndRefBaselines: true,
  syntheticAgreementIsNotRealAccuracy: true,
} as const;

export type ValidationSampleObservation = {
  keywordId: string;
  clusterGroup: string;
  market: 2818 | 2682;
  intent: string;
  rater1Ordinal: number; // 1..5
  rater2Ordinal: number; // 1..5
  adjudicatedHumanOrdinal: number; // 1..5
  candidateScore: number | null; // 0..100 or null (abstained)
  candidateConfidence: number; // 0..1
  baselineMedianPageIlr: number;
  baselineMedianRefDomains: number;
};

function rankValues(vals: readonly number[]): number[] {
  const indexed = vals.map((v, i) => ({ v, i })).toSorted((a, b) => a.v - b.v);
  const ranks = Array.from({ length: vals.length }, () => 0);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) {
      j += 1;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) {
      ranks[indexed[k].i] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

export function computePearsonCorrelation(
  xs: readonly number[],
  ys: readonly number[],
): number {
  const n = xs.length;
  if (n < 2) return 0;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  return den > 0 ? round4(num / den) : 0;
}

export function computeSpearmanRho(
  xs: readonly number[],
  ys: readonly number[],
): number {
  if (xs.length < 2) return 0;
  return computePearsonCorrelation(rankValues(xs), rankValues(ys));
}

export function computeKendallTauB(
  xs: readonly number[],
  ys: readonly number[],
): number {
  const n = xs.length;
  if (n < 2) return 0;
  let concordant = 0;
  let discordant = 0;
  let tiedX = 0;
  let tiedY = 0;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const dx = xs[i] - xs[j];
      const dy = ys[i] - ys[j];
      if (dx === 0 && dy === 0) continue;
      if (dx === 0) tiedX += 1;
      else if (dy === 0) tiedY += 1;
      else if (dx * dy > 0) concordant += 1;
      else discordant += 1;
    }
  }
  const denom = Math.sqrt(
    (concordant + discordant + tiedX) * (concordant + discordant + tiedY),
  );
  return denom > 0 ? round4((concordant - discordant) / denom) : 0;
}

export function computeWeightedCohensKappa(
  r1: readonly number[],
  r2: readonly number[],
  categories = 5,
): number {
  const n = r1.length;
  if (n === 0) return 0;
  const obs = Array.from({ length: categories }, () =>
    Array.from({ length: categories }, () => 0),
  );
  const c1 = Array.from({ length: categories }, () => 0);
  const c2 = Array.from({ length: categories }, () => 0);
  for (let idx = 0; idx < n; idx += 1) {
    const a = Math.max(0, Math.min(categories - 1, Math.round(r1[idx]) - 1));
    const b = Math.max(0, Math.min(categories - 1, Math.round(r2[idx]) - 1));
    obs[a][b] += 1;
    c1[a] += 1;
    c2[b] += 1;
  }
  const maxSpan = Math.max(1, categories - 1);
  let num = 0;
  let den = 0;
  for (let i = 0; i < categories; i += 1) {
    for (let j = 0; j < categories; j += 1) {
      const weight = ((i - j) / maxSpan) ** 2;
      const expected = (c1[i] * c2[j]) / n;
      num += weight * obs[i][j];
      den += weight * expected;
    }
  }
  return den > 0 ? round4(1 - num / den) : 1;
}

export function computeKrippendorffAlphaOrdinal(
  r1: readonly number[],
  r2: readonly number[],
): number {
  const n = r1.length;
  if (n < 2) return 0;
  let dObserved = 0;
  for (let i = 0; i < n; i += 1) {
    dObserved += (r1[i] - r2[i]) ** 2;
  }
  const pooled = [...r1, ...r2];
  let dExpected = 0;
  let pairs = 0;
  for (let i = 0; i < pooled.length; i += 1) {
    for (let j = i + 1; j < pooled.length; j += 1) {
      dExpected += (pooled[i] - pooled[j]) ** 2;
      pairs += 1;
    }
  }
  const meanObs = dObserved / n;
  const meanExp = pairs > 0 ? dExpected / pairs : 0;
  return meanExp > 0 ? round4(1 - meanObs / meanExp) : 1;
}

function deterministicSeededPick(
  seedState: { s: number },
  max: number,
): number {
  seedState.s = (seedState.s * 1_664_525 + 1_013_904_223) >>> 0;
  return Math.floor((seedState.s / 4_294_967_296) * max);
}

/**
 * Evaluates pre-registered validation metrics on a candidate vs human raters,
 * grouped cluster bootstrap 95% CIs, and simple interpretable link baselines.
 */
export function evaluateValidationCriteria(
  observations: readonly ValidationSampleObservation[],
  options?: { bootstrapIterations?: number; seed?: number },
) {
  const total = observations.length;
  const scorable = observations.filter((o) => o.candidateScore !== null);
  const abstained = observations.filter((o) => o.candidateScore === null);
  const coveragePct = total > 0 ? round4((scorable.length / total) * 100) : 0;

  const scores = scorable.map((o) => o.candidateScore!);
  const humanOrdinals = scorable.map((o) => o.adjudicatedHumanOrdinal);
  const spearmanRho = computeSpearmanRho(scores, humanOrdinals);
  const kendallTauB = computeKendallTauB(scores, humanOrdinals);

  let pairsTotal = 0;
  let pairsCorrect = 0;
  for (let i = 0; i < scorable.length; i += 1) {
    for (let j = i + 1; j < scorable.length; j += 1) {
      const hDiff =
        scorable[i].adjudicatedHumanOrdinal -
        scorable[j].adjudicatedHumanOrdinal;
      if (hDiff === 0) continue;
      pairsTotal += 1;
      if (
        (scorable[i].candidateScore! - scorable[j].candidateScore!) * hDiff >
        0
      ) {
        pairsCorrect += 1;
      }
    }
  }
  const pairwiseOrderingAccuracy =
    pairsTotal > 0 ? round4(pairsCorrect / pairsTotal) : 0;

  // Map 0..100 into 1..5 ordinal bands for ordinal agreement & kappa diagnostics.
  const predOrdinals = scores.map((s) =>
    Math.min(5, Math.max(1, Math.floor(s / 20) + 1)),
  );
  const exactOrdinalAgree =
    scorable.length > 0
      ? round4(
          predOrdinals.filter((p, idx) => p === humanOrdinals[idx]).length /
            scorable.length,
        )
      : 0;
  const interRaterKappa = computeWeightedCohensKappa(
    observations.map((o) => o.rater1Ordinal),
    observations.map((o) => o.rater2Ordinal),
  );
  const interRaterAlpha = computeKrippendorffAlphaOrdinal(
    observations.map((o) => o.rater1Ordinal),
    observations.map((o) => o.rater2Ordinal),
  );
  const absErrors = predOrdinals.map((p, idx) =>
    Math.abs(p - humanOrdinals[idx]),
  );
  const confidenceVsErrorCorr = computePearsonCorrelation(
    scorable.map((o) => o.candidateConfidence),
    absErrors,
  );

  // Baselines: median page InLink Rank and median log1p referring domains.
  const pageBaselineSpearman = computeSpearmanRho(
    scorable.map((o) => o.baselineMedianPageIlr),
    humanOrdinals,
  );
  const refBaselineSpearman = computeSpearmanRho(
    scorable.map((o) => Math.log1p(o.baselineMedianRefDomains)),
    humanOrdinals,
  );

  // Grouped bootstrap 95% CI over topic/cluster blocks.
  const groups = new Map<string, ValidationSampleObservation[]>();
  for (const obs of scorable) {
    const arr = groups.get(obs.clusterGroup) ?? [];
    arr.push(obs);
    groups.set(obs.clusterGroup, arr);
  }
  const groupList = [...groups.values()];
  const iters = options?.bootstrapIterations ?? 200;
  const rng = { s: (options?.seed ?? 20261207) >>> 0 };
  const bootRhos: number[] = [];
  if (groupList.length >= 2) {
    for (let b = 0; b < iters; b += 1) {
      const sample: ValidationSampleObservation[] = [];
      for (let g = 0; g < groupList.length; g += 1) {
        sample.push(
          ...groupList[deterministicSeededPick(rng, groupList.length)],
        );
      }
      bootRhos.push(
        computeSpearmanRho(
          sample.map((x) => x.candidateScore!),
          sample.map((x) => x.adjudicatedHumanOrdinal),
        ),
      );
    }
  }
  const sortedBoot = [...bootRhos].toSorted((a, b) => a - b);
  const bootCi95 =
    sortedBoot.length > 0
      ? {
          low: sortedBoot[Math.floor(sortedBoot.length * 0.025)],
          high: sortedBoot[
            Math.min(
              sortedBoot.length - 1,
              Math.floor(sortedBoot.length * 0.975),
            )
          ],
        }
      : { low: spearmanRho, high: spearmanRho };

  return {
    sampleCount: total,
    scorableCount: scorable.length,
    abstainedCount: abstained.length,
    coveragePct,
    abstentionRatePct: total > 0 ? round4((abstained.length / total) * 100) : 0,
    spearmanRho,
    spearmanGroupedBootstrapCi95: bootCi95,
    kendallTauB,
    pairwiseOrderingAccuracy,
    ordinalExactAgreement: exactOrdinalAgree,
    interRaterWeightedKappa: interRaterKappa,
    interRaterKrippendorffAlpha: interRaterAlpha,
    confidenceVsErrorCorr,
    baselines: {
      pageIlrOnlySpearman: pageBaselineSpearman,
      logRefdomainsOnlySpearman: refBaselineSpearman,
      exceedsBothBaselines:
        spearmanRho > pageBaselineSpearman && spearmanRho > refBaselineSpearman,
    },
  };
}
