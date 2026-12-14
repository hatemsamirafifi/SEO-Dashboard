import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));

const mockR2 = new Map<string, unknown>();
vi.mock("@/server/lib/r2-cache", () => ({
  getCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  getStaleCached: vi.fn(async (key: string) => mockR2.get(key) ?? null),
  setCached: vi.fn(async (key: string, data: unknown) => {
    mockR2.set(key, data);
  }),
}));

import {
  classifyProjectKeywordRelevance,
  loadProjectRelevanceContext,
  saveProjectRelevanceOverride,
  type ProjectRelevanceContext,
} from "./project-relevance";

describe("Project-Aware Keyword Relevance Intelligence", () => {
  beforeEach(() => {
    mockR2.clear();
  });

  const turfProjectContext: ProjectRelevanceContext = {
    projectId: "proj_turf",
    organizationId: "org_1",
    domain: "sports-ms.com",
    businessTokens: new Set([
      "انشاء",
      "ملاعب",
      "ملعب",
      "نجيل",
      "صناعي",
      "ترتان",
      "كرة",
      "قدم",
      "تجهيز",
      "توريد",
      "شركة",
    ]),
    pageTokens: new Set(["نجيل", "صناعي", "ترتان", "خماسي"]),
    savedKeywordTokens: new Set(["اسعار", "تكلفة", "ملاعب"]),
    overrides: new Map(),
  };

  it("classifies commercial, informational, broader, and off-business craft/translation modifiers accurately", () => {
    const commercial = classifyProjectKeywordRelevance({
      keyword: "شركة انشاء ملاعب صناعية",
      seedKeyword: "إنشاء ملاعب صناعية",
      languageCode: "ar",
      hasCompetitorSource: false,
      context: turfProjectContext,
    });
    expect(commercial.category).toBe("direct_commercial");

    const phrase = classifyProjectKeywordRelevance({
      keyword: "انشاء ملعب كرة قدم صناعي",
      seedKeyword: "إنشاء ملاعب صناعية",
      languageCode: "ar",
      hasCompetitorSource: false,
      context: turfProjectContext,
    });
    expect(["direct_commercial", "informational", "broader_topical"]).toContain(
      phrase.category,
    );
    expect(phrase.category).not.toBe("low_relevance");

    const info = classifyProjectKeywordRelevance({
      keyword: "تكلفة انشاء ملاعب كرة قدم صغيرة",
      seedKeyword: "إنشاء ملاعب صناعية",
      languageCode: "ar",
      hasCompetitorSource: true,
      context: turfProjectContext,
    });
    expect(info.category).not.toBe("low_relevance");

    // Off-business craft model ("صنع مجسم ملعب كرة القدم") must be downgraded!
    const craft = classifyProjectKeywordRelevance({
      keyword: "صنع مجسم ملعب كرة القدم",
      seedKeyword: "إنشاء ملاعب صناعية",
      languageCode: "ar",
      hasCompetitorSource: false,
      context: turfProjectContext,
    });
    expect(craft.category).toBe("low_relevance");
    expect(craft.mismatchSignals.length).toBeGreaterThan(0);

    // Off-business translation query ("ملعب صناعي بالانجليزي") must be downgraded!
    const translation = classifyProjectKeywordRelevance({
      keyword: "ملعب صناعي بالانجليزي",
      seedKeyword: "إنشاء ملاعب صناعية",
      languageCode: "ar",
      hasCompetitorSource: false,
      context: turfProjectContext,
    });
    expect(translation.category).toBe("low_relevance");
  });

  it("adapts dynamically to any unrelated project context (e.g. craft store) without hardcoded rules", () => {
    const craftStoreContext: ProjectRelevanceContext = {
      projectId: "proj_crafts",
      organizationId: "org_2",
      domain: "crafts-diy.example",
      businessTokens: new Set([
        "مجسم",
        "مجسمات",
        "صنع",
        "يدوية",
        "ملاعب",
        "ملعب",
      ]),
      pageTokens: new Set(["ورق", "صلصال"]),
      savedKeywordTokens: new Set(),
      overrides: new Map(),
    };

    const res = classifyProjectKeywordRelevance({
      keyword: "صنع مجسم ملعب كرة القدم",
      seedKeyword: "صنع مجسم ملعب",
      languageCode: "ar",
      hasCompetitorSource: false,
      context: craftStoreContext,
    });
    expect(res.category).not.toBe("low_relevance");
    expect(res.mismatchSignals).toHaveLength(0);
  });

  it("persists and applies user relevance overrides from R2 at 0 credits", async () => {
    await saveProjectRelevanceOverride({
      organizationId: "org_1",
      projectId: "proj_turf",
      keyword: "صنع مجسم ملعب كرة القدم",
      category: "informational",
    });

    const ctx = await loadProjectRelevanceContext({
      organizationId: "org_1",
      projectId: "proj_turf",
    });
    const overridden = classifyProjectKeywordRelevance({
      keyword: "صنع مجسم ملعب كرة القدم",
      seedKeyword: "إنشاء ملاعب صناعية",
      languageCode: "ar",
      hasCompetitorSource: false,
      context: ctx,
    });

    expect(overridden.category).toBe("informational");
    expect(overridden.overridden).toBe(true);
  });
});
