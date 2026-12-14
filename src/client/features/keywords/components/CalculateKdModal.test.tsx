import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn(), env: {} }));
vi.mock("@/serverFunctions/keywords", () => ({
  checkOnDemandKeywordDifficulty: vi.fn(),
  calculateOnDemandKeywordDifficulty: vi.fn(),
  analyzeCachedKeywordCompetitionFn: vi.fn(),
}));

import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { CalculateKdModal } from "./CalculateKdModal";
import { KeywordDifficultyCell } from "./KeywordDifficultyCell";
import type { KeywordResearchRow } from "@/types/keywords";

describe("CalculateKdModal and KeywordDifficultyCell (Static Markup Verification)", () => {
  it("renders KeywordDifficultyCell with 'Calculate' button when KD is null", () => {
    let triggered = false;
    const mockRow: KeywordResearchRow = {
      keyword: "إنشاء ملاعب صناعية",
      searchVolume: 1200,
      trend: [],
      cpc: 0.85,
      competition: 0.5,
      intent: "commercial",
      keywordDifficulty: null,
    };

    const html = renderToStaticMarkup(
      <KeywordDifficultyCell
        row={mockRow}
        onCalculateKd={() => {
          triggered = true;
        }}
      />,
    );

    expect(html).toContain("Calculate");
    expect(html).toContain("Calculate KD on-demand");
    expect(triggered).toBe(false);
  });

  it("renders KeywordDifficultyCell with KD value and Mangools source badge", () => {
    const mockRow: KeywordResearchRow = {
      keyword: "إنشاء ملاعب صناعية",
      searchVolume: 1200,
      trend: [],
      cpc: 0.85,
      competition: 0.5,
      intent: "commercial",
      keywordDifficulty: null,
      selectedDifficultySource: "mangools",
      mangoolsDifficulty: {
        difficulty: 18,
        updatedAt: "2026-11-23T21:55:25Z",
        rankUpdatedAt: 1795470925,
        platform: "desktop",
        status: "available",
      },
    };

    const html = renderToStaticMarkup(<KeywordDifficultyCell row={mockRow} />);

    expect(html).toContain("18");
    expect(html).toContain("Mangools");
    expect(html).toContain("Still Easy");
    expect(html).not.toContain("Calculate KD on-demand");
  });

  it("renders KeywordDifficultyCell with numeric 0 as valid KD", () => {
    const mockRow: KeywordResearchRow = {
      keyword: "سهل جدا",
      searchVolume: 50,
      trend: [],
      cpc: 0.1,
      competition: 0.1,
      intent: "informational",
      keywordDifficulty: 0,
      selectedDifficultySource: "mangools",
      mangoolsDifficulty: {
        difficulty: 0,
        updatedAt: "2026-11-23T21:55:25Z",
        rankUpdatedAt: 1795470925,
        platform: "desktop",
        status: "available",
      },
    };

    const html = renderToStaticMarkup(<KeywordDifficultyCell row={mockRow} />);

    expect(html).toContain(">0<");
    expect(html).toContain("Mangools");
    expect(html).toContain("Easy");
  });

  it("renders KeywordDifficultyCell with SE Ranking source badge", () => {
    const mockRow: KeywordResearchRow = {
      keyword: "إنشاء ملاعب صناعية",
      searchVolume: 1200,
      trend: [],
      cpc: 0.85,
      competition: 0.5,
      intent: "commercial",
      keywordDifficulty: 35,
      selectedDifficultySource: "seranking",
    };

    const html = renderToStaticMarkup(<KeywordDifficultyCell row={mockRow} />);

    expect(html).toContain("35");
    expect(html).toContain("SE Ranking");
  });

  it("renders CalculateKdModal in open state with Arabic keyword and RTL safety bdi", () => {
    const html = renderToStaticMarkup(
      <CalculateKdModal
        isOpen={true}
        onClose={() => {}}
        keyword="إنشاء ملاعب صناعية"
        projectId="test-proj-123"
        locationCode={2818}
        languageCode="ar"
        onSuccess={() => {}}
      />,
    );

    expect(html).toContain("Calculate Keyword Difficulty");
    expect(html).toContain("إنشاء ملاعب صناعية");
    expect(html).toContain("<bdi>إنشاء ملاعب صناعية</bdi>");
    expect(html).toContain('dir="auto"');
    expect(html).toContain("Desktop");
    expect(html).toContain("Mobile");
    expect(html).toContain("Egypt (2818) · Arabic");
    expect(html).toContain("Cancel");
    expect(html).toContain("Analyze Competition (Cache Only)");
  });

  it("renders honest KD provenance badges for DataForSEO Historical, OpenSEO Estimated, Unknown Source, and Stale", () => {
    const dfsHtml = renderToStaticMarkup(
      <KeywordDifficultyCell
        row={{
          keyword: "عشب صناعي",
          searchVolume: 1000,
          trend: [],
          cpc: 0.5,
          competition: 0.4,
          intent: "commercial",
          keywordDifficulty: 29,
          metricSources: {
            searchVolume: "seranking",
            cpc: "seranking",
            keywordDifficulty: "dataforseo_historical",
          },
        }}
      />,
    );
    expect(dfsHtml).toContain("DataForSEO — Historical");
    expect(dfsHtml).not.toContain("SE Ranking");

    const estHtml = renderToStaticMarkup(
      <KeywordDifficultyCell
        row={{
          keyword: "عشب صناعي",
          searchVolume: 1000,
          trend: [],
          cpc: 0.5,
          competition: 0.4,
          intent: "commercial",
          keywordDifficulty: 31,
          selectedDifficultySource: "openseo_estimated",
        }}
      />,
    );
    expect(estHtml).toContain("OpenSEO — Estimated");

    const unknownHtml = renderToStaticMarkup(
      <KeywordDifficultyCell
        row={{
          keyword: "عشب صناعي",
          searchVolume: 1000,
          trend: [],
          cpc: 0.5,
          competition: 0.4,
          intent: "commercial",
          keywordDifficulty: 42,
        }}
      />,
    );
    expect(unknownHtml).toContain("Unknown Source");
    expect(unknownHtml).not.toContain("SE Ranking");

    const staleHtml = renderToStaticMarkup(
      <KeywordDifficultyCell
        row={{
          keyword: "عشب صناعي",
          searchVolume: 1000,
          trend: [],
          cpc: 0.5,
          competition: 0.4,
          intent: "commercial",
          keywordDifficulty: 18,
          selectedDifficultySource: "mangools",
          mangoolsDifficulty: {
            difficulty: 18,
            updatedAt: "2026-10-01T00:00:00Z",
            rankUpdatedAt: 1790812800,
            platform: "desktop",
            status: "available",
            stale: true,
          },
        }}
      />,
    );
    expect(staleHtml).toContain("Stale");
  });

  it("does not render modal contents when isOpen is false", () => {
    const html = renderToStaticMarkup(
      <CalculateKdModal
        isOpen={false}
        onClose={() => {}}
        keyword="إنشاء ملاعب صناعية"
        projectId="test-proj-123"
        locationCode={2818}
        languageCode="ar"
        onSuccess={() => {}}
      />,
    );

    expect(html).toBe("");
  });

  it("renders Unavailable badge and Ev: Partial when numeric KD is absent without Calculate handler", () => {
    const unavailableHtml = renderToStaticMarkup(
      <KeywordDifficultyCell
        row={{
          keyword: "عشب صناعي",
          searchVolume: 1000,
          trend: [],
          cpc: 0.5,
          competition: 0.4,
          intent: "commercial",
          keywordDifficulty: null,
        }}
      />,
    );
    expect(unavailableHtml).toContain("Unavailable");
    expect(unavailableHtml).toContain("Engine C is inactive_blocked");

    const evHtml = renderToStaticMarkup(
      <KeywordDifficultyCell
        row={{
          keyword: "عشب صناعي",
          searchVolume: 1000,
          trend: [],
          cpc: 0.5,
          competition: 0.4,
          intent: "commercial",
          keywordDifficulty: 18,
          selectedDifficultySource: "mangools",
          mangoolsDifficulty: {
            difficulty: 18,
            updatedAt: "2026-10-01T00:00:00Z",
            rankUpdatedAt: 1790812800,
            platform: "desktop",
            status: "available",
            evidenceCoverage: "partial",
          },
        }}
      />,
    );
    expect(evHtml).toContain("Ev: Partial");
  });
});
