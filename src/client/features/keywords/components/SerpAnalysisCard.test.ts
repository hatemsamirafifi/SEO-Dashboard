import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { MangoolsKdCalculationResult } from "@/server/lib/mangools/types";
import type { CachedCompetitionResult } from "@/server/features/keywords/services/research/cached-competition";
import { analyzeCachedSerpCompetition } from "@/server/lib/keyword-difficulty";
import type { SerpResultItem } from "@/types/keywords";

// Mock Workers environment for any imported server functions
vi.mock("cloudflare:workers", () => ({ env: {} }));

// oxlint-disable-next-line import/first -- mocks must load before the component under test
import {
  CacheCompetitionResultDetails,
  MangoolsSerpStrengthPanel,
  SerpAnalysisCard,
} from "./SerpAnalysisCard";

function baseItem(overrides: Partial<SerpResultItem> = {}): SerpResultItem {
  return {
    rank: 1,
    title: "Example",
    url: "https://example.com/page",
    domain: "example.com",
    description: "Description",
    etv: null,
    estimatedPaidTrafficCost: null,
    referringDomains: null,
    backlinks: null,
    isNew: false,
    rankChange: null,
    ...overrides,
  };
}

function renderCard(items: SerpResultItem[]): string {
  return renderToStaticMarkup(
    React.createElement(SerpAnalysisCard, {
      items,
      keyword: "seo tools",
      loading: false,
      page: 0,
      pageSize: 10,
      onPageChange: () => {},
    }),
  );
}

describe("SerpAnalysisCard competitive row (spec 007)", () => {
  it("renders enriched metrics with explicit 0 vs unavailable semantics", () => {
    const html = renderCard([
      baseItem({
        domainRank: 42,
        pageRank: 38,
        referringDomains: 1200,
        backlinks: 0,
        etv: null,
        metricStatus: "available",
      }),
    ]);
    // Explicit provider zero renders 0; missing renders —.
    expect(html).toContain("Links 0");
    expect(html).toContain("Est.traffic —");
    expect(html).toContain("DR 42");
    expect(html).toContain("PR 38");
    // Successful enrichment carries no status label.
    expect(html).not.toContain("partial");
    expect(html).not.toContain("failed");
  });

  it("renders an explicit failed state without hiding the base row", () => {
    const html = renderCard([
      baseItem({
        domainRank: null,
        pageRank: null,
        referringDomains: null,
        backlinks: null,
        metricStatus: "failed",
      }),
    ]);
    // Base row content always renders.
    expect(html).toContain("Example");
    expect(html).toContain("example.com");
    // Failure is explicit, never a zero.
    expect(html).toContain("failed");
    expect(html).not.toContain("Links 0");
  });

  it("renders spam score, stale badge, and provider tooltip when provided", () => {
    const html = renderCard([
      baseItem({
        domainRank: 50,
        pageRank: 40,
        referringDomains: 500,
        backlinks: 2500,
        spamScore: 12,
        stale: true,
        provider: "dataforseo",
        fetchedAt: "2026-10-16T12:00:00.000Z",
        metricStatus: "available",
      }),
    ]);
    expect(html).toContain("Spam 12");
    expect(html).toContain("stale");
    expect(html).toContain(
      "Provider: dataforseo (observed 2026-10-16T12:00:00.000Z)",
    );
  });

  it("renders account blocked notice when enrichment is blocked at run-level", () => {
    const html = renderToStaticMarkup(
      React.createElement(SerpAnalysisCard, {
        items: [baseItem()],
        keyword: "seo tools",
        loading: false,
        enrichmentAccountBlocked: "account_paused",
        page: 0,
        pageSize: 10,
        onPageChange: () => {},
      }),
    );
    expect(html).toContain("provider account is paused");
  });

  it("renders no metrics line without enrichment", () => {
    const html = renderCard([baseItem()]);
    expect(html).toContain("Example");
    expect(html).not.toContain("DR ");
    expect(html).not.toContain("Est.traffic");
  });
});

describe("SerpAnalysisCard SERP features (spec 011, T010/T013)", () => {
  it("keeps stored organic positions verbatim when feature blocks render", () => {
    const html = renderToStaticMarkup(
      React.createElement(SerpAnalysisCard, {
        items: [
          baseItem({ rank: 1, title: "One" }),
          baseItem({ rank: 2, title: "Two" }),
          baseItem({ rank: 3, title: "Three" }),
        ],
        features: {
          peopleAlsoAsk: {
            items: [{ question: "Q?", url: null, placement: 2 }],
          },
        },
        keyword: "seo tools",
        loading: false,
        page: 0,
        pageSize: 10,
        onPageChange: () => {},
      }),
    );
    // Stored ranks render in order, unaltered by the PAA block.
    const positions = [...html.matchAll(/<td[^>]*>(\d+)<\/td>/g)].map(
      (m) => m[1],
    );
    expect(positions).toEqual(["1", "2", "3"]);
    // The observed PAA block renders alongside — never as a numbered row.
    expect(html).toContain("People Also Ask");
    expect(html).toContain("Q?");
  });

  it("renders no feature section when no features were observed", () => {
    const html = renderCard([baseItem()]);
    expect(html).not.toContain("serp-feature-block-");
  });
});

