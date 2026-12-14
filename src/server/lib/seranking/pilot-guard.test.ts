import { describe, expect, it, vi } from "vitest";
import {
  createSeRankingAuthorityPilotGuardFetch,
  DEFAULT_SERANKING_PILOT_BASE_URL,
  SERANKING_PILOT_HTTP_LIMITS,
  SeRankingPilotBlockedError,
} from "./pilot-guard";

const EXPECTED_TARGETS = Array.from(
  { length: 44 },
  (_, idx) => `https://example-${idx}.com/page-${idx}`,
);

const SUB_URL = `${DEFAULT_SERANKING_PILOT_BASE_URL}/v1/account/subscription`;
const AUTH_URL = `${DEFAULT_SERANKING_PILOT_BASE_URL}/v1/backlinks/authority?output=json`;
const REFDOM_URL = `${DEFAULT_SERANKING_PILOT_BASE_URL}/v1/backlinks/refdomains/count?output=json`;

function createStubFetch(
  responder?: (url: string, init?: RequestInit) => Response | Promise<Response>,
) {
  const baseFetch = vi.fn(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (responder) return await responder(url, init);
      if (url.includes("/v1/account/subscription")) {
        return Response.json({
          subscription_info: {
            status: "active",
            units_limit: 100000,
            units_left: 100000,
          },
        });
      }
      if (url.includes("/v1/backlinks/authority")) {
        return Response.json({
          pages: EXPECTED_TARGETS.map((u) => ({
            url: u,
            inlink_rank: 10,
            domain_inlink_rank: 25,
          })),
        });
      }
      return Response.json({
        metrics: EXPECTED_TARGETS.map((t) => ({ target: t, refdomains: 3 })),
      });
    },
  );
  return { baseFetch };
}

describe("SERANKING_PILOT_HTTP_LIMITS", () => {
  it("enforces exact 4-request, 44-target, 528-credit, 0-retry pilot caps", () => {
    expect(SERANKING_PILOT_HTTP_LIMITS).toEqual({
      maxTotalRequests: 4,
      maxSubscriptionRequests: 2,
      maxAuthorityRequests: 1,
      maxRefdomainsRequests: 1,
      maxTargetsPerBatch: 44,
      maxBillableCredits: 528,
      maxRetries: 0,
    });
  });
});

