import { describe, expect, it, vi } from "vitest";
import { symmetricEncrypt } from "better-auth/crypto";
import {
  GCP_PROJECT_CONTEXT_UNCONFIGURED,
  hasAdwordsScope,
  mintReadOnlyPlannerAccessToken,
  resolveCloudProjectContext,
  type StoredGoogleAdsGrantRow,
} from "./auth";
import { KeywordPlannerDisabledError } from "./types";

// ---------------------------------------------------------------------------
// Module-level mock wiring (hoisted states so factories never hit TDZ).
// ---------------------------------------------------------------------------

const envState = vi.hoisted(() => ({ values: new Map<string, string>() }));

vi.mock("@/server/lib/runtime-env", () => ({
  getOptionalEnvValue: vi.fn(async (name: string) => envState.values.get(name)),
}));

const betterAuthState = vi.hoisted(() => ({
  encryptOAuthTokens: true,
  secret: "0123456789abcdef0123456789abcdef",
}));

vi.mock("@/lib/auth", () => ({
  getAuth: vi.fn(() => ({
    $context: Promise.resolve({
      options: {
        account: { encryptOAuthTokens: betterAuthState.encryptOAuthTokens },
      },
      secretConfig: betterAuthState.secret,
    }),
  })),
}));

// The read-only mint path never touches these modules; they are mocked so
// importing auth.ts is safe in a plain vitest environment.
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/db/schema", () => ({ account: {} }));

const ADWORDS = "https://www.googleapis.com/auth/adwords";
const USERINFO = "https://www.googleapis.com/auth/userinfo.email";
const OPENID = "openid";

function grantRow(
  overrides: Partial<StoredGoogleAdsGrantRow> = {},
): StoredGoogleAdsGrantRow {
  return {
    scope: `${ADWORDS},${USERINFO},${OPENID}`,
    accessToken: null,
    accessTokenExpiresAt: null,
    refreshToken: "enc-refresh",
    ...overrides,
  };
}

/** Records grant loads so tests can assert exactly ONE read-only SELECT and
 *  zero writes (the injected loader is the only grant access). */
function grantLoader(row: StoredGoogleAdsGrantRow | null) {
  const loads: Array<{ userId: string; grantAccountId: string }> = [];
  return {
    loads,
    loadGrant: async (params: { userId: string; grantAccountId: string }) => {
      loads.push({
        userId: params.userId,
        grantAccountId: params.grantAccountId,
      });
      return row;
    },
  };
}

/** Fetch double that records URLs/bodies and fails loudly when called (for
 *  0-HTTP assertions) or responds per the injected responder. */
function fetchDouble(
  options: { respond?: (init?: RequestInit) => Response } = {},
) {
  const urls: string[] = [];
  const bodies: Array<string | undefined> = [];
  const fn = vi.fn(async (input: unknown, init?: RequestInit) => {
    urls.push(String(input));
    bodies.push(typeof init?.body === "string" ? init.body : undefined);
    if (!options.respond) {
      throw new Error("Unexpected network call in a 0-HTTP token path.");
    }
    return options.respond(init);
  }) as unknown as typeof fetch;
  return { fn, urls, bodies, calls: () => urls.length };
}

describe("hasAdwordsScope (comma- and space-separated Better Auth scopes)", () => {
  it("accepts comma-separated scopes exactly as Better Auth stores them in D1", () => {
    expect(hasAdwordsScope(`${ADWORDS},${USERINFO},${OPENID}`)).toBe(true);
    // Adwords not first, duplicated separators, still matched.
    expect(hasAdwordsScope(`${OPENID},${ADWORDS},,${USERINFO}`)).toBe(true);
  });

  it("accepts space-separated scopes exactly as Google token responses format them", () => {
    expect(hasAdwordsScope(`${ADWORDS} ${USERINFO} ${OPENID}`)).toBe(true);
    expect(hasAdwordsScope(`${USERINFO}\t${ADWORDS}\n${OPENID}`)).toBe(true);
  });

  it("accepts mixed separators and surrounding whitespace", () => {
    expect(hasAdwordsScope(` ${ADWORDS} ,${USERINFO}\t`)).toBe(true);
  });

  it("rejects missing, empty, and unrelated scopes", () => {
    expect(hasAdwordsScope(null)).toBe(false);
    expect(hasAdwordsScope(undefined)).toBe(false);
    expect(hasAdwordsScope("")).toBe(false);
    expect(hasAdwordsScope(`${USERINFO},${OPENID}`)).toBe(false);
    expect(hasAdwordsScope(`${USERINFO} ${OPENID}`)).toBe(false);
    // Near-miss suffixes do not satisfy a strict token match.
    expect(hasAdwordsScope(`${ADWORDS}-extra`)).toBe(false);
  });
});

