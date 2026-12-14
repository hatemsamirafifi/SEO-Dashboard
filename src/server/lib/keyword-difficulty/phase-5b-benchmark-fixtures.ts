/**
 * Phase 5B — Deterministic >=2,000-Scenario Synthetic SERP Benchmark Fixtures.
 *
 * Pure fixture generator parameterized by deterministic PRNG seed across EG/SA,
 * Arabic/English, desktop/mobile, 6 independent clusters, 3 query tiers, 3 intents,
 * and 16 distinct SERP competition & abstention archetypes.
 */
import type {
  Phase5bQueryIntent,
  Phase5bSerpCompetitorInput,
  Phase5bSyntheticEvaluationInput,
} from "./phase-5b-types";

export const PHASE_5B_BENCHMARK_TOTAL_SCENARIOS = 2400 as const;

export const PHASE_5B_BENCHMARK_ARCHETYPES = [
  "ultra_weak",
  "weak_with_openings",
  "moderate_mid_serp",
  "strong_authority",
  "top1_viral_outlier",
  "repeated_domain_dominance",
  "verified_homepage_serp",
  "numeric_zero_observed",
  "missing_evidence_abstain",
  "stale_authority_abstain",
  "temporal_skew_abstain",
  "uncertain_root_abstain",
  "scope_mismatch_abstain",
  "conflicting_url_abstain",
  "unknown_semantics_abstain",
  "domain_level_only_abstain",
] as const;

export type Phase5bBenchmarkArchetype =
  (typeof PHASE_5B_BENCHMARK_ARCHETYPES)[number];

export type Phase5bGeneratedScenario = {
  scenarioIndex: number;
  archetype: Phase5bBenchmarkArchetype;
  topicCluster: string;
  queryTier: "head" | "mid" | "long_tail";
  input: Phase5bSyntheticEvaluationInput;
};

const CLUSTERS = [
  "ecommerce_fashion",
  "healthcare_clinics",
  "real_estate_gulf",
  "fintech_payments",
  "saas_accounting",
  "local_auto_services",
] as const;

const INTENTS: readonly Phase5bQueryIntent[] = [
  "informational",
  "commercial",
  "transactional",
];

const AR_SEEDS: Record<(typeof CLUSTERS)[number], readonly string[]> = {
  ecommerce_fashion: [
    "متجر ملابس رياضية",
    "أفضل عروض أحذية الجري في القاهرة",
    "شراء حقائب جلدية أونلاين السعودية",
  ],
  healthcare_clinics: [
    "عيادة اسنان",
    "أفضل مركز زراعة أسنان في الرياض",
    "سعر تقويم الاسنان الشفاف في مصر",
  ],
  real_estate_gulf: [
    "شقق للايجار",
    "أسعار الفلل السكنية في جدة",
    "مشروعات التجمع الخامس الجديدة للاستثمار",
  ],
  fintech_payments: [
    "محفظة الكترونية",
    "بوابة دفع الكتروني للمتاجر السعودية",
    "مقارنة رسوم التحويل البنكي للشركات الناشئة",
  ],
  saas_accounting: [
    "برنامج محاسبة",
    "أفضل نظام فواتير سحابي معتمد",
    "إدارة المخزون والمبيعات للشركات المتوسطة بالرياض",
  ],
  local_auto_services: [
    "صيانة سيارات",
    "مركز صيانة سيارات معتمد جدة",
    "اسعار تغيير زيت المحرك الأصلي القاهرة",
  ],
};

