import { stepCountIs, streamText, tool } from "ai";
import { MockLanguageModelV3, simulateReadableStream } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  createSamGeneration,
  type SamGenerationTrace,
} from "./samGenerationModel";
import {
  SAM_BUDGET_EXHAUSTED,
  SAM_GENERATION_TIMEOUT,
  samGenerationLimits,
} from "./samGenerationPolicy";
import { requireSamCompletion } from "./samStreamCompletion";
import { samStreamErrorGuard } from "./samStreamErrorGuard";
import { buildSamTerminalTelemetry } from "./samTurnTelemetry";
import { executeAdaptedTool } from "./samGuardedToolExecute";
import { createToolExecutionTracker } from "./samToolExecution";
import { createToolRecoveryState } from "./samToolRecovery";

type ScriptedPart =
  Awaited<
    ReturnType<MockLanguageModelV3["doStream"]>
  >["stream"] extends ReadableStream<infer Part>
    ? Part
    : never;

function finishPart(
  reason: "stop" | "length" | "tool-calls",
  withUsage = true,
  outputTotal = 40,
): ScriptedPart {
  return {
    type: "finish",
    finishReason: { unified: reason, raw: reason },
    usage: withUsage
      ? {
          inputTokens: {
            total: 120,
            noCache: 120,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: outputTotal, text: outputTotal, reasoning: 0 },
          raw: undefined,
        }
      : {
          inputTokens: {
            total: undefined,
            noCache: undefined,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: {
            total: undefined,
            text: undefined,
            reasoning: undefined,
          },
          raw: undefined,
        },
  };
}

function createProviderMatrixContext(
  overrides: { maxTurnOutput?: number } = {},
) {
  const traces: SamGenerationTrace[] = [];
  const generation = createSamGeneration({
    provider: "ollama_cloud",
    model: "glm-5.3",
    task: "focused",
    limits: {
      ...samGenerationLimits(() => undefined),
      ...overrides,
    },
    trace: (event) => traces.push(event),
    billRecovery: vi.fn(),
  });
  return { generation, traces };
}

async function collectGuardedStream(
  result: Parameters<typeof samStreamErrorGuard>[1],
  provider = "ollama_cloud",
  model = "glm-5.3",
) {
  const guarded = samStreamErrorGuard({ provider, model }, result);
  const chunks: unknown[] = [];
  for await (const chunk of requireSamCompletion(
    guarded.toUIMessageStream({ sendReasoning: false }),
    false,
  )) {
    chunks.push(chunk);
  }
  return chunks;
}

describe("SAM provider failure and recovery matrix", () => {
  it.each([
    {
      label: "HTTP 429",
      error: Object.assign(new Error("Too many requests"), { statusCode: 429 }),
      expectedPattern: /rate.?limit|wait/i,
    },
    {
      label: "HTTP 500",
      error: Object.assign(new Error("Internal server error"), {
        statusCode: 500,
      }),
      expectedPattern: /unavailable|try again/i,
    },
    {
      label: "HTTP 503",
      error: Object.assign(new Error("Service unavailable"), {
        statusCode: 503,
      }),
      expectedPattern: /unavailable|try again/i,
    },
    {
      label: "connection timeout",
      error: new DOMException("Connection timed out", "TimeoutError"),
      expectedPattern: new RegExp(SAM_GENERATION_TIMEOUT, "i"),
    },
  ])(
    "handles $label fail-closed with one attempt and no silent model switch",
    async ({ error, expectedPattern }) => {
      const { generation, traces } = createProviderMatrixContext();
      const observedModels: string[] = [];
      const model = new MockLanguageModelV3({
        doStream: async () => {
          observedModels.push("ollama_cloud:glm-5.3");
          throw error;
        },
      });

      const result = streamText({
        model: generation.wrap(model, "gather"),
        maxRetries: 0,
        prompt: "Compare cached keyword metrics",
      });
      const chunks = await collectGuardedStream(result);

      expect(model.doStreamCalls).toHaveLength(1);
      expect(observedModels).toEqual(["ollama_cloud:glm-5.3"]);
      expect(generation.recoveryAttempts()).toBe(0);
      expect(traces).toHaveLength(1);
      expect(traces[0]?.event).toBe("generation_request");
      const last = chunks.at(-1) as { type?: string; errorText?: string };
      expect(last?.type).toBe("error");
      expect(last?.errorText ?? "").toMatch(expectedPattern);
    },
  );

  it("preserves partial text and tool evidence on interrupted streaming without duplicate requests", async () => {
    const { generation } = createProviderMatrixContext();
    let step = 0;
    const paidSeoCall = vi.fn(
      async (): Promise<CallToolResult> => ({
        content: [{ type: "text", text: "cached ok" }],
        structuredContent: { rows: [{ keyword: "padel", kd: 12 }] },
      }),
    );
    const tracker = createToolExecutionTracker({
      sessionId: "s1",
      projectId: "p1",
    });
    const recovery = createToolRecoveryState("s1", "p1");

    const model = new MockLanguageModelV3({
      doStream: async () => {
        step += 1;
        if (step === 1) {
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: "tool-call",
                  toolCallId: "t1",
                  toolName: "get_kgr_cached_intelligence",
                  input: "{}",
                },
                finishPart("tool-calls"),
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start", id: "r1" },
              {
                type: "text-delta",
                id: "r1",
                delta: "Measured KGR evidence: ",
              },
              { type: "error", error: new Error("socket hang up") },
              finishPart("length"),
            ],
          }),
        };
      },
    });

    const result = streamText({
      model: generation.wrap(model, "gather"),
      maxRetries: 0,
      stopWhen: stepCountIs(5),
      prompt: "Analyze cached KGR",
      tools: {
        get_kgr_cached_intelligence: tool({
          inputSchema: z.object({}),
          execute: (args) =>
            executeAdaptedTool({
              toolName: "get_kgr_cached_intelligence",
              fullArgs: args,
              ctx: {
                projectId: "p1",
                sessionId: "s1",
                tracker,
                recovery,
                sleep: () => Promise.resolve(),
              },
              run: paidSeoCall,
              cacheable: true,
            }),
        }),
      },
    });

    const chunks = await collectGuardedStream(result);
    expect(paidSeoCall).toHaveBeenCalledTimes(1);
    expect(model.doStreamCalls).toHaveLength(2);
    expect(chunks).toContainEqual(
      expect.objectContaining({
        type: "tool-output-available",
        toolCallId: "t1",
      }),
    );
    expect(chunks).toContainEqual(
      expect.objectContaining({
        type: "text-delta",
        delta: "Measured KGR evidence: ",
      }),
    );
    expect(chunks.at(-1)).toMatchObject({ type: "error" });
  });

  it("bounds output-budget exhaustion recovery and rejects further overspend without fabricating metrics", async () => {
    const { generation, traces } = createProviderMatrixContext({
      maxTurnOutput: 12_500,
    });
    let callIndex = 0;
    const model = new MockLanguageModelV3({
      doStream: async () => {
        callIndex += 1;
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "reasoning-start", id: "r" },
              { type: "reasoning-delta", id: "r", delta: "hidden" },
              { type: "reasoning-end", id: "r" },
              finishPart("length", true, callIndex === 1 ? 8000 : 4400),
            ],
          }),
        };
      },
    });

    const result = streamText({
      model: generation.wrap(model, "gather"),
      maxRetries: 0,
      prompt: "Summarize saved keywords",
    });
    const chunks = await collectGuardedStream(result);

    // 1 initial gather + 1 bounded recovery = 2 total provider calls, never infinite.
    expect(model.doStreamCalls).toHaveLength(2);
    expect(generation.recoveryAttempts()).toBe(1);
    expect(chunks.at(-1)).toMatchObject({ type: "error" });
    expect(traces.filter((t) => t.event === "generation_request")).toHaveLength(
      2,
    );
    expect(
      traces.some(
        (t) =>
          t.event === "generation_request" &&
          t.metadata.stage === "recover" &&
          t.metadata.recoveryAttempts === 1,
      ),
    ).toBe(true);

    // Remaining output is below synthesis minimum -> budget exhausted error without extra provider call.
    const exhaustedResult = streamText({
      model: generation.wrap(model, "gather"),
      maxRetries: 0,
      prompt: "Exceed turn budget",
    });
    const exhaustedChunks = await collectGuardedStream(exhaustedResult);
    expect(model.doStreamCalls).toHaveLength(2);
    expect(exhaustedChunks.at(-1)).toEqual({
      type: "error",
      errorText: SAM_BUDGET_EXHAUSTED,
    });
  });

  it("handles malformed tool responses and temporary tool unavailability without repeating successful tools", async () => {
    const tracker = createToolExecutionTracker({
      sessionId: "s2",
      projectId: "p2",
    });
    const recovery = createToolRecoveryState("s2", "p2");

    const okSeoCall = vi.fn(
      async (): Promise<CallToolResult> => ({
        content: [{ type: "text", text: "saved keywords ok" }],
        structuredContent: { rows: [{ id: "k1" }] },
      }),
    );

    let flakyCalls = 0;
    const flakyPaidCall = vi.fn(async (): Promise<CallToolResult> => {
      flakyCalls += 1;
      throw Object.assign(new Error("Service temporarily unavailable"), {
        statusCode: 503,
      });
    });

    const malformedCall = vi.fn(async (): Promise<CallToolResult> => {
      throw new Error("Invalid tool output: expected object");
    });

    // Successful tool called twice with identical args only runs upstream once.
    const first = await executeAdaptedTool({
      toolName: "list_saved_keywords",
      fullArgs: { page: 1 },
      ctx: {
        projectId: "p2",
        sessionId: "s2",
        tracker,
        recovery,
        sleep: () => Promise.resolve(),
      },
      run: okSeoCall,
      cacheable: true,
    });
    const second = await executeAdaptedTool({
      toolName: "list_saved_keywords",
      fullArgs: { page: 1 },
      ctx: {
        projectId: "p2",
        sessionId: "s2",
        tracker,
        recovery,
        sleep: () => Promise.resolve(),
      },
      run: okSeoCall,
      cacheable: true,
    });
    expect(first).toEqual(second);
    expect(okSeoCall).toHaveBeenCalledTimes(1);

    // Temporarily unavailable tool gets 1 bounded automatic retry (2 executions), then blocks third attempt.
    const unavailableOutcome = await executeAdaptedTool({
      toolName: "get_serp_results",
      fullArgs: { q: "padel" },
      ctx: {
        projectId: "p2",
        sessionId: "s2",
        tracker,
        recovery,
        sleep: () => Promise.resolve(),
      },
      run: flakyPaidCall,
      cacheable: true,
    });
    expect(flakyCalls).toBe(2);
    expect(unavailableOutcome).toMatchObject({
      error: expect.stringContaining("get_serp_results"),
    });

    const blockedThird = await executeAdaptedTool({
      toolName: "get_serp_results",
      fullArgs: { q: "tennis" },
      ctx: {
        projectId: "p2",
        sessionId: "s2",
        tracker,
        recovery,
        sleep: () => Promise.resolve(),
      },
      run: flakyPaidCall,
      cacheable: true,
    });
    expect(flakyCalls).toBe(2);
    expect(blockedThird).toMatchObject({ recoveryBlocked: true });

    // Malformed tool failure surfaces curated error without infinite retries.
    const malformedOutcome = await executeAdaptedTool({
      toolName: "get_keyword_metrics",
      fullArgs: { keywords: ["x"] },
      ctx: {
        projectId: "p2",
        sessionId: "s2",
        tracker,
        recovery,
        sleep: () => Promise.resolve(),
      },
      run: malformedCall,
      cacheable: true,
    });
    expect(malformedOutcome).toMatchObject({
      error: expect.stringContaining("get_keyword_metrics"),
    });
  });

  it("keeps token telemetry null when provider omits usage metrics and respects cancellation", async () => {
    const { generation, traces } = createProviderMatrixContext();
    const controller = new AbortController();
    const model = new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "a1" },
            { type: "text-delta", id: "a1", delta: "Exact observed answer." },
            { type: "text-end", id: "a1" },
            finishPart("stop", false),
          ],
        }),
      }),
    });

    const result = streamText({
      model: generation.wrap(model, "gather"),
      maxRetries: 0,
      abortSignal: controller.signal,
      prompt: "Report metrics",
    });
    const chunks = await collectGuardedStream(result);
    expect(chunks.at(-1)).toMatchObject({ type: "finish" });

    const finishTrace = traces.find((t) => t.event === "generation_finish");
    expect(finishTrace?.metadata.inputTokens).toBeUndefined();
    expect(finishTrace?.metadata.outputTokens).toBeUndefined();

    const terminal = buildSamTerminalTelemetry({
      taskType: "focused",
      model: "glm-5.3",
      provider: "ollama_cloud",
      totalElapsedMs: 250,
      modelSteps: 1,
      toolCalls: 0,
      recoveryAttempts: 0,
      completionStatus: "completed",
      events: [
        {
          id: "1",
          turnId: "t_no_usage",
          timestamp: 1000,
          sequence: 1,
          event: "generation_finish",
          metadata: finishTrace?.metadata,
        },
      ],
    });
    expect(terminal.input_tokens).toBeNull();
    expect(terminal.output_tokens).toBeNull();

    // Cancelled request never dispatches to the provider.
    controller.abort();
    const cancelled = streamText({
      model: generation.wrap(model, "gather"),
      maxRetries: 0,
      abortSignal: controller.signal,
      prompt: "Should not run",
    });
    const cancelledChunks = await collectGuardedStream(cancelled);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(cancelledChunks.at(-1)).toMatchObject({ type: "error" });
  });
});
