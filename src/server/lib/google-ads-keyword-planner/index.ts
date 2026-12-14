/**
 * Barrel for the independent shared `google_ads_keyword_planner` provider
 * namespace. This namespace is organization-scoped, isolated from the legacy
 * per-project Google Ads advertising connection, disabled by default via its
 * own env flag, and never shares cache keys or transports with it.
 */
export * from "./types";
export * from "./config";
export * from "./historical-metrics";
export * from "./wire-schema";
export * from "./normalize";
export * from "./client";
export * from "./auth";
export * from "./cache";
export * from "./cas-storage";
export {
  buildKeywordPlannerLedgerKey,
  buildKeywordPlannerCloudLedgerKey,
  settleKeywordPlannerOperationPartial,
  reserveKeywordPlannerOperation,
  commitKeywordPlannerOperation,
  releaseKeywordPlannerOperation,
  markKeywordPlannerOperationUncertain,
  getKeywordPlannerSpendSummary,
  getKeywordPlannerCloudProjectSpendSummary,
  listKeywordPlannerUsageEvents,
  listKeywordPlannerCloudProjectUsageEvents,
  type ReserveKeywordPlannerOperationInput,
  type SettleKeywordPlannerOperationInput,
  type KeywordPlannerSpendLimits,
  type KeywordPlannerPartialSettlement,
} from "./quota-repository";
export {
  issueKeywordPlannerConfirmationToken,
  verifyAndConsumeKeywordPlannerConfirmationToken,
  type KeywordPlannerConfirmationBounds,
} from "./confirmation";
export {
  buildIndependentSmsPlannerValidationSpec,
  SMS_VALIDATION_KEYWORDS,
  type IndependentSmsPlannerValidationSpec,
} from "./validation-spec";