describe("SerpAnalysisCard RefDom & cache-only competition panel", () => {
  it("renders RefDom column preserving 0 and null and renders cache-only competition button", () => {
    const html = renderToStaticMarkup(
      React.createElement(SerpAnalysisCard, {
        items: [baseItem()],
        keyword: "إنشاء ملاعب صناعية",
        projectId: "proj-1",
        loading: false,
        page: 0,
        pageSize: 10,
        onPageChange: () => {},
        mangoolsResult: {
          keyword: "إنشاء ملاعب صناعية",
          keywordDifficulty: 18,
          difficultyLabel: "Still Easy",
          source: "mangools",
          status: "available",
          rankUpdatedAt: 1795470925,
          updatedAt: "2026-11-23T21:55:25.000Z",
          platform: "desktop",
          locationCode: 2818,
          languageCode: "ar",
          fromCache: true,
          confidence: "provider_estimate",
          searchIntent: "commercial",
          serpFeatures: ["people_also_ask"],
          competitorMetrics: [
            {
              rank: 1,
              url: "https://example.com/",
              domain: "example.com",
              title: "Test",
              description: "",
              da: 30,
              pa: 22,
              cf: 18,
              tf: 14,
              lps: 25,
              ev: 100,
              links: 12,
              fbShares: 0,
              refDomains: 0,
              refIps: 0,
            },
            {
              rank: 2,
              url: "https://legacy.com/",
              domain: "legacy.com",
              title: "Legacy",
              description: "",
              da: 25,
              pa: 19,
              cf: 15,
              tf: 10,
              lps: 20,
              ev: 80,
              links: 5,
              fbShares: null,
              refDomains: null,
              refIps: null,
            },
          ],
        },
      }),
    );

    expect(html).toContain("RefDom");
    expect(html).toContain(">0<");
    expect(html).toContain("Analyze Competition (Cache Only)");
    expect(html).toContain("0 credits");
    expect(html).toContain("Intent: commercial");
  });
});

describe("SerpAnalysisCard Mangools panel — Stage A-analog URL diagnostics (Phase 2C Part 2)", () => {
  const stageAPanelResult = {
    keyword: "عشب صناعي",
    keywordDifficulty: 0, // Direct provider zero is a valid score.
    source: "mangools",
    status: "available",
    rankUpdatedAt: null,
    updatedAt: "2026-11-28T00:00:00Z",
    platform: "desktop",
    locationCode: 2818,
    languageCode: "ar",
    fromCache: true,
    confidence: "provider_estimate",
    searchIntent: "", // Empty cached metadata must suppress the badge entirely.
    serpFeatures: null,
    competitorMetrics: [
      {
        rank: 1,
        url: "https://www.amazon.example/",
        domain: "www.amazon.example",
        title: "Amazon",
        description: "",
        da: 41,
        pa: 30,
        cf: 28,
        tf: 21,
        lps: 34,
        ev: 900,
        links: 64000,
        fbShares: null,
        refDomains: 5120,
      },
      {
        rank: 2,
        url: "https://www.niche-shop.example/organic-turf-20mm",
        domain: "www.niche-shop.example",
        title: "Specific product page",
        description: "",
        da: 9,
        pa: 11,
        cf: 8,
        tf: 6,
        lps: 8,
        ev: 45,
        links: 9,
        fbShares: null,
        refDomains: 0, // Explicit zero must render as 0, never —.
      },
      {
        rank: 3,
        url: "",
        domain: "marketplace-eg.example",
        title: "Missing URL row",
        description: "",
        da: null,
        pa: null,
        cf: null,
        tf: null,
        lps: null,
        ev: null,
        links: null,
        fbShares: null,
        refDomains: null, // Missing metric renders —.
      },
      {
        rank: 4,
        url: "https://www.amazon.example/",
        domain: "www.amazon.example",
        title: "Amazon repeated",
        description: "",
        da: 41,
        pa: 30,
        cf: 28,
        tf: 21,
        lps: 34,
        ev: 900,
        links: 64000,
        fbShares: null,
        refDomains: 5120,
      },
    ],
  } as unknown as MangoolsKdCalculationResult;

  it("labels missing, root, and duplicate URLs explicitly instead of leaving blank cells", () => {
    const html = renderToStaticMarkup(
      React.createElement(MangoolsSerpStrengthPanel, {
        mangoolsResult: stageAPanelResult,
      }),
    );
    expect(html).toContain("Missing URL");
    expect(html).toContain("Root URL (domain/uncertain scope)");
    expect(html).toContain("Duplicate URL");
    // Host-root authority is never presented as product-page authority.
    expect(html).not.toContain("verified URL-level");
    // Host-root rows are visibly labeled twice (both amazon rows).
    expect(html.match(/Root URL \(domain\/uncertain scope\)/g)?.length).toBe(2);
  });

  it("shows a concise coverage/domain summary line when partial evidence is present", () => {
    const html = renderToStaticMarkup(
      React.createElement(MangoolsSerpStrengthPanel, {
        mangoolsResult: stageAPanelResult,
      }),
    );
    expect(html).toContain("Coverage: 3/4 metric rows");
    expect(html).toContain("2 unique URLs");
    expect(html).toContain("1 missing URL(s)");
    expect(html).toContain("1 duplicate URL(s)");
    expect(html).toContain("2 root URL(s) (domain/uncertain scope)");
  });

  it("shows direct KD 0, marks null KD unavailable, and preserves RefDom 0 vs —", () => {
    const html = renderToStaticMarkup(
      React.createElement(MangoolsSerpStrengthPanel, {
        mangoolsResult: stageAPanelResult,
      }),
    );
    // Keyword difficulty 0 preserved as a numeric score (not "Unavailable").
    expect(html).toContain(">0");
    expect(html).not.toContain("KD: Unavailable");
    // RefDom: explicit 0 preserved, missing metric renders —.
    expect(html).toContain(">0</td>");
    expect(html).toContain(">—</td>");
  });

  it("suppresses the search intent badge for empty cached metadata", () => {
    const emptyIntentHtml = renderToStaticMarkup(
      React.createElement(MangoolsSerpStrengthPanel, {
        mangoolsResult: stageAPanelResult,
      }),
    );
    expect(emptyIntentHtml).not.toContain("Intent:");

    const unavailableKdHtml = renderToStaticMarkup(
      React.createElement(MangoolsSerpStrengthPanel, {
        mangoolsResult: {
          ...stageAPanelResult,
          keywordDifficulty: null,
        } as unknown as MangoolsKdCalculationResult,
      }),
    );
    expect(unavailableKdHtml).toContain("Unavailable");
  });
});

