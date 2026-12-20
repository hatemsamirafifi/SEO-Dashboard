import { z } from "zod";
import { round4 } from "@/server/lib/keyword-difficulty/phase-5b-math";
import {
  computeKrippendorffAlphaOrdinal,
  computeWeightedCohensKappa,
  PHASE_5C_PREREGISTERED_THRESHOLDS as phase5c,
} from "@/server/lib/keyword-difficulty/phase-5c-human-review";

export const STAGE_A_HUMAN_EVALUATION_PROTOCOL = {
  version: "stage-a-human-evaluation-v1",
  ordinalCount: 20,
  pairCount: 10,
  minimumOrdinal: 16,
  minimumPairwise: 8,
  minimumWeightedKappa: phase5c.minWeightedCohensKappaInterRater,
  minimumAlpha: phase5c.minKrippendorffAlphaOrdinal,
  minimumPairwiseKappa: 0.6,
  minimumPairwiseExact: 0.8,
  minimumSpearman: phase5c.minSpearmanRhoVsHuman,
  minimumKendall: phase5c.minKendallTauBVsHuman,
  minimumOrdinalOrdering: phase5c.minPairwiseOrderingAccuracy,
} as const;

type Book = Record<string, string[][]>;
const choices = ["first_harder", "tie", "second_harder"] as const;
type SubstantiveChoice = (typeof choices)[number];
export type PairChoice = SubstantiveChoice | "insufficient_evidence";
export type PresentedPair = {
  pairId: string;
  anonymousKeywordAId: string;
  anonymousKeywordBId: string;
};

const reviewerId = z.string().trim().min(1);
const pageDate = z.iso.date();
const ordinalBand = z.number().int().min(1).max(5);
export const adjudicationSchema = z.strictObject({
  adjudicatorId: reviewerId,
  blinded: z.literal(true),
  humanOnly: z.literal(true),
  ordinal: z.array(
    z.strictObject({
      anonymousKeywordId: z.string().min(1),
      rating: ordinalBand.nullable(),
    }),
  ),
  pairwise: z.array(
    z.strictObject({
      pairId: z.string().min(1),
      choice: z.enum([...choices, "insufficient_evidence"]),
    }),
  ),
});

function cell(row: readonly string[], index: number) {
  return (row[index] ?? "").trim();
}

const missingAnswer = Symbol("missing Stage A answer");

function readTable<T, Spec>(
  rows: string[][] | undefined,
  columns: readonly string[],
  expected: ReadonlyMap<string, Spec>,
  parse: (cells: string[], spec: Spec) => T | typeof missingAnswer | undefined,
) {
  const values = new Map<string, T>();
  const counts = {
    complete: 0,
    missing: expected.size,
    invalid: 0,
    duplicates: 0,
  };
  if (!rows?.length) return { values, ...counts };
  const header = rows[0].map((value) => value.trim());
  const indices = columns.map((name) => header.indexOf(name));
  if (
    indices.includes(-1) ||
    columns.some((name) => header.indexOf(name) !== header.lastIndexOf(name))
  ) {
    counts.invalid += 1;
    return { values, ...counts };
  }

  const seen = new Set<string>();
  let unanswered = 0;
  for (const row of rows.slice(1)) {
    if (row.every((value) => !value.trim())) continue;
    const [id, ...cells] = indices.map((index) => cell(row, index));
    const spec = expected.get(id);
    if (spec === undefined) {
      counts.invalid += 1;
      continue;
    }
    if (seen.has(id)) {
      counts.duplicates += 1;
      values.delete(id);
      continue;
    }
    seen.add(id);
    const value = parse(cells, spec);
    if (value === undefined) counts.invalid += 1;
    else if (value === missingAnswer) unanswered += 1;
    else values.set(id, value);
  }
  counts.complete = values.size;
  counts.missing = expected.size - seen.size + unanswered;
  return { values, ...counts };
}

