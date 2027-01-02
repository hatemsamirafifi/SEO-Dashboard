/* eslint-disable max-lines */
import { Think } from "@cloudflare/think";
import type {
  ChatResponseResult,
  PrepareStepContext,
  Session,
  StepContext,
  StreamableResult,
  ToolCallDecision,
  TurnConfig,
  TurnContext,
} from "@cloudflare/think";
import type { Connection, ConnectionContext, WSMessage } from "agents";
import type { UIMessage } from "ai";
import { eq } from "drizzle-orm";
import {
  sanitizeOutboundAiValue,
  sanitizeTraceMetadata,
  wrapWithOutboundGovernance,
} from "@/server/features/ai/outbound-governance";
import { db, withPgClient } from "@/db";
import { user } from "@/db/schema";
import { handleRewindRequest } from "@/server/features/sam/samRewind";
import { SamSessionRepository } from "@/server/features/sam/SamSessionRepository";
import { SamProjectMemoryRepository } from "@/server/features/sam/SamProjectMemoryRepository";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import {
  buildSam3ModeInstruction,
  buildSamSystemPrompt,
  samReplyLanguageInstruction,
} from "@/server/features/sam/samSystemPrompt";
import {
  DEFAULT_SAM_EXECUTION_SETTINGS,
  parseSamExecutionSettings,
  resolveDefaultExecutionProfile,
  resolveSamSegmentPolicy,
  samStallWatchdogMs,
  samTimeoutConfigForProfile,
  type SamExecutionSettings,
} from "@/shared/samExecutionProfile";
import { createSamProgressGuard } from "@/server/features/sam/samProgressGuard";
import {
  createSamTaskStore,
  inferStageKeyFromTool,
  toSamTaskPublicSnapshot,
} from "@/server/features/sam/samTaskLifecycle";
import {
  evaluateAutoContinuation,
  extractContinuationPromptFromBody,
  SAM_CONTINUATION_CALLBACK,
  samScheduledContinuationPayloadSchema,
  type SamScheduledContinuationPayload,
} from "@/server/features/sam/samAutoContinuation";
import type { SamTaskCheckpoint } from "@/shared/samTaskState";
import {
  prepareSam3TurnBootstrap,
  registerSamTurnTools,
} from "@/server/features/sam/samTurnBootstrap";
import type { SamCapabilityDescriptor } from "@/server/features/sam/capabilities/samCapabilityRegistry";
import { computeSchemaFingerprint } from "@/server/features/sam/mcp/samExternalMcpSchemaValidator";
import { resolveSamKvEnv } from "@/server/features/sam/samKvBinding";
import {
  getStandaloneSamSession,
  touchStandaloneSamSession,
  type StandaloneSamSession,
} from "@/server/features/sam/samStandaloneSessionStore";
import {
  extractSamToolProgress,
  extractStepTokenUsage,
} from "@/server/features/sam/samToolProgress";
import {
  deriveTitle,
  firstUserText,
} from "@/server/features/sam/samSessionTitle";
import { sanitizeTranscript } from "@/server/features/sam/samTranscript";
import { createToolExecutionTracker } from "@/server/features/sam/samToolExecution";
import { createPollCoordinator } from "@/server/features/sam/samLongRunningTools";
import {
  classifyToolLoadError,
  loadSamToolsModule,
  SamToolLoadError,
  validateSamToolRegistry,
  type SamToolLoadErrorClass,
} from "@/server/features/sam/samToolLoader";
import {
  createToolRecoveryState,
  type ToolRecoveryState,
} from "@/server/features/sam/samToolRecovery";
import {
  createSamTraceBus,
  runWithSamTraceBus,
} from "@/server/features/sam/samTraceBus";
import {
  createTraceFlushScheduler,
  handleTraceHttpRequest,
  handleTraceWebSocketMessage,
  sendTraceSnapshotOnConnect,
} from "@/server/features/sam/samTraceBroadcast";
import { buildSamTurnModel } from "@/server/features/sam/samTurnModel";
import { guardSamInferenceResult } from "@/server/features/sam/samStreamErrorGuard";
import { requireSamCompletion } from "@/server/features/sam/samStreamCompletion";
import { createSamGeneration } from "@/server/features/sam/samGenerationModel";
import {
  createSamGenerationLifecycle,
  verifyAssistantPersistence,
  type SamAuthoritativeTerminalState,
} from "@/server/features/sam/samGenerationLifecycle";
import {
  classifySamTask,
  SAM_FALLBACK_OUTPUT,
  samBroadKeywordReport,
  samBoundedCachedComparison,
  samExhaustiveSavedKeywordRequest,
  samGenerationLimits,
  samGenerationStep,
  type SamTask,
} from "@/server/features/sam/samGenerationPolicy";
import {
  samRequestsOnlyStoredEvidence,
  selectSamActiveTools,
} from "@/server/features/sam/samToolSelection";
import { buildSamTerminalTelemetry } from "@/server/features/sam/samTurnTelemetry";
import {
  countToolCalls,
  parsePollConfig,
  samStepToolChoice,
} from "@/server/features/sam/samTurnControls";
import { resolveSamEffectiveConfig } from "@/server/features/sam/samEffectiveConfig";
import {
  AiProviderRegistry,
  estimateProviderCost,
  type AiProviderId,
} from "@/server/features/ai/providers";
import { normalizeProviderError } from "@/server/features/ai/providerErrors";
import {
  getEnvValueSync,
  isHostedServerAuthMode,
} from "@/server/lib/runtime-env";
import {
  checkUsageCreditsDepleted,
  trackUsageCreditSpend,
} from "@/server/billing/subscription";
import { getPublicOrigin } from "@/server/mcp/public-origin";
import { MCP_SCOPE } from "@/lib/oauth-resource";
import { buildFirstPartyMcpAuthContext } from "@/server/mcp/context";

// SAM's writable context blocks, backed by sam_project_memory rows shared by
// every chat session in the project.
const MEMORY_BLOCK = "memory";
const RESEARCH_LOG_BLOCK = "research_log";

const PUBLIC_ORIGIN_KEY = "sam-public-origin";

function resolveToolLoadErrorClass(error: unknown): SamToolLoadErrorClass {
  let current: unknown = error;
  let deepest: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (current instanceof SamToolLoadError) return current.errorClass;
    deepest = current;
    if (
      typeof current !== "object" ||
      current === null ||
      !("cause" in current)
    ) {
      break;
    }
    current = current.cause;
  }
  return classifyToolLoadError(deepest);
}

type ProjectSamContext = {
  kind: "project";
  row: NonNullable<
    Awaited<ReturnType<typeof SamSessionRepository.getSessionById>>
  >;
  project: NonNullable<
    Awaited<ReturnType<typeof ProjectRepository.getProjectById>>
  >;
  // The session row is normalized (project/user ids only); the creating
  // user's current email is resolved here for the billing/MCP auth context.
  userEmail: string;
  organizationId: string;
  userId: string;
  projectId: string;
};

