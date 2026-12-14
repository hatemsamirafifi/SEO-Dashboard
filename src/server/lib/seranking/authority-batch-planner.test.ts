import { describe, expect, it } from "vitest";
import { recordSeRankingBillingReconciliationOutcome } from "./billing-reconciliation";
import { createInMemoryBillingReconciliationStorage } from "./billing-reconciliation-schemas";
import { SeRankingCreditExhaustedError } from "./errors";
import { type SeRankingInternalCachePolicyContext } from "./internal-cache-licensing";
import {
  assertAuthorityBatchPlanExecutable,
  planSyntheticUrlAuthorityBatches,
} from "./authority-batch-planner";
import type {
  AuthorityBatchPosition,
  AuthorityBatchScope,
} from "./authority-batch-planner-types";
import {
  syntheticUrlAuthorityCacheKey,
  writeSyntheticUrlAuthorityCacheEntries,
} from "./synthetic-url-authority-cache";

const ORG_ID = "org-authority-planner";
const ACCT_KEY = "fp-authority-planner-acct-0001";
const BASE_TIME = new Date("2026-12-07T00:00:00.000Z");

function makePolicy(
  overrides: Partial<SeRankingInternalCachePolicyContext> = {},
): SeRankingInternalCachePolicyContext {
  return {
    deploymentMode: "private_local_internal",
    intendedUse: "persistent_time_limited_internal_caching",
    retentionTier: "24h",
    subscriptionStatus: "active",
    isTrial: false,
    subscriptionExpiresAtUtc: "2027-02-01T00:00:00.000Z",
    writtenConfirmationReceived: false,
    ...overrides,
  };
}

function makeScope(
  keyword: string,
  projectId: string,
  positions: AuthorityBatchPosition[],
): AuthorityBatchScope {
  return {
    keyword,
    projectId,
    locationCode: 2818,
    languageCode: "ar",
    device: "desktop",
    topicCluster: "cluster-a",
    positions,
  };
}

function pos(
  position: number,
  url: string,
  extra: Partial<AuthorityBatchPosition> = {},
): AuthorityBatchPosition {
  return { position, url, ...extra };
}

async function planWith(
  scopes: AuthorityBatchScope[],
  options: {
    policy?: SeRankingInternalCachePolicyContext;
    storage?: ReturnType<typeof createInMemoryBillingReconciliationStorage>;
    billingStorage?: ReturnType<
      typeof createInMemoryBillingReconciliationStorage
    >;
  } = {},
) {
  const storage =
    options.storage ?? createInMemoryBillingReconciliationStorage();
  return planSyntheticUrlAuthorityBatches({
    storage,
    billingStorage: options.billingStorage,
    organizationId: ORG_ID,
    accountKey: ACCT_KEY,
    policy: options.policy ?? makePolicy(),
    scopes,
    now: BASE_TIME,
  });
}

