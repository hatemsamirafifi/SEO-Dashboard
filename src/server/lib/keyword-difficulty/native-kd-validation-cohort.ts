/**
 * Native KD Complete — out-of-sample 60-keyword independent validation cohort.
 *
 * 30 Egypt (`2818`) + 30 Saudi (`2682`), Arabic-primary with English, mixed,
 * transliterated, negated and brand queries, seven niches, three competition
 * strata, three tail tiers, three declared intents, and three equal 20-keyword
 * splits. `clusterGroupId` keeps overlapping SERPs inside one split.
 *
 * The cohort is data only: no labels, no scores, and no human judgement are
 * invented here. `evaluateFiveWayCohortComparison` accepts externally produced
 * blinded human observations and never fabricates a missing one.
 */
import { round4 } from "./phase-5b-math";
import {
  normalizeNativeKdText,
  tokenizeNativeKdQuery,
} from "./native-kd-v2-arabic";
import {
  computeKendallTauB,
  computeKrippendorffAlphaOrdinal,
  computeSpearmanRho,
  computeWeightedCohensKappa,
  evaluateValidationCriteria,
  PHASE_5C_PREREGISTERED_THRESHOLDS,
} from "./phase-5c-human-review";
import type { ValidationSampleObservation } from "./phase-5c-human-review";
import type { StageAManifestRow } from "./stage-a-native-kd-manifest";

export type NativeKdValidationSplit =
  | "development"
  | "calibration"
  | "final_evaluation";
export type NativeKdValidationNiche =
  | "healthcare"
  | "real_estate"
  | "local_services"
  | "ecommerce"
  | "education_tech"
  | "b2b_industrial"
  | "sports_construction";
export type NativeKdQueryShape =
  | "arabic_primary"
  | "english"
  | "mixed_transliterated"
  | "negated"
  | "brand";

export type NativeKdValidationCohortRow = {
  id: string;
  keyword: string;
  countryCode: "EG" | "SA";
  locationCode: 2818 | 2682;
  hl: "ar" | "en";
  niche: NativeKdValidationNiche;
  competitionStrata: "weak" | "moderate" | "strong";
  tier: "head" | "mid_tail" | "long_tail";
  intent: "informational" | "commercial" | "transactional";
  split: NativeKdValidationSplit;
  clusterGroupId: string;
  queryShape: NativeKdQueryShape;
};

const EG = { countryCode: "EG", locationCode: 2818, hl: "ar" } as const;
const SA = { countryCode: "SA", locationCode: 2682, hl: "ar" } as const;
const EN = { hl: "en" } as const;