function parseRating(rating: string, insufficient: string, confidence: string) {
  if (confidence && !/^[1-5]$/u.test(confidence)) return undefined;
  const flag = insufficient.toLowerCase();
  if (flag === "yes" && !rating) return null;
  if (flag === "no" || flag === "") {
    if (!rating) return missingAnswer;
    if (/^[1-5]$/u.test(rating)) return Number(rating);
  }
  return undefined;
}

export function canonicalPairChoice(
  a: string,
  b: string,
  choice: string,
): PairChoice | undefined {
  switch (choice.trim().toLowerCase()) {
    case "a_harder":
      return a < b ? "first_harder" : "second_harder";
    case "b_harder":
      return b < a ? "first_harder" : "second_harder";
    case "roughly_equal":
      return "tie";
    case "insufficient_evidence":
      return "insufficient_evidence";
    default:
      return undefined;
  }
}

export function readStageAReview(
  book: Book,
  keywordIds: readonly string[],
  pairs: readonly PresentedPair[],
) {
  const attestations = new Map<string, z.ZodType<string>>([
    ["Reviewer_ID", reviewerId],
    ["Date_Completed_YYYY_MM_DD", pageDate],
    ["Human_Only_Attestation_Yes_No", z.literal("yes")],
  ]);
  const attestation = readTable(
    book["Instructions & Rubric"]?.map((row, index) => {
      if (index === 0 || attestations.has(cell(row, 0))) return row;
      return [];
    }),
    ["Field", "Entry"],
    attestations,
    ([value], schema) => {
      if (!value) return missingAnswer;
      const answer =
        schema === attestations.get("Human_Only_Attestation_Yes_No")
          ? value.toLowerCase()
          : value;
      return schema.safeParse(answer).success ? value : undefined;
    },
  );
  const ordinal = readTable(
    book["Keyword Ratings"],
    [
      "Anonymous_Keyword_ID",
      "Difficulty_Rating_1_to_5",
      "Insufficient_Evidence",
      "Reviewer_Confidence_1_to_5",
    ],
    new Map(keywordIds.map((id) => [id, true])),
    ([rating, insufficient, confidence]) =>
      parseRating(rating, insufficient, confidence),
  );
  const pairwise = readTable(
    book["Pairwise Comparisons"],
    [
      "Pair_ID",
      "Keyword_A_ID",
      "Keyword_B_ID",
      "Harder_Keyword_Choice",
      "Pairwise_Confidence_1_to_5",
    ],
    new Map(pairs.map((pair) => [pair.pairId, pair])),
    ([a, b, choice, confidence], pair) => {
      if (
        a !== pair.anonymousKeywordAId ||
        b !== pair.anonymousKeywordBId ||
        (confidence && !/^[1-5]$/u.test(confidence))
      )
        return undefined;
      return choice ? canonicalPairChoice(a, b, choice) : missingAnswer;
    },
  );
  const { values: ratings, ...ordinalCounts } = ordinal;
  const { values: comparisons, ...pairwiseCounts } = pairwise;
  const { values: attestationFields, ...attestationCounts } = attestation;
  const attested =
    attestation.complete === attestations.size &&
    attestation.invalid === 0 &&
    attestation.duplicates === 0;
  return {
    reviewerId: attestationFields.get("Reviewer_ID")?.toLowerCase() ?? null,
    ratings,
    comparisons,
    complete:
      attested &&
      ordinal.complete === keywordIds.length &&
      ordinal.invalid === 0 &&
      ordinal.duplicates === 0 &&
      pairwise.complete === pairs.length &&
      pairwise.invalid === 0 &&
      pairwise.duplicates === 0,
    summary: {
      attested,
      attestation: attestationCounts,
      ordinal: ordinalCounts,
      ordinalAbstentions: [...ratings.values()].filter(
        (value) => value === null,
      ).length,
      pairwise: pairwiseCounts,
      pairwiseAbstentions: [...comparisons.values()].filter(
        (value) => value === "insufficient_evidence",
      ).length,
    },
  };
}

