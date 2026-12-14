/**
 * Phase 5C — Proposed 300-Keyword Independent Validation Manifest & Grouped Split Planner.
 *
 * Design-target manifest strictly limited to synthetic / first-party keyword text
 * (150 Egypt, 150 Saudi Arabia, 6 niches, Arabic primary). Zero live SERPs or
 * proprietary authority metrics collected. Reuses `analyzeGroupedValidationSplits`
 * to guarantee zero leakage across development, validation, and untouched final test splits.
 */
import {
  analyzeGroupedValidationSplits,
  type Phase5bSplitRecord,
} from "./phase-5b-validation-protocol";
import type { Phase5bQueryIntent } from "./phase-5b-types";

export const PHASE_5C_VALIDATION_NICHES = [
  "sports_construction",
  "sports_footwear_apparel",
  "healthcare",
  "real_estate",
  "ecommerce",
  "local_services",
] as const;

export type Phase5cValidationNiche =
  (typeof PHASE_5C_VALIDATION_NICHES)[number];
export type Phase5cQueryTier = "head" | "mid_tail" | "long_tail";

export type Phase5cProposedManifestEntry = {
  anonymousKeywordId: string;
  keywordText: string;
  locationCode: 2818 | 2682;
  countryCode: "EG" | "SA";
  languageCode: "ar" | "en";
  device: "desktop" | "mobile";
  niche: Phase5cValidationNiche;
  queryTier: Phase5cQueryTier;
  intent: Phase5bQueryIntent;
  representativeDomainHint: string;
  intendedSplitRoleHint: "dev_or_val_pool" | "untouched_final_test_candidate";
};

export type Phase5cProposedValidationManifest = {
  designTargetOnly: true;
  statisticalSufficiencyProven: false;
  liveSerpsCollected: false;
  authorityMetricsCollected: false;
  totalKeywords: number;
  allocation: {
    egyptCount: number;
    saudiCount: number;
    arabicCount: number;
    englishCount: number;
    desktopCount: number;
    mobileCount: number;
    byNiche: Record<Phase5cValidationNiche, number>;
    byTier: Record<Phase5cQueryTier, number>;
    byIntent: Record<"informational" | "commercial" | "transactional", number>;
  };
  keywords: Phase5cProposedManifestEntry[];
};

const AR_PATTERNS: Record<Phase5cValidationNiche, readonly string[]> = {
  sports_construction: [
    "تجهيز ملاعب نجيل صناعي",
    "تكلفة انشاء ملعب بادل تنس",
    "افضل ارضيات ترتان وملاعب رياضية",
    "شركات بناء صالات رياضية مغطاة",
    "صيانة عشب الملاعب المعتمد",
  ],
  sports_footwear_apparel: [
    "احذية جري رجالي اصلية",
    "افضل ملابس تدريب كرة قدم",
    "سعر كوتشي رياضي للجري الطويل",
    "متجر مستلزمات اللياقة والرياضة",
    "تيشيرتات رياضية سريعة الجفاف",
  ],
  healthcare: [
    "زراعة الاسنان الفورية",
    "افضل مستشفى عظام متخصص",
    "سعر تقويم الاسنان الشفاف",
    "عيادة جلدية وعلاج الليزر",
    "فحص طبي شامل للرياضيين",
  ],
  real_estate: [
    "شقق تمليك جاهزة للاستلام",
    "اسعار الفلل الحديثة بالتقسيط",
    "مكاتب ادارية للايجار بمساحات مختلفة",
    "كمبوندات سكنية قريبة من الخدمات",
    "استثمار عقاري تجاري بعائد سنوي",
  ],
  ecommerce: [
    "افضل متجر الكترونيات اونلاين",
    "عروض اللابتوب وشاشات الالعاب",
    "شراء اجهزة منزلية بضمان محلي",
    "تخفيضات الهواتف الذكية الجديدة",
    "متاجر بيع منتجات العناية الشخصية",
  ],
  local_services: [
    "شركة نقل اثاث مع التغليف",
    "تصليح مكيفات سبليت في المنزل",
    "خدمة صيانة سيارات متنقلة سريعة",
    "شركة تنظيف منازل بالساعة معتمدة",
    "تركيب كاميرات مراقبة منزلية ذكية",
  ],
};

