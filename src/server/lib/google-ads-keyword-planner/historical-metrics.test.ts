import { afterEach, describe, expect, it } from "vitest";
import {
  KeywordPlannerError,
  KeywordPlannerValidationError,
  computeKeywordPlannerAccountHash,
} from "./types";
import {
  buildGenerateHistoricalMetricsBody,
  computeLatestCompleteMonthsRange,
  resolveTargetGeoAndLanguage,
} from "./historical-metrics";
import { normalizeHistoricalMetricsResponse } from "./normalize";
import {
  KEYWORD_PLANNER_CUSTOMER_VERIFICATION_QUERY,
  KeywordPlannerClient,
  assertKeywordPlannerEndpointAllowed,
} from "./client";
import {
  SMS_VALIDATION_KEYWORDS,
  buildIndependentSmsPlannerValidationSpec,
} from "./validation-spec";

type CapturedRequest = { url: string; init: RequestInit };

function fetchCapture(
  response: () => Response,
  requests: CapturedRequest[],
): typeof fetch {
  return (async (url: unknown, init: unknown) => {
    requests.push({ url: String(url), init: init as RequestInit });
    return response();
  }) as typeof fetch;
}

const date = (iso: string) => new Date(iso);

describe("computeLatestCompleteMonthsRange (strictly complete months)", () => {
  it("excludes the current incomplete month on a normal day", () => {
    const range = computeLatestCompleteMonthsRange(
      date("2026-11-29T10:00:00Z"),
    );
    expect(range.start).toEqual({ year: 2025, month: 11 });
    expect(range.end).toEqual({ year: 2026, month: 10 });
  });

  it("rolls over correctly at January", () => {
    const range = computeLatestCompleteMonthsRange(
      date("2026-01-15T00:00:00Z"),
    );
    expect(range.start).toEqual({ year: 2025, month: 1 });
    expect(range.end).toEqual({ year: 2025, month: 12 });
  });

  it("rolls over correctly at December (current incomplete = 2026-12)", () => {
    const range = computeLatestCompleteMonthsRange(
      date("2026-12-31T23:59:59Z"),
    );
    expect(range.start).toEqual({ year: 2025, month: 12 });
    expect(range.end).toEqual({ year: 2026, month: 11 });
  });

  it("defaults to 12 and clamps months [1, 48]", () => {
    const five = computeLatestCompleteMonthsRange(
      date("2026-11-29T00:00:00Z"),
      5,
    );
    expect(five.start).toEqual({ year: 2026, month: 6 });
    const one = computeLatestCompleteMonthsRange(
      date("2026-11-29T00:00:00Z"),
      0,
    );
    expect(one.start).toEqual({ year: 2026, month: 10 });
    const fifty = computeLatestCompleteMonthsRange(
      date("2026-11-29T00:00:00Z"),
      50,
    );
    expect(fifty.start).toEqual({ year: 2022, month: 11 });
  });
});

describe("resolveTargetGeoAndLanguage (fail-closed market mapping)", () => {
  it("maps Egypt 2818 + Arabic to the v26 resource names", () => {
    expect(resolveTargetGeoAndLanguage(2818, "ar")).toEqual({
      locationCode: 2818,
      languageCode: "ar",
      regionName: "Egypt",
      geoTargetResourceName: "geoTargetConstants/2818",
      languageResourceName: "languageConstants/1019",
      localCurrencyCode: "EGP",
    });
  });

  it("maps the remaining supported markets", () => {
    expect(resolveTargetGeoAndLanguage(2682, "en")?.languageResourceName).toBe(
      "languageConstants/1000",
    );
    expect(resolveTargetGeoAndLanguage(2784, "ar")?.localCurrencyCode).toBe(
      "AED",
    );
    expect(resolveTargetGeoAndLanguage(2840, "en")?.localCurrencyCode).toBe(
      "USD",
    );
    expect(resolveTargetGeoAndLanguage(2826, "en")?.localCurrencyCode).toBe(
      "GBP",
    );
  });

  it("returns null for unknown locations or languages (never guesses US/English)", () => {
    expect(resolveTargetGeoAndLanguage(9999, "ar")).toBeNull();
    expect(resolveTargetGeoAndLanguage(2818, "xx")).toBeNull();
    expect(resolveTargetGeoAndLanguage(1234, "de")).toBeNull();
  });
});

