// Intelligent per-turn/per-step MCP tool selection for SAM.
//
// Sending all ~42 MCP tool JSON schemas on every step costs ~15k input tokens
// per model call and tempts small/fast reasoning steps into exploratory tool
// chaining. This module narrows `activeTools` strictly from explicit turn
// intent while:
//   - leaving the MCP registry (`buildSamMcpTools`) and tool auth untouched,
//   - always excluding `whoami` (forbidden by the system prompt),
//   - never restricting novel or broad requests that don't clearly match a
//     narrow read scope, and
//   - never allowing cached-only prompts to expose live credit-spending tools.

import type { SamResearchMode } from "@/shared/samExecutionProfile";
import {
  describeBuiltInCapability,
  filterCapabilitiesByResearchMode,
  type SamCapabilityDescriptor,
} from "./capabilities/samCapabilityRegistry";
import type { SamGenerationStage, SamTask } from "./samGenerationPolicy";
import { getWordPressReadAbility } from "./wordpress/samWordPressAbilities";
import { selectWordPressReadIntent } from "./wordpress/samWordPressReadIntent";

const ALWAYS_EXCLUDED_TOOLS = new Set(["whoami"]);

const KGR_MINIMAL_TOOLS = [
  "get_kgr_cached_intelligence",
  "list_saved_keywords",
  "set_context",
] as const;

const KGR_COMPARISON_TOOLS = [
  "get_kgr_cached_intelligence",
  "list_saved_keywords",
  "get_mangools_cached_intelligence",
  "set_context",
] as const;

const RANK_HISTORY_TOOLS = [
  "get_rank_tracker",
  "get_ranked_keywords",
  "get_search_console_performance",
  "list_saved_keywords",
  "set_context",
] as const;

const CONCEPT_ONLY_TOOLS = ["get_product_info"] as const;

const LOCAL_EVIDENCE_TOOLS = [
  "analyze_seo_project",
  "list_saved_keywords",
  "get_kgr_cached_intelligence",
  "get_mangools_cached_intelligence",
  "get_serper_cached_keywords",
  "get_rank_tracker",
  "get_google_ads_overview",
  "get_audit_status",
  "get_audit_issues",
  "get_audit_pages",
] as const;

// Heavy workflow/audit/live tools excluded during focused keyword/cached
// analyses unless explicitly requested.
const FOCUSED_EXCLUDED_TOOLS = new Set([
  "whoami",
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
  "search_local_businesses",
  "get_local_serp_results",
  "get_google_business_questions",
  "get_google_ads_overview",
  "inspect_urls",
  "fetch_page",
  "list_seo_action_plans",
  "get_seo_action_plan",
  "get_seo_action_items",
  "verify_seo_action_progress",
]);

// Live external provider or crawl triggers that must not run silently when
// the user explicitly asked to analyze cached/available/stored local data.
const LIVE_OR_CRAWL_TRIGGERS = new Set([
  "whoami",
  "research_keywords",
  "get_domain_overview",
  "get_domain_keyword_suggestions",
  "get_backlinks_overview",
  "get_backlinks_profile",
  "get_serp_results",
  "get_keyword_gap",
  "find_serp_competitors",
  "search_local_businesses",
  "get_local_serp_results",
  "get_google_business_questions",
  "get_keyword_metrics",
  "run_site_audit",
  "poll_site_audit",
  "inspect_urls",
  "fetch_page",
  "start_autopilot_run",
  "resume_autopilot_run",
]);

function filterPresent(
  allowlist: readonly string[],
  allSet: Set<string>,
): string[] {
  return allowlist.filter((name) => allSet.has(name));
}

function hasBroadSeoScope(text: string): boolean {
  return /\b(?:audit|autopilot|google ads|gsc|search console|rank track|rankings?|backlink|serp|competitor|domain overview|keyword gap|research|discover|action plan|crawl|fetch|scrape|local business|gmb|page speed|lighthouse)\b|تدقيق|أوتوبايلوت|كونسول|الترتيب|روابط خلفية|منافس|خطة عمل|استكشاف|بحث كلمات/iu.test(
    text,
  );
}

function hasProjectDataIntent(text: string): boolean {
  return /\b(?:kgr|allintitle|mangools|serper|openpagerank|rank|position|gsc|search console|saved keyword|keyword gap|backlink|audit|autopilot|ads|competitor|traffic|clicks|impressions|ctr|site|domain|volume|kd|difficulty|cpc|project|sports-ms|hattrick|lexan|powersiment)\b|كجر|الفرص|فرصة ذهبية|كلمات محفوظة|المحفوظة|ترتيب|كونسول|روابط|منافس|تدقيق|موقع|دومين|زيارات|نقرات|ظهور|حجم البحث|صعوبة/iu.test(
    text,
  );
}

/**
 * Pure conceptual questions ("What does KGR mean?", "Explain CTR vs impressions")
 * without asking for specific project/domain/keyword data need at most the
 * product info reference — zero SEO tools.
 */
