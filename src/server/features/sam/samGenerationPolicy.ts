import { parsePositiveIntEnv, samStepToolChoice } from "./samTurnControls";

export type SamTask =
  | "lookup"
  | "standard"
  | "focused"
  | "comprehensive"
  | "investigation";
export type SamGenerationStage =
  | "gather"
  | "analyze"
  | "synthesize"
  | "recover";
export type SamReasoningEffort = "low" | "medium" | "high" | "max";
export type SamGenerationDecision = {
  task: SamTask;
  stage: SamGenerationStage;
  effort?: SamReasoningEffort;
  target: number;
};

export const SAM_FALLBACK_OUTPUT = 6000;
export const SAM_BUDGET_EXHAUSTED =
  "SAM reached its generation budget. Ask SAM to continue from the available results.";
export const SAM_BUDGET_REJECTED =
  "The provider rejected SAM's output budget. Ask SAM to continue with a shorter answer.";
export const SAM_GENERATION_TIMEOUT =
  "SAM's generation timed out. Ask SAM to continue from the available results.";
export const SAM_SEGMENT_CHECKPOINT =
  "SAM checkpointed progress and is continuing automatically.";
export type SamSegmentPauseReason =
  | "output_window"
  | "context_compaction"
  | "step_budget"
  | "tool_budget";
// Keep application ceilings separate from the published model context window.
const GLM_CONTEXT = 1_000_000;
export const SAM_OUTPUT_TARGETS = {
  lookup: 4096,
  standard: 8192,
  focused: 8192,
  comprehensive: 16384,
  investigation: 32768,
} satisfies Record<SamTask, number>;

export function samGenerationLimits(
  read: (key: string) => string | undefined,
  overrides?: {
    maxTurnInput?: number;
    maxTurnOutput?: number;
    maxTurnMs?: number | undefined;
    stepTimeoutMs?: number;
    chunkTimeoutMs?: number;
    autoContinue?: boolean;
  },
) {
  const value = (key: string, fallback: number) =>
    parsePositiveIntEnv(read(key), fallback);
  const recovery = read("AI_AGENT_MAX_RECOVERY_ATTEMPTS");
  return {
    maxRecoveryAttempts:
      recovery === "0"
        ? 0
        : Math.min(2, value("AI_AGENT_MAX_RECOVERY_ATTEMPTS", 1)),
    maxTurnInput:
      overrides?.maxTurnInput ??
      value("AI_AGENT_MAX_TURN_INPUT_TOKENS", 524_288),
    maxTurnOutput:
      overrides?.maxTurnOutput ??
      value("AI_AGENT_MAX_TURN_OUTPUT_TOKENS", 65_536),
    maxTurnMs:
      overrides && "maxTurnMs" in overrides
        ? overrides.maxTurnMs
        : value("AI_AGENT_MAX_TURN_MS", 240_000),
    stepTimeoutMs:
      overrides?.stepTimeoutMs ?? value("AI_AGENT_STEP_TIMEOUT_MS", 180_000),
    chunkTimeoutMs:
      overrides?.chunkTimeoutMs ?? value("AI_AGENT_CHUNK_TIMEOUT_MS", 90_000),
    autoContinue: overrides?.autoContinue ?? false,
    maxGlmOutput: Math.min(
      32_768,
      value("AI_AGENT_GLM53_MAX_OUTPUT_TOKENS", 16_384),
    ),
  };
}

export function samGenerationCapability(
  provider: string,
  model: string | null,
  glmOutputCap: number,
) {
  const glm =
    provider === "ollama_cloud" &&
    /^glm-5\.3(?::(?:cloud|latest))?$/i.test(model ?? "");
  return {
    glm,
    outputCap: glm ? glmOutputCap : SAM_FALLBACK_OUTPUT,
    context: glm ? GLM_CONTEXT : undefined,
  };
}

function needsTargetedEvidence(text: string): boolean {
  return /\b(?:compare|breakdown|segment|country|device|competitor|page-by-page|technical|last \d+|since|between|mobile|desktop)\b|قارن|مقارن|حسب|تفصيل|دولة|جهاز|منافس|تقني|آخر\s+\d|منذ/iu.test(
    text,
  );
}