describe("buildGenerateHistoricalMetricsBody (v26 SMS batch wire payload)", () => {
  const smsKeywords = [...SMS_VALIDATION_KEYWORDS];
  const dateRange = {
    start: { year: 2025, month: 11 },
    end: { year: 2026, month: 10 },
  };

  it("builds the exact Egypt / Arabic / GOOGLE_SEARCH body", () => {
    const body = buildGenerateHistoricalMetricsBody({
      keywords: smsKeywords,
      locationCode: 2818,
      languageCode: "ar",
      network: "GOOGLE_SEARCH",
      dateRange,
    });
    expect(body.keywords).toHaveLength(4);
    // Arabic spelling differences survive verbatim (إنشاء vs انشاء).
    expect(body.keywords[0]).toBe("إنشاء ملاعب صناعية");
    expect(body.keywords[1]).toBe("شركة انشاء ملاعب صناعية");
    expect(body.keywords[2]).toBe("انشاء ملعب كرة قدم صناعي");
    expect(body.keywords[3]).toBe("ملاعب كرة قدم صغيرة");
    expect(body.geoTargetConstants).toEqual(["geoTargetConstants/2818"]);
    expect(body.language).toBe("languageConstants/1019");
    expect(body.keywordPlanNetwork).toBe("GOOGLE_SEARCH");
    expect(body.historicalMetricsOptions).toEqual({
      includeAverageCpc: true,
      yearMonthRange: {
        start: { year: 2025, month: "NOVEMBER" },
        end: { year: 2026, month: "OCTOBER" },
      },
    });
    // The historical metrics endpoint has no paging fields — none may appear.
    expect(Object.keys(body)).not.toContain("pageSize");
    expect(Object.keys(body)).not.toContain("pageToken");
    expect("pageSize" in body.historicalMetricsOptions).toBe(false);
  });

  it("preserves Arabic variants that normalize identically in Latin but are distinct in Arabic", () => {
    // "إنشاء" vs "انشاء" are NOT the same submitted key; only whitespace/Latin case collapse.
    const body = buildGenerateHistoricalMetricsBody({
      keywords: [
        "  إنشاء ملعب   صناعي ",
        "إنشاء ملعب صناعي ",
        "InCreate Playground",
      ],
      locationCode: 2818,
      languageCode: "ar",
      network: "GOOGLE_SEARCH",
      dateRange,
    });
    expect(body.keywords).toEqual(["إنشاء ملعب صناعي", "InCreate Playground"]);
  });

  it("fails closed on unsupported markets", () => {
    expect(() =>
      buildGenerateHistoricalMetricsBody({
        keywords: smsKeywords,
        locationCode: 9999,
        languageCode: "ar",
        network: "GOOGLE_SEARCH",
        dateRange,
      }),
    ).toThrow(KeywordPlannerValidationError);
  });

  it("matches the prepared offline validation spec", () => {
    const spec = buildIndependentSmsPlannerValidationSpec({
      now: date("2026-11-29T00:00:00Z"),
    });
    expect(spec.keywords).toEqual(smsKeywords);
    expect(spec.locationCode).toBe(2818);
    expect(spec.languageCode).toBe("ar");
    expect(spec.network).toBe("GOOGLE_SEARCH");
    expect(spec.includeAverageCpc).toBe(true);
    expect(spec.dateRange).toEqual(
      computeLatestCompleteMonthsRange(date("2026-11-29T00:00:00Z")),
    );
    expect(spec.requiredExplicitInputs).toEqual({
      customerId: true,
      billingCurrencyCode: true,
      grantAccountId: true,
      grantUserId: true,
    });
  });
});

const accountHashPromise = computeKeywordPlannerAccountHash({
  customerId: "1234567890",
  loginCustomerId: null,
  grantAccountId: "grant-1",
});
const accountHashPromise2 = computeKeywordPlannerAccountHash({
  customerId: "1234567891",
  loginCustomerId: null,
  grantAccountId: "grant-1",
});

