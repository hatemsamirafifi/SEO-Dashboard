/**
 * Phase 5A Task 3 — Deterministic 500-keyword-scope synthetic benchmark runner.
 *
 * Generates 500 synthetic keyword scopes (10 organic positions each = 5,000
 * raw organic positions) deterministically across Egypt (2818) and Saudi
 * Arabia (2682), Arabic (ar) and English (en), desktop and mobile, 5 topic
 * clusters, and 4 authorized projects, with realistic synthetic URL overlap
 * (~1,700 unique URLs from a 1,800-URL pool — zero real provider data). Runs
 * all 6 cache scenarios against the authority batch planner, each under a
 * durable 528-credit billing protective block: planning previews stay
 * offline and execution stays blocked. Zero HTTP requests, zero credits.
 */
import { canonicalizeSerpPilotUrl } from "@/server/lib/keyword-difficulty/independent-authority-pilot";
import {
  classifyAuthorityBatchPositionScope,
  planSyntheticUrlAuthorityBatches,
} from "./authority-batch-planner";
import type {
  AuthorityBatchPlan,
  AuthorityBatchPosition,
  AuthorityBatchScope,
} from "./authority-batch-planner-types";
import {
  createInMemoryBillingReconciliationStorage,
  recordSeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import type { BillingReconciliationStorage } from "./billing-reconciliation-schemas";
import type { SeRankingInternalCachePolicyContext } from "./internal-cache-licensing";
import { writeSyntheticUrlAuthorityCacheEntries } from "./synthetic-url-authority-cache";
import type { SyntheticUrlAuthorityWriteItem } from "./synthetic-url-authority-cache";

export const SYNTHETIC_BENCHMARK_KEYWORD_SCOPES = 500 as const;
export const SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE = 10 as const;
const SYNTHETIC_BENCHMARK_URL_POOL_SIZE = 1_800;
const SYNTHETIC_BENCHMARK_NOW = new Date("2026-12-07T00:00:00.000Z");
const SYNTHETIC_BENCHMARK_ORG = "org-synthetic-benchmark";
const SYNTHETIC_BENCHMARK_ACCT = "fp-synthetic-benchmark-acct-0001";
const SYNTHETIC_BENCHMARK_PROJECTS = [
  "proj-alpha",
  "proj-beta",
  "proj-gamma",
  "proj-delta",
] as const;
const SYNTHETIC_BENCHMARK_CLUSTERS = [
  "electronics",
  "fashion",
  "travel",
  "finance",
  "health",
] as const;
const SYNTHETIC_BENCHMARK_MARKETS = [2818, 2682] as const;

export type SyntheticBenchmarkScenarioName =
  | "no_cache"
  | "complete_25pct"
  | "complete_50pct"
  | "complete_75pct"
  | "mixed_partial"
  | "expired_and_incompatible";

export const SYNTHETIC_BENCHMARK_SCENARIOS: readonly SyntheticBenchmarkScenarioName[] =
  [
    "no_cache",
    "complete_25pct",
    "complete_50pct",
    "complete_75pct",
    "mixed_partial",
    "expired_and_incompatible",
  ];

export type SyntheticBenchmarkMemoryUsage = {
  heapUsedDelta: number;
  heapUsedAfter: number;
  rssAfter: number;
};

export type SyntheticBenchmarkScenarioResult = {
  scenario: SyntheticBenchmarkScenarioName;
  syntheticFixturesOnly: true;
  keywordScopesCount: number;
  rawOrganicPositions: number;
  uniqueUrls: number;
  repeatedUrls: number;
  completeHits: number;
  partialHits: number;
  missingUrls: number;
  plannedAuthorityRequests: number;
  plannedRefdomainsRequests: number;
  plannedAuthorityHttpBatches: number;
  plannedRefdomainsHttpBatches: number;
  estimatedCredits: number;
  baselineCreditsWithoutCache: number;
  avoidedCredits: number;
  savingsPercent: number;
  executionTimeMs: number;
  memoryUsageBytes: SyntheticBenchmarkMemoryUsage;
  executionAllowed: boolean;
  billingProtectiveBlockActive: boolean;
  domainLevelUniqueUrlCount: number;
  uncertainScopeUniqueUrlCount: number;
  unauthorizedProjectUniqueUrlCount: number;
  /** The offline plan itself (for fail-closed execution-refusal assertions). */
  plan: AuthorityBatchPlan;
};

export type SyntheticBenchmarkRun = {
  syntheticFixturesOnly: true;
  keywordScopesCount: number;
  positionsPerScope: number;
  scenarios: SyntheticBenchmarkScenarioResult[];
};

function benchmarkPolicy(
  overrides: Partial<SeRankingInternalCachePolicyContext> = {},
): SeRankingInternalCachePolicyContext {
  return {
    deploymentMode: "private_local_internal",
    intendedUse: "cross_project_reuse_same_org",
    retentionTier: "24h",
    subscriptionStatus: "active",
    isTrial: false,
    subscriptionExpiresAtUtc: "2027-02-01T00:00:00.000Z",
    writtenConfirmationReceived: false,
    ...overrides,
  };
}

function buildSyntheticUrl(poolIndex: number): string {
  const host = `synthetic-${SYNTHETIC_BENCHMARK_CLUSTERS[poolIndex % SYNTHETIC_BENCHMARK_CLUSTERS.length]}.example`;
  if (poolIndex % 37 === 0) return `https://${host}/`;
  const variant = poolIndex % 7;
  if (variant === 3)
    return `https://${host}/p/item-${poolIndex}?utm_source=serp`;
  if (variant === 5) return `https://${host}/p/item-${poolIndex}?page=2`;
  return `https://${host}/p/item-${poolIndex}`;
}

/** Deterministic per-position scope marks exercising the 4-way root-URL distinction. */
function benchmarkScopeMarks(
  poolIndex: number,
): Partial<AuthorityBatchPosition> {
  if (poolIndex % 37 === 0) {
    // Attested homepage on even root cycles; unattested (uncertain) on odd cycles.
    return Math.floor(poolIndex / 37) % 2 === 0
      ? {
          authorityScopeKind: "exact_verified_homepage_url",
          endpointSupportsHomepagePageScope: true,
        }
      : {};
  }
  if (poolIndex % 53 === 0) return { authorityScopeKind: "domain_level_only" };
  if (poolIndex % 61 === 0)
    return { authorityScopeKind: "uncertain_or_mismatched_scope" };
  return {};
}

/** Deterministic 500-scope generator: EG/KSA, ar/en, desktop/mobile, 5 clusters, 4 projects. */
export function buildSyntheticBenchmarkScopes(): AuthorityBatchScope[] {
  const scopes: AuthorityBatchScope[] = [];
  for (
    let scopeIndex = 0;
    scopeIndex < SYNTHETIC_BENCHMARK_KEYWORD_SCOPES;
    scopeIndex += 1
  ) {
    const positions: AuthorityBatchPosition[] = [];
    for (
      let posIndex = 0;
      posIndex < SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE;
      posIndex += 1
    ) {
      const poolIndex =
        (scopeIndex * SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE + posIndex) %
        SYNTHETIC_BENCHMARK_URL_POOL_SIZE;
      positions.push({
        position: posIndex + 1,
        url: buildSyntheticUrl(poolIndex),
        ...benchmarkScopeMarks(poolIndex),
      });
    }
    scopes.push({
      keyword: `synthetic ${SYNTHETIC_BENCHMARK_CLUSTERS[scopeIndex % SYNTHETIC_BENCHMARK_CLUSTERS.length]} kw ${String(scopeIndex).padStart(3, "0")}`,
      projectId:
        SYNTHETIC_BENCHMARK_PROJECTS[
          scopeIndex % SYNTHETIC_BENCHMARK_PROJECTS.length
        ],
      locationCode:
        SYNTHETIC_BENCHMARK_MARKETS[
          scopeIndex % SYNTHETIC_BENCHMARK_MARKETS.length
        ],
      languageCode: Math.floor(scopeIndex / 2) % 2 === 0 ? "ar" : "en",
      device: scopeIndex % 2 === 0 ? "desktop" : "mobile",
      topicCluster:
        SYNTHETIC_BENCHMARK_CLUSTERS[
          scopeIndex % SYNTHETIC_BENCHMARK_CLUSTERS.length
        ],
      positions,
    });
  }
  return scopes;
}

function syntheticMetricsForUrl(url: string): {
  seranking_inlink_rank: number;
  seranking_domain_inlink_rank: number;
  seranking_refdomains_url: number;
} {
  let hash = 0;
  for (const ch of url) hash = (hash * 31 + ch.charCodeAt(0)) % 1_000_003;
  return {
    seranking_inlink_rank: 1 + (hash % 400),
    seranking_domain_inlink_rank: 10 + (hash % 5_000),
    seranking_refdomains_url: 1 + (hash % 90),
  };
}

/** Page-level eligible unique canonical URLs, classified with the planner's exact rules. */
export function collectBenchmarkPageEligibleUrls(
  scopes: readonly AuthorityBatchScope[],
): string[] {
  const urls = new Set<string>();
  for (const scope of scopes) {
    for (const position of scope.positions) {
      const classified = classifyAuthorityBatchPositionScope(position);
      if (classified.scope === "page" && classified.canonicalUrl !== null) {
        urls.add(classified.canonicalUrl);
      }
    }
  }
  return [...urls].toSorted();
}

function writeEntries(
  storage: BillingReconciliationStorage,
  policy: SeRankingInternalCachePolicyContext,
  now: Date,
  urls: readonly string[],
  transform: (url: string) => Partial<SyntheticUrlAuthorityWriteItem>,
): Promise<{
  allowed: boolean;
  reason: string | null;
  writtenCount: number;
  deduplicatedCount: number;
  skippedInvalidUrls: number;
  writtenKeys: string[];
}> {
  return writeSyntheticUrlAuthorityCacheEntries({
    storage,
    organizationId: SYNTHETIC_BENCHMARK_ORG,
    accountKey: SYNTHETIC_BENCHMARK_ACCT,
    policy,
    now,
    entries: urls.map((url) => ({
      requestedUrl: url,
      permittedProjectIds: [...SYNTHETIC_BENCHMARK_PROJECTS],
      metrics: syntheticMetricsForUrl(url),
      ...transform(url),
    })),
  });
}

/** Seeds one scenario's synthetic cache (zero real provider data). */
async function populateScenarioCache(
  scenario: SyntheticBenchmarkScenarioName,
  storage: BillingReconciliationStorage,
  eligibleUrls: readonly string[],
): Promise<void> {
  const policy = benchmarkPolicy();
  if (scenario === "no_cache") return;
  if (
    scenario === "complete_25pct" ||
    scenario === "complete_50pct" ||
    scenario === "complete_75pct"
  ) {
    const step = scenario === "complete_25pct" ? 4 : 2;
    const selected = eligibleUrls.filter((_, index) =>
      scenario === "complete_75pct" ? index % 4 !== 0 : index % step === 0,
    );
    await writeEntries(
      storage,
      policy,
      SYNTHETIC_BENCHMARK_NOW,
      selected,
      () => ({}),
    );
    return;
  }
  if (scenario === "mixed_partial") {
    const complete = eligibleUrls.filter((_, index) => index % 4 === 0);
    const authorityOnly = eligibleUrls.filter((_, index) => index % 4 === 1);
    const refdomainsOnly = eligibleUrls.filter((_, index) => index % 4 === 2);
    await writeEntries(
      storage,
      policy,
      SYNTHETIC_BENCHMARK_NOW,
      complete,
      () => ({}),
    );
    await writeEntries(
      storage,
      policy,
      SYNTHETIC_BENCHMARK_NOW,
      authorityOnly,
      (url) => ({
        metrics: {
          ...syntheticMetricsForUrl(url),
          seranking_refdomains_url: null,
        },
      }),
    );
    await writeEntries(
      storage,
      policy,
      SYNTHETIC_BENCHMARK_NOW,
      refdomainsOnly,
      (url) => ({
        metrics: {
          seranking_inlink_rank: null,
          seranking_domain_inlink_rank: null,
          seranking_refdomains_url:
            syntheticMetricsForUrl(url).seranking_refdomains_url,
        },
      }),
    );
    return;
  }
  // expired_and_incompatible
  const expiredTtl = eligibleUrls.filter((_, index) => index % 6 === 0);
  const expiredSubscription = eligibleUrls.filter(
    (_, index) => index % 6 === 1,
  );
  const domainLevel = eligibleUrls.filter((_, index) => index % 6 === 2);
  const uncertain = eligibleUrls.filter((_, index) => index % 6 === 3);
  const unauthorized = eligibleUrls.filter((_, index) => index % 6 === 4);
  await writeEntries(
    storage,
    policy,
    new Date(SYNTHETIC_BENCHMARK_NOW.getTime() - 49 * 3600_000),
    expiredTtl,
    () => ({}),
  );
  await writeEntries(
    storage,
    benchmarkPolicy({
      subscriptionExpiresAtUtc: new Date(
        SYNTHETIC_BENCHMARK_NOW.getTime() - 3600_000,
      ).toISOString(),
    }),
    new Date(SYNTHETIC_BENCHMARK_NOW.getTime() - 6 * 3600_000),
    expiredSubscription,
    () => ({}),
  );
  await writeEntries(
    storage,
    policy,
    SYNTHETIC_BENCHMARK_NOW,
    domainLevel,
    () => ({
      authorityScopeKind: "domain_level_only",
    }),
  );
  await writeEntries(
    storage,
    policy,
    SYNTHETIC_BENCHMARK_NOW,
    uncertain,
    () => ({
      authorityScopeKind: "uncertain_or_mismatched_scope",
    }),
  );
  await writeEntries(
    storage,
    policy,
    SYNTHETIC_BENCHMARK_NOW,
    unauthorized,
    () => ({
      permittedProjectIds: ["proj-external-not-in-plan"],
    }),
  );
}

async function createBlockedBillingStorage(
  scenario: SyntheticBenchmarkScenarioName,
): Promise<BillingReconciliationStorage> {
  const billingStorage = createInMemoryBillingReconciliationStorage();
  await recordSeRankingBillingReconciliationOutcome({
    organizationId: SYNTHETIC_BENCHMARK_ORG,
    accountKey: SYNTHETIC_BENCHMARK_ACCT,
    credentialFingerprint: SYNTHETIC_BENCHMARK_ACCT,
    monthKey: "2026-12",
    reconciliationEventId: `evt-synth-bench-528-${scenario}`,
    expectedCommittedSpend: 528,
    observedConsumed: 0,
    subscriptionStatus: "active",
    storage: billingStorage,
  });
  return billingStorage;
}

/** Runs the deterministic synthetic benchmark for the requested scenarios. */
export async function runSyntheticAuthorityBenchmark(options?: {
  scenarios?: readonly SyntheticBenchmarkScenarioName[];
}): Promise<SyntheticBenchmarkRun> {
  const scenarioNames = options?.scenarios ?? SYNTHETIC_BENCHMARK_SCENARIOS;
  const scopes = buildSyntheticBenchmarkScopes();
  const eligibleUrls = collectBenchmarkPageEligibleUrls(scopes);
  const results: SyntheticBenchmarkScenarioResult[] = [];

  for (const scenario of scenarioNames) {
    const storage = createInMemoryBillingReconciliationStorage();
    await populateScenarioCache(scenario, storage, eligibleUrls);
    const billingStorage = await createBlockedBillingStorage(scenario);

    const heapBefore = process.memoryUsage().heapUsed;
    const startedMs = performance.now();
    const plan = await planSyntheticUrlAuthorityBatches({
      storage,
      billingStorage,
      organizationId: SYNTHETIC_BENCHMARK_ORG,
      accountKey: SYNTHETIC_BENCHMARK_ACCT,
      policy: benchmarkPolicy(),
      scopes,
      now: SYNTHETIC_BENCHMARK_NOW,
    });
    const executionTimeMs = performance.now() - startedMs;
    const memory = process.memoryUsage();

    const missingUrls = new Set([
      ...plan.authorityTargets,
      ...plan.refdomainsTargets,
    ]).size;
    const validPositions =
      plan.positionWeightedCoverage.totalRawPositions -
      plan.positionWeightedCoverage.invalidUrlPositions;
    results.push({
      scenario,
      syntheticFixturesOnly: true,
      keywordScopesCount: SYNTHETIC_BENCHMARK_KEYWORD_SCOPES,
      rawOrganicPositions: plan.positionWeightedCoverage.totalRawPositions,
      uniqueUrls: Math.max(
        0,
        validPositions - plan.positionWeightedCoverage.repeatedPositions,
      ),
      repeatedUrls: plan.positionWeightedCoverage.repeatedPositions,
      completeHits: plan.uniqueUrlCoverage.completeHitCount,
      partialHits: plan.uniqueUrlCoverage.partialHitCount,
      missingUrls,
      plannedAuthorityRequests: plan.plannedAuthorityRequests,
      plannedRefdomainsRequests: plan.plannedRefdomainsRequests,
      plannedAuthorityHttpBatches: plan.plannedAuthorityHttpBatches,
      plannedRefdomainsHttpBatches: plan.plannedRefdomainsHttpBatches,
      estimatedCredits: plan.estimatedCredits,
      baselineCreditsWithoutCache: plan.baselineCreditsWithoutCache,
      avoidedCredits: plan.avoidedCredits,
      savingsPercent: plan.savingsPercent,
      executionTimeMs,
      memoryUsageBytes: {
        heapUsedDelta: memory.heapUsed - heapBefore,
        heapUsedAfter: memory.heapUsed,
        rssAfter: memory.rss,
      },
      executionAllowed: plan.executionAllowed,
      billingProtectiveBlockActive:
        plan.billingProtection.protectiveBlockActive,
      domainLevelUniqueUrlCount:
        plan.separateObservations.domainLevelUniqueUrlCount,
      uncertainScopeUniqueUrlCount:
        plan.separateObservations.uncertainScopeUniqueUrlCount,
      unauthorizedProjectUniqueUrlCount:
        plan.separateObservations.unauthorizedProjectUniqueUrlCount,
      plan,
    });
  }

  return {
    syntheticFixturesOnly: true,
    keywordScopesCount: SYNTHETIC_BENCHMARK_KEYWORD_SCOPES,
    positionsPerScope: SYNTHETIC_BENCHMARK_POSITIONS_PER_SCOPE,
    scenarios: results,
  };
}

/** Canonicalize helper re-exported for tests asserting fixture determinism. */
export function canonicalizeBenchmarkUrl(url: string): string | null {
  const norm = canonicalizeSerpPilotUrl(url);
  return norm.valid ? norm.canonicalUrl : null;
}
