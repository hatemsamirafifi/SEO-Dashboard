/**
 * Candidate A and Candidate B component scoring functions for Stage A Native KD
 * (`stage-a-native-kd-models.ts`).
 */
import { normalizeOpenPageRankTarget } from "@/server/lib/openpagerank/normalize";
import {
  clamp01,
  rankDecayWeightedMean,
  round2,
  round4,
  winsorizedRankWeightedMean,
} from "./phase-5b-math";
import {
  computeFeatureCrowding,
  computePageStructuralRowScore,
  scoreArabicTitleAlignment,
  transformOpr01,
  type FeatureContribution,
  type ParsedStageAInput,
  type ValidItem,
} from "./stage-a-native-kd-schemas";
import { normalizeUrlEvidenceKey } from "./url-normalizer";

export function scoreCandidateAComponents(
  input: ParsedStageAInput,
  validRows: readonly ValidItem[],
) {
  const n = validRows.length;
  const titleRelevance01 =
    n > 0
      ? round4(
          rankDecayWeightedMean(
            validRows.map((r) => ({
              rank: r.rank,
              value: scoreArabicTitleAlignment(input.keyword, r.title)
                .alignment01,
            })),
          ) ?? 0,
        )
      : null;

  const intentEntries = validRows.flatMap((row) =>
    row.inferredResultIntent
      ? [
          {
            rank: row.rank,
            value:
              row.inferredResultIntent === input.declaredIntent
                ? 1
                : row.inferredResultIntent === "mixed"
                  ? 0.5
                  : 0,
          },
        ]
      : [],
  );
  const intentAlignment01 =
    intentEntries.length > 0
      ? round4(rankDecayWeightedMean(intentEntries) ?? 0)
      : null;

  const pageEntries = validRows.flatMap((row) => {
    if (!row.pageStructure) return [];
    const s = computePageStructuralRowScore(
      input.keyword,
      row.pageStructure,
      row.title ?? null,
    );
    return s !== null ? [{ rank: row.rank, value: s }] : [];
  });
  const pageStructuralStrength01 =
    pageEntries.length > 0
      ? round4(rankDecayWeightedMean(pageEntries) ?? 0)
      : null;

  let rootCount = 0;
  let deepCount = 0;
  const domainWeights = new Map<string, number>();
  let totalRw = 0;
  for (const row of validRows) {
    const u = normalizeUrlEvidenceKey(row.url);
    if (u.valid) {
      if (u.urlKind === "root_url") rootCount += 1;
      else deepCount += 1;
    }
    const target = normalizeOpenPageRankTarget(row.url ?? "");
    if (target.registeredDomain) {
      const rw = 1 / Math.log2(row.rank + 1);
      domainWeights.set(
        target.registeredDomain,
        (domainWeights.get(target.registeredDomain) ?? 0) + rw,
      );
      totalRw += rw;
    }
  }

  const typed = rootCount + deepCount;
  const rootUrlShare01 = typed > 0 ? round4(rootCount / typed) : null;
  const deepPageShare01 = typed > 0 ? round4(deepCount / typed) : null;
  const formatConv01 =
    rootUrlShare01 !== null && deepPageShare01 !== null
      ? round4(clamp01(2 * Math.max(rootUrlShare01, deepPageShare01) - 1))
      : null;

  const crowding01 = computeFeatureCrowding(input.serpFeatures);
  let hhi01 = 0;
  if (totalRw > 0) {
    for (const w of domainWeights.values()) hhi01 += (w / totalRw) ** 2;
  }
  const pool = [
    {
      feature: "titleRelevance01",
      val: titleRelevance01,
      raw: titleRelevance01,
      weight: 0.28,
      note: "Arabic-normalized SERP title overlap (rank-weighted)",
    },
    {
      feature: "intentAlignment01",
      val: intentAlignment01,
      raw: intentAlignment01,
      weight: 0.2,
      note: "SERP result alignment with declared query intent",
    },
    {
      feature: "pageStructuralStrength01",
      val: pageStructuralStrength01,
      raw: pageEntries.length,
      weight: 0.22,
      note: "Verified public HTML H1/word/heading/markup structure (nullable)",
    },
    {
      feature: "domainDiversity01",
      val: n > 0 ? round4(domainWeights.size / n) : null,
      raw: domainWeights.size,
      weight: 0.12,
      note: "Unique registered domains / valid SERP positions",
    },
    {
      feature: "rootVsDeepFormatConvergence01",
      val: formatConv01,
      raw: rootUrlShare01,
      weight: 0.08,
      note: "Symmetric root-vs-deep format convergence (homepage not assumed stronger)",
    },
    {
      feature: "serpCompositionPressure01",
      val: n > 0 ? round4(0.65 * crowding01 + 0.35 * clamp01(hhi01)) : null,
      raw: crowding01,
      weight: 0.1,
      note: "SERP feature crowding + rank-weighted domain concentration",
    },
  ];

  const canScoreA = n >= 5;
  const wSum = pool
    .filter((x) => x.val !== null)
    .reduce((s, x) => s + x.weight, 0);
  const contributions: FeatureContribution[] = pool.map((x) => {
    const effW =
      canScoreA && x.val !== null && wSum > 0 ? round4(x.weight / wSum) : 0;
    return {
      feature: x.feature,
      rawValue: x.raw,
      normalized01: x.val,
      baseWeight: x.weight,
      effectiveWeight: effW,
      weightedPoints:
        canScoreA && x.val !== null ? round4(100 * effW * x.val) : 0,
      provenanceNote: x.note,
    };
  });
  const score =
    canScoreA && wSum > 0
      ? round2(contributions.reduce((s, c) => s + c.weightedPoints, 0))
      : null;
  const deviceFactor =
    input.serperDeviceProvenance === "default_unverified_no_device_param"
      ? 0.5
      : 1.0;
  const pageCov = n > 0 ? pageEntries.length / n : 0;
  const intentCov = n > 0 ? intentEntries.length / n : 0;
  const confidence01 = round4(
    clamp01(
      0.45 * Math.min(1, n / 10) +
        0.3 * pageCov +
        0.15 * intentCov +
        0.1 * deviceFactor,
    ),
  );

  return {
    score,
    canScoreA,
    titleRelevance01,
    pageCov,
    intentCov,
    deviceFactor,
    confidence01,
    rootUrlShare01,
    deepPageShare01,
    contributions,
  };
}

