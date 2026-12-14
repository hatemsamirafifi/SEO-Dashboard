/**
 * Stage A Native KD Candidate Models (Candidate A + Candidate B + Baselines).
 *
 * Strictly independent experimental scoring contracts:
 * - Zero SE Ranking authority metrics, zero Mangools training weights, zero KGR conflation.
 * - Keeps Engine C pinned `inactive_blocked` (`activationAllowed: false`, `numericKd: null`).
 * - Separates confidence (evidence reliability) from competition difficulty.
 * - Treats root/homepage vs deep-page format symmetrically (never assumes homepage > inner page).
 * - Never substitutes OPR domain authority for page-level authority, Global Rank for traffic rank,
 *   or weighted referring domains for literal backlink counts.
 */
import { z } from "zod";
import { normalizeArabicKeyword } from "@/shared/keyword-relevance";
import { normalizeOpenPageRankTarget } from "@/server/lib/openpagerank/normalize";
import {
  clamp01,
  rankDecayWeightedMean,
  round2,
  round4,
  scaleLogPressure01,
  winsorizedRankWeightedMean,
} from "./phase-5b-math";
import { normalizeUrlEvidenceKey } from "./url-normalizer";

export const NATIVE_KD_CANDIDATE_A_VERSION =
  "native_serp_competition_v1" as const;
export const NATIVE_KD_CANDIDATE_B_VERSION =
  "opr_enhanced_competition_v1" as const;
export const BASELINE_TITLE_RELEVANCE_VERSION =
  "baseline_title_relevance_v1" as const;
export const BASELINE_DOMAIN_AUTHORITY_VERSION =
  "baseline_opr_domain_authority_v1" as const;

const ENGINE_C_PIN = {
  status: "inactive_blocked" as const,
  activationAllowed: false as const,
  numericKd: null,
};

const STOPWORDS = new Set([
  "في",
  "من",
  "على",
  "الى",
  "عن",
  "مع",
  "هذا",
  "هذه",
  "او",
  "و",
  "ال",
  "ان",
  "ما",
  "لا",
  "بين",
  "فيما",
  "in",
  "on",
  "of",
  "for",
  "and",
  "or",
  "the",
  "to",
  "a",
  "an",
]);

function stemToken(token: string): string {
  if (/^[\u0600-\u06FF]+$/u.test(token)) {
    let s = token;
    for (const pre of ["وال", "بال", "كال", "فال", "لل", "ال"]) {
      if (s.startsWith(pre) && s.length - pre.length >= 3) {
        s = s.slice(pre.length);
        break;
      }
    }
    if (
      (s.startsWith("و") || s.startsWith("ب") || s.startsWith("ل")) &&
      s.length >= 5
    ) {
      s = s.slice(1);
    }
    for (const suf of ["ات", "ون", "ين", "ية", "يه", "هم", "ها", "كم", "ه"]) {
      if (s.endsWith(suf) && s.length - suf.length >= 3) {
        s = s.slice(0, -suf.length);
        break;
      }
    }
    return s;
  }
  const lower = token.toLowerCase();
  if (lower.endsWith("es") && lower.length >= 5) return lower.slice(0, -2);
  if (lower.endsWith("s") && lower.length >= 5) return lower.slice(0, -1);
  return lower;
}

export function normalizeArabicMorphologyTokens(text: string): string[] {
  return normalizeArabicKeyword(text)
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stemToken)
    .filter((t) => t.length > 1);
}