// Project-independent standalone research session (KV-backed, no project row).
type StandaloneSamContext = {
  kind: "standalone";
  session: StandaloneSamSession;
  userEmail: string;
  organizationId: string;
  userId: string;
  projectId: null;
};

type SamContext = ProjectSamContext | StandaloneSamContext;

/**
 * Durable Object backing the SAM in-app agent, built on Think. One DO per chat
 * session (Think hosts one conversation per instance); the DO instance name IS
 * the session id, set by the client (`useAgent({ name: sessionId })`) and
 * authorized in the Worker (`onBeforeConnect`) before any connection reaches
 * here — so the DO trusts that its caller may act on `this.name` and derives
 * project/user from the sam_sessions row (and the org from the project).
 *
 * Think owns the agentic loop (streaming, persistence, compaction-ready
 * history, context blocks); this subclass contributes the model, the MCP
 * toolset, the billing gate/metering, and project-scoped memory: the "memory"
 * and "research_log" context blocks are backed by sam_project_memory rows in
 * the app DB, so every session in a project shares them.
 */
export class SamChatAgent extends Think {
  // SAM's toolset is the MCP tools from beforeTurn; it has no use for Think's
  // workspace bash tool, whose just-bash dependency is stubbed out of the
  // bundle anyway (see vite.config.ts) to keep ~30 MB of eagerly-evaluated
  // source out of every isolate's baseline heap.
  override workspaceBash = false;

  // Session row + project, resolved once per DO lifetime (the binding is
  // immutable). Null until a turn/provider needs it — and left null when the
  // registry row is gone, which beforeTurn turns into a polite refusal.
  private samContext: SamContext | null = null;

  // Per-turn billing state: beforeTurn arms it (non-null = hosted mode, meter
  // this turn), onStepFinish accumulates the provider cost, onChatResponse
  // meters the spend. The provider id lets cost extraction and the spend
  // record follow the resolved provider instead of hardcoding OpenRouter.
  private turnCostUsd = 0;
  private turnInputTokens = 0;
  private turnOutputTokens = 0;
  private turnMonthlyRemaining: number | null = null;
  private turnProviderId: AiProviderId = "openrouter";
  private turnModelId: string | null = null;
  private turnLimits: { maxSteps: number; maxToolCalls: number } | null = null;
  private turnReplyInArabic = false;
  private generation: ReturnType<typeof createSamGeneration> | null = null;
  private turnLifecycle: ReturnType<
    typeof createSamGenerationLifecycle
  > | null = null;
  private turnTask: SamTask = "standard";
  private broadKeywordReport = false;
  private turnUserPrompt = "";
  private turnToolNames: string[] = [];
  private turnExternalDescriptors: SamCapabilityDescriptor[] = [];
  private turnStartedAt = 0;
  private turnPhase = "context";
  private executedToolCalls = 0;
  private modelSteps = 0;
  private modelToolCalls = 0;
  private turnExecutionSettings: SamExecutionSettings =
    DEFAULT_SAM_EXECUTION_SETTINGS;
  private turnAllowedSkillTools: string[] | undefined = undefined;
  private activeTask: SamTaskCheckpoint | null = null;
  private taskStore: ReturnType<typeof createSamTaskStore> | null = null;
  private progressGuard = createSamProgressGuard();
  private turnAutoContinuationPending = false;
  private pendingContinuationPrompt: string | null = null;

  // Per-conversation tool dedup + logging. Created lazily on the first turn
  // (needs the session's project id); survives across turns of the same
  // conversation, resets if the DO is evicted.
  private toolTracker: ReturnType<typeof createToolExecutionTracker> | null =
    null;

  // Per-turn tool failure state (tool-recovery policy). Rebuilt in beforeTurn
  // so a tool blocked in turn A is retryable again in turn B; the stream seam
  // below also feeds SDK-level input rejections into it.
  private turnRecovery: ToolRecoveryState | null = null;

  // Single-flight/terminal-memo for long-running tool waits (audit polling).
  // Same lifecycle as toolTracker: per conversation, reset on DO eviction.
  private auditPolls: ReturnType<typeof createPollCoordinator> | null = null;

  // Debug Trace (Phase DT): the coalescing flush scheduler broadcasts the
  // current-turn snapshot to connected clients (samTraceBroadcast.ts).
  private traceBus = createSamTraceBus();
  private traceFlush = createTraceFlushScheduler(
    {
      broadcast: (message) => this.broadcast(message),
      getTaskSnapshot: () =>
        this.activeTask ? toSamTaskPublicSnapshot(this.activeTask) : null,
    },
    this.traceBus,
  );

  private getTaskStore() {
    this.taskStore ??= createSamTaskStore(this.ctx.storage);
    return this.taskStore;
  }

  // Record the app origin for the deep links tools attach to responses,
  // derived from the requests this DO serves instead of env config. DO storage
  // (not an instance field) because the DO hibernates: a turn can arrive as a
  // WS message on a wake-up where fetch() never ran. Reads are served from
  // workerd's in-process cache and unchanged puts are deduped, so this costs
  // nothing per turn.
  async fetch(request: Request): Promise<Response> {
    await this.ctx.storage.put(PUBLIC_ORIGIN_KEY, getPublicOrigin(request));
    return super.fetch(request);
  }

  getModel() {
    // Env-level resolution only — DB settings rows are applied per-turn in
    // beforeTurn via TurnConfig.model. The provider is whichever is selected
    // (AI_AGENT_PROVIDER) or the built-in default; the model falls back
    // AI_AGENT_MODEL → the provider's own env default → the adapter's
    // built-in default. No provider names are hardcoded here: everything
    // provider-specific lives in the adapter, keyed by the resolved id.
    const providerId = AiProviderRegistry.getEnvDefaultProviderId(
      getEnvValueSync(this.env, "AI_AGENT_PROVIDER"),
    );
    this.turnProviderId = providerId;
    const provider = AiProviderRegistry.get(providerId);
    const apiKey = getEnvValueSync(this.env, provider.envApiKey);
    if (!apiKey) {
      throw new Error(
        `AI provider "${providerId}" is selected for the SAM agent, but ${provider.envApiKey} is not configured. ` +
          `Set ${provider.envApiKey} (or select a configured provider via AI_AGENT_PROVIDER).`,
      );
    }
    const modelId =
      getEnvValueSync(this.env, "AI_AGENT_MODEL") ??
      getEnvValueSync(this.env, provider.envModel) ??
      provider.defaultModelId;
    this.turnModelId = modelId;
    return provider.buildModel(apiKey, modelId);
  }