export function classifySamTask(request: string): SamTask {
  const text = request.normalize("NFKC").trim();
  const words = text.split(/\s+/u).length;
  const sections = (text.match(/^\s*(?:[-*]|\d+[.)])\s+/gmu) ?? []).length;
  const sources = [
    /search console|\bgsc\b|كونسول/u,
    /rank track|rankings?|الترتيب|تصنيف/u,
    /(?:site|technical) audit|تدقيق|تقني/u,
    /competitor|منافس/u,
    /backlink|روابط خلفية/u,
    /analytics|تحليلات/u,
  ].filter((pattern) => pattern.test(text.toLowerCase())).length;
  const analysis =
    /analy[sz]|diagnos|strategy|audit|compar|حلّل|حلل|تحليل|استراتيج|تدقيق|تشخيص|قارن/iu.test(
      text,
    );
  const deliverable =
    /recommend|prioriti|roadmap|action plan|خطة|توصي|أولو/iu.test(text);
  const report = /table|report|breakdown|جدول|تقرير/iu.test(text);
  const exceptional =
    /root cause|multi.stage|investigat|سبب جذري|تحقيق|متعدد المراحل/iu.test(
      text,
    );
  if (
    analysis &&
    (sources >= 4 ||
      (exceptional && (sources >= 2 || sections >= 3 || words >= 80)))
  ) {
    return "investigation";
  }
  if (
    analysis &&
    (sources >= 2 ||
      (deliverable && report) ||
      sections >= 3 ||
      words >= 75 ||
      /competitor|technical|منافس|تقني/iu.test(text))
  ) {
    return "comprehensive";
  }
  const conceptual =
    /^(?:what\s+(?:does|is|are)\b|explain\b|define\b|ما\s+هو|ما\s+هي)/iu.test(
      text,
    );
  const seoFocusTarget =
    /\b(?:kgr|allintitle|mangools|serper|openpagerank|keyword|kd|difficulty|volume|gsc|search console|rank|opportunit)\b|كجر|كلم|صعوبة|حجم البحث|فرص|موقع/iu.test(
      text,
    );
  if (analysis && !conceptual && seoFocusTarget) {
    return "focused";
  }
  if (
    !analysis &&
    !deliverable &&
    !needsTargetedEvidence(text) &&
    sections === 0 &&
    sources <= 1 &&
    words <= 30 &&
    /keyword|rank|search console|kgr|allintitle|كلم|ترتيب|كونسول|كجر/iu.test(
      text,
    )
  ) {
    return "lookup";
  }
  return "standard";
}

export function samGenerationDecision(input: {
  task: SamTask;
  stage: SamGenerationStage;
  glm: boolean;
  preferredEffort?: SamReasoningEffort;
}): SamGenerationDecision {
  const { task, stage } = input;
  const final = stage === "synthesize" || stage === "recover";
  const effort = final
    ? "low"
    : (input.preferredEffort ??
      (task === "investigation"
        ? "max"
        : task === "comprehensive"
          ? "high"
          : task === "focused"
            ? "medium"
            : "low"));
  return {
    task,
    stage,
    effort: input.glm ? effort : undefined,
    target: input.glm
      ? final
        ? Math.min(SAM_OUTPUT_TARGETS[task], 8192)
        : SAM_OUTPUT_TARGETS[task]
      : SAM_FALLBACK_OUTPUT,
  };
}

export function samBroadKeywordReport(text: string): boolean {
  // Explicit dates, breakdowns and comparisons can need their own queries.
  return (
    /keyword|كلم/iu.test(text) &&
    /performance|أداء/iu.test(text) &&
    !needsTargetedEvidence(text)
  );
}

export function samBoundedCachedComparison(text: string): boolean {
  const request = text.normalize("NFKC");
  return (
    /\bkgr\b/iu.test(request) &&
    /\bmangools\b/iu.test(request) &&
    /\b(?:cached|stored|saved)\b|محفوظ|مخزن/iu.test(request) &&
    /\b(?:top|best)\s+\p{Nd}{1,2}\b|(?:أهم|اهم|أفضل|افضل)\s+\p{Nd}{1,2}/iu.test(
      request,
    ) &&
    !/\b(?:all|every|entire|exhaustive|full dataset)\b|جميع|كافة|كل\s+الكلمات|كامل|(?:^|[\s،؛])(?:حسب|لكل)\s/iu.test(
      request,
    )
  );
}

export function samExhaustiveSavedKeywordRequest(text: string): boolean {
  const request = text.normalize("NFKC");
  return /\b(?:all|every|entire|complete|full)\b[^.!?\n]{0,40}\bsaved (?:keywords?|list|dataset)\b|(?:جميع|كافة|كل)\s+(?:الكلمات|كلمات)\s+(?:المفتاحية\s+)?المحفوظة/iu.test(
    request,
  );
}

