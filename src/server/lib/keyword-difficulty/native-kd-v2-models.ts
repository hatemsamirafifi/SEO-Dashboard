/**
 * Native KD v2 — separately versioned experimental algorithms
 * (`native_serp_competition_v2`, `native_opr_enhanced_v2`).
 *
 * Weights are transparent engineering priors, never fitted to Stage A data.
 * OPR-derived scoring is hard-gated; Engine C stays `inactive_blocked`.
 */
import { z } from "zod";
import {
  clamp01,
  rankDecayWeight,
  rankDecayWeightedMean,
  round2,
  round4,
  winsorizedRankWeightedMean,
} from "./phase-5b-math";
import { normalizeUrlEvidenceKey } from "./url-normalizer";
import {
  inferNativeKdIntent,
  scoreNativeKdRelevance,
} from "./native-kd-v2-arabic";
export const NATIVE_KD_SERP_V2_VERSION = "native_serp_competition_v2" as const;
export const NATIVE_KD_OPR_V2_VERSION = "native_opr_enhanced_v2" as const;
/** Transparent licensing determinations — no implied permission is invented. */
export const NATIVE_KD_LICENSING_DECISION = {
  serper: {
    termsUrl: "https://serper.dev/terms",
    status: "permitted_internal_ephemeral_and_bounded_derived" as const,
    allowRawMirroring: false as const,
    allowExternalAiTransmission: false as const,
    notes: [
      "Published terms prohibit mirroring serper.dev materials and external AI transmission of returned payloads.",
      "OpenSEO keeps only bounded derived evidence (rank, title, URL, page structure) for internal scoring: no raw mirror, no external AI transmission.",
    ],
  },
  openPageRank: {
    termsUrl: "https://keywordseverywhere.com/terms.html",
    docsUrl: "https://keywordseverywhere.com/openpagerank/docs",
    methodologyUrl: "https://keywordseverywhere.com/openpagerank/methodology",
    status: "licensing_unresolved_derived_scoring_gated" as const,
    oprDerivedScoringAllowed: false as const,
    allowRawDomainDisplaySeparate: true as const,
    allowPersistentMirror: false as const,
    notes: [
      "Keywords Everywhere Terms (Section 5, 2023-05-30) retain provider IP without an explicit derivative-scoring grant.",
      "Derived OPR scoring stays gated behind `oprDerivedUseAuthorized`; raw domain display stays a separate capability.",
      "Processing stays request-scoped; OpenSEO never builds a persistent multi-release mirror.",
    ],
  },
  openWebGraphAlternative: {
    evaluated: true as const,
    source: "Common Crawl host-level web graph",
    practicalToSelfHostInWorker: false as const,
    decision: "deferred_open_web_graph_infra_out_of_scope" as const,
    note: "Common Crawl raw graph processing exceeds Cloudflare Worker/zero-paid-infra constraints; keep OPR gated.",
  },
} as const;
export const SERP_FEATURE_PROVENANCE_STATES = [
  "detected",
  "explicitly_absent",
  "not_returned",
  "unsupported",
  "unverified",
] as const;
export type SerpFeatureProvenanceState =
  (typeof SERP_FEATURE_PROVENANCE_STATES)[number];
export const NATIVE_KD_SERP_FEATURE_KEYS = [
  "ads",
  "aiOverview",
  "localPack",
  "shopping",
  "featuredSnippet",
  "knowledgeGraph",
] as const;
export type NativeKdSerpFeatureKey =
  (typeof NATIVE_KD_SERP_FEATURE_KEYS)[number];
