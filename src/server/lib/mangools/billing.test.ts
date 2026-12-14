import { describe, expect, it } from "vitest";
import {
  buildUnverifiedMangoolsAccounting,
  classifyMangoolsAccountPlan,
  estimateMangoolsOperationBilling,
  formatMangoolsAccountingTrail,
  MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
  MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
  MANGOOLS_LINKMINER_WORST_CASE_UNVERIFIED_UNITS,
  MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER,
  MANGOOLS_WELCOME_LOOKUP_UNITS,
  MangoolsBillingPolicyError,
  resolveMangoolsOperationPool,
} from "./billing";
import { MangoolsQuotaError } from "./errors";
import type {
  MangoolsLimitsSummary,
  MangoolsNormalizedPoolStatus,
} from "./types";

function poolFixture(
  overrides: Partial<MangoolsNormalizedPoolStatus> = {},
): MangoolsNormalizedPoolStatus {
  return {
    limit: 105,
    remaining: 105,
    welcomeLimit: 100,
    welcomeRemaining: 5,
    dailyLimit: 5,
    dailyRemaining: 5,
    resetInSeconds: 3600,
    chargeSource: "welcome",
    ...overrides,
  };
}

function limitsFixture(input: {
  highestPlan?: string | null;
  platformPlan?: string | null;
  upgradedAccount?: boolean | null;
  verifiedReducedDailyBilling?: boolean | null;
  pools?: Partial<MangoolsLimitsSummary["pools"]>;
}): MangoolsLimitsSummary {
  const pool = input.pools?.serps ?? poolFixture();
  return {
    serpsRemaining: pool.remaining,
    serpsLimit: pool.limit,
    keywordsRemaining: input.pools?.keywords?.remaining ?? 10,
    keywordsLimit: input.pools?.keywords?.limit ?? 10,
    linksRemaining: input.pools?.links?.remaining ?? 1000,
    linksLimit: input.pools?.links?.limit ?? 1000,
    sitesRemaining: input.pools?.sites?.remaining ?? 5,
    sitesLimit: input.pools?.sites?.limit ?? 5,
    pools: {
      serps: input.pools?.serps ?? poolFixture(),
      keywords: input.pools?.keywords ?? poolFixture(),
      links:
        input.pools?.links ??
        poolFixture({ welcomeLimit: 0, welcomeRemaining: 0 }),
      sites:
        input.pools?.sites ??
        poolFixture({
          welcomeLimit: 0,
          welcomeRemaining: 0,
          dailyRemaining: 5,
        }),
    },
    reqsPerShortPeriod: 3,
    competitorKeywordsRows: null,
    relatedKeywordsRows: null,
    highestPlan: "highestPlan" in input ? (input.highestPlan ?? null) : "free",
    platformPlan:
      "platformPlan" in input ? (input.platformPlan ?? null) : "free",
    upgradedAccount:
      "upgradedAccount" in input ? (input.upgradedAccount ?? null) : false,
    verifiedReducedDailyBilling:
      "verifiedReducedDailyBilling" in input
        ? (input.verifiedReducedDailyBilling ?? null)
        : null,
    raw: {},
    authenticated: true,
    verifiedViaAuthEndpoint: true,
  };
}

