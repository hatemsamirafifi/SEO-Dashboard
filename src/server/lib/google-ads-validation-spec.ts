import {
  buildHistoricalMetricsRequest,
  type GoogleAdsHistoricalMetricsRequest,
  type GoogleAdsYearMonthRange,
} from "./googleAdsPlanner";

/** Phase G: SMS target scope & minimal single-call validation keywords. */
export const SMS_GOOGLE_ADS_VALIDATION_KEYWORDS = [
  "إنشاء ملاعب صناعية",
  "شركة انشاء ملاعب صناعية",
  "انشاء ملعب كرة قدم صناعي",
  "ملاعب كرة قدم صغيرة",
] as const;

export const SMS_GOOGLE_ADS_VALIDATION_SCOPE = {
  projectId: "367587e1-0c77-4d58-a2f8-7d7a171adfcb",
  domain: "sports-ms.com",
  /** Egypt geoTargetConstant ID used by Google Ads API (matches OpenSEO 2818). */
  geoTargetConstant: "geoTargetConstants/2818",
  /** Arabic languageConstant ID (`1019`) in Google Ads API. */
  languageConstant: "languageConstants/1019",
  keywordPlanNetwork: "GOOGLE_SEARCH" as const,
} as const;

/** Builds the validated single-batch historical-metrics payload for the minimal
 *  Phase G test once OAuth + Ads connection + permissions are verified.
 *  Performs zero network requests. */
export function buildSmsMinimalGoogleAdsValidationRequest(options?: {
  customerId?: string;
  yearMonthRange?: GoogleAdsYearMonthRange;
  currencyCode?: string;
}):
  | { ok: true; value: GoogleAdsHistoricalMetricsRequest }
  | { ok: false; reason: string } {
  const yearMonthRange = options?.yearMonthRange ?? {
    start: { year: 2025, month: 12 },
    end: { year: 2026, month: 11 },
  };
  return buildHistoricalMetricsRequest({
    customerId: options?.customerId ?? "0000000000",
    keywords: [...SMS_GOOGLE_ADS_VALIDATION_KEYWORDS],
    geoTargetConstants: [SMS_GOOGLE_ADS_VALIDATION_SCOPE.geoTargetConstant],
    language: SMS_GOOGLE_ADS_VALIDATION_SCOPE.languageConstant,
    currencyCode: options?.currencyCode ?? "EGP",
    includeAverageCpc: true,
    keywordPlanNetwork: SMS_GOOGLE_ADS_VALIDATION_SCOPE.keywordPlanNetwork,
    yearMonthRange,
  });
}
