import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as SeRankingModule from "@/server/lib/seranking";

const {
  reserveSeRankingCreditsMock,
  resolveEffectiveSeRankingConfigMock,
  fetchMock,
} = vi.hoisted(() => ({
  reserveSeRankingCreditsMock: vi.fn(),
  resolveEffectiveSeRankingConfigMock: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock("cloudflare:workers", () => ({
  env: {},
}));

vi.mock("@/server/features/settings/services/SeRankingSettingsService", () => ({
  resolveEffectiveSeRankingConfig: resolveEffectiveSeRankingConfigMock,
}));

vi.mock("@/server/lib/seranking", async (importOriginal) => {
  const actual = await importOriginal<typeof SeRankingModule>();
  return {
    ...actual,
    reserveSeRankingCredits: reserveSeRankingCreditsMock,
  };
});

import {
  getBacklinksSummary,
  createSeRankingClient,
  SeRankingError,
} from "@/server/lib/seranking";
import { createSerankingProvider } from "./seranking-provider";

describe("SE Ranking pre-dispatch validation & reservation safety", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    resolveEffectiveSeRankingConfigMock.mockResolvedValue({
      configured: true,
      enabled: true,
      apiKey: "test-key",
      baseUrl: "https://api.seranking.com/v1",
      maxRetries: 0,
    });
  });

  it("rejects backlinks request without domain before reserveSeRankingCredits or HTTP dispatch", async () => {
    const provider = createSerankingProvider();
    await expect(
      provider.get({
        dataType: "backlinks",
        billingCustomer: {
          userId: "user-test",
          organizationId: "org-test",
          userEmail: "test@example.com",
        },
      }),
    ).rejects.toBeInstanceOf(SeRankingError);

    expect(reserveSeRankingCreditsMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects getBacklinksSummary with blank target before calling client.request / fetch", async () => {
    const client = createSeRankingClient({
      apiKey: "test-key",
      baseUrl: "https://api.seranking.com/v1",
      maxRetries: 0,
    });
    await expect(
      getBacklinksSummary(client, { target: "   " }),
    ).rejects.toBeInstanceOf(SeRankingError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