export function scoreCandidateBComponents(
  input: ParsedStageAInput,
  validRows: readonly ValidItem[],
  a: ReturnType<typeof scoreCandidateAComponents>,
) {
  const n = validRows.length;
  const oprRows = validRows.flatMap((row) => {
    const opr = row.opr;
    if (!opr) return [];
    const useHost =
      opr.authorityScope === "subdomain_host" &&
      opr.subdomainFound === true &&
      typeof opr.subdomainOpenPageRank === "number";
    const score = useHost
      ? (opr.subdomainOpenPageRank ?? null)
      : opr.found
        ? opr.openPageRank
        : null;
    const gRank = useHost
      ? (opr.subdomainGlobalRank ?? opr.globalRank)
      : opr.found
        ? opr.globalRank
        : null;
    return score === null
      ? []
      : [{ rank: row.rank, opr: score, globalRank: gRank, usedHost: useHost }];
  });

  const oprCoveragePct = n > 0 ? round2((oprRows.length / n) * 100) : 0;
  const canScoreB = a.canScoreA && a.score !== null && oprCoveragePct >= 50;
  const winsOpr =
    oprRows.length > 0
      ? winsorizedRankWeightedMean(
          oprRows.map((r) => ({ rank: r.rank, value: r.opr })),
          1.5,
        )
      : null;
  const oprDomainStrength01 =
    winsOpr !== null ? round4(transformOpr01(winsOpr)) : null;

  const rankResid = rankDecayWeightedMean(
    oprRows
      .filter((r) => typeof r.globalRank === "number")
      .map((r) => ({
        rank: r.rank,
        value: clamp01(
          clamp01(1 - Math.log10(Math.max(1, r.globalRank ?? 1e9)) / 9) -
            transformOpr01(r.opr),
        ),
      })),
  );
  const globalRankResidual01 =
    oprRows.length > 0 ? round4(rankResid ?? 0) : null;
  const authComp =
    oprDomainStrength01 !== null
      ? round4(0.9 * oprDomainStrength01 + 0.1 * (globalRankResidual01 ?? 0))
      : null;
  const score =
    canScoreB && a.score !== null && authComp !== null
      ? round2(0.55 * a.score + 0.45 * (100 * authComp))
      : null;
  const confidence01 = round4(
    clamp01(
      0.3 * Math.min(1, n / 10) +
        0.35 * (oprCoveragePct / 100) +
        0.2 * a.pageCov +
        0.1 * a.intentCov +
        0.05 * a.deviceFactor,
    ),
  );

  const contributions: FeatureContribution[] = [
    {
      feature: "candidateASerpCompetition",
      rawValue: a.score,
      normalized01: a.score !== null ? round4(a.score / 100) : null,
      baseWeight: 0.55,
      effectiveWeight: canScoreB ? 0.55 : 0,
      weightedPoints:
        canScoreB && a.score !== null ? round4(0.55 * a.score) : 0,
      provenanceNote: "Candidate A Native SERP competition score",
    },
    {
      feature: "oprDomainStrength01",
      rawValue: oprDomainStrength01,
      normalized01: oprDomainStrength01,
      baseWeight: 0.405,
      effectiveWeight: canScoreB ? 0.405 : 0,
      weightedPoints:
        canScoreB && oprDomainStrength01 !== null
          ? round4(40.5 * oprDomainStrength01)
          : 0,
      provenanceNote:
        "Winsorized concave Common Crawl OPR (domain/host, NOT URL authority)",
    },
    {
      feature: "globalRankResidual01",
      rawValue: globalRankResidual01,
      normalized01: globalRankResidual01,
      baseWeight: 0.045,
      effectiveWeight: canScoreB ? 0.045 : 0,
      weightedPoints:
        canScoreB && globalRankResidual01 !== null
          ? round4(4.5 * globalRankResidual01)
          : 0,
      provenanceNote:
        "Orthogonal residual inverse log10 global rank (NOT traffic rank)",
    },
  ];

  return {
    score,
    canScoreB,
    oprDomainStrength01,
    oprCoveragePct,
    oprMissingCount: n - oprRows.length,
    hostLevelUsedCount: oprRows.filter((r) => r.usedHost).length,
    confidence01,
    eligibility: input.oprDerivedUseAuthorized
      ? ("authorized_stage_a_research" as const)
      : ("synthetic_only_pending_licensing_decision" as const),
    contributions,
  };
}
