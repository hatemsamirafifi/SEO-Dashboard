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
import { canonicalizeSerpPilotUrl } from "@/server/lib/keyword-difficulty/independent-authority-pilot";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import { getSeRankingBillingReconciliationGate } from "./billing-reconciliation";
import {
  SERANKING_BACKLINKS_AUTHORITY_CREDITS_PER_TARGET,
  SERANKING_BACKLINKS_BATCH_MAX_TARGETS,
  SERANKING_BACKLINKS_REFDOMAINS_COUNT_CREDITS_PER_TARGET,
  SERANKING_INDEPENDENT_URL_COMBINED_CREDITS_PER_TARGET,
} from "./credits-pricing";
import { SeRankingCreditExhaustedError } from "./errors";
import { evaluateSeRankingInternalCachePolicy } from "./internal-cache-licensing";
import { lookupSyntheticUrlAuthorityEntry } from "./synthetic-url-authority-cache";
import type {
  SyntheticUrlLookupEntryResult,
  SyntheticUrlLookupStatus,
} from "./synthetic-url-authority-cache";
import type {
  AuthorityBatchPlan,
  AuthorityBatchPlanScopeRow,
  AuthorityBatchPosition,
  AuthorityBatchPositionWeightedCoverage,
  AuthorityBatchScope,
  AuthorityBatchSeparateObservations,
  AuthorityBatchUniqueUrlCoverage,
  PlanSyntheticUrlAuthorityBatchesInput,
} from "./authority-batch-planner-types";

type PositionScope = "page" | "domain" | "uncertain" | "invalid";
type NormalizedPosition = {
  position: number;
  canonicalUrl: string | null;
  positionScope: PositionScope;
};
type NormalizedScope = {
  keyword: string;
  projectId: string;
  rows: NormalizedPosition[];
};
type UrlRegistryEntry = {
  canonicalUrl: string;
  hasPage: boolean;
  hasDomain: boolean;
  hasUncertain: boolean;
  requestingProjects: Set<string>;
  pairResults: Map<string, SyntheticUrlLookupEntryResult>;
};
type PoolBucket =
  | "complete"
  | "authorityOnly"
  | "refdomainsOnly"
  | "mixedPartial"
  | "expired"
  | "invalid"
  | "miss";
type UrlFinalClassification =
  | {
      kind: "pool";
      bucket: PoolBucket;
      representative: SyntheticUrlLookupEntryResult;
    }
  | { kind: "unauthorized" }
  | { kind: "separate_domain" }
  | { kind: "separate_uncertain" };

/** Status precedence when one URL has multiple (project, URL) pair results. */
const PAIR_STATUS_PRECEDENCE: readonly SyntheticUrlLookupStatus[] = [
  "complete_hit",
  "authority_only_hit",
  "refdomains_only_hit",
  "partial_hit",
  "domain_level_only",
  "uncertain_scope",
  "expired",
  "invalid_entry",
  "miss",
  "unauthorized_project",
];

const BUCKET_BY_STATUS: Record<string, PoolBucket> = {
  complete_hit: "complete",
  authority_only_hit: "authorityOnly",
  refdomains_only_hit: "refdomainsOnly",
  partial_hit: "mixedPartial",
  expired: "expired",
  invalid_entry: "invalid",
  miss: "miss",
};

function pct(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 100 * 100) / 100;
}

/**
 * Position-level scope classification: specific pages are page-level slots by
 * default; root URLs are page-level ONLY with an explicit
 * `exact_verified_homepage_url` attestation plus `endpointSupportsHomepagePageScope: true`
 * (otherwise uncertain scope); explicit domain/uncertain marks stay separate.
 */
export function classifyAuthorityBatchPositionScope(
  position: AuthorityBatchPosition,
): {
  scope: PositionScope;
  canonicalUrl: string | null;
} {
  const norm = canonicalizeSerpPilotUrl(position.url);
  if (
    !norm.valid ||
    !norm.canonicalUrl ||
    norm.urlKind === "missing_or_invalid"
  ) {
    return { scope: "invalid", canonicalUrl: null };
  }
  const declared = position.authorityScopeKind;
  if (norm.urlKind === "root_url") {
    const attested =
      declared === "exact_verified_homepage_url" &&
      position.endpointSupportsHomepagePageScope === true;
    return {
      scope: attested ? "page" : "uncertain",
      canonicalUrl: norm.canonicalUrl,
    };
  }
  if (declared === "domain_level_only")
    return { scope: "domain", canonicalUrl: norm.canonicalUrl };
  if (
    declared === "uncertain_or_mismatched_scope" ||
    declared === "exact_verified_homepage_url"
  ) {
    return { scope: "uncertain", canonicalUrl: norm.canonicalUrl };
  }
  return { scope: "page", canonicalUrl: norm.canonicalUrl };
}

