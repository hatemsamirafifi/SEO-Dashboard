/**
 * Evaluate completed Stage A human-review `.xlsx` workbooks. Verifies human-only
 * attestation, resolves the preregistered adjudication rule, and reports
 * inter-rater agreement, model rank agreement, direct pairwise accuracy,
 * missing-evidence sensitivity, and market/niche breakdowns. Incomplete or
 * empty submissions return `awaiting_genuine_human_submissions`; no ratings are
 * fabricated.
 *
 * Usage:
 *   pnpm exec tsx scripts/evaluate-stage-a-human-submissions.ts \
 *     [--reviewer1=<xlsx>] [--reviewer2=<xlsx>] [--manifest=<json>] \
 *     [--report=<json>] [--adjudication=<json>] [--out=<json>]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { round4 } from "@/server/lib/keyword-difficulty/phase-5b-math";
import {
  computeKendallTauB,
  computeKrippendorffAlphaOrdinal,
  computeSpearmanRho,
  computeWeightedCohensKappa,
} from "@/server/lib/keyword-difficulty/phase-5c-human-review";
import { STAGE_A_NATIVE_KD_MANIFEST } from "@/server/lib/keyword-difficulty/stage-a-native-kd-manifest";
import {
  evaluateStageAValidationComparison,
  type StageAHumanObservation,
} from "@/server/lib/keyword-difficulty/stage-a-validation-harness";
import { readXlsxFile } from "./stage-a-xlsx-codec";
const DEFAULT_DIR =
  "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/stage-a-human-validation";
const DEFAULT_REPORT =
  "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/stage-a-live-run/stage-a-experimental-scoring-report.json";
const ENGINE_C_STATE = {
  status: "inactive_blocked",
  activationAllowed: false,
  numericKd: null,
} as const;

type Manifest = {
  idMap: {
    keywordId: string;
    anonymousKeywordId: string;
    countryCode: string;
    declaredIntent: string;
    keyword: string;
  }[];
};
type ReportResult = {
  keywordId: string;
  countryCode: string;
  candidateA: {
    score: number | null;
    pageStructureCoveragePct: number;
    abstained: boolean;
  };
  baselineTitleRelevance: { score: number | null };
};
type Report = {
  engineCState: {
    status: string;
    activationAllowed: boolean;
    numericKd: number | null;
  };
  keywordResults: ReportResult[];
};
type AdjudicationEntry = {
  keywordId: string;
  adjudicatedHumanOrdinal?: number | null;
  adjudicatedOrdinal?: number | null;
  ordinal?: number | null;
  abstained?: boolean;
};
type AdjudicationFile = {
  adjudications?: AdjudicationEntry[];
  items?: AdjudicationEntry[];
  entries?: AdjudicationEntry[];
};
type Rating = {
  keywordId: string;
  anonymousKeywordId: string;
  ordinal: number | null;
  insufficient: boolean;
  confidence: number | null;
  notes: string;
};
type PairwiseChoice = {
  reviewer: number;
  keywordAId: string;
  keywordBId: string;
  choice: string;
};
type ConsensusEntry = {
  keywordId: string;
  r1: Rating;
  r2: Rating;
  ordinal: number | null;
  needsAdjudication: boolean;
  adjudicated: boolean;
  reason: string;
};
type ModelRow = {
  keywordId: string;
  humanOrdinal: number;
  candidateAScore: number | null;
  titleBaselineScore: number | null;
  pageStructureCoveragePct: number;
  countryCode: string;
  niche: string;
};
type CliOptions = {
  reviewer1: string;
  reviewer2: string;
  manifest: string;
  report: string;
  adjudication: string | null;
  out: string;
};

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    reviewer1: path.join(DEFAULT_DIR, "stage-a-blinded-review-reviewer-1.xlsx"),
    reviewer2: path.join(DEFAULT_DIR, "stage-a-blinded-review-reviewer-2.xlsx"),
    manifest: path.join(DEFAULT_DIR, "stage-a-workbook-manifest.json"),
    report: DEFAULT_REPORT,
    adjudication: null,
    out: path.join(DEFAULT_DIR, "stage-a-human-submission-evaluation.json"),
  };
  for (const arg of argv) {
    if (arg.startsWith("--reviewer1="))
      options.reviewer1 = arg.slice("--reviewer1=".length);
    else if (arg.startsWith("--reviewer2="))
      options.reviewer2 = arg.slice("--reviewer2=".length);
    else if (arg.startsWith("--manifest="))
      options.manifest = arg.slice("--manifest=".length);
    else if (arg.startsWith("--report="))
      options.report = arg.slice("--report=".length);
    else if (arg.startsWith("--adjudication="))
      options.adjudication = arg.slice("--adjudication=".length);
    else if (arg.startsWith("--out=")) options.out = arg.slice("--out=".length);
  }
  return options;
}

function safeReadBook(filePath: string): Record<string, string[][]> {
  try {
    return readXlsxFile(filePath);
  } catch {
    return {};
  }
}

function readAttestation(book: Record<string, string[][]>) {
  const rows = book["Instructions & Rubric"] ?? [];
  const get = (label: string): string => {
    for (const row of rows)
      if ((row[0] ?? "").trim() === label) return (row[1] ?? "").trim();
    return "";
  };
  const reviewerId = get("Reviewer_ID");
  const date = get("Date_Completed_YYYY_MM_DD");
  const humanOnly = get("Human_Only_Attestation_Yes_No");
  const normalized = humanOnly.toLowerCase();
  const attested =
    reviewerId !== "" &&
    date !== "" &&
    normalized === "yes" &&
    !normalized.includes("ai");
  return { reviewerId, date, humanOnly, attested };
}

function columnIndex(header: readonly string[], name: string): number {
  return header.findIndex((value) => value.trim() === name);
}

function cell(row: readonly string[], index: number): string {
  return index >= 0 && index < row.length ? (row[index] ?? "").trim() : "";
}

function parseOrdinal(value: string): number | null {
  return /^[1-5]$/.test(value) ? Number.parseInt(value, 10) : null;
}

function normalizeChoice(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (normalized === "a_harder") return "A_Harder";
  if (normalized === "b_harder") return "B_Harder";
  if (normalized === "roughly_equal") return "Roughly_Equal";
  if (normalized === "insufficient_evidence") return "Insufficient_Evidence";
  return value.trim();
}

function readRatings(
  book: Record<string, string[][]>,
  anonToKeyword: ReadonlyMap<string, string>,
): Rating[] {
  const rows = book["Keyword Ratings"] ?? [];
  if (rows.length < 2) return [];
  const header = rows[0];
  const idIndex = columnIndex(header, "Anonymous_Keyword_ID");
  const ratingIndex = columnIndex(header, "Difficulty_Rating_1_to_5");
  const insufficientIndex = columnIndex(header, "Insufficient_Evidence");
  const confidenceIndex = columnIndex(header, "Reviewer_Confidence_1_to_5");
  const notesIndex = columnIndex(header, "Reasoning_Notes");
  const ratings: Rating[] = [];
  for (let index = 1; index < rows.length; index += 1) {
    const anonymousKeywordId = cell(rows[index], idIndex);
    const keywordId = anonToKeyword.get(anonymousKeywordId);
    if (!keywordId) continue;
    ratings.push({
      keywordId,
      anonymousKeywordId,
      ordinal: parseOrdinal(cell(rows[index], ratingIndex)),
      insufficient:
        cell(rows[index], insufficientIndex).toLowerCase() === "yes",
      confidence: parseOrdinal(cell(rows[index], confidenceIndex)),
      notes: cell(rows[index], notesIndex),
    });
  }
  return ratings;
}

function readPairwise(
  book: Record<string, string[][]>,
  anonToKeyword: ReadonlyMap<string, string>,
  reviewer: number,
): PairwiseChoice[] {
  const rows = book["Pairwise Comparisons"] ?? [];
  if (rows.length < 2) return [];
  const header = rows[0];
  const aIndex = columnIndex(header, "Keyword_A_ID");
  const bIndex = columnIndex(header, "Keyword_B_ID");
  const choiceIndex = columnIndex(header, "Harder_Keyword_Choice");
  const choices: PairwiseChoice[] = [];
  for (let index = 1; index < rows.length; index += 1) {
    const keywordAId = anonToKeyword.get(cell(rows[index], aIndex));
    const keywordBId = anonToKeyword.get(cell(rows[index], bIndex));
    const choice = normalizeChoice(cell(rows[index], choiceIndex));
    if (keywordAId && keywordBId && choice)
      choices.push({ reviewer, keywordAId, keywordBId, choice });
  }
  return choices;
}

function readAdjudication(filePath: string | null): Map<string, number | null> {
  const map = new Map<string, number | null>();
  if (!filePath) return map;
  const data = JSON.parse(readFileSync(filePath, "utf8")) as AdjudicationFile;
  for (const entry of data.adjudications ?? data.items ?? data.entries ?? []) {
    if (!entry.keywordId) continue;
    if (entry.abstained) {
      map.set(entry.keywordId, null);
      continue;
    }
    const value =
      entry.adjudicatedHumanOrdinal ??
      entry.adjudicatedOrdinal ??
      entry.ordinal ??
      null;
    if (value !== null && Number.isInteger(value) && value >= 1 && value <= 5)
      map.set(entry.keywordId, value);
  }
  return map;
}

function buildConsensus(
  rater1: ReadonlyMap<string, Rating>,
  rater2: ReadonlyMap<string, Rating>,
  keywordIds: readonly string[],
  adjudication: ReadonlyMap<string, number | null>,
): { entries: ConsensusEntry[]; unresolved: string[] } {
  const entries: ConsensusEntry[] = [];
  const unresolved: string[] = [];
  for (const keywordId of keywordIds) {
    const r1 = rater1.get(keywordId);
    const r2 = rater2.get(keywordId);
    if (!r1 || !r2) {
      unresolved.push(keywordId);
      continue;
    }
    const r1Abstain = r1.insufficient || r1.ordinal === null;
    const r2Abstain = r2.insufficient || r2.ordinal === null;
    let ordinal: number | null = null;
    let needsAdjudication = false;
    let adjudicated = false;
    let reason = "";
    if (r1Abstain && r2Abstain) reason = "both_abstained";
    else if (r1Abstain !== r2Abstain) {
      needsAdjudication = true;
      reason = "abstention_disagreement";
    } else if (Math.abs((r1.ordinal as number) - (r2.ordinal as number)) >= 2) {
      needsAdjudication = true;
      reason = "ordinal_difference_at_least_2";
    } else {
      ordinal = Math.round(
        ((r1.ordinal as number) + (r2.ordinal as number)) / 2,
      );
      reason = "midpoint_within_1";
    }
    if (needsAdjudication && adjudication.has(keywordId)) {
      ordinal = adjudication.get(keywordId) ?? null;
      adjudicated = true;
    }
    if (needsAdjudication && !adjudicated) unresolved.push(keywordId);
    entries.push({
      keywordId,
      r1,
      r2,
      ordinal,
      needsAdjudication,
      adjudicated,
      reason,
    });
  }
  return { entries, unresolved };
}

function summarizeReviewer(
  ratings: readonly Rating[],
  attestation: { attested: boolean },
) {
  const byKeyword = new Map<string, Rating>();
  for (const rating of ratings) byKeyword.set(rating.keywordId, rating);
  const values = [...byKeyword.values()];
  return {
    completedCount: values.filter(
      (rating) => rating.ordinal !== null || rating.insufficient,
    ).length,
    insufficientEvidenceCount: values.filter((rating) => rating.insufficient)
      .length,
    attested: attestation.attested,
  };
}

function summarizeModel(
  rows: readonly ModelRow[],
  pick: (row: ModelRow) => number | null,
) {
  const scored: { score: number; humanOrdinal: number }[] = [];
  for (const row of rows) {
    const score = pick(row);
    if (score !== null && Number.isFinite(score))
      scored.push({ score, humanOrdinal: row.humanOrdinal });
  }
  let pairsTotal = 0;
  let pairsCorrect = 0;
  for (let i = 0; i < scored.length; i += 1) {
    for (let j = i + 1; j < scored.length; j += 1) {
      const humanDifference = scored[i].humanOrdinal - scored[j].humanOrdinal;
      if (humanDifference === 0) continue;
      pairsTotal += 1;
      if ((scored[i].score - scored[j].score) * humanDifference > 0)
        pairsCorrect += 1;
    }
  }
  return {
    sampleCount: rows.length,
    scorableCount: scored.length,
    abstainedCount: rows.length - scored.length,
    spearmanRho:
      scored.length >= 2
        ? computeSpearmanRho(
            scored.map((row) => row.score),
            scored.map((row) => row.humanOrdinal),
          )
        : 0,
    kendallTauB:
      scored.length >= 2
        ? computeKendallTauB(
            scored.map((row) => row.score),
            scored.map((row) => row.humanOrdinal),
          )
        : 0,
    pairwiseOrderingAccuracy:
      pairsTotal > 0 ? round4(pairsCorrect / pairsTotal) : 0,
  };
}

function groupSummary(
  rows: readonly ModelRow[],
  predicate: (row: ModelRow) => boolean,
) {
  const group = rows.filter(predicate);
  return {
    sampleCount: group.length,
    candidateA: summarizeModel(group, (row) => row.candidateAScore),
    titleBaseline: summarizeModel(group, (row) => row.titleBaselineScore),
  };
}

function evaluatePairwise(
  choices: readonly PairwiseChoice[],
  reportByKeyword: ReadonlyMap<string, ReportResult>,
) {
  const perReviewer = new Map<
    number,
    { decisive: number; correct: number; excluded: number }
  >();
  for (const choice of choices) {
    const stats = perReviewer.get(choice.reviewer) ?? {
      decisive: 0,
      correct: 0,
      excluded: 0,
    };
    if (choice.choice !== "A_Harder" && choice.choice !== "B_Harder") {
      stats.excluded += 1;
      perReviewer.set(choice.reviewer, stats);
      continue;
    }
    const scoreA =
      reportByKeyword.get(choice.keywordAId)?.candidateA.score ?? null;
    const scoreB =
      reportByKeyword.get(choice.keywordBId)?.candidateA.score ?? null;
    if (scoreA === null || scoreB === null || scoreA === scoreB) {
      stats.excluded += 1;
      perReviewer.set(choice.reviewer, stats);
      continue;
    }
    stats.decisive += 1;
    if (
      (choice.choice === "A_Harder" && scoreA > scoreB) ||
      (choice.choice === "B_Harder" && scoreB > scoreA)
    )
      stats.correct += 1;
    perReviewer.set(choice.reviewer, stats);
  }
  let decisive = 0;
  let correct = 0;
  let excluded = 0;
  const reviewers = [...perReviewer.entries()].map(([reviewer, stats]) => {
    decisive += stats.decisive;
    correct += stats.correct;
    excluded += stats.excluded;
    return {
      reviewer,
      ...stats,
      accuracy: stats.decisive > 0 ? round4(stats.correct / stats.decisive) : 0,
    };
  });
  return {
    decisiveCount: decisive,
    correctCount: correct,
    excludedCount: excluded,
    accuracy: decisive > 0 ? round4(correct / decisive) : 0,
    perReviewer: reviewers,
  };
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(
    readFileSync(options.manifest, "utf8"),
  ) as Manifest;
  const report = JSON.parse(readFileSync(options.report, "utf8")) as Report;
  const anonToKeyword = new Map(
    manifest.idMap.map((entry) => [entry.anonymousKeywordId, entry.keywordId]),
  );
  const keywordIds = manifest.idMap.map((entry) => entry.keywordId);
  const reportByKeyword = new Map(
    report.keywordResults.map((entry) => [entry.keywordId, entry]),
  );
  const manifestById = new Map(
    STAGE_A_NATIVE_KD_MANIFEST.map((entry) => [entry.id, entry]),
  );

  const book1 = safeReadBook(options.reviewer1);
  const book2 = safeReadBook(options.reviewer2);
  const attestation1 = readAttestation(book1);
  const attestation2 = readAttestation(book2);
  const ratings1 = readRatings(book1, anonToKeyword);
  const ratings2 = readRatings(book2, anonToKeyword);
  const reviewer1 = summarizeReviewer(ratings1, attestation1);
  const reviewer2 = summarizeReviewer(ratings2, attestation2);

  if (
    reviewer1.completedCount < 20 ||
    reviewer2.completedCount < 20 ||
    !reviewer1.attested ||
    !reviewer2.attested
  ) {
    console.log(
      JSON.stringify(
        {
          status: "awaiting_genuine_human_submissions",
          engineCState: ENGINE_C_STATE,
          feasibilityValidationOnly: true,
          weightsModified: false,
          reviewer1,
          reviewer2,
          message:
            "Human workbooks are missing, incomplete, or unattested. No ratings, labels, or scores were fabricated; evaluation is deferred until genuine human submissions are complete.",
        },
        null,
        2,
      ),
    );
    process.exitCode = 0;
    return;
  }

  const consensus = buildConsensus(
    new Map(ratings1.map((rating) => [rating.keywordId, rating])),
    new Map(ratings2.map((rating) => [rating.keywordId, rating])),
    keywordIds,
    readAdjudication(options.adjudication),
  );
  if (consensus.unresolved.length > 0) {
    console.log(
      JSON.stringify(
        {
          status: "awaiting_adjudication",
          engineCState: ENGINE_C_STATE,
          feasibilityValidationOnly: true,
          weightsModified: false,
          unresolvedKeywordIds: consensus.unresolved,
          message:
            "Human ratings are complete, but blinded adjudication is required where ordinal differences are >= 2 or abstention disagrees. No adjudicated values were fabricated.",
        },
        null,
        2,
      ),
    );
    process.exitCode = 0;
    return;
  }

  const modelRows: ModelRow[] = consensus.entries
    .filter((entry) => entry.ordinal !== null)
    .map((entry) => {
      const result = reportByKeyword.get(entry.keywordId);
      const manifestRow = manifestById.get(entry.keywordId);
      return {
        keywordId: entry.keywordId,
        humanOrdinal: entry.ordinal as number,
        candidateAScore: result?.candidateA.score ?? null,
        titleBaselineScore: result?.baselineTitleRelevance.score ?? null,
        pageStructureCoveragePct:
          result?.candidateA.pageStructureCoveragePct ?? 0,
        countryCode: result?.countryCode ?? manifestRow?.countryCode ?? "",
        niche: manifestRow?.niche ?? "unknown",
      };
    });

  const bothRated = consensus.entries.filter(
    (entry) =>
      entry.ordinal !== null &&
      !entry.r1.insufficient &&
      !entry.r2.insufficient &&
      entry.r1.ordinal !== null &&
      entry.r2.ordinal !== null,
  );
  const observations: StageAHumanObservation[] = bothRated.map((entry) => {
    const result = reportByKeyword.get(entry.keywordId);
    const coverage = result?.candidateA.pageStructureCoveragePct ?? 0;
    return {
      keywordId: entry.keywordId,
      isAiGeneratedLabel: false,
      raterOrdinals: [entry.r1.ordinal as number, entry.r2.ordinal as number],
      adjudicatedHumanOrdinal: entry.ordinal as number,
      adjudicatorBlinded: true,
      candidateAScore: result?.candidateA.score ?? null,
      candidateBScore: null,
      titleBaselineScore: result?.baselineTitleRelevance.score ?? null,
      domainBaselineScore: null,
      oprMissingRate01: 1,
      pageStructureMissingRate01: round4(1 - coverage / 100),
    };
  });
  const harness = evaluateStageAValidationComparison({
    observations,
    oprDerivedUseAuthorized: false,
  });

  const rater1Ordinals = bothRated.map((entry) => entry.r1.ordinal as number);
  const rater2Ordinals = bothRated.map((entry) => entry.r2.ordinal as number);
  const interRaterAgreement = {
    ratedByBothCount: bothRated.length,
    weightedCohensKappa:
      bothRated.length > 0
        ? computeWeightedCohensKappa(rater1Ordinals, rater2Ordinals)
        : 0,
    krippendorffAlphaOrdinal:
      bothRated.length >= 2
        ? computeKrippendorffAlphaOrdinal(rater1Ordinals, rater2Ordinals)
        : 0,
  };

  const insufficient1 = reviewer1.insufficientEvidenceCount;
  const insufficient2 = reviewer2.insufficientEvidenceCount;
  const missingEvidenceSensitivity = {
    pageStructureCoverageBelow80: groupSummary(
      modelRows,
      (row) => row.pageStructureCoveragePct < 80,
    ),
    pageStructureCoverageAtLeast80: groupSummary(
      modelRows,
      (row) => row.pageStructureCoveragePct >= 80,
    ),
    reviewer1: {
      insufficientEvidenceCount: insufficient1,
      insufficientEvidenceRatePct: round4(
        (insufficient1 / keywordIds.length) * 100,
      ),
    },
    reviewer2: {
      insufficientEvidenceCount: insufficient2,
      insufficientEvidenceRatePct: round4(
        (insufficient2 / keywordIds.length) * 100,
      ),
    },
    combined: {
      insufficientEvidenceCount: insufficient1 + insufficient2,
      insufficientEvidenceRatePct: round4(
        ((insufficient1 + insufficient2) / (keywordIds.length * 2)) * 100,
      ),
    },
  };
  const output = {
    status: "evaluation_complete",
    generatedAt: new Date().toISOString(),
    feasibilityValidationOnly: true,
    productionAccuracyClaimed: false,
    weightsModified: false,
    engineCState: ENGINE_C_STATE,
    inputs: {
      reviewer1: options.reviewer1,
      reviewer2: options.reviewer2,
      manifest: options.manifest,
      report: options.report,
      adjudication: options.adjudication,
    },
    sample: {
      keywordCount: keywordIds.length,
      scorableConsensusCount: modelRows.length,
      bothRatedCount: bothRated.length,
      adjudicatedCount: consensus.entries.filter((entry) => entry.adjudicated)
        .length,
      bothAbstainedCount: consensus.entries.filter(
        (entry) => entry.reason === "both_abstained",
      ).length,
    },
    interRaterAgreement,
    harness,
    adjudicatedConsensus: {
      candidateA: summarizeModel(modelRows, (row) => row.candidateAScore),
      titleBaseline: summarizeModel(modelRows, (row) => row.titleBaselineScore),
    },
    directPairwise: evaluatePairwise(
      [
        ...readPairwise(book1, anonToKeyword, 1),
        ...readPairwise(book2, anonToKeyword, 2),
      ],
      reportByKeyword,
    ),
    missingEvidenceSensitivity,
    breakdown: {
      market: {
        EG: groupSummary(modelRows, (row) => row.countryCode === "EG"),
        SA: groupSummary(modelRows, (row) => row.countryCode === "SA"),
      },
      niche: {
        sports_turf: groupSummary(
          modelRows,
          (row) => row.niche === "sports_construction",
        ),
        control_non_sports: groupSummary(
          modelRows,
          (row) => row.niche !== "sports_construction",
        ),
      },
    },
    limitations: {
      feasibilityValidationOnly: true,
      productionAccuracyClaimed: false,
      weightsModified: false,
      engineCState: ENGINE_C_STATE,
      sampleKeywordLimitNote:
        "20-keyword Stage A sample evaluates feasibility and ranking stability only; insufficient for production calibration or global accuracy claims.",
    },
  };
  mkdirSync(path.dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(output, null, 2)}\n`);
  console.log(
    JSON.stringify(
      {
        status: output.status,
        out: options.out,
        interRaterAgreement,
        candidateASpearman: output.adjudicatedConsensus.candidateA.spearmanRho,
        titleBaselineSpearman:
          output.adjudicatedConsensus.titleBaseline.spearmanRho,
        directPairwiseAccuracy: output.directPairwise.accuracy,
      },
      null,
      2,
    ),
  );
  process.exitCode = 0;
}

main();