function responseFixture(overrides: Record<string, unknown> = {}) {
  return {
    results: [
      {
        text: "انشاء ملعب كرة قدم صناعي",
        closeVariants: ["إنشاء ملعب كرة قدم صناعي"],
        keywordMetrics: {
          avgMonthlySearches: "210",
          competition: "MEDIUM",
          competitionIndex: "57",
          averageCpcMicros: "1750000",
          lowTopOfPageBidMicros: "900000",
          highTopOfPageBidMicros: "3100000",
          monthlySearchVolumes: [
            { year: "2025", month: "NOVEMBER", monthlySearches: "180" },
            { year: "2025", month: "DECEMBER", monthlySearches: "0" },
            { year: "2026", month: "JANUARY" },
          ],
          ...overrides,
        },
      },
      {
        text: "ملاعب كرة قدم صغيرة",
        keywordMetrics: {
          competition: "UNSPECIFIED",
          monthlySearchVolumes: [
            { year: "2025", month: "NOVEMBER", monthlySearches: "0" },
          ],
        },
      },
      {
        text: "شركة انشاء ملاعب صناعية",
        keywordMetrics: { competition: "UNKNOWN" },
      },
    ],
  };
}

type NormalizationContextOverride = Partial<
  Awaited<Parameters<typeof normalizeHistoricalMetricsResponse>[1]>
>;

async function normalizeContext(
  overrides: NormalizationContextOverride = {},
  raw: unknown = responseFixture(),
) {
  return normalizeHistoricalMetricsResponse(raw, {
    submittedKeywords: [
      "انشاء ملعب كرة قدم صناعي",
      "إنشاء ملعب كرة قدم صناعي",
      "شركة انشاء ملاعب صناعية",
      "ملاعب كرة قدم صغيرة",
      "إنشاء ملاعب صناعية",
    ],
    accountHash: await accountHashPromise,
    network: "GOOGLE_SEARCH",
    locationCode: 2818,
    languageCode: "ar",
    dateRange: {
      start: { year: 2025, month: 11 },
      end: { year: 2026, month: 10 },
    },
    currencyCode: "AED",
    marketCurrencyCode: "EGP",
    providerTimestamp: "2026-11-29T12:00:00.000Z",
    ...overrides,
  });
}

