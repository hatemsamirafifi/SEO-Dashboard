import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import {
  assessOpenPageRankGovernance,
  createInMemoryOpenPageRankStorage,
  getOpenPageRankQuotaSummary,
  normalizeOpenPageRankTarget,
  OpenPageRankClient,
  OpenPageRankError,
  planOpenPageRankBulkTargets,
  reserveOpenPageRankQuota,
} from "./index";

describe("Open Page Rank PSL normalization and metering", () => {
  it("normalizes URLs, PSL registered domains, collapses www, and isolates non-www subdomains", () => {
    expect(
      normalizeOpenPageRankTarget("https://www.sports-ms.com/courts?ref=1"),
    ).toMatchObject({
      valid: true,
      normalizedHost: "sports-ms.com",
      registeredDomain: "sports-ms.com",
      isSubdomain: false,
    });
    expect(
      normalizeOpenPageRankTarget("https://blog.yellowpages.com.eg/sports"),
    ).toMatchObject({
      valid: true,
      normalizedHost: "blog.yellowpages.com.eg",
      registeredDomain: "yellowpages.com.eg",
      isSubdomain: true,
    });
    expect(normalizeOpenPageRankTarget("127.0.0.1")).toMatchObject({
      valid: false,
      invalidReason: "ip_address_unsupported",
    });

    const plan = planOpenPageRankBulkTargets([
      "https://www.sports-ms.com/",
      "sports-ms.com",
      "https://blog.sports-ms.com/a",
      "https://shop.sports-ms.com/b",
      "turkan-eg.com",
      "invalid_localhost",
    ]);
    expect(plan.uniqueRegisteredDomains).toEqual([
      "sports-ms.com",
      "turkan-eg.com",
    ]);
    expect(plan.uniqueSubdomainHosts).toEqual([
      "blog.sports-ms.com",
      "shop.sports-ms.com",
    ]);
    // Per OPR docs: subdomains of a queried root do not add extra monthly domain cost in same request.
    expect(plan.estimatedDomainQuotaUnits).toBe(2);
    expect(plan.invalidInputs).toEqual(["invalid_localhost"]);
  });
});