function looksLikePureExplanation(text: string): boolean {
  const words = text.trim().split(/\s+/u).length;
  if (words > 35) return false;
  const conceptual =
    /^(?:what\s+(?:does|is|are)\b|explain\b|define\b|how\s+does\b|why\s+is\b|difference\s+between\b|ما\s+هو|ما\s+هي|ما\s+الفرق|اشرح|يعني\s+(?:ايه|إيه)|ايه\s+(?:هو|معنى))|(?:what\s+does\s+.+\s+mean\??$)/iu.test(
      text.trim(),
    );
  if (!conceptual) return false;
  // Specific domain or explicit "for my site/saved/project" overrides pure concept mode.
  const asksForSiteOrData =
    /[a-z0-9-]+\.(?:com|ae|org|net|io|eg|sa)\b|\b(?:my\s+(?:site|project|keywords?|rankings?|traffic|data|wordpress|wp)|for\s+(?:this|our|the)\s+(?:project|site|domain)|saved|cached|current\s+(?:rankings?|traffic))\b|لموقع|لمشروع|المحفوظة|المخزنة|المتاحة|عندك|لكلمة\s+/iu.test(
      text,
    );
  return !asksForSiteOrData;
}

function explicitlyRequestsCachedOnly(text: string): boolean {
  const asksCached =
    /\b(?:cached|saved|stored|available data|using available|existing data)\b|المتاحة عندك|المخزنة|المحفوظة|المحفوظه|بيانات متاحة|البيانات المتاحة|دون استدعاء/iu.test(
      text,
    );
  if (!asksCached) return false;
  const asksFreshExternal =
    /\b(?:run (?:a )?(?:new |fresh |live )?(?:audit|research|crawl)|discover new|fetch live|pull live|check live serp)\b|شغل تدقيق|ابحث الآن|زحف جديد|جلب مباشر/iu.test(
      text,
    );
  return !asksFreshExternal;
}

export function samRequestsOnlyStoredEvidence(text: string): boolean {
  return /\b(?:cached|saved|stored)\b[^.!?\n]{0,64}\b(?:data|evidence) only\b|\b(?:no|without) (?:any )?(?:external|live|paid) (?:seo |data )?provider calls\b|(?:البيانات|الأدلة)\s+(?:المحفوظة|المخزنة)\s+فقط/iu.test(
    text.normalize("NFKC"),
  );
}

