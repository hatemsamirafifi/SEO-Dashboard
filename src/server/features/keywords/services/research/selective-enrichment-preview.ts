import { normalizeSerperQuery } from "@/server/lib/serper/autocomplete";
import type { KeywordResearchRow } from "@/types/keywords";
import { issueKeywordPlannerConfirmationToken } from "@/server/lib/google-ads-keyword-planner/confirmation";
import {
  classifyProjectKeywordRelevance,
  loadProjectRelevanceContext,
  type ProjectRelevanceCategory,
} from "./project-relevance";
import { getProviderCapabilityMatrix } from "./provider-capabilities";
import {
  assessMangoolsProvider,
  assessSeRankingProvider,
} from "./selective-enrichment-providers";
import { assessGoogleAdsKeywordPlannerProvider } from "./google-ads-planner/assess";
import {
  buildPreviewWarnings,
  chooseProviderResult,
  selectProviderForPreview,
} from "./selective-enrichment-selection";
export { selectProviderForPreview } from "./selective-enrichment-selection";
import {
  buildSelectiveRequestHash,
  canonicalEnrichKey,
  issueSelectiveConfirmationToken,
  loadSelectiveEnrichedMap,
  SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
  type SelectiveCachedMetricEntry,
  type SelectiveEnrichmentField,
  type SelectiveEnrichmentProvider,
} from "./selective-enrichment-store";
import type {
  EnrichmentFieldStatus,
  ExcludedEnrichmentKeyword,
  PreviewKeywordEnrichmentRow,
  SelectiveEnrichmentDeps,
  SelectiveEnrichmentPreviewResult,
} from "./selective-enrichment-types";
import { assembleUnifiedCachedKeywords } from "./unified-discovery";

export { buildSelectiveRequestHash, canonicalEnrichKey };

function computeFieldStatus(
  value: number | null,
  cachedEntry: SelectiveCachedMetricEntry | undefined,
  refreshStale: boolean,
  isStaleKd: boolean,
): EnrichmentFieldStatus {
  if (cachedEntry?.noProviderData) {
    return refreshStale ? "missing" : "no_provider_data";
  }
  if (value !== null && value !== undefined) {
    return isStaleKd ? (refreshStale ? "missing" : "stale") : "cached";
  }
  return "missing";
}

function applyPreviewFieldStatuses(
  items: PreviewKeywordEnrichmentRow[],
  fields: SelectiveEnrichmentField[],
  unsupportedFields: SelectiveEnrichmentField[],
  blockedReason: string | null,
): void {
  for (const row of items) {
    for (const f of fields) {
      if (row.fieldStatus[f] !== "missing" && row.fieldStatus[f] !== "stale") {
        continue;
      }
      if (unsupportedFields.includes(f)) {
        row.fieldStatus[f] = "unsupported_by_provider";
      } else if (blockedReason) {
        row.fieldStatus[f] = "budget_blocked";
      }
    }
  }
}