const EN_PATTERNS: Record<Phase5cValidationNiche, readonly string[]> = {
  sports_construction: [
    "padel court construction cost",
    "artificial turf sports pitch contractor",
    "acrylic tennis court surfacing price",
    "indoor sports flooring installer",
    "stadium grass maintenance guide",
  ],
  sports_footwear_apparel: [
    "running shoes for marathon training",
    "breathable gym apparel men online",
    "best football cleats artificial grass",
    "sportswear store delivery service",
    "training sneakers arch support",
  ],
  healthcare: [
    "dental implant clinic consultation",
    "orthopedic physiotherapy center price",
    "dermatology laser clinic appointment",
    "full body medical checkup package",
    "sports injury rehabilitation clinic",
  ],
  real_estate: [
    "gated community apartments prices",
    "commercial office space lease",
    "luxury villas installment plans",
    "new residential developments guide",
    "real estate investment yield analysis",
  ],
  ecommerce: [
    "online electronics store warranty",
    "gaming monitor deals comparison",
    "home appliances online shopping",
    "smartphone price drops online",
    "personal care products ecommerce",
  ],
  local_services: [
    "home ac repair service nearby",
    "furniture moving packing company",
    "mobile car battery replacement",
    "deep house cleaning service",
    "cctv security camera installation",
  ],
};

const INTENTS: readonly ["informational", "commercial", "transactional"] = [
  "informational",
  "commercial",
  "transactional",
];
const TIERS: readonly Phase5cQueryTier[] = ["head", "mid_tail", "long_tail"];

function buildKeywordString(params: {
  base: string;
  countryCode: "EG" | "SA";
  languageCode: "ar" | "en";
  tier: Phase5cQueryTier;
  intent: "informational" | "commercial" | "transactional";
  slot: number;
}): string {
  const { base, countryCode, languageCode, tier, intent, slot } = params;
  const city =
    languageCode === "ar"
      ? countryCode === "EG"
        ? slot % 2 === 0
          ? "القاهرة"
          : "الاسكندرية"
        : slot % 2 === 0
          ? "الرياض"
          : "جدة"
      : countryCode === "EG"
        ? slot % 2 === 0
          ? "cairo"
          : "alexandria"
        : slot % 2 === 0
          ? "riyadh"
          : "jeddah";
  if (tier === "head") return base;
  if (tier === "mid_tail") return `${base} ${city}`;
  const tailMod =
    languageCode === "ar"
      ? intent === "transactional"
        ? "سعر وحجز فوري"
        : intent === "commercial"
          ? "افضل الخيارات والاسعار"
          : "دليل وشروط المقارنة"
      : intent === "transactional"
        ? "book price online"
        : intent === "commercial"
          ? "best options compare"
          : "complete requirements guide";
  return `${base} ${city} ${tailMod}`;
}

/**
 * Generates the proposed 300-keyword validation manifest (150 EG, 150 SA across
 * 6 independent topic niches, primary Arabic with controlled English subset).
 */