export function selectRequestedSamExternalCapabilities(input: {
  request: string;
  descriptors: readonly SamCapabilityDescriptor[];
  researchMode?: SamResearchMode;
  allowedSkillTools?: readonly string[];
}): SamCapabilityDescriptor[] {
  const text = input.request.normalize("NFKC").trim().toLowerCase();
  if (
    input.researchMode === "external_website" ||
    input.allowedSkillTools?.length === 0 ||
    samRequestsOnlyStoredEvidence(text) ||
    explicitlyRequestsCachedOnly(text) ||
    looksLikePureExplanation(text) ||
    /\b(?:without(?: using)?|avoid(?: using)?|do not use|don['’]t use|no)\s+(?:(?:any|the|my|our|connected|external)\s+)*(?:wordpress|wp)\b|(?:بدون|دون|تجنب|لا تستخدم)\s+(?:(?:استخدام|ربط|أدوات|اتصال)\s+)*(?:وورد\s?بريس|mcp\b)/iu.test(
      text,
    ) ||
    /\b(?:without|avoid|do not use|don['’]t use|no)\b[^.!?\n]{0,48}\b(?:external|connected)\s+MCP\b/i.test(
      text,
    )
  )
    return [];

  const words = new Set(
    (text.match(/[\p{L}\p{N}_.:/-]+/gu) ?? []).map((word) =>
      word.replace(/[.:/]+$/u, ""),
    ),
  );
  const useConnected =
    /\b(?:use|via|call|consult|with|from|run)\s+(?:the\s+|my\s+|our\s+)?(?:connected|external)\s+MCP\b/i.test(
      text,
    );
  const wordpressTools = selectWordPressReadIntent(text);
  return input.descriptors.filter((cap) => {
    if (
      cap.source !== "external_mcp" ||
      cap.sideEffect !== "read" ||
      cap.availability !== "available"
    )
      return false;
    const remoteName = cap.externalTarget?.remoteName.toLowerCase();
    const connectionName = cap.externalTarget?.connectionName.toLowerCase();
    const ability = getWordPressReadAbility(cap.externalTarget?.remoteName);
    if (remoteName && /^openseo[-/]/u.test(remoteName) && !ability)
      return false;
    const allowed = input.allowedSkillTools;
    const allowedBySkill =
      allowed?.includes(cap.name) ||
      (ability &&
        (allowed?.includes(ability.toolName) ||
          allowed?.includes(ability.slug)));
    if (allowed !== undefined && !allowedBySkill) return false;
    const exactRequest =
      words.has(cap.name.toLowerCase()) ||
      (remoteName !== undefined &&
        /[_.:/-]/.test(remoteName) &&
        words.has(remoteName));
    const namedConnection =
      connectionName !== undefined &&
      ["use", "via", "from", "consult"].some((verb) =>
        text.includes(`${verb} ${connectionName} mcp`),
      );
    if (ability) {
      if (
        exactRequest ||
        words.has(ability.toolName) ||
        words.has(ability.slug)
      )
        return true;
      if (wordpressTools.size > 0) return wordpressTools.has(ability.toolName);
      return useConnected || namedConnection;
    }
    return (
      Boolean(allowedBySkill) || useConnected || exactRequest || namedConnection
    );
  });
}

export function selectSamActiveTools(input: {
  request: string;
  task: SamTask;
  stage: SamGenerationStage;
  allToolNames: readonly string[];
  researchMode?: SamResearchMode;
  allowExternalMcp?: boolean;
  allowedSkillTools?: readonly string[];
  externalDescriptors?: readonly SamCapabilityDescriptor[];
}): string[] | undefined {
  if (input.stage === "synthesize" || input.stage === "recover") {
    return [];
  }

  // SAM-3 research-mode and skill-permission scoping: when running external
  // website research, NEVER leak active-project tools; when a skill declares
  // allowedTools, intersect strictly with authorized tools.
  const descriptors = new Map(
    input.externalDescriptors?.map((cap) => [cap.name, cap]),
  );
  const filtered = filterCapabilitiesByResearchMode(
    input.allToolNames
      .filter((name) => !name.startsWith("ext_") || descriptors.has(name))
      .map(
        (name) =>
          descriptors.get(name) ?? describeBuiltInCapability(name, "", false),
      ),
    input.researchMode ?? "connected_project",
    {
      allowExternalMcp: input.allowExternalMcp,
    },
  );
  const externalNames = selectRequestedSamExternalCapabilities({
    request: input.request,
    descriptors: filtered,
    allowedSkillTools: input.allowedSkillTools,
  }).map((cap) => cap.name);
  const pool = filtered
    .filter(
      (cap) =>
        cap.source !== "external_mcp" &&
        (input.allowedSkillTools === undefined ||
          input.allowedSkillTools.includes(cap.name)),
    )
    .map((cap) => cap.name);
  return [...selectSamBuiltInTools({ ...input, pool }), ...externalNames];
}

function selectSamBuiltInTools(input: {
  request: string;
  pool: readonly string[];
  researchMode?: SamResearchMode;
  task: SamTask;
}): string[] {
  const { pool } = input;
  const allSet = new Set(pool);
  const text = input.request.normalize("NFKC").trim();
  const localEvidenceOnly = samRequestsOnlyStoredEvidence(text);

  if (input.researchMode === "external_website") {
    return [...allSet];
  }

  if (looksLikePureExplanation(text)) {
    return filterPresent(CONCEPT_ONLY_TOOLS, allSet);
  }

  const mentionsKgr = /\b(?:kgr|allintitle)\b|كجر|فرصة ذهبية/iu.test(text);
  if (mentionsKgr && !hasBroadSeoScope(text)) {
    const wantsComparisonOrSaved =
      /\b(?:mangools|kd|difficulty|compar|saved|opportunit)\b|مقارن|قارن|المحفوظة|صعوبة|أفضل|فرص/iu.test(
        text,
      );
    if (localEvidenceOnly) allSet.delete("set_context");
    return filterPresent(
      wantsComparisonOrSaved ? KGR_COMPARISON_TOOLS : KGR_MINIMAL_TOOLS,
      allSet,
    );
  }

  if (localEvidenceOnly) {
    return filterPresent(LOCAL_EVIDENCE_TOOLS, allSet);
  }

  const mentionsRanks =
    /\b(?:rank tracker|ranked keywords|rankings?|positions?)\b|الترتيب|مراكز|تصنيف/iu.test(
      text,
    );
  const excludesNonRank =
    !/\b(?:kgr|allintitle|backlink|audit|autopilot|ads|research|discover|competitor|action plan|local|gmb)\b|كجر|روابط|تدقيق|منافس|خطة|محلي/iu.test(
      text,
    );
  if (
    mentionsRanks &&
    excludesNonRank &&
    (input.task === "lookup" || input.task === "standard")
  ) {
    return filterPresent(RANK_HISTORY_TOOLS, allSet);
  }

  if (explicitlyRequestsCachedOnly(text)) {
    return pool.filter((name) => !LIVE_OR_CRAWL_TRIGGERS.has(name));
  }

  if (input.task === "focused" && !hasBroadSeoScope(text)) {
    return pool.filter((name) => !FOCUSED_EXCLUDED_TOOLS.has(name));
  }

  if (!hasProjectDataIntent(text) && text.length === 0) {
    return filterPresent(CONCEPT_ONLY_TOOLS, allSet);
  }

  return pool.filter((name) => !ALWAYS_EXCLUDED_TOOLS.has(name));
}
