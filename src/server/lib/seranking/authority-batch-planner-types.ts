/**
 * Phase 5A Task 2 — Type contracts for the endpoint-specific synthetic URL
 * authority batch planner (`authority-batch-planner.ts`).
 *
 * The planner is a pure OFFLINE cost/coverage planner: it performs zero HTTP
 * requests and consumes zero credits. `executionAllowed` is the AND of the
 * licensing gate and the durable billing reconciliation gate, and
 * `assertAuthorityBatchPlanExecutable` fails closed with
 * `SeRankingCreditExhaustedError` whenever execution is blocked — so planning
 * previews work offline (e.g. under an active 528-credit protective block)
 * while any execution attempt stays blocked.
 */
import type { SeRankingInternalCachePolicyContext } from "./internal-cache-licensing";
import type { AuthorityScopeKind } from "./synthetic-url-authority-cache-schema";
import type { BillingReconciliationStorage } from "./billing-reconciliation-schemas";

export type AuthorityBatchPosition = {
  position: number;
  url: string;
  authorityScopeKind?: AuthorityScopeKind;
  endpointSupportsHomepagePageScope?: boolean;
};

export type AuthorityBatchScope = {
  keyword: string;
  projectId: string;
  locationCode: number;
  languageCode: string;
  device: "desktop" | "mobile";
  topicCluster?: string;
  positions: AuthorityBatchPosition[];
};

export type PlanSyntheticUrlAuthorityBatchesInput = {
  storage: BillingReconciliationStorage;
  /** Separate durable billing ledger (defaults to `storage`). */
  billingStorage?: BillingReconciliationStorage;
  organizationId: string;
  accountKey: string;
  billingAccountKey?: string;
  policy: SeRankingInternalCachePolicyContext;
  scopes: AuthorityBatchScope[];
  now?: Date;
};

export type AuthorityBatchUniqueUrlCoverage = {
  totalEligibleUniqueUrls: number;
  completeHitCount: number;
  authorityOnlyHitCount: number;
  refdomainsOnlyHitCount: number;
  mixedPartialHitCount: number;
  partialHitCount: number;
  expiredCount: number;
  invalidCount: number;
  missCount: number;
  unauthorizedProjectUniqueUrlCount: number;
  completePct: number;
  partialPct: number;
  anyCoveragePct: number;
};

export type AuthorityBatchPositionWeightedCoverage = {
  totalRawPositions: number;
  totalEligiblePositions: number;
  repeatedPositions: number;
  completeHitPositions: number;
  partialHitPositions: number;
  missingPositions: number;
  domainLevelPositions: number;
  uncertainScopePositions: number;
  unauthorizedProjectPositions: number;
  invalidUrlPositions: number;
  completePct: number;
  partialPct: number;
  anyCoveragePct: number;
};

/**
 * Observations kept explicitly separate from page-level evidence: they are
 * never counted as page-level cache hits and never merged into page-level
 * target pools.
 */
export type AuthorityBatchSeparateObservations = {
  domainLevelUniqueUrlCount: number;
  uncertainScopeUniqueUrlCount: number;
  unauthorizedProjectUniqueUrlCount: number;
};

export type AuthorityBatchPlanScopeRow = {
  keyword: string;
  projectId: string;
  positions: Array<{
    position: number;
    canonicalUrl: string | null;
    classification:
      | "complete_hit"
      | "partial_hit"
      | "missing"
      | "unauthorized_project"
      | "domain_level"
      | "uncertain_scope"
      | "invalid_url";
  }>;
};

export type AuthorityBatchPlan = {
  organizationId: string;
  billingAccountKey: string;
  plannedAtUtc: string;
  scopeCount: number;
  creditsConsumed: 0;
  upstreamHttpRequests: 0;
  licensing: {
    allowed: boolean;
    reason: string | null;
    authorityBasis: string;
    policySource: "openseo_engineering_policy";
  };
  billingProtection: {
    checked: true;
    allowed: boolean;
    protectiveBlockActive: boolean;
    reason: string | null;
    committedLocalSpend: number;
  };
  executionAllowed: boolean;
  authorityTargets: string[];
  refdomainsTargets: string[];
  authorityBatches: string[][];
  refdomainsBatches: string[][];
  /** Billable target lookup counts (10 credits / target for authority, 2 credits / target for refdomains). */
  plannedAuthorityRequests: number;
  plannedRefdomainsRequests: number;
  /** Endpoint-specific HTTP POST batch request counts (<= 100 targets per batch). */
  plannedAuthorityHttpBatches: number;
  plannedRefdomainsHttpBatches: number;
  estimatedCredits: number;
  baselineCreditsWithoutCache: number;
  avoidedCredits: number;
  savingsPercent: number;
  uniqueUrlCoverage: AuthorityBatchUniqueUrlCoverage;
  positionWeightedCoverage: AuthorityBatchPositionWeightedCoverage;
  separateObservations: AuthorityBatchSeparateObservations;
  scopeRows: AuthorityBatchPlanScopeRow[];
};