describe("createSeRankingAuthorityPilotGuardFetch", () => {
  it("allows the exact 4-request sequence and blocks a 5th request pre-dispatch", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingAuthorityPilotGuardFetch({
      expectedTargets: EXPECTED_TARGETS,
      baseFetch,
    });

    await expect(
      guard.fetch(SUB_URL, { headers: { Authorization: "Token secret-key" } }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      guard.fetch(AUTH_URL, {
        method: "POST",
        headers: { Authorization: "Token secret-key" },
        body: JSON.stringify({ target: EXPECTED_TARGETS }),
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      guard.fetch(REFDOM_URL, {
        method: "POST",
        headers: { Authorization: "Token secret-key" },
        body: JSON.stringify({ target: EXPECTED_TARGETS, mode: "url" }),
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      guard.fetch(SUB_URL, { headers: { Authorization: "Token secret-key" } }),
    ).resolves.toMatchObject({ ok: true });

    await expect(guard.fetch(SUB_URL)).rejects.toThrow(
      /pilot_total_request_cap_exhausted/u,
    );
    expect(baseFetch).toHaveBeenCalledTimes(4);
    expect(guard.getCounts()).toMatchObject({
      total: 5,
      dispatched: 4,
      subscriptionDispatched: 2,
      authorityDispatched: 1,
      refdomainsDispatched: 1,
      blockedPreDispatch: 1,
      billableFailureLatched: false,
    });

    const serializedTrace = JSON.stringify(guard.getTrace());
    expect(serializedTrace).not.toContain("secret-key");
    expect(serializedTrace).not.toContain("Authorization");
    expect(serializedTrace).not.toContain("Token");
  });

  it("blocks unsupported authority mode, wrong refdomains mode, target expansion, apikey queries, and other endpoints pre-dispatch", async () => {
    const { baseFetch } = createStubFetch();
    const guard = createSeRankingAuthorityPilotGuardFetch({
      expectedTargets: EXPECTED_TARGETS,
      baseFetch,
    });

    await expect(
      guard.fetch(AUTH_URL, {
        method: "POST",
        body: JSON.stringify({ target: EXPECTED_TARGETS, mode: "url" }),
      }),
    ).rejects.toThrow(/pilot_authority_mode_param_forbidden/u);

    await expect(
      guard.fetch(REFDOM_URL, {
        method: "POST",
        body: JSON.stringify({ target: EXPECTED_TARGETS, mode: "domain" }),
      }),
    ).rejects.toThrow(/pilot_refdomains_mode_must_be_url/u);

    await expect(
      guard.fetch(AUTH_URL, {
        method: "POST",
        body: JSON.stringify({
          target: [...EXPECTED_TARGETS, "https://extra.com/45"],
        }),
      }),
    ).rejects.toThrow(/pilot_body_target_exceeds_batch_cap/u);

    await expect(guard.fetch(`${SUB_URL}?apikey=leaked-key`)).rejects.toThrow(
      /pilot_credential_in_url_blocked/u,
    );

    for (const disallowed of [
      `${DEFAULT_SERANKING_PILOT_BASE_URL}/v1/backlinks/metrics`,
      `${DEFAULT_SERANKING_PILOT_BASE_URL}/v1/project-management/users/me`,
      `${DEFAULT_SERANKING_PILOT_BASE_URL}/sites`,
      "https://google.serper.dev/search",
      "https://api.mangools.com/v3/kwfinder/serps",
    ]) {
      await expect(guard.fetch(disallowed)).rejects.toThrow(
        SeRankingPilotBlockedError,
      );
    }

    expect(baseFetch).not.toHaveBeenCalled();
    expect(guard.getCounts().dispatched).toBe(0);
    expect(guard.getCounts().blockedPreDispatch).toBe(9);
  });

  it("latches billable failures to block remaining billable POSTs while permitting 1 safe subscription reconciliation", async () => {
    const { baseFetch } = createStubFetch((url) => {
      if (url.includes("/v1/backlinks/authority")) {
        return new Response(JSON.stringify({ message: "server error" }), {
          status: 500,
        });
      }
      return Response.json({
        subscription_info: {
          status: "active",
          units_limit: 100000,
          units_left: 100000,
        },
      });
    });

    const guard = createSeRankingAuthorityPilotGuardFetch({
      expectedTargets: EXPECTED_TARGETS,
      baseFetch,
    });

    await guard.fetch(SUB_URL);
    const failedAuth = await guard.fetch(AUTH_URL, {
      method: "POST",
      body: JSON.stringify({ target: EXPECTED_TARGETS }),
    });
    expect(failedAuth.status).toBe(500);

    // RefDomains POST is blocked pre-dispatch after authority POST failure!
    await expect(
      guard.fetch(REFDOM_URL, {
        method: "POST",
        body: JSON.stringify({ target: EXPECTED_TARGETS, mode: "url" }),
      }),
    ).rejects.toThrow(/pilot_billable_blocked_after_failure/u);

    // One safe reconciliation subscription check is still permitted.
    await expect(guard.fetch(SUB_URL)).resolves.toMatchObject({ ok: true });
    guard.lock();
    await expect(guard.fetch(SUB_URL)).rejects.toThrow(/pilot_guard_locked/u);

    expect(baseFetch).toHaveBeenCalledTimes(3);
    expect(guard.getCounts().billableFailureLatched).toBe(true);
    expect(guard.getCounts().refdomainsDispatched).toBe(0);
  });
});