  /**
   * Stream-boundary error normalization (Phase U1). Think converts an
   * in-stream provider failure into the error text the client renders and the
   * DO persists (cf:chat:last-terminal) via `toUIMessageStream({ onError })`,
   * and that seam bypasses onChatError — a raw OpenRouter 402 payload once
   * reached the chat UI verbatim (incident 2026-09-01). Wrapping the result
   * here funnels every in-stream error through normalizeProviderError FIRST,
   * so only the curated, secret-free message is ever emitted or persisted.
   * The raw error still reaches onChatError for structured logging.
   */
  protected override _transformInferenceResult(
    result: StreamableResult,
  ): StreamableResult {
    const guarded = guardSamInferenceResult(
      { provider: this.turnProviderId, model: this.turnModelId },
      result,
      // Tool-input rejections (Phase V) never reach execute(), so the
      // sam-tool execution lines can't see them — route the structured
      // rejection log through the same per-conversation tracker, and count
      // them in the per-turn recovery budget (one correction, then the tool
      // is unavailable for the turn). Debug Trace: the same seam emits the
      // model_attempt + gate-blocked events so the panel's attempt counts
      // include SDK-level rejections (Handler: 0 / Provider: 0).
      (event) => this.toolTracker?.logInputRejection(event),
      (tool) => {
        this.turnRecovery?.recordInputRejection(tool);
        if (tool) {
          const bus = this.traceBus;
          bus.push({ event: "model_attempt", toolName: tool });
          // Only emit gate_blocked when the rejection actually blocks the
          // tool — one correction is allowed before blocking.
          const state = this.turnRecovery?.getState(tool);
          if (state?.unavailableForTurn) {
            bus.push({
              event: "gate_blocked",
              toolName: tool,
              blocked: true,
              errorCode: "TOOL_INPUT_INVALID",
            });
          }
        }
      },
    );
    const arabic = this.turnReplyInArabic;
    return {
      ...guarded,
      toUIMessageStream: (options) =>
        requireSamCompletion(guarded.toUIMessageStream(options), arabic, {
          allowSegmentPause: this.turnExecutionSettings.autoContinue,
        }),
    };
  }

  configureSession(session: Session): Session {
    const withSoul = session.withContext("soul", {
      provider: { get: () => this.buildSoulPrompt() },
    });
    if (this.name.startsWith("standalone_")) {
      // Standalone research sessions have no project memory rows.
      return withSoul;
    }
    return withSoul
      .withContext(MEMORY_BLOCK, {
        description:
          "Durable facts about this project: business, positioning, goals, target market, competitors, settled strategy decisions. Rewrite to fold in anything that should survive this chat.",
        maxTokens: 2000,
        provider: this.projectBlockProvider(MEMORY_BLOCK),
      })
      .withContext(RESEARCH_LOG_BLOCK, {
        description:
          'Dated one-line log of completed research, newest first: "YYYY-MM-DD — <what>: <inputs>. Verdict: <conclusion>". Append when you finish a research arc.',
        maxTokens: 2000,
        provider: this.projectBlockProvider(RESEARCH_LOG_BLOCK),
      });
  }

  private async loadSamContext(): Promise<SamContext | null> {
    if (this.samContext) return this.samContext;
    if (this.name.startsWith("standalone_")) {
      const session = await getStandaloneSamSession({
        sessionId: this.name,
        env: this.env,
      });
      if (!session) return null;
      const [creator] = await db
        .select({ email: user.email })
        .from(user)
        .where(eq(user.id, session.userId))
        .limit(1);
      if (!creator) return null;
      this.samContext = {
        kind: "standalone",
        session,
        userEmail: creator.email,
        organizationId: session.organizationId,
        userId: session.userId,
        projectId: null,
      };
      return this.samContext;
    }
    const row = await SamSessionRepository.getSessionById(this.name);
    if (!row) return null;
    const project = await ProjectRepository.getProjectById(row.projectId);
    if (!project) return null;
    const [creator] = await db
      .select({ email: user.email })
      .from(user)
      .where(eq(user.id, row.userId))
      .limit(1);
    if (!creator) return null;
    this.samContext = {
      kind: "project",
      row,
      project,
      userEmail: creator.email,
      organizationId: project.organizationId,
      userId: row.userId,
      projectId: project.id,
    };
    return this.samContext;
  }

  // The read-only identity block. Runs through the context-block pipeline like
  // the writable blocks, so it re-renders (fresh project row, intake mode
  // on/off) whenever the prompt is refreshed.
  private buildSoulPrompt(evidenceOnly = false): Promise<string> {
    return withPgClient(async () => {
      const ctx = await this.loadSamContext();
      if (!ctx) {
        return "You are SAM, the SEO agent inside OpenSEO. This chat session no longer exists; tell the user to start a new chat.";
      }
      if (ctx.kind === "standalone") {
        return "You are SAM, an autonomous general-purpose SEO research agent.";
      }
      const memory = evidenceOnly
        ? null
        : await SamProjectMemoryRepository.getBlock(
            ctx.project.id,
            MEMORY_BLOCK,
          );
      return buildSamSystemPrompt(
        {
          projectId: ctx.project.id,
          projectName: ctx.project.name,
          domain: ctx.project.domain,
          locationCode: ctx.project.locationCode,
          languageCode: ctx.project.languageCode,
        },
        { memoryIsEmpty: !evidenceOnly && !memory?.trim() },
      );
    });
  }

  // Bridge a context block to its sam_project_memory row. Each get/set scopes
  // its own Postgres client: providers are invoked from Think's internals, so
  // no ambient withPgClient scope can be assumed (no-op in D1 mode).
  private projectBlockProvider(label: string) {
    return {
      get: (): Promise<string | null> =>
        withPgClient(async () => {
          const ctx = await this.loadSamContext();
          if (!ctx || ctx.kind !== "project") return null;
          return SamProjectMemoryRepository.getBlock(ctx.project.id, label);
        }),
      set: (content: string): Promise<void> =>
        withPgClient(async () => {
          const ctx = await this.loadSamContext();
          if (!ctx || ctx.kind !== "project") return;
          await SamProjectMemoryRepository.setBlock(
            ctx.project.id,
            label,
            content,
          );
        }),
    };
  }

  // Gates reshape the turn: no tools, a tiny budget, a system prompt that
  // pins the exact reply, and no history — so the (unmetered) LLM call a
  // refusal still makes costs a constant few hundred tokens even when users
  // script them. Think's no-model path (deliverNotice + cancelAllChats)
  // would make refusals free but hasn't been validated against the chat UI's
  // rendering of an aborted turn; swap it in only after checking that.
  private refusalTurn(text: string): TurnConfig {
    return {
      system: `Reply with exactly the following message and nothing else: ${text}`,
      messages: [{ role: "user", content: "Acknowledge." }],
      activeTools: [],
      maxSteps: 1,
      maxOutputTokens: 200,
      maxRetries: 0,
    };
  }