describe("normalizeHistoricalMetricsResponse (currency, grouping, zero/null preservation)", () => {
  it("keeps the customer billing currency AED and warns on the Egypt market mismatch", async () => {
    const result = await normalizeContext();
    expect(result.currencyCode).toBe("AED");
    expect(result.marketCurrencyMismatchWarning).toBe(true);
    // Never fabricated: currency is a real result-level field, and no
    // observation invents a second (EGP) currency of its own.
    for (const observation of result.keywords) {
      expect("currencyCode" in observation).toBe(false);
    }
  });

  it("does not warn when the customer currency matches the market", async () => {
    const result = await normalizeContext({
      currencyCode: "EGP",
      marketCurrencyCode: "EGP",
    });
    expect(result.marketCurrencyMismatchWarning).toBe(false);
  });

  it("groups close variants under one deterministic sharedMeasurementId", async () => {
    const result = await normalizeContext();
    const group = result.groups.find(
      (g) => g.canonicalKeyword === "انشاء ملعب كرة قدم صناعي",
    );
    expect(group).toBeDefined();
    expect(group?.submittedKeywords.toSorted()).toEqual(
      ["إنشاء ملعب كرة قدم صناعي", "انشاء ملعب كرة قدم صناعي"].toSorted(),
    );
    expect(group?.closeVariants).toEqual(["إنشاء ملعب كرة قدم صناعي"]);
    const first = result.keywords.find(
      (k) => k.submittedKeyword === "انشاء ملعب كرة قدم صناعي",
    );
    const second = result.keywords.find(
      (k) => k.submittedKeyword === "إنشاء ملعب كرة قدم صناعي",
    );
    expect(first?.sharedMeasurementId).toBe(second?.sharedMeasurementId);
    // Deterministic across runs, sensitive to account/market/date range.
    const again = await normalizeContext();
    expect(
      again.groups.find(
        (g) => g.canonicalKeyword === "انشاء ملعب كرة قدم صناعي",
      )?.sharedMeasurementId,
    ).toBe(first?.sharedMeasurementId);
    const other = await normalizeHistoricalMetricsResponse(responseFixture(), {
      submittedKeywords: ["انشاء ملعب كرة قدم صناعي"],
      accountHash: await accountHashPromise2,
      network: "GOOGLE_SEARCH",
      locationCode: 2818,
      languageCode: "ar",
      dateRange: {
        start: { year: 2025, month: 11 },
        end: { year: 2026, month: 10 },
      },
      currencyCode: "AED",
      marketCurrencyCode: "EGP",
    });
    expect(other.keywords[0]?.sharedMeasurementId).not.toBe(
      first?.sharedMeasurementId,
    );
  });

  it("preserves numeric 0 and null (searches, CPC, competition index, missing buckets)", async () => {
    const result = await normalizeContext();
    const main = result.keywords.find(
      (k) => k.submittedKeyword === "انشاء ملعب كرة قدم صناعي",
    );
    expect(main).toBeDefined();
    expect(main?.avgMonthlySearches).toBe(210);
    expect(main?.competitionIndex).toBe(57);
    expect(main?.competition).toBe("MEDIUM");
    expect(main?.averageCpcMicros).toBe(1750000);
    expect(main?.averageCpc).toBeCloseTo(1.75, 10);
    expect(main?.lowTopOfPageBidMicros).toBe(900000);
    expect(main?.lowTopOfPageBid).toBeCloseTo(0.9, 10);
    expect(main?.highTopOfPageBidMicros).toBe(3100000);
    expect(main?.highTopOfPageBid).toBeCloseTo(3.1, 10);
    expect(main?.monthlySearchVolumes).toEqual([
      { year: 2025, month: 11, searches: 180 },
      { year: 2025, month: 12, searches: 0 },
      // Missing bucket stays null — never coerced to 0.
      { year: 2026, month: 1, searches: null },
    ]);
    const tiny = result.keywords.find(
      (k) => k.submittedKeyword === "ملاعب كرة قدم صغيرة",
    );
    expect(tiny?.competition).toBeNull(); // UNSPECIFIED -> null
    expect(tiny?.monthlySearchVolumes?.[0]?.searches).toBe(0); // genuine zero preserved
    const noMetrics = result.keywords.find(
      (k) => k.submittedKeyword === "شركة انشاء ملاعب صناعية",
    );
    expect(noMetrics?.competition).toBeNull(); // UNKNOWN -> null
    expect(noMetrics?.averageCpc).toBeNull();
    expect(noMetrics?.avgMonthlySearches).toBeNull();
  });

  it("never substitutes Average CPC from top-of-page bid ranges", async () => {
    const raw = responseFixture();
    const metrics = (
      raw.results as Array<{ keywordMetrics?: Record<string, unknown> }>
    )[0].keywordMetrics as Record<string, unknown>;
    delete metrics.averageCpcMicros;
    const result = await normalizeContext({}, raw);
    const main = result.keywords.find(
      (k) => k.submittedKeyword === "انشاء ملعب كرة قدم صناعي",
    );
    expect(main?.averageCpc).toBeNull();
    expect(main?.averageCpcMicros).toBeNull();
    // Bids are still faithfully reported as bid ranges, not as CPC.
    expect(main?.lowTopOfPageBid).toBeCloseTo(0.9, 10);
    expect(main?.highTopOfPageBid).toBeCloseTo(3.1, 10);
  });

  it("keeps competition strictly advertising and never invents an organic KD field", async () => {
    const result = await normalizeContext();
    for (const observation of result.keywords) {
      expect("keywordDifficulty" in observation).toBe(false);
      expect(["LOW", "MEDIUM", "HIGH", null]).toContain(
        observation.competition,
      );
      expect(
        observation.competitionIndex === null ||
          (observation.competitionIndex >= 0 &&
            observation.competitionIndex <= 100),
      ).toBe(true);
    }
  });

  it("preserves Arabic spelling differences in submitted lookup keys", async () => {
    const result = await normalizeContext();
    const hamzaVersion = result.keywords.find(
      (k) => k.submittedKeyword === "إنشاء ملعب كرة قدم صناعي",
    );
    const plainVersion = result.keywords.find(
      (k) => k.submittedKeyword === "انشاء ملعب كرة قدم صناعي",
    );
    expect(hamzaVersion).toBeDefined();
    expect(plainVersion).toBeDefined();
    expect(hamzaVersion?.submittedKeyword).not.toBe(
      plainVersion?.submittedKeyword,
    );
  });

  it("keeps un-returned submissions as explicit no-data observations", async () => {
    const result = await normalizeContext();
    const missing = result.keywords.find(
      (k) => k.submittedKeyword === "إنشاء ملاعب صناعية",
    );
    expect(missing).toBeDefined();
    expect(missing?.wasReturnedByProvider).toBe(false);
    expect(missing?.avgMonthlySearches).toBeNull();
    expect(missing?.monthlySearchVolumes).toEqual([]);
  });

  it("drops malformed rows instead of inventing data", async () => {
    const raw = {
      results: [
        { text: "kw-ok", keywordMetrics: { avgMonthlySearches: "10" } },
        { text: "kw-bad-index", keywordMetrics: { competitionIndex: "9001" } },
        {
          text: "kw-bad-month",
          keywordMetrics: {
            monthlySearchVolumes: [
              { year: "2025", month: "SMARCH", monthlySearches: "1" },
            ],
          },
        },
      ],
    };
    const result = await normalizeContext(
      { submittedKeywords: ["kw-ok", "kw-bad-index", "kw-bad-month"] },
      raw,
    );
    expect(
      result.keywords
        .filter((k) => k.wasReturnedByProvider)
        .map((k) => k.canonicalKeyword),
    ).toEqual(["kw-ok"]);
    // Malformed rows become explicit no-data submissions, never invented data.
    for (const submission of ["kw-bad-index", "kw-bad-month"]) {
      const missing = result.keywords.find(
        (k) => k.submittedKeyword === submission,
      );
      expect(missing?.wasReturnedByProvider).toBe(false);
      expect(missing?.avgMonthlySearches).toBeNull();
    }
  });
});

