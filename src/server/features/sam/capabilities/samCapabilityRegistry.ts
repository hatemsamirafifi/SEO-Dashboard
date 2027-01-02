// Unified capability metadata & dynamic selection registry for SAM-3.
//
// Reuses existing SAM/MCP tool implementations without duplicating handlers
// or building parallel data routers. Every capability declares its source,
// permissions, cost class, side-effect classification, provenance, and
// project/provider dependencies so SAM can discover the right subset per task.

import type { SamResearchMode } from "@/shared/samExecutionProfile";
import type { SamGenerationStage, SamTask } from "../samGenerationPolicy";

export type SamCapabilitySource =
  | "internal"
  | "openseo_mcp"
  | "web_research"
  | "external_mcp"
  | "skill";

export type SamCapabilityCategory =
  | "project_data"
  | "keywords"
  | "serp_competitors"
  | "technical_seo"
  | "web_research"
  | "analytics"
  | "backlinks"
  | "actions"
  | "workflow"
  | "content"
  | "external";

export type SamCapabilityCostClass =
  | "free"
  | "cached_free"
  | "configured_quota"
  | "paid"
  | "external_variable";

export type SamCapabilityDescriptor = {
  name: string;
  description: string;
  source: SamCapabilitySource;
  category: SamCapabilityCategory;
  requiredPermissions: readonly string[];
  availability: "available" | "unavailable" | "requires_config";
  projectDependency: boolean;
  providerDependency: string | null;
  costClass: SamCapabilityCostClass;
  sideEffect: "read" | "write" | "workflow";
  requiresApproval: boolean;
  evidenceProvenance:
    | "first_party_observation"
    | "cached_provider_metric"
    | "measured_metric"
    | "public_web_observation"
    | "public_search_observation"
    | "ai_inferred_idea"
    | "external_untrusted";
  timeoutMs: number;
  maxRetries: number;
  externalTarget?: { remoteName: string; connectionName: string };
};

const WEB_RESEARCH_TOOL_NAMES = new Set([
  "web_fetch",
  "web_browse",
  "analyze_page",
  "inspect_robots",
  "discover_sitemap",
  "crawl_website",
  "web_search",
  "research_serp",
  "discover_competitors",
  "analyze_content_gap",
  "extract_keyword_ideas",
  "map_links",
  "read_pages",
]);

const PROJECT_BOUND_TOOL_NAMES = new Set([
  "list_saved_keywords",
  "save_keywords",
  "analyze_seo_project",
  "get_search_console_performance",
  "inspect_urls",
  "get_google_ads_overview",
  "get_rank_tracker",
  "get_kgr_cached_intelligence",
  "get_mangools_cached_intelligence",
  "get_serper_cached_keywords",
  "get_open_page_rank_intelligence",
  "list_seo_action_plans",
  "get_seo_action_plan",
  "get_seo_action_items",
  "verify_seo_action_progress",
  "run_site_audit",
  "poll_site_audit",
  "get_audit_status",
  "get_audit_issues",
  "get_audit_pages",
  "start_autopilot_run",
  "get_autopilot_run",
  "list_autopilot_runs",
  "cancel_autopilot_run",
  "resume_autopilot_run",
  "process_complete_dataset",
  "set_context",
]);

const PAID_TOOL_NAMES = new Set([
  "research_keywords",
  "get_domain_overview",
  "get_domain_keyword_suggestions",
  "get_backlinks_overview",
  "get_backlinks_profile",
  "get_serp_results",
  "get_keyword_gap",
  "get_ranked_keywords",
  "find_serp_competitors",
  "search_local_businesses",
  "get_local_serp_results",
  "get_google_business_questions",
  "get_keyword_metrics",
]);

const CACHED_TOOL_NAMES = new Set([
  "list_saved_keywords",
  "get_kgr_cached_intelligence",
  "get_mangools_cached_intelligence",
  "get_serper_cached_keywords",
  "get_open_page_rank_intelligence",
  "analyze_seo_project",
  "process_complete_dataset",
]);

const WRITE_OR_WORKFLOW_TOOLS = new Set([
  "save_keywords",
  "run_site_audit",
  "start_autopilot_run",
  "cancel_autopilot_run",
  "resume_autopilot_run",
  "set_context",
]);

