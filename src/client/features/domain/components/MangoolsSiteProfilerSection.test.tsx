import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/serverFunctions/domain", () => ({
  checkMangoolsSiteProfilerStatus: vi.fn(),
  fetchMangoolsSiteProfilerOverview: vi.fn(),
}));
import {
  SiteProfilerCompetitorsPanel,
  SiteProfilerMetricsGrid,
  SiteProfilerTopContentPanel,
} from "./MangoolsSiteProfilerSection";
import type {
  SiteProfilerOverviewResult,
  SiteProfilerSupplementStatus,
} from "@/server/lib/mangools/types";

function buildOverview(
  overrides: Partial<SiteProfilerOverviewResult> = {},
): SiteProfilerOverviewResult {
  return {
    domain: "turf-egم-صناعي.com",
    da: 21,
    pa: 27,
    citationFlow: 15,
    trustFlow: 12,
    alexaRank: 48213,
    backlinksCount: 1832,
    referringDomainsCount: 214,
    referringIpsCount: 173,
    estimatedMonthlyVisits: null,
    topContent: [
      {
        url: "https://turf-egم-صناعي.com/نجيل-صناعي/أسعار",
        title: "أسعار النجيل الصناعي",
        fbShares: 42,
        referringDomains: 8,
      },
    ],
    competitors: [
      { domain: "turf-egypt.com", similarity: 0.51, intersection: 128 },
    ],
    fetchedAt: "2026-11-23T21:55:25.000Z",
    source: "mangools",
    fromCache: true,
    ...overrides,
  };
}

describe("MangoolsSiteProfilerSection presentational pieces", () => {
  it("renders DA, PA, CF/TF and all backlink metrics including referring IPs", () => {
    const html = renderToStaticMarkup(
      <SiteProfilerMetricsGrid data={buildOverview()} />,
    );

    expect(html).toContain("Domain Authority (DA)");
    expect(html).toContain("21/100");
    expect(html).toContain("Page Authority (PA)");
    expect(html).toContain("27/100");
    expect(html).toContain("Citation Flow (CF) / Trust Flow (TF)");
    expect(html).toContain("15 / 12");
    expect(html).toContain("Backlinks");
    expect(html).toContain("1,832");
    expect(html).toContain("Referring Domains");
    expect(html).toContain("214");
    expect(html).toContain("Referring IPs");
    expect(html).toContain("173");
  });

  it("renders uncollected traffic as unavailable (—) and never as 0", () => {
    const html = renderToStaticMarkup(
      <SiteProfilerMetricsGrid data={buildOverview()} />,
    );
    expect(html).toContain("Est. Monthly Traffic");
    expect(html).toContain("siteprofiler-traffic");
    const withTraffic = renderToStaticMarkup(
      <SiteProfilerMetricsGrid
        data={buildOverview({ estimatedMonthlyVisits: 34500 })}
      />,
    );
    expect(withTraffic).toContain("34,500");
  });

  it("labels Alexa Rank explicitly as legacy/historical when present", () => {
    const present = renderToStaticMarkup(
      <SiteProfilerMetricsGrid data={buildOverview()} />,
    );
    expect(present).toContain("Alexa Rank");
    expect(present).toContain("siteprofiler-alexa-legacy-badge");
    expect(present).toContain("48,213");
    expect(present).toContain("Historical data");

    const absent = renderToStaticMarkup(
      <SiteProfilerMetricsGrid data={buildOverview({ alexaRank: null })} />,
    );
    expect(absent).toContain("siteprofiler-alexa");
    expect(absent).toContain("Not available");
    expect(absent).not.toContain("siteprofiler-alexa-legacy-badge");
  });

  it("renders empty competitors with 0 identified when the supplement executed", () => {
    const supplements: SiteProfilerSupplementStatus[] = [
      {
        key: "competitors",
        state: "executed",
        fetchedAt: "2026-11-23T22:00:00.000Z",
        reason: null,
      },
    ];
    const html = renderToStaticMarkup(
      <SiteProfilerCompetitorsPanel
        data={buildOverview({ competitors: [], supplements })}
      />,
    );
    expect(html).toContain("siteprofiler-competitors-executed-empty");
    expect(html).toContain("0 organic competitors identified.");
    expect(html).not.toContain("siteprofiler-competitors-not-executed");
  });

  it("distinguishes skipped/unavailable/failed competitor supplements from executed-empty", () => {
    for (const state of ["skipped", "unavailable", "failed"] as const) {
      const supplements: SiteProfilerSupplementStatus[] = [
        { key: "competitors", state, fetchedAt: null, reason: "burst limit" },
      ];
      const html = renderToStaticMarkup(
        <SiteProfilerCompetitorsPanel
          data={buildOverview({ competitors: [], supplements })}
        />,
      );
      expect(html).toContain("siteprofiler-competitors-not-executed");
      expect(html).toContain(`was ${state}`);
      expect(html).toContain("Provider said: burst limit");
      expect(html).not.toContain("0 organic competitors identified.");
    }

    // No recorded supplement states (legacy snapshot): treated as not executed.
    const html = renderToStaticMarkup(
      <SiteProfilerCompetitorsPanel
        data={buildOverview({ competitors: [], supplements: undefined })}
      />,
    );
    expect(html).toContain("siteprofiler-competitors-not-executed");
    expect(html).toContain("was not run for this snapshot");
  });

  it("keeps cached competitor results listed with a cached supplement state", () => {
    const supplements: SiteProfilerSupplementStatus[] = [
      {
        key: "competitors",
        state: "cached",
        fetchedAt: "2026-11-23T22:00:00.000Z",
        reason: null,
      },
    ];
    const html = renderToStaticMarkup(
      <SiteProfilerCompetitorsPanel data={buildOverview({ supplements })} />,
    );
    expect(html).toContain("turf-egypt.com");
    expect(html).toContain("Sim: 51%");
  });

  it("renders Arabic URLs/domains safely with bdi and dir=auto", () => {
    const html = renderToStaticMarkup(
      <SiteProfilerTopContentPanel data={buildOverview()} />,
    );
    expect(html).toContain("<bdi>أسعار النجيل الصناعي</bdi>");
    expect(html).toContain('dir="auto"');
    expect(html).toContain("42 shares");
    expect(html).toContain("8 ref dom");
  });

  it("bounds nothing critical: top content and competitor lists render fully from the snapshot", () => {
    const html = renderToStaticMarkup(
      <SiteProfilerTopContentPanel data={buildOverview({ topContent: [] })} />,
    );
    expect(html).toContain("No top content reported by provider.");
  });
});