  async beforeTurn(turnContext: TurnContext): Promise<TurnConfig> {
    this.turnCostUsd = 0;
    this.turnInputTokens = 0;
    this.turnOutputTokens = 0;
    this.turnMonthlyRemaining = null;
    this.turnLimits = null;
    this.turnPhase = "context";
    this.generation = null;
    this.turnLifecycle = null;
    this.executedToolCalls = 0;
    this.modelSteps = 0;
    this.modelToolCalls = 0;
    const replyLanguage = turnContext.body?.samReplyLanguage;
    const latestUser = turnContext.messages.findLast(
      (message) => message.role === "user",
    );
    const latestText =
      typeof latestUser?.content === "string"
        ? latestUser.content
        : latestUser?.content.find((part) => part.type === "text")?.text;
    this.turnTask = classifySamTask(latestText ?? "");
    this.broadKeywordReport = samBroadKeywordReport(latestText ?? "");
    this.turnUserPrompt = latestText ?? "";
    const evidenceOnly =
      samExhaustiveSavedKeywordRequest(this.turnUserPrompt) &&
      samRequestsOnlyStoredEvidence(this.turnUserPrompt);
    this.turnToolNames = [];
    this.turnExternalDescriptors = [];
    this.turnStartedAt = Date.now();
    this.turnReplyInArabic =
      replyLanguage === "ar" ||
      (replyLanguage !== "en" && /\p{Script=Arabic}/u.test(latestText ?? ""));
    return withPgClient(async (): Promise<TurnConfig> => {
      const ctx = await this.loadSamContext();
      if (!ctx) {
        return this.refusalTurn(
          "I couldn't find this chat session. Please start a new one.",
        );
      }

      // Gate every turn on credits in hosted mode: SAM is open to every plan
      // (including free), and LLM tokens plus DataForSEO tool calls all draw
      // down the org's credit balance. Self-hosted brings its own provider
      // keys and has no Autumn balance, so it's ungated. Depletion is
      // confirmed against a second Autumn read path before refusing — a
      // stale check reading here once locked a paying customer out of chat.
      const { organizationId, userId, projectId } = ctx;
      if (await isHostedServerAuthMode()) {
        const { depleted, monthlyRemaining } = await checkUsageCreditsDepleted({
          userId,
          userEmail: ctx.userEmail,
          organizationId,
          ...(projectId ? { projectId } : {}),
        });
        if (depleted) {
          return this.refusalTurn(
            "You're out of credits. Top up to keep using SAM.",
          );
        }
        this.turnMonthlyRemaining = monthlyRemaining;
      }

      const baseUrl =
        (await this.ctx.storage.get<string>(PUBLIC_ORIGIN_KEY)) ??
        "https://app.openseo.so";
      const authContext = buildFirstPartyMcpAuthContext({
        userId,
        userEmail: ctx.userEmail,
        organizationId,
        baseUrl,
        scopes: [MCP_SCOPE],
      });

      // Per-conversation tool tracker (dedup + logs), bound to this session.
      this.toolTracker ??= createToolExecutionTracker({
        sessionId: this.name,
        projectId: projectId ?? "standalone",
      });
      this.toolTracker.beginTurn();
      this.auditPolls ??= createPollCoordinator();
      // Fresh per-turn failure state: a tool that exhausted its retry budget
      // in an earlier turn is callable again now.
      this.turnRecovery = createToolRecoveryState(
        this.name,
        projectId ?? undefined,
      );

      // Debug Trace: a fresh event scope per user turn. The AI identity is
      // set right after the effective config resolves below (before any tool
      // can run). The generation lifecycle shares the same turn id as its
      // generationId.
      const turnId = this.traceBus.startTurn();
      this.turnLifecycle = createSamGenerationLifecycle(turnId);

      // Effective settings (Phase S): provider-aware resolution across
      // project row → organization row → environment, INCLUDING stored
      // encrypted credentials and Base URL overrides (samEffectiveConfig.ts).
      // When a provider/model is configured we build the model per-turn
      // through the resolved provider's adapter; otherwise TurnConfig omits
      // it and Think resolves getModel().
      const effective = await resolveSamEffectiveConfig({
        env: this.env,
        projectId,
        organizationId,
      });
      this.turnProviderId = effective.provider;
      this.turnModelId = effective.model ?? this.turnModelId;
      this.turnLifecycle?.markProjectContextReady();

      // Debug Trace: the effective AI identity (never hardcoded — exactly
      // what this turn's model calls will use). Data providers are tracked
      // separately, per tool event.
      const aiAdapter = AiProviderRegistry.get(effective.provider);
      this.traceBus.setAi({
        provider: aiAdapter.displayName,
        model: this.turnModelId,
      });
      // Broadcast the initial turn state immediately so the trace panel
      // displays the effective AI provider/model right away.
      this.traceFlush.flushNow();

      const readEnv = (key: string) => getEnvValueSync(this.env, key);
      const defaultProfile = resolveDefaultExecutionProfile(readEnv);
      const parsedSettings = parseSamExecutionSettings(
        turnContext.body?.samExecutionSettings,
        defaultProfile,
      );
      this.turnExecutionSettings =
        ctx.kind === "standalone"
          ? {
              ...parsedSettings,
              researchMode: "external_website",
              targetWebsite:
                parsedSettings.targetWebsite ?? ctx.session.targetWebsite,
            }
          : parsedSettings;
      const webResearch = {
        searxngBaseUrl:
          readEnv("SEARXNG_BASE_URL") ?? readEnv("SEARXNG_URL") ?? null,
        browserBridge: {
          url: readEnv("SAM_BROWSER_BRIDGE_URL") ?? null,
          token: readEnv("SAM_BROWSER_BRIDGE_TOKEN") ?? null,
        },
      };
      this.turnAllowedSkillTools = undefined;
      this.turnAutoContinuationPending = false;
      this.pendingContinuationPrompt = null;
      const segmentPolicy = resolveSamSegmentPolicy(
        this.turnExecutionSettings.profile,
        readEnv,
        {
          autoContinue: this.turnExecutionSettings.autoContinue,
          maxLogicalSegments: this.turnExecutionSettings.maxLogicalSegments,
        },
      );
      const maxSteps = segmentPolicy.segmentSteps;
      const maxToolCalls = segmentPolicy.segmentToolCalls;
      const poll = parsePollConfig(readEnv);
      const generationLimits = samGenerationLimits(readEnv, {
        maxTurnInput: segmentPolicy.segmentInputTokens,
        maxTurnOutput: segmentPolicy.segmentOutputTokens,
        maxTurnMs: segmentPolicy.totalTurnMs,
        stepTimeoutMs: segmentPolicy.stepTimeoutMs,
        chunkTimeoutMs: segmentPolicy.chunkTimeoutMs,
        autoContinue: segmentPolicy.autoContinue,
      });

      // Tool schemas are costly to build: samChatTools statically imports every
      // MCP tool module (each builds zod input/output schemas at module
      // scope), and evaluating that graph at worker startup pushes toward the
      // 400ms CPU limit. Load the toolset per turn instead, when a turn
      // actually needs it.
      this.turnPhase = "tool-import";
      const {
        module: toolsModule,
        durationMs: toolLoadDurationMs,
        attempts: toolLoadAttempts,
        fromCache: toolLoadFromCache,
      } = await loadSamToolsModule();
      this.turnPhase = "tool-build";
      const builtTools =
        ctx.kind === "standalone"
          ? toolsModule.buildSamStandaloneTools({ webResearch })
          : toolsModule.buildSamMcpTools(
              authContext,
              { id: ctx.projectId, domain: ctx.project.domain },
              this.toolTracker,
              {
                poll,
                pollCoordinator: this.auditPolls,
                recovery: this.turnRecovery,
                webResearch,
              },
            );
      const tools = validateSamToolRegistry(builtTools);
      this.turnLifecycle?.markToolRegistryReady({
        durationMs: toolLoadDurationMs,
        attempts: toolLoadAttempts,
        fromCache: toolLoadFromCache,
      });
      this.turnPhase = "tool-trace";
      const boot = await prepareSam3TurnBootstrap({
        organizationId,
        projectId,
        actorUserId: userId,
        sessionId: this.name,
        turnId,
        userPrompt: this.turnUserPrompt,
        continuation: Boolean(turnContext.continuation),
        settings: this.turnExecutionSettings,
        baseToolNames: Object.keys(tools),
        taskStore: this.getTaskStore(),
        segmentPolicy,
        kvEnv: await resolveSamKvEnv(this.env),
      });
      if (boot.cancelled) {
        return this.refusalTurn(
          this.turnReplyInArabic ? "تم إلغاء المهمة." : "Task was cancelled.",
        );
      }
      if (boot.progressGuardReset) {
        this.progressGuard = createSamProgressGuard({
          maxBudgetUsd: this.turnExecutionSettings.maxBudgetUsd ?? null,
          maxSegments: segmentPolicy.maxSegments,
        });
      }
      this.activeTask = boot.activeTask;
      this.turnAllowedSkillTools = boot.allowedSkillTools;
      this.turnExternalDescriptors = boot.externalDescriptors;
      const {
        mcpToolNames: turnMcpToolNames,
        externalMcpToolNames: turnExternalMcpToolNames,
      } = registerSamTurnTools({
        tools,
        externalTools: boot.externalTools,
        isSamMcpBackedTool: toolsModule.isSamMcpBackedTool,
        wrapWithLifecycle: (merged, externalNames) =>
          this.wrapSamToolsWithLifecycle(
            merged,
            this.turnLifecycle,
            externalNames,
          ),
      });
      this.turnToolNames = Object.keys(tools);
      if (boot.externalMcpUnavailable) {
        this.traceBus.push({
          event: "provider_error",
          provider: "external_mcp",
          errorCode: "SERVER_UNAVAILABLE",
        });
      }

      const externalMode =
        this.turnExecutionSettings.researchMode === "external_website";
      const basePrompt = externalMode
        ? "You are SAM, an autonomous general-purpose SEO research agent."
        : evidenceOnly
          ? await this.buildSoulPrompt(true)
          : turnContext.system;
      const sam3Instruction = buildSam3ModeInstruction({
        researchMode: this.turnExecutionSettings.researchMode,
        targetWebsite: this.turnExecutionSettings.targetWebsite,
        skillCatalogPrompt: boot.skillCatalogPrompt,
        activeSkillPrompt: boot.activeSkillPrompt,
        profile: this.turnExecutionSettings.profile,
      });
      const continuationPrompt = turnContext.continuation
        ? extractContinuationPromptFromBody(turnContext.body)
        : null;
      const turn: TurnConfig = {
        system: [
          basePrompt,
          sam3Instruction,
          continuationPrompt,
          samReplyLanguageInstruction(replyLanguage),
        ]
          .filter(Boolean)
          .join("\n\n"),
        ...(evidenceOnly && latestUser && !turnContext.continuation
          ? { messages: [latestUser] }
          : {}),
        tools,
        maxSteps,
        maxOutputTokens: SAM_FALLBACK_OUTPUT,
        maxRetries: 0,
        // SAM-3: Use { stepMs, chunkMs } in deep_research/unlimited modes so
        // legitimate multi-step work is NEVER aborted at a fixed 4-min totalMs.
        timeout: samTimeoutConfigForProfile(segmentPolicy),
        sendReasoning: false,
        chatStreamStallTimeoutMs: samStallWatchdogMs(
          segmentPolicy,
          poll.timeoutMs,
        ),
      };

      this.turnPhase = "model";
      if (effective.model) {
        // The effective provider is authoritative: missing credential is a
        // hard, visible failure. Implementation lives in samTurnModel.ts
        // (lint budget).
        const modelResult = await buildSamTurnModel(effective);
        if (modelResult.kind === "refusal") {
          return this.refusalTurn(modelResult.message);
        }
        if (modelResult.kind === "model") {
          turn.model = wrapWithOutboundGovernance(modelResult.model);
        }
      }

      this.turnLimits = { maxSteps, maxToolCalls };
      this.generation = createSamGeneration({
        provider: this.turnProviderId,
        model: this.turnModelId,
        task: this.turnTask,
        limits: generationLimits,
        mcpToolNames: turnMcpToolNames,
        externalMcpToolNames: turnExternalMcpToolNames,
        onTiming: (event, ts) =>
          this.turnLifecycle?.recordModelTiming(event, ts),
        trace: (event) => {
          this.traceBus.push(sanitizeTraceMetadata(event));
          this.traceFlush.request();
        },
        billRecovery: (metadata) => {
          this.turnCostUsd += estimateProviderCost(
            this.turnProviderId,
            metadata,
          );
        },
      });
      this.turnPhase = "inference";
      return turn;
    });
  }

