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
import { createHash } from "node:crypto";
import { z } from "zod";
import { SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO } from "@/server/lib/keyword-difficulty/independent-kd-contracts";
import { normalizeUrlEvidenceKey } from "@/server/lib/keyword-difficulty/url-normalizer";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import type { BillingReconciliationStorage } from "./billing-reconciliation-schemas";
import {
  evaluateSeRankingInternalCachePolicy,
  type SeRankingInternalCachePolicyContext,
} from "./internal-cache-licensing";
import {
  COMBINED_URL_CREDITS,
  evaluateStoredSyntheticUrlEntry,
  syntheticUrlAuthorityCacheEntrySchema,
  unavailableLookupEntry,
  type AuthorityScopeKind,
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

const CACHE_CAS_ATTEMPTS = 6;

export type SyntheticUrlAuthorityWriteItem = {
  requestedUrl: string;
  permittedProjectIds: readonly string[];
  metrics: {
    seranking_inlink_rank: number | null;
    seranking_domain_inlink_rank: number | null;
    seranking_refdomains_url: number | null;
  };
  /**
   * Explicit authority scope declaration; when omitted, specific pages default
   * to `exact_specific_page_url` and root URLs to `uncertain_or_mismatched_scope`.
   */
  authorityScopeKind?: AuthorityScopeKind;
  /** Required (with the homepage attestation) for a root URL to be page-level. */
  endpointSupportsHomepagePageScope?: boolean;
  fetchedAt?: Date;
};

/**
 * Resolve the stored authority scope for a write item. `exact_verified_homepage_url`
 * is honored ONLY for root URLs with an explicit caller attestation AND
 * `endpointSupportsHomepagePageScope: true`; every other root-URL case stays
 * `uncertain_or_mismatched_scope`.
 */
export function resolveWriteAuthorityScopeKind(
  item: SyntheticUrlAuthorityWriteItem,
  urlKind: "specific_page_url" | "root_url",
): AuthorityScopeKind {
  const declared = item.authorityScopeKind;
  if (urlKind === "root_url") {
    if (
      declared === "domain_level_only" ||
      declared === "uncertain_or_mismatched_scope"
    ) {
      return declared;
    }
    return declared === "exact_verified_homepage_url" &&
      item.endpointSupportsHomepagePageScope === true
      ? "exact_verified_homepage_url"
      : "uncertain_or_mismatched_scope";
  }
  if (declared === undefined || declared === "exact_specific_page_url") {
    return "exact_specific_page_url";
  }
  if (
    declared === "domain_level_only" ||
    declared === "uncertain_or_mismatched_scope"
  ) {
    return declared;
  }
  // A homepage attestation on a non-root URL is a scope mismatch.
  return "uncertain_or_mismatched_scope";
}

export function syntheticUrlAuthorityCacheKey(
  organizationId: string,
  billingAccountKey: string,
  canonicalUrl: string,
): string {
  const urlDigest = createHash("sha256")
    .update(canonicalUrl, "utf8")
    .digest("hex");
  return `seranking:synthetic-url-authority:v1:org=${organizationId}:acct=${billingAccountKey}:url=${urlDigest}`;
}

export async function writeSyntheticUrlAuthorityCacheEntries(input: {
  storage: BillingReconciliationStorage;
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  policy: SeRankingInternalCachePolicyContext;
  entries: readonly SyntheticUrlAuthorityWriteItem[];
  now?: Date;
}): Promise<{
  allowed: boolean;
  reason: string | null;
  writtenCount: number;
  deduplicatedCount: number;
  skippedInvalidUrls: number;
  writtenKeys: string[];
}> {
  const organizationId = z.string().min(1).parse(input.organizationId);
  const now = input.now ?? input.policy.now ?? new Date();
  const decision = evaluateSeRankingInternalCachePolicy({
    ...input.policy,
    now,
  });
  if (!decision.allowed) {
    return {
      allowed: false,
      reason: decision.reason,
      writtenCount: 0,
      deduplicatedCount: 0,
      skippedInvalidUrls: 0,
      writtenKeys: [],
    };
  }
  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: input.billingAccountKey,
    accountKey: input.accountKey,
  });

  let skippedInvalidUrls = 0;
  let deduplicatedCount = 0;
  const dedupedByCanonical = new Map<
    string,
    {
      item: SyntheticUrlAuthorityWriteItem;
      urlKind: "specific_page_url" | "root_url";
    }
  >();
  for (const item of input.entries) {
    const norm = normalizeUrlEvidenceKey(item.requestedUrl);
    if (
      !norm.valid ||
      !norm.canonicalUrl ||
      norm.urlKind === "missing_or_invalid"
    ) {
      skippedInvalidUrls += 1;
      continue;
    }
    if (dedupedByCanonical.has(norm.canonicalUrl)) {
      deduplicatedCount += 1;
      continue;
    }
    dedupedByCanonical.set(norm.canonicalUrl, { item, urlKind: norm.urlKind });
  }

  const subExpRaw = input.policy.subscriptionExpiresAtUtc ?? null;
  const subExpMs = subExpRaw ? Date.parse(subExpRaw) : Number.POSITIVE_INFINITY;
  const writtenKeys: string[] = [];

  for (const [canonicalUrl, { item, urlKind }] of dedupedByCanonical) {
    const fetchedMs = (item.fetchedAt ?? now).getTime();
    const clampedExpiryMs = Math.min(
      fetchedMs + decision.ttlSeconds * 1000,
      subExpMs,
    );
    const entry = syntheticUrlAuthorityCacheEntrySchema.parse({
      version: 1,
      syntheticOnly: true,
      organizationId,
      billingAccountKey: identity.billingAccountKey,
      permittedProjectIds: [
        ...new Set(
          item.permittedProjectIds.map((p) => p.trim()).filter(Boolean),
        ),
      ],
      requestedUrl: item.requestedUrl.trim(),
      canonicalUrl,
      urlKind,
      authorityScopeKind: resolveWriteAuthorityScopeKind(item, urlKind),
      metrics: item.metrics,
      notEquivalentTo: [...SERANKING_URL_AUTHORITY_NOT_EQUIVALENT_TO],
      retentionTier: decision.retentionTier,
      ttlSeconds: decision.ttlSeconds,
      localFetchedAtUtc: new Date(fetchedMs).toISOString(),
      expiresAtUtc: new Date(clampedExpiryMs).toISOString(),
      subscriptionExpiresAtUtc: subExpRaw,
      authorityBasis: decision.authorityBasis,
      writtenConfirmationReceived: decision.writtenConfirmationReceived,
    });
    const cacheKey = syntheticUrlAuthorityCacheKey(
      organizationId,
      identity.billingAccountKey,
      canonicalUrl,
    );
    const ttlRemainingSec = Math.max(
      1,
      Math.ceil((clampedExpiryMs - now.getTime()) / 1000),
    );
    let stored = false;
    for (let attempt = 0; attempt < CACHE_CAS_ATTEMPTS; attempt++) {
      const existing = await input.storage.getCachedWithEtag(cacheKey);
      stored = await input.storage.putCachedIfMatch(
        cacheKey,
        entry,
        ttlRemainingSec,
        existing.data === null && existing.etag === null ? null : existing.etag,
      );
      if (stored) break;
    }
    if (!stored) {
      throw new Error(
        `Synthetic URL cache CAS write contention for ${cacheKey}`,
      );
    }
    writtenKeys.push(cacheKey);
  }

  return {
    allowed: true,
    reason: null,
    writtenCount: writtenKeys.length,
    deduplicatedCount,
    skippedInvalidUrls,
    writtenKeys,
  };
}

/**
 * Single (projectId, canonicalUrl) cache lookup with fail-closed entry
 * evaluation. Exported so the Phase 5A batch planner reuses the exact same
 * lookup semantics.
 */
export async function lookupSyntheticUrlAuthorityEntry(params: {
  storage: BillingReconciliationStorage;
  organizationId: string;
  billingAccountKey: string;
  projectId: string;
  canonicalUrl: string;
  nowMs: number;
}): Promise<SyntheticUrlLookupEntryResult> {
  const key = syntheticUrlAuthorityCacheKey(
    params.organizationId,
    params.billingAccountKey,
    params.canonicalUrl,
  );
  const raw = await params.storage.getCachedWithEtag(key);
  if (raw.data === null) {
    return unavailableLookupEntry(
      params.canonicalUrl,
      params.projectId,
      "miss",
    );
  }
  return evaluateStoredSyntheticUrlEntry({
    raw: raw.data,
    organizationId: params.organizationId,
    billingAccountKey: params.billingAccountKey,
    canonicalUrl: params.canonicalUrl,
    projectId: params.projectId,
    nowMs: params.nowMs,
  });
}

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
