import { describe, expect, it } from "vitest";
import { selectSamActiveTools } from "./samToolSelection";

const ALL_SAM_TOOLS = [
  "get_product_info",
  "fetch_page",
  "whoami",
  "analyze_seo_project",
  "list_seo_action_plans",
  "get_seo_action_plan",
  "get_seo_action_items",
  "verify_seo_action_progress",
  "list_saved_keywords",
  "research_keywords",
  "save_keywords",
  "get_domain_overview",
  "get_domain_keyword_suggestions",
  "get_backlinks_overview",
  "get_backlinks_profile",
  "get_serp_results",
  "get_keyword_gap",
  "get_mangools_cached_intelligence",
  "get_open_page_rank_intelligence",
  "get_serper_cached_keywords",
  "get_kgr_cached_intelligence",
  "get_rank_tracker",
  "get_ranked_keywords",
  "find_serp_competitors",
  "search_local_businesses",
  "get_local_serp_results",
  "get_google_business_questions",
  "get_keyword_metrics",
  "get_search_console_performance",
  "get_google_ads_overview",
  "inspect_urls",
  "run_site_audit",
  "get_audit_status",
  "get_audit_issues",
  "get_audit_pages",
  "start_autopilot_run",
  "get_autopilot_run",
  "list_autopilot_runs",
  "cancel_autopilot_run",
  "resume_autopilot_run",
  "set_context",
];

describe("selectSamActiveTools", () => {
  it("always empties activeTools during synthesize and recover stages", () => {
    expect(
      selectSamActiveTools({
        request: "اعمل تحليل شامل للموقع",
        task: "comprehensive",
        stage: "synthesize",
        allToolNames: ALL_SAM_TOOLS,
      }),
    ).toEqual([]);
    expect(
      selectSamActiveTools({
        request: "Any request",
        task: "standard",
        stage: "recover",
        allToolNames: ALL_SAM_TOOLS,
      }),
    ).toEqual([]);
  });

  it("excludes SEO provider and DB tools on pure conceptual explanations", () => {
    expect(
      selectSamActiveTools({
        request: "What does KGR mean?",
        task: "standard",
        stage: "gather",
        allToolNames: ALL_SAM_TOOLS,
      }),
    ).toEqual(["get_product_info"]);
    expect(
      selectSamActiveTools({
        request: "ما هو الفرق بين KD و KGR؟",
        task: "standard",
        stage: "gather",
        allToolNames: ALL_SAM_TOOLS,
      }),
    ).toEqual(["get_product_info"]);
  });

  it("narrows cached KGR lookups to KGR/saved-keyword/memory tools and excludes unrelated providers", () => {
    const selected = selectSamActiveTools({
      request: "إيه قيمة KGR لكلمة لاند سكيب حدائق؟",
      task: "lookup",
      stage: "gather",
      allToolNames: ALL_SAM_TOOLS,
    });
    expect(selected).toEqual([
      "get_kgr_cached_intelligence",
      "list_saved_keywords",
      "set_context",
    ]);
    expect(selected).not.toContain("get_mangools_cached_intelligence");
    expect(selected).not.toContain("get_serper_cached_keywords");
    expect(selected).not.toContain("run_site_audit");
    expect(selected).not.toContain("whoami");
  });

  it("includes Mangools cached intelligence for KGR vs KD comparisons", () => {
    const selected = selectSamActiveTools({
      request:
        "قارن بين لاندسكيب وشركات لاند سكيب ولاند سكيب حدائق من حيث KD وKGR وحجم البحث",
      task: "focused",
      stage: "gather",
      allToolNames: ALL_SAM_TOOLS,
    });
    expect(selected).toEqual([
      "get_kgr_cached_intelligence",
      "list_saved_keywords",
      "get_mangools_cached_intelligence",
      "set_context",
    ]);
  });

  it("narrows rank-history lookups to rank tracker, GSC, saved keywords, and set_context", () => {
    const selected = selectSamActiveTools({
      request:
        "Give me a brief summary of current keyword rankings in Rank Tracker.",
      task: "lookup",
      stage: "gather",
      allToolNames: ALL_SAM_TOOLS,
    });
    expect(selected).toEqual([
      "get_rank_tracker",
      "get_ranked_keywords",
      "get_search_console_performance",
      "list_saved_keywords",
      "set_context",
    ]);
  });

  it("excludes live credit-spending and crawl triggers when user requests available/cached data only", () => {
    const selected = selectSamActiveTools({
      request:
        "اعمل تحليل شامل لفرص الكلمات المفتاحية لموقع sports-ms.com باستخدام البيانات المتاحة عندك، وقارن KD وKGR والترتيب الحالي وبيانات المنافسين وGoogle Search Console.",
      task: "comprehensive",
      stage: "gather",
      allToolNames: ALL_SAM_TOOLS,
    });
    expect(selected).toBeDefined();
    expect(selected).toContain("analyze_seo_project");
    expect(selected).toContain("list_saved_keywords");
    expect(selected).toContain("get_kgr_cached_intelligence");
    expect(selected).toContain("get_mangools_cached_intelligence");
    expect(selected).toContain("get_search_console_performance");
    expect(selected).toContain("get_rank_tracker");
    expect(selected).not.toContain("research_keywords");
    expect(selected).not.toContain("get_serp_results");
    expect(selected).not.toContain("run_site_audit");
    expect(selected).not.toContain("whoami");
  });

  it("preserves full capability (minus whoami) when user explicitly requests live research or audits", () => {
    const selected = selectSamActiveTools({
      request: "Run a site audit and check backlinks overview for our domain",
      task: "comprehensive",
      stage: "gather",
      allToolNames: ALL_SAM_TOOLS,
    });
    expect(selected).toBeDefined();
    expect(selected).toContain("run_site_audit");
    expect(selected).toContain("get_backlinks_overview");
    expect(selected).not.toContain("whoami");
  });

  it("restricts local-only rank and Search Console analysis to stored project evidence", () => {
    const selected = selectSamActiveTools({
      request:
        "Use cached project data only to compare rankings and Search Console history. No external SEO provider calls.",
      task: "standard",
      stage: "gather",
      allToolNames: ALL_SAM_TOOLS,
    });
    expect(selected).toContain("analyze_seo_project");
    expect(selected).toContain("get_rank_tracker");
    expect(selected).not.toContain("get_ranked_keywords");
    expect(selected).not.toContain("get_open_page_rank_intelligence");
    expect(selected).not.toContain("get_search_console_performance");
    expect(selected).not.toContain("save_keywords");
    expect(selected).not.toContain("set_context");
  });
});
