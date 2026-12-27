import { describe, expect, it } from "vitest";
import { getBuiltinSamSkills } from "./builtinSkills";
import { buildActiveSkillExecutionContext } from "./samSkillOrchestrator";
import { analyzePublicPage } from "../research/samWebResearchTools";
import { extractLongTailKeywordIdeas } from "../research/samKeywordIntelligence";
import { compareContentCoverage } from "../research/samWebResearchHelpers";
import {
  createInMemoryTaskStorage,
  createSamTaskStore,
} from "../samTaskLifecycle";

const SYNTHETIC_TARGET_EN = `<!doctype html><html lang="en"><head><title>Acme Heat Pumps</title><meta name="description" content="Efficient residential heat pumps and solar water heaters."></head><body><h1>Residential Heat Pumps</h1><h2>Energy Efficiency Basics</h2><p>Compare residential heat pump sizing and seasonal efficiency ratings for family homes.</p><a href="https://acme-example.test/installation">Installation</a></body></html>`;

const SYNTHETIC_COMP_EN = `<!doctype html><html lang="en"><head><title>Best Residential Heat Pumps Guide</title></head><body><h1>Best Residential Heat Pumps</h1><h2>Maintenance Checklist</h2><h2>Rebate and Cost Breakdown</h2><h2>Noise Levels Comparison</h2><p>Detailed comparison of sizing, rebates, maintenance, and acoustic performance.</p></body></html>`;

const SYNTHETIC_TARGET_AR = `<!doctype html><html lang="ar" dir="rtl"><head><title>أجهزة التدفئة المنزلية</title></head><body><h1>حلول التدفئة المنزلية الحديثة</h1><h2>دليل اختيار السخان الشمسي</h2><p>مقارنة عملية لأنظمة التدفئة المنزلية الموفرة للطاقة في المنازل الحديثة.</p></body></html>`;

const SYNTHETIC_COMP_AR = `<!doctype html><html lang="ar" dir="rtl"><head><title>مقارنة أسعار التدفئة المركزية</title></head><body><h1>أسعار التدفئة المركزية</h1><h2>تكلفة التركيب والصيانة</h2><h2>مقارنة الغاز والطاقة الشمسية</h2><p>تحليل شامل لتكلفة التركيب والصيانة الدورية لأنظمة التدفئة المنزلية.</p></body></html>`;

function mockFetch(pages: Record<string, string>): typeof fetch {
  return (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const html = pages[url];
    if (!html)
      return Promise.resolve(new Response("Not found", { status: 404 }));
    return Promise.resolve(
      new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );
  };
}

describe("SAM-3.7 human-first-seo-writer end-to-end workflow (no GSC/GA4/paid)", () => {
  it("runs stages A-H contract in English without project, GSC, GA4, or paid providers", async () => {
    const skill = getBuiltinSamSkills().find(
      (s) => s.slug === "human-first-seo-writer",
    )!;
    expect(skill.workflowStages.map((s) => s.id)).toEqual([
      "stage_a",
      "stage_b",
      "stage_c",
      "stage_d",
      "stage_e",
      "stage_f",
      "stage_g",
      "stage_h",
    ]);
    expect(skill.outputSchema).toHaveLength(13);
    expect(skill.requiredApprovals).toContain("external_publish");

    const ctx = buildActiveSkillExecutionContext({
      activeSkills: [skill],
      authorizedToolNames: [
        "web_fetch",
        "analyze_page",
        "crawl_website",
        "extract_keyword_ideas",
        "analyze_content_gap",
      ],
      providedInputs: {
        primaryKeywordOrObjective: "residential heat pump sizing",
        targetWebsite: "https://acme-example.test",
        researchMode: "external_website",
      },
    });
    expect(ctx.missingRequiredInputs).toEqual([]);
    expect(ctx.allowedToolsIntersection).not.toContain(
      "get_search_console_performance",
    );

    const fetchImpl = mockFetch({
      "https://acme-example.test/": SYNTHETIC_TARGET_EN,
      "https://comp-example.test/guide": SYNTHETIC_COMP_EN,
    });
    const opts = {
      fetchOptions: {
        validateUrl: (u: string) => Promise.resolve(u),
        fetchImpl,
      },
    };
    const target = await analyzePublicPage("https://acme-example.test/", opts);
    const comp = await analyzePublicPage(
      "https://comp-example.test/guide",
      opts,
    );
    expect(target.ok && comp.ok).toBe(true);
    if (!target.ok || !comp.ok) return;

    const gap = compareContentCoverage({
      targetPages: [target.page],
      competitorPages: [comp.page],
    });
    expect(gap.missingTopicsOnTarget.length).toBeGreaterThan(0);

    const ideas = extractLongTailKeywordIdeas({
      seedTopics: ["residential heat pump sizing"],
      existingHeadings: target.page.headingOutline.map((h) => h.text),
      competitorHeadings: comp.page.headingOutline.map((h) => h.text),
      language: "en",
    });
    expect(ideas.ideas.length).toBeGreaterThan(0);
    expect(ideas.ideas.every((i) => i.searchVolume === null)).toBe(true);
    expect(ideas.ideas.every((i) => i.keywordDifficulty === null)).toBe(true);
    expect(ideas.ideas.every((i) => i.cpc === null)).toBe(true);
  });

  it("runs Arabic RTL workflow with checkpoint/resume across stages", async () => {
    const fetchImpl = mockFetch({
      "https://heat-example.test/": SYNTHETIC_TARGET_AR,
      "https://comp-heat.test/prices": SYNTHETIC_COMP_AR,
    });
    const opts = {
      fetchOptions: {
        validateUrl: (u: string) => Promise.resolve(u),
        fetchImpl,
      },
    };
    const target = await analyzePublicPage("https://heat-example.test/", opts);
    const comp = await analyzePublicPage("https://comp-heat.test/prices", opts);
    expect(target.ok && comp.ok).toBe(true);
    if (!target.ok || !comp.ok) return;

    const ideas = extractLongTailKeywordIdeas({
      seedTopics: ["التدفئة المركزية للمنازل"],
      existingHeadings: target.page.headingOutline.map((h) => h.text),
      competitorHeadings: comp.page.headingOutline.map((h) => h.text),
      language: "ar",
    });
    expect(ideas.ideas.length).toBeGreaterThan(0);
    expect(
      ideas.ideas.some((i) => i.provenance === "public_web_observation"),
    ).toBe(true);
    expect(ideas.ideas.some((i) => i.provenance === "ai_inferred_idea")).toBe(
      true,
    );

    const store = createSamTaskStore(createInMemoryTaskStorage());
    const task = await store.createTask({
      generationId: "gen_writer_ar",
      sessionId: "sess_writer_ar",
      organizationId: "org_1",
      projectId: null,
      researchMode: "external_website",
      targetWebsite: "https://heat-example.test",
      executionProfile: "unlimited",
      userObjective: "اكتب مقال سيو كامل عن التدفئة المركزية للمنازل",
      activeSkills: [{ slug: "human-first-seo-writer", version: "1.0.0" }],
    });
    const checkpointed = await store.transitionState(task, "checkpointed", {
      stageKey: "writing_article",
      pauseReason: "output_window",
    });
    const loaded = await store.loadActiveTask();
    expect(loaded?.state).toBe("checkpointed");
    expect(loaded?.stageKey).toBe("writing_article");
    expect(loaded?.activeSkills[0]?.slug).toBe("human-first-seo-writer");
    expect(loaded?.projectId).toBeNull();
    expect(checkpointed.researchMode).toBe("external_website");
  });
});
