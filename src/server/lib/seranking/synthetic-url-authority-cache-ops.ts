/**
 * Write and single-entry lookup operations for the synthetic URL authority
 * cache (`synthetic-url-authority-cache.ts`).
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
  evaluateStoredSyntheticUrlEntry,
  syntheticUrlAuthorityCacheEntrySchema,
  unavailableLookupEntry,
  type AuthorityScopeKind,
  type SyntheticUrlLookupEntryResult,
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
