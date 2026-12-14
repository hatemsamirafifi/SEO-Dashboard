import { describe, expect, it, vi } from "vitest";
import { estimateCreditCost } from "./credits";
import { seRankingSubscriptionSchema } from "./schemas";
import {
  createSeRankingEntitlementPreflightGuardFetch,
  DEFAULT_SERANKING_PREFLIGHT_BASE_URL,
  SERANKING_PREFLIGHT_HTTP_LIMITS,
  SeRankingPreflightBlockedError,
} from "./preflight-guard";

const SUBSCRIPTION_PAYLOAD = {
  subscription_info: {
    status: "active",
    units_limit: 10000,
    units_left: 528,
  },
  extra_entitlement_field: "keep-me",
};

function createStubFetch(
  response: () => Response | Promise<Response> = () =>
    new Response(JSON.stringify(SUBSCRIPTION_PAYLOAD), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
) {
  const baseFetch = vi.fn(
    async (..._args: Parameters<typeof fetch>): Promise<Response> => {
      return await response();
    },
  );
  return { baseFetch };
}

const ALLOWED_URL = `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}${SERANKING_PREFLIGHT_HTTP_LIMITS.allowedPath}`;

/** Resolves the captured first-argument URL of the stubbed base fetch (no casts). */
function capturedArgUrl(arg: Parameters<typeof fetch>[0] | undefined): URL {
  if (arg === undefined) throw new Error("stub fetch was never called");
  if (typeof arg === "string") return new URL(arg);
  if (arg instanceof URL) return arg;
  return new URL(arg.url);
}

describe("SERANKING_PREFLIGHT_HTTP_LIMITS", () => {
  it("hard-codes a single free request to /v1/account/subscription with zero retries and zero credits", () => {
    expect(SERANKING_PREFLIGHT_HTTP_LIMITS).toEqual({
      maxTotalRequests: 1,
      maxCredits: 0,
      maxRetries: 0,
      allowedPath: "/v1/account/subscription",
    });
    // The entitlement check is free: no credits can ever be spent preflight.
    expect(estimateCreditCost("account_subscription")).toBe(0);
  });
});

describe("createSeRankingEntitlementPreflightGuardFetch — allowed request", () => {
  it("dispatches exactly one GET /v1/account/subscription and captures a scrubbed, schema-parsed entitlement snapshot", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });

    const response = await guard.fetch(ALLOWED_URL, {
      headers: { Authorization: "Token test-secret-api-key" },
    });
    expect(response.ok).toBe(true);

    // The caller's original body is still readable exactly once, and parses
    // through the same subscription schema the client uses.
    const callerBody = seRankingSubscriptionSchema.parse(await response.json());
    expect(callerBody.units_left).toBe(528);

    expect(baseFetch).toHaveBeenCalledTimes(1);
    const calledUrl = capturedArgUrl(baseFetch.mock.calls[0]?.[0]);
    expect(`${calledUrl.origin}${calledUrl.pathname}`).toBe(ALLOWED_URL);

    const snapshot = guard.getEntitlementSnapshot();
    expect(snapshot?.httpStatus).toBe(200);
    expect(snapshot?.topLevelKeys).toEqual(
      expect.arrayContaining(["subscription_info", "extra_entitlement_field"]),
    );
    expect(snapshot?.parsed?.units_left).toBe(528);
    expect(snapshot?.parsed?.status).toBe("active");
    expect(snapshot?.parsedError).toBeNull();

    const counts = guard.getCounts();
    expect(counts).toEqual({
      total: 1,
      dispatched: 1,
      blockedPreDispatch: 0,
      blockedAfterLock: 0,
      latchedFailures: 0,
    });
    const entry = guard.getTrace()[0];
    expect(entry).toMatchObject({
      index: 0,
      stage: "upstream_dispatched",
      origFetchInvoked: true,
      method: "GET",
      path: "/v1/account/subscription",
      httpStatus: 200,
    });
    expect(entry.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("scrubs secret-like values from the snapshot but preserves entitlement fields", async () => {
    const payloadWithSecrets = {
      ...SUBSCRIPTION_PAYLOAD,
      Authorization: "Token leaked-value",
      apiKey: "abcdef0123456789",
      api_key: "second-key",
      secret: "top-secret",
      password: "hunter2",
      subscription_info: {
        ...SUBSCRIPTION_PAYLOAD.subscription_info,
        access_token: "tok-123",
      },
    };
    const { baseFetch } = createStubFetch(
      () => new Response(JSON.stringify(payloadWithSecrets), { status: 200 }),
    );
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });
    await guard.fetch(ALLOWED_URL);

    const snapshot = guard.getEntitlementSnapshot();
    expect(snapshot?.scrubbedSecretKeys).toEqual(
      expect.arrayContaining([
        "Authorization",
        "apiKey",
        "api_key",
        "secret",
        "password",
      ]),
    );
    const scrubbed = snapshot?.scrubbedBody as Record<string, unknown>;
    expect(scrubbed.Authorization).toBe("[scrubbed]");
    expect(scrubbed.apiKey).toBe("[scrubbed]");
    expect(scrubbed.secret).toBe("[scrubbed]");
    expect(scrubbed.extra_entitlement_field).toBe("keep-me");
    const info = scrubbed.subscription_info as Record<string, unknown>;
    expect(info.units_left).toBe(528);
    expect(info.access_token).toBe("[scrubbed]");
    // Scrubbed VALUES (not just names) never survive into the snapshot.
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("leaked-value");
    expect(serialized).not.toContain("abcdef0123456789");
    // Schema parse ran against the raw body (entitlement fields intact).
    expect(snapshot?.parsed?.units_left).toBe(528);
  });

  it("never logs Authorization headers, API keys, or credential material in the trace", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });
    try {
      await guard.fetch(ALLOWED_URL, {
        headers: { Authorization: "Token super-secret-key" },
      });
    } catch {
      // Even on failure the trace must stay sanitized.
    }
    // Blocked attempts too.
    try {
      await guard.fetch(
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/backlinks/authority`,
        {
          method: "POST",
          headers: { Authorization: "Token super-secret-key" },
        },
      );
    } catch {
      // Expected: cap exhausted.
    }
    const serializedTrace = JSON.stringify(guard.getTrace());
    expect(serializedTrace).not.toContain("Token");
    expect(serializedTrace).not.toContain("super-secret-key");
    expect(serializedTrace).not.toContain("Authorization");
    const trace = guard.getTrace();
    expect(
      trace.every(
        (entry) => !entry.origFetchInvoked || entry.httpStatus === 200,
      ),
    ).toBe(true);
  });
});

describe("createSeRankingEntitlementPreflightGuardFetch — pre-dispatch blocking", () => {
  it("blocks every non-entitlement path BEFORE calling baseFetch", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });

    const blockedTargets: Array<[string, RequestInit | undefined, string]> = [
      // POST/GET variants: POST entries hit the method gate, GET entries the
      // exact-path gate — both BEFORE any dispatch.
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/backlinks/authority`,
        { method: "POST" },
        "preflight_method_blocked_not_get",
      ],
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/backlinks/authority`,
        undefined,
        "preflight_path_blocked_not_entitlement",
      ],
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/backlinks/refdomains/count`,
        { method: "POST" },
        "preflight_method_blocked_not_get",
      ],
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/backlinks/refdomains/count`,
        undefined,
        "preflight_path_blocked_not_entitlement",
      ],
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/backlinks/metrics`,
        undefined,
        "preflight_path_blocked_not_entitlement",
      ],
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/sites`,
        undefined,
        "preflight_path_blocked_not_entitlement",
      ],
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/keywords`,
        undefined,
        "preflight_path_blocked_not_entitlement",
      ],
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/sites`,
        undefined,
        "preflight_path_blocked_not_entitlement",
      ],
      [
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/account/subscription?extra=1`,
        undefined,
        "preflight_path_blocked_not_entitlement",
      ],
    ];
    for (const [url, init, expectedReason] of blockedTargets) {
      await expect(guard.fetch(url, init)).rejects.toThrow(
        SeRankingPreflightBlockedError,
      );
      expect(baseFetch).not.toHaveBeenCalled();
      const entry = guard.getTrace().at(-1);
      expect(entry?.stage).toBe("pre_dispatch_guard_blocked");
      expect(entry?.origFetchInvoked).toBe(false);
      expect(entry?.httpStatus).toBe(null);
      expect(entry?.reason).toBe(expectedReason);
    }

    // Blocked attempts do not consume the single-request cap: the allowed
    // request still dispatches afterwards.
    await guard.fetch(ALLOWED_URL);
    expect(baseFetch).toHaveBeenCalledTimes(1);
    expect(guard.getCounts().dispatched).toBe(1);
  });

  it("blocks non-GET methods and foreign origins BEFORE dispatch", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });

    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"] as const) {
      await expect(guard.fetch(ALLOWED_URL, { method })).rejects.toThrow(
        /preflight_method_blocked_not_get/u,
      );
    }
    for (const foreign of [
      "https://api.example.com/v1/account/subscription",
      "http://api.seranking.com/v1/account/subscription",
      "https://api.mangools.com/v1/account/subscription",
      "https://seranking.com/v1/account/subscription",
    ]) {
      await expect(guard.fetch(foreign)).rejects.toThrow(
        /preflight_origin_blocked/u,
      );
    }
    await expect(
      guard.fetch("https://api.seranking.com/v1/other/account/subscription"),
    ).rejects.toThrow(/preflight_path_blocked_not_entitlement/u);
    expect(baseFetch).not.toHaveBeenCalled();
    const blockedTrace = guard.getTrace();
    expect(blockedTrace.every((entry) => !entry.origFetchInvoked)).toBe(true);
  });

  it("accepts a custom baseUrl origin and still blocks everything else", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingEntitlementPreflightGuardFetch({
      baseFetch,
      baseUrl: "https://api.seranking.ru/",
    });
    await guard.fetch("https://api.seranking.ru/v1/account/subscription");
    expect(baseFetch).toHaveBeenCalledTimes(1);
    await expect(
      guard.fetch(
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/account/subscription`,
      ),
    ).rejects.toThrow(/preflight_request_cap_exhausted/u);
  });
});

describe("createSeRankingEntitlementPreflightGuardFetch — one-request cap, zero retries, lock", () => {
  it("hard-caps at exactly one dispatched request; the second attempt is blocked pre-dispatch", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });
    await guard.fetch(ALLOWED_URL);
    await expect(guard.fetch(ALLOWED_URL)).rejects.toThrow(
      /preflight_request_cap_exhausted/u,
    );
    await expect(guard.fetch(ALLOWED_URL)).rejects.toThrow(
      /preflight_request_cap_exhausted/u,
    );
    expect(baseFetch).toHaveBeenCalledTimes(1);
    const counts = guard.getCounts();
    expect(counts.dispatched).toBe(1);
    expect(counts.blockedPreDispatch).toBe(2);
    expect(counts.total).toBe(3);
  });

  it("latches upstream HTTP failures: a non-2xx response blocks all further attempts with zero retries", async () => {
    const { baseFetch } = createStubFetch(
      () =>
        new Response(JSON.stringify({ message: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });
    const first = await guard.fetch(ALLOWED_URL);
    expect(first.status).toBe(401);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(guard.fetch(ALLOWED_URL)).rejects.toThrow(
        /preflight_failed_latched/u,
      );
    }
    expect(baseFetch).toHaveBeenCalledTimes(1);
    const counts = guard.getCounts();
    expect(counts.dispatched).toBe(1);
    expect(counts.latchedFailures).toBe(1);
    expect(guard.getTrace()[0]).toMatchObject({
      stage: "upstream_dispatched",
      origFetchInvoked: true,
      httpStatus: 401,
      reason: "upstream_http_401",
    });
  });

  it("latches thrown upstream errors and never retries them", async () => {
    const { baseFetch } = createStubFetch(async () => {
      throw new TypeError("simulated offline network failure");
    });
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });
    await expect(guard.fetch(ALLOWED_URL)).rejects.toThrow(TypeError);
    await expect(guard.fetch(ALLOWED_URL)).rejects.toThrow(
      /preflight_failed_latched/u,
    );
    expect(baseFetch).toHaveBeenCalledTimes(1);
    expect(guard.getCounts().latchedFailures).toBe(1);
    expect(guard.getTrace()[0]).toMatchObject({
      stage: "upstream_dispatched",
      origFetchInvoked: true,
      httpStatus: null,
      reason: "upstream_throw:TypeError",
    });
  });

  it("lock() blocks all further HTTP attempts pre-dispatch, even after success", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });
    await guard.fetch(ALLOWED_URL);
    guard.lock();
    expect(guard.isLocked()).toBe(true);
    await expect(guard.fetch(ALLOWED_URL)).rejects.toThrow(
      /preflight_guard_locked/u,
    );
    await expect(
      guard.fetch(
        `${DEFAULT_SERANKING_PREFLIGHT_BASE_URL}/v1/backlinks/authority`,
      ),
    ).rejects.toThrow(/preflight_guard_locked/u);
    expect(baseFetch).toHaveBeenCalledTimes(1);
    expect(guard.getCounts().blockedAfterLock).toBe(2);
  });

  it("lock() before any dispatch blocks everything including the allowed path", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });
    guard.lock();
    await expect(guard.fetch(ALLOWED_URL)).rejects.toThrow(
      /preflight_guard_locked/u,
    );
    expect(baseFetch).not.toHaveBeenCalled();
    expect(guard.getCounts().dispatched).toBe(0);
  });

  it("keeps serving the original response for a 200 non-JSON body and records an unparseable snapshot", async () => {
    const { baseFetch } = createStubFetch(
      () => new Response("<html>ok</html>", { status: 200 }),
    );
    const guard = createSeRankingEntitlementPreflightGuardFetch({ baseFetch });
    const response = await guard.fetch(ALLOWED_URL);
    expect(response.ok).toBe(true);
    const snapshot = guard.getEntitlementSnapshot();
    expect(snapshot?.parsed).toBeNull();
    expect(snapshot?.parsedError).toContain("entitlement_snapshot_unparseable");
    // The 200 consumed the single request; a retry is blocked pre-dispatch.
    await expect(guard.fetch(ALLOWED_URL)).rejects.toThrow(
      /preflight_request_cap_exhausted/u,
    );
  });
});