export function ordinalAgreement(
  pairs: readonly (readonly [number | null, number | null])[],
) {
  const shared = pairs.filter(
    (pair): pair is readonly [number, number] =>
      pair[0] !== null && pair[1] !== null,
  );
  const left = shared.map(([first]) => first);
  const right = shared.map(([, second]) => second);
  const defined = shared.length >= 2 && new Set([...left, ...right]).size > 1;
  const weightedCohensKappa = defined
    ? computeWeightedCohensKappa(left, right)
    : null;
  const alphaSquaredDistance = defined
    ? computeKrippendorffAlphaOrdinal(left, right)
    : null;
  const sufficient =
    defined &&
    shared.length >= STAGE_A_HUMAN_EVALUATION_PROTOCOL.minimumOrdinal;
  return {
    sharedCount: shared.length,
    excludedCount: pairs.length - shared.length,
    oneAbstentionCount: pairs.filter(([a, b]) => (a === null) !== (b === null))
      .length,
    bothAbstainedCount: pairs.filter(([a, b]) => a === null && b === null)
      .length,
    marginals: [left, right].map((ratings) =>
      [1, 2, 3, 4, 5].map(
        (band) => ratings.filter((rating) => rating === band).length,
      ),
    ),
    weightedCohensKappa,
    alphaSquaredDistance,
    sufficient,
    passed:
      sufficient &&
      weightedCohensKappa !== null &&
      alphaSquaredDistance !== null &&
      weightedCohensKappa >=
        STAGE_A_HUMAN_EVALUATION_PROTOCOL.minimumWeightedKappa &&
      alphaSquaredDistance >= STAGE_A_HUMAN_EVALUATION_PROTOCOL.minimumAlpha,
  };
}

export function pairwiseAgreement(
  pairs: readonly (readonly [PairChoice, PairChoice])[],
) {
  const shared = pairs.filter(
    (pair): pair is readonly [SubstantiveChoice, SubstantiveChoice] =>
      pair[0] !== "insufficient_evidence" &&
      pair[1] !== "insufficient_evidence",
  );
  const n = shared.length;
  const marginals = [0, 1].map((index) =>
    choices.map(
      (choice) => shared.filter((pair) => pair[index] === choice).length,
    ),
  );
  const exact = shared.filter(([a, b]) => a === b).length;
  const agreement = n ? exact / n : null;
  const expectedMatches = marginals[0].reduce(
    (sum, count, index) => sum + count * marginals[1][index],
    0,
  );
  const kappa =
    n && expectedMatches < n * n
      ? (exact * n - expectedMatches) / (n * n - expectedMatches)
      : null;
  const sufficient =
    kappa !== null && n >= STAGE_A_HUMAN_EVALUATION_PROTOCOL.minimumPairwise;
  const criticalValue = 1.959963984540054;
  const scale = 1 + (criticalValue * criticalValue) / n;
  const midpoint =
    agreement === null
      ? 0
      : (agreement + (criticalValue * criticalValue) / (2 * n)) / scale;
  const halfWidth =
    agreement === null
      ? 0
      : (criticalValue *
          Math.sqrt(
            (agreement * (1 - agreement)) / n +
              (criticalValue * criticalValue) / (4 * n * n),
          )) /
        scale;
  return {
    sharedCount: n,
    excludedCount: pairs.length - n,
    oneAbstentionCount: pairs.filter(
      ([a, b]) =>
        (a === "insufficient_evidence") !== (b === "insufficient_evidence"),
    ).length,
    bothAbstainedCount: pairs.filter(
      ([a, b]) => a === "insufficient_evidence" && b === a,
    ).length,
    categories: choices,
    marginals,
    exactCount: exact,
    exactAgreement: agreement === null ? null : round4(agreement),
    exactWilson95:
      agreement === null
        ? null
        : [round4(midpoint - halfWidth), round4(midpoint + halfWidth)],
    cohensKappa: kappa === null ? null : round4(kappa),
    sufficient,
    passed:
      sufficient &&
      kappa >= STAGE_A_HUMAN_EVALUATION_PROTOCOL.minimumPairwiseKappa &&
      agreement !== null &&
      agreement >= STAGE_A_HUMAN_EVALUATION_PROTOCOL.minimumPairwiseExact,
  };
}