export function scoreArabicTitleAlignment(
  keyword: string,
  text: string | null | undefined,
): {
  exactNormalizedPhrase: boolean;
  stemTokenOverlapRatio: number;
  alignment01: number;
} {
  const normKw = normalizeArabicKeyword(keyword);
  const normText = normalizeArabicKeyword(text ?? "");
  if (!normKw || !normText) {
    return {
      exactNormalizedPhrase: false,
      stemTokenOverlapRatio: 0,
      alignment01: 0,
    };
  }
  const exactNormalizedPhrase = normText.includes(normKw);
  const kwTokens = normalizeArabicMorphologyTokens(keyword);
  if (kwTokens.length === 0) {
    const score = exactNormalizedPhrase ? 1 : 0;
    return {
      exactNormalizedPhrase,
      stemTokenOverlapRatio: score,
      alignment01: score,
    };
  }
  const docTokens = normalizeArabicMorphologyTokens(text ?? "");
  const docSet = new Set(docTokens);
  let matched = 0;
  for (const kt of kwTokens) {
    if (
      docSet.has(kt) ||
      docTokens.some(
        (dt) =>
          dt.length >= 3 &&
          kt.length >= 3 &&
          (dt.includes(kt) || kt.includes(dt)),
      )
    ) {
      matched += 1;
    }
  }
  const stemTokenOverlapRatio = round4(matched / kwTokens.length);
  const alignment01 = round4(
    0.25 * (exactNormalizedPhrase ? 1 : 0) + 0.75 * stemTokenOverlapRatio,
  );
  return { exactNormalizedPhrase, stemTokenOverlapRatio, alignment01 };
}

export const stageAItemSchema = z.object({
  rank: z.number().int().min(1).max(20),
  url: z.string().nullable(),
  title: z.string().nullable().optional(),
  inferredResultIntent: z
    .enum(["informational", "commercial", "transactional", "mixed"])
    .nullable()
    .optional(),
  pageStructure: z
    .object({
      wordCount: z.number().int().min(0).nullable(),
      h1Text: z.string().nullable(),
      h1Count: z.number().int().min(0).nullable(),
      h2Count: z.number().int().min(0).nullable(),
      hasCanonical: z.boolean().nullable(),
      hasStructuredData: z.boolean().nullable(),
      internalLinkCount: z.number().int().min(0).nullable(),
      externalLinkCount: z.number().int().min(0).nullable(),
    })
    .optional(),
  opr: z
    .object({
      found: z.boolean(),
      openPageRank: z.number().min(0).max(10).nullable(),
      globalRank: z.number().int().min(1).nullable(),
      authorityWeightedReferringDomains: z.number().int().min(0).nullable(),
      authorityScope: z.enum(["registered_domain", "subdomain_host"]),
      subdomainFound: z.boolean().optional(),
      subdomainOpenPageRank: z.number().min(0).max(10).nullable().optional(),
      subdomainGlobalRank: z.number().int().min(1).nullable().optional(),
    })
    .optional(),
});

export const stageANativeKdInputSchema = z.object({
  keyword: z.string().min(1),
  locationCode: z.union([z.literal(2818), z.literal(2682)]),
  languageCode: z.enum(["ar", "en"]),
  declaredIntent: z.enum(["informational", "commercial", "transactional"]),
  serpObservedAt: z.string().nullable(),
  serperDeviceProvenance: z.enum([
    "default_unverified_no_device_param",
    "verified_desktop",
    "verified_mobile",
  ]),
  serpFeatures: z.object({
    hasAds: z.boolean().default(false),
    hasLocalPack: z.boolean().default(false),
    hasShopping: z.boolean().default(false),
    hasAiOverview: z.boolean().default(false),
    hasKnowledgeGraph: z.boolean().default(false),
    hasFeaturedSnippet: z.boolean().default(false),
  }),
  oprAsOf: z.string().nullable(),
  oprDerivedUseAuthorized: z.boolean().default(false),
  items: z.array(stageAItemSchema),
});

export type StageANativeKdInput = z.input<typeof stageANativeKdInputSchema>;
type ParsedStageAInput = z.infer<typeof stageANativeKdInputSchema>;
type ValidItem = ParsedStageAInput["items"][number];

export type FeatureContribution = {
  feature: string;
  rawValue: number | null;
  normalized01: number | null;
  baseWeight: number;
  effectiveWeight: number;
  weightedPoints: number;
  provenanceNote: string;
};

function transformOpr01(opr: number): number {
  return clamp01(Math.pow(clamp01(opr / 10), 0.75));
}

