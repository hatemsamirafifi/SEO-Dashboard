import {
  GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
  type KeywordPlannerNetwork,
  type KeywordPlannerYearMonthRange,
} from "./types";
import { computeLatestCompleteMonthsRange } from "./historical-metrics";

/**
 * Prepared offline validation batch: 4 SMS (industrial playground) Arabic
 * keywords against Egypt (2818) / Arabic (languageConstants/1019) on
 * GOOGLE_SEARCH over the latest 12 complete calendar months. The spec never
 * auto-selects an account (no POWERUAE/Hattrick assumptions) and never
 * fabricates EGP — it declares what the operator must supply explicitly.
 */

export const SMS_VALIDATION_KEYWORDS = [
  "إنشاء ملاعب صناعية",
  "شركة انشاء ملاعب صناعية",
  "انشاء ملعب كرة قدم صناعي",
  "ملاعب كرة قدم صغيرة",
] as const;

export type IndependentSmsPlannerValidationSpec = {
  providerId: string;
  label: string;
  keywords: string[];
  locationCode: 2818;
  languageCode: "ar";
  network: KeywordPlannerNetwork;
  dateRange: KeywordPlannerYearMonthRange;
  includeAverageCpc: true;
  requiredExplicitInputs: {
    customerId: true;
    billingCurrencyCode: true;
    grantAccountId: true;
    grantUserId: true;
  };
};

export function buildIndependentSmsPlannerValidationSpec(options?: {
  now?: Date;
}): IndependentSmsPlannerValidationSpec {
  return {
    providerId: GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
    label:
      "SMS industrial playground validation batch (Egypt/ar, GOOGLE_SEARCH, latest 12 complete months)",
    keywords: [...SMS_VALIDATION_KEYWORDS],
    locationCode: 2818,
    languageCode: "ar",
    network: "GOOGLE_SEARCH",
    dateRange: computeLatestCompleteMonthsRange(options?.now ?? new Date(), 12),
    includeAverageCpc: true,
    requiredExplicitInputs: {
      customerId: true,
      billingCurrencyCode: true,
      grantAccountId: true,
      grantUserId: true,
    },
  };
}
