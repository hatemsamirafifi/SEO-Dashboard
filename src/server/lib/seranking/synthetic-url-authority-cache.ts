/**
 * Phase 5A — Synthetic URL Authority Cache Evaluator.
 *
 * Strictly synthetic, zero-HTTP, zero-credit verification harness over explicit
 * CAS storage (`BillingReconciliationStorage` seam — never touches active R2
 * in production or test). Root URL handling: a root URL is only stored as
 * `exact_verified_homepage_url` page-level evidence when the caller explicitly
 * attests `authorityScopeKind: "exact_verified_homepage_url"` AND
 * `endpointSupportsHomepagePageScope: true`; otherwise it is stored as
 * `uncertain_or_mismatched_scope` so root URLs are never silently dropped and
 * domain-level/uncertain observations are never merged into page-level evidence.
 */
import { z } from "zod";
import { normalizeUrlEvidenceKey } from "@/server/lib/keyword-difficulty/url-normalizer";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import type { BillingReconciliationStorage } from "./billing-reconciliation-schemas";
import {
  evaluateSeRankingInternalCachePolicy,
  type SeRankingInternalCachePolicyContext,
} from "./internal-cache-licensing";
import {
  lookupSyntheticUrlAuthorityEntry,
  resolveWriteAuthorityScopeKind,
  syntheticUrlAuthorityCacheKey,
  writeSyntheticUrlAuthorityCacheEntries,
  type SyntheticUrlAuthorityWriteItem,
} from "./synthetic-url-authority-cache-ops";
import {
  COMBINED_URL_CREDITS,
  type SyntheticUrlLookupEntryResult,
} from "./synthetic-url-authority-cache-schema";

export {
  authorityScopeKindSchema,
  evaluateStoredSyntheticUrlEntry,
  nonPageLevelLookupEntry,
  syntheticUrlAuthorityCacheEntrySchema,
  unavailableLookupEntry,
  type AuthorityScopeKind,
  type SyntheticUrlAuthorityCacheEntry,
  type SyntheticUrlLookupEntryResult,
  type SyntheticUrlLookupStatus,
  type SyntheticUrlMetricKey,
} from "./synthetic-url-authority-cache-schema";

export {
  lookupSyntheticUrlAuthorityEntry,
  resolveWriteAuthorityScopeKind,
  syntheticUrlAuthorityCacheKey,
  writeSyntheticUrlAuthorityCacheEntries,
  type SyntheticUrlAuthorityWriteItem,
};