/** Five explicit states; unknown states are never coerced to `false`. */
export const serpFeatureProvenanceSchema = z.object({
  ads: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  aiOverview: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  localPack: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  shopping: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  featuredSnippet: z.enum(SERP_FEATURE_PROVENANCE_STATES),
  knowledgeGraph: z.enum(SERP_FEATURE_PROVENANCE_STATES),
});
export const nativeKdV2ItemSchema = z.object({
  rank: z.number().int().min(1).max(20),
  url: z.string(),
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
      graphReleaseDate: z.string().nullable().optional(),
      subdomainFound: z.boolean().optional(),
      subdomainOpenPageRank: z.number().min(0).max(10).nullable().optional(),
      subdomainGlobalRank: z.number().int().min(1).nullable().optional(),
      subdomainAuthorityScope: z
        .enum(["registered_domain", "subdomain_host"])
        .optional(),
    })
    .optional(),
});
export const nativeKdV2InputSchema = z.object({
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
  serpFeatureProvenance: serpFeatureProvenanceSchema,
  oprAsOf: z.string().nullable(),
  oprDerivedUseAuthorized: z.boolean().default(false),
  items: z.array(nativeKdV2ItemSchema),
});
export type NativeKdV2Input = z.input<typeof nativeKdV2InputSchema>;
type ParsedV2Input = z.infer<typeof nativeKdV2InputSchema>;
type V2Item = ParsedV2Input["items"][number];
type PageStructure = NonNullable<V2Item["pageStructure"]>;
type SerpFeatureName =
  | "titleH1Relevance01"
  | "intentSatisfaction01"
  | "pageSpecificityStructure01"
  | "topSlotCompetitionIntensity01"
  | "serpDomainConcentration01";
export type NativeKdAbstentionReason =
  | "ABSTAIN_INSUFFICIENT_SERP_EVIDENCE"
  | "ABSTAIN_INSUFFICIENT_PAGE_EVIDENCE"
  | "ABSTAIN_LOW_PAGE_STRUCTURE_COVERAGE"
  | "ABSTAIN_OPR_LICENSING_GATED"
  | "ABSTAIN_LOW_OPR_COVERAGE";
/** Sums to exactly 1.00; documented priors, never fitted to Stage A labels. */
export const NATIVE_KD_SERP_V2_WEIGHTS: Record<SerpFeatureName, number> = {
  titleH1Relevance01: 0.26,
  intentSatisfaction01: 0.2,
  pageSpecificityStructure01: 0.22,
  topSlotCompetitionIntensity01: 0.2,
  serpDomainConcentration01: 0.12,
};
const SERP_FEATURE_ORDER: readonly SerpFeatureName[] = [
  "titleH1Relevance01",
  "intentSatisfaction01",
  "pageSpecificityStructure01",
  "topSlotCompetitionIntensity01",
  "serpDomainConcentration01",
];
const SERP_FEATURE_NOTES: Record<SerpFeatureName, string> = {
  titleH1Relevance01:
    "Rank-decay weighted SERP title + H1 alignment; an absent H1 falls back to the title without penalty",
  intentSatisfaction01:
    "Rank-decay weighted declared-intent vs observed result-intent alignment (mixed counts as 0.5)",
  pageSpecificityStructure01:
    "Observable page structure only (H1 topical alignment, ~900-word sufficiency, internal-link discipline, canonical/H1 presence); NOT backlink authority",
  topSlotCompetitionIntensity01:
    "Top-3-weighted concentration of relevant, intent-aligned, dedicated deep pages (not domain count)",
  serpDomainConcentration01:
    "Rank-weighted registered-domain HHI + repeated-domain appearance share (URL depth carries no weight)",
};
const ENGINE_C_PIN = {
  status: "inactive_blocked" as const,
  activationAllowed: false as const,
  numericKd: null,
};
/** OPR runs 0-10; keep the winsor fence inside that scale so it actually bites. */
const OPR_WINSOR_FLOOR = 2;
const TOP10_WEIGHT_SUM = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].reduce(
  (sum, rank) => sum + rankDecayWeight(rank),
  0,
);
const CONFIDENCE_EXPLANATION =
  "Confidence measures evidence completeness (SERP rows + fetched page structure + intent coverage), NOT prediction accuracy and NOT the probability that the score is correct.";

