import type { KeywordPlannerConfirmationBounds } from "@/server/lib/google-ads-keyword-planner/confirmation";
import type { ProviderEnrichmentAssessment } from "./selective-enrichment-types";
import type {
  SelectiveEnrichmentField,
  SelectiveEnrichmentProvider,
} from "./selective-enrichment-store";

/** Provider-selection helpers for the selective enrichment preview: auto
 *  routing, provider result bundling and warning assembly. */

type ProviderAssessmentResult = {
  assessment: ProviderEnrichmentAssessment;
  eligibleKeywords: string[];
};

type PlannerProviderResult = ProviderAssessmentResult & {
  tokenBindings: KeywordPlannerConfirmationBounds | null;
};

export function selectProviderForPreview(
  requested: "auto" | SelectiveEnrichmentProvider,
  fields: SelectiveEnrichmentField[],
  mangoolsEligible: boolean,
  seRankingEligible: boolean,
  googleAdsKpEligible: boolean,
): SelectiveEnrichmentProvider {
  if (requested !== "auto") return requested;
  if (
    fields.includes("keywordDifficulty") &&
    !fields.includes("searchVolume") &&
    !fields.includes("cpc")
  ) {
    return "mangools_kd";
  }
  const volumeCpcOnly = !fields.includes("keywordDifficulty");
  if (googleAdsKpEligible && volumeCpcOnly) {
    return "google_ads_keyword_planner";
  }
  if (seRankingEligible) return "seranking_export";
  if (mangoolsEligible) return "mangools_kd";
  return "seranking_export";
}

/** Picks the provider-specific result bundle (assessment, eligible keywords
 *  and planner token bindings) for the selected provider. */
export function chooseProviderResult(
  selectedProvider: SelectiveEnrichmentProvider,
  mangoolsRes: ProviderAssessmentResult,
  seRankingRes: ProviderAssessmentResult,
  googleAdsKpRes: PlannerProviderResult,
): {
  assessment: ProviderEnrichmentAssessment;
  eligibleKeywords: string[];
  tokenBindings: KeywordPlannerConfirmationBounds | null;
} {
  const tokenBindings =
    selectedProvider === "google_ads_keyword_planner"
      ? googleAdsKpRes.tokenBindings
      : null;
  const assessment =
    selectedProvider === "mangools_kd"
      ? mangoolsRes.assessment
      : selectedProvider === "seranking_export"
        ? seRankingRes.assessment
        : googleAdsKpRes.assessment;
  const eligibleKeywords =
    selectedProvider === "mangools_kd"
      ? mangoolsRes.eligibleKeywords
      : selectedProvider === "seranking_export"
        ? seRankingRes.eligibleKeywords
        : googleAdsKpRes.eligibleKeywords;
  return { assessment, eligibleKeywords, tokenBindings };
}

export function buildPreviewWarnings(
  selectedProvider: SelectiveEnrichmentProvider,
  chosen: ProviderEnrichmentAssessment,
  lowRelevanceCount: number,
): string[] {
  const warnings: string[] = [];
  if (chosen.egyptArabicWarning) {
    warnings.push(chosen.egyptArabicWarning);
  }
  if (
    selectedProvider === "mangools_kd" &&
    chosen.unsupportedFields.length > 0
  ) {
    warnings.push(
      `Mangools On-Demand KD does not supply ${chosen.unsupportedFields.join(", ")}; only Keyword Difficulty will be enriched.`,
    );
  }
  if (
    selectedProvider === "google_ads_keyword_planner" &&
    chosen.unsupportedFields.length > 0
  ) {
    warnings.push(
      "Google Ads Keyword Planner does not supply Organic Keyword Difficulty; advertising competition is reported separately.",
    );
  }
  if (chosen.marketCurrencyMismatchWarning) {
    warnings.push(chosen.marketCurrencyMismatchWarning);
  }
  if (lowRelevanceCount > 0) {
    warnings.push(
      `Excluded ${lowRelevanceCount} low-relevance keyword(s) by default to conserve provider credits.`,
    );
  }
  return warnings;
}