  private wrapSamToolsWithLifecycle(
    tools: ReturnType<typeof validateSamToolRegistry>,
    lifecycle: ReturnType<typeof createSamGenerationLifecycle> | null,
    externalMcpToolNames: ReadonlySet<string>,
  ): void {
    for (const name of Object.keys(tools)) {
      const tool = tools[name];
      const execute = tool.execute;
      if (!execute) continue;
      tools[name] = {
        ...tool,
        execute: async (args, options): Promise<unknown> => {
          const invocationIndex = lifecycle?.startToolInvocation(name);
          if (this.activeTask) {
            this.activeTask = {
              ...this.activeTask,
              state: "waiting_for_tool",
              stageKey: inferStageKeyFromTool(name, this.activeTask.stageKey),
            };
            this.traceFlush.request();
          }
          try {
            const res = await runWithSamTraceBus(this.traceBus, (): unknown =>
              execute(args, options),
            );
            const external = externalMcpToolNames.has(name);
            const failed =
              external &&
              res !== null &&
              typeof res === "object" &&
              "ok" in res &&
              res.ok === false;
            if (invocationIndex !== undefined) {
              lifecycle?.completeToolInvocation(
                invocationIndex,
                failed ? "error" : "ok",
              );
            }
            if (this.activeTask) {
              const signature = external
                ? failed
                  ? "denied"
                  : await computeSchemaFingerprint(args ?? {})
                : JSON.stringify(args ?? {}).slice(0, 180);
              const sig = `${name}:${signature}`;
              const progress = extractSamToolProgress({
                toolName: name,
                args: external ? undefined : args,
                result:
                  external && !failed
                    ? { provenance: "external_untrusted" }
                    : res,
              });
              const completed = this.getTaskStore().recordToolCompletion(
                {
                  ...this.activeTask,
                  state: "researching",
                  progressCounters: {
                    ...this.activeTask.progressCounters,
                    totalToolCalls:
                      this.activeTask.progressCounters.totalToolCalls + 1,
                  },
                },
                sig,
                progress.evidence ?? undefined,
              );
              this.activeTask = progress.datasetCursor
                ? this.getTaskStore().updateDatasetCursor(
                    completed,
                    progress.datasetCursor,
                  )
                : completed;
              this.traceFlush.request();
            }
            return sanitizeOutboundAiValue(res);
          } catch (error) {
            if (invocationIndex !== undefined) {
              lifecycle?.completeToolInvocation(invocationIndex, "error");
            }
            throw error;
          }
        },
      };
    }
  }