export async function previewSelectiveMetricEnrichment(
  input: {
    projectId: string;
    locationCode: number;
    languageCode: string;
    keywords: string[];
    fields: SelectiveEnrichmentField[];
    provider?: "auto" | SelectiveEnrichmentProvider;
    includeLowRelevance?: boolean;
    refreshStale?: boolean;
    seedKeyword?: string;
    seedRows?: KeywordResearchRow[];
  },
  context: { organizationId: string },
  deps?: SelectiveEnrichmentDeps,
): Promise<SelectiveEnrichmentPreviewResult> {
  const uniqueKeywords = [
    ...new Set(input.keywords.map(normalizeSerperQuery).filter(Boolean)),
  ].slice(0, 500);
  const fields: SelectiveEnrichmentField[] =
    input.fields.length > 0
      ? [...new Set(input.fields)]
      : ["searchVolume", "cpc", "keywordDifficulty"];

  const [unified, enrichedCache, relevanceContext] = await Promise.all([
    assembleUnifiedCachedKeywords(
      {
        projectId: input.projectId,
        seedKeyword: input.seedKeyword,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        seedRows: input.seedRows,
      },
      context,
    ),
    loadSelectiveEnrichedMap({
      organizationId: context.organizationId,
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
    }),
    loadProjectRelevanceContext({
      projectId: input.projectId,
      organizationId: context.organizationId,
    }),
  ]);

  const byKey = new Map(unified.items.map((i) => [i.canonicalKey, i]));
  const items: PreviewKeywordEnrichmentRow[] = [];
  const excludedKeywords: ExcludedEnrichmentKeyword[] = [];

  for (const kw of uniqueKeywords) {
    const key = canonicalEnrichKey(kw);
    const hit = byKey.get(key);
    const enriched = enrichedCache.get(key);
    const relCategory: ProjectRelevanceCategory =
      hit?.projectRelevanceCategory ??
      classifyProjectKeywordRelevance({
        keyword: kw,
        seedKeyword: input.seedKeyword ?? "",
        languageCode: input.languageCode,
        hasCompetitorSource: false,
        context: relevanceContext,
      }).category;

    if (relCategory === "low_relevance" && !input.includeLowRelevance) {
      excludedKeywords.push({
        keyword: kw,
        projectRelevanceCategory: relCategory,
        reason: "low_relevance",
      });
      continue;
    }

    const vol = hit?.searchVolume ?? enriched?.searchVolume ?? null;
    const cpc = hit?.cpc ?? enriched?.cpc ?? null;
    const kd = hit?.keywordDifficulty ?? enriched?.keywordDifficulty ?? null;
    const fieldStatus: Record<SelectiveEnrichmentField, EnrichmentFieldStatus> =
      {
        searchVolume: computeFieldStatus(
          vol,
          enriched,
          Boolean(input.refreshStale),
          false,
        ),
        cpc: computeFieldStatus(
          cpc,
          enriched,
          Boolean(input.refreshStale),
          false,
        ),
        keywordDifficulty: computeFieldStatus(
          kd,
          enriched,
          Boolean(input.refreshStale),
          Boolean(hit?.mangoolsDifficulty?.stale),
        ),
      };
    const needsEnrichment = fields.some(
      (f) => fieldStatus[f] === "missing" || fieldStatus[f] === "stale",
    );
    if (!needsEnrichment) {
      excludedKeywords.push({
        keyword: kw,
        projectRelevanceCategory: relCategory,
        reason: "no_missing_fields",
      });
    }
    items.push({
      keyword: kw,
      projectRelevanceCategory: relCategory,
      searchVolume: vol,
      cpc,
      keywordDifficulty: kd,
      fieldStatus,
      needsEnrichment,
    });
  }

  const actionableRows = items.filter((r) => r.needsEnrichment);
  const [mangoolsRes, seRankingRes, googleAdsKpRes] = await Promise.all([
    assessMangoolsProvider({
      organizationId: context.organizationId,
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      fields,
      eligibleRows: actionableRows,
      deps,
    }),
    assessSeRankingProvider({
      organizationId: context.organizationId,
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      fields,
      eligibleRows: actionableRows,
      deps,
    }),
    assessGoogleAdsKeywordPlannerProvider({
      organizationId: context.organizationId,
      projectId: input.projectId,
      locationCode: input.locationCode,
      languageCode: input.languageCode,
      fields,
      eligibleRows: actionableRows,
      deps,
    }),
  ]);

  const selectedProvider = selectProviderForPreview(
    input.provider ?? "auto",
    fields,
    mangoolsRes.assessment.eligible,
    seRankingRes.assessment.eligible,
    googleAdsKpRes.assessment.eligible,
  );
  const chosen = chooseProviderResult(
    selectedProvider,
    mangoolsRes,
    seRankingRes,
    googleAdsKpRes,
  );
  const eligibleKeywords = chosen.eligibleKeywords;
  const warnings = buildPreviewWarnings(
    selectedProvider,
    chosen.assessment,
    excludedKeywords.filter((e) => e.reason === "low_relevance").length,
  );

  let blockedReason = chosen.assessment.blockedReason;
  if (!blockedReason && eligibleKeywords.length === 0) {
    blockedReason =
      "All selected relevant keywords already have cached data for the requested supported fields.";
  }

  applyPreviewFieldStatuses(
    items,
    fields,
    chosen.assessment.unsupportedFields,
    blockedReason,
  );

  const canExecute =
    !blockedReason &&
    chosen.assessment.eligible &&
    eligibleKeywords.length > 0 &&
    (selectedProvider !== "google_ads_keyword_planner" ||
      chosen.tokenBindings !== null);
  const assessmentChargeSource =
    chosen.assessment.chargeSource === "welcome" ||
    chosen.assessment.chargeSource === "daily"
      ? chosen.assessment.chargeSource
      : null;
  let confirmationToken: string | null = null;
  if (canExecute) {
    confirmationToken =
      selectedProvider === "google_ads_keyword_planner" && chosen.tokenBindings
        ? (
            await issueKeywordPlannerConfirmationToken({
              bounds: chosen.tokenBindings,
            })
          ).token
        : await issueSelectiveConfirmationToken({
            organizationId: context.organizationId,
            projectId: input.projectId,
            accountHash: chosen.assessment.accountHash,
            provider: selectedProvider,
            locationCode: input.locationCode,
            languageCode: input.languageCode,
            device: SELECTIVE_ENRICHMENT_DEFAULT_DEVICE,
            fields,
            keywords: eligibleKeywords,
            maxAuthorizedCost: chosen.assessment.estimatedUnits,
            budgetPool: chosen.assessment.budgetPool,
            estimatedCost: chosen.assessment.estimatedUnits,
            chargeSource: assessmentChargeSource,
          });
  }

  return {
    projectId: input.projectId,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    fields,
    items,
    excludedKeywords,
    providerAssessments: {
      mangools_kd: mangoolsRes.assessment,
      seranking_export: seRankingRes.assessment,
      google_ads_keyword_planner: googleAdsKpRes.assessment,
    },
    selectedProvider,
    eligibleKeywords,
    estimatedCost: chosen.assessment.estimatedUnits,
    budgetPool: chosen.assessment.budgetPool,
    warnings,
    canExecute,
    blockedReason,
    confirmationToken,
    capabilityMatrix: getProviderCapabilityMatrix(),
    creditsConsumed: 0,
  };
}