describe("Mangools account plan classification (account-aware billing policy)", () => {
  it("maps free/free+/trial plans to the 2x daily lookup & row multiplier", () => {
    for (const plan of ["free", "Free+", "free_plus", "trial"]) {
      const classified = classifyMangoolsAccountPlan({
        highestPlan: plan,
        upgradedAccount: false,
      });
      expect(classified?.dailyLookupMultiplier).toBe(
        MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
      );
      expect(classified?.rowMultiplier).toBe(MANGOOLS_DAILY_LOOKUP_MULTIPLIER);
      expect(classified?.verifiedReducedDailyBilling).toBe(false);
      expect(classified?.planClass).toBe(
        plan.toLowerCase() === "free+"
          ? "free_plus"
          : plan.toLowerCase() === "free_plus"
            ? "free_plus"
            : plan.toLowerCase(),
      );
    }
    const trial = classifyMangoolsAccountPlan({
      highestPlan: "Trial",
      upgradedAccount: null,
    });
    expect(trial?.planClass).toBe("trial");
    expect(trial?.dailyLookupMultiplier).toBe(MANGOOLS_DAILY_LOOKUP_MULTIPLIER);
    expect(trial?.rowMultiplier).toBe(MANGOOLS_DAILY_LOOKUP_MULTIPLIER);
  });

  it("charges the reduced 1-unit rate ONLY with an explicit verified entitlement (paid + upgraded flags alone are NOT proof)", () => {
    // Recognized paid plan + upgraded + EXPLICIT verified entitlement: 1x.
    const paid = classifyMangoolsAccountPlan({
      highestPlan: "Professional",
      upgradedAccount: true,
      verifiedReducedDailyBilling: true,
    });
    expect(paid?.planClass).toBe("paid");
    expect(paid?.verifiedReducedDailyBilling).toBe(true);
    expect(paid?.dailyLookupMultiplier).toBe(
      MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER,
    );
    expect(paid?.rowMultiplier).toBe(MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER);

    // Paid plan + upgraded flag WITHOUT the entitlement: conservative 2x
    // default (the audited assumption must never auto-grant the reduced rate).
    const unentitledPaid = classifyMangoolsAccountPlan({
      highestPlan: "premium",
      upgradedAccount: true,
    });
    expect(unentitledPaid?.verifiedReducedDailyBilling).toBe(false);
    expect(unentitledPaid?.dailyLookupMultiplier).toBe(
      MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
    );
    expect(unentitledPaid?.rowMultiplier).toBe(
      MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
    );

    // Paid plan name but the upgrade flag is explicitly false: NOT verified.
    const unverifiedPaid = classifyMangoolsAccountPlan({
      highestPlan: "premium",
      upgradedAccount: false,
    });
    expect(unverifiedPaid?.dailyLookupMultiplier).toBe(
      MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
    );

    // Paid plan name with a MISSING upgrade flag: multiplier undetermined.
    const ambiguous = classifyMangoolsAccountPlan({
      highestPlan: "premium",
      upgradedAccount: null,
    });
    expect(ambiguous).toBeNull();
  });

  it("fails closed on unknown plan names even with upgradedAccount true (no flag-based 1x)", () => {
    // An unrecognized/future plan tier MUST NOT establish a 1x multiplier from
    // the upgrade flag alone: classification fails closed.
    const futureUpgraded = classifyMangoolsAccountPlan({
      highestPlan: "gigantic_enterprise_2027",
      upgradedAccount: true,
    });
    expect(futureUpgraded).toBeNull();

    const futureUnverified = classifyMangoolsAccountPlan({
      highestPlan: "gigantic_enterprise_2027",
      upgradedAccount: false,
    });
    expect(futureUnverified).toBeNull();

    // estimateMangoolsOperationBilling must throw (fail closed) for the
    // unrecognized plan even when the upgrade flag claims a paid upgrade.
    let thrown: unknown;
    try {
      estimateMangoolsOperationBilling({
        limits: limitsFixture({
          highestPlan: "gigantic_enterprise_2027",
          upgradedAccount: true,
        }),
        operationType: "serp_lookup",
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(MangoolsBillingPolicyError);
    expect((thrown as MangoolsBillingPolicyError | undefined)?.reason).toBe(
      "plan_unknown",
    );
  });

  it("fails closed when plan metadata is missing or empty", () => {
    expect(
      classifyMangoolsAccountPlan({ highestPlan: null, upgradedAccount: true }),
    ).toBeNull();
    expect(
      classifyMangoolsAccountPlan({ highestPlan: "  ", platformPlan: "" }),
    ).toBeNull();
    expect(
      classifyMangoolsAccountPlan({
        highestPlan: null,
        platformPlan: null,
        upgradedAccount: null,
      }),
    ).toBeNull();
  });
});

describe("Mangools billing estimates", () => {
  it("prices welcome keyword & SERP lookups at 1 unit per eligible lookup", () => {
    const accounting = estimateMangoolsOperationBilling({
      limits: limitsFixture({}),
      operationType: "serp_lookup",
    });
    expect(accounting.reservedUnits).toBe(MANGOOLS_WELCOME_LOOKUP_UNITS);
    expect(accounting.welcomeUnits).toBe(1);
    expect(accounting.dailyUnits).toBe(0);
    expect(accounting.chargeSource).toBe("welcome");
    expect(accounting.logicalLookups).toBe(1);
    expect(accounting.apiRequests).toBe(1);
    expect(accounting.billableRequests).toBe(1);
    expect(accounting.expectedUnits).toBe(accounting.reservedUnits);
    expect(accounting.actualUnits).toBeNull();
    expect(accounting.observedUnits).toBeNull();
  });

  it("reserves 2 daily site units for a trial/free SiteProfiler overview (no welcome pool)", () => {
    const accounting = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "trial",
        upgradedAccount: false,
        pools: {
          sites: poolFixture({
            welcomeLimit: 0,
            welcomeRemaining: 0,
            dailyRemaining: 5,
          }),
        },
      }),
      operationType: "site_lookup",
    });
    expect(accounting.planClass).toBe("trial");
    expect(accounting.dailyLookupMultiplier).toBe(2);
    expect(accounting.reservedUnits).toBe(2);
    expect(accounting.chargeSource).toBe("daily");
  });

  it("reserves 1 daily site unit for a paid & upgraded account with an explicitly verified reduced-billing entitlement", () => {
    const accounting = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "professional",
        upgradedAccount: true,
        verifiedReducedDailyBilling: true,
        pools: {
          sites: poolFixture({
            welcomeLimit: 0,
            welcomeRemaining: 0,
            dailyRemaining: 1200,
          }),
        },
      }),
      operationType: "site_lookup",
    });
    expect(accounting.planClass).toBe("paid");
    expect(accounting.dailyLookupMultiplier).toBe(
      MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER,
    );
    expect(accounting.reservedUnits).toBe(
      MANGOOLS_PAID_DAILY_LOOKUP_MULTIPLIER,
    );
  });

  it("keeps the conservative 2x reservation for a paid & upgraded account without the entitlement", () => {
    const accounting = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "professional",
        upgradedAccount: true,
        pools: {
          sites: poolFixture({
            welcomeLimit: 0,
            welcomeRemaining: 0,
            dailyRemaining: 1200,
          }),
        },
      }),
      operationType: "site_lookup",
    });
    expect(accounting.dailyLookupMultiplier).toBe(
      MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
    );
    expect(accounting.reservedUnits).toBe(MANGOOLS_DAILY_LOOKUP_MULTIPLIER);
  });

  it("rolls keyword gap batches over from welcome (1x) to the daily multiplier cleanly", () => {
    const accounting = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        pools: {
          keywords: poolFixture({ welcomeRemaining: 3, dailyRemaining: 20 }),
        },
      }),
      operationType: "keyword_lookup",
      uniqueCompetitorCount: 5,
      targetKeywordLookups: 0,
    });
    expect(accounting.logicalLookups).toBe(5);
    expect(accounting.welcomeLookups).toBe(3);
    expect(accounting.welcomeUnits).toBe(3);
    expect(accounting.dailyLookups).toBe(2);
    expect(accounting.dailyUnits).toBe(4); // 2 lookups x 2x multiplier
    expect(accounting.reservedUnits).toBe(7);
    expect(accounting.chargeSource).toBe("mixed");
  });

  it("charges entitlement-verified paid-account gap batches 1 unit per unique competitor", () => {
    const accounting = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "agency",
        upgradedAccount: true,
        verifiedReducedDailyBilling: true,
        pools: {
          keywords: poolFixture({ welcomeRemaining: 0, dailyRemaining: 50 }),
        },
      }),
      operationType: "keyword_lookup",
      uniqueCompetitorCount: 4,
    });
    expect(accounting.reservedUnits).toBe(4);
    expect(accounting.chargeSource).toBe("daily");
  });

  it("reserves rows x account rowMultiplier for backlink_rows (live evidence: 136 raw rows deducted 272 units on a trial account)", () => {
    // Live evidence (account 1225fbe2, trial / !upgradedAccount): 136 raw
    // returned rows deducted 272 units from the links pool (2000 -> 1728),
    // i.e. 136 * 2 = 272 — rows bill at the ACCOUNT multiplier. The upstream
    // /v3/linkminer/links has NO server-side row-limit parameter, so the
    // worst-case reservation is ALWAYS `500 rows * rowMultiplier` = 1000 for
    // the conservative 2x default, regardless of display-slicing hints.
    const trialReserve = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "trial",
        upgradedAccount: false,
        pools: {
          links: poolFixture({ welcomeRemaining: 0, dailyRemaining: 2000 }),
        },
      }),
      operationType: "backlink_rows",
      requestedLinkRows: 10,
      maxBacklinkRowsPerRequest: 10,
    });
    expect(trialReserve.reservedUnits).toBe(
      MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST *
        MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
    );
    expect(trialReserve.reservedUnits).toBe(
      MANGOOLS_LINKMINER_WORST_CASE_UNVERIFIED_UNITS,
    );
    expect(trialReserve.logicalLookups).toBe(
      MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
    );
    expect(trialReserve.dailyLookups).toBe(
      MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
    );
    expect(trialReserve.dailyUnits).toBe(1000); // NOT 10 (no display-cap math) and NOT 500 (2x rows)

    // Display caps (requested rows / configured cap) stay display-slicing
    // hints and are ignored by the reservation.
    const configCappedFifty = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "free",
        upgradedAccount: false,
        pools: {
          links: poolFixture({ welcomeRemaining: 0, dailyRemaining: 2000 }),
        },
      }),
      operationType: "backlink_rows",
      requestedLinkRows: 10,
      maxBacklinkRowsPerRequest: 50,
    });
    expect(configCappedFifty.reservedUnits).toBe(1000);

    const protocolPage = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "free",
        upgradedAccount: false,
        pools: {
          links: poolFixture({ welcomeRemaining: 0, dailyRemaining: 2000 }),
        },
      }),
      operationType: "backlink_rows",
      requestedLinkRows: 2000,
      maxBacklinkRowsPerRequest: 1000,
    });
    expect(protocolPage.reservedUnits).toBe(1000);
  });

  it("reserves 500 units per LinkMiner page ONLY for explicitly verified 1x entitlement accounts", () => {
    const verifiedPaid = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "professional",
        upgradedAccount: true,
        verifiedReducedDailyBilling: true,
        pools: {
          links: poolFixture({ welcomeRemaining: 0, dailyRemaining: 2000 }),
        },
      }),
      operationType: "backlink_rows",
    });
    expect(verifiedPaid.reservedUnits).toBe(
      MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST,
    );
    expect(verifiedPaid.dailyUnits).toBe(500);

    // An unverified paid account (upgraded flag without the entitlement)
    // keeps the conservative 2x row multiplier: 1000 units.
    const unverifiedPaid = estimateMangoolsOperationBilling({
      limits: limitsFixture({
        highestPlan: "premium",
        upgradedAccount: true,
        pools: {
          links: poolFixture({ welcomeRemaining: 0, dailyRemaining: 2000 }),
        },
      }),
      operationType: "backlink_rows",
    });
    expect(unverifiedPaid.reservedUnits).toBe(
      MANGOOLS_LINKMINER_MAX_ROWS_PER_REQUEST *
        MANGOOLS_DAILY_LOOKUP_MULTIPLIER,
    );
  });

  it("rejects a links pool that cannot afford the multiplied worst-case page", () => {
    expect(() =>
      estimateMangoolsOperationBilling({
        limits: limitsFixture({
          highestPlan: "trial",
          upgradedAccount: false,
          pools: {
            links: poolFixture({ welcomeRemaining: 0, dailyRemaining: 999 }),
          },
        }),
        operationType: "backlink_rows",
      }),
    ).toThrow(MangoolsQuotaError);
  });

  it("fails closed when the account plan cannot be classified", () => {
    expect(() =>
      estimateMangoolsOperationBilling({
        limits: limitsFixture({ highestPlan: null, platformPlan: null }),
        operationType: "serp_lookup",
      }),
    ).toThrow(MangoolsBillingPolicyError);
  });

  it("fails closed when the target pool is reported as completely missing", () => {
    const emptyPool = poolFixture({
      limit: 0,
      remaining: 0,
      welcomeLimit: 0,
      welcomeRemaining: 0,
      dailyLimit: 0,
      dailyRemaining: 0,
    });
    expect(() =>
      estimateMangoolsOperationBilling({
        limits: limitsFixture({ pools: { sites: emptyPool } }),
        operationType: "site_lookup",
      }),
    ).toThrow(MangoolsBillingPolicyError);

    try {
      estimateMangoolsOperationBilling({
        limits: limitsFixture({ pools: { sites: emptyPool } }),
        operationType: "site_lookup",
      });
    } catch (err) {
      expect((err as MangoolsBillingPolicyError).reason).toBe("pool_missing");
    }
  });

  it("rejects daily pools that cannot afford the multiplied lookup cost", () => {
    expect(() =>
      estimateMangoolsOperationBilling({
        limits: limitsFixture({
          pools: {
            sites: poolFixture({
              welcomeLimit: 0,
              welcomeRemaining: 0,
              dailyRemaining: 1,
            }),
          },
        }),
        operationType: "site_lookup",
      }),
    ).toThrow(MangoolsQuotaError);
  });

  it("maps operation types to pools and builds unverified accounting placeholders for bypass flows", () => {
    expect(resolveMangoolsOperationPool("site_lookup")).toBe("sites");
    expect(resolveMangoolsOperationPool("backlink_rows")).toBe("links");
    const bypass = buildUnverifiedMangoolsAccounting({
      operationType: "serp_lookup",
      poolName: "serps",
      reservedUnits: 25,
    });
    expect(bypass.planClass).toBe("unknown");
    expect(bypass.reservedUnits).toBe(25);
    expect(formatMangoolsAccountingTrail(bypass)).toContain("reserved=25");
    expect(formatMangoolsAccountingTrail(bypass)).toContain("billable=1");
  });
});
