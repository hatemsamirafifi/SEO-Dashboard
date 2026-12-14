import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const mockR2 = new Map<string, unknown>();
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  setCached: vi.fn(async (key: string, data: unknown) => {
    mockR2.set(key, data);
  }),
}));

import {
  fetchSerperAutocomplete,
  normalizeSerperQuery,
  resolveSerperMarket,
  SerperAutocompleteError,
} from "./autocomplete";
import {
  buildSerperAccountHash,
  buildSerperAutocompleteCacheKey,
  commitSerperReservation,
  deduplicateSerperRequest,
  getCachedSerperAutocomplete,
  getOrganizationSerperSpendAsync,
  issueSerperConfirmationToken,
  releaseSerperReservation,
  reserveSerperCredits,
  resetSerperCreditStateForTests,
  saveCachedSerperAutocomplete,
  SerperQuotaError,
  verifyAndConsumeSerperConfirmationToken,
} from "./credits";
import {
  EGYPT_ARABIC_AUTOCOMPLETE_FIXTURE_1,
  EGYPT_ARABIC_AUTOCOMPLETE_FIXTURE_2,
  EGYPT_ARABIC_AUTOCOMPLETE_FIXTURE_3,
  EMPTY_AUTOCOMPLETE_FIXTURE,
  ENGLISH_AUTOCOMPLETE_FIXTURE,
  SAUDI_ARABIC_AUTOCOMPLETE_FIXTURE,
} from "./fixtures";

