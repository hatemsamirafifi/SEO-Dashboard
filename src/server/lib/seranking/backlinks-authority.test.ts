import { describe, expect, it, vi } from "vitest";
import type { SeRankingClient } from "./client";
import {
  seRankingBacklinksAuthorityRequestSchema,
  seRankingBacklinksRefdomainsCountRequestSchema,
} from "./schemas";
import {
  getBacklinksAuthorityBatch,
  getBacklinksRefdomainsCountBatch,
} from "./backlinks";
import { getIndependentAuthorityCapabilityMatrix } from "@/server/features/keywords/services/research/provider-capabilities";

const createMockClient = (responseData: unknown) => {
  const request = vi.fn().mockResolvedValue(responseData);
  return {
    request,
  } as unknown as SeRankingClient & { request: ReturnType<typeof vi.fn> };
};

describe("getBacklinksAuthorityBatch", () => {
  it("POSTs /backlinks/authority with only { target }, output=json, and noRetry=true", async () => {
    const mockClient = createMockClient({
      pages: [
        {
          url: "https://turf.eg/grass",
          inlink_rank: 42,
          domain_inlink_rank: 55,
        },
      ],
    });

    const result = await getBacklinksAuthorityBatch(mockClient, {
      targets: ["https://turf.eg/grass", "https://futsal.eg/cage"],
    });

    expect(mockClient.request).toHaveBeenCalledTimes(1);
    expect(mockClient.request).toHaveBeenCalledWith("/backlinks/authority", {
      method: "POST",
      params: { output: "json" },
      body: { target: ["https://turf.eg/grass", "https://futsal.eg/cage"] },
      noRetry: true,
    });
    // The request body never carries a mode parameter.
    const call = mockClient.request.mock.calls[0];
    expect(Object.keys(call[1].body)).toEqual(["target"]);
    expect(result.pages).toEqual([
      { url: "https://turf.eg/grass", inlink_rank: 42, domain_inlink_rank: 55 },
    ]);
  });

  it("allows callers to override noRetry while keeping POST semantics", async () => {
    const mockClient = createMockClient({ pages: [] });
    await getBacklinksAuthorityBatch(mockClient, {
      targets: ["https://turf.eg/grass"],
      noRetry: false,
    });
    expect(mockClient.request).toHaveBeenCalledWith("/backlinks/authority", {
      method: "POST",
      params: { output: "json" },
      body: { target: ["https://turf.eg/grass"] },
      noRetry: false,
    });
  });

  it("preserves measured 0 while mapping missing/null authority values to null", async () => {
    const mockClient = createMockClient({
      pages: [
        { url: "https://zero.eg/", inlink_rank: 0, domain_inlink_rank: "0" },
        { url: "https://missing.eg/" },
        {
          url: "https://null.eg/",
          inlink_rank: null,
          domain_inlink_rank: null,
        },
        {
          url: "https://negative.eg/",
          inlink_rank: -5,
          domain_inlink_rank: "nope",
        },
        { url: "https://bool.eg/", inlink_rank: true },
      ],
    });

    const result = await getBacklinksAuthorityBatch(mockClient, {
      targets: [
        "https://zero.eg/",
        "https://missing.eg/",
        "https://null.eg/",
        "https://negative.eg/",
        "https://bool.eg/",
      ],
    });

    expect(result.pages[0].inlink_rank).toBe(0);
    expect(result.pages[0].domain_inlink_rank).toBe(0);
    expect(result.pages[1].inlink_rank).toBeNull();
    expect(result.pages[1].domain_inlink_rank).toBeNull();
    expect(result.pages[2].inlink_rank).toBeNull();
    expect(result.pages[3].inlink_rank).toBeNull();
    expect(result.pages[3].domain_inlink_rank).toBeNull();
    expect(result.pages[4].inlink_rank).toBeNull();
  });

  it("rejects more than 100 targets before any HTTP request", async () => {
    const mockClient = createMockClient({ pages: [] });
    const targets = Array.from(
      { length: 101 },
      (_, i) => `https://page-${String(i).padStart(3, "0")}.eg/`,
    );
    await expect(
      getBacklinksAuthorityBatch(mockClient, { targets }),
    ).rejects.toThrow();
    expect(mockClient.request).not.toHaveBeenCalled();
  });

  it("rejects empty batches and blank targets before any HTTP request", async () => {
    const mockClient = createMockClient({ pages: [] });
    await expect(
      getBacklinksAuthorityBatch(mockClient, { targets: [] }),
    ).rejects.toThrow();
    await expect(
      getBacklinksAuthorityBatch(mockClient, { targets: ["   "] }),
    ).rejects.toThrow();
    expect(mockClient.request).not.toHaveBeenCalled();
  });

  it("fails closed on a response without pages", async () => {
    const mockClient = createMockClient({ backlinks: [], refdomains: 5 });
    await expect(
      getBacklinksAuthorityBatch(mockClient, { targets: ["https://a.eg/"] }),
    ).rejects.toThrow();
  });

  it("strict request schema rejects a mode parameter outright", () => {
    expect(
      seRankingBacklinksAuthorityRequestSchema.safeParse({
        target: ["https://a.eg/"],
      }).success,
    ).toBe(true);
    const withMode = seRankingBacklinksAuthorityRequestSchema.safeParse({
      target: ["https://a.eg/"],
      mode: "url",
    });
    expect(withMode.success).toBe(false);
  });
});

