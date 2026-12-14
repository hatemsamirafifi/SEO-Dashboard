import { describe, expect, it } from "vitest";
import type { SamToolTraceEvent } from "@/shared/samToolTraceTypes";
import { buildSamTerminalTelemetry } from "./samTurnTelemetry";

function traceEvent(
  partial: Omit<SamToolTraceEvent, "id" | "turnId" | "timestamp" | "sequence">,
): SamToolTraceEvent {
  return {
    id: "e1",
    turnId: "t1",
    timestamp: 1000,
    sequence: 1,
    ...partial,
  };
}

describe("buildSamTerminalTelemetry", () => {
  it("aggregates exact observed token, timing, context-optimization, and cache metrics", () => {
    const events: SamToolTraceEvent[] = [
      traceEvent({
        event: "generation_request",
        metadata: {
          task: "focused",
          stage: "gather",
          effort: "medium",
          target: 8192,
          requested: 8192,
        },
      }),
      traceEvent({
        event: "cache_hit",
        toolName: "get_kgr_cached_intelligence",
        cacheHit: true,
      }),
      traceEvent({
        event: "cache_miss",
        toolName: "list_saved_keywords",
        cacheHit: false,
      }),
      traceEvent({
        event: "tool_completed",
        toolName: "get_kgr_cached_intelligence",
        durationMs: 120,
      }),
      traceEvent({
        event: "tool_completed",
        toolName: "list_saved_keywords",
        durationMs: 380,
      }),
      traceEvent({
        event: "generation_finish",
        metadata: {
          task: "focused",
          stage: "gather",
          effort: "medium",
          inputTokens: 4200,
          outputTokens: 110,
          durationMs: 1800,
          contextSizeBefore: 16000,
          contextSizeAfter: 16000,
          deduplicatedContentSize: 0,
          finishReason: "tool-calls",
        },
      }),
      traceEvent({
        event: "generation_finish",
        metadata: {
          task: "focused",
          stage: "synthesize",
          effort: "low",
          inputTokens: 14500,
          outputTokens: 640,
          durationMs: 2900,
          contextSizeBefore: 48000,
          contextSizeAfter: 36000,
          deduplicatedContentSize: 12000,
          finishReason: "stop",
        },
      }),
    ];

    const telemetry = buildSamTerminalTelemetry({
      taskType: "focused",
      model: "glm-5.3",
      provider: "ollama_cloud",
      totalElapsedMs: 5300,
      modelSteps: 2,
      toolCalls: 2,
      recoveryAttempts: 0,
      completionStatus: "completed",
      events,
    });

    expect(telemetry).toEqual({
      status: "completed",
      modelSteps: 2,
      toolCalls: 2,
      recoveryAttempts: 0,
      task_type: "focused",
      reasoning_effort: "medium",
      model: "glm-5.3",
      provider: "ollama_cloud",
      input_tokens: 18700,
      output_tokens: 750,
      model_steps: 2,
      tool_calls: 2,
      tool_execution_ms: 500,
      model_execution_ms: 4700,
      total_elapsed_ms: 5300,
      context_size_before: 64000,
      context_size_after: 52000,
      deduplicated_content_size: 12000,
      cache_hits: 1,
      cache_misses: 1,
      recovery_attempts: 0,
      completion_status: "completed",
    });
  });

  it("marks token counts as null when the upstream provider did not expose usage", () => {
    const telemetry = buildSamTerminalTelemetry({
      taskType: "lookup",
      model: "glm-5.3",
      provider: "ollama_cloud",
      totalElapsedMs: 1000,
      modelSteps: 1,
      toolCalls: 0,
      recoveryAttempts: 0,
      completionStatus: "completed",
      events: [
        traceEvent({
          event: "generation_finish",
          metadata: {
            stage: "gather",
            effort: "low",
            durationMs: 900,
            finishReason: "stop",
          },
        }),
      ],
    });
    expect(telemetry.input_tokens).toBeNull();
    expect(telemetry.output_tokens).toBeNull();
    expect(telemetry.reasoning_effort).toBe("low");
  });
});