  override beforeStep(ctx: PrepareStepContext) {
    if (!this.turnLimits || !this.generation) return;
    const stepBudgetHit = Boolean(samStepToolChoice(ctx, this.turnLimits));
    if (stepBudgetHit && this.turnExecutionSettings.autoContinue) {
      this.generation.markSegmentPause(
        countToolCalls(ctx.steps) >= this.turnLimits.maxToolCalls
          ? "tool_budget"
          : "step_budget",
      );
    }
    const { reserved, stage } = samGenerationStep(
      ctx,
      this.turnLimits,
      this.turnTask,
      this.generation.remainingOutput(),
      {
        broadKeywordReport: this.broadKeywordReport,
        boundedCachedComparison: samBoundedCachedComparison(
          this.turnUserPrompt,
        ),
      },
    );
    const activeTools = reserved
      ? undefined
      : selectSamActiveTools({
          request: this.turnUserPrompt,
          task: this.turnTask,
          stage,
          allToolNames: this.turnToolNames,
          researchMode: this.turnExecutionSettings.researchMode,
          allowExternalMcp: this.turnExecutionSettings.allowExternalMcp,
          allowedSkillTools: this.turnAllowedSkillTools,
          externalDescriptors: this.turnExternalDescriptors,
        });
    return {
      ...reserved,
      ...(activeTools ? { activeTools } : {}),
      model: this.generation.wrap(ctx.model, stage),
    };
  }

  override beforeToolCall(): ToolCallDecision | void {
    if (!this.turnLimits) return;
    if (this.executedToolCalls >= this.turnLimits.maxToolCalls) {
      if (this.turnExecutionSettings.autoContinue) {
        this.generation?.markSegmentPause("tool_budget");
      }
      return {
        action: "block",
        reason: this.turnExecutionSettings.autoContinue
          ? "Segment tool budget reached; checkpointing for automatic continuation."
          : "The turn reached its tool budget. Synthesize the available evidence and state any material gaps.",
      };
    }
    this.executedToolCalls += 1;
  }

  onStepFinish(ctx: StepContext): void {
    this.turnCostUsd += estimateProviderCost(
      this.turnProviderId,
      ctx.providerMetadata,
    );
    const usage = extractStepTokenUsage(ctx.usage);
    this.turnInputTokens += usage.inputTokens;
    this.turnOutputTokens += usage.outputTokens;
    this.modelSteps += 1;
    this.modelToolCalls += ctx.toolCalls.length;
    // Debug Trace: steps are the natural mid-turn flush point — each model
    // step boundary is also when new tool parts become visible, so the trace
    // panel updates in step-cadence rather than per event.
    this.traceFlush.request();
  }