function haveKeywordReportEvidence(output: unknown): boolean {
  if (
    !output ||
    typeof output !== "object" ||
    !("recommendations" in output) ||
    !Array.isArray(output.recommendations) ||
    output.recommendations.length === 0 ||
    !("sourceAvailability" in output) ||
    !Array.isArray(output.sourceAvailability)
  )
    return false;
  const sources = output.sourceAvailability;
  return ["rank_tracking", "search_console"].every((name) =>
    sources.some(
      (entry: unknown) =>
        entry !== null &&
        typeof entry === "object" &&
        "source" in entry &&
        entry.source === name &&
        "status" in entry &&
        entry.status === "available",
    ),
  );
}

const CACHED_LOOKUP_TOOLS = new Set([
  "get_kgr_cached_intelligence",
  "get_mangools_cached_intelligence",
  "get_serper_cached_keywords",
  "get_open_page_rank_intelligence",
  "list_saved_keywords",
]);

const HOUSEKEEPING_TOOLS = new Set(["set_context", "save_keywords"]);

const FOCUSED_COMPARISON_EVIDENCE = [
  ["list_saved_keywords", "rows"],
  ["get_kgr_cached_intelligence", "items"],
  ["get_mangools_cached_intelligence", "items"],
] as const;

function haveLookupEvidence(toolName: string, output: unknown): boolean {
  if (!output || typeof output !== "object" || !("data" in output))
    return false;
  const data = output.data;
  if (!data || typeof data !== "object") return false;
  if ("ok" in data && data.ok === false) return false;
  if (toolName === "get_rank_tracker") {
    if ("targetResults" in data && Array.isArray(data.targetResults))
      return data.targetResults.length > 0;
    const results = "results" in data ? data.results : undefined;
    return Boolean(
      results &&
      typeof results === "object" &&
      "rows" in results &&
      Array.isArray(results.rows) &&
      results.rows.length > 0,
    );
  }
  if (CACHED_LOOKUP_TOOLS.has(toolName)) {
    return true;
  }
  return (
    toolName === "get_search_console_performance" &&
    "rows" in data &&
    Array.isArray(data.rows) &&
    data.rows.length > 0
  );
}

export function samGenerationStep(
  ctx: {
    stepNumber: number;
    steps: {
      toolCalls: unknown[];
      toolResults: { toolName: string; output?: unknown }[];
    }[];
  },
  limits: { maxSteps: number; maxToolCalls: number },
  task: SamTask,
  remainingOutput: number,
  options: {
    broadKeywordReport?: boolean;
    boundedCachedComparison?: boolean;
  } = {},
) {
  const results = ctx.steps.flatMap((step) => step.toolResults);
  const lastStep = ctx.steps[ctx.steps.length - 1];
  const onlyHousekeepingLastStep =
    Boolean(lastStep) &&
    lastStep.toolResults.length > 0 &&
    lastStep.toolResults.every(({ toolName }) =>
      HOUSEKEEPING_TOOLS.has(toolName),
    ) &&
    results.some(({ toolName }) => !HOUSEKEEPING_TOOLS.has(toolName));
  const usableLookup =
    task === "lookup" &&
    results.some(({ toolName, output }) =>
      haveLookupEvidence(toolName, output),
    );
  const completeKeywordReport =
    options.broadKeywordReport &&
    results.some(
      ({ toolName, output }) =>
        toolName === "analyze_seo_project" && haveKeywordReportEvidence(output),
    );
  const completeCachedComparison =
    task === "focused" &&
    options.boundedCachedComparison &&
    FOCUSED_COMPARISON_EVIDENCE.every(([requiredTool, field]) =>
      results.some(({ toolName, output }) => {
        if (
          toolName !== requiredTool ||
          !output ||
          typeof output !== "object" ||
          !("data" in output)
        )
          return false;
        const data = output.data;
        return (
          data !== null &&
          typeof data === "object" &&
          !("ok" in data && data.ok === false) &&
          !("cached" in data && data.cached === false) &&
          Object.entries(data).some(
            ([key, value]) =>
              key === field && Array.isArray(value) && value.length > 0,
          )
        );
      }),
    );
  const reserved =
    samStepToolChoice(ctx, limits) ??
    (remainingOutput <= 8192 ||
    usableLookup ||
    completeKeywordReport ||
    completeCachedComparison ||
    onlyHousekeepingLastStep
      ? { activeTools: [], toolChoice: "none" as const }
      : undefined);
  const stage = reserved ? "synthesize" : results.length ? "analyze" : "gather";
  return { reserved, stage } as const;
}