const EN_SEEDS: Record<(typeof CLUSTERS)[number], readonly string[]> = {
  ecommerce_fashion: [
    "running shoes",
    "best leather travel bags egypt",
    "buy men running sneakers online riyadh",
  ],
  healthcare_clinics: [
    "dental implants",
    "best dental clinic in riyadh",
    "transparent braces cost comparison cairo saudi",
  ],
  real_estate_gulf: [
    "villas riyadh",
    "new cairo compound apartment prices",
    "luxury apartments for sale jeddah seafront",
  ],
  fintech_payments: [
    "payment gateway",
    "ecommerce payment gateway saudi arabia",
    "compare b2b invoice payment fees mena",
  ],
  saas_accounting: [
    "cloud accounting",
    "zatca compliant accounting software",
    "multi branch pos inventory management system",
  ],
  local_auto_services: [
    "car maintenance",
    "certified brake service center cairo",
    "genuine engine oil change cost riyadh",
  ],
};

const NOW_ISO = "2026-12-07T16:00:00.000Z";
const FRESH_TS_ISO = "2026-12-06T12:00:00.000Z";
const STALE_TS_ISO = "2026-11-05T12:00:00.000Z";
const SKEWED_AUTH_ISO = "2026-12-01T12:00:00.000Z";

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function buildItemsForArchetype(params: {
  archetype: Phase5bBenchmarkArchetype;
  idx: number;
  keyword: string;
  cluster: string;
  intent: Phase5bQueryIntent;
  rng: () => number;
}): Phase5bSerpCompetitorInput[] {
  const { archetype, idx, keyword, cluster, intent, rng } = params;
  const items: Phase5bSerpCompetitorInput[] = [];
  for (let rank = 1; rank <= 10; rank += 1) {
    const domainPoolSize = archetype === "repeated_domain_dominance" ? 4 : 10;
    const domIdx = ((rank - 1) % domainPoolSize) + 1;
    const domain = `site-${cluster.slice(0, 6)}-${idx % 40}-${domIdx}.example`;
    const isRootScenario =
      (archetype === "verified_homepage_serp" ||
        archetype === "uncertain_root_abstain") &&
      rank <= 3;
    const url = isRootScenario
      ? `https://${domain}/`
      : `https://${domain}/${cluster}/page-${idx}-r${rank}`;

    let ilr: number | null = randInt(rng, 22, 42);
    let domIlr: number | null = randInt(rng, 38, 62);
    let refs: number | null = randInt(rng, 18, 120);
    let authorityScopeKind: Phase5bSerpCompetitorInput["authorityScopeKind"] =
      isRootScenario
        ? archetype === "verified_homepage_serp"
          ? "exact_verified_homepage_url"
          : "uncertain_or_mismatched_scope"
        : "exact_specific_page_url";
    const endpointSupportsHomepagePageScope =
      isRootScenario && archetype === "verified_homepage_serp";
    let providerMetricSemanticsKnown = true;

    if (archetype === "ultra_weak") {
      ilr = randInt(rng, 3, 12);
      domIlr = randInt(rng, 8, 22);
      refs = rank % 3 === 0 ? 0 : randInt(rng, 1, 3);
    } else if (archetype === "weak_with_openings") {
      ilr = rank <= 4 ? randInt(rng, 28, 45) : randInt(rng, 4, 13);
      domIlr = rank <= 4 ? randInt(rng, 42, 60) : randInt(rng, 10, 23);
      refs = rank <= 4 ? randInt(rng, 25, 90) : randInt(rng, 0, 2);
    } else if (archetype === "strong_authority") {
      ilr = randInt(rng, 64, 88);
      domIlr = randInt(rng, 74, 96);
      refs = randInt(rng, 400, 3500);
    } else if (archetype === "top1_viral_outlier") {
      if (rank === 1) {
        ilr = 97;
        domIlr = 98;
        refs = 5_000_000;
      } else {
        ilr = randInt(rng, 20, 34);
        domIlr = randInt(rng, 35, 55);
        refs = randInt(rng, 10, 45);
      }
    } else if (archetype === "numeric_zero_observed") {
      ilr = rank <= 3 ? randInt(rng, 24, 38) : 0;
      domIlr = randInt(rng, 26, 48);
      refs = rank <= 3 ? randInt(rng, 15, 55) : 0;
    } else if (archetype === "missing_evidence_abstain" && rank >= 4) {
      ilr = null;
      refs = null;
    } else if (archetype === "unknown_semantics_abstain" && rank === 2) {
      providerMetricSemanticsKnown = false;
    } else if (archetype === "domain_level_only_abstain" && rank >= 5) {
      authorityScopeKind = "domain_level_only";
      ilr = randInt(rng, 30, 50);
    }

    const titleMatched = rank <= 6 || rng() > 0.35;
    items.push({
      rank,
      url,
      domain,
      title: titleMatched
        ? `${keyword} — Guide ${rank}`
        : `Unrelated Brand Portal ${rank}`,
      contentType: rank % 2 === 0 ? intent : `${intent}_guide`,
      inlinkRank: ilr,
      domainInlinkRank: domIlr,
      refDomains: refs,
      authorityScopeKind,
      endpointSupportsHomepagePageScope,
      metricMeasuredAtUtc:
        archetype === "stale_authority_abstain"
          ? STALE_TS_ISO
          : archetype === "temporal_skew_abstain"
            ? SKEWED_AUTH_ISO
            : FRESH_TS_ISO,
      providerMetricSemanticsKnown,
    });
  }

  if (archetype === "conflicting_url_abstain") {
    items[7] = {
      ...items[1],
      rank: 8,
      inlinkRank: 91,
      refDomains: 999,
    };
  }
  return items;
}

