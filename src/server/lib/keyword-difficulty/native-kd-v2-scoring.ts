/**
 * Feature extraction, blending, missingness sensitivity, and click-opportunity
 * helpers for Native KD v2 (`native-kd-v2-models.ts`).
 */
import {
  NATIVE_KD_SERP_FEATURE_KEYS,
  NATIVE_KD_SERP_V2_WEIGHTS,
  SERP_FEATURE_NOTES,
  SERP_FEATURE_ORDER,
  TOP10_WEIGHT_SUM,
  type PageStructure,
  type ParsedV2Input,
  type SerpFeatureName,
  type V2Item,
} from "./native-kd-v2-schemas";
import {
  inferNativeKdIntent,
  scoreNativeKdRelevance,
} from "./native-kd-v2-arabic";
import {
  clamp01,
  rankDecayWeight,
  rankDecayWeightedMean,
  round2,
  round4,
} from "./phase-5b-math";
import { normalizeUrlEvidenceKey } from "./url-normalizer";

export function rankWeightedCoverage(rows: readonly V2Item[]): number {
  const covered = rows
    .filter((row) => row.rank <= 10)
    .reduce((sum, row) => sum + rankDecayWeight(row.rank), 0);
  return round4(clamp01(covered / TOP10_WEIGHT_SUM));
}

export function resolveItemIntent(item: V2Item) {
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

export function computeSerpFeatures(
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

export function blendSerpFeatures(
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

export function buildMissingnessSensitivity(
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

export function evaluateSerpClickOpportunityPressure(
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
