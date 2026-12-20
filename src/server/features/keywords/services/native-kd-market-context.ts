import { buildNativeKdNormalizedScopeKey } from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import type { NativeKdGovernanceConfig } from "@/server/features/settings/services/KeywordDifficultySettingsService";
import type { resolveEffectiveSerpProviderConfig } from "@/server/features/settings/services/SerpProviderSettingsService";
import type { NativeKdRetainedRecord } from "@/server/lib/keyword-difficulty/native-kd-governance";
import {
  buildCanonicalMarketKdEvidenceIdentity,
  resolveMarketKdProviderSharingGate,
} from "@/server/lib/keyword-difficulty/market-level-cache-policy";
import {
  inferNativeKdIntent,
  normalizeNativeKdText,
} from "@/server/lib/keyword-difficulty/native-kd-v2-arabic";
import { NATIVE_KD_LICENSING_DECISION } from "@/server/lib/keyword-difficulty/native-kd-v2-models";
import { buildSerperAccountHash } from "@/server/lib/serper/credits";

export const MARKET_KD_SERVICE_PROVIDERS = [
  "serper",
  "public_html_structure",
] as const;

export type NativeKdRequestItemInput = {
  keyword: string;
  declaredIntent?: "informational" | "commercial" | "transactional";
};

export type NativeKdBatchScope = {
  organizationId: string;
  projectId: string;
  locationCode: 2818 | 2682;
  languageCode: "ar" | "en";
};

export type NativeKdKeywordOutcome = {
  keyword: string;
  normalizedScopeKey: string;
  status:
    | "calculated_live"
    | "reused_retained"
    | "abstained"
    | "failed"
    | "cancelled"
    | "blocked";
  persisted: boolean;
  persistenceReason: string;
  record: NativeKdRetainedRecord | null;
  errorMessage: string | null;
};

export function dedupeItems(
  items: readonly NativeKdRequestItemInput[],
): NativeKdRequestItemInput[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = normalizeNativeKdText(item.keyword);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function inferDefaultIntent(
  keyword: string,
): "informational" | "commercial" | "transactional" {
  const inferred = inferNativeKdIntent(null, keyword);
  return inferred === "informational" ||
    inferred === "commercial" ||
    inferred === "transactional"
    ? inferred
    : "commercial";
}

export function scopeKeyFor(
  input: Pick<NativeKdBatchScope, "locationCode" | "languageCode">,
  keyword: string,
): string {
  return buildNativeKdNormalizedScopeKey({
    locationCode: input.locationCode,
    languageCode: input.languageCode,
    keyword,
  });
}

export function buildKeywordOutcome(
  input: Pick<NativeKdBatchScope, "locationCode" | "languageCode">,
  keyword: string,
  fields: Omit<NativeKdKeywordOutcome, "keyword" | "normalizedScopeKey">,
): NativeKdKeywordOutcome {
  return {
    keyword,
    normalizedScopeKey: scopeKeyFor(input, keyword),
    ...fields,
  };
}

/**
 * Resolve the governed market evidence context for one batch: credential
 * source/account hash, provider-sharing gate (strictest provider wins,
 * project credentials cap at `project_scoped`), and the canonical evidence
 * identity builder used for cache reads, single-flight dedup, and v2 writes.
 */
export function resolveMarketEvidenceContext(
  input: Pick<
    NativeKdBatchScope,
    "organizationId" | "projectId" | "locationCode" | "languageCode"
  >,
  cfg: NativeKdGovernanceConfig,
  serperCfg: Awaited<ReturnType<typeof resolveEffectiveSerpProviderConfig>>,
) {
  const credentialSource =
    serperCfg.source === "project"
      ? ("project" as const)
      : ("organization" as const);
  const credentialAccountHash = serperCfg.apiKey
    ? buildSerperAccountHash(serperCfg.apiKey)
    : "unconfigured";
  const sharingGate = resolveMarketKdProviderSharingGate({
    providers: MARKET_KD_SERVICE_PROVIDERS,
    credentialSource,
  });
  const oprEnhanced =
    cfg.mode === "experimental_opr_enhanced" &&
    NATIVE_KD_LICENSING_DECISION.openPageRank.oprDerivedScoringAllowed;
  const countryCode = input.locationCode === 2818 ? "EG" : "SA";
  const buildEvidenceIdentity = (keyword: string) =>
    buildCanonicalMarketKdEvidenceIdentity({
      keyword,
      countryCode,
      languageCode: input.languageCode,
      modelVersion: "native_serp_competition_v2",
      providerCompatibilityId: oprEnhanced
        ? "serper_opr_html_v1"
        : "serper_html_v1",
      freshnessPolicyId: cfg.retentionPolicyId,
    });
  const authorization = {
    organizationId: input.organizationId,
    projectId: input.projectId,
    credentialAccountHash,
  };
  return {
    credentialSource,
    providers: MARKET_KD_SERVICE_PROVIDERS,
    sharingGate,
    authorization,
    cacheRequest: {
      authorization,
      providers: MARKET_KD_SERVICE_PROVIDERS,
      storageScope: sharingGate.effectiveScope,
      credentialSource,
    },
    buildEvidenceIdentity,
  };
}

export function projectOutcomeForRequestingProject(
  outcome: NativeKdKeywordOutcome,
  input: Pick<NativeKdBatchScope, "organizationId" | "projectId">,
): NativeKdKeywordOutcome {
  const record = outcome.record;
  if (
    !record ||
    record.organizationId !== input.organizationId ||
    record.projectId === input.projectId
  ) {
    return outcome;
  }
  return { ...outcome, record: { ...record, projectId: input.projectId } };
}