describe("resolveCloudProjectContext (non-secret Cloud project identity)", () => {
  it("hashes ONLY the numeric project-number prefix of the Google client id", async () => {
    const context = await resolveCloudProjectContext({
      clientId: "123456789012-a1b2c3d4e5f6.apps.googleusercontent.com",
    });
    expect(context.startsWith("gcp-project:")).toBe(true);
    expect(context.slice("gcp-project:".length)).toHaveLength(16);
    // The raw client id and its hash suffix never leak into the context.
    expect(context).not.toContain("123456789012");
    expect(context).not.toContain("googleusercontent");
    // Stable for the same project number even with a different app hash.
    const sameProject = await resolveCloudProjectContext({
      clientId: "123456789012-zzz9.apps.googleusercontent.com",
    });
    expect(sameProject).toBe(context);
    const otherProject = await resolveCloudProjectContext({
      clientId: "998877665544-a1b2c3d4e5f6.apps.googleusercontent.com",
    });
    expect(otherProject).not.toBe(context);
  });

  it("falls back to the unconfigured marker when the client id is unset or malformed", async () => {
    expect(await resolveCloudProjectContext({ clientId: null })).toBe(
      GCP_PROJECT_CONTEXT_UNCONFIGURED,
    );
    expect(await resolveCloudProjectContext({ clientId: "" })).toBe(
      GCP_PROJECT_CONTEXT_UNCONFIGURED,
    );
    expect(
      await resolveCloudProjectContext({ clientId: "not-a-client-id" }),
    ).toBe(GCP_PROJECT_CONTEXT_UNCONFIGURED);
  });

  it("reads GOOGLE_CLIENT_ID from the env when no override is given", async () => {
    envState.values.set(
      "GOOGLE_CLIENT_ID",
      "424242424242-fallback.apps.googleusercontent.com",
    );
    try {
      const context = await resolveCloudProjectContext();
      expect(context.startsWith("gcp-project:")).toBe(true);
      expect(context).not.toContain("424242424242");
    } finally {
      envState.values.delete("GOOGLE_CLIENT_ID");
    }
  });
});