function normalizeScopes(
  scopes: readonly AuthorityBatchScope[],
): NormalizedScope[] {
  return scopes.map((scope) => ({
    keyword: scope.keyword,
    projectId: scope.projectId,
    rows: scope.positions.map((position) => {
      const { scope: positionScope, canonicalUrl } =
        classifyAuthorityBatchPositionScope(position);
      return { position: position.position, canonicalUrl, positionScope };
    }),
  }));
}

function buildUrlRegistry(
  normalizedScopes: readonly NormalizedScope[],
): Map<string, UrlRegistryEntry> {
  const registry = new Map<string, UrlRegistryEntry>();
  for (const scope of normalizedScopes) {
    for (const row of scope.rows) {
      if (row.canonicalUrl === null) continue;
      let entry = registry.get(row.canonicalUrl);
      if (!entry) {
        entry = {
          canonicalUrl: row.canonicalUrl,
          hasPage: false,
          hasDomain: false,
          hasUncertain: false,
          requestingProjects: new Set(),
          pairResults: new Map(),
        };
        registry.set(row.canonicalUrl, entry);
      }
      if (row.positionScope === "page") {
        entry.hasPage = true;
        entry.requestingProjects.add(scope.projectId);
      } else if (row.positionScope === "domain") entry.hasDomain = true;
      else if (row.positionScope === "uncertain") entry.hasUncertain = true;
    }
  }
  return registry;
}

async function resolvePairLookups(params: {
  storage: PlanSyntheticUrlAuthorityBatchesInput["storage"];
  organizationId: string;
  billingAccountKey: string;
  nowMs: number;
  registry: Map<string, UrlRegistryEntry>;
}): Promise<void> {
  const memo = new Map<string, SyntheticUrlLookupEntryResult>();
  for (const entry of params.registry.values()) {
    if (!entry.hasPage) continue;
    for (const projectId of entry.requestingProjects) {
      const memoKey = `${projectId}|${entry.canonicalUrl}`;
      let result = memo.get(memoKey);
      if (!result) {
        result = await lookupSyntheticUrlAuthorityEntry({
          storage: params.storage,
          organizationId: params.organizationId,
          billingAccountKey: params.billingAccountKey,
          projectId,
          canonicalUrl: entry.canonicalUrl,
          nowMs: params.nowMs,
        });
        memo.set(memoKey, result);
      }
      entry.pairResults.set(projectId, result);
    }
  }
}

function bestPairStatus(
  pairResults: ReadonlyMap<string, SyntheticUrlLookupEntryResult>,
): SyntheticUrlLookupStatus {
  const statuses = new Set<SyntheticUrlLookupStatus>();
  for (const result of pairResults.values()) statuses.add(result.status);
  const first = PAIR_STATUS_PRECEDENCE.find((status) => statuses.has(status));
  return first ?? "miss";
}

function classifyUrl(entry: UrlRegistryEntry): UrlFinalClassification {
  if (!entry.hasPage) {
    if (entry.hasDomain) return { kind: "separate_domain" };
    return { kind: "separate_uncertain" };
  }
  const best = bestPairStatus(entry.pairResults);
  const bucket = BUCKET_BY_STATUS[best];
  if (bucket !== undefined) {
    const representative = [...entry.pairResults.values()].find(
      (result) => result.status === best,
    );
    if (representative !== undefined)
      return { kind: "pool", bucket, representative };
  }
  if (best === "domain_level_only") return { kind: "separate_domain" };
  if (best === "uncertain_scope") return { kind: "separate_uncertain" };
  return { kind: "unauthorized" };
}

function positionClassification(
  row: NormalizedPosition,
  projectId: string,
  registry: ReadonlyMap<string, UrlRegistryEntry>,
): AuthorityBatchPlanScopeRow["positions"][number]["classification"] {
  if (row.positionScope === "invalid" || row.canonicalUrl === null)
    return "invalid_url";
  if (row.positionScope === "domain") return "domain_level";
  if (row.positionScope === "uncertain") return "uncertain_scope";
  const pair = registry.get(row.canonicalUrl)?.pairResults.get(projectId);
  if (
    !pair ||
    pair.status === "expired" ||
    pair.status === "invalid_entry" ||
    pair.status === "miss"
  ) {
    return "missing";
  }
  if (pair.status === "complete_hit") return "complete_hit";
  if (
    pair.status === "authority_only_hit" ||
    pair.status === "refdomains_only_hit" ||
    pair.status === "partial_hit"
  ) {
    return "partial_hit";
  }
  if (pair.status === "unauthorized_project") return "unauthorized_project";
  if (pair.status === "domain_level_only") return "domain_level";
  if (pair.status === "uncertain_scope") return "uncertain_scope";
  return "missing";
}

function chunkTargets(sortedTargets: readonly string[]): string[][] {
  const batches: string[][] = [];
  for (
    let index = 0;
    index < sortedTargets.length;
    index += SERANKING_BACKLINKS_BATCH_MAX_TARGETS
  ) {
    batches.push(
      sortedTargets.slice(index, index + SERANKING_BACKLINKS_BATCH_MAX_TARGETS),
    );
  }
  return batches;
}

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
