import { describe, expect, it } from "vitest";
import { evaluateStageAFeasibility } from "../../../../scripts/stage-a-human-evaluation-metrics";
import {
  adjudicationSchema,
  canonicalPairChoice,
  ordinalAgreement,
  pairwiseAgreement,
  readStageAReview,
  type PairChoice,
} from "../../../../scripts/stage-a-human-evaluation-protocol";

describe("Stage A preregistered evaluation", () => {
  it("normalizes mirrored A/B presentation and preserves ties and abstentions", () => {
    expect(canonicalPairChoice("X", "Y", "A_Harder")).toBe("first_harder");
    expect(canonicalPairChoice("Y", "X", "b_harder")).toBe("first_harder");
    expect(canonicalPairChoice("Y", "X", "A_Harder")).toBe("second_harder");
    expect(canonicalPairChoice("Y", "X", "Roughly_Equal")).toBe("tie");
    expect(canonicalPairChoice("Y", "X", "Insufficient_Evidence")).toBe(
      "insufficient_evidence",
    );
    expect(canonicalPairChoice("Y", "X", "invalid")).toBeUndefined();
  });

  it("uses the canonical three-category contingency table and Wilson interval", () => {
    const pairs: (readonly [PairChoice, PairChoice])[] = [
      ...Array.from(
        { length: 3 },
        () => ["first_harder", "first_harder"] as const,
      ),
      ...Array.from(
        { length: 3 },
        () => ["second_harder", "second_harder"] as const,
      ),
      ["tie", "tie"],
      ["tie", "first_harder"],
      ["insufficient_evidence", "tie"],
      ["insufficient_evidence", "insufficient_evidence"],
    ];
    expect(pairwiseAgreement(pairs)).toMatchObject({
      sharedCount: 8,
      excludedCount: 2,
      oneAbstentionCount: 1,
      bothAbstainedCount: 1,
      marginals: [
        [3, 2, 3],
        [4, 1, 3],
      ],
      exactCount: 7,
      exactAgreement: 0.875,
      exactWilson95: [0.5291, 0.9776],
      cohensKappa: 0.8049,
      sufficient: true,
      passed: true,
    });
  });

  it("fails the pairwise gate when evidence is sparse, constant or discordant", () => {
    expect(
      pairwiseAgreement(
        Array.from({ length: 7 }, () => ["tie", "first_harder"]),
      ),
    ).toMatchObject({
      sufficient: false,
      passed: false,
    });
    expect(
      pairwiseAgreement(Array.from({ length: 10 }, () => ["tie", "tie"])),
    ).toMatchObject({
      cohensKappa: null,
      exactAgreement: 1,
      sufficient: false,
      passed: false,
    });
    expect(
      pairwiseAgreement(
        Array.from({ length: 10 }, (_, i) =>
          i % 2
            ? ["first_harder", "second_harder"]
            : ["second_harder", "first_harder"],
        ),
      ),
    ).toMatchObject({ cohensKappa: -1, sufficient: true, passed: false });
  });

  it("keeps ordinal abstentions out of the weighted statistics and enforces the floor", () => {
    const perfect = Array.from(
      { length: 16 },
      (_, i) => [(i % 5) + 1, (i % 5) + 1] as const,
    );
    expect(
      ordinalAgreement([...perfect, [null, null], [1, null]]),
    ).toMatchObject({
      sharedCount: 16,
      excludedCount: 2,
      oneAbstentionCount: 1,
      bothAbstainedCount: 1,
      weightedCohensKappa: 1,
      alphaSquaredDistance: 1,
      sufficient: true,
      passed: true,
    });
    expect(ordinalAgreement(perfect.slice(1))).toMatchObject({
      sufficient: false,
      passed: false,
    });
    expect(
      ordinalAgreement(Array.from({ length: 20 }, () => [3, 3])),
    ).toMatchObject({
      weightedCohensKappa: null,
      alphaSquaredDistance: null,
      sufficient: false,
    });
  });

  it("reports missing sheets and refuses incomplete intake", () => {
    expect(readStageAReview({}, ["example"], []).summary).toMatchObject({
      attested: false,
      ordinal: { complete: 0, missing: 1 },
    });
  });

  it("rejects duplicate, missing, contradictory and unknown ordinal input fragments", () => {
    const review = readStageAReview(
      {
        "Keyword Ratings": [
          [
            "Anonymous_Keyword_ID",
            "Difficulty_Rating_1_to_5",
            "Insufficient_Evidence",
            "Reviewer_Confidence_1_to_5",
          ],
          ["duplicate", "4", "No", "2"],
          ["duplicate", "4", "No", "2"],
          ["contradiction", "4", "Yes", ""],
          ["wrong-confidence", "4", "No", "9"],
          ["unknown", "5", "No", ""],
          ["blank", "", "", ""],
          ["abstain", "", "Yes", ""],
        ],
      },
      [
        "duplicate",
        "contradiction",
        "wrong-confidence",
        "blank",
        "absent",
        "abstain",
      ],
      [],
    );
    expect(review.complete).toBe(false);
    expect(review.summary.ordinal).toEqual({
      complete: 1,
      missing: 2,
      invalid: 3,
      duplicates: 1,
    });
    expect(review.summary.ordinalAbstentions).toBe(1);
  });

  it("rejects altered pairs, invalid choices, and duplicate headers", () => {
    const review = readStageAReview(
      {
        "Keyword Ratings": [["Anonymous_Keyword_ID", "Anonymous_Keyword_ID"]],
        "Pairwise Comparisons": [
          [
            "Pair_ID",
            "Keyword_A_ID",
            "Keyword_B_ID",
            "Harder_Keyword_Choice",
            "Pairwise_Confidence_1_to_5",
          ],
          ["p1", "Y", "X", "A_Harder", ""],
          ["p2", "X", "Y", "not-a-choice", ""],
        ],
      },
      ["X", "Y"],
      [
        { pairId: "p1", anonymousKeywordAId: "X", anonymousKeywordBId: "Y" },
        { pairId: "p2", anonymousKeywordAId: "X", anonymousKeywordBId: "Y" },
      ],
    );
    expect(review.summary.ordinal.invalid).toBe(1);
    expect(review.summary.pairwise.invalid).toBe(2);
  });

  it("rejects an adjudication payload with empty or unblinded credentials", () => {
    expect(
      adjudicationSchema.safeParse({ blinded: false, humanOnly: false })
        .success,
    ).toBe(false);
  });

  it("requires shared scorable model rows and canonical direct answers for feasibility", () => {
    const ids = Array.from({ length: 16 }, (_, index) =>
      String(index).padStart(2, "0"),
    );
    const ordinalVector = new Map(
      ids.map((id, index) => [id, 1 + Math.floor(index / 4)]),
    );
    const scores = new Map(
      ids.map((id, index) => [
        id,
        {
          keywordId: id,
          candidateA: { score: index, pageStructureCoveragePct: 100 },
          baselineTitleRelevance: { score: 100 - index },
        },
      ]),
    );
    const pairs = Array.from({ length: 8 }, (_, index) => ({
      pairId: String(index),
      anonymousKeywordAId: ids[2 * index + 1],
      anonymousKeywordBId: ids[2 * index],
    }));
    const pairVector = new Map(
      pairs.map(({ pairId }) => [pairId, "second_harder" as const]),
    );
    expect(
      evaluateStageAFeasibility(scores, pairs, ordinalVector, pairVector),
    ).toMatchObject({
      status: "evaluation_complete",
      feasibilityAccepted: true,
      adjudicatedConsensus: { sharedCount: 16 },
      directPairwise: { correctCount: 8, accuracy: 1 },
    });
    scores.delete(ids[0]);
    expect(
      evaluateStageAFeasibility(scores, pairs, ordinalVector, pairVector),
    ).toMatchObject({
      status: "insufficient_evidence",
      feasibilityAccepted: false,
      adjudicatedConsensus: { sharedCount: 15 },
      directPairwise: { scorableCount: 7 },
    });
  });
});