describe("SerpCacheCompetitionBanner — neutral weak-page labeling (Phase 2C Part 2)", () => {
  const assessment = analyzeCachedSerpCompetition({
    keyword: "عشب صناعي",
    provider: "serper",
    locationCode: 2818,
    languageCode: "ar",
    device: "desktop",
    serpFeatures: ["people_also_ask"],
    searchIntent: "commercial",
    nonOrganicCount: 0,
    items: [
      {
        rank: 1,
        url: "https://example-turf.com/",
        domain: "example-turf.com",
        title: "Root URL entry",
        description: "",
        da: 22,
        pa: 14,
        lps: 9,
      },
      {
        rank: 2,
        url: "https://shop-turf.example.com/p/cheap-turf",
        domain: "shop-turf.example.com",
        title: "Cheap turf page",
        description: "",
        da: 8,
        pa: 9,
        lps: 6,
        refDomains: 4,
      },
      {
        rank: 3,
        url: "https://example-turf.com/",
        domain: "example-turf.com",
        title: "Root URL repeated",
        description: "",
        da: 22,
        pa: 14,
        lps: 9,
      },
    ],
  });

  const bannerResult: CachedCompetitionResult = {
    found: true,
    creditsConsumed: 0,
    calibrationStatus: "calibration_blocked",
    resolution: {
      keywordDifficulty: null,
      kdSource: null,
      kdSourceLabel: "None observed",
      kdMode: "serp_competition_only",
      providerMeasuredAt: "2026-11-25T00:00:00Z",
      fetchedAt: "2026-11-25T00:00:00Z",
      freshness: "unknown",
      market: 2818,
      language: "ar",
      device: "desktop",
      evidenceCoverage: "partial",
      evidenceReference: null,
      missingEvidenceReasons: [
        "URL-level Referring Domains (RefDomains) not present",
      ],
      competitionAssessment: assessment,
    },
    message: "Cache-only SERP competition analyzed.",
  };

  it("labels weaker-page evidence neutrally and never claims easy outranking", () => {
    const html = renderToStaticMarkup(
      React.createElement(CacheCompetitionResultDetails, {
        result: bannerResult,
      }),
    );
    expect(html).toContain("Observed low-authority pages");
    expect(html).toContain("No numeric KD fabricated");
    expect(html).not.toMatch(/easy to outrank/i);
    // Root URL observed low LPS (9) must NOT count as a weak product page:
    // only the verified specific page does.
    expect(html).toContain("1 root URL(s) (domain/uncertain scope)");
    expect(
      html.match(/1 product page\(s\) with verified URL-level authority/),
    ).toBeTruthy();
  });

  it("surfaces repeated domains, missing evidence, coverage, and available SERP metadata", () => {
    const html = renderToStaticMarkup(
      React.createElement(CacheCompetitionResultDetails, {
        result: bannerResult,
      }),
    );
    expect(html).toContain("Repeated domains:");
    expect(html).toContain("example-turf.com (2x)");
    expect(html).toContain("Missing link metrics:");
    expect(html).toContain("Coverage: <strong>partial</strong>");
    expect(html).toContain("Search intent: commercial");
    expect(html).toContain("SERP features: 1 observed (people_also_ask)");
    expect(html).toContain("Engine C: inactive_blocked");
    expect(html).toContain("Show Competition Evidence");
  });
});
