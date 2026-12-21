/**
 * Phase 5A Task 2 — Endpoint-specific synthetic URL authority batch planner.
 *
 * Pure OFFLINE planner over the synthetic URL authority cache: zero HTTP
 * requests, zero credits consumed. Canonicalizes every SERP position with
 * `canonicalizeSerpPilotUrl` (never merges distinct resources), classifies
 * each unique canonical URL against the cache and root-URL scope rules, and
 * produces endpoint-specific deduplicated <=100-target batches, exact credit
 * estimates (authority 10 / refdomains 2 / combined 12), unique-URL and
 * position-weighted coverage, and kept-separate reporting for domain-level,
 * uncertain-scope, and unauthorized-project observations (never counted as
 * page-level hits). Execution eligibility = licensing gate AND durable
 * billing reconciliation gate; `assertAuthorityBatchPlanExecutable` fails
 * closed so offline previews work under an active protective block while any
 * execution attempt stays blocked.
 */
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import {
  buildUrlRegistry,
  chunkTargets,
  classifyAuthorityBatchPositionScope,
  classifyUrl,
  normalizeScopes,
  pct,
  positionClassification,
  resolvePairLookups,
  type PoolBucket,
} from "./authority-batch-planner-helpers";
import type {
  AuthorityBatchPlan,
  AuthorityBatchPlanScopeRow,
  AuthorityBatchPositionWeightedCoverage,
  AuthorityBatchSeparateObservations,
  AuthorityBatchUniqueUrlCoverage,
  PlanSyntheticUrlAuthorityBatchesInput,
} from "./authority-batch-planner-types";
import { getSeRankingBillingReconciliationGate } from "./billing-reconciliation";
import {
  SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET,
  SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET,
  SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET,
} from "./credits-pricing";
import { SeRankingCreditExhaustedError } from "./errors";
import { evaluateSeRankingInternalCachePolicy } from "./internal-cache-licensing";

export { classifyAuthorityBatchPositionScope };