describe("Serper Autocomplete provider & credit protection", () => {
  beforeEach(() => {
    mockR2.clear();
    resetSerperCreditStateForTests();
  });

  it("fetches Egypt Arabic Autocomplete suggestions and preserves Arabic spelling variants", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as {
        q: string;
        gl: string;
        hl: string;
      };
      expect(body.gl).toBe("eg");
      expect(body.hl).toBe("ar");
      const payload =
        body.q === "نجيل صناعي"
          ? EGYPT_ARABIC_AUTOCOMPLETE_FIXTURE_2
          : body.q === "تجهيز ملاعب بادل"
            ? EGYPT_ARABIC_AUTOCOMPLETE_FIXTURE_3
            : EGYPT_ARABIC_AUTOCOMPLETE_FIXTURE_1;
      return new Response(JSON.stringify(payload), { status: 200 });
    });

    const res1 = await fetchSerperAutocomplete(
      { query: "إنشاء ملاعب صناعية", locationCode: 2818, languageCode: "ar" },
      {
        apiKey: "test-serper-key",
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );
    expect(res1.gl).toBe("eg");
    expect(res1.hl).toBe("ar");
    expect(res1.suggestions).toHaveLength(4);
    expect(res1.suggestions.map((s) => s.value)).toContain(
      "انشاء ملاعب كرة قدم خماسى",
    );

    const res2 = await fetchSerperAutocomplete(
      { query: "نجيل صناعي", locationCode: 2818, languageCode: "ar" },
      {
        apiKey: "test-serper-key",
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );
    const values2 = res2.suggestions.map((s) => s.value);
    expect(values2).toContain("نجيلة صناعي");
    expect(values2).toContain("نجيلة صناعى");
  });

  it("routes Saudi Arabic (2682) and English (en) queries correctly", async () => {
    expect(resolveSerperMarket(2682, "ar")).toEqual({
      locationCode: 2682,
      gl: "sa",
      hl: "ar",
      countryName: "Saudi Arabia",
    });

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      ) as {
        gl: string;
        hl: string;
      };
      const payload =
        body.gl === "sa"
          ? SAUDI_ARABIC_AUTOCOMPLETE_FIXTURE
          : ENGLISH_AUTOCOMPLETE_FIXTURE;
      return new Response(JSON.stringify(payload), { status: 200 });
    });

    const sa = await fetchSerperAutocomplete(
      { query: "عشب صناعي للملاعب", locationCode: 2682, languageCode: "ar" },
      {
        apiKey: "test-serper-key",
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );
    expect(sa.gl).toBe("sa");
    expect(sa.suggestions).toHaveLength(2);

    const en = await fetchSerperAutocomplete(
      {
        query: "artificial turf football pitch",
        locationCode: 2818,
        languageCode: "en",
      },
      {
        apiKey: "test-serper-key",
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );
    expect(en.gl).toBe("eg");
    expect(en.hl).toBe("en");
    expect(en.suggestions[0]?.value).toBe(
      "artificial turf football pitch cost",
    );
  });

  it("deduplicates exact duplicate suggestions and handles empty responses", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            suggestions: [
              { value: "نجيل صناعي", relevance: 1000 },
              { value: "نجيل  صناعي", relevance: 900 },
              "نجيل صناعي",
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(EMPTY_AUTOCOMPLETE_FIXTURE), {
          status: 200,
        }),
      );

    const deduped = await fetchSerperAutocomplete(
      { query: "نجيل صناعي", locationCode: 2818, languageCode: "ar" },
      {
        apiKey: "test-serper-key",
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );
    expect(deduped.suggestions).toHaveLength(1);

    const empty = await fetchSerperAutocomplete(
      {
        query: "zzzzunmatchedquery123",
        locationCode: 2818,
        languageCode: "ar",
      },
      {
        apiKey: "test-serper-key",
        fetchFn: fetchMock as unknown as typeof fetch,
      },
    );
    expect(empty.suggestions).toHaveLength(0);
  });

  it("fails with TIMEOUT on abort and RATE_LIMITED on HTTP 429 with zero retries", async () => {
    const timeoutFetch = vi.fn(async () => {
      const err = new Error("Request timed out");
      err.name = "TimeoutError";
      throw err;
    });
    await expect(
      fetchSerperAutocomplete(
        { query: "نجيل صناعي", locationCode: 2818, languageCode: "ar" },
        { apiKey: "k", fetchFn: timeoutFetch as unknown as typeof fetch },
      ),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(timeoutFetch).toHaveBeenCalledTimes(1);

    const rateLimitFetch = vi.fn(async () => {
      return new Response("Too Many Requests", {
        status: 429,
        headers: { "retry-after": "15" },
      });
    });
    try {
      await fetchSerperAutocomplete(
        { query: "نجيل صناعي", locationCode: 2818, languageCode: "ar" },
        { apiKey: "k", fetchFn: rateLimitFetch as unknown as typeof fetch },
      );
      expect.unreachable("Should throw RATE_LIMITED");
    } catch (err) {
      expect(err).toBeInstanceOf(SerperAutocompleteError);
      expect((err as SerperAutocompleteError).code).toBe("RATE_LIMITED");
      expect((err as SerperAutocompleteError).retryAfterMs).toBe(15000);
    }
    expect(rateLimitFetch).toHaveBeenCalledTimes(1);
  });

  it("enforces cache reuse, organization isolation, concurrency deduplication, budgets, and single-use tokens", async () => {
    const acct = buildSerperAccountHash("serper-key-1");
    const norm = normalizeSerperQuery("إنشاء  ملاعب صناعية");
    const keyOrgA = buildSerperAutocompleteCacheKey({
      organizationId: "org_a",
      accountHash: acct,
      gl: "eg",
      hl: "ar",
      normalizedQuery: norm,
    });
    const keyOrgB = buildSerperAutocompleteCacheKey({
      organizationId: "org_b",
      accountHash: acct,
      gl: "eg",
      hl: "ar",
      normalizedQuery: norm,
    });

    await saveCachedSerperAutocomplete(keyOrgA, {
      seedKeyword: norm,
      normalizedQuery: norm,
      locationCode: 2818,
      gl: "eg",
      hl: "ar",
      suggestions: [
        { value: "إنشاء ملاعب صناعية", type: "QUERY", relevance: 1200 },
      ],
      fetchedAt: "2026-11-26T00:00:00.000Z",
      source: "serper",
      fromCache: false,
    });

    expect((await getCachedSerperAutocomplete(keyOrgA))?.fromCache).toBe(true);
    expect(await getCachedSerperAutocomplete(keyOrgB)).toBeNull();

    // Concurrent deduplication -> 1 execution
    let calls = 0;
    const [r1, r2] = await Promise.all([
      deduplicateSerperRequest(keyOrgB, async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return "ok";
      }),
      deduplicateSerperRequest(keyOrgB, async () => {
        calls += 1;
        return "ok";
      }),
    ]);
    expect(r1).toBe("ok");
    expect(r2).toBe("ok");
    expect(calls).toBe(1);

    // Budget exhaustion & release
    const res1 = await reserveSerperCredits({
      organizationId: "org_a",
      accountHash: acct,
      operationType: "autocomplete_lookup",
      requestFingerprint: keyOrgA,
      creditSettings: {
        dailyLimit: 1,
        monthlyLimit: 10,
        maxRequestsPerAction: 1,
      },
    });
    await expect(
      reserveSerperCredits({
        organizationId: "org_a",
        accountHash: acct,
        operationType: "autocomplete_lookup",
        requestFingerprint: keyOrgA,
        creditSettings: {
          dailyLimit: 1,
          monthlyLimit: 10,
          maxRequestsPerAction: 1,
        },
      }),
    ).rejects.toBeInstanceOf(SerperQuotaError);

    await releaseSerperReservation(res1.id);
    const spendAfterRelease = await getOrganizationSerperSpendAsync("org_a");
    expect(spendAfterRelease.dailyReserved).toBe(0);

    const res2 = await reserveSerperCredits({
      organizationId: "org_a",
      accountHash: acct,
      operationType: "autocomplete_lookup",
      requestFingerprint: keyOrgA,
      creditSettings: {
        dailyLimit: 1,
        monthlyLimit: 10,
        maxRequestsPerAction: 1,
      },
    });
    await commitSerperReservation({
      reservation: res2,
      summary: "Autocomplete test",
    });
    const spendAfterCommit = await getOrganizationSerperSpendAsync("org_a");
    expect(spendAfterCommit.dailySpent).toBe(1);

    // Single-use confirmation token
    const token = await issueSerperConfirmationToken({
      organizationId: "org_a",
      projectId: "proj_1",
      accountHash: acct,
      operationType: "autocomplete_lookup",
      requestHash: "hash1",
      estimatedCost: 1,
    });
    await verifyAndConsumeSerperConfirmationToken({
      token,
      organizationId: "org_a",
      projectId: "proj_1",
      accountHash: acct,
      operationType: "autocomplete_lookup",
      requestHash: "hash1",
    });
    await expect(
      verifyAndConsumeSerperConfirmationToken({
        token,
        organizationId: "org_a",
        projectId: "proj_1",
        accountHash: acct,
        operationType: "autocomplete_lookup",
        requestHash: "hash1",
      }),
    ).rejects.toThrow(/already used|already consumed/);
  });
});
