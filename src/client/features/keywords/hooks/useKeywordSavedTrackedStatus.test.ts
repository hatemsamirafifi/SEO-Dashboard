import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ waitUntil: vi.fn(), env: {} }));
vi.mock("@/serverFunctions/keywords", () => ({
  getKeywordSavedAndTrackedStatusFn: vi.fn(),
}));

import type {
  KeywordSavedAndTrackedStatusResult,
  TrackedDevice,
} from "@/server/features/keywords/services/research/saved-tracked-status";
import {
  boundStatusKeywords,
  buildKeywordStatusMaps,
  statusKeywordKey,
  SAVED_TRACKED_STATUS_MAX_KEYWORDS,
  trackedDeviceScopeLabel,
} from "./useKeywordSavedTrackedStatus";

describe("statusKeywordKey", () => {
  it("matches saveKeywords normalization (trim + lowercase); keeps Arabic variants distinct", () => {
    expect(statusKeywordKey(" SEO Tips ")).toBe("seo tips");
    expect(statusKeywordKey("إنشاء ملاعب")).toBe("إنشاء ملاعب");
    // Distinct Arabic spellings remain distinct keys:
    expect(statusKeywordKey("إنشاء")).not.toBe(statusKeywordKey("انشاء"));
  });
});

describe("boundStatusKeywords", () => {
  it("dedupes by normalized key while keeping the first spelling", () => {
    expect(boundStatusKeywords([" A ", "a", "B", "b"])).toEqual([" A ", "B"]);
    expect(boundStatusKeywords([])).toEqual([]);
    expect(boundStatusKeywords(["  ", ""])).toEqual([]);
  });

  it("caps at the 500-keyword read bound", () => {
    const many = Array.from({ length: 700 }, (_, i) => `kw ${i}`);
    expect(boundStatusKeywords(many)).toHaveLength(
      SAVED_TRACKED_STATUS_MAX_KEYWORDS,
    );
  });
});

describe("buildKeywordStatusMaps", () => {
  it("indexes saved & tracked statuses by normalized keyword", () => {
    const result: KeywordSavedAndTrackedStatusResult = {
      projectId: "proj_a",
      locationCode: 2818,
      languageCode: "ar",
      entries: [
        {
          keyword: "ملاعب",
          normalizedKeyword: "ملاعب",
          saved: {
            isSaved: true,
            duplicateCount: 1,
            matches: [{ id: "1", keyword: "ملاعب" }],
          },
          tracked: { isTracked: true, devices: ["desktop"], configIds: ["c1"] },
        },
      ],
      activeConfigs: [],
    };
    const maps = buildKeywordStatusMaps(result);
    expect(maps.savedStatusByKeyword.get("ملاعب")?.isSaved).toBe(true);
    expect(maps.trackedStatusByKeyword.get("ملاعب")?.devices).toEqual([
      "desktop",
    ]);
    expect(maps.savedStatusByKeyword.get("missing")).toBeUndefined();
  });

  it("returns empty maps for undefined results", () => {
    const maps = buildKeywordStatusMaps(undefined);
    expect(maps.savedStatusByKeyword.size).toBe(0);
    expect(maps.trackedStatusByKeyword.size).toBe(0);
  });
});

describe("trackedDeviceScopeLabel", () => {
  it("renders Desktop, Mobile, or Desktop + Mobile", () => {
    expect(
      trackedDeviceScopeLabel(["desktop", "mobile"] as TrackedDevice[]),
    ).toBe("Desktop + Mobile");
    expect(trackedDeviceScopeLabel(["desktop"] as TrackedDevice[])).toBe(
      "Desktop",
    );
    expect(trackedDeviceScopeLabel(["mobile"] as TrackedDevice[])).toBe(
      "Mobile",
    );
    expect(trackedDeviceScopeLabel([])).toBe("");
    expect(trackedDeviceScopeLabel(undefined)).toBe("");
  });
});