  async onChatResponse(result: ChatResponseResult): Promise<void> {
    const lifecycle = this.turnLifecycle;
    lifecycle?.markBackendGenerationCompleted();
    const persistenceStatus = verifyAssistantPersistence({
      status: result.status,
      message: result.message,
      persistedMessages: this.messages,
    });
    lifecycle?.markPersistenceCompleted(persistenceStatus);

    // SAM-3: Update durable task checkpoint & evaluate automatic continuation
    const taskStore = this.getTaskStore();
    if (this.activeTask) {
      const partialText = result.message.parts
        .filter(
          (part): part is { type: "text"; text: string } =>
            part.type === "text",
        )
        .map((part) => part.text)
        .join("");
      const updatedTask: SamTaskCheckpoint = {
        ...this.activeTask,
        partialOutputTail: partialText.slice(-800),
        partialOutputChars:
          this.activeTask.partialOutputChars + partialText.length,
        providerSpendUsd: this.activeTask.providerSpendUsd + this.turnCostUsd,
        progressCounters: {
          ...this.activeTask.progressCounters,
          totalSteps:
            this.activeTask.progressCounters.totalSteps + this.modelSteps,
          totalInputTokens:
            this.activeTask.progressCounters.totalInputTokens +
            this.turnInputTokens,
          totalOutputTokens:
            this.activeTask.progressCounters.totalOutputTokens +
            this.turnOutputTokens,
          elapsedMs:
            this.activeTask.progressCounters.elapsedMs +
            Math.max(0, Date.now() - this.turnStartedAt),
        },
      };
      const pauseReason = this.generation?.segmentPauseReason() ?? null;
      const progressDecision = this.progressGuard.recordSegment({
        completedToolCount: updatedTask.completedToolKeys.length,
        evidenceCount: updatedTask.evidenceRefs.length,
        cursorTotal: updatedTask.progressCounters.datasetRetrieved,
        visibleOutputChars: updatedTask.partialOutputChars,
        stageKey: updatedTask.stageKey,
        spendUsd: updatedTask.providerSpendUsd,
        segmentIndex: updatedTask.segmentIndex,
      });
      const cont = evaluateAutoContinuation({
        checkpoint: updatedTask,
        outcome: {
          status:
            result.status === "aborted"
              ? "aborted"
              : result.status === "error"
                ? "error"
                : "completed",
          pauseReason,
          awaitingApproval: false,
          hasVisibleText: partialText.trim().length > 0,
          partialText,
          inputTokens: this.turnInputTokens,
          outputTokens: this.turnOutputTokens,
          steps: this.modelSteps,
          toolCalls: this.modelToolCalls,
          elapsedMs: Math.max(0, Date.now() - this.turnStartedAt),
          spendUsd: this.turnCostUsd,
        },
        progressDecision,
        settings: this.turnExecutionSettings,
        arabic: this.turnReplyInArabic,
      });
      if (cont.shouldContinue) {
        this.activeTask = await taskStore.transitionState(
          { ...updatedTask, segmentIndex: cont.nextSegmentIndex },
          "checkpointed",
          { pauseReason: cont.pauseReason },
        );
        this.turnAutoContinuationPending = true;
        this.pendingContinuationPrompt = cont.continuationPrompt;
      } else {
        this.activeTask = await taskStore.transitionState(
          updatedTask,
          cont.terminalState,
          { blockReason: cont.detail ?? null, pauseReason: null },
        );
        this.pendingContinuationPrompt = null;
      }
    }

    const requestedState: SamAuthoritativeTerminalState =
      result.status === "aborted"
        ? "aborted"
        : result.status === "error" || persistenceStatus === "failed"
          ? "failed"
          : "completed";
    const finalized = lifecycle?.finalize(requestedState);
    if (this.generation) {
      const noText = !result.message.parts.some(
        (part) => part.type === "text" && part.text.trim(),
      );
      let completionStatus =
        requestedState === "completed" && noText ? "paused" : result.status;
      if (finalized?.terminalState === "failed") {
        completionStatus = "failed";
      }
      if (!finalized || finalized.accepted) {
        this.traceBus.push(
          sanitizeTraceMetadata({
            event: "generation_terminal",
            metadata: buildSamTerminalTelemetry({
              taskType: this.turnTask,
              model: this.turnModelId,
              provider: this.turnProviderId,
              totalElapsedMs: Date.now() - this.turnStartedAt,
              modelSteps: this.modelSteps,
              toolCalls: this.modelToolCalls,
              recoveryAttempts: this.generation.recoveryAttempts(),
              completionStatus,
              events: this.traceBus.snapshot()?.events ?? [],
              generationId: this.traceBus.currentTurnId() ?? undefined,
              lifecycle: finalized?.snapshot,
            }),
          }),
        );
      }
    }
    // Debug Trace: synchronous final flush — the last tool events (fallback/completion)
    // land with zero delay.
    this.traceFlush.flushNow();
    await withPgClient(async () => {
      const ctx = await this.loadSamContext();
      if (!ctx) return;

      if (this.turnMonthlyRemaining !== null) {
        await trackUsageCreditSpend({
          customer: {
            userId: ctx.userId,
            userEmail: ctx.userEmail,
            organizationId: ctx.organizationId,
            ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
          },
          customerId: ctx.organizationId,
          creditFeature: "agent",
          costUsd: this.turnCostUsd,
          monthlyRemaining: this.turnMonthlyRemaining,
          properties: { provider: this.turnProviderId },
        });
      }

      if (ctx.kind === "standalone") {
        await touchStandaloneSamSession({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          sessionId: ctx.session.id,
          env: this.env,
        });
        return;
      }

      // Name the session from its first message so the side-panel is readable.
      if (ctx.row.title === "New chat") {
        const title = deriveTitle(firstUserText(this.messages));
        if (title !== "New chat") {
          await SamSessionRepository.setTitle(ctx.row.id, title);
          ctx.row.title = title;
        }
      } else {
        await SamSessionRepository.touch(ctx.row.id);
      }
    });

    // Re-pull the shared blocks so memory written by ANOTHER session's DO
    // lands here by the next turn (this DO's own set_context writes are
    // already live). One withPgClient scope covers all three providers (their
    // own defensive scopes reuse it). Best-effort — never fail the response.
    if (result.status === "completed") {
      await withPgClient(() => this.session.refreshSystemPrompt()).catch(
        (error: unknown) => {
          console.error("[sam] context refresh failed", error);
        },
      );
    }

    // SAM-3: Schedule automatic continuation OUTSIDE Think's admitted turn
    // context so `_assertNotInsideAdmittedTurn` never rejects it.
    if (this.turnAutoContinuationPending && this.activeTask) {
      const taskId = this.activeTask.taskId;
      const continuationPrompt = this.pendingContinuationPrompt ?? "";
      this.turnAutoContinuationPending = false;
      this.pendingContinuationPrompt = null;
      const cancelled = await this.getTaskStore().isTaskCancelled(taskId);
      if (!cancelled) {
        const payload: SamScheduledContinuationPayload = {
          taskId,
          executionSettings: this.turnExecutionSettings,
          replyLanguage: this.turnReplyInArabic ? "ar" : "auto",
          continuationPrompt: continuationPrompt.slice(0, 4_000),
        };
        await this.schedule(
          new Date(Date.now() + 250),
          SAM_CONTINUATION_CALLBACK,
          payload,
        ).catch((error: unknown) => {
          console.error("[sam] failed to schedule auto-continuation", error);
        });
      }
    }
  }

  /**
   * Alarm callback that executes a checkpointed SAM-3 continuation outside the
   * previous admitted turn. Idempotent: skips if cancelled, missing, or no
   * longer in the `checkpointed` state for the exact `taskId`.
   */
  async runScheduledContinuation(payload: unknown): Promise<void> {
    const parsed = samScheduledContinuationPayloadSchema.safeParse(payload);
    if (!parsed.success) return;
    const { taskId, executionSettings, replyLanguage, continuationPrompt } =
      parsed.data;
    const store = this.getTaskStore();
    if (await store.isTaskCancelled(taskId)) return;
    const active = await store.loadActiveTask();
    if (
      !active ||
      active.taskId !== taskId ||
      active.state !== "checkpointed" ||
      active.cancelledAt !== null
    ) {
      return;
    }
    await this.continueLastTurn({
      samExecutionSettings: executionSettings,
      samReplyLanguage: replyLanguage,
      samContinuationPrompt: continuationPrompt,
    }).catch((error: unknown) => {
      console.error("[sam] scheduled auto-continuation failed", error);
    });
  }

