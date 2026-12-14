import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createDisabledSeRankingUrlCacheDesign } from "@/server/lib/keyword-difficulty/independent-kd-contracts";
import { createIndependentKdValidationPlan } from "@/server/lib/keyword-difficulty/independent-kd-validation-plan";
import { createLocalWranglerR2CasStorage } from "../local-wrangler-r2-cas";
import { createInMemoryBillingReconciliationStorage } from "./billing-reconciliation-schemas";
import { resetCreditGuardState } from "./credits";
import {
  assessSeRankingPermissionMatrix,
  evaluateSeRankingInternalCachePolicy,
  SERANKING_INTERNAL_CACHE_RETENTION_POLICIES,
  type SeRankingInternalCachePolicyContext,
} from "./internal-cache-licensing";
import {
  lookupSyntheticUrlAuthorityForKeywordScopes,
  writeSyntheticUrlAuthorityCacheEntries,
} from "./synthetic-url-authority-cache";

const ORG_ID = "org-phase-5a-synthetic";
const ACCT_KEY = "fp-synthetic-account-alpha-0001";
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

describe("Phase 5A — SE Ranking internal cache licensing & synthetic cache", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    resetCreditGuardState();
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("1. separates all 8 permissions and distinguishes general ToS from written approval", () => {
    const assessment = assessSeRankingPermissionMatrix({
      deploymentMode: "private_local_internal",
      isTrial: false,
      writtenConfirmationReceived: false,
    });

    expect(assessment.tosEffectiveDate).toBe("2026-03-03");
    expect(assessment.writtenConfirmationReceived).toBe(false);
    expect(assessment.recommendedDefaultRetentionTier).toBe("24h");
    expect(assessment.internalCachingVerdict).toBe("CONDITIONAL_GO");
    expect(assessment.permissions).toHaveLength(8);

    const byName = new Map(
      assessment.permissions.map((p) => [p.permission, p]),
    );
    expect(byName.get("internal_seo_analytics")?.allowed).toBe(true);
    expect(byName.get("internal_seo_analytics")?.authorityBasis).toBe(
      "general_tos_contractual_permission",
    );
    expect(byName.get("temporary_local_caching")?.allowed).toBe(true);
    expect(
      byName.get("persistent_time_limited_internal_caching")?.allowed,
    ).toBe(true);
    expect(byName.get("cross_project_reuse_same_org")?.allowed).toBe(true);
    expect(byName.get("retention_after_expiration")?.allowed).toBe(false);
    expect(byName.get("independent_kd_scoring")?.allowed).toBe(false);
    expect(byName.get("model_calibration")?.allowed).toBe(false);
    expect(byName.get("competing_datasets_or_services")?.allowed).toBe(false);

    // Unverified writtenConfirmationReceived=true without reference fails closed.
    const unverified = evaluateSeRankingInternalCachePolicy(
      makePolicy({
        writtenConfirmationReceived: true,
        writtenConfirmationReference: null,
      }),
    );
    expect(unverified.allowed).toBe(false);
    expect(unverified.reason).toBe("unverified_written_confirmation_claim");
  });

  it("2. enforces 24-hour TTL with zero-credit hit before expiry and fail-closed rejection after expiry", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy({ retentionTier: "24h" });

    const writeRes = await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://synthetic-a.example/page-1",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 14,
            seranking_domain_inlink_rank: 42,
            seranking_refdomains_url: 9,
          },
        },
      ],
    });
    expect(writeRes.allowed).toBe(true);
    expect(writeRes.writtenCount).toBe(1);

    const within24h = new Date(
      BASE_TIME.getTime() + (23 * 3600 + 59 * 60) * 1000,
    );
    const hitRes = await lookupSyntheticUrlAuthorityForKeywordScopes({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: within24h,
      keywordScopes: [
        {
          keyword: "synthetic kw",
          projectId: "proj-1",
          urls: ["https://synthetic-a.example/page-1"],
        },
      ],
    });
    expect(hitRes.allowed).toBe(true);
    expect(hitRes.creditsConsumed).toBe(0);
    expect(hitRes.upstreamHttpRequests).toBe(0);
    expect(hitRes.completeHits).toBe(1);
    expect(hitRes.avoidedCreditsEstimate).toBe(12);

    const after24h = new Date(BASE_TIME.getTime() + (24 * 3600 + 1) * 1000);
    const expiredRes = await lookupSyntheticUrlAuthorityForKeywordScopes({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: after24h,
      keywordScopes: [
        {
          keyword: "synthetic kw",
          projectId: "proj-1",
          urls: ["https://synthetic-a.example/page-1"],
        },
      ],
    });
    expect(expiredRes.completeHits).toBe(0);
    expect(expiredRes.expiredRejectedCount).toBe(1);
    expect(expiredRes.resultsByScope[0]?.entries[0]?.status).toBe("expired");
  });

  it("3. enforces optional 7-day and 30-day synthetic retention policies, blocks trial 30d and unlimited retention", async () => {
    const storage7d = createInMemoryBillingReconciliationStorage();
    const policy7d = makePolicy({ retentionTier: "7d" });

    await writeSyntheticUrlAuthorityCacheEntries({
      storage: storage7d,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy: policy7d,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://synthetic-b.example/seven-day",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 8,
            seranking_domain_inlink_rank: 25,
            seranking_refdomains_url: 3,
          },
        },
      ],
    });
    const at6d23h = new Date(BASE_TIME.getTime() + (7 * 86_400 - 3600) * 1000);
    const at7d1m = new Date(BASE_TIME.getTime() + (7 * 86_400 + 60) * 1000);
    expect(
      (
        await lookupSyntheticUrlAuthorityForKeywordScopes({
          storage: storage7d,
          organizationId: ORG_ID,
          accountKey: ACCT_KEY,
          policy: policy7d,
          now: at6d23h,
          keywordScopes: [
            {
              keyword: "kw7",
              projectId: "proj-1",
              urls: ["https://synthetic-b.example/seven-day"],
            },
          ],
        })
      ).completeHits,
    ).toBe(1);
    expect(
      (
        await lookupSyntheticUrlAuthorityForKeywordScopes({
          storage: storage7d,
          organizationId: ORG_ID,
          accountKey: ACCT_KEY,
          policy: policy7d,
          now: at7d1m,
          keywordScopes: [
            {
              keyword: "kw7",
              projectId: "proj-1",
              urls: ["https://synthetic-b.example/seven-day"],
            },
          ],
        })
      ).expiredRejectedCount,
    ).toBe(1);

    const storage30d = createInMemoryBillingReconciliationStorage();
    const policy30dPaid = makePolicy({ retentionTier: "30d", isTrial: false });
    await writeSyntheticUrlAuthorityCacheEntries({
      storage: storage30d,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy: policy30dPaid,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://synthetic-b.example/thirty-day",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 19,
            seranking_domain_inlink_rank: 51,
            seranking_refdomains_url: 12,
          },
        },
      ],
    });
    const at29d = new Date(BASE_TIME.getTime() + 29 * 86_400_000);
    const at30d1m = new Date(BASE_TIME.getTime() + (30 * 86_400 + 60) * 1000);
    expect(
      (
        await lookupSyntheticUrlAuthorityForKeywordScopes({
          storage: storage30d,
          organizationId: ORG_ID,
          accountKey: ACCT_KEY,
          policy: policy30dPaid,
          now: at29d,
          keywordScopes: [
            {
              keyword: "kw30",
              projectId: "proj-1",
              urls: ["https://synthetic-b.example/thirty-day"],
            },
          ],
        })
      ).completeHits,
    ).toBe(1);
    expect(
      (
        await lookupSyntheticUrlAuthorityForKeywordScopes({
          storage: storage30d,
          organizationId: ORG_ID,
          accountKey: ACCT_KEY,
          policy: policy30dPaid,
          now: at30d1m,
          keywordScopes: [
            {
              keyword: "kw30",
              projectId: "proj-1",
              urls: ["https://synthetic-b.example/thirty-day"],
            },
          ],
        })
      ).expiredRejectedCount,
    ).toBe(1);

    // Trial 30d and unlimited retention must both fail closed.
    expect(
      evaluateSeRankingInternalCachePolicy(
        makePolicy({ isTrial: true, retentionTier: "30d" }),
      ).allowed,
    ).toBe(false);
    expect(
      evaluateSeRankingInternalCachePolicy(
        makePolicy({ retentionTier: "unlimited" }),
      ).allowed,
    ).toBe(false);
  });

  it("4. deduplicates exact canonical URLs while keeping distinct schemes, subdomains, paths, and queries separate", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy({ retentionTier: "7d" });

    const writeRes = await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://Synthetic-Host.example:443/article/a",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 10,
            seranking_domain_inlink_rank: 30,
            seranking_refdomains_url: 4,
          },
        },
        {
          requestedUrl: "https://synthetic-host.example/article/a",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 10,
            seranking_domain_inlink_rank: 30,
            seranking_refdomains_url: 4,
          },
        },
        {
          requestedUrl: "http://synthetic-host.example/article/a",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 2,
            seranking_domain_inlink_rank: 30,
            seranking_refdomains_url: 1,
          },
        },
        {
          requestedUrl: "https://synthetic-host.example/article/a?lang=ar",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 5,
            seranking_domain_inlink_rank: 30,
            seranking_refdomains_url: 2,
          },
        },
      ],
    });
    expect(writeRes.writtenCount).toBe(3);
    expect(writeRes.deduplicatedCount).toBe(1);
  });

  it("5. reuses cached URLs across authorized keyword scopes/projects (0 credits) while blocking unauthorized project scope", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy({
      intendedUse: "cross_project_reuse_same_org",
      retentionTier: "7d",
    });

    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://synthetic-shared.example/guide",
          permittedProjectIds: ["proj-1", "proj-2"],
          metrics: {
            seranking_inlink_rank: 22,
            seranking_domain_inlink_rank: 61,
            seranking_refdomains_url: 15,
          },
        },
      ],
    });

    const lookup = await lookupSyntheticUrlAuthorityForKeywordScopes({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: new Date(BASE_TIME.getTime() + 3600_000),
      keywordScopes: [
        {
          keyword: "kw-1",
          projectId: "proj-1",
          urls: ["https://synthetic-shared.example/guide"],
        },
        {
          keyword: "kw-2",
          projectId: "proj-2",
          urls: ["https://Synthetic-Shared.example:443/guide"],
        },
        {
          keyword: "kw-3",
          projectId: "proj-unauthorized",
          urls: ["https://synthetic-shared.example/guide"],
        },
      ],
    });

    expect(lookup.creditsConsumed).toBe(0);
    expect(lookup.upstreamHttpRequests).toBe(0);
    expect(lookup.totalRequestedPositions).toBe(3);
    expect(lookup.uniqueValidUrls).toBe(1);
    expect(lookup.deduplicatedPositionsAvoided).toBe(2);
    expect(lookup.completeHits).toBe(2);
    expect(lookup.unauthorizedProjectRejectedCount).toBe(1);
    expect(lookup.avoidedCreditsEstimate).toBe(24);
  });

  it("6. survives simulated process restart in disposable SQLite+blob R2 CAS storage", async () => {
    const baseDir = mkdtempSync(path.join(tmpdir(), "phase5a-synth-r2-"));
    tempDirs.push(baseDir);
    const sqlitePath = path.join(baseDir, "bucket.sqlite");
    const blobDir = path.join(baseDir, "blobs");
    mkdirSync(blobDir, { recursive: true });
    const db = new DatabaseSync(sqlitePath);
    db.exec(`CREATE TABLE _mf_objects (
      key TEXT PRIMARY KEY, blob_id TEXT, version TEXT NOT NULL, size INTEGER NOT NULL,
      etag TEXT NOT NULL, uploaded INTEGER NOT NULL, checksums TEXT NOT NULL,
      http_metadata TEXT NOT NULL, custom_metadata TEXT NOT NULL
    )`);
    db.close();

    const policy = makePolicy({ retentionTier: "24h" });
    const casBeforeRestart = createLocalWranglerR2CasStorage({
      sqlitePath,
      blobDir,
    });
    await writeSyntheticUrlAuthorityCacheEntries({
      storage: casBeforeRestart,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://synthetic-restart.example/item",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 11,
            seranking_domain_inlink_rank: 39,
            seranking_refdomains_url: 7,
          },
        },
      ],
    });

    resetCreditGuardState();
    const casAfterRestart = createLocalWranglerR2CasStorage({
      sqlitePath,
      blobDir,
    });
    const res = await lookupSyntheticUrlAuthorityForKeywordScopes({
      storage: casAfterRestart,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: new Date(BASE_TIME.getTime() + 60_000),
      keywordScopes: [
        {
          keyword: "restart-kw",
          projectId: "proj-1",
          urls: ["https://synthetic-restart.example/item"],
        },
      ],
    });
    expect(res.completeHits).toBe(1);
    expect(res.creditsConsumed).toBe(0);
    expect(res.avoidedCreditsEstimate).toBe(12);
  });

  it("7. reuses partial evidence while preserving measured numeric zero distinct from missing null", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy({ retentionTier: "7d" });

    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://synthetic-partial.example/zero-inlink",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 0,
            seranking_domain_inlink_rank: 41,
            seranking_refdomains_url: null,
          },
        },
      ],
    });

    const res = await lookupSyntheticUrlAuthorityForKeywordScopes({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: new Date(BASE_TIME.getTime() + 1000),
      keywordScopes: [
        {
          keyword: "partial-kw",
          projectId: "proj-1",
          urls: ["https://synthetic-partial.example/zero-inlink"],
        },
      ],
    });
    expect(res.partialHits).toBe(1);
    expect(res.avoidedCreditsEstimate).toBe(10);
    expect(res.incrementalCreditsNeededForMissing).toBe(2);
    const entry = res.resultsByScope[0].entries[0];
    expect(entry.metrics?.seranking_inlink_rank).toBe(0);
    expect(entry.missingMetrics).toEqual(["seranking_refdomains_url"]);
  });

  it("8. isolates accounts/organizations, rejects expired subscriptions, and preserves Engine C blocked invariants", async () => {
    const storage = createInMemoryBillingReconciliationStorage();
    const policy = makePolicy({
      retentionTier: "7d",
      subscriptionExpiresAtUtc: "2026-12-09T00:00:00.000Z",
    });

    await writeSyntheticUrlAuthorityCacheEntries({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: BASE_TIME,
      entries: [
        {
          requestedUrl: "https://synthetic-iso.example/page",
          permittedProjectIds: ["proj-1"],
          metrics: {
            seranking_inlink_rank: 15,
            seranking_domain_inlink_rank: 44,
            seranking_refdomains_url: 6,
          },
        },
      ],
    });

    // Different org gets miss; different account gets miss.
    expect(
      (
        await lookupSyntheticUrlAuthorityForKeywordScopes({
          storage,
          organizationId: "org-other",
          accountKey: ACCT_KEY,
          policy,
          now: BASE_TIME,
          keywordScopes: [
            {
              keyword: "iso",
              projectId: "proj-1",
              urls: ["https://synthetic-iso.example/page"],
            },
          ],
        })
      ).misses,
    ).toBe(1);
    expect(
      (
        await lookupSyntheticUrlAuthorityForKeywordScopes({
          storage,
          organizationId: ORG_ID,
          accountKey: "fp-different-account-9999",
          policy,
          now: BASE_TIME,
          keywordScopes: [
            {
              keyword: "iso",
              projectId: "proj-1",
              urls: ["https://synthetic-iso.example/page"],
            },
          ],
        })
      ).misses,
    ).toBe(1);

    // Clamped to subscription expiration (at 2026-12-09, even though 7d TTL ends 2026-12-14).
    const atSubExp = new Date("2026-12-09T00:00:01.000Z");
    const subExpRes = await lookupSyntheticUrlAuthorityForKeywordScopes({
      storage,
      organizationId: ORG_ID,
      accountKey: ACCT_KEY,
      policy,
      now: atSubExp,
      keywordScopes: [
        {
          keyword: "iso",
          projectId: "proj-1",
          urls: ["https://synthetic-iso.example/page"],
        },
      ],
    });
    expect(subExpRes.allowed).toBe(false);
    expect(subExpRes.reason).toBe("subscription_expired");

    // Expired/disabled status and commercial/KD-scoring/calibration uses fail closed.
    for (const status of [
      "expired",
      "disabled",
      "inactive",
      "unknown",
    ] as const) {
      expect(
        evaluateSeRankingInternalCachePolicy(
          makePolicy({ subscriptionStatus: status }),
        ).allowed,
      ).toBe(false);
    }
    for (const deploymentMode of [
      "commercial_saas_or_multitenant",
      "data_redistribution_or_feed",
      "direct_competitor",
    ] as const) {
      expect(
        evaluateSeRankingInternalCachePolicy(makePolicy({ deploymentMode }))
          .allowed,
      ).toBe(false);
    }
    for (const intendedUse of [
      "independent_kd_scoring",
      "model_calibration",
      "competing_datasets_or_services",
    ] as const) {
      expect(
        evaluateSeRankingInternalCachePolicy(makePolicy({ intendedUse }))
          .allowed,
      ).toBe(false);
    }

    // Engine C and disabled cache design remain unchanged and inactive_blocked.
    const cacheDesign = createDisabledSeRankingUrlCacheDesign();
    const kdPlan = createIndependentKdValidationPlan();
    expect(cacheDesign.guard.productionCacheEnabled).toBe(false);
    expect(cacheDesign.guard.populated).toBe(false);
    expect(cacheDesign.guard.writtenConfirmationReceived).toBe(false);
    expect(kdPlan.status).toBe("inactive_blocked");
    expect(kdPlan.activationAllowed).toBe(false);
    expect(kdPlan.numericKd).toBeNull();
    expect(kdPlan.licensingGate.writtenConfirmationReceived).toBe(false);
  });

  it("9. attributes retention tiers to OpenSEO engineering policy and separates the four governance layers on every permission", () => {
    // All three retention durations are OpenSEO engineering policies, NOT
    // provider-mandated retention periods.
    for (const tier of ["24h", "7d", "30d"] as const) {
      expect(
        SERANKING_INTERNAL_CACHE_RETENTION_POLICIES[tier].policySource,
      ).toBe("openseo_engineering_policy");
      expect(SERANKING_INTERNAL_CACHE_RETENTION_POLICIES[tier].ttlSeconds).toBe(
        tier === "24h" ? 86_400 : tier === "7d" ? 604_800 : 2_592_000,
      );
    }
    const allowedDecision = evaluateSeRankingInternalCachePolicy(
      makePolicy({ retentionTier: "7d" }),
    );
    expect(allowedDecision.allowed).toBe(true);
    expect(allowedDecision.policySource).toBe("openseo_engineering_policy");
    const deniedDecision = evaluateSeRankingInternalCachePolicy(
      makePolicy({ subscriptionStatus: "expired" }),
    );
    expect(deniedDecision.allowed).toBe(false);
    expect(deniedDecision.policySource).toBe("openseo_engineering_policy");

    const assessment = assessSeRankingPermissionMatrix({
      deploymentMode: "private_local_internal",
      isTrial: false,
      writtenConfirmationReceived: false,
    });
    expect(assessment.permissions).toHaveLength(8);
    for (const permission of assessment.permissions) {
      expect(typeof permission.generalContractualPermission).toBe("string");
      expect(permission.generalContractualPermission.length).toBeGreaterThan(0);
      expect(typeof permission.accountSpecificConditions).toBe("string");
      expect(typeof permission.internalEngineeringPolicy).toBe("string");
      expect(permission.internalEngineeringPolicy).toContain("OpenSEO");
      expect(permission.writtenAuthorization.received).toBe(false);
      expect(permission.writtenAuthorization.reference).toBeNull();
      expect(
        typeof permission.writtenAuthorization.requiredForCurrentContext,
      ).toBe("boolean");
    }
    // Written authorization is only received with a verified reference.
    const confirmedAssessment = assessSeRankingPermissionMatrix({
      writtenConfirmationReceived: true,
      writtenConfirmationReference: "tos-written-confirmation-2026-12.pdf",
    });
    const analyticsPermission = confirmedAssessment.permissions.find(
      (p) => p.permission === "internal_seo_analytics",
    );
    expect(analyticsPermission?.writtenAuthorization.received).toBe(true);
    expect(analyticsPermission?.writtenAuthorization.reference).toBe(
      "tos-written-confirmation-2026-12.pdf",
    );

    // Corrected model_calibration attribution: Section 2.2(B)(iii)(3) restricts
    // training PUBLIC models and is not by itself an express private-calibration ban.
    const calibration = assessment.permissions.find(
      (p) => p.permission === "model_calibration",
    );
    expect(calibration?.allowed).toBe(false);
    expect(calibration?.rationale).toContain(
      "PUBLIC machine learning or language models",
    );
    expect(calibration?.rationale).toContain(
      "does NOT by itself state an express ban on private internal calibration",
    );
    expect(calibration?.rationale).toContain("Mangools non-calibration rule");
    expect(calibration?.generalContractualPermission).toContain("2.2(A)(i)");
    // Independent KD scoring stays blocked.
    const independentKd = assessment.permissions.find(
      (p) => p.permission === "independent_kd_scoring",
    );
    expect(independentKd?.allowed).toBe(false);
    expect(independentKd?.status).toBe("BLOCKED_PENDING_VALIDATION_AND_REVIEW");
    expect(independentKd?.internalEngineeringPolicy).toContain(
      "inactive_blocked",
    );
  });
});