export function describeBuiltInCapability(
  name: string,
  description: string,
  isMcpBacked: boolean,
): SamCapabilityDescriptor {
  const isWeb = WEB_RESEARCH_TOOL_NAMES.has(name);
  const isPaid = PAID_TOOL_NAMES.has(name);
  const isCached = CACHED_TOOL_NAMES.has(name);
  const isWrite = WRITE_OR_WORKFLOW_TOOLS.has(name);
  const source: SamCapabilitySource = isWeb
    ? "web_research"
    : isMcpBacked
      ? "openseo_mcp"
      : "internal";
  const category: SamCapabilityCategory = isWeb
    ? "web_research"
    : name.includes("keyword") || name.includes("kgr")
      ? "keywords"
      : name.includes("backlink")
        ? "backlinks"
        : name.includes("audit") || name.includes("robots")
          ? "technical_seo"
          : name.includes("autopilot")
            ? "workflow"
            : name.includes("action")
              ? "actions"
              : name.includes("serp") || name.includes("competitor")
                ? "serp_competitors"
                : name.includes("search_console") || name.includes("ads")
                  ? "analytics"
                  : "project_data";
  const costClass: SamCapabilityCostClass = isPaid
    ? "paid"
    : isCached
      ? "cached_free"
      : name === "get_search_console_performance" ||
          name === "inspect_urls" ||
          name === "get_google_ads_overview"
        ? "configured_quota"
        : "free";

  return {
    name,
    description,
    source,
    category,
    requiredPermissions: PROJECT_BOUND_TOOL_NAMES.has(name)
      ? ["project:read"]
      : [],
    availability: "available",
    projectDependency: PROJECT_BOUND_TOOL_NAMES.has(name),
    providerDependency: isPaid
      ? "configured_seo_provider"
      : name.includes("search_console") || name === "inspect_urls"
        ? "gsc"
        : name.includes("google_ads")
          ? "google_ads"
          : null,
    costClass,
    sideEffect: isWrite
      ? name.includes("audit") || name.includes("autopilot")
        ? "workflow"
        : "write"
      : "read",
    requiresApproval: name === "save_keywords",
    evidenceProvenance: isWeb
      ? name === "web_search" || name === "research_serp"
        ? "public_search_observation"
        : "public_web_observation"
      : isCached
        ? "cached_provider_metric"
        : name.includes("search_console") || name === "inspect_urls"
          ? "first_party_observation"
          : "measured_metric",
    timeoutMs: name === "poll_site_audit" ? 150_000 : 30_000,
    maxRetries: isWrite ? 0 : 1,
  };
}

export function filterCapabilitiesByResearchMode(
  descriptors: readonly SamCapabilityDescriptor[],
  mode: SamResearchMode,
  options?: {
    allowExternalMcp?: boolean;
    allowedSkillTools?: readonly string[];
  },
): SamCapabilityDescriptor[] {
  if (options?.allowedSkillTools?.length === 0) return [];
  const skillSet =
    options?.allowedSkillTools === undefined
      ? null
      : new Set(options.allowedSkillTools);

  return descriptors.filter((cap) => {
    if (cap.availability !== "available") return false;
    if (cap.name === "whoami") return false;
    if (
      cap.source === "external_mcp" &&
      (mode === "external_website" || options?.allowExternalMcp === false)
    ) {
      return false;
    }
    if (mode === "external_website" && cap.projectDependency) {
      return false;
    }
    if (skillSet && !skillSet.has(cap.name)) {
      return false;
    }
    return true;
  });
}

export function buildCompactCapabilityCatalog(
  descriptors: readonly SamCapabilityDescriptor[],
  maxItems = 60,
): string {
  const lines = descriptors.slice(0, maxItems).map((cap) => {
    const scope = cap.projectDependency ? "project" : "independent";
    return `- ${cap.name} [${cap.source}|${scope}|${cap.costClass}|${cap.sideEffect}]: ${cap.description.slice(0, 120)}`;
  });
  return lines.join("\n");
}

export function selectCapabilitiesForTask(input: {
  descriptors: readonly SamCapabilityDescriptor[];
  mode: SamResearchMode;
  stage: SamGenerationStage;
  task: SamTask;
  allowExternalMcp?: boolean;
  allowedSkillTools?: readonly string[];
}): string[] {
  if (input.stage === "synthesize" || input.stage === "recover") return [];
  return filterCapabilitiesByResearchMode(input.descriptors, input.mode, {
    allowExternalMcp: input.allowExternalMcp,
    allowedSkillTools: input.allowedSkillTools,
  }).map((cap) => cap.name);
}
