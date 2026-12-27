import { beforeEach, describe, expect, it, vi } from "vitest";

const getByProjectIdMock = vi.fn();
const querySearchAnalyticsMock = vi.fn();
const createGscClientMock = vi.fn();

vi.mock("@/db", () => ({
  db: {},
}));

vi.mock("@/db/schema", () => ({
  account: {},
}));

vi.mock("@/server/features/gsc/repositories/GscConnectionRepository", () => ({
  GscConnectionRepository: {
    getByProjectId: (...args: unknown[]) => getByProjectIdMock(...args),
  },
}));

vi.mock("@/server/lib/gscClient", () => ({
  GscApiError: class GscApiError extends Error {},
  GscTokenError: class GscTokenError extends Error {},
  createGscClient: (...args: unknown[]) => {
    createGscClientMock(...args);
    return {
      querySearchAnalytics: (...queryArgs: unknown[]) =>
        querySearchAnalyticsMock(...queryArgs),
    };
  },
}));

import { GscNotConnectedError, GscService } from "./services/GscService";

const performanceInput = {
  projectId: "proj_1",
  dateRange: "last_28_days" as const,
};

const legacyConnection = {
  projectId: "proj_1",
  organizationId: "org_1",
  siteUrl: "https://example.com/",
  connectedByUserId: "user_1",
  gscAccountId: null,
  connectedAccountEmail: "owner@example.com",
};

describe("GscService.getPerformance path consistency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    querySearchAnalyticsMock.mockResolvedValue([
      {
        keys: ["test query"],
        clicks: 5,
        impressions: 100,
        ctr: 0.05,
        position: 8.2,
      },
    ]);
  });

  it("allows valid legacy connections with gscAccountId=null for both callers", async () => {
    getByProjectIdMock.mockResolvedValue(legacyConnection);

    const withoutOrg = await GscService.getPerformance({
      ...performanceInput,
      dimensions: ["query"],
    });
    const withOrg = await GscService.getPerformance({
      ...performanceInput,
      organizationId: "org_1",
      dimensions: ["query"],
    });

    expect(withoutOrg.rows).toHaveLength(1);
    expect(withOrg.rows).toHaveLength(1);
    expect(withOrg.siteUrl).toBe(withoutOrg.siteUrl);

    // Both call paths must resolve the same exact property and pass a legacy
    // null account id through as undefined.
    expect(querySearchAnalyticsMock).toHaveBeenCalledTimes(2);
    expect(querySearchAnalyticsMock.mock.calls[0]?.[0]).toBe(
      "https://example.com/",
    );
    expect(querySearchAnalyticsMock.mock.calls[1]?.[0]).toBe(
      "https://example.com/",
    );
    expect(createGscClientMock).toHaveBeenCalledTimes(2);
    expect(createGscClientMock).toHaveBeenNthCalledWith(1, {
      userId: "user_1",
      gscAccountId: undefined,
    });
    expect(createGscClientMock).toHaveBeenNthCalledWith(2, {
      userId: "user_1",
      gscAccountId: undefined,
    });
  });

  it("throws GscNotConnectedError when the connection is missing", async () => {
    getByProjectIdMock.mockResolvedValue(null);

    await expect(
      GscService.getPerformance({
        ...performanceInput,
        dimensions: ["query"],
      }),
    ).rejects.toBeInstanceOf(GscNotConnectedError);

    await expect(
      GscService.getPerformance({
        ...performanceInput,
        organizationId: "org_1",
        dimensions: ["query"],
      }),
    ).rejects.toBeInstanceOf(GscNotConnectedError);

    expect(createGscClientMock).not.toHaveBeenCalled();
    expect(querySearchAnalyticsMock).not.toHaveBeenCalled();
  });

  it("passes a non-null gscAccountId faithfully to createGscClient", async () => {
    getByProjectIdMock.mockResolvedValue({
      ...legacyConnection,
      gscAccountId: "acct_42",
    });

    const result = await GscService.getPerformance({
      ...performanceInput,
      organizationId: "org_1",
      dimensions: ["query"],
    });

    expect(result.siteUrl).toBe("https://example.com/");
    expect(createGscClientMock).toHaveBeenCalledWith({
      userId: "user_1",
      gscAccountId: "acct_42",
    });
  });

  it("still blocks cross-organization access with GscNotConnectedError", async () => {
    getByProjectIdMock.mockResolvedValue(legacyConnection);

    await expect(
      GscService.getPerformance({
        projectId: "proj_1",
        organizationId: "org_other",
        dimensions: ["query"],
        dateRange: "last_28_days",
      }),
    ).rejects.toBeInstanceOf(GscNotConnectedError);
  });

  it("rejects cross-organization access even with a non-null gscAccountId", async () => {
    getByProjectIdMock.mockResolvedValue({
      ...legacyConnection,
      gscAccountId: "acct_42",
    });

    await expect(
      GscService.getPerformance({
        projectId: "proj_1",
        organizationId: "org_other",
        dimensions: ["query"],
        dateRange: "last_28_days",
      }),
    ).rejects.toBeInstanceOf(GscNotConnectedError);

    expect(createGscClientMock).not.toHaveBeenCalled();
    expect(querySearchAnalyticsMock).not.toHaveBeenCalled();
  });
});