function computePageStructuralRowScore(
  keyword: string,
  ps: NonNullable<ValidItem["pageStructure"]>,
  fallbackTitle: string | null,
): number | null {
  if (ps.wordCount === null) return null;
  const h1Score = scoreArabicTitleAlignment(
    keyword,
    ps.h1Text ?? fallbackTitle,
  ).alignment01;
  const wordScore = scaleLogPressure01(ps.wordCount, 2500);
  const hasH1 = ps.h1Count !== null && ps.h1Count > 0 ? 1 : 0;
  const headingScore = clamp01(
    (hasH1 + Math.min(1, (ps.h2Count ?? 0) / 6)) / 2,
  );
  const markupScore =
    ((ps.hasCanonical ? 1 : 0) + (ps.hasStructuredData ? 1 : 0)) / 2;
  return round4(
    0.35 * h1Score + 0.3 * wordScore + 0.2 * headingScore + 0.15 * markupScore,
  );
}

function computeFeatureCrowding(f: ParsedStageAInput["serpFeatures"]): number {
  return round4(
    clamp01(
      (f.hasAds ? 0.25 : 0) +
        (f.hasLocalPack ? 0.2 : 0) +
        (f.hasShopping ? 0.2 : 0) +
        (f.hasAiOverview ? 0.2 : 0) +
        (f.hasFeaturedSnippet ? 0.1 : 0) +
        (f.hasKnowledgeGraph ? 0.05 : 0),
    ),
  );
}

function scoreCandidateAComponents(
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

function scoreCandidateBComponents(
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

export function evaluateStageANativeKdCandidates(
  rawInput: StageANativeKdInput,
) {
  const input = stageANativeKdInputSchema.parse(rawInput);
  const validRows = input.items.filter(
    (i) => typeof i.url === "string" && i.url.trim().length > 0,
  );
  const a = scoreCandidateAComponents(input, validRows);
  const b = scoreCandidateBComponents(input, validRows, a);

  return {
    keyword: input.keyword,
    serperDeviceProvenance: input.serperDeviceProvenance,
    engineCState: ENGINE_C_PIN,
    candidateA: {
      version: NATIVE_KD_CANDIDATE_A_VERSION,
      score: a.score,
      abstained: !a.canScoreA,
      abstentionReason: a.canScoreA
        ? null
        : ("ABSTAIN_INSUFFICIENT_SERP_POSITIONS" as const),
      evidenceConfidence01: a.confidence01,
      pageStructureCoveragePct: round2(a.pageCov * 100),
      rootUrlShare01: a.rootUrlShare01,
      deepPageShare01: a.deepPageShare01,
      contributions: a.contributions,
    },
    candidateB: {
      version: NATIVE_KD_CANDIDATE_B_VERSION,
      score: b.score,
      abstained: !b.canScoreB,
      abstentionReason: !a.canScoreA
        ? ("ABSTAIN_INSUFFICIENT_SERP_POSITIONS" as const)
        : !b.canScoreB
          ? ("ABSTAIN_LOW_OPR_COVERAGE" as const)
          : null,
      executionEligibility: b.eligibility,
      evidenceConfidence01: b.confidence01,
      oprCoveragePct: b.oprCoveragePct,
      oprMissingCount: b.oprMissingCount,
      hostLevelUsedCount: b.hostLevelUsedCount,
      oprAsOf: input.oprAsOf,
      domainOprNeverSubstitutedForPageAuthority: true as const,
      globalRankIsNotTrafficRank: true as const,
      weightedRefDomainsIsNotLiteralBacklinkCount: true as const,
      contributions: b.contributions,
    },
    baselines: {
      titleRelevance: {
        version: BASELINE_TITLE_RELEVANCE_VERSION,
        score:
          a.canScoreA && a.titleRelevance01 !== null
            ? round2(100 * a.titleRelevance01)
            : null,
      },
      oprDomainAuthority: {
        version: BASELINE_DOMAIN_AUTHORITY_VERSION,
        score:
          b.canScoreB && b.oprDomainStrength01 !== null
            ? round2(100 * b.oprDomainStrength01)
            : null,
        executionEligibility: b.eligibility,
      },
    },
  };
}