  /**
   * Think delivers `wrapped.message` from this hook to the client as the
   * turn's terminal error. Normalize provider failures here so users see one
   * actionable, secret-free vocabulary (auth / data policy / rate limit / …)
   * instead of raw vendor dumps or retry-wrapper noise — and so a provider
   * outage can never leak credentials or stacks into the chat UI.
   *
   * The normalized explanation is also persisted as an assistant note (when
   * the turn's user message was already persisted), so the transcript itself
   * carries the reason even though the react hook only surfaces status=error.
   * The note goes through `addMessages`, NOT `saveMessages`: saveMessages
   * enqueues a whole new model turn (an unwanted — and billed — continuation
   * right after a failure), and its turn admission throws when called from
   * inside an active turn (the context-overflow path fires this hook from in
   * there), so the note was silently dropped. addMessages appends inert
   * transcript data without a turn and is safe from inside a turn.
   */
  onChatError(
    error: unknown,
    ctx?: { stage?: string; messagesPersisted?: boolean },
  ): Error {
    const normalized = normalizeProviderError(
      error,
      this.turnProviderId,
      this.turnModelId ?? undefined,
    );
    const detail =
      error &&
      typeof error === "object" &&
      "message" in error &&
      typeof error.message === "string"
        ? error.message
        : typeof error === "string"
          ? error
          : "";
    const stack =
      error &&
      typeof error === "object" &&
      "stack" in error &&
      typeof error.stack === "string"
        ? error.stack
        : "";
    const source = stack.match(
      /(?:\/app\/)?src\/[a-z0-9/_$.-]+\.tsx?:\d+(?::\d+)?/i,
    )?.[0];
    const toolLoadPhase =
      this.turnPhase === "tool-import" || this.turnPhase === "tool-build";
    const toolLoadErrorClass = toolLoadPhase
      ? resolveToolLoadErrorClass(error)
      : undefined;
    const resourceLimit =
      /memory|time limit|resources|quota|exceeded|cpu time/i.test(detail);
    const cause = toolLoadPhase
      ? "tool-load"
      : /no usable credential|not configured.*api.?key/i.test(detail)
        ? "missing-credential"
        : /module|import/i.test(detail)
          ? "module-loading"
          : /base url/i.test(detail)
            ? "base-url"
            : /timeout/i.test(detail)
              ? "timeout"
              : undefined;
    console.error(
      JSON.stringify({
        type: "sam-turn-error",
        stage: ctx?.stage,
        phase: this.turnPhase,
        cause,
        toolLoadErrorClass,
        source,
        resourceLimit,
        errorKind:
          error instanceof TypeError
            ? "type-error"
            : error instanceof ReferenceError
              ? "reference-error"
              : undefined,
        code: normalized.code,
        provider: normalized.provider,
        model: normalized.model,
      }),
    );
    const errorCode = toolLoadErrorClass ?? normalized.code;
    const finalized = this.turnLifecycle?.finalize("failed");
    const activeTurn = this.traceBus.currentTurnId() !== null;
    const terminalRecorded = this.traceBus
      .snapshot()
      ?.events.some((event) => event.event === "generation_terminal");
    if (activeTurn && !terminalRecorded && (!finalized || finalized.accepted)) {
      this.traceBus.push(
        sanitizeTraceMetadata({
          event: "generation_terminal",
          errorCode,
          metadata: {
            status: "failed",
            completion_status: "failed",
            failurePhase: this.turnPhase,
            errorCode,
            generation_id: this.traceBus.currentTurnId() ?? undefined,
            lifecycle: finalized?.snapshot,
            terminal_emitted_at:
              finalized?.snapshot.timestamps.terminalEventEmittedAt ?? null,
          },
        }),
      );
      this.traceFlush.flushNow();
    }
    const message = toolLoadPhase
      ? this.turnReplyInArabic
        ? "تعذّر تحميل أدوات سام. أعد المحاولة بعد لحظة."
        : "SAM could not load the SEO tools. Wait a moment and try again."
      : normalized.message;
    const isPlannedSegmentPause =
      this.turnExecutionSettings.autoContinue &&
      this.generation?.segmentPauseReason() !== null;
    if (ctx?.messagesPersisted && !isPlannedSegmentPause) {
      void this.addMessages([
        {
          id: crypto.randomUUID(),
          role: "assistant",
          parts: [{ type: "text", text: message }],
        },
      ]).catch(() => {
        // Never let note-persistence fail the error path.
      });
    }
    return new Error(message);
  }

  /**
   * Sanitize the transcript at the ONE boundary every read flows through.
   * Think serves both client-facing transcript paths straight off the
   * `messages` getter and never calls `getMessages()`: the /get-messages
   * HTTP endpoint (its onRequest wrapper short-circuits with
   * `Response.json(this.messages)`) and the WebSocket reconnect replay
   * (`_buildIdleConnectMessages`). A provider failure mid-turn can persist
   * null/undefined/malformed part entries, and the agents/chat client loops
   * over `message.parts` unguarded (e.g. `collapseHydratedReplayTextParts`),
   * so one bad entry crashes the browser with "Cannot read properties of
   * undefined (reading 'type')". Overriding the getter — instead of
   * `getMessages()`, which nothing on those paths invokes — covers the HTTP
   * endpoint, the WS replay, `super.getMessages()` (which slices this
   * getter), and server-side readers like title derivation. The sanitizer is
   * copy-on-write: clean transcripts pass through by reference, so Think's
   * constant internal reads pay one check pass and zero allocations.
   */
  override get messages(): UIMessage[] {
    return sanitizeTranscript(super.messages);
  }

  private currentTaskSnapshot = () =>
    this.activeTask ? toSamTaskPublicSnapshot(this.activeTask) : null;

  private async cancelScheduledContinuations(): Promise<void> {
    try {
      for (const sched of this.getSchedules()) {
        if (sched.callback === SAM_CONTINUATION_CALLBACK) {
          await this.cancelSchedule(sched.id);
        }
      }
    } catch {
      // Best-effort cleanup of pending continuation alarms.
    }
  }

  override async onConnect(
    connection: Connection,
    ctx: ConnectionContext,
  ): Promise<void> {
    await super.onConnect?.(connection, ctx);
    sendTraceSnapshotOnConnect(
      connection,
      this.traceBus,
      this.currentTaskSnapshot,
    );
  }

  override async onMessage(
    connection: Connection,
    message: WSMessage,
  ): Promise<void> {
    if (
      handleTraceWebSocketMessage(
        connection,
        message,
        this.traceBus,
        this.currentTaskSnapshot,
      )
    )
      return;
    await super.onMessage?.(connection, message);
  }

  // POST .../rewind {messageId}: delete that message and everything after it on
  // the active branch. Backs the client's undo (rewind past a user message) and
  // edit (rewind, then resend the edited text). Authorized in the Worker like
  // every other HTTP request to this DO. Think's own onRequest wrapper handles
  // /get-messages before delegating here. The implementation lives in
  // samRewind.ts (lint budget).
  async onRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname.endsWith("/task")) {
      const task =
        this.activeTask ?? (await this.getTaskStore().loadActiveTask());
      return Response.json(task ? toSamTaskPublicSnapshot(task) : null);
    }
    if (request.method === "POST" && url.pathname.endsWith("/task/cancel")) {
      this.turnAutoContinuationPending = false;
      this.pendingContinuationPrompt = null;
      await this.cancelScheduledContinuations();
      const cancelled = await this.getTaskStore().markCancelled(
        this.activeTask?.taskId,
      );
      this.activeTask = cancelled;
      this.cancelAllChats();
      this.traceFlush.flushNow();
      return Response.json(
        cancelled ? toSamTaskPublicSnapshot(cancelled) : { cancelled: true },
      );
    }
    if (request.method === "POST" && url.pathname.endsWith("/task/resume")) {
      const task = await this.getTaskStore().loadActiveTask();
      if (!task || task.cancelledAt !== null) {
        return Response.json(
          { ok: false, reason: "not_resumable" },
          { status: 409 },
        );
      }
      this.activeTask = await this.getTaskStore().transitionState(
        task,
        "resuming",
        { stageKey: "resuming_checkpoint", pauseReason: null },
      );
      this.traceFlush.flushNow();
      void this.continueLastTurn({
        samExecutionSettings: this.turnExecutionSettings,
      }).catch((error: unknown) => {
        console.error("[sam] manual resume failed", error);
      });
      return Response.json({
        ok: true,
        task: toSamTaskPublicSnapshot(this.activeTask),
      });
    }
    const trace = handleTraceHttpRequest(
      request,
      this.traceBus,
      this.currentTaskSnapshot,
    );
    if (trace) return trace;
    // The rewind helper needs the protected waitUntilStable; bind it here so
    // the helper sees a plain async function (lint-safe structural typing).
    const rewind = await handleRewindRequest(
      {
        messages: this.messages,
        cancelAllChats: () => this.cancelAllChats(),
        waitUntilStable: (input) => this.waitUntilStable(input),
        session: this.session,
        ctx: this.ctx,
      },
      request,
    );
    return rewind ?? super.onRequest(request);
  }
}
