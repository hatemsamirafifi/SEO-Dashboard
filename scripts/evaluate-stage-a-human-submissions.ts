/**
 * Offline, custodian-only feasibility evaluator for the frozen Stage A review.
 * Pass genuine completed copies as --reviewer1 and --reviewer2. The default
 * inputs are the frozen blank workbooks. All flags use --name=value syntax.
 * Use --out for a new owner-readable file of aggregate results.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { z } from "zod";
import { evaluateStageAFeasibility } from "./stage-a-human-evaluation-metrics";
import {
  adjudicationSchema,
  ordinalAgreement,
  pairwiseAgreement,
  readStageAReview,
  STAGE_A_HUMAN_EVALUATION_PROTOCOL as protocol,
  type PairChoice,
} from "./stage-a-human-evaluation-protocol";
import { readXlsxFile } from "./stage-a-xlsx-codec";

const DEFAULT_DIR =
  "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/stage-a-human-validation";
const DEFAULT_REPORT =
  "/home/hatem/.gemini/antigravity/brain/7f3ded2b-7e5a-41c7-b163-bf15cf4fe29a/scratch/stage-a-live-run/stage-a-experimental-scoring-report.json";
const ENGINE_C_STATE = {
  status: "inactive_blocked",
  activationAllowed: false,
  numericKd: null,
  isValidatedKd: false,
} as const;

const frozenHashes = {
  manifest: "fcf2296bb6ab0c6603bc476599608b6e9381dadd9dffa6bb0d4f192518cdf9ac",
  report: "06e5658314e32ef9cd43336940c12988981ef15b39a41f285ad70b7b0a3d7b4a",
};
const pairSchema = z.object({
  pairId: z.string().min(1),
  anonymousKeywordAId: z.string().min(1),
  anonymousKeywordBId: z.string().min(1),
});
const manifestSchema = z.object({
  idMap: z
    .array(
      z.object({
        keywordId: z.string().min(1),
        anonymousKeywordId: z.string().min(1),
      }),
    )
    .length(protocol.ordinalCount),
  pairwiseMap: z.object({
    reviewer1: z.array(pairSchema).length(protocol.pairCount),
    reviewer2: z.array(pairSchema).length(protocol.pairCount),
  }),
});
const score = z.number().min(0).max(100).nullable();
const reportSchema = z.object({
  engineCState: z.object({
    status: z.literal(ENGINE_C_STATE.status),
    activationAllowed: z.literal(false),
    numericKd: z.null(),
  }),
  keywordResults: z
    .array(
      z.object({
        keywordId: z.string().min(1),
        candidateA: z.object({
          score,
          pageStructureCoveragePct: z.number().min(0).max(100),
        }),
        baselineTitleRelevance: z.object({ score }),
      }),
    )
    .length(protocol.ordinalCount),
});

function parseArgs(argv: readonly string[]) {
  const options = {
    reviewer1: path.join(DEFAULT_DIR, "stage-a-blinded-review-reviewer-1.xlsx"),
    reviewer2: path.join(DEFAULT_DIR, "stage-a-blinded-review-reviewer-2.xlsx"),
    manifest: path.join(DEFAULT_DIR, "stage-a-workbook-manifest.json"),
    report: DEFAULT_REPORT,
    adjudication: "",
    out: "",
  };
  const keys = z.enum([
    "reviewer1",
    "reviewer2",
    "manifest",
    "report",
    "adjudication",
    "out",
  ]);
  const seen = new Set<string>();
  for (const arg of argv) {
    const match = /^--([^=]+)=(.+)$/u.exec(arg);
    const key = keys.safeParse(match?.[1]);
    if (!match || !key.success || seen.has(key.data))
      throw new Error("Invalid or repeated evaluator option");
    seen.add(key.data);
    options[key.data] = match[2];
  }
  return options;
}

function readFrozenJson(file: string, expected: string) {
  const bytes = readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== expected) {
    throw new Error("Frozen Stage A input SHA-256 mismatch");
  }
  return JSON.parse(bytes.toString("utf8")) as unknown;
}

function readBook(file: string) {
  try {
    return { book: readXlsxFile(file), readable: true };
  } catch {
    return { book: {}, readable: false };
  }
}

function uniquePendingDecisions<T, K>(
  entries: readonly T[],
  pending: ReadonlySet<string>,
  key: (entry: T) => string,
  value: (entry: T) => K,
) {
  const result = new Map<string, K>();
  for (const entry of entries) {
    const id = key(entry);
    if (!pending.has(id) || result.has(id)) {
      throw new Error("Duplicate or unsolicited Stage A adjudication decision");
    }
    result.set(id, value(entry));
  }
  return result;
}

function evaluate(options: ReturnType<typeof parseArgs>) {
  const manifest = manifestSchema.parse(
    readFrozenJson(options.manifest, frozenHashes.manifest),
  );
  const report = reportSchema.parse(
    readFrozenJson(options.report, frozenHashes.report),
  );
  const ids = manifest.idMap.map(
    ({ anonymousKeywordId }) => anonymousKeywordId,
  );
  const reports = new Map(
    report.keywordResults.map((entry) => [entry.keywordId, entry]),
  );
  const results = new Map(
    manifest.idMap.map(({ anonymousKeywordId, keywordId }) => [
      anonymousKeywordId,
      reports.get(keywordId),
    ]),
  );
  const firstBook = readBook(options.reviewer1);
  const secondBook = readBook(options.reviewer2);
  const first = readStageAReview(
    firstBook.book,
    ids,
    manifest.pairwiseMap.reviewer1,
  );
  const second = readStageAReview(
    secondBook.book,
    ids,
    manifest.pairwiseMap.reviewer2,
  );
  const distinctReviewerIds =
    first.reviewerId !== null &&
    second.reviewerId !== null &&
    first.reviewerId !== second.reviewerId;
  const intake = {
    reviewer1: { ...first.summary, readable: firstBook.readable },
    reviewer2: { ...second.summary, readable: secondBook.readable },
    distinctReviewerIds,
  };
  if (!first.complete || !second.complete || !distinctReviewerIds) {
    return { status: "awaiting_genuine_human_submissions", intake };
  }

  const pairIds = manifest.pairwiseMap.reviewer1.map(({ pairId }) => pairId);
  const ratings = ids.map((id) => {
    const a = first.ratings.get(id);
    const b = second.ratings.get(id);
    if (a === undefined || b === undefined) {
      throw new Error(
        "Complete reviews must contain the same frozen keyword IDs",
      );
    }
    return [a, b] as const;
  });
  const comparisons = pairIds.map((id) => {
    const a = first.comparisons.get(id);
    const b = second.comparisons.get(id);
    if (a === undefined || b === undefined) {
      throw new Error("Complete reviews must contain the same frozen pair IDs");
    }
    return [a, b] as const;
  });
  const ordinalStats = ordinalAgreement(ratings);
  const pairwiseStats = pairwiseAgreement(comparisons);
  const interRaterAgreement = {
    ordinal: ordinalStats,
    pairwise: pairwiseStats,
  };
  const review = { intake, interRaterAgreement };
  if (!ordinalStats.sufficient || !pairwiseStats.sufficient) {
    return {
      status: "insufficient_evidence",
      reason: "reviewer_agreement_sample",
      ...review,
    };
  }
  if (!ordinalStats.passed || !pairwiseStats.passed) {
    return { status: "agreement_below_threshold", ...review };
  }

  const ordinalConsensus = new Map<string, number | null>();
  const pairwiseConsensus = new Map<string, PairChoice>();
  const pendingOrdinal = new Set<string>();
  const pendingPairs = new Set<string>();
  for (const [index, [a, b]] of ratings.entries()) {
    const id = ids[index];
    if (a === b) ordinalConsensus.set(id, a);
    else if (a !== null && b !== null && Math.abs(a - b) < 2) {
      ordinalConsensus.set(id, Math.round((a + b) / 2));
    } else pendingOrdinal.add(id);
  }
  for (const [index, [a, b]] of comparisons.entries()) {
    const id = pairIds[index];
    if (a === b) pairwiseConsensus.set(id, a);
    else pendingPairs.add(id);
  }
  if (options.adjudication) {
    const submitted = adjudicationSchema.safeParse(
      JSON.parse(readFileSync(options.adjudication, "utf8")) as unknown,
    );
    if (!submitted.success) throw new Error("Invalid human adjudication input");
    const decision = submitted.data;
    const adjudicator = decision.adjudicatorId.toLowerCase();
    if (adjudicator === first.reviewerId || adjudicator === second.reviewerId) {
      throw new Error("A reviewer cannot adjudicate their own study");
    }
    const ordinal = uniquePendingDecisions(
      decision.ordinal,
      pendingOrdinal,
      (entry) => entry.anonymousKeywordId,
      (entry) => entry.rating,
    );
    const pairwise = uniquePendingDecisions(
      decision.pairwise,
      pendingPairs,
      (entry) => entry.pairId,
      (entry) => entry.choice,
    );
    for (const [id, rating] of ordinal) ordinalConsensus.set(id, rating);
    for (const [id, choice] of pairwise) pairwiseConsensus.set(id, choice);
  }
  const openOrdinal = [...pendingOrdinal].filter(
    (id) => !ordinalConsensus.has(id),
  );
  const openPairs = [...pendingPairs].filter(
    (id) => !pairwiseConsensus.has(id),
  );
  if (openOrdinal.length || openPairs.length) {
    return {
      status: "awaiting_adjudication",
      ...review,
      unresolved: { anonymousKeywordIds: openOrdinal, pairIds: openPairs },
    };
  }

  return {
    ...review,
    adjudicatedCount: {
      ordinal: pendingOrdinal.size,
      pairwise: pendingPairs.size,
    },
    ...evaluateStageAFeasibility(
      results,
      manifest.pairwiseMap.reviewer1,
      ordinalConsensus,
      pairwiseConsensus,
    ),
  };
}

const options = parseArgs(process.argv.slice(2));
const payload = {
  protocolVersion: protocol.version,
  frozenInputSha256: frozenHashes,
  engineCState: ENGINE_C_STATE,
  feasibilityValidationOnly: true,
  productionAccuracyClaimed: false,
  weightsModified: false,
  ...evaluate(options),
};
const json = `${JSON.stringify(payload, null, 2)}\n`;
if (options.out) {
  mkdirSync(path.dirname(options.out), { recursive: true });
  writeFileSync(options.out, json, { flag: "wx", mode: 0o600 });
} else {
  process.stdout.write(json);
}
