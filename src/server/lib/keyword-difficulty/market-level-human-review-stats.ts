/**
 * Human review submissions, multi-rater ordinal Krippendorff alpha, weighted
 * kappa, disagreement detection, and blinded adjudication for Market-Level KD.
 * Never invents ratings or accepts AI-generated submissions.
 */
import { z } from "zod";
import { round4 } from "./phase-5b-math";
import { computeWeightedCohensKappa } from "./phase-5c-human-review";
import { MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1 } from "./market-level-human-review-workbook";
import {
  marketHumanReviewSubmissionSchema,
  ordinalRatingSchema,
  submissionResponses,
  type MarketHumanReviewSubmission,
  type SubmissionResponse,
} from "./market-level-human-review-submissions";

export function validateMarketHumanSubmission(
  rawSubmission: unknown,
  expectedWorkbook: {
    reviewerId: string;
    workbookSha256: string;
    anonymousCaseIds: readonly string[];
  },
):
  | { valid: true; errors: []; submission: MarketHumanReviewSubmission }
  | {
      valid: false;
      errors: string[];
      submission: null;
    } {
  const parsed = marketHumanReviewSubmissionSchema.safeParse(rawSubmission);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "$"}: ${issue.message}`,
      ),
      submission: null,
    };
  }
  const submission = parsed.data;
  const errors: string[] = [];
  if (submission.reviewerId !== expectedWorkbook.reviewerId) {
    errors.push("reviewerId mismatch");
  }
  if (submission.workbookSha256 !== expectedWorkbook.workbookSha256) {
    errors.push("workbookSha256 mismatch");
  }
  const expectedIds = new Set(expectedWorkbook.anonymousCaseIds);
  const seen = new Set<string>();
  for (const response of submissionResponses(submission)) {
    if (seen.has(response.anonymousCaseId)) {
      errors.push(`duplicate anonymousCaseId ${response.anonymousCaseId}`);
    }
    seen.add(response.anonymousCaseId);
    if (!expectedIds.has(response.anonymousCaseId)) {
      errors.push(`unexpected anonymousCaseId ${response.anonymousCaseId}`);
    }
  }
  for (const id of expectedIds) {
    if (!seen.has(id)) errors.push(`missing anonymousCaseId ${id}`);
  }
  if (errors.length > 0) return { valid: false, errors, submission: null };
  return { valid: true, errors: [], submission };
}

export function computeMultiRaterKrippendorffAlphaOrdinal(
  ratingMatrix: ReadonlyArray<ReadonlyArray<number | null>>,
): number {
  const rowCount = ratingMatrix.length;
  if (rowCount === 0) return 0;
  const raterCount = ratingMatrix[0].length;
  if (raterCount < 2)
    throw new Error("Krippendorff ordinal alpha requires >= 2 raters");
  if (ratingMatrix.some((row) => row.length !== raterCount)) {
    throw new Error("rating matrix rows must have equal length");
  }
  const categories = 5;
  const coincidence = Array.from({ length: categories }, () =>
    Array.from({ length: categories }, () => 0),
  );
  for (const row of ratingMatrix) {
    const counts = Array.from({ length: categories }, () => 0);
    let pairable = 0;
    for (const value of row) {
      if (value === null) continue;
      if (!Number.isInteger(value) || value < 1 || value > categories) {
        throw new Error("ordinal ratings must be integers 1..5 or null");
      }
      counts[value - 1] += 1;
      pairable += 1;
    }
    if (pairable < 2) continue;
    for (let c = 0; c < categories; c += 1) {
      for (let k = 0; k < categories; k += 1) {
        const pairs =
          c === k ? counts[c] * (counts[c] - 1) : counts[c] * counts[k];
        if (pairs > 0) coincidence[c][k] += pairs / (pairable - 1);
      }
    }
  }
  const marginals = coincidence.map((row) =>
    row.reduce((sum, value) => sum + value, 0),
  );
  const total = marginals.reduce((sum, value) => sum + value, 0);
  if (total < 2) return 0;
  const deltaSq = Array.from({ length: categories }, () =>
    Array.from({ length: categories }, () => 0),
  );
  for (let c = 0; c < categories; c += 1) {
    let cumulative = 0;
    for (let k = c; k < categories; k += 1) {
      cumulative += marginals[k];
      const delta = cumulative - (marginals[c] + marginals[k]) / 2;
      deltaSq[c][k] = delta * delta;
      deltaSq[k][c] = delta * delta;
    }
  }
  let observed = 0;
  let expected = 0;
  for (let c = 0; c < categories; c += 1) {
    for (let k = 0; k < categories; k += 1) {
      observed += coincidence[c][k] * deltaSq[c][k];
      expected += marginals[c] * marginals[k] * deltaSq[c][k];
    }
  }
  if (expected <= 0) return round4(observed <= 0 ? 1 : 0);
  return round4(1 - ((total - 1) * observed) / expected);
}

const adjudicationDecisionSchema = z
  .strictObject({
    anonymousCaseId: z.string().trim().min(1),
    finalOrdinal: ordinalRatingSchema.nullable().optional(),
    abstained: z.boolean().optional(),
    rationale: z.string().optional(),
  })
  .refine(
    (decision) =>
      !(
        decision.abstained === true &&
        decision.finalOrdinal !== null &&
        decision.finalOrdinal !== undefined
      ),
    "abstained adjudication must not provide a final ordinal",
  );

export const marketReviewAdjudicationSchema = z.strictObject({
  protocolVersion: z.literal("market-level-human-review-v1").optional(),
  adjudicatorId: z.string().trim().min(1),
  humanOnlyAttestation: z.literal(true),
  noAiAssistanceAttestation: z.literal(true),
  blindedToModelAndProviderScores: z.literal(true),
  decisions: z.array(adjudicationDecisionSchema),
});

function pairwiseKappa(
  ratingsByReviewer: readonly ReadonlyMap<string, SubmissionResponse>[],
  caseIds: readonly string[],
  first: number,
  second: number,
): number {
  const left: number[] = [];
  const right: number[] = [];
  for (const caseId of caseIds) {
    const a = ratingsByReviewer[first]?.get(caseId);
    const b = ratingsByReviewer[second]?.get(caseId);
    if (!a || !b || a.abstained || b.abstained) continue;
    const leftValue = a.ordinalRating;
    const rightValue = b.ordinalRating;
    if (leftValue === null || rightValue === null) continue;
    left.push(leftValue);
    right.push(rightValue);
  }
  return left.length > 0 ? computeWeightedCohensKappa(left, right, 5) : 0;
}

export function analyzeMarketReviewerDisagreement(
  submissions: readonly MarketHumanReviewSubmission[],
  adjudication?: unknown,
) {
  if (submissions.length !== 3) {
    throw new Error("exactly 3 distinct reviewer submissions are required");
  }
  const reviewerIds = submissions.map((submission) => submission.reviewerId);
  if (new Set(reviewerIds).size !== 3) {
    throw new Error("reviewer submissions must have 3 distinct reviewerIds");
  }
  const maps = submissions.map((submission) => {
    const responses = submissionResponses(submission);
    const map = new Map<string, SubmissionResponse>();
    for (const response of responses) {
      if (map.has(response.anonymousCaseId)) {
        throw new Error(`duplicate response for ${response.anonymousCaseId}`);
      }
      map.set(response.anonymousCaseId, response);
    }
    return map;
  });
  const caseIds = [...(maps[0]?.keys() ?? [])].toSorted();
  for (const map of maps) {
    if (
      map.size !== caseIds.length ||
      caseIds.some((caseId) => !map.has(caseId))
    ) {
      throw new Error("all reviewer submissions must cover the same case IDs");
    }
  }
  const ratingMatrix = caseIds.map((caseId) =>
    maps.map((map) => {
      const response = map.get(caseId);
      if (!response || response.abstained) return null;
      return response.ordinalRating;
    }),
  );
  const krippendorffAlphaOrdinal =
    computeMultiRaterKrippendorffAlphaOrdinal(ratingMatrix);
  const pairwiseWeightedKappa = {
    r1_r2: pairwiseKappa(maps, caseIds, 0, 1),
    r1_r3: pairwiseKappa(maps, caseIds, 0, 2),
    r2_r3: pairwiseKappa(maps, caseIds, 1, 2),
  };
  const meanPairwiseWeightedKappa = round4(
    (pairwiseWeightedKappa.r1_r2 +
      pairwiseWeightedKappa.r1_r3 +
      pairwiseWeightedKappa.r2_r3) /
      3,
  );
  let pairableUnits = 0;
  let exactUnits = 0;
  let withinOneUnits = 0;
  let totalAbstentions = 0;
  const perReviewerAbstentionRate: Record<string, number> = {};
  reviewerIds.forEach((reviewerId, index) => {
    const map = maps[index];
    let abstained = 0;
    for (const caseId of caseIds) {
      if (map?.get(caseId)?.abstained) abstained += 1;
    }
    totalAbstentions += abstained;
    perReviewerAbstentionRate[reviewerId] =
      caseIds.length > 0 ? round4(abstained / caseIds.length) : 0;
  });
  const baseConsensus = new Map<string, number | null>();
  const adjudicationRequiredCaseIds: string[] = [];
  const spreadTrigger =
    MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.adjudicationTriggers.minOrdinalSpread;
  caseIds.forEach((caseId, index) => {
    const values: number[] = [];
    for (const value of ratingMatrix[index] ?? []) {
      if (value !== null) values.push(value);
    }
    const hasAbstention = values.length < 3;
    const spread =
      values.length >= 2 ? Math.max(...values) - Math.min(...values) : 0;
    const triggers =
      spread >= spreadTrigger || (hasAbstention && values.length > 0);
    if (triggers) {
      adjudicationRequiredCaseIds.push(caseId);
      baseConsensus.set(caseId, null);
    } else if (values.length === 0) {
      baseConsensus.set(caseId, null);
    } else {
      const counts = new Map<number, number>();
      for (const value of values)
        counts.set(value, (counts.get(value) ?? 0) + 1);
      const majority =
        [...counts.entries()].toSorted(
          (a, b) => b[1] - a[1] || a[0] - b[0],
        )[0]?.[0] ?? null;
      baseConsensus.set(caseId, majority);
    }
    if (values.length >= 2) {
      pairableUnits += 1;
      if (spread === 0) exactUnits += 1;
      if (spread <= 1) withinOneUnits += 1;
    }
  });
  const finalConsensusOrdinals: Record<string, number | null> = {};
  const unresolvedAdjudicationCaseIds: string[] = [];
  let adjudicationApplied = false;
  let adjudicatorId: string | null = null;
  const decisions = new Map<
    string,
    z.output<typeof adjudicationDecisionSchema>
  >();
  if (adjudication !== undefined && adjudication !== null) {
    const parsedAdjudication =
      marketReviewAdjudicationSchema.parse(adjudication);
    adjudicationApplied = true;
    adjudicatorId = parsedAdjudication.adjudicatorId;
    for (const decision of parsedAdjudication.decisions) {
      if (decisions.has(decision.anonymousCaseId)) {
        throw new Error(
          `duplicate adjudication for ${decision.anonymousCaseId}`,
        );
      }
      if (!caseIds.includes(decision.anonymousCaseId)) {
        throw new Error(
          `unexpected adjudication case ${decision.anonymousCaseId}`,
        );
      }
      decisions.set(decision.anonymousCaseId, decision);
    }
  }
  for (const caseId of caseIds) {
    const base = baseConsensus.get(caseId) ?? null;
    const required = adjudicationRequiredCaseIds.includes(caseId);
    if (!required) {
      finalConsensusOrdinals[caseId] = base;
      continue;
    }
    const decision = decisions.get(caseId);
    if (!decision) {
      finalConsensusOrdinals[caseId] = null;
      if (adjudicationApplied) unresolvedAdjudicationCaseIds.push(caseId);
      continue;
    }
    finalConsensusOrdinals[caseId] =
      decision.abstained === true ||
      decision.finalOrdinal === null ||
      decision.finalOrdinal === undefined
        ? null
        : decision.finalOrdinal;
    if (finalConsensusOrdinals[caseId] === null) {
      unresolvedAdjudicationCaseIds.push(caseId);
    }
  }
  const overallAbstentionRate01 =
    caseIds.length > 0 ? round4(totalAbstentions / (caseIds.length * 3)) : 0;
  const thresholds = MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.thresholds;
  return {
    protocolVersion: MARKET_LEVEL_HUMAN_REVIEW_PROTOCOL_V1.protocolVersion,
    reviewerCount: 3 as const,
    reviewerIds,
    caseCount: caseIds.length,
    krippendorffAlphaOrdinal,
    pairwiseWeightedKappa,
    meanPairwiseWeightedKappa,
    exactAgreementRate:
      pairableUnits > 0 ? round4(exactUnits / pairableUnits) : 0,
    within1BandAgreementRate:
      pairableUnits > 0 ? round4(withinOneUnits / pairableUnits) : 0,
    perReviewerAbstentionRate,
    overallAbstentionRate01,
    adjudicationRequiredCaseIds,
    adjudicationApplied,
    adjudicatorId,
    unresolvedAdjudicationCaseIds,
    finalConsensusOrdinals,
    humanAgreementProvesEmpiricalRanking: false as const,
    meetsProtocolThresholds: {
      alphaPassed:
        krippendorffAlphaOrdinal >= thresholds.minKrippendorffAlphaOrdinal,
      meanWeightedKappaPassed:
        meanPairwiseWeightedKappa >= thresholds.minMeanWeightedKappa,
      abstentionRatePassed:
        overallAbstentionRate01 <= thresholds.maxAbstentionRate01,
    },
  };
}
