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
  type SamTask,
} from "./samGenerationPolicy";
import { buildSynthesisPrompt } from "./samContextDigest";
import { optimizeSamPromptContext } from "./samContextOptimizer";
import type { SamGenerationTrace } from "./samTurnTelemetry";

export type { SamGenerationTrace } from "./samTurnTelemetry";

type StreamHook = NonNullable<LanguageModelMiddleware["wrapStream"]>;
type StreamInput = Parameters<StreamHook>[0];
type StreamResult = Awaited<ReturnType<StreamHook>>;
type Part = StreamResult["stream"] extends ReadableStream<infer T> ? T : never;
type Finish = Extract<Part, { type: "finish" }>;

function budgetRejected(error: unknown): boolean {
  if (
    !error ||
    typeof error !== "object" ||
    !("statusCode" in error) ||
    (error.statusCode !== 400 && error.statusCode !== 422)
  )
    return false;
  const detail = [
    "message" in error && typeof error.message === "string"
      ? error.message
      : "",
    "responseBody" in error && typeof error.responseBody === "string"
      ? error.responseBody
      : "",
  ].join(" ");
  return /max[_ -]?(?:completion[_ -]?)?(?:output[_ -]?)?tokens|(?:output|completion).{0,30}(?:token limit|budget)/i.test(
    detail,
  );
}

function providerChunks(
  chunks: AsyncGenerator<Part, void>,
  abort: AbortController,
) {
  let cancelled = false;
  return new ReadableStream<Part>({
    async pull(controller) {
      try {
        const item = await chunks.next();
        if (cancelled) return;
        if (item.done) controller.close();
        else controller.enqueue(item.value);
      } catch (error) {
        if (cancelled) return;
        controller.enqueue({ type: "error", error });
        controller.close();
      }
    },
    async cancel() {
      cancelled = true;
      abort.abort();
      await chunks.return();
    },
  });
}

async function* readParts(
  stream: ReadableStream<Part>,
): AsyncGenerator<Part, void> {
  const reader = stream.getReader();
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) return;
      yield item.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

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
  /** SAM-2F: names of this turn's MCP-backed tools, taken from the actual
   *  runtime tool registration (the markers samChatTools puts on its
   *  MCP-registry adapters). Never the full external MCP registry. Omitted
   *  ⇒ nothing in a request is classified as MCP. */
  mcpToolNames?: ReadonlySet<string>;
  trace: (trace: SamGenerationTrace) => void;
  billRecovery: (metadata: Finish["providerMetadata"]) => void;
}) {
  const { limits, task } = input;
  const { onTiming } = input;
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
      // Deduplicate and compact the context BEFORE estimating tokens and
      // calling the provider, on both the live (gather/analyze) prompt and
      // the synthesis prompt. Identical reference when nothing changed.
      const { prompt, metrics } = optimizeSamPromptContext(
        isFinal ? buildSynthesisPrompt(params.prompt) : params.prompt,
      );
      const tools = isFinal ? undefined : params.tools;
      // UTF-8 bytes divided by 3 is a conservative token estimate for mixed
      // Arabic/English JSON + tool schemas (3 bytes ≈ 1 token worst case).
      // Include tool schemas and a margin for the provider template.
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
        throw new Error(SAM_BUDGET_EXHAUSTED);
      }
      const toolsTotal = options.tools?.length ?? 0;
      const toolsMcp =
        options.tools?.filter(({ name }) => input.mcpToolNames?.has(name))
          .length ?? 0;
      const metadata: SamGenerationTrace["metadata"] = {
        ...decision,
        requested,
        recoveryAttempts,
        contextSizeBefore: metrics.contextSizeBefore,
        contextSizeAfter: metrics.contextSizeAfter,
        deduplicatedContentSize: metrics.deduplicatedContentSize,
        toolsTotal,
        toolsInternal: toolsTotal - toolsMcp,
        toolsMcp,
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
        if (!budgetRejected(error)) throw error;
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

    const decisionFor = (next: SamGenerationStage) =>
      samGenerationDecision({ task, stage: next, glm: capability.glm });
    function observe(
      chunk: Finish,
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
    ): AsyncGenerator<Part, void> {
      let attempt = initial;
      while (true) {
        let retry = false;
        let toolsStarted = false;
        let errored = false;
        for await (const chunk of readParts(attempt.result.stream)) {
          if (chunk.type === "text-delta" && chunk.delta) {
            if (!receivedText) onTiming?.("first_text", Date.now());
            receivedText = true;
            onTiming?.("last_text", Date.now());
            visibleText ||= Boolean(chunk.delta.trim());
          }
          if (
            chunk.type === "tool-input-start" ||
            chunk.type === "tool-call" ||
            chunk.type === "tool-result" ||
            chunk.type === "tool-approval-request"
          ) {
            toolsStarted = true;
            // A recovery step never runs tools, even if a gateway ignores toolChoice.
            if (
              attempt.metadata.stage === "recover" ||
              attempt.metadata.stage === "synthesize"
            )
              continue;
          }
          if (
            (attempt.metadata.stage === "recover" ||
              attempt.metadata.stage === "synthesize") &&
            (chunk.type === "tool-input-delta" ||
              chunk.type === "tool-input-end")
          )
            continue;
          if (chunk.type === "error") errored = true;
          if (chunk.type === "finish") {
            observe(chunk, attempt);
            if (
              chunk.finishReason.unified === "length" &&
              !visibleText &&
              !toolsStarted &&
              !errored &&
              !signal.aborted &&
              recoveryAttempts < limits.maxRecoveryAttempts &&
              remainingOutput() >= 256
            ) {
              input.billRecovery(chunk.providerMetadata);
              retry = true;
              break;
            }
          }
          // Think withholds reasoning from the UI. Preserve signed parts for providers that need them.
          if (
            attempt !== initial &&
            (chunk.type === "stream-start" ||
              chunk.type === "response-metadata")
          )
            continue;
          yield chunk;
        }
        if (!retry) return;
        recoveryAttempts += 1;
        attempt = await open(decisionFor("recover"));
      }
    }

    const initial = await open(decisionFor(stage));
    return {
      ...initial.result,
      stream: providerChunks(chunks(initial), abort),
    };
  }

  return { wrap, remainingOutput, recoveryAttempts: () => recoveryAttempts };
}