describe("Phase 5A — endpoint-specific authority batch planner", () => {
  it("1. canonicalizes tracking dust, deduplicates targets, and preserves original organic positions", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy();
    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://shop.example/item-a",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 14,
            seranking_domain_inlink_rank: 42,
            seranking_refdomains_url: 9,
          },
        },
        {
          requestedUrl: "https://shop.example/item-b",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 3,
            seranking_domain_inlink_rank: 8,
            seranking_refdomains_url: 1,
          },
        },
      ],
    });

    const plan = await planWith(
      [
        makeScope("kw-dedupe", "proj-1", [
          pos(1, "https://shop.example/item-a?utm_source=serp"),
          pos(2, "https://Shop.example:443/item-a"),
          pos(3, "https://shop.example/item-b"),
        ]),
      ],
      { storage },
    );

    expect(plan.creditsConsumed).toBe(0);
    expect(plan.upstreamHttpRequests).toBe(0);
    expect(plan.positionWeightedCoverage.totalRawPositions).toBe(3);
    expect(plan.positionWeightedCoverage.repeatedPositions).toBe(1);
    expect(plan.uniqueUrlCoverage.totalEligibleUniqueUrls).toBe(2);
    expect(plan.uniqueUrlCoverage.completeHitCount).toBe(2);
    expect(plan.estimatedCredits).toBe(0);
    expect(plan.avoidedCredits).toBe(24);
    expect(plan.savingsPercent).toBe(100);
    const rows = plan.scopeRows[0].positions;
    expect(rows.map((row) => row.position)).toEqual([1, 2, 3]);
    expect(rows[0].canonicalUrl).toBe("https://shop.example/item-a");
    expect(rows[1].canonicalUrl).toBe("https://shop.example/item-a");
    expect(rows[0].classification).toBe("complete_hit");
    expect(rows[1].classification).toBe("complete_hit");
    expect(plan.executionAllowed).toBe(true);
    expect(() => assertAuthorityBatchPlanExecutable(plan)).not.toThrow();
  });

  it("2. prices complete 0 / authority-only 2 / refdomains-only 10 / mixed partial 12 / miss 12 / expired 12 / invalid 12", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy();
    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://t.example/complete",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 14,
            seranking_domain_inlink_rank: 42,
            seranking_refdomains_url: 9,
          },
        },
        {
          requestedUrl: "https://t.example/authority-only",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 12,
            seranking_domain_inlink_rank: 50,
            seranking_refdomains_url: null,
          },
        },
        {
          requestedUrl: "https://t.example/refdomains-only",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: null,
            seranking_domain_inlink_rank: null,
            seranking_refdomains_url: 7,
          },
        },
        {
          requestedUrl: "https://t.example/mixed-partial",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: null,
            seranking_domain_inlink_rank: 30,
            seranking_refdomains_url: null,
          },
        },
      ],
    });
    // Expired: written 49h before BASE_TIME with a 24h TTL.
    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: new Date(BASE_TIME.getTime() - 49 * 3600_000),
      entries: [
        {
          requestedUrl: "https://t.example/expired",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 9,
            seranking_domain_inlink_rank: 20,
            seranking_refdomains_url: 2,
          },
        },
      ],
    });
    // Invalid: corrupt raw entry under the exact cache key.
    const invalidKey = syntheticUrlAuthorityCacheKey(
      ORG_ID,
      ACCT_KEY,
      "https://t.example/invalid",
    );
    expect(
      await storage.putCachedIfMatch(
        invalidKey,
        { corrupt: "not-an-entry" },
        3600,
        null,
      ),
    ).toBe(true);

    const plan = await planWith(
      [
        makeScope("kw-cost-matrix", "proj-1", [
          pos(1, "https://t.example/complete"),
          pos(2, "https://t.example/authority-only"),
          pos(3, "https://t.example/refdomains-only"),
          pos(4, "https://t.example/mixed-partial"),
          pos(5, "https://t.example/expired"),
          pos(6, "https://t.example/invalid"),
          pos(7, "https://t.example/miss"),
        ]),
      ],
      { storage },
    );

    expect(plan.plannedAuthorityRequests).toBe(5);
    expect(plan.plannedRefdomainsRequests).toBe(5);
    expect(plan.estimatedCredits).toBe(5 * 10 + 5 * 2);
    expect(plan.baselineCreditsWithoutCache).toBe(7 * 12);
    expect(plan.avoidedCredits).toBe(12 + 10 + 2);
    expect(plan.savingsPercent).toBe(28.57);
    expect(plan.authorityTargets).toEqual([
      "https://t.example/expired",
      "https://t.example/invalid",
      "https://t.example/miss",
      "https://t.example/mixed-partial",
      "https://t.example/refdomains-only",
    ]);
    expect(plan.refdomainsTargets).toEqual([
      "https://t.example/authority-only",
      "https://t.example/expired",
      "https://t.example/invalid",
      "https://t.example/miss",
      "https://t.example/mixed-partial",
    ]);
    expect(plan.uniqueUrlCoverage.completeHitCount).toBe(1);
    expect(plan.uniqueUrlCoverage.authorityOnlyHitCount).toBe(1);
    expect(plan.uniqueUrlCoverage.refdomainsOnlyHitCount).toBe(1);
    expect(plan.uniqueUrlCoverage.mixedPartialHitCount).toBe(1);
    expect(plan.uniqueUrlCoverage.partialHitCount).toBe(3);
    expect(plan.uniqueUrlCoverage.expiredCount).toBe(1);
    expect(plan.uniqueUrlCoverage.invalidCount).toBe(1);
    expect(plan.uniqueUrlCoverage.missCount).toBe(1);
    expect(plan.uniqueUrlCoverage.totalEligibleUniqueUrls).toBe(7);
    expect(plan.uniqueUrlCoverage.completePct).toBe(14.29);
    expect(plan.uniqueUrlCoverage.partialPct).toBe(42.86);
    expect(plan.uniqueUrlCoverage.anyCoveragePct).toBe(57.14);
  });

  it("3. never merges distinct schemes, subdomains, hosts, paths, or functional queries", async () => {
    const plan = await planWith(
      [
        makeScope("kw-distinct-resources", "proj-1", [
          pos(1, "https://shop.example/item-a"),
          pos(2, "http://shop.example/item-a"),
          pos(3, "https://www.shop.example/item-a"),
          pos(4, "https://sub.shop.example/item-a"),
          pos(5, "https://shop.example/item-a?lang=ar"),
          pos(6, "https://shop.example/item-a?gclid=abc"),
        ]),
      ],
      {},
    );

    expect(plan.uniqueUrlCoverage.totalEligibleUniqueUrls).toBe(5);
    expect(plan.uniqueUrlCoverage.missCount).toBe(5);
    expect(plan.authorityTargets).toEqual([
      "http://shop.example/item-a",
      "https://shop.example/item-a",
      "https://shop.example/item-a?lang=ar",
      "https://sub.shop.example/item-a",
      "https://www.shop.example/item-a",
    ]);
    expect(plan.estimatedCredits).toBe(5 * 12);
    // The gclid variant collapses onto the bare https URL (single resource).
    expect(plan.scopeRows[0].positions[5].canonicalUrl).toBe(
      "https://shop.example/item-a",
    );
    expect(plan.positionWeightedCoverage.repeatedPositions).toBe(1);
  });

  it("4. chunks more than 100 deduplicated targets into endpoint-specific batches of at most 100", async () => {
    const positions: AuthorityBatchPosition[] = [];
    for (let index = 0; index < 205; index += 1) {
      positions.push(
        pos(
          index + 1,
          `https://batch.example/item-${String(index).padStart(3, "0")}`,
        ),
      );
    }
    const plan = await planWith(
      [makeScope("kw-batching", "proj-1", positions)],
      {},
    );

    expect(plan.plannedAuthorityRequests).toBe(205);
    expect(plan.plannedRefdomainsRequests).toBe(205);
    expect(plan.plannedAuthorityHttpBatches).toBe(Math.ceil(205 / 100));
    expect(plan.plannedRefdomainsHttpBatches).toBe(Math.ceil(205 / 100));
    expect(plan.authorityBatches.length).toBe(Math.ceil(205 / 100));
    expect(plan.authorityBatches.map((batch) => batch.length)).toEqual([
      100, 100, 5,
    ]);
    expect(plan.refdomainsBatches.map((batch) => batch.length)).toEqual([
      100, 100, 5,
    ]);
    for (const batch of [...plan.authorityBatches, ...plan.refdomainsBatches]) {
      expect(batch.length).toBeLessThanOrEqual(100);
    }
    expect(plan.estimatedCredits).toBe(205 * 12);
  });

  it("5. distinguishes exact_verified_homepage_url, exact_specific_page_url, domain_level_only, and uncertain scope", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy();
    // Attested homepage: stored as page-level evidence (complete hit).
    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://home.example/",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 30,
            seranking_domain_inlink_rank: 80,
            seranking_refdomains_url: 22,
          },
          authorityScopeKind: "exact_verified_homepage_url",
          endpointSupportsHomepagePageScope: true,
        },
        {
          // home3 written WITHOUT attestation: stored as uncertain scope, so a
          // page-level slot reading it must be kept unmerged (post-cache uncertain).
          requestedUrl: "https://home3.example/",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 11,
            seranking_domain_inlink_rank: 40,
            seranking_refdomains_url: 6,
          },
        },
      ],
    });

    const plan = await planWith(
      [
        makeScope("kw-scope-kinds", "proj-1", [
          pos(1, "https://home.example/", {
            authorityScopeKind: "exact_verified_homepage_url",
            endpointSupportsHomepagePageScope: true,
          }),
          pos(2, "https://home2.example/"),
          pos(3, "https://shop.example/deep/page", {
            authorityScopeKind: "domain_level_only",
          }),
          pos(4, "https://home4.example/", {
            authorityScopeKind: "exact_verified_homepage_url",
            endpointSupportsHomepagePageScope: false,
          }),
          pos(5, "https://home3.example/", {
            authorityScopeKind: "exact_verified_homepage_url",
            endpointSupportsHomepagePageScope: true,
          }),
        ]),
      ],
      { storage },
    );

    const classifications = plan.scopeRows[0].positions.map(
      (row) => row.classification,
    );
    expect(classifications).toEqual([
      "complete_hit",
      "uncertain_scope",
      "domain_level",
      "uncertain_scope",
      "uncertain_scope",
    ]);
    expect(plan.positionWeightedCoverage.completeHitPositions).toBe(1);
    expect(plan.positionWeightedCoverage.uncertainScopePositions).toBe(3);
    expect(plan.positionWeightedCoverage.domainLevelPositions).toBe(1);
    expect(plan.positionWeightedCoverage.totalEligiblePositions).toBe(1);
    expect(plan.separateObservations.uncertainScopeUniqueUrlCount).toBe(3);
    expect(plan.separateObservations.domainLevelUniqueUrlCount).toBe(1);
    expect(plan.uniqueUrlCoverage.totalEligibleUniqueUrls).toBe(1);
    expect(plan.authorityTargets).toEqual([]);
    expect(plan.refdomainsTargets).toEqual([]);
    expect(plan.estimatedCredits).toBe(0);
  });

  it("6. keeps unauthorized-project observations separate from page-level hits and pools", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy({ intendedUse: "cross_project_reuse_same_org" });
    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://shared.example/guide",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 22,
            seranking_domain_inlink_rank: 61,
            seranking_refdomains_url: 15,
          },
        },
      ],
    });

    const plan = await planWith(
      [
        makeScope("kw-shared-a", "proj-1", [
          pos(1, "https://shared.example/guide"),
        ]),
        makeScope("kw-shared-b", "proj-2", [
          pos(1, "https://shared.example/guide"),
        ]),
        makeScope("kw-miss", "proj-2", [pos(1, "https://other.example/page")]),
      ],
      { storage },
    );

    expect(plan.separateObservations.unauthorizedProjectUniqueUrlCount).toBe(0);
    expect(plan.uniqueUrlCoverage.completeHitCount).toBe(1);
    expect(plan.uniqueUrlCoverage.missCount).toBe(1);
    expect(plan.uniqueUrlCoverage.unauthorizedProjectUniqueUrlCount).toBe(0);
    expect(plan.scopeRows[1].positions[0].classification).toBe(
      "unauthorized_project",
    );
    expect(plan.positionWeightedCoverage.completeHitPositions).toBe(1);
    expect(plan.positionWeightedCoverage.unauthorizedProjectPositions).toBe(1);
    expect(plan.positionWeightedCoverage.missingPositions).toBe(1);
    expect(plan.positionWeightedCoverage.totalEligiblePositions).toBe(3);
    expect(plan.positionWeightedCoverage.anyCoveragePct).toBe(33.33);
    expect(plan.baselineCreditsWithoutCache).toBe(2 * 12);
    expect(plan.estimatedCredits).toBe(12);
    expect(plan.avoidedCredits).toBe(12);
    expect(plan.savingsPercent).toBe(50);

    // A truly unauthorized entry (no requesting project permitted) is kept separate.
    const storage2 = createInMemoryBillingReconciliationStorage();
    await writeSyntheticUrlAuthorityCacheEntries({
      storage: storage2,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://locked.example/page",
          permittedProjectIds: ["proj-external"],
          metrics: {
            seranking_inlink_rank: 9,
            seranking_domain_inlink_rank: 18,
            seranking_refdomains_url: 4,
          },
        },
      ],
    });
    const plan2 = await planWith(
      [
        makeScope("kw-locked", "proj-1", [
          pos(1, "https://locked.example/page"),
        ]),
      ],
      { storage: storage2 },
    );
    expect(plan2.separateObservations.unauthorizedProjectUniqueUrlCount).toBe(
      1,
    );
    expect(plan2.uniqueUrlCoverage.totalEligibleUniqueUrls).toBe(0);
    expect(plan2.positionWeightedCoverage.unauthorizedProjectPositions).toBe(1);
    expect(plan2.baselineCreditsWithoutCache).toBe(0);
    expect(plan2.estimatedCredits).toBe(0);
  });

  it("7. allows offline planning under the 528-credit protective block but refuses execution fail-closed", async () => {
    const billingStorage = createInMemoryBillingReconciliationStorage();
    await recordSeRankingBillingReconciliationOutcome({
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      credentialFingerprint: ACCT_KEY,
      monthKey: "2026-12",
      reconciliationEventId: "evt-planner-528-block",
      expectedCommittedSpend: 528,
      observedConsumed: 0,
      subscriptionStatus: "active",
      storage: billingStorage,
    });

    const storage = createInMemoryBillingReconciliationStorage();
    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy: makePolicy(),
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://blocked.example/covered",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 7,
            seranking_domain_inlink_rank: 31,
            seranking_refdomains_url: 5,
          },
        },
      ],
    });

    const blockedPlan = await planWith(
      [
        makeScope("kw-blocked", "proj-1", [
          pos(1, "https://blocked.example/covered"),
          pos(2, "https://blocked.example/uncovered"),
        ]),
      ],
      { storage, billingStorage },
    );

    // Planning preview still computes exact numbers offline.
    expect(blockedPlan.creditsConsumed).toBe(0);
    expect(blockedPlan.upstreamHttpRequests).toBe(0);
    expect(blockedPlan.uniqueUrlCoverage.completeHitCount).toBe(1);
    expect(blockedPlan.estimatedCredits).toBe(12);
    expect(blockedPlan.billingProtection.checked).toBe(true);
    expect(blockedPlan.billingProtection.protectiveBlockActive).toBe(true);
    expect(blockedPlan.billingProtection.committedLocalSpend).toBe(528);
    expect(blockedPlan.licensing.allowed).toBe(true);
    expect(blockedPlan.licensing.policySource).toBe(
      "openseo_engineering_policy",
    );
    expect(blockedPlan.executionAllowed).toBe(false);
    expect(() => assertAuthorityBatchPlanExecutable(blockedPlan)).toThrow(
      SeRankingCreditExhaustedError,
    );

    // Licensing-denied context: preview works, execution stays blocked.
    const licensingBlockedPlan = await planWith(
      [
        makeScope("kw-licensing-blocked", "proj-1", [
          pos(1, "https://blocked.example/uncovered"),
        ]),
      ],
      { policy: makePolicy({ subscriptionStatus: "expired" }) },
    );
    expect(licensingBlockedPlan.licensing.allowed).toBe(false);
    expect(licensingBlockedPlan.licensing.reason).toBe(
      "subscription_not_active:expired",
    );
    expect(licensingBlockedPlan.executionAllowed).toBe(false);
    expect(licensingBlockedPlan.baselineCreditsWithoutCache).toBe(12);
    expect(() =>
      assertAuthorityBatchPlanExecutable(licensingBlockedPlan),
    ).toThrow(SeRankingCreditExhaustedError);
  });
});
