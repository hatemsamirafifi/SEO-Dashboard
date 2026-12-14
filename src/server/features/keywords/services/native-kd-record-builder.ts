/**
 * Pure builders mapping normalized SERP rows and crawled page structures
 * into Native KD v2 evaluation inputs and schema-validated retained records.
 */
import { buildNativeKdNormalizedScopeKey } from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import { type NativeKdGovernanceConfig } from "@/server/features/settings/services/KeywordDifficultySettingsService";
import { normalizeOpenPageRankTarget } from "@/server/lib/openpagerank/normalize";
import {
  resolveMixedProviderRetentionPolicy,
  type NativeKdRetainedRecord,
} from "@/server/lib/keyword-difficulty/native-kd-governance";
import { inferNativeKdIntent } from "@/server/lib/keyword-difficulty/native-kd-v2-arabic";
import {
  type evaluateNativeKdV2,
  type NativeKdV2Input,
} from "@/server/lib/keyword-difficulty/native-kd-v2-models";
import { type SafePageStructureResult } from "@/server/lib/keyword-difficulty/stage-a-page-structure";
import { normalizeUrlEvidenceKey } from "@/server/lib/keyword-difficulty/url-normalizer";
import {
  type SerpRow,
  type SerpRowDiagnostics,
} from "./native-kd-serper-parser";

function lookupCrawledForRow(
  row: SerpRow,
  crawled: ReadonlyMap<string, SafePageStructureResult>,
): SafePageStructureResult | undefined {
  const canonicalKey = normalizeUrlEvidenceKey(row.url).canonicalUrl ?? row.url;
  return (
    crawled.get(row.canonicalUrl) ??
    crawled.get(canonicalKey) ??
    crawled.get(row.url)
  );
}

export function buildNativeKdV2InputFromSerp(input: {
  keyword: string;
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  declaredIntent: "informational" | "commercial" | "transactional";
  rows: readonly SerpRow[];
  crawled: ReadonlyMap<string, SafePageStructureResult>;
  serpFeatureProvenance: NativeKdV2Input["serpFeatureProvenance"];
}): NativeKdV2Input {
  return {
    keyword: input.keyword,
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    declaredIntent: input.declaredIntent,
    serpObservedAt: new Date().toISOString(),
    serperDeviceProvenance: "default_unverified_no_device_param",
    serpFeatureProvenance: input.serpFeatureProvenance,
    oprAsOf: null,
    oprDerivedUseAuthorized: false,
    items: input.rows.map((row) => {
      const parsed = lookupCrawledForRow(row, input.crawled);
      return {
        rank: row.rank,
        url: row.url,
        title: row.title,
        inferredResultIntent: inferNativeKdIntent(row.url, row.title),
        pageStructure:
          parsed?.status === "ok"
            ? {
                wordCount: parsed.features.wordCount,
                h1Text: parsed.features.h1Text,
                h1Count: parsed.features.h1Count,
                h2Count: parsed.features.h2Count,
                hasCanonical: parsed.features.hasCanonical,
                hasStructuredData: parsed.features.hasStructuredData,
                internalLinkCount: parsed.features.internalLinkCount,
                externalLinkCount: parsed.features.externalLinkCount,
              }
            : undefined,
      };
    }),
  };
}