export async function lookupSyntheticUrlAuthorityForKeywordScopes(input: {
  storage: BillingReconciliationStorage;
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  policy: SeRankingInternalCachePolicyContext;
  keywordScopes: readonly {
    keyword: string;
    projectId: string;
    urls: readonly string[];
  }[];
  now?: Date;
}): Promise<{
  allowed: boolean;
  reason: string | null;
  creditsConsumed: 0;
  upstreamHttpRequests: 0;
  totalRequestedPositions: number;
  uniqueValidUrls: number;
  deduplicatedPositionsAvoided: number;
  completeHits: number;
  partialHits: number;
  misses: number;
  expiredRejectedCount: number;
  unauthorizedProjectRejectedCount: number;
  domainLevelOnlyRejectedCount: number;
  uncertainScopeRejectedCount: number;
  avoidedCreditsEstimate: number;
  incrementalCreditsNeededForMissing: number;
  resultsByScope: Array<{
    keyword: string;
    projectId: string;
    entries: SyntheticUrlLookupEntryResult[];
  }>;
}> {
  const organizationId = z.string().min(1).parse(input.organizationId);
  const now = input.now ?? input.policy.now ?? new Date();
  const decision = evaluateSeRankingInternalCachePolicy({
    ...input.policy,
    now,
  });

  let totalRequestedPositions = 0;
  const uniqueRequested = new Set<string>();
  const normalizedScopes = input.keywordScopes.map((scope) => {
    const validUrls: string[] = [];
    for (const rawUrl of scope.urls) {
      totalRequestedPositions += 1;
      const norm = normalizeUrlEvidenceKey(rawUrl);
      if (norm.valid && norm.canonicalUrl) {
        uniqueRequested.add(norm.canonicalUrl);
        validUrls.push(norm.canonicalUrl);
      }
    }
    return {
      keyword: scope.keyword,
      projectId: scope.projectId,
      canonicalUrls: validUrls,
    };
  });

  if (!decision.allowed) {
    return {
      allowed: false,
      reason: decision.reason,
      creditsConsumed: 0,
      upstreamHttpRequests: 0,
      totalRequestedPositions,
      uniqueValidUrls: uniqueRequested.size,
      deduplicatedPositionsAvoided: Math.max(
        0,
        totalRequestedPositions - uniqueRequested.size,
      ),
      completeHits: 0,
      partialHits: 0,
      misses: uniqueRequested.size,
      expiredRejectedCount: 0,
      unauthorizedProjectRejectedCount: 0,
      domainLevelOnlyRejectedCount: 0,
      uncertainScopeRejectedCount: 0,
      avoidedCreditsEstimate: 0,
      incrementalCreditsNeededForMissing:
        uniqueRequested.size * COMBINED_URL_CREDITS,
      resultsByScope: [],
    };
  }

  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: input.billingAccountKey,
    accountKey: input.accountKey,
  });

  const cachedByLookupKey = new Map<string, SyntheticUrlLookupEntryResult>();
  const counts = {
    complete: 0,
    partial: 0,
    miss: 0,
    expired: 0,
    unauthorized: 0,
    domain: 0,
    uncertain: 0,
  };
  let avoidedCreditsEstimate = 0;
  let incrementalCreditsNeededForMissing = 0;

  const resultsByScope: Array<{
    keyword: string;
    projectId: string;
    entries: SyntheticUrlLookupEntryResult[];
  }> = [];
  for (const scope of normalizedScopes) {
    const entries: SyntheticUrlLookupEntryResult[] = [];
    for (const canonicalUrl of scope.canonicalUrls) {
      const lookupMemoKey = `${scope.projectId}|${canonicalUrl}`;
      let res = cachedByLookupKey.get(lookupMemoKey);
      if (!res) {
        res = await lookupSyntheticUrlAuthorityEntry({
          storage: input.storage,
          organizationId,
          billingAccountKey: identity.billingAccountKey,
          projectId: scope.projectId,
          canonicalUrl,
          nowMs: now.getTime(),
        });
        if (res.status === "complete_hit") counts.complete += 1;
        else if (
          res.status === "authority_only_hit" ||
          res.status === "refdomains_only_hit" ||
          res.status === "partial_hit"
        )
          counts.partial += 1;
        else if (res.status === "expired") counts.expired += 1;
        else if (res.status === "unauthorized_project")
          counts.unauthorized += 1;
        else if (res.status === "domain_level_only") counts.domain += 1;
        else if (res.status === "uncertain_scope") counts.uncertain += 1;
        else counts.miss += 1;
        avoidedCreditsEstimate += res.avoidedCredits;
        incrementalCreditsNeededForMissing += res.incrementalCreditsNeeded;
        cachedByLookupKey.set(lookupMemoKey, res);
      }
      entries.push(res);
    }
    resultsByScope.push({
      keyword: scope.keyword,
      projectId: scope.projectId,
      entries,
    });
  }

  return {
    allowed: true,
    reason: null,
    creditsConsumed: 0,
    upstreamHttpRequests: 0,
    totalRequestedPositions,
    uniqueValidUrls: uniqueRequested.size,
    deduplicatedPositionsAvoided: Math.max(
      0,
      totalRequestedPositions - uniqueRequested.size,
    ),
    completeHits: counts.complete,
    partialHits: counts.partial,
    misses: counts.miss,
    expiredRejectedCount: counts.expired,
    unauthorizedProjectRejectedCount: counts.unauthorized,
    domainLevelOnlyRejectedCount: counts.domain,
    uncertainScopeRejectedCount: counts.uncertain,
    avoidedCreditsEstimate,
    incrementalCreditsNeededForMissing,
    resultsByScope,
  };
}