export async function planSyntheticUrlAuthorityBatches(
  input: PlanSyntheticUrlAuthorityBatchesInput,
): Promise<AuthorityBatchPlan> {
  const now = input.now ?? input.policy.now ?? new Date();
  const decision = evaluateSeRankingInternalCachePolicy({
    ...input.policy,
    now,
  });
  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: input.billingAccountKey,
    accountKey: input.accountKey,
  });

  const normalizedScopes = normalizeScopes(input.scopes);
  const registry = buildUrlRegistry(normalizedScopes);
  await resolvePairLookups({
    storage: input.storage,
    organizationId: input.organizationId,
    billingAccountKey: identity.billingAccountKey,
    nowMs: now.getTime(),
    registry,
  });

  const authorityTargets = new Set<string>();
  const refdomainsTargets = new Set<string>();
  const poolCounts: Record<PoolBucket, number> = {
    complete: 0,
    authorityOnly: 0,
    refdomainsOnly: 0,
    mixedPartial: 0,
    expired: 0,
    invalid: 0,
    miss: 0,
  };
  const separate: AuthorityBatchSeparateObservations = {
    domainLevelUniqueUrlCount: 0,
    uncertainScopeUniqueUrlCount: 0,
    unauthorizedProjectUniqueUrlCount: 0,
  };
  for (const entry of registry.values()) {
    const classification = classifyUrl(entry);
    if (classification.kind !== "pool") {
      if (classification.kind === "separate_domain")
        separate.domainLevelUniqueUrlCount += 1;
      else if (classification.kind === "separate_uncertain")
        separate.uncertainScopeUniqueUrlCount += 1;
      else separate.unauthorizedProjectUniqueUrlCount += 1;
      continue;
    }
    poolCounts[classification.bucket] += 1;
    const missing = classification.representative.missingMetrics;
    if (
      missing.includes("seranking_inlink_rank") ||
      missing.includes("seranking_domain_inlink_rank")
    ) {
      authorityTargets.add(entry.canonicalUrl);
    }
    if (missing.includes("seranking_refdomains_url")) {
      refdomainsTargets.add(entry.canonicalUrl);
    }
  }

  const totalRawPositions = normalizedScopes.reduce(
    (sum, scope) => sum + scope.rows.length,
    0,
  );
  const invalidUrlPositions = normalizedScopes.reduce(
    (sum, scope) =>
      sum + scope.rows.filter((row) => row.positionScope === "invalid").length,
    0,
  );
  const distinctCanonicalUrls = registry.size;
  const validUrlPositions = totalRawPositions - invalidUrlPositions;
  const positionCounts = {
    complete: 0,
    partial: 0,
    missing: 0,
    domain: 0,
    uncertain: 0,
    unauthorized: 0,
  };
  const scopeRows: AuthorityBatchPlanScopeRow[] = normalizedScopes.map(
    (scope) => ({
      keyword: scope.keyword,
      projectId: scope.projectId,
      positions: scope.rows.map((row) => {
        const classification = positionClassification(
          row,
          scope.projectId,
          registry,
        );
        if (classification === "complete_hit") positionCounts.complete += 1;
        else if (classification === "partial_hit") positionCounts.partial += 1;
        else if (classification === "missing") positionCounts.missing += 1;
        else if (classification === "domain_level") positionCounts.domain += 1;
        else if (classification === "uncertain_scope")
          positionCounts.uncertain += 1;
        else if (classification === "unauthorized_project")
          positionCounts.unauthorized += 1;
        return {
          position: row.position,
          canonicalUrl: row.canonicalUrl,
          classification,
        };
      }),
    }),
  );

  // Every pool bucket is a page-level fetch/covered candidate, so their sum is
  // the total eligible unique URL pool (kept-separate URLs are excluded).
  const totalEligibleUniqueUrls = Object.values(poolCounts).reduce(
    (sum, count) => sum + count,
    0,
  );
  const totalEligiblePositions =
    positionCounts.complete +
    positionCounts.partial +
    positionCounts.missing +
    positionCounts.unauthorized;
  const partialUniqueUrlCount =
    poolCounts.authorityOnly +
    poolCounts.refdomainsOnly +
    poolCounts.mixedPartial;

  const uniqueUrlCoverage: AuthorityBatchUniqueUrlCoverage = {
    totalEligibleUniqueUrls,
    completeHitCount: poolCounts.complete,
    authorityOnlyHitCount: poolCounts.authorityOnly,
    refdomainsOnlyHitCount: poolCounts.refdomainsOnly,
    mixedPartialHitCount: poolCounts.mixedPartial,
    partialHitCount: partialUniqueUrlCount,
    expiredCount: poolCounts.expired,
    invalidCount: poolCounts.invalid,
    missCount: poolCounts.miss,
    unauthorizedProjectUniqueUrlCount:
      separate.unauthorizedProjectUniqueUrlCount,
    completePct: pct(poolCounts.complete, totalEligibleUniqueUrls),
    partialPct: pct(partialUniqueUrlCount, totalEligibleUniqueUrls),
    anyCoveragePct: pct(
      poolCounts.complete + partialUniqueUrlCount,
      totalEligibleUniqueUrls,
    ),
  };
  const positionWeightedCoverage: AuthorityBatchPositionWeightedCoverage = {
    totalRawPositions,
    totalEligiblePositions,
    repeatedPositions: Math.max(0, validUrlPositions - distinctCanonicalUrls),
    completeHitPositions: positionCounts.complete,
    partialHitPositions: positionCounts.partial,
    missingPositions: positionCounts.missing,
    domainLevelPositions: positionCounts.domain,
    uncertainScopePositions: positionCounts.uncertain,
    unauthorizedProjectPositions: positionCounts.unauthorized,
    invalidUrlPositions,
    completePct: pct(positionCounts.complete, totalEligiblePositions),
    partialPct: pct(positionCounts.partial, totalEligiblePositions),
    anyCoveragePct: pct(
      positionCounts.complete + positionCounts.partial,
      totalEligiblePositions,
    ),
  };

  const sortedAuthorityTargets = [...authorityTargets].toSorted();
  const sortedRefdomainsTargets = [...refdomainsTargets].toSorted();
  const authorityBatches = chunkTargets(sortedAuthorityTargets);
  const refdomainsBatches = chunkTargets(sortedRefdomainsTargets);
  const plannedAuthorityRequests = sortedAuthorityTargets.length;
  const plannedRefdomainsRequests = sortedRefdomainsTargets.length;
  const plannedAuthorityHttpBatches = authorityBatches.length;
  const plannedRefdomainsHttpBatches = refdomainsBatches.length;
  const estimatedCredits =
    plannedAuthorityRequests *
      SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET +
    plannedRefdomainsRequests *
      SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET;
  const baselineCreditsWithoutCache =
    totalEligibleUniqueUrls *
    SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET;
  const avoidedCredits = baselineCreditsWithoutCache - estimatedCredits;
  const savingsPercent =
    baselineCreditsWithoutCache > 0
      ? pct(avoidedCredits, baselineCreditsWithoutCache)
      : 0;

  const gate = await getSeRankingBillingReconciliationGate(
    input.organizationId,
    identity.billingAccountKey,
    input.billingStorage ?? input.storage,
    { now },
  );
  const executionAllowed = decision.allowed && gate.allowed;

  return {
    organizationId: input.organizationId,
    billingAccountKey: identity.billingAccountKey,
    plannedAtUtc: now.toISOString(),
    scopeCount: input.scopes.length,
    creditsConsumed: 0,
    upstreamHttpRequests: 0,
    licensing: {
      allowed: decision.allowed,
      reason: decision.reason,
      authorityBasis: decision.authorityBasis,
      policySource: decision.policySource,
    },
    billingProtection: {
      checked: true,
      allowed: gate.allowed,
      protectiveBlockActive: !gate.allowed,
      reason: gate.reason,
      committedLocalSpend: gate.committedLocalSpend,
    },
    executionAllowed,
    authorityTargets: sortedAuthorityTargets,
    refdomainsTargets: sortedRefdomainsTargets,
    authorityBatches,
    refdomainsBatches,
    plannedAuthorityRequests,
    plannedRefdomainsRequests,
    plannedAuthorityHttpBatches,
    plannedRefdomainsHttpBatches,
    estimatedCredits,
    baselineCreditsWithoutCache,
    avoidedCredits,
    savingsPercent,
    uniqueUrlCoverage,
    positionWeightedCoverage,
    separateObservations: separate,
    scopeRows,
  };
}

/**
 * Fail-closed execution gate: throws `SeRankingCreditExhaustedError` whenever
 * execution is not allowed (protective block active, licensing gate denied,
 * or the combined `executionAllowed` flag is false).
 */
export function assertAuthorityBatchPlanExecutable(
  plan: AuthorityBatchPlan,
): void {
  if (
    plan.billingProtection.protectiveBlockActive ||
    !plan.billingProtection.allowed
  ) {
    throw new SeRankingCreditExhaustedError(
      plan.billingProtection.reason ??
        "SE Ranking billing reconciliation protective block is active; authority batch execution refused.",
    );
  }
  if (!plan.licensing.allowed) {
    throw new SeRankingCreditExhaustedError(
      `SE Ranking authority batch plan licensing gate blocked: ${plan.licensing.reason ?? "unknown_reason"}.`,
    );
  }
  if (!plan.executionAllowed) {
    throw new SeRankingCreditExhaustedError(
      "SE Ranking authority batch plan execution is blocked fail-closed.",
    );
  }
}