export function buildRetainedNativeKdRecord(input: {
  organizationId: string;
  projectId: string;
  keyword: string;
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
  declaredIntent: "informational" | "commercial" | "transactional";
  rows: readonly SerpRow[];
  crawled: ReadonlyMap<string, SafePageStructureResult>;
  evaluated: ReturnType<typeof evaluateNativeKdV2>;
  retentionPolicyId: NativeKdGovernanceConfig["retentionPolicyId"];
  freshnessHours: number;
  serpDiagnostics?: SerpRowDiagnostics;
}): NativeKdRetainedRecord {
  const mix = resolveMixedProviderRetentionPolicy({
    providers: ["serper", "public_html_structure"],
    requestedPolicy: input.retentionPolicyId,
  });
  const now = new Date();
  const ttlMs = mix.persistenceAllowed
    ? Math.min(mix.ttlSeconds, input.freshnessHours * 3600) * 1000
    : 0;

  const competitorBreakdown = input.rows.map((row) => {
    const parsed = lookupCrawledForRow(row, input.crawled);
    const target = normalizeOpenPageRankTarget(row.url);
    const domain =
      target.normalizedHost ??
      target.registeredDomain ??
      normalizeUrlEvidenceKey(row.url).hostname ??
      "invalid_or_unavailable";
    return {
      rank: row.rank,
      domain,
      title: row.title,
      inferredIntent: inferNativeKdIntent(row.url, row.title),
      pageStructureStatus: parsed ? parsed.status : ("missing" as const),
      wordCount: parsed?.features.wordCount ?? null,
      h1Matched:
        parsed?.features.h1QueryAlignment01 !== null &&
        parsed?.features.h1QueryAlignment01 !== undefined
          ? parsed.features.h1QueryAlignment01 >= 0.45
          : null,
      oprScore: null,
      oprScope: "unavailable" as const,
      oprGlobalRank: null,
    };
  });

  const okPageCount = competitorBreakdown.filter(
    (entry) => entry.pageStructureStatus === "ok",
  ).length;
  const diag: string[] = [];
  if (input.evaluated.serpClickOpportunityPressure.status === "unverified") {
    diag.push("SERP features not verified in Serper payload.");
  }
  if (okPageCount < input.rows.length) {
    diag.push(
      `${input.rows.length - okPageCount} URL(s) lacked parsed page structure.`,
    );
  }
  if (input.serpDiagnostics) {
    const d = input.serpDiagnostics;
    if (d.nonOrganicSkipped > 0) {
      diag.push(
        `${d.nonOrganicSkipped} non-organic SERP entr${d.nonOrganicSkipped === 1 ? "y" : "ies"} skipped before scoring.`,
      );
    }
    if (d.invalidUrlSkipped > 0) {
      diag.push(
        `${d.invalidUrlSkipped} invalid or non-http(s) SERP URL(s) skipped before scoring.`,
      );
    }
    if (d.duplicateUrlSkipped > 0) {
      diag.push(
        `${d.duplicateUrlSkipped} duplicate canonical SERP URL(s) deduplicated before scoring.`,
      );
    }
  }

  return {
    schemaVersion: "native_kd_retained_v1",
    keyword: input.keyword,
    normalizedScopeKey: buildNativeKdNormalizedScopeKey(input),
    organizationId: input.organizationId,
    projectId: input.projectId,
    countryCode: input.locationCode === 2818 ? "EG" : "SA",
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    declaredIntent: input.declaredIntent,
    deviceProvenance: "default_unverified_no_device_param",
    modelVersion: "native_serp_competition_v2",
    providerProvenance: "serper_organic_and_public_html",
    authorityMode: "serp_only",
    collectedAt: now.toISOString(),
    providerDatasetReleaseDate: null,
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    retentionPolicyId: mix.effectivePolicy,
    permittedUses: [
      "internal_operator_display",
      "internal_project_comparison",
      "manual_refresh_reuse",
    ],
    externalAiTransmissionEligible: false,
    validationStatus: "validation_pending_human_review",
    isValidatedKd: false,
    experimentalScore: input.evaluated.serpV2.experimentalScore,
    abstained: input.evaluated.serpV2.abstained,
    abstentionReason: input.evaluated.serpV2.abstentionReason,
    evidenceConfidence01: input.evaluated.serpV2.evidenceConfidence01,
    evidenceCompleteness01: input.evaluated.serpV2.evidenceCompleteness01,
    confidenceExplanation: input.evaluated.serpV2.confidenceExplanation,
    rankWeightedSerpCoverage01:
      input.evaluated.serpV2.rankWeightedSerpCoverage01,
    rankWeightedPageCoverage01:
      input.evaluated.serpV2.rankWeightedPageCoverage01,
    organicResultCount: input.rows.length,
    pageStructureParsedCount: okPageCount,
    serpClickOpportunityPressure: {
      status: input.evaluated.serpClickOpportunityPressure.status,
      score0To100: input.evaluated.serpClickOpportunityPressure.score0To100,
      featureStates: input.evaluated.serpClickOpportunityPressure.featureStates,
    },
    contributions: input.evaluated.serpV2.contributions,
    competitorBreakdown,
    missingEvidenceDiagnostics: diag,
    rawHtmlArchived: false,
    rawProviderPayloadArchived: false,
    revokedAt: null,
    engineCState: {
      status: "inactive_blocked",
      activationAllowed: false,
      numericKd: null,
    },
  };
}