function rankWeightedCoverage(rows: readonly V2Item[]): number {
  const covered = rows
    .filter((row) => row.rank <= 10)
    .reduce((sum, row) => sum + rankDecayWeight(row.rank), 0);
  return round4(clamp01(covered / TOP10_WEIGHT_SUM));
}
function resolveItemIntent(item: V2Item) {
  return item.inferredResultIntent ?? inferNativeKdIntent(item.url, item.title);
}
function rowRelevance(keyword: string, item: V2Item): number {
  const title = scoreNativeKdRelevance(keyword, item.title).relevance01;
  const h1Text = item.pageStructure?.h1Text ?? null;
  if (!h1Text) return title;
  return round4(
    0.6 * title + 0.4 * scoreNativeKdRelevance(keyword, h1Text).relevance01,
  );
}
function pageRowScore(
  keyword: string,
  page: PageStructure,
  fallbackTitle: string | null,
): number {
  const h1Alignment = scoreNativeKdRelevance(
    keyword,
    page.h1Text ?? fallbackTitle,
  ).relevance01;
  const internal = page.internalLinkCount ?? 0;
  const external = page.externalLinkCount ?? 0;
  const linkDiscipline =
    internal > 0 ? clamp01(internal / (internal + external + 5)) : 0;
  const markup =
    (page.hasCanonical === true ? 0.6 : 0) +
    ((page.h1Count ?? 0) > 0 ? 0.4 : 0);
  const t = Math.min(1, Math.max(0, page.wordCount ?? 0) / 900);
  const sufficiency = t * t * (3 - 2 * t); // smoothstep: bloat >= 900 words never scores higher
  return round4(
    clamp01(
      0.4 * h1Alignment +
        0.25 * sufficiency +
        0.2 * linkDiscipline +
        0.15 * markup,
    ),
  );
}
function topSlotRowScore(
  keyword: string,
  item: V2Item,
  declaredIntent: ParsedV2Input["declaredIntent"],
): number {
  const relevance = clamp01((rowRelevance(keyword, item) - 0.25) / 0.5);
  const intent = resolveItemIntent(item);
  const intentAlignment =
    intent === null
      ? null
      : intent === declaredIntent
        ? 1
        : intent === "mixed"
          ? 0.5
          : 0;
  const dedicatedPage =
    normalizeUrlEvidenceKey(item.url).urlKind === "specific_page_url"
      ? 1
      : 0.35;
  const parts: { weight: number; value: number | null }[] = [
    { weight: 0.5, value: relevance },
    { weight: 0.3, value: intentAlignment },
    { weight: 0.2, value: dedicatedPage },
  ];
  const available = parts.filter((part) => part.value !== null);
  const weightSum = available.reduce((sum, part) => sum + part.weight, 0);
  if (weightSum <= 0) return 0;
  return round4(
    clamp01(
      available.reduce(
        (sum, part) => sum + part.weight * (part.value ?? 0),
        0,
      ) / weightSum,
    ),
  );
}
function computeDomainConcentration(rows: readonly V2Item[]): number | null {
  const weights = new Map<string, number>();
  let totalWeight = 0;
  let identifiedRows = 0;
  for (const row of rows) {
    const evidence = normalizeUrlEvidenceKey(row.url);
    const domain = evidence.rootDomain ?? evidence.hostname;
    if (!domain) continue;
    const weight = rankDecayWeight(row.rank);
    weights.set(domain, (weights.get(domain) ?? 0) + weight);
    totalWeight += weight;
    identifiedRows += 1;
  }
  if (totalWeight <= 0) return null;
  let hhi = 0;
  for (const weight of weights.values()) hhi += (weight / totalWeight) ** 2;
  const repeatedShare =
    identifiedRows > 0
      ? Math.max(0, (identifiedRows - weights.size) / identifiedRows)
      : 0;
  return round4(clamp01(0.65 * hhi + 0.35 * repeatedShare));
}
function computeSerpFeatures(
  input: ParsedV2Input,
  rows: readonly V2Item[],
  pageFill: number | null,
): Record<SerpFeatureName, number | null> {
  const relevanceEntries = rows
    .filter((row) => Boolean(row.title) || Boolean(row.pageStructure?.h1Text))
    .map((row) => ({
      rank: row.rank,
      value: rowRelevance(input.keyword, row),
    }));
  const intentEntries = rows.flatMap((row) => {
    const intent = resolveItemIntent(row);
    return intent === null
      ? []
      : [
          {
            rank: row.rank,
            value:
              intent === input.declaredIntent
                ? 1
                : intent === "mixed"
                  ? 0.5
                  : 0,
          },
        ];
  });
  const pageEntries = rows.flatMap((row) => {
    const page = row.pageStructure;
    if (page && page.wordCount !== null)
      return [
        {
          rank: row.rank,
          value: pageRowScore(input.keyword, page, row.title ?? null),
        },
      ];
    return pageFill === null ? [] : [{ rank: row.rank, value: pageFill }];
  });
  // Top slots (ranks 1-3) carry 2.25x the rank-decay weight of ranks 4-10.
  const topWeighted = rows.map((row) => ({
    weight: rankDecayWeight(row.rank) * (row.rank <= 3 ? 2.25 : 1),
    value: topSlotRowScore(input.keyword, row, input.declaredIntent),
  }));
  const topWeightSum = topWeighted.reduce(
    (sum, entry) => sum + entry.weight,
    0,
  );
  return {
    titleH1Relevance01:
      relevanceEntries.length > 0
        ? round4(rankDecayWeightedMean(relevanceEntries) ?? 0)
        : null,
    intentSatisfaction01:
      intentEntries.length > 0
        ? round4(rankDecayWeightedMean(intentEntries) ?? 0)
        : null,
    pageSpecificityStructure01:
      pageEntries.length > 0
        ? round4(rankDecayWeightedMean(pageEntries) ?? 0)
        : null,
    topSlotCompetitionIntensity01:
      topWeightSum > 0
        ? round4(
            topWeighted.reduce(
              (sum, entry) => sum + entry.value * entry.weight,
              0,
            ) / topWeightSum,
          )
        : null,
    serpDomainConcentration01: computeDomainConcentration(rows),
  };
}
function blendSerpFeatures(
  features: Record<SerpFeatureName, number | null>,
  excluded: readonly SerpFeatureName[] = [],
) {
  const active = SERP_FEATURE_ORDER.filter(
    (name) => !excluded.includes(name) && features[name] !== null,
  );
  const weightSum = active.reduce(
    (sum, name) => sum + NATIVE_KD_SERP_V2_WEIGHTS[name],
    0,
  );
  const score =
    weightSum > 0
      ? round2(
          100 *
            active.reduce(
              (sum, name) =>
                sum +
                (NATIVE_KD_SERP_V2_WEIGHTS[name] / weightSum) *
                  (features[name] ?? 0),
              0,
            ),
        )
      : null;
  const contributions = SERP_FEATURE_ORDER.map((name) => {
    const value = features[name];
    const included = active.includes(name) && weightSum > 0;
    const effectiveWeight = included
      ? NATIVE_KD_SERP_V2_WEIGHTS[name] / weightSum
      : 0;
    return {
      feature: name,
      normalized01: value,
      baseWeight: NATIVE_KD_SERP_V2_WEIGHTS[name],
      effectiveWeight: round4(effectiveWeight),
      weightedPoints:
        included && value !== null ? round4(100 * effectiveWeight * value) : 0,
      provenanceNote: SERP_FEATURE_NOTES[name],
    };
  });
  return { score, weightSum: round4(weightSum), contributions };
}
function buildMissingnessSensitivity(
  input: ParsedV2Input,
  rows: readonly V2Item[],
  observedScore: number | null,
) {
  const withoutPages = blendSerpFeatures(
    computeSerpFeatures(
      input,
      rows.map((row) => ({ ...row, pageStructure: undefined })),
      0,
    ),
    ["pageSpecificityStructure01"],
  );
  return {
    observedScore: observedScore === null ? null : round2(observedScore),
    withoutPageStructureScore: withoutPages.score,
    worstCaseIfMissingWereStrong: blendSerpFeatures(
      computeSerpFeatures(input, rows, 1),
    ).score,
    worstCaseIfMissingWereWeak: blendSerpFeatures(
      computeSerpFeatures(input, rows, 0),
    ).score,
    missingPagesNeverAssumedWeak: true as const,
  };
}
function evaluateSerpClickOpportunityPressure(
  provenance: ParsedV2Input["serpFeatureProvenance"],
) {
  const states = NATIVE_KD_SERP_FEATURE_KEYS.map((key) => provenance[key]);
  const detectedCount = states.filter((state) => state === "detected").length;
  const confirmedCount = states.filter(
    (state) => state === "detected" || state === "explicitly_absent",
  ).length;
  return {
    status:
      confirmedCount === states.length
        ? ("measured" as const)
        : confirmedCount === 0
          ? ("unverified" as const)
          : ("partial" as const),
    detectedFeatureCount: detectedCount,
    score0To100: round2(
      (detectedCount / NATIVE_KD_SERP_FEATURE_KEYS.length) * 100,
    ),
    featureStates: { ...provenance },
    unknownStatesNotCoercedToAbsent: true as const,
    feedsOrganicDifficulty: false as const,
    separationNote:
      "SERP click-opportunity pressure is a separate SERP-composition diagnostic; it never feeds experimentalScore.",
  };
}
function oprTransform(opr: number): number {
  return clamp01(Math.log1p(Math.max(0, opr) * 3) / Math.log1p(30));
}
function evaluateOprEnhancedV2(
  input: ParsedV2Input,
  rows: readonly V2Item[],
  serpScore: number | null,
  serpAbstained: boolean,
) {
  const base = {
    version: NATIVE_KD_OPR_V2_VERSION,
    oprTransform: "log1p(opr*3)/log1p(30)",
    globalRankIsNotTrafficRank: true as const,
    oprIsDomainOrHostNotUrlAuthority: true as const,
    globalRankNeverUsedInScoring: true as const,
    doesNotDoubleCountAuthorityWeightedReferringDomains: true as const,
    blendWeights: { serpV2: 0.55, authorityComponent: 0.45 },
  };
  const empty = {
    experimentalScore: null,
    oprCoveragePct: 0,
    authorityCoveragePct: 0,
    missingDomainCount: rows.length,
    domainAuthorityComponent01: null,
    graphReleaseDate: null,
    authorityScopeUsage: { registeredDomainCount: 0, subdomainHostCount: 0 },
  };
  if (!input.oprDerivedUseAuthorized) {
    return {
      ...base,
      ...empty,
      executionEligibility:
        "licensing_unresolved_derived_scoring_gated" as const,
      abstained: true,
      abstentionReason: "ABSTAIN_OPR_LICENSING_GATED" as const,
    };
  }
  if (serpAbstained || serpScore === null) {
    return {
      ...base,
      ...empty,
      executionEligibility: "authorized_research_evaluation" as const,
      abstained: true,
      abstentionReason: "ABSTAIN_INSUFFICIENT_SERP_EVIDENCE" as const,
    };
  }
  const oprRows = rows.flatMap((row) => {
    const opr = row.opr;
    if (!opr) return [];
    const useHost =
      opr.authorityScope === "subdomain_host" &&
      opr.subdomainFound === true &&
      typeof opr.subdomainOpenPageRank === "number";
    const value = useHost
      ? opr.subdomainOpenPageRank
      : opr.found
        ? opr.openPageRank
        : null;
    // Global Rank is carried for provenance only: it is a popularity rank, NOT a
    // traffic estimate, and it never enters the authority component.
    return typeof value === "number"
      ? [{ rank: row.rank, value, useHost }]
      : [];
  });
  const coveragePct =
    rows.length > 0 ? round2((oprRows.length / rows.length) * 100) : 0;
  const graphDates = rows
    .map((row) => row.opr?.graphReleaseDate ?? null)
    .filter((date): date is string => typeof date === "string")
    .toSorted();
  const shared = {
    ...base,
    oprCoveragePct: coveragePct,
    authorityCoveragePct: coveragePct,
    missingDomainCount: rows.length - oprRows.length,
    graphReleaseDate: graphDates.at(-1) ?? null,
    authorityScopeUsage: {
      registeredDomainCount: oprRows.filter((row) => !row.useHost).length,
      subdomainHostCount: oprRows.filter((row) => row.useHost).length,
    },
  };
  if (coveragePct < 50) {
    return {
      ...shared,
      experimentalScore: null,
      domainAuthorityComponent01: null,
      executionEligibility: "authorized_research_evaluation" as const,
      abstained: true,
      abstentionReason: "ABSTAIN_LOW_OPR_COVERAGE" as const,
    };
  }
  // OPR is a 0-10 scale, so the winsor floor is scale-appropriate (the helper's
  // link-count default of 100 would disable capping). A single viral 10.0
  // outlier therefore cannot dominate a low-authority SERP.
  const winsorized = winsorizedRankWeightedMean(
    oprRows.map((row) => ({ rank: row.rank, value: row.value })),
    OPR_WINSOR_FLOOR,
  );
  const authorityComponent01 = round4(oprTransform(winsorized ?? 0));
  return {
    ...shared,
    experimentalScore: round2(
      0.55 * serpScore + 0.45 * (100 * authorityComponent01),
    ),
    domainAuthorityComponent01: authorityComponent01,
    executionEligibility: "authorized_research_evaluation" as const,
    abstained: false,
    abstentionReason: null,
  };
}