/** Deterministically generates 2,400 synthetic SERP scenarios across all dimensions. */
export function buildPhase5bSyntheticBenchmarkScenarios(
  count: number = PHASE_5B_BENCHMARK_TOTAL_SCENARIOS,
  seed = 20261207,
): Phase5bGeneratedScenario[] {
  const rng = createMulberry32(seed);
  const scenarios: Phase5bGeneratedScenario[] = [];

  for (let i = 0; i < count; i += 1) {
    const archetype =
      PHASE_5B_BENCHMARK_ARCHETYPES[i % PHASE_5B_BENCHMARK_ARCHETYPES.length];
    const cluster =
      CLUSTERS[
        Math.floor(i / PHASE_5B_BENCHMARK_ARCHETYPES.length) % CLUSTERS.length
      ];
    const locationCode = i % 2 === 0 ? 2818 : 2682;
    const languageCode = i % 3 === 2 ? "en" : "ar";
    const device = i % 4 >= 2 ? "mobile" : "desktop";
    const intent = INTENTS[i % INTENTS.length];
    const tierIdx = i % 3;
    const queryTier =
      tierIdx === 0 ? "head" : tierIdx === 1 ? "mid" : "long_tail";
    const keyword =
      languageCode === "ar"
        ? AR_SEEDS[cluster][tierIdx]
        : EN_SEEDS[cluster][tierIdx];

    const authorityMeasuredAtUtc =
      archetype === "stale_authority_abstain"
        ? STALE_TS_ISO
        : archetype === "temporal_skew_abstain"
          ? SKEWED_AUTH_ISO
          : FRESH_TS_ISO;

    scenarios.push({
      scenarioIndex: i,
      archetype,
      topicCluster: cluster,
      queryTier,
      input: {
        keyword,
        locationCode,
        languageCode,
        device,
        expectedLocationCode:
          archetype === "scope_mismatch_abstain"
            ? locationCode === 2818
              ? 2682
              : 2818
            : locationCode,
        expectedDevice: device,
        queryIntent: intent,
        dominantContentTypes: [intent, `${intent}_guide`],
        serpMeasuredAtUtc: FRESH_TS_ISO,
        authorityMeasuredAtUtc,
        evaluationNowUtc: NOW_ISO,
        items: buildItemsForArchetype({
          archetype,
          idx: i,
          keyword,
          cluster,
          intent,
          rng,
        }),
      },
    });
  }
  return scenarios;
}
