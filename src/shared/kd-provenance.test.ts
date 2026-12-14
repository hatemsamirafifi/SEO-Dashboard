import { describe, expect, it } from "vitest";
import {
  getKdSourceLabel,
  KD_SOURCE_LABELS,
  normalizeKdProviderId,
  resolveRowKdProvenance,
} from "./kd-provenance";
import type { KeywordResearchRow } from "@/types/keywords";

function makeRow(
  overrides: Partial<KeywordResearchRow> = {},
): KeywordResearchRow {
  return {
    keyword: "عشب صناعي",
    searchVolume: 1000,
    trend: [],
    cpc: 0.5,
    competition: 0.4,
    intent: "commercial",
    keywordDifficulty: null,
    ...overrides,
  };
}

describe("kd-provenance attribution", () => {
  it("normalizes canonical KD source labels without defaulting unknown to SE Ranking", () => {
    expect(normalizeKdProviderId("mangools")).toBe("mangools");
    expect(normalizeKdProviderId("mangools_kd")).toBe("mangools");
    expect(normalizeKdProviderId("mangools_serp")).toBe("mangools");
    expect(getKdSourceLabel("mangools")).toBe(KD_SOURCE_LABELS.mangools);

    expect(normalizeKdProviderId("seranking")).toBe("seranking");
    expect(getKdSourceLabel("seranking")).toBe("SE Ranking");

    expect(normalizeKdProviderId("dataforseo")).toBe("dataforseo");
    expect(normalizeKdProviderId("dataforseo_historical")).toBe("dataforseo");
    expect(getKdSourceLabel("dataforseo")).toBe("DataForSEO — Historical");

    expect(normalizeKdProviderId("openseo_estimated")).toBe(
      "openseo_estimated",
    );
    expect(getKdSourceLabel("openseo_estimated")).toBe("OpenSEO — Estimated");

    expect(normalizeKdProviderId(null)).toBe("unknown");
    expect(normalizeKdProviderId(undefined)).toBe("unknown");
    expect(normalizeKdProviderId("")).toBe("unknown");
    expect(normalizeKdProviderId("serper")).toBe("unknown");
    expect(getKdSourceLabel(null)).toBe("Unknown Source");
  });

  it("never infers KD source from R2 cache key prefixes such as dataforseo-cache/", () => {
    expect(normalizeKdProviderId("dataforseo-cache/keyword_overview")).toBe(
      "unknown",
    );
    expect(getKdSourceLabel("dataforseo-cache/2818/ar")).toBe("Unknown Source");

    const row = makeRow({
      keywordDifficulty: 24,
      attribution: [
        {
          source: "serper",
          keyword: "عشب صناعي",
          observedAt: "2026-11-27T00:00:00Z",
          cacheStatus: "hit",
          confidence: "observed",
        },
      ],
    });
    const resolved = resolveRowKdProvenance(row);
    expect(resolved.difficulty).toBe(24);
    expect(resolved.sourceId).toBe("unknown");
    expect(resolved.sourceLabel).toBe("Unknown Source");
  });

  it("attributes DataForSEO historical KD accurately and preserves numeric 0", () => {
    const row = makeRow({
      keywordDifficulty: 0,
      metricSources: {
        searchVolume: "google_ads",
        cpc: "google_ads",
        keywordDifficulty: "dataforseo_historical",
      },
    });
    const resolved = resolveRowKdProvenance(row);
    expect(resolved.difficulty).toBe(0);
    expect(resolved.sourceId).toBe("dataforseo");
    expect(resolved.sourceLabel).toBe("DataForSEO — Historical");
  });

  it("respects explicit Mangools KD when primary keywordDifficulty is null or Mangools is selected", () => {
    const row = makeRow({
      keywordDifficulty: null,
      selectedDifficultySource: "mangools",
      mangoolsDifficulty: {
        difficulty: 18,
        updatedAt: "2026-11-23T21:55:25Z",
        rankUpdatedAt: 1795470925,
        platform: "desktop",
        status: "available",
        stale: true,
        evidenceCoverage: "high",
      },
    });
    const resolved = resolveRowKdProvenance(row);
    expect(resolved.difficulty).toBe(18);
    expect(resolved.sourceId).toBe("mangools");
    expect(resolved.sourceLabel).toBe("Mangools");
    expect(resolved.stale).toBe(true);
    expect(resolved.evidenceCoverage).toBe("high");
  });
});
