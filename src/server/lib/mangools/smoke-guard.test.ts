import { describe, expect, it } from "vitest";
import {
  MANGOOLS_STAGE_A_HTTP_LIMITS,
  analyzeOrganicAuthorityEvidence,
  createMangoolsStageAGuardFetch,
  type MangoolsRawItemTimestampMeta,
} from "../mangools/smoke-guard";
import type { MangoolsCompetitorMetric } from "../mangools/types";
import {
  resolveMangoolsMarket,
  resolveMangoolsPlatformId,
} from "../mangools/markets";

const MANGOOLS_ORIGIN = "https://api.mangools.com";
/** Canonical KSA smoke target: Saudi Arabia (2682), Arabic (1019), desktop (1). */
const KSA_KEYWORD = "عشب صناعي";
const KSA_LOCATION_ID = "2682";
const KSA_LANGUAGE_ID = "1019";
const KSA_PLATFORM_ID = "1";
const AUTH_URL = `${MANGOOLS_ORIGIN}/v3/kwfinder/requests`;
const LIMITS_URL = `${MANGOOLS_ORIGIN}/v3/kwfinder/limits`;

function serpsUrl(params: Record<string, string>): string {
  return `${MANGOOLS_ORIGIN}/v3/kwfinder/serps?${new URLSearchParams(params).toString()}`;
}

function canonicalSerpsUrl(): string {
  return serpsUrl({
    kw: KSA_KEYWORD,
    location_id: KSA_LOCATION_ID,
    language_id: KSA_LANGUAGE_ID,
    platform_id: KSA_PLATFORM_ID,
    page: "0",
  });
}

function buildCompetitorMetric(
  overrides: Partial<MangoolsCompetitorMetric>,
): MangoolsCompetitorMetric {
  return {
    rank: 0,
    url: "",
    title: "",
    domain: "",
    description: "",
    pa: null,
    da: null,
    cf: null,
    tf: null,
    lps: null,
    ev: null,
    links: null,
    refDomains: null,
    refIps: null,
    fbShares: null,
    ...overrides,
  };
}

/** Canonical happy-path serps payload (SYNTHETIC shape, KSA desktop scope). */
export const KSA_SERPS_PAYLOAD = {
  status: "success",
  rkID: "rk-ksa-smoke-1",
  totalResults: 0,
  searchIntent: null,
  serpFeaturesImpact: 40,
  kwOpps: ["opportunity-one", "opportunity-two"],
  data: { searchIntent: "informational" },
  serp: {
    kw: KSA_KEYWORD,
    location_id: 2682,
    language_id: 1019,
    platform_id: 1,
    rank: 21,
    content_types: ["ecommerce"],
    items: [
      {
        rank: 1,
        url: "https://turf-ksa.example/artificial-grass",
        title: "عشب صناعي رياضي",
        domain: "turf-ksa.example",
        description: "وصف",
        type: "ORGANIC",
        m: {
          moz: { ts: 1800001000 },
          majestic: { ts: 1800002000 },
          rank: { ts: 1800003000 },
          fb: { ts: 1800004000 },
        },
      },
      { rank: 2, url: "https://grass-example-sa.example", type: "ORGANIC" },
      { rank: 3, url: "not a valid url", type: "ORGANIC" },
    ],
  },
};

/** Second variant payload exercising the remaining metadata states. */
export const KSA_STATE_VARIANT_PAYLOAD = {
  status: "success",
  searchIntent: "   ",
  kwOpps: [],
  serpFeatures: 42,
  contentTypes: { organic: 3 },
  serp: {
    kw: KSA_KEYWORD,
    location_id: 2682,
    language_id: 1019,
    platform_id: 1,
    rank: 21,
    results: [],
  },
};

const LIMITS_PAYLOAD = {
  "reqs-per-short-period": 3,
  highestPlan: "free",
  platformPlan: "free",
  upgraded_account: false,
  api_quota: { limit: 100, remaining: 99, reset: "2026-12-02T00:00:00Z" },
  permanent_credits: { serps: 99 },
  pools: { serps: { limit: 100, remaining: 99, reset_in_seconds: 86400 } },
};