describe("KeywordPlannerClient (endpoint allowlist, header policy, zero retries)", () => {
  it("rejects campaign/mutate/ad_group endpoints with a validation error", () => {
    expect(() =>
      assertKeywordPlannerEndpointAllowed(
        "/v26/customers/1234567890/googleAds:mutate",
      ),
    ).toThrow(KeywordPlannerValidationError);
    expect(() =>
      assertKeywordPlannerEndpointAllowed(
        "/v26/customers/1234567890/googleAds:search",
      ),
    ).not.toThrow();
    expect(() =>
      assertKeywordPlannerEndpointAllowed(
        "/v26/customers/1234567890:generateKeywordHistoricalMetrics",
      ),
    ).not.toThrow();
    expect(() =>
      assertKeywordPlannerEndpointAllowed(
        "/v26/customers/1234567890/campaigns:list",
      ),
    ).toThrow(KeywordPlannerValidationError);
    expect(() =>
      assertKeywordPlannerEndpointAllowed(
        "/v26/customers/1234567890/googleAds:searchStream",
      ),
    ).toThrow(KeywordPlannerValidationError);
  });

  it("sends the exact URL, bearer auth, JSON content type, login-customer-id, and NO developer-token", async () => {
    const requests: CapturedRequest[] = [];
    const client = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () =>
          new Response(
            JSON.stringify({
              results: [
                { customer: { id: "1234567890", currencyCode: "EGP" } },
              ],
            }),
            {
              headers: { "content-type": "application/json" },
            },
          ),
        requests,
      ),
    });
    const row = await client.verifyCustomerAccount({
      customerId: "1234567890",
      loginCustomerId: "9876543210",
      accessToken: "token-abc",
    });
    expect(row).toEqual({
      id: "1234567890",
      descriptiveName: null,
      currencyCode: "EGP",
      timeZone: null,
      testAccount: false,
      manager: false,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search",
    );
    const headers = new Headers(requests[0]?.init.headers as HeadersInit);
    expect(headers.get("Authorization")).toBe("Bearer token-abc");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("login-customer-id")).toBe("9876543210");
    expect(headers.get("developer-token")).toBeNull();
    expect(requests[0]?.init.body).toContain(
      KEYWORD_PLANNER_CUSTOMER_VERIFICATION_QUERY,
    );
    expect(requests[0]?.init.body).not.toContain("pageSize");
  });

  it("is a single-attempt transport: 429 / 5xx / network errors never retry", async () => {
    const attempts429: CapturedRequest[] = [];
    const client429 = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () => new Response("{}", { status: 429 }),
        attempts429,
      ),
    });
    await expect(
      client429.verifyCustomerAccount({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerQuotaError",
      billingOutcome: "uncertain",
      ambiguousBilling: true,
      status: 429,
    });
    expect(attempts429).toHaveLength(1);

    const attempts500: CapturedRequest[] = [];
    const client500 = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () => new Response("{}", { status: 503 }),
        attempts500,
      ),
    });
    await expect(
      client500.verifyCustomerAccount({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
      }),
    ).rejects.toMatchObject({ billingOutcome: "uncertain", status: 503 });
    expect(attempts500).toHaveLength(1);

    const attempts403: CapturedRequest[] = [];
    // Plain `{}` body without GoogleAdsFailure or request-id: dispatched but
    // unproven → conservative worst-case hold (never released).
    const client403 = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () => new Response("{}", { status: 403 }),
        attempts403,
      ),
    });
    await expect(
      client403.verifyCustomerAccount({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerAuthError",
      billingOutcome: "uncertain",
      ambiguousBilling: true,
    });
    expect(attempts403).toHaveLength(1);

    const attemptsNetwork: CapturedRequest[] = [];
    const clientNetwork = new KeywordPlannerClient({
      fetchFn: fetchCapture(() => {
        throw new TypeError("fetch failed");
      }, attemptsNetwork),
    });
    await expect(
      clientNetwork.verifyCustomerAccount({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
      }),
    ).rejects.toMatchObject({ billingOutcome: "uncertain" });
    expect(attemptsNetwork).toHaveLength(1);
  });

  it("commits (consumed) errors that carry GoogleAdsFailure or an HTTP request-id", async () => {
    const envelope = {
      error: {
        code: 400,
        message: "Invalid keyword.",
        details: [
          {
            "@type":
              "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
            errors: [
              {
                errorCode: {},
                message: "keyword is invalid",
                requestId: "req-abc-123",
              },
            ],
          },
        ],
      },
    };
    const requests400: CapturedRequest[] = [];
    const client400 = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () => new Response(JSON.stringify(envelope), { status: 400 }),
        requests400,
      ),
    });
    await expect(
      client400.generateKeywordHistoricalMetrics({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
        body: {},
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerValidationError",
      billingOutcome: "consumed",
      ambiguousBilling: false,
      status: 400,
      googleRequestId: "req-abc-123",
    });

    // Array-shaped envelope `[{ error: { ... } }]` with structured errors too.
    const requests403: CapturedRequest[] = [];
    const arrayEnvelope = [
      {
        error: {
          code: 403,
          details: [
            {
              "@type":
                "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure",
              errors: [{ errorCode: {}, message: "authorization failure" }],
            },
          ],
        },
      },
    ];
    const client403 = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () => new Response(JSON.stringify(arrayEnvelope), { status: 403 }),
        requests403,
      ),
    });
    await expect(
      client403.verifyCustomerAccount({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerAuthError",
      billingOutcome: "consumed",
    });

    // Bare `request-id` header alone is proof Google Ads processed the call.
    const requests401: CapturedRequest[] = [];
    const client401 = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () =>
          new Response("{}", {
            status: 401,
            headers: { "request-id": "hdr-req-9" },
          }),
        requests401,
      ),
    });
    await expect(
      client401.verifyCustomerAccount({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
      }),
    ).rejects.toMatchObject({
      billingOutcome: "consumed",
      googleRequestId: "hdr-req-9",
    });
  });

  it("classifies proven pre-dispatch guard failures as released", async () => {
    // Endpoint allowlist refusal before any fetch.
    const requests: CapturedRequest[] = [];
    const client = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () => new Response("{}", { status: 200 }),
        requests,
      ),
    });
    await expect(
      client.generateKeywordHistoricalMetrics({
        customerId: "badpath",
        loginCustomerId: null,
        accessToken: "t",
        body: {} as Record<string, unknown>,
      }),
    ).rejects.toMatchObject({ billingOutcome: "released" });
    expect(requests).toHaveLength(0);

    // Caller aborted BEFORE dispatch: released.
    const abortedRequests: CapturedRequest[] = [];
    const abortedClient = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () => new Response("{}", { status: 200 }),
        abortedRequests,
      ),
    });
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      abortedClient.generateKeywordHistoricalMetrics({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
        body: {},
        signal: preAborted.signal,
      }),
    ).rejects.toMatchObject({ billingOutcome: "released" });
    expect(abortedRequests).toHaveLength(0);
  });

  it("carries dispatch evidence on 2xx results and classifies timeouts as uncertain", async () => {
    const requests: CapturedRequest[] = [];
    const client = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () =>
          new Response(
            JSON.stringify({ results: [{ text: "kw", keywordMetrics: {} }] }),
            {
              status: 200,
              headers: { "request-id": "req-2xx-1" },
            },
          ),
        requests,
      ),
    });
    const result = await client.generateKeywordHistoricalMetrics({
      customerId: "1234567890",
      loginCustomerId: null,
      accessToken: "t",
      body: {},
    });
    expect(result.googleRequestId).toBe("req-2xx-1");
    expect(typeof result.durationMs).toBe("number");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.status).toBe(200);

    const timeoutClient = new KeywordPlannerClient({
      timeoutMs: 20,
      fetchFn: ((url: unknown, init: unknown) =>
        new Promise<Response>((_, reject) => {
          const signal = (init as RequestInit).signal as AbortSignal;
          signal.addEventListener(
            "abort",
            () => reject(new Error("The operation was aborted")),
            { once: true },
          );
        })) as unknown as typeof fetch,
    });
    await expect(
      timeoutClient.verifyCustomerAccount({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerError",
      billingOutcome: "uncertain",
      ambiguousBilling: true,
    });
  });

  it("treats a 2xx non-JSON body as consumed (dispatched and answered by Google)", async () => {
    const requests: CapturedRequest[] = [];
    const client = new KeywordPlannerClient({
      fetchFn: fetchCapture(
        () => new Response("<html>unexpected</html>", { status: 200 }),
        requests,
      ),
    });
    await expect(
      client.verifyCustomerAccount({
        customerId: "1234567890",
        loginCustomerId: null,
        accessToken: "t",
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerValidationError",
      billingOutcome: "consumed",
      ambiguousBilling: false,
    });
    expect(requests).toHaveLength(1);
  });

  it("fails closed in E2E mode before any fetch attempt", async () => {
    Reflect.set(import.meta.env, "VITE_E2E_KEYWORD_FIXTURES", "1");
    try {
      const requests: CapturedRequest[] = [];
      const client = new KeywordPlannerClient({
        fetchFn: fetchCapture(
          () => new Response("{}", { status: 200 }),
          requests,
        ),
      });
      await expect(
        client.verifyCustomerAccount({
          customerId: "1234567890",
          loginCustomerId: null,
          accessToken: "t",
        }),
      ).rejects.toMatchObject({
        name: "KeywordPlannerValidationError",
        billingOutcome: "released",
      });
      expect(requests).toHaveLength(0);
    } finally {
      Reflect.deleteProperty(import.meta.env, "VITE_E2E_KEYWORD_FIXTURES");
    }
  });

  it("keeps ambiguousBilling consistent with billingOutcome === uncertain", () => {
    const uncertain = new KeywordPlannerError("x", {
      billingOutcome: "uncertain",
    });
    const consumed = new KeywordPlannerError("x", {
      billingOutcome: "consumed",
    });
    const released = new KeywordPlannerError("x");
    const legacy = new KeywordPlannerError("x", { ambiguousBilling: true });
    expect(uncertain.billingOutcome).toBe("uncertain");
    expect(uncertain.ambiguousBilling).toBe(true);
    expect(consumed.billingOutcome).toBe("consumed");
    expect(consumed.ambiguousBilling).toBe(false);
    expect(released.billingOutcome).toBe("released");
    expect(released.ambiguousBilling).toBe(false);
    expect(legacy.billingOutcome).toBe("uncertain");
    expect(legacy.ambiguousBilling).toBe(true);
  });
});

afterEach(() => {
  Reflect.deleteProperty(import.meta.env, "VITE_E2E_KEYWORD_FIXTURES");
});
