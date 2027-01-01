import {
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
} from "ai";
import {
  OutboundAiGovernanceError,
  sanitizeOutboundAiValue,
  verifyPostSanitizationClean,
  wrapWithOutboundGovernance,
} from "@/server/features/ai/outbound-governance";
import {
  SAM_FALLBACK_OUTPUT,
  SAM_BUDGET_EXHAUSTED,
  SAM_BUDGET_REJECTED,
  samGenerationCapability,
  samGenerationDecision,
  type samGenerationLimits,
  type SamGenerationDecision,
  type SamGenerationStage,
  type SamSegmentPauseReason,
  type SamTask,
} from "./samGenerationPolicy";
import { buildSynthesisPrompt } from "./samContextDigest";
import { optimizeSamPromptContext } from "./samContextOptimizer";
import {
  canRecoverLengthFinish,
  createProviderChunkStream,
  isBudgetRejectedError,
  isSamToolEvent,
  readStreamParts,
  shouldSkipFinalToolNoise,
  type SamChunkState,
  type SamStreamFinish,
  type SamStreamPart,
} from "./samGenerationStreamHelpers";
import type { SamGenerationTrace } from "./samTurnTelemetry";

export type { SamGenerationTrace } from "./samTurnTelemetry";

type StreamHook = NonNullable<LanguageModelMiddleware["wrapStream"]>;
type StreamInput = Parameters<StreamHook>[0];
type StreamResult = Awaited<ReturnType<StreamHook>>;

type ModelTiming =
  | "model_dispatch"
  | "provider_response"
  | "first_text"
  | "last_text"
  | "synthesis_start";

