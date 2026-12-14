import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const mockPreview = vi.fn();
const mockEnrich = vi.fn();
const mockResolveConfig = vi.fn();

vi.mock("@/server/features/openpagerank/OpenPageRankService", () => ({
  previewOpenPageRankBatchCost: (...args: unknown[]) => mockPreview(...args),
  enrichWithOpenPageRank: (...args: unknown[]) => mockEnrich(...args),
}));

vi.mock(
  "@/server/features/settings/services/OpenPageRankSettingsService",
  () => ({
    resolveOpenPageRankConfig: (...args: unknown[]) =>
      mockResolveConfig(...args),
  }),
);

vi.mock("@/server/mcp/project-auth", () => ({
  withMcpProjectAuth: (fn: any) => async (args: any, extra: any) =>
    fn(
      args,
      {
        auth: {
          organizationId: "org-1",
          userId: "user-1",
          userEmail: "user@example.com",
          role: "owner",
          clientId: null,
          scopes: [],
          audience: "",
          subject: "",
        },
        baseUrl: "http://127.0.0.1:3101",
        billing: {} as any,
        project: {
          id: args.projectId,
          domain: "sports-ms.com",
          locationCode: 2818,
          languageCode: "ar",
        },
      },
      extra,
    ),
}));

import { getOpenPageRankIntelligenceTool } from "./get-open-page-rank-intelligence";

describe("get_open_page_rank_intelligence SAM/MCP tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveConfig.mockResolvedValue({
      configured: true,
      source: "organization",
      apiKey: "opr_live_masked",
      settings: {
        enabled: true,
        allowExternalAiTransmission: false,
      },
    });
    mockPreview.mockResolvedValue({
      enabled: true,
      configured: true,
      uniqueDomainsCount: 1,
      uniqueSubdomainsCount: 0,
      estimatedQuotaCost: 1,
      invalidInputs: [],
      monthlyDomainBudget: 5000,
      lastKnownRemaining: 29990,
      lastKnownAsOf: "2026-11-01",
      maxDomainsPerOperation: 100,
    });
  });

  it("defaults to zero-cost preview and refuses external AI transmission when disabled in Settings", async () => {
    const previewRes = (await getOpenPageRankIntelligenceTool.handler(
      {
        projectId: "proj-1",
        targets: ["sports-ms.com"],
        mode: "status_and_cost_preview",
        confirmQuotaSpend: false,
        includeHistory: false,
      },
      {} as any,
    )) as { structuredContent: unknown };
    expect(mockEnrich).not.toHaveBeenCalled();
    expect(previewRes.structuredContent).toMatchObject({
      executedLiveLookup: false,
      quotaConsumed: 0,
      engineCState: {
        status: "inactive_blocked",
        activationAllowed: false,
        numericKd: null,
      },
    });

    const blockedExternal = (await getOpenPageRankIntelligenceTool.handler(
      {
        projectId: "proj-1",
        targets: ["sports-ms.com"],
        mode: "fetch_with_confirmation",
        confirmQuotaSpend: true,
        includeHistory: false,
      },
      {} as any,
    )) as { structuredContent: unknown };
    expect(mockEnrich).not.toHaveBeenCalled();
    expect(blockedExternal.structuredContent).toMatchObject({
      executedLiveLookup: false,
      blockedReason: "external_ai_transmission_disabled_in_settings",
      quotaConsumed: 0,
    });
  });
});
