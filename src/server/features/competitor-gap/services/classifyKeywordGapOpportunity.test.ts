import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

import { classifyKeywordGapOpportunity } from "./MangoolsCompetitorResearchService";
import type { MangoolsKeywordGapItem } from "@/server/lib/mangools/types";

function makeGapItem(
  overrides: Partial<MangoolsKeywordGapItem> = {},
): MangoolsKeywordGapItem {
  return {
    keyword: "عشب صناعي",
    searchVolume: 1200,
    keywordDifficulty: null,
    cpc: 0.4,
    competition: null,
    opportunityScore: 50,
    targetPosition: null,
    competitorPositions: { "turf-egypt.com": 2 },
    ...overrides,
  };
}

describe("classifyKeywordGapOpportunity", () => {
  it("keeps null KD unknown and never synthesizes 50 or promotes to high", () => {
    const res = classifyKeywordGapOpportunity(
      makeGapItem({ keywordDifficulty: null }),
    );
    expect(res.difficultyStatus).toBe("unknown");
    expect(res.priority).not.toBe("high");
    expect(res.missingDifficultyReason).toBeTruthy();
  });

  it("treats out-of-range or non-finite KD as invalid/unknown and never promotes to high", () => {
    for (const bad of [-5, 105, 150, Number.NaN]) {
      const res = classifyKeywordGapOpportunity(
        makeGapItem({ keywordDifficulty: bad }),
      );
      expect(res.difficultyStatus).toBe("unknown");
      expect(res.priority).toBe("medium");
      expect(res.missingDifficultyReason).toBeTruthy();

      const lowRes = classifyKeywordGapOpportunity(
        makeGapItem({ keywordDifficulty: bad, searchVolume: 0 }),
      );
      expect(lowRes.priority).toBe("low");
    }
  });

  it("preserves KD = 0 as known and classifies low-KD opportunity cleanly", () => {
    const res = classifyKeywordGapOpportunity(
      makeGapItem({ keywordDifficulty: 0, searchVolume: 1000 }),
    );
    expect(res.difficultyStatus).toBe("known");
    expect(res.missingDifficultyReason).toBeNull();
    expect(res.priority).toBe("high");
  });

  it("classifies valid numeric KD buckets deterministically (15, 45, 70)", () => {
    expect(
      classifyKeywordGapOpportunity(
        makeGapItem({ keywordDifficulty: 15, searchVolume: 900 }),
      ),
    ).toMatchObject({ difficultyStatus: "known", priority: "high" });

    // Boundary check: KD <= 45 with top-10 competitor and volume >= 100 is high; KD 70 is medium
    expect(
      classifyKeywordGapOpportunity(
        makeGapItem({ keywordDifficulty: 45, searchVolume: 900 }),
      ),
    ).toMatchObject({ difficultyStatus: "known", priority: "high" });

    expect(
      classifyKeywordGapOpportunity(
        makeGapItem({ keywordDifficulty: 70, searchVolume: 900 }),
      ),
    ).toMatchObject({ difficultyStatus: "known", priority: "medium" });

    expect(
      classifyKeywordGapOpportunity(
        makeGapItem({
          keywordDifficulty: 70,
          searchVolume: 900,
          competitorPositions: { "turf-egypt.com": 35 },
        }),
      ),
    ).toMatchObject({ difficultyStatus: "known", priority: "low" });
  });
});