export function createSamGeneration(input: {
  onTiming?: (event: ModelTiming, timestamp: number) => void;
  provider: string;
  model: string | null;
  task: SamTask;
  limits: ReturnType<typeof samGenerationLimits>;
  mcpToolNames?: ReadonlySet<string>;
  externalMcpToolNames?: ReadonlySet<string>;
  trace: (trace: SamGenerationTrace) => void;
  billRecovery: (metadata: SamStreamFinish["providerMetadata"]) => void;
}) {
  const { limits, task, onTiming } = input;
  let receivedText = false;
  const capability = samGenerationCapability(
    input.provider,
    input.model,
    limits.maxGlmOutput,
  );
  let inputUsed = 0;
  let outputUsed = 0;
  let recoveryAttempts = 0;
  let visibleText = false;
  let endpointCap = capability.outputCap;
  let segmentPauseReason: SamSegmentPauseReason | null = null;

  const remainingOutput = () => Math.max(0, limits.maxTurnOutput - outputUsed);

  function wrap(
    model: LanguageModel,
    stage: SamGenerationStage,
  ): LanguageModel {
    const governed = wrapWithOutboundGovernance(model);
    if (
      typeof governed === "string" ||
      governed.specificationVersion !== "v3"
    ) {
      throw new OutboundAiGovernanceError(
        "Outbound AI governance failed closed: expected a LanguageModelV3 adapter.",
      );
    }
    return wrapLanguageModel({
      model: governed,
      middleware: {
        specificationVersion: "v3",
        wrapStream: (entry) => streamStep(entry, stage),
      },
    });
  }

  async function streamStep(
    { model, params }: StreamInput,
    stage: SamGenerationStage,
  ): Promise<StreamResult> {
    const abort = new AbortController();
    const signal = params.abortSignal
      ? AbortSignal.any([params.abortSignal, abort.signal])
      : abort.signal;

    function requestConfig(decision: SamGenerationDecision) {
      const isFinal =
        decision.stage === "recover" || decision.stage === "synthesize";
      const { prompt, metrics } = optimizeSamPromptContext(
        isFinal ? buildSynthesisPrompt(params.prompt) : params.prompt,
      );
      const tools = isFinal ? undefined : params.tools;
      const estimatedInput = Math.ceil(
        new TextEncoder().encode(JSON.stringify([prompt, tools])).length / 3,
      );
      const contextRoom =
        capability.context === undefined
          ? Infinity
          : capability.context - 4096 - estimatedInput;
      const room = remainingOutput() - (isFinal ? 0 : 4096);
      const requested = Math.min(
        decision.target,
        endpointCap,
        room,
        contextRoom,
      );
      const providerOptions = decision.effort
        ? {
            ...params.providerOptions,
            ollamaCloud: {
              ...params.providerOptions?.ollamaCloud,
              reasoningEffort: decision.effort,
              ...(isFinal ? { clear_thinking: true } : {}),
            },
          }
        : params.providerOptions;
      return {
        requested,
        estimatedInput,
        isFinal,
        metrics,
        options: {
          ...params,
          prompt,
          tools,
          providerOptions,
          toolChoice: isFinal ? { type: "none" as const } : params.toolChoice,
          maxOutputTokens: requested,
          abortSignal: signal,
        },
      };
    }

    const decisionFor = (next: SamGenerationStage) =>
      samGenerationDecision({ task, stage: next, glm: capability.glm });

    async function open(decision: SamGenerationDecision): Promise<{
      result: StreamResult;
      metadata: SamGenerationTrace["metadata"];
      estimatedInput: number;
      startedAt: number;
    }> {
      const { requested, estimatedInput, isFinal, options, metrics } =
        requestConfig(decision);
      if (requested < 256 || inputUsed + estimatedInput > limits.maxTurnInput) {
        if (!isFinal) return open(decisionFor("synthesize"));
        if (limits.autoContinue) {
          segmentPauseReason =
            inputUsed + estimatedInput > limits.maxTurnInput
              ? "context_compaction"
              : "output_window";
        }
        throw new Error(SAM_BUDGET_EXHAUSTED);
      }
      const toolsTotal = options.tools?.length ?? 0;
      const toolsMcp =
        options.tools?.filter(({ name }) => input.mcpToolNames?.has(name))
          .length ?? 0;
      const toolsExternalMcp =
        options.tools?.filter(({ name }) =>
          input.externalMcpToolNames?.has(name),
        ).length ?? 0;
      const metadata: SamGenerationTrace["metadata"] = {
        ...decision,
        requested,
        recoveryAttempts,
        contextSizeBefore: metrics.contextSizeBefore,
        contextSizeAfter: metrics.contextSizeAfter,
        deduplicatedContentSize: metrics.deduplicatedContentSize,
        toolsTotal,
        toolsInternal: toolsTotal - toolsMcp - toolsExternalMcp,
        toolsMcp,
        toolsExternalMcp,
      };
      input.trace({ event: "generation_request", metadata });
      signal.throwIfAborted();
      inputUsed += estimatedInput;
      outputUsed += requested;
      const startedAt = Date.now();
      try {
        const sanitizedOptions: typeof options = {
          ...options,
          prompt: sanitizeOutboundAiValue(
            options.prompt,
            "samGenerationModel.open.prompt",
          ),
          ...(options.tools
            ? {
                tools: sanitizeOutboundAiValue(
                  options.tools,
                  "samGenerationModel.open.tools",
                ),
              }
            : {}),
          ...(options.providerOptions
            ? {
                providerOptions: sanitizeOutboundAiValue(
                  options.providerOptions,
                  "samGenerationModel.open.providerOptions",
                ),
              }
            : {}),
        };
        verifyPostSanitizationClean(
          {
            prompt: sanitizedOptions.prompt,
            tools: sanitizedOptions.tools,
            providerOptions: sanitizedOptions.providerOptions,
          },
          "samGenerationModel.open",
        );
        if (isFinal) onTiming?.("synthesis_start", Date.now());
        onTiming?.("model_dispatch", Date.now());
        const result = await model.doStream(sanitizedOptions);
        onTiming?.("provider_response", Date.now());
        return { result, metadata, estimatedInput, startedAt };
      } catch (error) {
        if (!isBudgetRejectedError(error)) throw error;
        inputUsed -= estimatedInput;
        outputUsed -= requested;
        input.trace({
          event: "generation_finish",
          metadata: {
            ...metadata,
            durationMs: Math.max(0, Date.now() - startedAt),
            finishReason: "budget-rejected",
          },
        });
        if (
          requested <= SAM_FALLBACK_OUTPUT ||
          recoveryAttempts >= limits.maxRecoveryAttempts
        ) {
          throw new Error(SAM_BUDGET_REJECTED, { cause: error });
        }
        endpointCap = SAM_FALLBACK_OUTPUT;
        recoveryAttempts += 1;
        return open(decision);
      }
    }

    function observe(
      chunk: SamStreamFinish,
      { metadata, estimatedInput, startedAt }: Awaited<ReturnType<typeof open>>,
    ) {
      if (chunk.usage.inputTokens.total !== undefined) {
        inputUsed += chunk.usage.inputTokens.total - estimatedInput;
      }
      if (chunk.usage.outputTokens.total !== undefined) {
        outputUsed += chunk.usage.outputTokens.total - metadata.requested;
      }
      const reasoningDetails = chunk.usage.raw?.completion_tokens_details;
      const reasoningTokens =
        input.provider === "ollama_cloud"
          ? reasoningDetails &&
            typeof reasoningDetails === "object" &&
            "reasoning_tokens" in reasoningDetails &&
            typeof reasoningDetails.reasoning_tokens === "number"
            ? reasoningDetails.reasoning_tokens
            : undefined
          : chunk.usage.outputTokens.reasoning;
      input.trace({
        event: "generation_finish",
        metadata: {
          ...metadata,
          durationMs: Math.max(0, Date.now() - startedAt),
          inputTokens: chunk.usage.inputTokens.total,
          outputTokens: chunk.usage.outputTokens.total,
          reasoningTokens,
          finishReason: chunk.finishReason.unified,
        },
      });
    }

    async function* chunks(
      initial: Awaited<ReturnType<typeof open>>,
    ): AsyncGenerator<SamStreamPart, void> {
      let attempt = initial;
      while (true) {
        const state: SamChunkState = {
          retry: false,
          toolsStarted: false,
          errored: false,
        };
        for await (const chunk of readStreamParts(attempt.result.stream)) {
          if (chunk.type === "text-delta" && chunk.delta) {
            if (!receivedText) onTiming?.("first_text", Date.now());
            receivedText = true;
            onTiming?.("last_text", Date.now());
            visibleText ||= Boolean(chunk.delta.trim());
          }
          if (isSamToolEvent(chunk.type)) state.toolsStarted = true;
          if (shouldSkipFinalToolNoise(attempt.metadata.stage, chunk.type)) {
            continue;
          }
          if (chunk.type === "error") state.errored = true;
          if (chunk.type === "finish") {
            observe(chunk, attempt);
            const reason = chunk.finishReason.unified;
            if (
              canRecoverLengthFinish({
                finishReason: reason,
                aborted: signal.aborted,
                visibleText,
                state,
                recoveryAttempts,
                maxRecoveryAttempts: limits.maxRecoveryAttempts,
                remainingOutput: remainingOutput(),
              })
            ) {
              input.billRecovery(chunk.providerMetadata);
              state.retry = true;
              break;
            }
            if (reason === "length" && !signal.aborted && limits.autoContinue) {
              segmentPauseReason = "output_window";
            }
          }
          if (
            attempt !== initial &&
            (chunk.type === "stream-start" ||
              chunk.type === "response-metadata")
          ) {
            continue;
          }
          yield chunk;
        }
        if (!state.retry) return;
        recoveryAttempts += 1;
        attempt = await open(decisionFor("recover"));
      }
    }

    const initial = await open(decisionFor(stage));
    return {
      ...initial.result,
      stream: createProviderChunkStream(chunks(initial), abort),
    };
  }

  return {
    wrap,
    remainingOutput,
    recoveryAttempts: () => recoveryAttempts,
    segmentPauseReason: () => segmentPauseReason,
    markSegmentPause: (reason: SamSegmentPauseReason) => {
      segmentPauseReason ??= reason;
    },
  };
}