type StubFetchOptions = {
  serpsPayload?: unknown;
  serpsStatus?: number;
  failSerpsWith?: Error;
};

/** Pure in-memory stub: mirrors the three authorized endpoints, zero network. */
function createStubFetch(options: StubFetchOptions = {}): {
  fetch: typeof fetch;
  dispatchedUrls: string[];
  dispatchCount: () => number;
} {
  const dispatchedUrls: string[] = [];
  const stubFetch: typeof fetch = async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    dispatchedUrls.push(url);
    if (url.startsWith(`${MANGOOLS_ORIGIN}/v3/kwfinder/requests`)) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.startsWith(`${MANGOOLS_ORIGIN}/v3/kwfinder/limits`)) {
      return new Response(JSON.stringify(LIMITS_PAYLOAD), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.startsWith(`${MANGOOLS_ORIGIN}/v3/kwfinder/serps`)) {
      if (options.failSerpsWith) throw options.failSerpsWith;
      return new Response(
        JSON.stringify(options.serpsPayload ?? KSA_SERPS_PAYLOAD),
        {
          status: options.serpsStatus ?? 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }
    throw new Error(`unexpected stub dispatch in offline test: ${url}`);
  };
  return {
    fetch: stubFetch,
    dispatchedUrls,
    dispatchCount: () => dispatchedUrls.length,
  };
}

function createKsaGuard(
  baseFetch: typeof fetch,
): ReturnType<typeof createMangoolsStageAGuardFetch> {
  return createMangoolsStageAGuardFetch({
    expectedKeyword: KSA_KEYWORD,
    locationCode: 2682,
    languageCode: "ar",
    platform: "desktop",
    baseFetch,
  });
}

describe("Mangools Stage A smoke guard (Phase 3C, offline tests only)", () => {
  it("exposes the Stage A HTTP limit constants", () => {
    expect(MANGOOLS_STAGE_A_HTTP_LIMITS).toEqual({
      maxTotalRequests: 5,
      maxAuthRequests: 1,
      maxLimitsRequests: 3,
      maxSerpRequests: 1,
      maxRetries: 0,
    });
  });

  it("resolves the canonical KSA market/platform via markets.ts (2682, ar->1019, desktop->1)", () => {
    const market = resolveMangoolsMarket(2682, "ar");
    expect(market.locationId).toBe(2682);
    expect(market.languageId).toBe(1019);
    expect(market.countryCode).toBe("SA");
    expect(resolveMangoolsPlatformId("desktop")).toBe(1);
    expect(resolveMangoolsPlatformId("mobile")).toBe(2);
    // Same canonical values the guard derives (exported markets helpers only).
    expect(KSA_SERPS_PAYLOAD.serp.location_id).toBe(2682);
    expect(KSA_SERPS_PAYLOAD.serp.language_id).toBe(1019);
    expect(KSA_SERPS_PAYLOAD.serp.platform_id).toBe(1);
  });

  it("dispatches the exact 5-request happy path (1 auth + 3 limits + 1 serp) and blocks after lock()", async () => {
    const stub = createStubFetch();
    const guard = createKsaGuard(stub.fetch);

    const authRes = await guard.fetch(AUTH_URL);
    expect(authRes.status).toBe(200);
    const limitsRes = await guard.fetch(LIMITS_URL);
    expect(limitsRes.status).toBe(200);
    await guard.fetch(LIMITS_URL);
    await guard.fetch(LIMITS_URL);
    const serpsRes = await guard.fetch(canonicalSerpsUrl());
    expect(serpsRes.status).toBe(200);

    expect(stub.dispatchCount()).toBe(5);
    expect(guard.getCounts()).toEqual({
      total: 5,
      auth: 1,
      limits: 3,
      serp: 1,
      blockedPreDispatch: 0,
    });
    const serpsEntry = guard
      .getTrace()
      .find(
        (entry) =>
          entry.category === "serp" && entry.stage === "upstream_dispatched",
      );
    expect(serpsEntry?.origFetchInvoked).toBe(true);
    expect(serpsEntry?.httpStatus).toBe(200);
    expect(serpsEntry?.durationMs).toBeGreaterThanOrEqual(0);
    expect(
      serpsEntry?.sanitizedQuery
        ? new URLSearchParams(serpsEntry.sanitizedQuery).get("kw")
        : null,
    ).toBe(KSA_KEYWORD);
    expect(serpsEntry?.sanitizedQuery).not.toMatch(
      /access[-_]?token|api[_-]?key/i,
    );

    // The immediate post-lookup lock forbids EVERY later HTTP attempt.
    guard.lock();
    await expect(guard.fetch(AUTH_URL)).rejects.toThrow(
      /^STAGE-A GUARD BLOCKED/,
    );
    expect(guard.getCounts()).toEqual({
      total: 5,
      auth: 1,
      limits: 3,
      serp: 1,
      blockedPreDispatch: 1,
    });
    expect(stub.dispatchCount()).toBe(5);
    const lastTraceEntry = guard.getTrace().at(-1);
    expect(lastTraceEntry?.stage).toBe("pre_dispatch_guard_blocked");
    expect(lastTraceEntry?.origFetchInvoked).toBe(false);
    expect(lastTraceEntry?.reason).toBe("guard_locked");
  });

  it("blocks pre-dispatch for disallowed origins (e.g. SE Ranking, Serper) with zero transport dispatch", async () => {
    for (const disallowedOrigin of [
      "https://api.seranking.com",
      "https://google.serper.dev",
    ]) {
      const stub = createStubFetch();
      const guard = createKsaGuard(stub.fetch);
      await expect(
        guard.fetch(`${disallowedOrigin}/v3/kwfinder/limits`),
      ).rejects.toThrow(/STAGE-A GUARD BLOCKED/);
      expect(stub.dispatchCount()).toBe(0);
      const blocked = guard.getTrace()[0];
      expect(blocked.stage).toBe("pre_dispatch_guard_blocked");
      expect(blocked.origFetchInvoked).toBe(false);
      expect(blocked.reason).toContain("disallowed_origin");
      expect(guard.getCounts().blockedPreDispatch).toBe(1);
      expect(guard.getCounts().limits).toBe(0);
    }
  });

  it("blocks pre-dispatch for keyword/scope mismatches against the canonical KSA lookup", async () => {
    const cases: Array<{ url: string; reasonPart: string }> = [
      {
        url: serpsUrl({
          kw: "أعشاب طبية",
          location_id: KSA_LOCATION_ID,
          language_id: KSA_LANGUAGE_ID,
          platform_id: KSA_PLATFORM_ID,
          page: "0",
        }),
        reasonPart: "mismatched_query_parameter:kw",
      },
      {
        url: serpsUrl({
          kw: KSA_KEYWORD,
          location_id: "2818",
          language_id: KSA_LANGUAGE_ID,
          platform_id: KSA_PLATFORM_ID,
          page: "0",
        }),
        reasonPart: "mismatched_query_parameter:location_id",
      },
      {
        url: serpsUrl({
          kw: KSA_KEYWORD,
          location_id: KSA_LOCATION_ID,
          language_id: "1021",
          platform_id: KSA_PLATFORM_ID,
          page: "0",
        }),
        reasonPart: "mismatched_query_parameter:language_id",
      },
      {
        url: serpsUrl({
          kw: KSA_KEYWORD,
          location_id: KSA_LOCATION_ID,
          language_id: KSA_LANGUAGE_ID,
          platform_id: "0",
          page: "0",
        }),
        reasonPart: "mismatched_query_parameter:platform_id",
      },
      {
        url: serpsUrl({
          kw: KSA_KEYWORD,
          location_id: KSA_LOCATION_ID,
          language_id: KSA_LANGUAGE_ID,
          platform_id: "2",
          page: "0",
        }),
        reasonPart: "mismatched_query_parameter:platform_id",
      },
      {
        url: serpsUrl({
          kw: KSA_KEYWORD,
          location_id: KSA_LOCATION_ID,
          language_id: KSA_LANGUAGE_ID,
          platform_id: KSA_PLATFORM_ID,
          page: "1",
        }),
        reasonPart: "mismatched_query_parameter:page",
      },
      {
        url: serpsUrl({
          kw: KSA_KEYWORD,
          location_id: KSA_LOCATION_ID,
          language_id: KSA_LANGUAGE_ID,
          platform_id: KSA_PLATFORM_ID,
          page: "0",
          extra: "1",
        }),
        reasonPart: "unexpected_query_parameter:extra",
      },
      {
        url: serpsUrl({
          location_id: KSA_LOCATION_ID,
          language_id: KSA_LANGUAGE_ID,
          platform_id: KSA_PLATFORM_ID,
          page: "0",
        }),
        reasonPart: "missing_query_parameter:kw",
      },
    ];
    for (const testCase of cases) {
      const stub = createStubFetch();
      const guard = createKsaGuard(stub.fetch);
      await expect(guard.fetch(testCase.url)).rejects.toThrow(
        /STAGE-A GUARD BLOCKED/,
      );
      expect(stub.dispatchCount()).toBe(0);
      const blocked = guard.getTrace()[0];
      expect(blocked.stage).toBe("pre_dispatch_guard_blocked");
      expect(blocked.origFetchInvoked).toBe(false);
      expect(blocked.reason).toBe(testCase.reasonPart);
      expect(guard.getCounts()).toEqual({
        total: 0,
        auth: 0,
        limits: 0,
        serp: 0,
        blockedPreDispatch: 1,
      });
    }
  });

  it("allows only the three authorized kwfinder endpoints and the GET method", async () => {
    const stub = createStubFetch();
    const guard = createKsaGuard(stub.fetch);
    await expect(
      guard.fetch(canonicalSerpsUrl(), { method: "POST" }),
    ).rejects.toThrow(/STAGE-A GUARD BLOCKED/);
    await expect(
      guard.fetch(`${MANGOOLS_ORIGIN}/v3/kwfinder/gap-analysis`),
    ).rejects.toThrow(/STAGE-A GUARD BLOCKED/);
    await expect(
      guard.fetch(`${MANGOOLS_ORIGIN}/v3/linkminer/links`),
    ).rejects.toThrow(/STAGE-A GUARD BLOCKED/);
    const trace = guard.getTrace();
    expect(trace[0].reason).toBe("method_not_allowed:POST");
    expect(trace[1].reason).toBe(
      "endpoint_not_allowed:/v3/kwfinder/gap-analysis",
    );
    expect(trace[2].reason).toBe("endpoint_not_allowed:/v3/linkminer/links");
    for (const entry of trace.slice(0, 3)) {
      expect(entry.stage).toBe("pre_dispatch_guard_blocked");
      expect(entry.origFetchInvoked).toBe(false);
    }
    // The remaining authorized budget still works (auth + limits).
    expect((await guard.fetch(AUTH_URL)).status).toBe(200);
    expect((await guard.fetch(LIMITS_URL)).status).toBe(200);
    expect(guard.getCounts()).toEqual({
      total: 2,
      auth: 1,
      limits: 1,
      serp: 0,
      blockedPreDispatch: 3,
    });
    expect(stub.dispatchCount()).toBe(2);
  });

  it("enforces the 5-request total cap exactly", async () => {
    const stub = createStubFetch();
    const guard = createKsaGuard(stub.fetch);
    await guard.fetch(AUTH_URL);
    await guard.fetch(LIMITS_URL);
    await guard.fetch(LIMITS_URL);
    await guard.fetch(LIMITS_URL);
    await guard.fetch(canonicalSerpsUrl());
    expect(stub.dispatchCount()).toBe(5);
    await expect(guard.fetch(AUTH_URL)).rejects.toThrow(
      /STAGE-A GUARD BLOCKED/,
    );
    const blocked = guard.getTrace().at(-1);
    expect(blocked?.origFetchInvoked).toBe(false);
    expect(blocked?.reason).toBe("total_request_cap_exhausted");
    expect(stub.dispatchCount()).toBe(5);
    expect(guard.getCounts()).toEqual({
      total: 5,
      auth: 1,
      limits: 3,
      serp: 1,
      blockedPreDispatch: 1,
    });
  });

  it("enforces the 1-serp and 3-limits category caps before the total cap binds", async () => {
    const stub = createStubFetch();
    const guard = createKsaGuard(stub.fetch);
    await guard.fetch(AUTH_URL);
    await guard.fetch(canonicalSerpsUrl());
    await expect(guard.fetch(canonicalSerpsUrl())).rejects.toThrow(
      /STAGE-A GUARD BLOCKED/,
    );
    const firstBlocked = guard.getTrace().at(-1);
    expect(firstBlocked?.origFetchInvoked).toBe(false);
    expect(firstBlocked?.reason).toBe("serp_request_cap_exhausted");
    expect(guard.getCounts()).toEqual({
      total: 2,
      auth: 1,
      limits: 0,
      serp: 1,
      blockedPreDispatch: 1,
    });
    expect(stub.dispatchCount()).toBe(2);

    // Separate guard: the 4th /limits attempt trips the category cap at total=4.
    const limitsStub = createStubFetch();
    const limitsGuard = createKsaGuard(limitsStub.fetch);
    await limitsGuard.fetch(AUTH_URL);
    await limitsGuard.fetch(LIMITS_URL);
    await limitsGuard.fetch(LIMITS_URL);
    await limitsGuard.fetch(LIMITS_URL);
    await expect(limitsGuard.fetch(LIMITS_URL)).rejects.toThrow(
      /STAGE-A GUARD BLOCKED/,
    );
    const limitsBlocked = limitsGuard.getTrace().at(-1);
    expect(limitsBlocked?.origFetchInvoked).toBe(false);
    expect(limitsBlocked?.reason).toBe("limits_request_cap_exhausted");
    // The single serp slot is still usable afterwards (total becomes exactly 5).
    expect((await limitsGuard.fetch(canonicalSerpsUrl())).status).toBe(200);
    expect(limitsGuard.getCounts()).toEqual({
      total: 5,
      auth: 1,
      limits: 3,
      serp: 1,
      blockedPreDispatch: 1,
    });
    expect(limitsStub.dispatchCount()).toBe(5);
  });

  it("keeps the zero-retries invariant: no dispatch after an upstream 5xx", async () => {
    const stub = createStubFetch({ serpsStatus: 503 });
    const guard = createKsaGuard(stub.fetch);
    await guard.fetch(AUTH_URL);
    const serpsResponse = await guard.fetch(canonicalSerpsUrl());
    expect(serpsResponse.status).toBe(503);
    expect(guard.getCounts()).toEqual({
      total: 2,
      auth: 1,
      limits: 0,
      serp: 1,
      blockedPreDispatch: 0,
    });
    const serpsEntry = guard.getTrace().at(-1);
    expect(serpsEntry?.stage).toBe("upstream_dispatched");
    expect(serpsEntry?.origFetchInvoked).toBe(true);
    expect(serpsEntry?.httpStatus).toBe(503);
    expect(serpsEntry?.reason).toBe("upstream_http_503");
    // The retried attempt is blocked BEFORE dispatch (zero retries invariant).
    await expect(guard.fetch(LIMITS_URL)).rejects.toThrow(
      /STAGE-A GUARD BLOCKED/,
    );
    const blocked = guard.getTrace().at(-1);
    expect(blocked?.origFetchInvoked).toBe(false);
    expect(blocked?.reason).toContain("zero_retries");
    expect(stub.dispatchCount()).toBe(2);
    expect(guard.getCounts().blockedPreDispatch).toBe(1);
  });

  it("keeps the zero-retries invariant: no dispatch after an upstream network failure", async () => {
    const stub = createStubFetch({
      failSerpsWith: new TypeError("fetch failed"),
    });
    const guard = createKsaGuard(stub.fetch);
    await guard.fetch(AUTH_URL);
    await expect(guard.fetch(canonicalSerpsUrl())).rejects.toThrow(TypeError);
    const serpsEntry = guard.getTrace().at(-1);
    expect(serpsEntry?.stage).toBe("upstream_dispatched");
    expect(serpsEntry?.origFetchInvoked).toBe(true);
    expect(serpsEntry?.httpStatus).toBeNull();
    expect(serpsEntry?.reason).toBe("upstream_error:TypeError");
    await expect(guard.fetch(canonicalSerpsUrl())).rejects.toThrow(
      /STAGE-A GUARD BLOCKED/,
    );
    const blocked = guard.getTrace().at(-1);
    expect(blocked?.stage).toBe("pre_dispatch_guard_blocked");
    expect(blocked?.origFetchInvoked).toBe(false);
    expect(stub.dispatchCount()).toBe(2);
    expect(guard.getCounts()).toEqual({
      total: 2,
      auth: 1,
      limits: 0,
      serp: 1,
      blockedPreDispatch: 1,
    });
  });

  it("inspects serps metadata structure transiently with top-level precedence (no payload retention)", async () => {
    const stub = createStubFetch();
    const guard = createKsaGuard(stub.fetch);
    await guard.fetch(AUTH_URL);
    await guard.fetch(canonicalSerpsUrl());

    const report = guard.getMetadataStructureReport();
    expect(report).not.toBeNull();
    expect(report?.rawPayloadRetained).toBe(false);
    expect(report?.fields).toHaveLength(6);
    const byField = new Map(
      report?.fields.map((field) => [field.field, field]),
    );

    const totalResults = byField.get("totalResults");
    expect(totalResults?.topLevel).toEqual({
      camelCase: "present",
      snakeCase: "missing",
    });
    expect(totalResults?.data).toEqual({
      camelCase: "missing",
      snakeCase: "missing",
    });
    expect(totalResults?.serp).toEqual({
      camelCase: "missing",
      snakeCase: "missing",
    });
    expect(totalResults?.precedence).toBe("top_level");
    expect(totalResults?.topLevelOverridesNested).toBe(false);

    const searchIntent = byField.get("searchIntent");
    expect(searchIntent?.topLevel.camelCase).toBe("null");
    expect(searchIntent?.data.camelCase).toBe("present");
    expect(searchIntent?.precedence).toBe("top_level");
    expect(searchIntent?.topLevelOverridesNested).toBe(true);

    const serpFeaturesImpact = byField.get("serpFeaturesImpact");
    expect(serpFeaturesImpact?.topLevel.camelCase).toBe("present");
    expect(serpFeaturesImpact?.precedence).toBe("top_level");

    const kwOpps = byField.get("kwOpps");
    expect(kwOpps?.topLevel.camelCase).toBe("present");
    expect(kwOpps?.precedence).toBe("top_level");

    const serpFeatures = byField.get("serpFeatures");
    expect(serpFeatures?.topLevel.camelCase).toBe("missing");
    expect(serpFeatures?.data.camelCase).toBe("missing");
    expect(serpFeatures?.serp.camelCase).toBe("missing");
    expect(serpFeatures?.precedence).toBe("none");

    const contentTypes = byField.get("contentTypes");
    expect(contentTypes?.serp.snakeCase).toBe("present");
    expect(contentTypes?.serp.camelCase).toBe("missing");
    expect(contentTypes?.precedence).toBe("serp");
    expect(contentTypes?.topLevelOverridesNested).toBe(false);

    expect(report?.serpMetadataStatus).toEqual({
      searchIntent: "null",
      serpFeatures: "missing",
      serpFeaturesImpact: "present",
      contentTypes: "present",
      kwOpps: "present",
      totalResults: "present",
    });

    const rawItemTimestamps = guard.getRawItemTimestamps();
    expect(rawItemTimestamps).toHaveLength(3);
    expect(rawItemTimestamps[0]).toEqual({
      rank: 1,
      url: "https://turf-ksa.example/artificial-grass",
      mozTs: 1800001000,
      majesticTs: 1800002000,
      rankTs: 1800003000,
      fbTs: 1800004000,
    });
    expect(rawItemTimestamps[1]).toEqual({
      rank: 2,
      url: "https://grass-example-sa.example",
      mozTs: null,
      majesticTs: null,
      rankTs: null,
      fbTs: null,
    });
    expect(rawItemTimestamps[2].rank).toBe(3);
    expect(rawItemTimestamps[2].url).toBe("not a valid url");

    // Transient inspection must NOT retain raw payload structures: structured
    // scalars (per-rank timestamps incl. the returned URL) only.
    const guardPublicState = JSON.stringify({
      report,
      timestamps: rawItemTimestamps,
      trace: guard.getTrace(),
      counts: guard.getCounts(),
    });
    expect(guardPublicState).not.toContain("rk-ksa-smoke-1");
    expect(guardPublicState).not.toContain("ORGANIC");
    expect(guardPublicState).not.toContain("informational");
    expect(guardPublicState).not.toContain("opportunity-one");
  });

  it("classifies empty and unknown-shape metadata states", async () => {
    const stub = createStubFetch({ serpsPayload: KSA_STATE_VARIANT_PAYLOAD });
    const guard = createKsaGuard(stub.fetch);
    await guard.fetch(AUTH_URL);
    await guard.fetch(canonicalSerpsUrl());

    const byField = new Map(
      guard
        .getMetadataStructureReport()
        ?.fields.map((field) => [field.field, field]),
    );
    expect(byField.get("searchIntent")?.topLevel.camelCase).toBe("empty");
    expect(byField.get("kwOpps")?.topLevel.camelCase).toBe("empty");
    expect(byField.get("serpFeatures")?.topLevel.camelCase).toBe(
      "unknown_shape",
    );
    expect(byField.get("serpFeatures")?.precedence).toBe("top_level");
    expect(byField.get("contentTypes")?.topLevel.camelCase).toBe("present");
    expect(byField.get("serpFeaturesImpact")?.precedence).toBe("none");
    expect(byField.get("totalResults")?.precedence).toBe("none");
    expect(guard.getMetadataStructureReport()?.serpMetadataStatus).toEqual({
      searchIntent: "empty",
      kwOpps: "empty",
      serpFeatures: "unknown_shape",
      contentTypes: "present",
      serpFeaturesImpact: "missing",
      totalResults: "missing",
    });
  });

  it("analyzeOrganicAuthorityEvidence separates specific-page from root URLs, keeps 0 vs null, counts duplicates", () => {
    const competitorMetrics: MangoolsCompetitorMetric[] = [
      buildCompetitorMetric({
        rank: 1,
        url: "https://turf-ksa.example/artificial-grass",
        domain: "turf-ksa.example",
        pa: 28,
        da: 31,
        lps: 24,
        links: 120,
        refDomains: 45,
        refIps: 41,
        tf: 17,
        cf: 22,
        metricTimestamps: { mozTs: 1, majesticTs: 2, rankTs: 3, fbTs: 4 },
      }),
      buildCompetitorMetric({
        rank: 2,
        url: "https://turf-ksa.example",
        domain: "turf-ksa.example",
        pa: 0,
        da: 12,
        lps: null,
        links: 0,
        refDomains: null,
        refIps: 0,
        tf: null,
        cf: 0,
      }),
      buildCompetitorMetric({
        rank: 3,
        url: "",
        domain: "",
        pa: 9,
        da: 9,
        lps: 3,
        links: 2,
        refDomains: 1,
        refIps: 1,
        tf: 1,
        cf: 1,
      }),
      buildCompetitorMetric({
        rank: 4,
        url: "not a valid url",
        domain: "",
        pa: 5,
        da: 5,
        lps: 1,
        links: 1,
        refDomains: 0,
        refIps: 0,
        tf: 0,
        cf: 0,
      }),
      buildCompetitorMetric({
        rank: 5,
        url: "https://artificial-grass-sa.example/%D8%B9%D8%B4%D8%A8",
        domain: "artificial-grass-sa.example",
        pa: 0,
        da: 0,
        lps: 0,
        links: 0,
        refDomains: 0,
        refIps: 0,
        tf: 0,
        cf: 0,
      }),
    ];
    const rawItemTimestamps: MangoolsRawItemTimestampMeta[] = [
      {
        rank: 1,
        url: "https://turf-ksa.example/artificial-grass",
        mozTs: 1,
        majesticTs: 2,
        rankTs: 3,
        fbTs: 4,
      },
    ];
    const analysis = analyzeOrganicAuthorityEvidence(
      competitorMetrics,
      rawItemTimestamps,
    );

    expect(analysis.rows).toHaveLength(5);
    expect(analysis.rows[0]).toMatchObject({
      rank: 1,
      urlKind: "specific_page_url",
      authorityScope: "url",
      canonicalUrl: "https://turf-ksa.example/artificial-grass",
      pa: 28,
      metricTimestamps: { mozTs: 1, majesticTs: 2, rankTs: 3, fbTs: 4 },
    });
    expect(analysis.rows[1]).toMatchObject({
      rank: 2,
      urlKind: "root_url",
      authorityScope: "domain_or_uncertain_scope",
      canonicalUrl: "https://turf-ksa.example/",
    });
    expect(analysis.rows[2]).toMatchObject({
      rank: 3,
      urlKind: "missing_or_invalid",
      authorityScope: "missing_or_invalid",
      canonicalUrl: null,
    });
    expect(analysis.rows[3]).toMatchObject({
      rank: 4,
      urlKind: "missing_or_invalid",
      authorityScope: "missing_or_invalid",
    });
    expect(analysis.rows[4]).toMatchObject({
      rank: 5,
      urlKind: "specific_page_url",
      authorityScope: "url",
    });

    expect(analysis.rawItemTimestamps).toEqual(rawItemTimestamps);
    expect(analysis.summary).toMatchObject({
      organicRowCount: 5,
      uniqueCanonicalUrlCount: 3,
      duplicateUrlCount: 2,
      specificPageUrlCount: 2,
      rootUrlCount: 1,
      missingOrInvalidUrlCount: 2,
    });

    // Numeric 0 preserved distinct from null, strictly among specific-page rows.
    expect(analysis.summary.specificPageCoverage.pa).toEqual({
      nonNullCount: 2,
      zeroCount: 1,
    });
    expect(analysis.summary.specificPageCoverage.lps).toEqual({
      nonNullCount: 2,
      zeroCount: 1,
    });
    expect(analysis.summary.specificPageCoverage.links).toEqual({
      nonNullCount: 2,
      zeroCount: 1,
    });
    expect(analysis.summary.specificPageCoverage.refDomains).toEqual({
      nonNullCount: 2,
      zeroCount: 1,
    });
    expect(analysis.summary.rootUrlCoverage.pa).toEqual({
      nonNullCount: 1,
      zeroCount: 1,
    });
    // `null` is never folded into zero counts (lps/refDomains are null on the root row).
    expect(analysis.summary.rootUrlCoverage.lps).toEqual({
      nonNullCount: 0,
      zeroCount: 0,
    });
    expect(analysis.summary.rootUrlCoverage.refDomains).toEqual({
      nonNullCount: 0,
      zeroCount: 0,
    });
  });

  it("analyzeOrganicAuthorityEvidence treats missing raw item timestamps as absent", () => {
    const analysis = analyzeOrganicAuthorityEvidence([
      buildCompetitorMetric({
        rank: 1,
        url: "https://example.page/landing",
        domain: "example.page",
        pa: 1,
        da: 2,
        cf: 3,
        tf: 4,
        lps: 5,
        ev: 6,
        links: 7,
        refDomains: 8,
        refIps: 9,
        fbShares: null,
      }),
    ]);
    expect(analysis.rawItemTimestamps).toBeNull();
    expect(analysis.rows[0].metricTimestamps).toBeNull();
  });
});