describe("getBacklinksRefdomainsCountBatch", () => {
  it("POSTs /backlinks/refdomains/count with mode defaulting to url and noRetry=true", async () => {
    const mockClient = createMockClient({
      metrics: [{ target: "https://turf.eg/grass", refdomains: 173 }],
    });

    const result = await getBacklinksRefdomainsCountBatch(mockClient, {
      targets: ["https://turf.eg/grass"],
    });

    expect(mockClient.request).toHaveBeenCalledTimes(1);
    expect(mockClient.request).toHaveBeenCalledWith(
      "/backlinks/refdomains/count",
      {
        method: "POST",
        params: { output: "json" },
        body: { target: ["https://turf.eg/grass"], mode: "url" },
        noRetry: true,
      },
    );
    expect(result.metrics[0].refdomains).toBe(173);
  });

  it("passes the caller's explicit mode through", async () => {
    const mockClient = createMockClient({ metrics: [] });
    await getBacklinksRefdomainsCountBatch(mockClient, {
      targets: ["https://turf.eg/"],
      mode: "domain",
    });
    expect(mockClient.request).toHaveBeenCalledWith(
      "/backlinks/refdomains/count",
      {
        method: "POST",
        params: { output: "json" },
        body: { target: ["https://turf.eg/"], mode: "domain" },
        noRetry: true,
      },
    );
  });

  it("preserves measured 0 while mapping missing/null refdomains to null", async () => {
    const mockClient = createMockClient({
      metrics: [
        { target: "https://zero.eg/", refdomains: 0 },
        { target: "https://str-zero.eg/", refdomains: "0" },
        { target: "https://missing.eg/" },
        { target: "https://null.eg/", refdomains: null },
        { target: "https://frac.eg/", refdomains: 2.5 },
        { target: "https://neg.eg/", refdomains: -3 },
      ],
    });

    const result = await getBacklinksRefdomainsCountBatch(mockClient, {
      targets: [
        "https://zero.eg/",
        "https://str-zero.eg/",
        "https://missing.eg/",
        "https://null.eg/",
        "https://frac.eg/",
        "https://neg.eg/",
      ],
    });

    expect(result.metrics[0].refdomains).toBe(0);
    expect(result.metrics[1].refdomains).toBe(0);
    expect(result.metrics[2].refdomains).toBeNull();
    expect(result.metrics[3].refdomains).toBeNull();
    expect(result.metrics[4].refdomains).toBeNull();
    expect(result.metrics[5].refdomains).toBeNull();
  });

  it("rejects more than 100 targets before any HTTP request", async () => {
    const mockClient = createMockClient({ metrics: [] });
    const targets = Array.from(
      { length: 101 },
      (_, i) => `https://page-${String(i).padStart(3, "0")}.eg/`,
    );
    await expect(
      getBacklinksRefdomainsCountBatch(mockClient, { targets }),
    ).rejects.toThrow();
    expect(mockClient.request).not.toHaveBeenCalled();
  });

  it("rejects an unknown mode at the schema level", () => {
    expect(
      seRankingBacklinksRefdomainsCountRequestSchema.safeParse({
        target: ["https://a.eg/"],
        mode: "path",
      }).success,
    ).toBe(false);
    expect(
      seRankingBacklinksRefdomainsCountRequestSchema.safeParse({
        target: ["https://a.eg/"],
        mode: "url",
      }).success,
    ).toBe(true);
  });
});

describe("getIndependentAuthorityCapabilityMatrix", () => {
  const matrix = getIndependentAuthorityCapabilityMatrix();

  it("documents the corrected endpoint contract for all four endpoints", () => {
    expect(matrix.map((row) => row.endpoint)).toEqual([
      "POST /v1/backlinks/metrics",
      "POST /v1/backlinks/authority",
      "POST /v1/backlinks/refdomains/count",
      "GET /v1/account/subscription",
    ]);
  });

  it("marks /backlinks/metrics as NOT returning authority metrics", () => {
    const metrics = matrix[0];
    expect(metrics.inlinkRankSupport).toBe("unsupported");
    expect(metrics.domainInlinkRankSupport).toBe("unsupported");
    expect(metrics.creditsPerTarget).toBe(10);
    expect(metrics.responseShape).toContain("dofollow_backlinks");
  });

  it("documents /backlinks/authority as mode-less batch page authority", () => {
    const authority = matrix[1];
    expect(authority.acceptsModeParameter).toBe(false);
    expect(authority.creditsPerTarget).toBe(10);
    expect(authority.maxTargetsPerBatch).toBe(100);
    expect(authority.inlinkRankSupport).toBe("returned");
    expect(authority.domainInlinkRankSupport).toBe("returned");
    expect(authority.notes).toContain(
      "non-equivalent to Moz PA/DA or Mangools LPS",
    );
  });

  it("documents /backlinks/refdomains/count as mode-aware at 2 credits", () => {
    const refdomains = matrix[2];
    expect(refdomains.acceptsModeParameter).toBe(true);
    expect(refdomains.creditsPerTarget).toBe(2);
    expect(refdomains.maxTargetsPerBatch).toBe(100);
    expect(refdomains.responseShape).toContain("refdomains");
  });

  it("documents the 0-credit entitlement preflight", () => {
    const subscription = matrix[3];
    expect(subscription.isEntitlementPreflight).toBe(true);
    expect(subscription.creditsPerTarget).toBe(0);
    expect(subscription.responseShape).toContain("units_left");
  });
});