/** `val-01`..`val-60`: 20 development, 20 calibration, 20 final evaluation. */
export const NATIVE_KD_VALIDATION_COHORT_60: readonly NativeKdValidationCohortRow[] =
  [
    {
      id: "val-01",
      keyword: "تكلفة جلسات العلاج الطبيعي في القاهرة",
      ...EG,
      niche: "healthcare",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "development",
      clusterGroupId: "eg-pt-clinic",
      queryShape: "arabic_primary",
    },
    {
      id: "val-02",
      keyword: "أفضل مركز علاج طبيعي في القاهرة",
      ...EG,
      niche: "healthcare",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "eg-pt-clinic",
      queryShape: "arabic_primary",
    },
    {
      id: "val-03",
      keyword: "شقق للإيجار في المعادي",
      ...EG,
      niche: "real_estate",
      competitionStrata: "strong",
      tier: "head",
      intent: "transactional",
      split: "development",
      clusterGroupId: "eg-maadi-rent",
      queryShape: "arabic_primary",
    },
    {
      id: "val-04",
      keyword: "أسعار شقق المعادي للإيجار",
      ...EG,
      niche: "real_estate",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "eg-maadi-rent",
      queryShape: "arabic_primary",
    },
    {
      id: "val-05",
      keyword: "شركة تنظيف كنب بالمنزل الإسكندرية",
      ...EG,
      niche: "local_services",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "development",
      clusterGroupId: "eg-sofa-clean",
      queryShape: "arabic_primary",
    },
    {
      id: "val-06",
      keyword: "أسعار تنظيف الكنب في الإسكندرية",
      ...EG,
      niche: "local_services",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "eg-sofa-clean",
      queryShape: "arabic_primary",
    },
    {
      id: "val-07",
      keyword: "cheapest gaming laptop in egypt",
      ...EG,
      ...EN,
      niche: "ecommerce",
      competitionStrata: "strong",
      tier: "head",
      intent: "commercial",
      split: "development",
      clusterGroupId: "eg-gaming-laptop",
      queryShape: "english",
    },
    {
      id: "val-08",
      keyword: "gaming laptop comparison egypt",
      ...EG,
      ...EN,
      niche: "ecommerce",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "eg-gaming-laptop",
      queryShape: "english",
    },
    {
      id: "val-09",
      keyword: "online coding courses for students",
      ...EG,
      ...EN,
      niche: "education_tech",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "eg-coding-course",
      queryShape: "english",
    },
    {
      id: "val-10",
      keyword: "أفضل منصة كورسات برمجة أونلاين",
      ...EG,
      niche: "education_tech",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "eg-coding-course",
      queryShape: "arabic_primary",
    },
    {
      id: "val-11",
      keyword: "industrial equipment supplier riyadh",
      ...SA,
      ...EN,
      niche: "b2b_industrial",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "sa-industrial-eq",
      queryShape: "english",
    },
    {
      id: "val-12",
      keyword: "أسعار معدات المصانع في الرياض",
      ...SA,
      niche: "b2b_industrial",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "development",
      clusterGroupId: "sa-industrial-eq",
      queryShape: "arabic_primary",
    },
    {
      id: "val-13",
      keyword: "عيادة أسنان تجميلية في جدة",
      ...SA,
      niche: "healthcare",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "transactional",
      split: "development",
      clusterGroupId: "sa-dental",
      queryShape: "arabic_primary",
    },
    {
      id: "val-14",
      keyword: "تقويم أسنان شفاف في جدة",
      ...SA,
      niche: "healthcare",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "development",
      clusterGroupId: "sa-dental",
      queryShape: "arabic_primary",
    },
    {
      id: "val-15",
      keyword: "إيجار شقق مفروشة في الدمام",
      ...SA,
      niche: "real_estate",
      competitionStrata: "strong",
      tier: "head",
      intent: "transactional",
      split: "development",
      clusterGroupId: "sa-dammam-rent",
      queryShape: "arabic_primary",
    },
    {
      id: "val-16",
      keyword: "أسعار الشقق المفروشة بالدمام",
      ...SA,
      niche: "real_estate",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "sa-dammam-rent",
      queryShape: "arabic_primary",
    },
    {
      id: "val-17",
      keyword: "فني كهربائي منازل في مكة",
      ...SA,
      niche: "local_services",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "development",
      clusterGroupId: "sa-electric",
      queryShape: "arabic_primary",
    },
    {
      id: "val-18",
      keyword: "خدمة تركيب إضاءة منزلية بمكة",
      ...SA,
      niche: "local_services",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "transactional",
      split: "development",
      clusterGroupId: "sa-electric",
      queryShape: "arabic_primary",
    },
    {
      id: "val-19",
      keyword: "سعر مكيف سبليت في السعودية",
      ...SA,
      niche: "ecommerce",
      competitionStrata: "strong",
      tier: "head",
      intent: "transactional",
      split: "development",
      clusterGroupId: "sa-ac-split",
      queryShape: "mixed_transliterated",
    },
    {
      id: "val-20",
      keyword: "بناء ملعب بادل في جدة",
      ...SA,
      niche: "sports_construction",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "development",
      clusterGroupId: "sa-padel-court",
      queryShape: "mixed_transliterated",
    },

    {
      id: "val-21",
      keyword: "laser eye surgery cost egypt",
      ...EG,
      ...EN,
      niche: "healthcare",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "transactional",
      split: "calibration",
      clusterGroupId: "eg-lasik",
      queryShape: "english",
    },
    {
      id: "val-22",
      keyword: "أفضل دكتور ليزر عيون بالقاهرة",
      ...EG,
      niche: "healthcare",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "eg-lasik",
      queryShape: "arabic_primary",
    },
    {
      id: "val-23",
      keyword: "تمويل عقاري لشراء شقة في الجيزة",
      ...EG,
      niche: "real_estate",
      competitionStrata: "moderate",
      tier: "long_tail",
      intent: "informational",
      split: "calibration",
      clusterGroupId: "eg-mortgage",
      queryShape: "arabic_primary",
    },
    {
      id: "val-24",
      keyword: "أفضل ماركة سماعات لاسلكية في مصر",
      ...EG,
      niche: "ecommerce",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "eg-audio",
      queryShape: "arabic_primary",
    },
    {
      id: "val-25",
      keyword: "أسعار سماعات لاسلكية في مصر",
      ...EG,
      niche: "ecommerce",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "calibration",
      clusterGroupId: "eg-audio",
      queryShape: "arabic_primary",
    },
    {
      id: "val-26",
      keyword: "منحة دراسية بدون امتحان آيلتس",
      ...EG,
      niche: "education_tech",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "informational",
      split: "calibration",
      clusterGroupId: "eg-scholarship",
      queryShape: "negated",
    },
    {
      id: "val-27",
      keyword: "شركة شحن بحري للحاويات في الإسكندرية",
      ...EG,
      niche: "b2b_industrial",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "eg-shipping",
      queryShape: "arabic_primary",
    },
    {
      id: "val-28",
      keyword: "أسعار الشحن البحري للحاويات",
      ...EG,
      niche: "b2b_industrial",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "eg-shipping",
      queryShape: "arabic_primary",
    },
    {
      id: "val-29",
      keyword: "شركة مكافحة حشرات في القاهرة",
      ...EG,
      niche: "local_services",
      competitionStrata: "strong",
      tier: "head",
      intent: "transactional",
      split: "calibration",
      clusterGroupId: "eg-pest",
      queryShape: "arabic_primary",
    },
    {
      id: "val-30",
      keyword: "تركيب نجيل صناعي للحدائق في مصر",
      ...EG,
      niche: "sports_construction",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "eg-garden-turf",
      queryShape: "mixed_transliterated",
    },
    {
      id: "val-31",
      keyword: "best maternity hospital riyadh",
      ...SA,
      ...EN,
      niche: "healthcare",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "sa-maternity",
      queryShape: "english",
    },
    {
      id: "val-32",
      keyword: "تكلفة الولادة القيصرية بالرياض",
      ...SA,
      niche: "healthcare",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "calibration",
      clusterGroupId: "sa-maternity",
      queryShape: "arabic_primary",
    },
    {
      id: "val-33",
      keyword: "مخططات أراضي للبيع في الرياض",
      ...SA,
      niche: "real_estate",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "transactional",
      split: "calibration",
      clusterGroupId: "sa-land-plots",
      queryShape: "arabic_primary",
    },
    {
      id: "val-34",
      keyword: "سعر جوال سامسونج الجديد في السعودية",
      ...SA,
      niche: "ecommerce",
      competitionStrata: "strong",
      tier: "head",
      intent: "transactional",
      split: "calibration",
      clusterGroupId: "sa-samsung",
      queryShape: "brand",
    },
    {
      id: "val-35",
      keyword: "عروض جوالات سامسونج في جدة",
      ...SA,
      niche: "ecommerce",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "sa-samsung",
      queryShape: "brand",
    },
    {
      id: "val-36",
      keyword: "دورات تدريبية معتمدة أونلاين",
      ...SA,
      niche: "education_tech",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "sa-training",
      queryShape: "arabic_primary",
    },
    {
      id: "val-37",
      keyword: "شهادة تدريب معتمدة عن بعد",
      ...SA,
      niche: "education_tech",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "informational",
      split: "calibration",
      clusterGroupId: "sa-training",
      queryShape: "arabic_primary",
    },
    {
      id: "val-38",
      keyword: "مصنع بلاستيك للبيع في الدمام",
      ...SA,
      niche: "b2b_industrial",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "calibration",
      clusterGroupId: "sa-plastic-factory",
      queryShape: "arabic_primary",
    },
    {
      id: "val-39",
      keyword: "شركة نقل عفش بالرياض",
      ...SA,
      niche: "local_services",
      competitionStrata: "strong",
      tier: "head",
      intent: "transactional",
      split: "calibration",
      clusterGroupId: "sa-moving",
      queryShape: "arabic_primary",
    },
    {
      id: "val-40",
      keyword: "توريد عشب صناعي لملاعب الرياض",
      ...SA,
      niche: "sports_construction",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "calibration",
      clusterGroupId: "sa-turf-supply",
      queryShape: "arabic_primary",
    },

    {
      id: "val-41",
      keyword: "best dermatologist alexandria",
      ...EG,
      ...EN,
      niche: "healthcare",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "eg-derma",
      queryShape: "english",
    },
    {
      id: "val-42",
      keyword: "جلسات تنظيف بشرة بالعيادة",
      ...EG,
      niche: "healthcare",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "transactional",
      split: "final_evaluation",
      clusterGroupId: "eg-derma",
      queryShape: "arabic_primary",
    },
    {
      id: "val-43",
      keyword: "شقق تمليك بدون تشطيب في الشيخ زايد",
      ...EG,
      niche: "real_estate",
      competitionStrata: "moderate",
      tier: "long_tail",
      intent: "transactional",
      split: "final_evaluation",
      clusterGroupId: "eg-sheikh-zayed",
      queryShape: "negated",
    },
    {
      id: "val-44",
      keyword: "أفضل مكان لشراء أثاث أونلاين",
      ...EG,
      niche: "ecommerce",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "eg-furniture",
      queryShape: "arabic_primary",
    },
    {
      id: "val-45",
      keyword: "أسعار الأثاث المنزلي أونلاين",
      ...EG,
      niche: "ecommerce",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "eg-furniture",
      queryShape: "arabic_primary",
    },
    {
      id: "val-46",
      keyword: "international school new cairo",
      ...EG,
      ...EN,
      niche: "education_tech",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "informational",
      split: "final_evaluation",
      clusterGroupId: "eg-intl-school",
      queryShape: "english",
    },
    {
      id: "val-47",
      keyword: "معدات مطاعم للبيع في القاهرة",
      ...EG,
      niche: "b2b_industrial",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "final_evaluation",
      clusterGroupId: "eg-restaurant-eq",
      queryShape: "arabic_primary",
    },
    {
      id: "val-48",
      keyword: "سعر ماكينة قهوة للمطاعم",
      ...EG,
      niche: "b2b_industrial",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "eg-restaurant-eq",
      queryShape: "arabic_primary",
    },
    {
      id: "val-49",
      keyword: "شركة صيانة مصاعد في القاهرة",
      ...EG,
      niche: "local_services",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "transactional",
      split: "final_evaluation",
      clusterGroupId: "eg-elevator",
      queryShape: "arabic_primary",
    },
    {
      id: "val-50",
      keyword: "إنشاء ملاعب اسكواش في الإسكندرية",
      ...EG,
      niche: "sports_construction",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "eg-squash",
      queryShape: "arabic_primary",
    },
    {
      id: "val-51",
      keyword: "pediatric dentist riyadh",
      ...SA,
      ...EN,
      niche: "healthcare",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "transactional",
      split: "final_evaluation",
      clusterGroupId: "sa-pedo",
      queryShape: "english",
    },
    {
      id: "val-52",
      keyword: "فيلا للبيع في حي الياسمين",
      ...SA,
      niche: "real_estate",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "transactional",
      split: "final_evaluation",
      clusterGroupId: "sa-villa-yasmin",
      queryShape: "arabic_primary",
    },
    {
      id: "val-53",
      keyword: "أسعار الفلل في شمال الرياض",
      ...SA,
      niche: "real_estate",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "sa-villa-north",
      queryShape: "arabic_primary",
    },
    {
      id: "val-54",
      keyword: "أفضل متجر أجهزة رياضية أونلاين",
      ...SA,
      niche: "ecommerce",
      competitionStrata: "strong",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "sa-gym-store",
      queryShape: "arabic_primary",
    },
    {
      id: "val-55",
      keyword: "أسعار أجهزة الجيم المنزلية",
      ...SA,
      niche: "ecommerce",
      competitionStrata: "moderate",
      tier: "long_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "sa-gym-store",
      queryShape: "arabic_primary",
    },
    {
      id: "val-56",
      keyword: "كورس انجليزي أونلاين للمبتدئين",
      ...SA,
      niche: "education_tech",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "sa-english-course",
      queryShape: "arabic_primary",
    },
    {
      id: "val-57",
      keyword: "مورد أنابيب بلاستيك للمصانع",
      ...SA,
      niche: "b2b_industrial",
      competitionStrata: "weak",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "sa-pipes",
      queryShape: "arabic_primary",
    },
    {
      id: "val-58",
      keyword: "تسليك مجاري بدون تكسير",
      ...SA,
      niche: "local_services",
      competitionStrata: "strong",
      tier: "head",
      intent: "transactional",
      split: "final_evaluation",
      clusterGroupId: "sa-plumbing",
      queryShape: "negated",
    },
    {
      id: "val-59",
      keyword: "شركة تنسيق حدائق في جدة",
      ...SA,
      niche: "sports_construction",
      competitionStrata: "moderate",
      tier: "mid_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "sa-garden",
      queryShape: "arabic_primary",
    },
    {
      id: "val-60",
      keyword: "توريد ثيل طبيعي للحدائق",
      ...SA,
      niche: "sports_construction",
      competitionStrata: "weak",
      tier: "long_tail",
      intent: "commercial",
      split: "final_evaluation",
      clusterGroupId: "sa-garden",
      queryShape: "arabic_primary",
    },
  ];

