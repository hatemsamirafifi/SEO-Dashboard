import { round4 } from "@/server/lib/keyword-difficulty/phase-5b-math";
import {
  computeKendallTauB,
  computeSpearmanRho,
} from "@/server/lib/keyword-difficulty/phase-5c-human-review";
import { STAGE_A_NATIVE_KD_MANIFEST } from "@/server/lib/keyword-difficulty/stage-a-native-kd-manifest";
import {
  STAGE_A_HUMAN_EVALUATION_PROTOCOL as protocol,
  type PairChoice,
  type PresentedPair,
} from "./stage-a-human-evaluation-protocol";

type FrozenScore = {
  keywordId: string;
  candidateA: { score: number | null; pageStructureCoveragePct: number };
  baselineTitleRelevance: { score: number | null };
};

type ModelRow = {
  human: number;
  candidate: number | null;
  baseline: number | null;
  country: string;
  niche: string;
  coverage: number;
};

function rankMetrics(
  rows: readonly ModelRow[],
  name: "candidate" | "baseline",
) {
  const human: number[] = [];
  const model: number[] = [];
  for (const row of rows) {
    const value = row[name];
    if (value === null) continue;
    human.push(row.human);
    model.push(value);
  }
  let comparable = 0;
  let correct = 0;
  for (let a = 0; a < human.length; a += 1) {
    for (let b = a + 1; b < human.length; b += 1) {
      const difference = human[a] - human[b];
      if (difference === 0) continue;
      comparable += 1;
      if ((model[a] - model[b]) * difference > 0) correct += 1;
    }
  }
  const defined = new Set(human).size > 1 && new Set(model).size > 1;
  return {
    scorableCount: model.length,
    spearmanRho: defined ? computeSpearmanRho(model, human) : null,
    kendallTauB: defined ? computeKendallTauB(model, human) : null,
    pairwiseOrderingAccuracy: comparable ? round4(correct / comparable) : null,
    comparablePairCount: comparable,
  };
}

function summarizeModel(rows: readonly ModelRow[]) {
  const shared = rows.filter(
    ({ candidate, baseline }) => candidate !== null && baseline !== null,
  );
  return {
    consensusCount: rows.length,
    sharedCount: shared.length,
    candidateScorableCount: rows.filter(({ candidate }) => candidate !== null)
      .length,
    baselineScorableCount: rows.filter(({ baseline }) => baseline !== null)
      .length,
    candidateA: rankMetrics(shared, "candidate"),
    titleBaseline: rankMetrics(shared, "baseline"),
  };
}

function scoreOrdering(first: number, second: number): PairChoice {
  if (first === second) return "tie";
  return first > second ? "first_harder" : "second_harder";
}

export function evaluateStageAFeasibility(
  results: ReadonlyMap<string, FrozenScore | undefined>,
  pairs: readonly PresentedPair[],
  ordinalConsensus: ReadonlyMap<string, number | null>,
  pairwiseConsensus: ReadonlyMap<string, PairChoice>,
) {
  const metadata = new Map(
    STAGE_A_NATIVE_KD_MANIFEST.map((entry) => [entry.id, entry]),
  );
  const modelRows: ModelRow[] = [];
  for (const [id, human] of ordinalConsensus) {
    if (human === null) continue;
    const row = results.get(id);
    const meta = row ? metadata.get(row.keywordId) : undefined;
    modelRows.push({
      human,
      candidate: row?.candidateA.score ?? null,
      baseline: row?.baselineTitleRelevance.score ?? null,
      coverage: row?.candidateA.pageStructureCoveragePct ?? 0,
      country: meta?.countryCode ?? "unknown",
      niche: meta?.niche ?? "unknown",
    });
  }
  let directScorable = 0;
  let directCorrect = 0;
  for (const {
    pairId,
    anonymousKeywordAId: a,
    anonymousKeywordBId: b,
  } of pairs) {
    const observed = pairwiseConsensus.get(pairId);
    if (observed === undefined || observed === "insufficient_evidence")
      continue;
    const [firstId, secondId] = a < b ? [a, b] : [b, a];
    const firstScore = results.get(firstId)?.candidateA.score ?? null;
    const secondScore = results.get(secondId)?.candidateA.score ?? null;
    if (firstScore === null || secondScore === null) continue;
    directScorable += 1;
    if (scoreOrdering(firstScore, secondScore) === observed) directCorrect += 1;
  }
  const adjudicatedConsensus = summarizeModel(modelRows);
  const { candidateA, titleBaseline } = adjudicatedConsensus;
  const { spearmanRho, kendallTauB, pairwiseOrderingAccuracy } = candidateA;
  const baselineSpearman = titleBaseline.spearmanRho;
  const directAccuracy = directScorable ? directCorrect / directScorable : null;
  const sufficient =
    adjudicatedConsensus.sharedCount >= protocol.minimumOrdinal &&
    directScorable >= protocol.minimumPairwise &&
    directAccuracy !== null &&
    spearmanRho !== null &&
    baselineSpearman !== null &&
    kendallTauB !== null &&
    pairwiseOrderingAccuracy !== null;
  const feasibilityAccepted =
    sufficient &&
    spearmanRho >= protocol.minimumSpearman &&
    kendallTauB >= protocol.minimumKendall &&
    pairwiseOrderingAccuracy >= protocol.minimumOrdinalOrdering &&
    spearmanRho > baselineSpearman &&
    directAccuracy >= protocol.minimumPairwiseExact;
  return {
    status: sufficient ? "evaluation_complete" : "insufficient_evidence",
    feasibilityAccepted,
    adjudicatedConsensus,
    directPairwise: {
      expectedCount: pairs.length,
      scorableCount: directScorable,
      correctCount: directCorrect,
      excludedCount: pairs.length - directScorable,
      accuracy: directAccuracy === null ? null : round4(directAccuracy),
    },
    missingEvidenceSensitivity: {
      pageStructureCoverageBelow80: summarizeModel(
        modelRows.filter((row) => row.coverage < 80),
      ),
      pageStructureCoverageAtLeast80: summarizeModel(
        modelRows.filter((row) => row.coverage >= 80),
      ),
    },
    breakdown: {
      market: {
        EG: summarizeModel(modelRows.filter((row) => row.country === "EG")),
        SA: summarizeModel(modelRows.filter((row) => row.country === "SA")),
      },
      niche: {
        sports_turf: summarizeModel(
          modelRows.filter((row) => row.niche === "sports_construction"),
        ),
        control_non_sports: summarizeModel(
          modelRows.filter((row) => row.niche !== "sports_construction"),
        ),
      },
    },
  };
}