describe("mintReadOnlyPlannerAccessToken (0 DB writes, 0 unexpected network)", () => {
  it("refuses to mint when the independent env kill switch is off (0 reads, 0 HTTP)", async () => {
    const loader = grantLoader(grantRow());
    const wire = fetchDouble();
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_1",
        grantAccountId: "grant-1",
        loadGrant: loader.loadGrant,
        fetchFn: wire.fn,
      }),
    ).rejects.toBeInstanceOf(KeywordPlannerDisabledError);
    expect(loader.loads).toHaveLength(0); // env gate happens before any read
    expect(wire.calls()).toBe(0);
  });

  it("Path A: reuses an unexpired stored access token with 0 HTTP calls and 0 DB writes", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    const now = new Date("2026-11-29T12:00:00.000Z");
    const expiresAt = new Date(now.getTime() + 3600_000);
    const decryptCalls: string[] = [];
    const loader = grantLoader(
      grantRow({
        accessToken: "cipher-access-token",
        accessTokenExpiresAt: expiresAt,
      }),
    );
    const wire = fetchDouble();
    const token = await mintReadOnlyPlannerAccessToken({
      userId: "user_1",
      grantAccountId: "grant-1",
      loadGrant: loader.loadGrant,
      fetchFn: wire.fn,
      now,
      decryptToken: async (cipher) => {
        decryptCalls.push(cipher);
        return cipher.replace("cipher-", "decrypted-");
      },
    });
    expect(token).toEqual({
      accessToken: "decrypted-access-token",
      expiresAt: expiresAt.toISOString(),
      usedRefresh: false,
      replacementRefreshTokenReturned: false,
    });
    // Exactly one read-only grant read; no token exchange; nothing else.
    expect(loader.loads).toEqual([
      { userId: "user_1", grantAccountId: "grant-1" },
    ]);
    expect(wire.calls()).toBe(0);
    expect(decryptCalls).toEqual(["cipher-access-token"]);
  });

  it("Path A: does not reuse a token expiring within the 30s safety margin", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    const now = new Date("2026-11-29T12:00:00.000Z");
    const loader = grantLoader(
      grantRow({
        accessToken: "cipher-access-token",
        accessTokenExpiresAt: new Date(now.getTime() + 20_000), // inside 30s
      }),
    );
    const wire = fetchDouble();
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_1",
        grantAccountId: "grant-1",
        loadGrant: loader.loadGrant,
        fetchFn: wire.fn,
        now,
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerAuthError",
      billingOutcome: "released",
      message: expect.stringContaining(
        "Stored OAuth access token is expired and automatic OAuth refresh is disabled",
      ),
    });
    expect(loader.loads).toHaveLength(1);
    expect(wire.calls()).toBe(0);
  });

  it("Path B: fails closed by default (allowOAuthRefresh omitted or false) with 0 HTTP calls", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    const now = new Date("2026-11-29T12:00:00.000Z");
    for (const allowOAuthRefresh of [undefined, false] as const) {
      const loader = grantLoader(
        grantRow({
          accessToken: "cipher-stale",
          accessTokenExpiresAt: new Date(now.getTime() - 5000),
          refreshToken: "enc-refresh",
        }),
      );
      const wire = fetchDouble();
      await expect(
        mintReadOnlyPlannerAccessToken({
          userId: "user_1",
          grantAccountId: "grant-1",
          loadGrant: loader.loadGrant,
          fetchFn: wire.fn,
          now,
          ...(allowOAuthRefresh === undefined ? {} : { allowOAuthRefresh }),
        }),
      ).rejects.toMatchObject({
        name: "KeywordPlannerAuthError",
        billingOutcome: "released",
        message: expect.stringContaining(
          "explicit OAuth refresh authorization is required",
        ),
      });
      expect(loader.loads).toHaveLength(1);
      expect(wire.calls()).toBe(0);
    }
  });

  it("Path B: fails closed when no access token is stored at all", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    const loader = grantLoader(
      grantRow({ accessToken: null, accessTokenExpiresAt: null }),
    );
    const wire = fetchDouble();
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_1",
        grantAccountId: "grant-1",
        loadGrant: loader.loadGrant,
        fetchFn: wire.fn,
        now: new Date("2026-11-29T12:00:00.000Z"),
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerAuthError",
      billingOutcome: "released",
    });
    expect(wire.calls()).toBe(0);
  });

  it("refuses grants that are missing or lack the adwords scope", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    const missingLoader = grantLoader(null);
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_1",
        grantAccountId: "grant-1",
        loadGrant: missingLoader.loadGrant,
        fetchFn: fetchDouble().fn,
      }),
    ).rejects.toThrow(
      /does not belong to this user or lacks the adwords scope/,
    );
    const noScopeLoader = grantLoader(
      grantRow({ scope: `${USERINFO},${OPENID}` }),
    );
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_1",
        grantAccountId: "grant-1",
        loadGrant: noScopeLoader.loadGrant,
        fetchFn: fetchDouble().fn,
      }),
    ).rejects.toThrow(
      /does not belong to this user or lacks the adwords scope/,
    );
  });

  it("Path C: with explicit allowOAuthRefresh, POSTs to Google exactly once and never writes", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    envState.values.set("GOOGLE_CLIENT_ID", "client-id-1");
    envState.values.set("GOOGLE_CLIENT_SECRET", "client-secret-1");
    const loader = grantLoader(grantRow({ refreshToken: "enc-refresh" }));
    const wire = fetchDouble({
      respond: () =>
        new Response(
          JSON.stringify({ access_token: "minted-1", expires_in: 3600 }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
    });
    const token = await mintReadOnlyPlannerAccessToken({
      userId: "user_1",
      grantAccountId: "grant-1",
      loadGrant: loader.loadGrant,
      fetchFn: wire.fn,
      allowOAuthRefresh: true,
      now: new Date("2026-11-29T12:00:00.000Z"),
      decryptToken: async (value) => value.replace("enc-", "dec-"),
    });
    expect(token).toEqual({
      accessToken: "minted-1",
      expiresAt: "2026-11-29T13:00:00.000Z",
      usedRefresh: true,
      replacementRefreshTokenReturned: false,
    });
    expect(wire.urls).toEqual(["https://oauth2.googleapis.com/token"]);
    expect(wire.bodies).toHaveLength(1);
    const body = new URLSearchParams(wire.bodies[0] ?? "");
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("dec-refresh");
    expect(body.get("client_id")).toBe("client-id-1");
    expect(body.get("client_secret")).toBe("client-secret-1");
    // Exactly ONE read-only grant read; the account table is never written.
    expect(loader.loads).toEqual([
      { userId: "user_1", grantAccountId: "grant-1" },
    ]);
  });

  it("Path C: reports (but never persists) a replacement refresh token", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    envState.values.set("GOOGLE_CLIENT_ID", "client-id-2");
    envState.values.set("GOOGLE_CLIENT_SECRET", "client-secret-2");
    const loader = grantLoader(grantRow({ refreshToken: "enc-refresh" }));
    const wire = fetchDouble({
      respond: () =>
        new Response(
          JSON.stringify({
            access_token: "minted-2",
            refresh_token: "new-rotation",
            expires_in: 1200,
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
    });
    const token = await mintReadOnlyPlannerAccessToken({
      userId: "user_1",
      grantAccountId: "grant-1",
      loadGrant: loader.loadGrant,
      fetchFn: wire.fn,
      allowOAuthRefresh: true,
      now: new Date("2026-11-29T12:00:00.000Z"),
    });
    expect(token.usedRefresh).toBe(true);
    expect(token.replacementRefreshTokenReturned).toBe(true);
    // The replacement refresh token is NOT written anywhere: the loader was
    // the only grant access and Path C performs no persistence step.
    expect(loader.loads).toHaveLength(1);
  });

  it("Path C: single attempt, zero retries — an HTTP failure is never retried", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    envState.values.set("GOOGLE_CLIENT_ID", "client-id-3");
    envState.values.set("GOOGLE_CLIENT_SECRET", "client-secret-3");
    const loader = grantLoader(grantRow({ refreshToken: "enc-refresh" }));
    const wire = fetchDouble({
      respond: () => new Response("{}", { status: 500 }),
    });
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_1",
        grantAccountId: "grant-1",
        loadGrant: loader.loadGrant,
        fetchFn: wire.fn,
        allowOAuthRefresh: true,
        decryptToken: async (value) => value.replace("enc-", "dec-"),
      }),
    ).rejects.toMatchObject({
      name: "KeywordPlannerAuthError",
      billingOutcome: "released",
      status: 500,
    });
    expect(wire.urls).toHaveLength(1); // no retry
  });

  it("Path C: fails closed when Google credentials are not configured", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    envState.values.delete("GOOGLE_CLIENT_ID");
    envState.values.delete("GOOGLE_CLIENT_SECRET");
    const loader = grantLoader(grantRow({ refreshToken: "enc-refresh" }));
    const wire = fetchDouble();
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_1",
        grantAccountId: "grant-1",
        loadGrant: loader.loadGrant,
        fetchFn: wire.fn,
        allowOAuthRefresh: true,
      }),
    ).rejects.toThrow(
      /GOOGLE_CLIENT_ID \/ GOOGLE_CLIENT_SECRET are not configured/,
    );
    expect(wire.calls()).toBe(0);
  });

  it("decrypts Better Auth encrypted tokens via the auth context (encryptOAuthTokens: true)", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    const now = new Date("2026-11-29T12:00:00.000Z");
    const encryptedAccessToken = await symmetricEncrypt({
      key: betterAuthState.secret,
      data: "plaintext-access-token",
    });
    const loader = grantLoader(
      grantRow({
        accessToken: encryptedAccessToken,
        accessTokenExpiresAt: new Date(now.getTime() + 3600_000),
      }),
    );
    const wire = fetchDouble();
    // No decryptToken override: the real Better Auth context decryption runs.
    const token = await mintReadOnlyPlannerAccessToken({
      userId: "user_1",
      grantAccountId: "grant-1",
      loadGrant: loader.loadGrant,
      fetchFn: wire.fn,
      now,
    });
    expect(token.accessToken).toBe("plaintext-access-token");
    expect(token.usedRefresh).toBe(false);
    expect(wire.calls()).toBe(0);
    expect(loader.loads).toHaveLength(1);
  });

  it("falls back cleanly to stored plaintext when decryption fails", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    const loader = grantLoader(
      grantRow({
        accessToken: "legacy-plaintext-token",
        accessTokenExpiresAt: new Date(
          new Date("2026-11-29T12:00:00.000Z").getTime() + 3600_000,
        ),
      }),
    );
    const wire = fetchDouble();
    // The auth-context encryption gate is ON but the stored value is legacy
    // plaintext — symmetricDecrypt throws and the mint must fall back.
    await expect(
      mintReadOnlyPlannerAccessToken({
        userId: "user_1",
        grantAccountId: "grant-1",
        loadGrant: loader.loadGrant,
        fetchFn: wire.fn,
        now: new Date("2026-11-29T12:00:00.000Z"),
      }),
    ).resolves.toMatchObject({
      accessToken: "legacy-plaintext-token",
      usedRefresh: false,
    });
    expect(wire.calls()).toBe(0);
  });

  it("honors an injected tokenProvider verbatim (offline tests / explicit mint)", async () => {
    const loader = grantLoader(grantRow());
    const wire = fetchDouble();
    const token = await mintReadOnlyPlannerAccessToken({
      userId: "user_1",
      grantAccountId: "grant-1",
      tokenProvider: async () => "injected-token",
      loadGrant: loader.loadGrant,
      fetchFn: wire.fn,
    });
    expect(token.accessToken).toBe("injected-token");
    expect(token.usedRefresh).toBe(false);
    expect(token.replacementRefreshTokenReturned).toBe(false);
    expect(loader.loads).toHaveLength(0); // tokenProvider short-circuits before any read
    expect(wire.calls()).toBe(0);
  });

  it("Path C never logs or returns the raw refresh token or client secret", async () => {
    envState.values.set("GOOGLE_ADS_KEYWORD_PLANNER_ENABLED", "true");
    envState.values.set("GOOGLE_CLIENT_ID", "client-id-x");
    envState.values.set("GOOGLE_CLIENT_SECRET", "super-secret");
    const loader = grantLoader(grantRow({ refreshToken: "enc-refresh" }));
    const wire = fetchDouble({
      respond: () =>
        new Response(JSON.stringify({ access_token: "ok" }), { status: 200 }),
    });
    const minted = await mintReadOnlyPlannerAccessToken({
      userId: "user_1",
      grantAccountId: "grant-1",
      loadGrant: loader.loadGrant,
      fetchFn: wire.fn,
      allowOAuthRefresh: true,
      decryptToken: async (value) => value.replace("enc-", "dec-"),
    });
    const serialized = JSON.stringify(minted);
    // Only the access token is present; refresh/secret material stays out.
    expect(serialized).not.toContain("enc-refresh");
    expect(serialized).not.toContain("dec-refresh");
    expect(serialized).not.toContain("super-secret");
    expect(minted.accessToken).toBe("ok");
  });
});
