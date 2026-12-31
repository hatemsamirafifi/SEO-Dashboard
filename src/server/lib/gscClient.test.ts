import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {} }));

const mocks = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  fetch: vi.fn<typeof fetch>(),
}));

vi.mock("@/lib/auth", () => ({
  getAuth: () => ({ api: { getAccessToken: mocks.getAccessToken } }),
}));

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status });
}

describe("gscClient", () => {
  beforeEach(() => {
    mocks.getAccessToken.mockReset();
    mocks.getAccessToken.mockResolvedValue({ accessToken: "tok_123" });
    mocks.fetch.mockReset();
    vi.stubGlobal("fetch", mocks.fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists sites with a bearer token", async () => {
    mocks.fetch.mockResolvedValue(
      jsonResponse({
        siteEntry: [{ siteUrl: "https://x/", permissionLevel: "siteOwner" }],
      }),
    );
    const { createGscClient } = await import("./gscClient");
    const sites = await createGscClient({ userId: "u1" }).listSites();

    expect(sites).toHaveLength(1);
    const [url, init] = mocks.fetch.mock.calls[0];
    expect(url).toBe("https://www.googleapis.com/webmasters/v3/sites");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer tok_123" });
  });

  it("targets the selected Better Auth grant by Google sub", async () => {
    mocks.fetch.mockResolvedValue(jsonResponse({ siteEntry: [] }));
    const { createGscClient } = await import("./gscClient");

    await createGscClient({
      userId: "u1",
      gscAccountId: "google-sub-a",
    }).listSites();

    expect(mocks.getAccessToken).toHaveBeenCalledWith({
      body: {
        providerId: "google-search-console",
        userId: "u1",
        accountId: "google-sub-a",
      },
    });
  });

  it("omits accountId for the legacy null-account fallback", async () => {
    mocks.fetch.mockResolvedValue(jsonResponse({ siteEntry: [] }));
    const { createGscClient } = await import("./gscClient");

    await createGscClient({ userId: "u1" }).listSites();

    expect(mocks.getAccessToken).toHaveBeenCalledWith({
      body: { providerId: "google-search-console", userId: "u1" },
    });
  });

  it("fetches the Google account email from userinfo", async () => {
    mocks.fetch.mockResolvedValue(
      jsonResponse({ email: "client@example.com" }),
    );
    const { createGscClient } = await import("./gscClient");

    const email = await createGscClient({
      userId: "u1",
      gscAccountId: "google-sub-a",
    }).getUserInfoEmail();

    expect(email).toBe("client@example.com");
    const [url, init] = mocks.fetch.mock.calls[0];
    expect(url).toBe("https://openidconnect.googleapis.com/v1/userinfo");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer tok_123" });
  });

  it("encodes the siteUrl in the searchAnalytics path (both property forms)", async () => {
    mocks.fetch.mockImplementation(async () => jsonResponse({ rows: [] }));
    const { createGscClient } = await import("./gscClient");
    const client = createGscClient({ userId: "u1" });

    await client.querySearchAnalytics("sc-domain:example.com", {
      startDate: "2026-01-01",
      endDate: "2026-01-28",
    });
    expect(mocks.fetch.mock.calls[0][0]).toBe(
      "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query",
    );

    await client.querySearchAnalytics("https://example.com/", {
      startDate: "2026-01-01",
      endDate: "2026-01-28",
    });
    expect(mocks.fetch.mock.calls[1][0]).toBe(
      "https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fexample.com%2F/searchAnalytics/query",
    );
  });

  it("posts to the URL Inspection endpoint and returns the result", async () => {
    mocks.fetch.mockResolvedValue(
      jsonResponse({
        inspectionResult: {
          indexStatusResult: { verdict: "PASS", coverageState: "Indexed" },
        },
      }),
    );
    const { createGscClient } = await import("./gscClient");
    const result = await createGscClient({ userId: "u1" }).inspectUrl(
      "sc-domain:example.com",
      "https://example.com/post",
      "en-US",
    );

    const [url, init] = mocks.fetch.mock.calls[0];
    expect(url).toBe(
      "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect",
    );
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ Authorization: "Bearer tok_123" });
    const body = init?.body;
    const payload =
      typeof body === "string" ? (JSON.parse(body) as unknown) : null;
    expect(payload).toEqual({
      siteUrl: "sc-domain:example.com",
      inspectionUrl: "https://example.com/post",
      languageCode: "en-US",
    });
    expect(result?.indexStatusResult?.verdict).toBe("PASS");
  });

  it("maps 403 to a no-access GscApiError", async () => {
    mocks.fetch.mockImplementation(async () =>
      jsonResponse({ error: "forbidden" }, 403),
    );
    const { createGscClient, GscApiError } = await import("./gscClient");
    await expect(
      createGscClient({ userId: "u1" }).listSites(),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      createGscClient({ userId: "u1" }).listSites(),
    ).rejects.toBeInstanceOf(GscApiError);
  });

  it("maps 429 to a rate-limit GscApiError", async () => {
    mocks.fetch.mockResolvedValue(jsonResponse({ error: "slow down" }, 429));
    const { createGscClient } = await import("./gscClient");
    await expect(
      createGscClient({ userId: "u1" }).listSites(),
    ).rejects.toMatchObject({ status: 429 });
  });

  it("throws GscTokenError when no access token can be minted", async () => {
    mocks.getAccessToken.mockRejectedValue(new Error("revoked"));
    const { createGscClient, GscTokenError } = await import("./gscClient");
    await expect(
      createGscClient({ userId: "u1", retryDelayMs: 0 }).listSites(),
    ).rejects.toBeInstanceOf(GscTokenError);
    expect(mocks.getAccessToken).toHaveBeenCalledTimes(1);
  });

  it("retries transient DNS failure in getAccessToken and succeeds on attempt 2", async () => {
    mocks.getAccessToken
      .mockRejectedValueOnce(
        new TypeError("fetch failed", {
          cause: new Error(
            "DNS lookup failed.; gai_strerror(status) = Temporary failure in name resolution",
          ),
        }),
      )
      .mockResolvedValueOnce({ accessToken: "tok_retry" });
    mocks.fetch.mockResolvedValue(jsonResponse({ siteEntry: [] }));

    const { createGscClient } = await import("./gscClient");
    const sites = await createGscClient({
      userId: "u1",
      retryDelayMs: 0,
    }).listSites();

    expect(sites).toEqual([]);
    expect(mocks.getAccessToken).toHaveBeenCalledTimes(2);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("retries transient DNS failure and HTTP 503 in fetch and succeeds on attempt 2", async () => {
    mocks.fetch
      .mockRejectedValueOnce(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("getaddrinfo EAI_AGAIN"), {
            code: "EAI_AGAIN",
          }),
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          siteEntry: [
            { siteUrl: "https://example.com/", permissionLevel: "siteOwner" },
          ],
        }),
      );

    const { createGscClient } = await import("./gscClient");
    const sitesDns = await createGscClient({
      userId: "u1",
      retryDelayMs: 0,
    }).listSites();
    expect(sitesDns).toHaveLength(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);

    mocks.fetch.mockReset();
    mocks.fetch
      .mockResolvedValueOnce(jsonResponse({ error: "unavailable" }, 503))
      .mockResolvedValueOnce(jsonResponse({ siteEntry: [] }));

    const sites503 = await createGscClient({
      userId: "u1",
      retryDelayMs: 0,
    }).listSites();
    expect(sites503).toEqual([]);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("does not retry HTTP 403 or HTTP 429", async () => {
    const { createGscClient, GscApiError } = await import("./gscClient");

    mocks.fetch.mockResolvedValueOnce(
      jsonResponse({ error: "forbidden" }, 403),
    );
    await expect(
      createGscClient({ userId: "u1", retryDelayMs: 0 }).listSites(),
    ).rejects.toBeInstanceOf(GscApiError);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    mocks.fetch.mockReset();
    mocks.fetch.mockResolvedValueOnce(
      jsonResponse({ error: "rate limited" }, 429),
    );
    await expect(
      createGscClient({ userId: "u1", retryDelayMs: 0 }).listSites(),
    ).rejects.toBeInstanceOf(GscApiError);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("throws GscNetworkError (never GscTokenError) after exhausting retries on transient DNS/timeout/nested causes", async () => {
    const { createGscClient, GscNetworkError, GscTokenError } =
      await import("./gscClient");
    const { classifyFailure, describeFailureReason } =
      await import("@/server/features/keywords/services/research/fallback-opportunities");
    const { classifyGscSyncError } =
      await import("@/server/features/gsc/services/gscSyncUtils");
    const { isExpectedGrantFailure } =
      await import("@/server/features/gsc/services/GscService");

    const cases: Array<{ label: string; err: unknown }> = [
      {
        label: "EAI_AGAIN",
        err: Object.assign(new Error("lookup failed"), { code: "EAI_AGAIN" }),
      },
      {
        label: "ENOTFOUND",
        err: Object.assign(
          new Error("getaddrinfo ENOTFOUND accounts.google.com"),
          {
            code: "ENOTFOUND",
          },
        ),
      },
      {
        label: "DNS lookup failed",
        err: new Error(
          "kj/async-io-unix.c++:1293: failed: DNS lookup failed.; gai_strerror(status) = Temporary failure in name resolution",
        ),
      },
      {
        label: "UND_ERR_CONNECT_TIMEOUT",
        err: new TypeError("fetch failed", {
          cause: Object.assign(new Error("Connect Timeout Error"), {
            code: "UND_ERR_CONNECT_TIMEOUT",
          }),
        }),
      },
      {
        label: "nested depth-3 plain object cause",
        err: {
          message: "Failed to refresh token",
          cause: {
            body: {
              error: {
                code: "ETIMEDOUT",
                message: "connection timed out",
              },
            },
          },
        },
      },
    ];

    for (const testCase of cases) {
      mocks.getAccessToken.mockReset();
      mocks.getAccessToken.mockRejectedValue(testCase.err);

      let caught: unknown;
      try {
        await createGscClient({ userId: "u1", retryDelayMs: 0 }).listSites();
      } catch (err) {
        caught = err;
      }

      expect(mocks.getAccessToken, testCase.label).toHaveBeenCalledTimes(3);
      expect(caught, testCase.label).toBeInstanceOf(GscNetworkError);
      expect(caught, testCase.label).not.toBeInstanceOf(GscTokenError);
      expect(classifyFailure(caught), testCase.label).toBe("network_error");
      expect(describeFailureReason(caught), testCase.label).toBe(
        "Network or DNS failure reaching provider; retry shortly",
      );
      expect(classifyGscSyncError(caught), testCase.label).toMatchObject({
        errorClass: "TRANSIENT_NETWORK_ERROR",
      });
      expect(isExpectedGrantFailure(caught), testCase.label).toBe(false);
    }
  });

  it("throws GscNetworkError after exhausting fetch retries on DNS error", async () => {
    const { createGscClient, GscNetworkError } = await import("./gscClient");
    mocks.fetch.mockRejectedValue(
      new TypeError("fetch failed", {
        cause: Object.assign(
          new Error("getaddrinfo ENOTFOUND www.googleapis.com"),
          {
            code: "ENOTFOUND",
          },
        ),
      }),
    );

    await expect(
      createGscClient({ userId: "u1", retryDelayMs: 0 }).listSites(),
    ).rejects.toBeInstanceOf(GscNetworkError);
    expect(mocks.fetch).toHaveBeenCalledTimes(3);
  });

  it("does not retry revoked OAuth grant or invalid credentials and classifies as auth_error", async () => {
    const { createGscClient, GscTokenError, GscApiError } =
      await import("./gscClient");
    const { classifyFailure } =
      await import("@/server/features/keywords/services/research/fallback-opportunities");

    mocks.getAccessToken.mockReset();
    mocks.getAccessToken.mockRejectedValue(
      new Error("invalid_grant: Token has been expired or revoked."),
    );
    let tokenErr: unknown;
    try {
      await createGscClient({ userId: "u1", retryDelayMs: 0 }).listSites();
    } catch (err) {
      tokenErr = err;
    }
    expect(mocks.getAccessToken).toHaveBeenCalledTimes(1);
    expect(tokenErr).toBeInstanceOf(GscTokenError);
    expect(classifyFailure(tokenErr)).toBe("auth_error");

    mocks.getAccessToken.mockReset();
    mocks.getAccessToken.mockRejectedValue(
      new Error("invalid_client: Unauthorized"),
    );
    await expect(
      createGscClient({ userId: "u1", retryDelayMs: 0 }).listSites(),
    ).rejects.toBeInstanceOf(GscTokenError);
    expect(mocks.getAccessToken).toHaveBeenCalledTimes(1);

    mocks.getAccessToken.mockResolvedValue({ accessToken: "tok_ok" });
    mocks.fetch.mockReset();
    mocks.fetch.mockResolvedValueOnce(
      jsonResponse({ error: "unauthorized" }, 401),
    );
    let apiErr: unknown;
    try {
      await createGscClient({ userId: "u1", retryDelayMs: 0 }).listSites();
    } catch (err) {
      apiErr = err;
    }
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(apiErr).toBeInstanceOf(GscApiError);
    expect(classifyFailure(apiErr)).toBe("auth_error");
  });
});