describe("Open Page Rank HTTP client and error contracts", () => {
  it("preserves missing (null) vs valid zero metrics, separates hosts[], counts measured vs estimated history, and deduplicates in-flight bulk requests", async () => {
    const bulkPayload = {
      as_of: "2026-11-01",
      count: 3,
      results: [
        {
          domain: "sports-ms.com",
          found: true,
          open_page_rank: 1.2,
          rank: 30572410,
          referring_domains: 14,
          history: [
            { date: "2026-09-01", open_page_rank: 1.15, estimated: true },
            { date: "2026-10-01", open_page_rank: 1.18, estimated: false },
            { date: "2026-11-01", open_page_rank: 1.2, estimated: false },
          ],
          hosts: [
            {
              host: "blog.sports-ms.com",
              found: true,
              open_page_rank: 0,
              rank: 99000000,
              referring_hosts: 0,
              history: [],
            },
          ],
        },
        {
          domain: "grassyardksa.com",
          found: false,
          open_page_rank: null,
          rank: null,
          referring_domains: null,
          history: [],
        },
      ],
      invalid: [],
    };

    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(bulkPayload), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-domains-limit": "30000",
          "x-domains-remaining": "29998",
          "x-ratelimit-limit": "60",
          "x-ratelimit-remaining": "59",
        },
      }),
    );

    const client = new OpenPageRankClient({
      apiKey: "opr_live_test_secret_not_exposed",
      fetchFn: fetchFn as unknown as typeof fetch,
    });

    // Parallel identical requests share a single in-flight fetch (0 extra calls).
    const [resA, resB] = await Promise.all([
      client.lookupDomainsBulk({
        domains: ["sports-ms.com", "blog.sports-ms.com", "grassyardksa.com"],
        includeHistory: true,
      }),
      client.lookupDomainsBulk({
        domains: [
          "https://www.sports-ms.com",
          "blog.sports-ms.com",
          "grassyardksa.com",
        ],
        includeHistory: true,
      }),
    ]);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(resA.quotaHeaders.domainsRemaining).toBe(29998);
    expect(resB.items).toHaveLength(3);

    const root = resA.items[0];
    expect(root).toMatchObject({
      found: true,
      status: "available",
      authorityScope: "registered_domain",
      openPageRank: 1.2,
      authorityWeightedReferringDomains: 14,
      asOf: "2026-11-01",
      measuredHistoryCount: 2,
      estimatedHistoryCount: 1,
    });

    const sub = resA.items[1];
    expect(sub).toMatchObject({
      found: true,
      status: "available",
      authorityScope: "subdomain_host",
      openPageRank: 0,
      authorityWeightedReferringDomains: 0,
    });

    const missing = resA.items[2];
    expect(missing).toMatchObject({
      found: false,
      status: "missing",
      openPageRank: null,
      globalRank: null,
      authorityWeightedReferringDomains: null,
    });
  });

  it("handles 401, 403 IPv4 restriction, 429 rate limit, and post-dispatch degraded JSON with zero retries", async () => {
    const mockErr = (
      status: number,
      body: unknown,
      headers?: Record<string, string>,
    ) =>
      vi.fn().mockResolvedValue(
        new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
          headers,
        }),
      ) as unknown as typeof fetch;

    const c401 = new OpenPageRankClient({
      apiKey: "opr_live_test",
      fetchFn: mockErr(401, {
        error: {
          type: "authentication_error",
          message: "Invalid OPR API key.",
        },
      }),
    });
    await expect(c401.getUsage()).rejects.toMatchObject({
      code: "AUTH_FAILED",
      httpStatus: 401,
    });

    const c403 = new OpenPageRankClient({
      apiKey: "opr_live_test",
      fetchFn: mockErr(403, {
        error: { type: "address_error", message: "Wrong IPv4" },
      }),
    });
    await expect(c403.getUsage()).rejects.toMatchObject({
      code: "IPV4_RESTRICTION",
      httpStatus: 403,
    });

    const c429 = new OpenPageRankClient({
      apiKey: "opr_live_test",
      fetchFn: mockErr(
        429,
        { error: { type: "rate_limit", message: "Too many" } },
        { "retry-after": "45" },
      ),
    });
    await expect(
      c429.lookupDomainsBulk({ domains: ["sports-ms.com"] }),
    ).rejects.toMatchObject({
      code: "RATE_LIMITED",
      httpStatus: 429,
      retryAfterSeconds: 45,
    });

    const malformed = new OpenPageRankClient({
      apiKey: "opr_live_test",
      fetchFn: mockErr(200, "not-json"),
    });
    await expect(
      malformed.lookupDomainsBulk({ domains: ["sports-ms.com"] }),
    ).rejects.toMatchObject({
      code: "DEGRADED_METERING",
    });
  });
});

