// Turn-level performance telemetry aggregation for SAM (Phase SAM-2).
//
// Summarizes ONLY actually observed generation and tool-trace measurements for
// the turn's `generation_terminal` event. Never invents provider token counts
// when the upstream provider did not report usage, and never stores user
// prompt text or secret material.

import type { SamToolTraceEvent } from "@/shared/samToolTraceTypes";
import type { SamGenerationLifecycleSnapshot } from "./samGenerationLifecycle";
import type { SamGenerationStage, SamTask } from "./samGenerationPolicy";

export type SamGenerationTrace = {
  event: "generation_request" | "generation_finish";
  metadata: {
    task: SamTask;
    stage: SamGenerationStage;
    effort?: string;
    target: number;
    requested: number;
    inputTokens?: number;
    outputTokens?: number;
    reasoningTokens?: number;
    finishReason?: string;
    recoveryAttempts: number;
    durationMs?: number;
    /** UTF-8 prompt bytes measured locally. */
    contextSizeBefore?: number;
    contextSizeAfter?: number;
    deduplicatedContentSize?: number;
    /** Schemas on the actual provider request, after SDK tool filtering. */
    toolsTotal?: number;
    toolsInternal?: number;
    toolsMcp?: number;
    toolsExternalMcp?: number;
  };
};

function numericField(
  meta: Record<string, unknown> | undefined,
  key: string,
): number | undefined {
  if (!meta) return undefined;
  const value = meta[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function stringField(
  meta: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  if (!meta) return undefined;
  const value = meta[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function sumObserved(values: Array<number | undefined>): number | undefined {
  let sum = 0;
  let seen = false;
  for (const value of values) {
    if (value !== undefined) {
      sum += value;
      seen = true;
    }
  }
  return seen ? sum : undefined;
}

function resolvePrimaryEffort(
  events: readonly SamToolTraceEvent[],
): string | undefined {
  // Prefer non-final generation_request effort (gather/analyze) so the turn
  // attribute reflects the reasoning level used for analysis rather than the
  // lightweight synthesis close-out step.
  let fallback: string | undefined;
  for (const event of events) {
    if (
      event.event !== "generation_request" &&
      event.event !== "generation_finish"
    )
      continue;
    const effort = stringField(event.metadata, "effort");
    if (!effort) continue;
    const stage = stringField(event.metadata, "stage");
    if (stage === "gather" || stage === "analyze") return effort;
    fallback ??= effort;
  }
  return fallback;
}

export function buildSamTerminalTelemetry(input: {
  taskType: SamTask;
  model: string | null;
  provider: string;
  totalElapsedMs: number;
  modelSteps: number;
  toolCalls: number;
  recoveryAttempts: number;
  completionStatus: string;
  events: readonly SamToolTraceEvent[];
  generationId?: string;
  lifecycle?: SamGenerationLifecycleSnapshot;
}): Record<string, unknown> {
  const finishes = input.events.filter(
    (event) =>
      event.event === "generation_finish" &&
      stringField(event.metadata, "finishReason") !== "budget-rejected",
  );
  const completedTools = input.events.filter(
    (event) => event.event === "tool_completed",
  );
  const cacheHits = input.events.filter(
    (event) => event.event === "cache_hit",
  ).length;
  const cacheMisses = input.events.filter(
    (event) => event.event === "cache_miss",
  ).length;

  const inputTokens = sumObserved(
    finishes.map((event) => numericField(event.metadata, "inputTokens")),
  );
  const outputTokens = sumObserved(
    finishes.map((event) => numericField(event.metadata, "outputTokens")),
  );
  const modelExecutionMs =
    sumObserved(
      finishes.map((event) => numericField(event.metadata, "durationMs")),
    ) ?? 0;
  const toolExecutionMs =
    sumObserved(completedTools.map((event) => event.durationMs)) ?? 0;

  const contextSizeBefore = sumObserved(
    finishes.map((event) => numericField(event.metadata, "contextSizeBefore")),
  );
  const contextSizeAfter = sumObserved(
    finishes.map((event) => numericField(event.metadata, "contextSizeAfter")),
  );
  const deduplicatedContentSize = sumObserved(
    finishes.map((event) =>
      numericField(event.metadata, "deduplicatedContentSize"),
    ),
  );

  const telemetry: Record<string, unknown> = {
    // Keep existing keys consumed by current trace/stream tests & UI.
    status: input.completionStatus,
    modelSteps: input.modelSteps,
    toolCalls: input.toolCalls,
    recoveryAttempts: input.recoveryAttempts,
    // Phase SAM-2 performance & observability fields (snake_case contract).
    task_type: input.taskType,
    reasoning_effort: resolvePrimaryEffort(input.events) ?? null,
    model: input.model,
    provider: input.provider,
    input_tokens: inputTokens ?? null,
    output_tokens: outputTokens ?? null,
    model_steps: input.modelSteps,
    tool_calls: input.toolCalls,
    tool_execution_ms: toolExecutionMs,
    model_execution_ms: modelExecutionMs,
    total_elapsed_ms: Math.max(0, input.totalElapsedMs),
    context_size_before: contextSizeBefore ?? null,
    context_size_after: contextSizeAfter ?? null,
    deduplicated_content_size: deduplicatedContentSize ?? null,
    cache_hits: cacheHits,
    cache_misses: cacheMisses,
    recovery_attempts: input.recoveryAttempts,
    completion_status: input.completionStatus,
  };
  if (input.generationId !== undefined || input.lifecycle !== undefined) {
    telemetry.generation_id = input.generationId ?? null;
    telemetry.lifecycle = input.lifecycle ?? null;
    telemetry.terminal_emitted_at =
      input.lifecycle?.timestamps.terminalEventEmittedAt ?? null;
  }
  return telemetry;
}