function tokenJaccard(a: readonly string[], b: readonly string[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  const intersection = [...setA].filter((token) => setB.has(token)).length;
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 1;
}

/**
 * Proves the validation cohort is out-of-sample: throws on an exact normalized
 * duplicate or on token Jaccard >= 0.85 against any Stage A manifest keyword.
 */
export function assertZeroStageAOverlap(
  cohort: readonly NativeKdValidationCohortRow[],
  stageAManifest: readonly StageAManifestRow[],
) {
  const stageARows = stageAManifest.map((row) => ({
    id: row.id,
    normalized: normalizeNativeKdText(row.keyword),
    tokens: tokenizeNativeKdQuery(row.keyword),
  }));
  let maxTokenJaccard = 0;
  for (const row of cohort) {
    const normalized = normalizeNativeKdText(row.keyword);
    const tokens = tokenizeNativeKdQuery(row.keyword);
    for (const stageA of stageARows) {
      if (normalized === stageA.normalized) {
        throw new Error(
          `Cohort row ${row.id} exactly duplicates Stage A row ${stageA.id}: "${row.keyword}"`,
        );
      }
      const jaccard = tokenJaccard(tokens, stageA.tokens);
      maxTokenJaccard = Math.max(maxTokenJaccard, jaccard);
      if (jaccard >= 0.85) {
        throw new Error(
          `Cohort row ${row.id} overlaps Stage A row ${stageA.id} at token Jaccard ${jaccard.toFixed(3)} (>= 0.85)`,
        );
      }
    }
  }
  return {
    ok: true as const,
    checkedRows: cohort.length,
    stageARows: stageAManifest.length,
    exactMatchCount: 0 as const,
    maxTokenJaccard: round4(maxTokenJaccard),
    threshold: 0.85 as const,
  };
}

/** Ordered maturity ladder; `validated` is never granted by this module. */
export type NativeKdValidationStatus =
  | "implementation_complete"
  | "live_pipeline_verified"
  | "experimental_available"
  | "validation_pending_human_review"
  | "validation_pending_independent_cohort"
  | "validation_pending_longitudinal"
  | "validated";

export const NATIVE_KD_VALIDATION_STATUS_LADDER: readonly NativeKdValidationStatus[] =
  [
    "implementation_complete",
    "live_pipeline_verified",
    "experimental_available",
    "validation_pending_human_review",
    "validation_pending_independent_cohort",
    "validation_pending_longitudinal",
    "validated",
  ];

const SPLIT_ORDER: readonly NativeKdValidationSplit[] = [
  "development",
  "calibration",
  "final_evaluation",
];

function trackFor(
  label: string,
  split: NativeKdValidationSplit | "pooled",
  observations: readonly ValidationSampleObservation[],
) {
  return {
    label,
    split,
    sampleCount: observations.length,
    metrics:
      observations.length > 0 ? evaluateValidationCriteria(observations) : null,
  };
}

/**
 * Five-way cohort comparison over externally supplied blinded human labels:
 * development, calibration, out-of-sample final evaluation, pooled, and the
 * pooled-versus-simple-baselines track. Missing labels are reported as pending,
 * never synthesized.
 */
export function evaluateFiveWayCohortComparison(input: {
  cohort: readonly NativeKdValidationCohortRow[];
  observations: readonly ValidationSampleObservation[];
}) {
  const splitByCluster = new Map(
    input.cohort.map((row) => [row.clusterGroupId, row.split]),
  );
  const buckets: Record<
    NativeKdValidationSplit,
    ValidationSampleObservation[]
  > = {
    development: [],
    calibration: [],
    final_evaluation: [],
  };
  let unclassified = 0;
  for (const observation of input.observations) {
    const split = splitByCluster.get(observation.clusterGroup);
    if (!split) {
      unclassified += 1;
      continue;
    }
    buckets[split].push(observation);
  }
  const pooled = input.observations;
  const pooledMetrics =
    pooled.length > 0 ? evaluateValidationCriteria(pooled) : null;
  const rater1 = pooled.map((observation) => observation.rater1Ordinal);
  const rater2 = pooled.map((observation) => observation.rater2Ordinal);
  const interRater =
    pooled.length >= 2
      ? {
          weightedCohensKappa: computeWeightedCohensKappa(rater1, rater2),
          krippendorffAlphaOrdinal: computeKrippendorffAlphaOrdinal(
            rater1,
            rater2,
          ),
          spearmanRhoBetweenRaters: computeSpearmanRho(rater1, rater2),
          kendallTauBBetweenRaters: computeKendallTauB(rater1, rater2),
        }
      : null;

  const meetsHumanAgreement =
    interRater !== null &&
    interRater.weightedCohensKappa >=
      PHASE_5C_PREREGISTERED_THRESHOLDS.minWeightedCohensKappaInterRater &&
    interRater.krippendorffAlphaOrdinal >=
      PHASE_5C_PREREGISTERED_THRESHOLDS.minKrippendorffAlphaOrdinal;
  const meetsCandidateCorrelation =
    pooledMetrics !== null &&
    pooledMetrics.spearmanRho >=
      PHASE_5C_PREREGISTERED_THRESHOLDS.minSpearmanRhoVsHuman &&
    pooledMetrics.kendallTauB >=
      PHASE_5C_PREREGISTERED_THRESHOLDS.minKendallTauBVsHuman;

  const status: NativeKdValidationStatus =
    pooled.length === 0 || interRater === null
      ? "validation_pending_human_review"
      : meetsHumanAgreement && meetsCandidateCorrelation
        ? "validation_pending_longitudinal"
        : "validation_pending_independent_cohort";

  return {
    cohortSize: input.cohort.length,
    humanLabelsPresent: pooled.length > 0,
    humanLabelSource: "external_independent_blinded_human_review_only" as const,
    aiGeneratedLabelsAccepted: false as const,
    labelsSuppliedCount: pooled.length,
    unclassifiedObservationCount: unclassified,
    status,
    statusLadder: NATIVE_KD_VALIDATION_STATUS_LADDER,
    validToClaimProductionAccuracy: false as const,
    engineCState: {
      status: "inactive_blocked" as const,
      activationAllowed: false as const,
      numericKd: null,
    },
    interRaterAgreement: interRater,
    fiveWayComparison: [
      trackFor("serpV2_development", "development", buckets.development),
      trackFor("serpV2_calibration", "calibration", buckets.calibration),
      trackFor(
        "serpV2_final_evaluation_out_of_sample",
        "final_evaluation",
        buckets.final_evaluation,
      ),
      trackFor("serpV2_pooled", "pooled", pooled),
      {
        label: "serpV2_pooled_vs_simple_baselines",
        split: "pooled" as const,
        sampleCount: pooled.length,
        metrics: pooledMetrics,
        exceedsBothSimpleBaselines:
          pooledMetrics?.baselines.exceedsBothBaselines ?? null,
      },
    ],
    splitCoverage: SPLIT_ORDER.map((split) => ({
      split,
      observed: buckets[split].length,
    })),
  };
}
