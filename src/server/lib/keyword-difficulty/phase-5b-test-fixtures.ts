import type {
  Phase5bCandidateId,
  Phase5bSyntheticEvaluationInput,
} from "./phase-5b-types";

export const PHASE_5B_CANDIDATE_IDS: readonly Phase5bCandidateId[] = [
  "weighted_additive_v1",
  "quantile_pressure_v1",
  "rank_aware_weak_adjusted_v1",
];

export function buildValidSerpInput(
  overrides: Partial<Phase5bSyntheticEvaluationInput> = {},
): Phase5bSyntheticEvaluationInput {
  return {
    keyword: "برنامج محاسبة سحابي",
    locationCode: 2818,
    languageCode: "ar",
    device: "desktop",
    expectedLocationCode: 2818,
    expectedDevice: "desktop",
    queryIntent: "commercial",
    dominantContentTypes: ["commercial", "saas_landing"],
    serpMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
    authorityMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
    evaluationNowUtc: "2026-12-07T16:00:00.000Z",
    items: Array.from({ length: 10 }, (_, idx) => ({
      rank: idx + 1,
      url: `https://comp-${idx + 1}.example/accounting/page-${idx + 1}`,
      domain: `comp-${idx + 1}.example`,
      title: `أفضل برنامج محاسبة سحابي للشركات ${idx + 1}`,
      contentType: "commercial",
      inlinkRank: 30 + idx * 3,
      domainInlinkRank: 50 + idx * 2,
      refDomains: 25 + idx * 12,
      authorityScopeKind: "exact_specific_page_url" as const,
      metricMeasuredAtUtc: "2026-12-06T12:00:00.000Z",
    })),
    ...overrides,
  };
}