export function buildProposed300KeywordManifest(): Phase5cProposedValidationManifest {
  const keywords: Phase5cProposedManifestEntry[] = [];
  const byNiche: Record<Phase5cValidationNiche, number> = {
    sports_construction: 0,
    sports_footwear_apparel: 0,
    healthcare: 0,
    real_estate: 0,
    ecommerce: 0,
    local_services: 0,
  };
  const byTier: Record<Phase5cQueryTier, number> = {
    head: 0,
    mid_tail: 0,
    long_tail: 0,
  };
  const byIntent: Record<
    "informational" | "commercial" | "transactional",
    number
  > = {
    informational: 0,
    commercial: 0,
    transactional: 0,
  };

  for (let idx = 0; idx < 300; idx += 1) {
    const isEgypt = idx % 2 === 0;
    const countryCode: "EG" | "SA" = isEgypt ? "EG" : "SA";
    const locationCode: 2818 | 2682 = isEgypt ? 2818 : 2682;
    const niche =
      PHASE_5C_VALIDATION_NICHES[
        Math.floor(idx / 50) % PHASE_5C_VALIDATION_NICHES.length
      ];
    const localSlot = Math.floor(idx / 2) % 25;
    // 80% Arabic primary (240 keywords), 20% English balanced within every niche (60 keywords).
    const languageCode: "ar" | "en" = localSlot % 5 === 4 ? "en" : "ar";
    const device: "desktop" | "mobile" = idx % 4 >= 2 ? "mobile" : "desktop";
    const tier = TIERS[idx % TIERS.length];
    const intent = INTENTS[Math.floor(idx / 3) % INTENTS.length];

    const pool =
      languageCode === "ar" ? AR_PATTERNS[niche] : EN_PATTERNS[niche];
    const base = pool[localSlot % pool.length];
    const keywordText = buildKeywordString({
      base,
      countryCode,
      languageCode,
      tier,
      intent,
      slot: localSlot,
    });

    keywords.push({
      anonymousKeywordId: `p5c-kw-${String(idx + 1).padStart(3, "0")}`,
      keywordText,
      locationCode,
      countryCode,
      languageCode,
      device,
      niche,
      queryTier: tier,
      intent,
      representativeDomainHint: `${niche.replace(/_/g, "-")}-${countryCode.toLowerCase()}.example`,
      intendedSplitRoleHint:
        idx % 5 === 0 ? "untouched_final_test_candidate" : "dev_or_val_pool",
    });

    byNiche[niche] += 1;
    byTier[tier] += 1;
    byIntent[intent] += 1;
  }

  return {
    designTargetOnly: true,
    statisticalSufficiencyProven: false,
    liveSerpsCollected: false,
    authorityMetricsCollected: false,
    totalKeywords: keywords.length,
    allocation: {
      egyptCount: keywords.filter((k) => k.countryCode === "EG").length,
      saudiCount: keywords.filter((k) => k.countryCode === "SA").length,
      arabicCount: keywords.filter((k) => k.languageCode === "ar").length,
      englishCount: keywords.filter((k) => k.languageCode === "en").length,
      desktopCount: keywords.filter((k) => k.device === "desktop").length,
      mobileCount: keywords.filter((k) => k.device === "mobile").length,
      byNiche,
      byTier,
      byIntent,
    },
    keywords,
  };
}

export type Phase5cDevValHoldoutPlan = {
  splitFeasibleWithoutLeakage: boolean;
  connectedComponentCount: number;
  largestComponentShare: number;
  leakageEdgesDetected: number;
  infeasibilityReasons: string[];
  partitions: {
    development: string[];
    validation: string[];
    untouchedFinalTest: string[];
  };
  holdoutQuarantineRule: string;
};

/**
 * Evaluates whether pre-collection candidate records support leakage-free
 * development, validation, and untouched final test partitions using
 * `analyzeGroupedValidationSplits`. Never silently relaxes leakage rules.
 */
export function partitionValidationSplitsWithHoldout(
  records: readonly Phase5bSplitRecord[],
): Phase5cDevValHoldoutPlan {
  // Reuse the Phase 5B Union-Find connected-component engine.
  const analysis = analyzeGroupedValidationSplits(records, {
    maxComponentShareForFeasibleSplit: 0.45,
  });
  return {
    splitFeasibleWithoutLeakage: analysis.splitFeasibleWithoutLeakage,
    connectedComponentCount: analysis.connectedComponentCount,
    largestComponentShare: analysis.largestComponentShare,
    leakageEdgesDetected: analysis.leakageEdgesDetected,
    infeasibilityReasons: analysis.infeasibilityReasons,
    partitions: {
      development: [
        ...analysis.assignments.train,
        ...analysis.assignments.prospective_eval,
      ],
      validation: analysis.assignments.validation,
      untouchedFinalTest: analysis.assignments.holdout_eg_sa,
    },
    holdoutQuarantineRule:
      "Untouched final test partition MUST remain quarantined until candidate weights and thresholds are frozen; never reuse for tuning.",
  };
}
