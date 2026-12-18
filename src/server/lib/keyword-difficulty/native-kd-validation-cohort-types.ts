/**
 * Shared types and status ladder for the 60-keyword out-of-sample Native KD
 * validation cohort (`native-kd-validation-cohort.ts`).
 */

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
