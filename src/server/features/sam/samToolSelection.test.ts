import { describe, expect, it } from "vitest";
import {
  describeBuiltInCapability,
  filterCapabilitiesByResearchMode,
  type SamCapabilityDescriptor,
} from "./capabilities/samCapabilityRegistry";
import {
  selectRequestedSamExternalCapabilities,
  selectSamActiveTools,
} from "./samToolSelection";
import { OPENSEO_WP_READ_ABILITIES } from "./wordpress/samWordPressAbilities";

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
  const external: SamCapabilityDescriptor = {
    ...describeBuiltInCapability("ext_fixture_list_posts", "", false),
    source: "external_mcp",
    projectDependency: true,
    evidenceProvenance: "external_untrusted",
    externalTarget: {
      remoteName: "list-posts",
      connectionName: "WordPress fixture",
    },
  };

  it("keeps an explicitly empty skill allowlist empty in both selection layers", () => {
    const native = describeBuiltInCapability("list_saved_keywords", "", true);
    const request = {
      stage: "gather" as const,
      task: "standard" as const,
      request: "Use connected MCP to list posts",
      allToolNames: [native.name, external.name],
      externalDescriptors: [external],
    };
    expect(
      filterCapabilitiesByResearchMode([native, external], "connected_project"),
    ).toEqual([native, external]);
    expect(
      filterCapabilitiesByResearchMode(
        [native, external],
        "connected_project",
        { allowedSkillTools: [] },
      ),
    ).toEqual([]);
    expect(selectSamActiveTools(request)).toEqual([native.name, external.name]);
    expect(selectSamActiveTools({ ...request, allowedSkillTools: [] })).toEqual(
      [],
    );
    expect(
      selectSamActiveTools({ ...request, allowedSkillTools: [external.name] }),
    ).toEqual([external.name]);
    expect(
      selectSamActiveTools({ ...request, researchMode: "external_website" }),
    ).not.toContain(external.name);
    expect(
      selectSamActiveTools({ ...request, allowExternalMcp: false }),
    ).toEqual([native.name]);
  });

  it.each([
    "What does CTR mean?",
    "Use cached keyword data only",
    "Research keywords for my project",
  ])("keeps external descriptors out of an untargeted turn (%s)", (request) => {
    expect(
      selectSamActiveTools({
        request,
        stage: "gather",
        task: "standard",
        allToolNames: [...ALL_SAM_TOOLS, external.name],
        externalDescriptors: [external],
      }),
    ).not.toContain(external.name);
  });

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

describe("WordPress read intent", () => {
  const wp = OPENSEO_WP_READ_ABILITIES;
  const descriptors = Object.values(wp).map(({ toolName }) => ({
    ...describeBuiltInCapability(`ext_${toolName}`, "", false),
    source: "external_mcp" as const,
    externalTarget: { remoteName: toolName, connectionName: "Companion" },
  }));
  const mutation = {
    ...descriptors[0],
    name: "ext_publish",
    externalTarget: {
      remoteName: "openseo-publish-post",
      connectionName: "Companion",
    },
  };

  function select(
    options: Partial<
      Parameters<typeof selectRequestedSamExternalCapabilities>[0]
    >,
  ) {
    return selectRequestedSamExternalCapabilities({
      request: "Audit WordPress",
      descriptors,
      ...options,
    });
  }

  it.each([
    [
      "What is my WP version and which SEO plugin is active?",
      "اعرض هوية الموقع وإضافات السيو في ووردبريس",
      [wp.getSiteIdentity],
    ],
    [
      "List WordPress posts and pages",
      "اعرض مقالات ووردبريس وصفحات الموقع",
      [wp.listContent, wp.getContent, wp.listTaxonomies],
    ],
    [
      "Check WordPress canonical and meta description",
      "افحص وصف ميتا وعنوان السيو في ووردبريس",
      [wp.getContent, wp.getSeoMetadata],
    ],
    [
      "Inspect WordPress featured image alt text",
      "افحص النص البديل لصور ووردبريس",
      [wp.listMedia, wp.getMedia],
    ],
    [
      "Inspect WordPress internal links and anchor text",
      "افحص الروابط الداخلية ونص الرابط في ووردبريس",
      [wp.getContent, wp.inspectInternalLinks],
    ],
    [
      "Inspect the Gutenberg page builder",
      "افحص منشئ الصفحات في ووردبريس",
      [wp.getContent, wp.inspectBuilder],
    ],
  ])(
    "selects only matching granted reads for %s",
    (english, arabic, abilities) => {
      for (const request of [english, arabic]) {
        expect(
          select({ request }).map((cap) => cap.externalTarget?.remoteName),
        ).toEqual(abilities.map(({ toolName }) => toolName));
      }
    },
  );

  it.each([
    "Audit my WordPress site",
    "Inventory my WordPress site",
    "اعمل جرد شامل لموقع ووردبريس",
  ])(
    "selects all and only granted reads for a broad request (%s)",
    (request) => {
      const granted = descriptors.slice(1);
      const write = { ...descriptors[0], sideEffect: "write" as const };
      expect(
        select({
          request,
          descriptors: [...granted, mutation, write],
        }),
      ).toEqual(granted);
    },
  );

  it.each([
    "What does CTR mean?",
    "Research keywords for my project",
    "Use cached keyword data only to inventory WordPress posts",
    "Use saved data to inventory WordPress posts",
    "Inventory WordPress posts without using WordPress",
    "Audit WordPress media but avoid connected MCP",
    "افحص ووردبريس دون استخدام أدوات ووردبريس",
    "استخدم البيانات المحفوظة فقط لجرد ووردبريس",
    "Explain WordPress canonical tags",
    "ما هو عنوان السيو في ووردبريس؟",
  ])("does not expose WordPress descriptors for %s", (request) => {
    expect(
      select({
        request,
        allowedSkillTools: descriptors.map((cap) => cap.name),
      }),
    ).toEqual([]);
  });

  it("applies skill and research-mode limits and rejects a direct mutation request", () => {
    expect(select({ allowedSkillTools: [] })).toEqual([]);
    expect(select({ allowedSkillTools: [wp.getContent.slug] })).toEqual([
      descriptors[2],
    ]);
    expect(select({ researchMode: "external_website" })).toEqual([]);
    expect(
      selectSamActiveTools({
        request: "Audit WordPress",
        stage: "gather",
        task: "standard",
        allToolNames: descriptors.map((cap) => cap.name),
        externalDescriptors: descriptors,
        researchMode: "external_website",
      }),
    ).toEqual([]);
    expect(
      select({
        request: "Use connected MCP to call openseo-publish-post",
        descriptors: [mutation],
      }),
    ).toEqual([]);
  });
});