describe("Open Page Rank quota safety and governance", () => {
  it("enforces free-only policy, monthly budgets, RPM limits, and degraded metering accounting", async () => {
    const storage = createInMemoryOpenPageRankStorage();
    const now = new Date("2026-12-08T02:00:00.000Z");

    await expect(
      reserveOpenPageRankQuota({
        organizationId: "org-1",
        accountFingerprint: "opr_abc",
        estimatedUnits: 5,
        monthlyBudget: 100,
        maxDomainsPerOperation: 100,
        allowPaidPlans: false,
        providerTier: "bronze",
        storage,
        now,
      }),
    ).rejects.toMatchObject({ code: "PAID_PLAN_BLOCKED" });

    const res1 = await reserveOpenPageRankQuota({
      organizationId: "org-1",
      accountFingerprint: "opr_abc",
      estimatedUnits: 10,
      monthlyBudget: 15,
      maxDomainsPerOperation: 100,
      allowPaidPlans: false,
      providerTier: "free",
      providerDomainsRemaining: 30000,
      providerDomainsUsed: 0,
      requestsPerMinute: 2,
      storage,
      now,
    });
    await res1.commit(10, 29990);

    const res2 = await reserveOpenPageRankQuota({
      organizationId: "org-1",
      accountFingerprint: "opr_abc",
      estimatedUnits: 4,
      monthlyBudget: 15,
      maxDomainsPerOperation: 100,
      allowPaidPlans: false,
      providerTier: "free",
      providerDomainsRemaining: 29990,
      providerDomainsUsed: 10,
      requestsPerMinute: 2,
      storage,
      now,
    });
    await res2.markDegraded("timeout_after_dispatch");

    // 3rd request within 60s trips 2 RPM limit
    await expect(
      reserveOpenPageRankQuota({
        organizationId: "org-1",
        accountFingerprint: "opr_abc",
        estimatedUnits: 1,
        monthlyBudget: 15,
        maxDomainsPerOperation: 100,
        allowPaidPlans: false,
        providerTier: "free",
        requestsPerMinute: 2,
        storage,
        now,
      }),
    ).rejects.toBeInstanceOf(OpenPageRankError);

    const summary = await getOpenPageRankQuotaSummary({
      organizationId: "org-1",
      accountFingerprint: "opr_abc",
      storage,
      now,
    });
    expect(summary.committedUnits).toBe(10);
    expect(summary.degradedUnits).toBe(4);
    expect(summary.effectiveMonthlyExposure).toBe(14);
  });

  it("prevents concurrent reservations from exceeding monthly budget or remaining provider quota", async () => {
    const storage = createInMemoryOpenPageRankStorage();
    const now = new Date("2026-12-08T03:00:00.000Z");

    // Existing account usage is already 10 domains (outside local ledger); monthly budget is 15.
    // Two concurrent requests of 4 domains each (total +8) cannot both succeed under CAS.
    const results = await Promise.allSettled([
      reserveOpenPageRankQuota({
        organizationId: "org-conc",
        accountFingerprint: "opr_conc",
        estimatedUnits: 4,
        monthlyBudget: 15,
        maxDomainsPerOperation: 100,
        allowPaidPlans: false,
        providerTier: "free",
        providerDomainsRemaining: 29990,
        providerDomainsUsed: 10,
        requestsPerMinute: 60,
        storage,
        now,
      }),
      reserveOpenPageRankQuota({
        organizationId: "org-conc",
        accountFingerprint: "opr_conc",
        estimatedUnits: 4,
        monthlyBudget: 15,
        maxDomainsPerOperation: 100,
        allowPaidPlans: false,
        providerTier: "free",
        providerDomainsRemaining: 29990,
        providerDomainsUsed: 10,
        requestsPerMinute: 60,
        storage,
        now,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toMatchObject({ code: "QUOTA_EXHAUSTED" });

    // Also verify providerDomainsRemaining minus active reserved units blocks overflow
    const remStorage = createInMemoryOpenPageRankStorage();
    const resFirst = await reserveOpenPageRankQuota({
      organizationId: "org-rem",
      accountFingerprint: "opr_rem",
      estimatedUnits: 3,
      monthlyBudget: 30000,
      maxDomainsPerOperation: 100,
      allowPaidPlans: false,
      providerTier: "free",
      providerDomainsRemaining: 4,
      providerDomainsUsed: 29996,
      requestsPerMinute: 60,
      storage: remStorage,
      now,
    });
    await expect(
      reserveOpenPageRankQuota({
        organizationId: "org-rem",
        accountFingerprint: "opr_rem",
        estimatedUnits: 2,
        monthlyBudget: 30000,
        maxDomainsPerOperation: 100,
        allowPaidPlans: false,
        providerTier: "free",
        providerDomainsRemaining: 4,
        providerDomainsUsed: 29996,
        requestsPerMinute: 60,
        storage: remStorage,
        now,
      }),
    ).rejects.toMatchObject({ code: "QUOTA_EXHAUSTED" });
    await resFirst.commit(3, 1);
  });

  it("distinguishes Common Crawl open data from provider API outputs without fabricating non-existent written-permission clauses", () => {
    const gov = assessOpenPageRankGovernance({
      planTier: "free",
      cachePolicy: "request_scoped",
    });
    expect(gov.openSourceVsCalculatedOutput.openSourceSource).toContain(
      "Common Crawl",
    );
    expect(gov.recommendedDefaultCachePolicy).toBe("request_scoped");
    expect(gov.mirrorDatasetProhibited).toBe(true);
    expect(gov.derivedKdStatus).toBe("inactive_blocked");
  });
});