export function evaluateNativeKdV2(rawInput: NativeKdV2Input) {
  const input = nativeKdV2InputSchema.parse(rawInput);
  const validRows = input.items.filter((item) => item.url.trim().length > 0);
  const pageRows = validRows.filter(
    (row) =>
      Boolean(row.pageStructure) && row.pageStructure?.wordCount !== null,
  );
  const serpCoverage01 = rankWeightedCoverage(validRows);
  const pageCoverage01 = rankWeightedCoverage(pageRows);
  const evidenceCoverage01 = round4(
    0.5 * serpCoverage01 + 0.5 * pageCoverage01,
  );
  const abstentionReason: NativeKdAbstentionReason | null =
    validRows.length < 5 || serpCoverage01 < 0.45
      ? "ABSTAIN_INSUFFICIENT_SERP_EVIDENCE"
      : pageRows.length < 2
        ? "ABSTAIN_INSUFFICIENT_PAGE_EVIDENCE"
        : pageCoverage01 < 0.35
          ? "ABSTAIN_LOW_PAGE_STRUCTURE_COVERAGE"
          : null;
  const abstained = abstentionReason !== null;
  const features = computeSerpFeatures(input, validRows, null);
  const blended = blendSerpFeatures(features);
  const experimentalScore = abstained ? null : blended.score;
  const contributions = abstained
    ? blended.contributions.map((entry) => ({
        ...entry,
        effectiveWeight: 0,
        weightedPoints: 0,
      }))
    : blended.contributions;
  const intentCoverage =
    validRows.length > 0
      ? validRows.filter((row) => resolveItemIntent(row) !== null).length /
        validRows.length
      : 0;
  const deviceFactor =
    input.serperDeviceProvenance === "default_unverified_no_device_param"
      ? 0.5
      : 1;
  const evidenceConfidence01 = round4(
    clamp01(
      0.45 * serpCoverage01 +
        0.35 * pageCoverage01 +
        0.1 * intentCoverage +
        0.1 * deviceFactor,
    ),
  );
  return {
    keyword: input.keyword,
    versions: {
      serpOnly: NATIVE_KD_SERP_V2_VERSION,
      oprEnhanced: NATIVE_KD_OPR_V2_VERSION,
    },
    isExperimental: true as const,
    isValidatedKd: false as const,
    calibrated: false as const,
    weightsAreTransparentPriors: true as const,
    weightsNeverFittedToStageA: true as const,
    engineCState: ENGINE_C_PIN,
    inputProvenance: {
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      declaredIntent: input.declaredIntent,
      serpObservedAt: input.serpObservedAt,
      serperDeviceProvenance: input.serperDeviceProvenance,
      oprAsOf: input.oprAsOf,
      oprDerivedUseAuthorized: input.oprDerivedUseAuthorized,
    },
    serpV2: {
      version: NATIVE_KD_SERP_V2_VERSION,
      experimentalScore,
      abstained,
      abstentionReason,
      weightSum01: blended.weightSum,
      featureValues: features,
      contributions,
      validRowCount: validRows.length,
      pageStructureRowCount: pageRows.length,
      rankWeightedSerpCoverage01: serpCoverage01,
      rankWeightedPageCoverage01: pageCoverage01,
      rankWeightedEvidenceCoverage01: evidenceCoverage01,
      evidenceCompleteness01: evidenceCoverage01,
      evidenceConfidence01,
      confidenceExplanation: CONFIDENCE_EXPLANATION,
      missingnessSensitivity: buildMissingnessSensitivity(
        input,
        validRows,
        experimentalScore,
      ),
    },
    serpClickOpportunityPressure: evaluateSerpClickOpportunityPressure(
      input.serpFeatureProvenance,
    ),
    oprEnhancedV2: evaluateOprEnhancedV2(
      input,
      validRows,
      experimentalScore,
      abstained,
    ),
  };
}
