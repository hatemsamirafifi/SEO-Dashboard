import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  BrightDataKgrCountProvider,
  buildBrightDataGoogleSearchUrl,
  parseBrightDataFullJsonResponse,
  redactBrightDataSecrets,
  validateBrightDataRequestPayload,
} from "./provider";

function loadSanitizedFixture(name: string): string {
  return readFileSync(join(process.cwd(), "docs/kgr/fixtures", name), "utf8");
}

function makeGeneralOverridePayload(
  generalOverrides: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return JSON.stringify({
    general: {
      query: "allintitle:تكلفة إنشاء ملعب خماسي",
      detected_query: "allintitle:تكلفة إنشاء ملعب خماسي",
      results_cnt: 20,
      language: "ar",
      country_code: "EG",
      country: "مصر",
      mobile: false,
      ...generalOverrides,
    },
    organic: [],
    ...extra,
  });
}

describe("Bright Data KGR provider adapter", () => {
  it("parses sanitized pilot Full JSON fixtures cleanly as medium confidence", () => {
    const egRaw = loadSanitizedFixture("brightdata-eg-3.json");
    const egRes = parseBrightDataFullJsonResponse({
      httpStatus: 200,
      rawText: egRaw,
      keyword: "تكلفة إنشاء ملعب خماسي",
      outboundQuery: "allintitle:تكلفة إنشاء ملعب خماسي",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
      observedAt: "2026-12-07T15:08:17.264Z",
    });
    expect(egRes.status).toBe("AVAILABLE");
    expect(egRes.allintitleCount).toBe(63);
    expect(egRes.confidence).toBe("medium");

    // Recognizes Saudi ar-SA locale variant
    const saRaw = loadSanitizedFixture("brightdata-sa-2.json");
    const saRes = parseBrightDataFullJsonResponse({
      httpStatus: 200,
      rawText: saRaw,
      keyword: "تكلفة إنشاء ملعب كرة قدم في السعودية",
      outboundQuery: "allintitle:تكلفة إنشاء ملعب كرة قدم في السعودية",
      countryCode: "sa",
      locationCode: 2682,
      languageCode: "ar",
      observedAt: "2026-12-07T15:08:20.156Z",
    });
    expect(saRes.status).toBe("AVAILABLE");
    expect(saRes.allintitleCount).toBe(318);
    expect(saRes.provenance?.languageCode).toBe("ar-SA");
  });

  it("rejects empty HTTP 200 body (supp-eg-3 live edge case) as UNVERIFIED_COUNT", () => {
    const res = parseBrightDataFullJsonResponse({
      httpStatus: 200,
      rawText: "",
      keyword: "نجيل صناعي للحوائط",
      outboundQuery: "allintitle:نجيل صناعي للحوائط",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
      observedAt: "2026-12-07T15:11:06.000Z",
    });
    expect(res.status).toBe("UNVERIFIED_COUNT");
    expect(res.allintitleCount).toBeNull();
    expect(res.reason).toBe("EMPTY_HTTP_200_BODY");
    expect(res.nonChargeEvidence).toBe(false);
  });

  it("rejects missing general object, missing results_cnt, malformed JSON, and Light JSON", () => {
    const base = {
      httpStatus: 200,
      keyword: "تكلفة إنشاء ملعب خماسي",
      outboundQuery: "allintitle:تكلفة إنشاء ملعب خماسي",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
      observedAt: "2026-12-07T15:00:00.000Z",
    };

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: JSON.stringify({ organic: [{ rank: 1 }] }),
      }).status,
    ).toBe("UNVERIFIED_COUNT");

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: JSON.stringify({
          general: {
            query: "allintitle:تكلفة إنشاء ملعب خماسي",
            detected_query: "allintitle:تكلفة إنشاء ملعب خماسي",
            language: "ar",
            country_code: "EG",
            mobile: false,
            is_empty: true,
          },
          organic: [],
        }),
      }).status,
    ).toBe("MISSING_ALLINTITLE_COUNT");

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: "<html>blocked</html>",
      }).reason,
    ).toBe("MALFORMED_JSON");

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: JSON.stringify({
          general: { search_type: "light", query: "allintitle:x" },
          organic: Array.from({ length: 10 }, () => ({ rank: 1 })),
        }),
      }).reason,
    ).toBe("LIGHT_JSON_UNSUPPORTED");
  });

  it("rejects query rewriting, detected_query drift, spelling correction, and incompatible locales", () => {
    const makePayload = makeGeneralOverridePayload;

    const base = {
      httpStatus: 200,
      keyword: "تكلفة إنشاء ملعب خماسي",
      outboundQuery: "allintitle:تكلفة إنشاء ملعب خماسي",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
      observedAt: "2026-12-07T15:00:00.000Z",
    };

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: makePayload({ query: "تكلفة إنشاء ملعب خماسي" }),
      }).status,
    ).toBe("QUERY_MISMATCH");

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: makePayload({ detected_query: "allintitle:ملعب خماسي" }),
      }).status,
    ).toBe("QUERY_MISMATCH");

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: makePayload({}, { spelling: { auto_corrected_text: "x" } }),
      }).status,
    ).toBe("QUERY_MISMATCH");

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: makePayload({ language: "en" }),
      }).status,
    ).toBe("MARKET_MISMATCH");

    expect(
      parseBrightDataFullJsonResponse({
        ...base,
        rawText: makePayload({ country_code: "SA", country: "السعودية" }),
      }).status,
    ).toBe("MARKET_MISMATCH");
  });

  it("handles HTTP 400, 401, 403, 429, 500, and timeout without retries", async () => {
    const bad400 = loadSanitizedFixture("brightdata-supp-400-validation.json");
    const r400 = parseBrightDataFullJsonResponse({
      httpStatus: 400,
      rawText: bad400,
      keyword: "لاندسكيب",
      outboundQuery: "allintitle:لاندسكيب",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
      observedAt: "2026-12-07T15:00:00.000Z",
    });
    expect(r400.status).toBe("PROVIDER_ERROR");
    expect(r400.nonChargeEvidence).toBe(true);

    const mockFetch = vi.fn<typeof fetch>();
    const provider = new BrightDataKgrCountProvider({
      apiKey: "bd-secret-key",
      zone: "serp_api1",
      fetchImpl: mockFetch,
    });

    for (const [code, expected] of [
      [401, "AUTH_REQUIRED"],
      [403, "AUTH_REQUIRED"],
      [429, "RATE_LIMITED"],
      [500, "PROVIDER_ERROR"],
    ] as const) {
      mockFetch.mockResolvedValueOnce(new Response("err", { status: code }));
      const res = await provider.fetchAllintitleCount({
        keyword: "لاندسكيب",
        countryCode: "eg",
        locationCode: 2818,
        languageCode: "ar",
      });
      expect(res.status).toBe(expected);
      expect(res.httpStatus).toBe(code);
    }
    expect(mockFetch).toHaveBeenCalledTimes(4); // 0 automatic retries

    // Timeout
    const timeoutErr = new Error("timed out");
    timeoutErr.name = "TimeoutError";
    mockFetch.mockRejectedValueOnce(timeoutErr);
    const tRes = await provider.fetchAllintitleCount({
      keyword: "لاندسكيب",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(tRes.status).toBe("PROVIDER_ERROR");
    expect(tRes.reason).toBe("REQUEST_TIMEOUT");
  });

  it("validates payload locally before dispatch, preserves Arabic URL q-first, and redacts secrets", async () => {
    const built = buildBrightDataGoogleSearchUrl({
      keyword: "إنشاء ملاعب صناعية",
      countryCode: "eg",
      languageCode: "ar",
    });
    expect(built.outboundQuery).toBe("allintitle:إنشاء ملاعب صناعية");
    expect(built.targetUrl.startsWith("https://www.google.com/search?q=")).toBe(
      true,
    );

    expect(
      validateBrightDataRequestPayload({
        apiKey: "k",
        zone: "bad zone!",
        keyword: "x",
        countryCode: "eg",
        languageCode: "ar",
      }).ok,
    ).toBe(false);

    const mockFetch = vi.fn<typeof fetch>();
    const provider = new BrightDataKgrCountProvider({
      apiKey: "secret",
      zone: "invalid zone",
      fetchImpl: mockFetch,
    });
    const res = await provider.fetchAllintitleCount({
      keyword: "لاندسكيب",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
    });
    expect(res.status).toBe("PROVIDER_ERROR");
    expect(mockFetch).not.toHaveBeenCalled();

    const redacted = JSON.stringify(
      redactBrightDataSecrets(
        {
          Authorization: "Bearer supersecret123",
          hl_deadbeef: { request_id: "hl_deadbeef_999" },
          email: "ops@example.com",
        },
        ["supersecret123"],
      ),
    );
    expect(redacted).not.toContain("supersecret123");
    expect(redacted).not.toContain("hl_deadbeef");
    expect(redacted).not.toContain("ops@example.com");
  });

  it("never invokes fetch with class instance as `this` (workerd Illegal invocation regression)", async () => {
    const egRaw = loadSanitizedFixture("brightdata-eg-3.json");
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(egRaw, { status: 200 }));

    function strictWorkerdFetch(
      this: unknown,
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError(
          "Illegal invocation: function called with incorrect `this` reference.",
        );
      }
      return mockFetch(input, init);
    }

    const provider = new BrightDataKgrCountProvider({
      apiKey: "bd-secret-key",
      zone: "serp_api1",
      fetchImpl: strictWorkerdFetch as typeof fetch,
    });

    const res = await provider.fetchAllintitleCount({
      keyword: "تكلفة إنشاء ملعب خماسي",
      countryCode: "eg",
      locationCode: 2818,
      languageCode: "ar",
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(res.status).toBe("AVAILABLE");
    expect(res.allintitleCount).toBe(63);
  });
});
