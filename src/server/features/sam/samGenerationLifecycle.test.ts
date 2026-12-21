import { describe, expect, it } from "vitest";
import {
  createSamGenerationLifecycle,
  verifyAssistantPersistence,
} from "./samGenerationLifecycle";
import { createSamToolLoader, SamToolLoadError } from "./samToolLoader";
import { buildSamTerminalTelemetry } from "./samTurnTelemetry";

function clock(start = 1000) {
  let current = start;
  return {
    now: () => current,
    set(value: number) {
      current = value;
    },
  };
}

describe("SAM generation lifecycle", () => {
  it("records all 15 milestones and separates phase latencies", () => {
    const time = clock(1000);
    const life = createSamGenerationLifecycle("gen_normal", time.now);

    // 1. request accepted at construction (1000)
    time.set(1120);
    life.markProjectContextReady(); // 2
    time.set(1200);
    life.markToolRegistryReady({
      durationMs: 45,
      attempts: 2,
      fromCache: false,
    }); // 3
    time.set(1250);
    const index = life.startToolInvocation("research_keywords"); // 4
    expect(index).toBe(0);
    time.set(1550);
    life.completeToolInvocation(0, "ok"); // 5
    time.set(1600);
    life.recordModelTiming("model_dispatch"); // 6
    time.set(1780);
    life.recordModelTiming("provider_response"); // 7
    time.set(1920);
    life.recordModelTiming("first_text"); // 8
    time.set(2000);
    life.recordModelTiming("synthesis_start"); // 9
    time.set(2400);
    life.recordModelTiming("last_text"); // 10
    time.set(2600);
    life.markBackendGenerationCompleted(); // 11

    const message = { id: "msg_1", parts: [{ type: "text" }] };
    const persistenceStatus = verifyAssistantPersistence({
      status: "completed",
      message,
      persistedMessages: [
        { id: "msg_1", role: "assistant", parts: [{ type: "text" }] },
      ],
    }); // 12
    expect(persistenceStatus).toBe("persisted");
    time.set(2680);
    life.markPersistenceCompleted(persistenceStatus); // 13
    time.set(2700);
    const finalized = life.finalize("completed"); // 14
    expect(finalized.accepted).toBe(true);
    expect(finalized.terminalState).toBe("completed"); // 15

    const snapshot = finalized.snapshot;
    expect(snapshot.generationId).toBe("gen_normal");
    expect(snapshot.timestamps).toEqual({
      requestAcceptedAt: 1000,
      projectContextReadyAt: 1120,
      toolRegistryReadyAt: 1200,
      firstModelDispatchAt: 1600,
      firstProviderResponseAt: 1780,
      firstTextTokenAt: 1920,
      synthesisStartedAt: 2000,
      lastTextDeltaAt: 2400,
      backendGenerationCompletedAt: 2600,
      persistenceCompletedAt: 2680,
      terminalEventEmittedAt: 2700,
    });
    expect(snapshot.toolInvocations).toEqual([
      {
        toolName: "research_keywords",
        startedAt: 1250,
        completedAt: 1550,
        durationMs: 300,
        status: "ok",
      },
    ]);
    expect(snapshot.toolLoad).toEqual({
      durationMs: 45,
      attempts: 2,
      fromCache: false,
    });
    expect(snapshot.persistenceStatus).toBe("persisted");
    expect(snapshot.terminalState).toBe("completed");
    expect(snapshot.latencies).toEqual({
      contextInitMs: 120,
      toolLoadMs: 80,
      ttftMs: 320,
      providerFirstResponseMs: 180,
      toolExecutionMs: 300,
      modelExecutionMs: 1000,
      persistenceMs: 80,
      totalBackendMs: 1700,
    });
  });

  it("verifies assistant persistence for completed, aborted, and empty turns", () => {
    expect(
      verifyAssistantPersistence({
        status: "error",
        message: { id: "m1", parts: [{ type: "text" }] },
        persistedMessages: [],
      }),
    ).toBe("skipped");
    expect(
      verifyAssistantPersistence({
        status: "aborted",
        message: { id: "m1", parts: [{ type: "text" }] },
        persistedMessages: [{ id: "m1", role: "assistant", parts: [{}] }],
      }),
    ).toBe("persisted");
    expect(
      verifyAssistantPersistence({
        status: "completed",
        message: { id: "m1", parts: [{ type: "step-start" }] },
        persistedMessages: [],
      }),
    ).toBe("skipped");
    expect(
      verifyAssistantPersistence({
        status: "completed",
        message: { id: "m1", parts: [{ type: "step-start" }] },
        persistedMessages: [{ id: "m1", role: "assistant", parts: [{}] }],
      }),
    ).toBe("persisted");
    expect(
      verifyAssistantPersistence({
        status: "completed",
        message: { id: "m1", parts: [{ type: "text" }] },
        persistedMessages: [
          { id: "m1", role: "assistant", parts: [{ type: "text" }] },
        ],
      }),
    ).toBe("persisted");
    expect(
      verifyAssistantPersistence({
        status: "completed",
        message: { id: "m1", parts: [{ type: "text" }] },
        persistedMessages: [{ id: "m1", role: "user", parts: [{}] }],
      }),
    ).toBe("failed");
    expect(
      verifyAssistantPersistence({
        status: "completed",
        message: { id: "m1", parts: [{ type: "text" }] },
        persistedMessages: [{ id: "m1", role: "assistant", parts: [] }],
      }),
    ).toBe("failed");
    expect(
      verifyAssistantPersistence({
        status: "completed",
        message: { id: "m1", parts: [{ type: "text" }] },
        persistedMessages: [],
      }),
    ).toBe("failed");
  });

  it("is idempotent on finalize and forces failed when persistence failed", () => {
    const life = createSamGenerationLifecycle("gen_finalize", () => 500);
    life.markPersistenceCompleted("failed", 520);
    const first = life.finalize("completed", 540);
    expect(first.accepted).toBe(true);
    expect(first.terminalState).toBe("failed");

    const second = life.finalize("aborted", 600);
    expect(second.accepted).toBe(false);
    expect(second.terminalState).toBe("failed");
    expect(second.snapshot.timestamps.terminalEventEmittedAt).toBe(540);
    expect(second.snapshot.persistenceStatus).toBe("failed");

    const aborted = createSamGenerationLifecycle("gen_aborted", () => 700);
    aborted.markPersistenceCompleted("skipped", 710);
    expect(aborted.finalize("aborted", 720).terminalState).toBe("aborted");
    expect(aborted.finalize("completed", 730).accepted).toBe(false);
  });

  it("bounds and sanitizes tool invocations and keeps timing anchors stable", () => {
    const life = createSamGenerationLifecycle("gen_bounds", () => 100);
    let lastIndex = -1;
    for (let i = 0; i < 60; i += 1) {
      lastIndex = life.startToolInvocation(` tool_\n${i} `, 100 + i);
      life.completeToolInvocation(lastIndex, "ok", 110 + i);
    }
    const snapshot = life.snapshot();
    expect(snapshot.toolInvocations).toHaveLength(50);
    expect(snapshot.toolInvocations[0]?.toolName).not.toMatch(/[\r\n]/);
    expect(snapshot.toolInvocations.at(-1)?.status).toBe("ok");
    expect(lastIndex).toBe(49);

    life.completeToolInvocation(0, "error", 999);
    expect(life.snapshot().toolInvocations[0]?.status).toBe("ok");

    life.recordModelTiming("model_dispatch", 200);
    life.recordModelTiming("model_dispatch", 300);
    life.recordModelTiming("first_text", 350);
    life.recordModelTiming("first_text", 360);
    life.recordModelTiming("last_text", 400);
    life.recordModelTiming("last_text", 450);
    const timings = life.snapshot().timestamps;
    expect(timings.firstModelDispatchAt).toBe(200);
    expect(timings.firstTextTokenAt).toBe(350);
    expect(timings.lastTextDeltaAt).toBe(450);
  });

  it("cancels during tool loading with SamToolLoadError ABORTED and an aborted or failed lifecycle", async () => {
    const lifecycle = createSamGenerationLifecycle(
      "gen_load_abort",
      () => 1000,
    );
    lifecycle.markProjectContextReady(1020);
    const loader = createSamToolLoader();
    const controller = new AbortController();
    const load = loader.load({
      signal: controller.signal,
      importModule: () => new Promise(() => {}),
    });
    controller.abort();
    let caught: unknown;
    try {
      await load;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SamToolLoadError);
    expect((caught as SamToolLoadError).errorClass).toBe("TOOL_LOAD_ABORTED");

    const finalized = lifecycle.finalize("aborted", 1100);
    expect(finalized.accepted).toBe(true);
    expect(finalized.terminalState).toBe("aborted");
    expect(finalized.snapshot.toolLoad).toBeNull();

    const failed = createSamGenerationLifecycle("gen_load_failed", () => 1000);
    failed.markPersistenceCompleted("failed", 1050);
    expect(failed.finalize("aborted", 1100).terminalState).toBe("failed");
  });

  it("cancels during tool execution and records the errored invocation", () => {
    const time = clock(2000);
    const life = createSamGenerationLifecycle("gen_tool_cancel", time.now);
    time.set(2050);
    life.markProjectContextReady();
    time.set(2100);
    life.markToolRegistryReady({
      durationMs: 10,
      attempts: 1,
      fromCache: true,
    });
    time.set(2150);
    const index = life.startToolInvocation("research_keywords");
    time.set(2450);
    life.completeToolInvocation(index, "error");
    time.set(2500);
    const finalized = life.finalize("aborted");

    expect(finalized.accepted).toBe(true);
    expect(finalized.terminalState).toBe("aborted");
    expect(finalized.snapshot.toolInvocations[0]).toEqual({
      toolName: "research_keywords",
      startedAt: 2150,
      completedAt: 2450,
      durationMs: 300,
      status: "error",
    });
    expect(finalized.snapshot.latencies.toolExecutionMs).toBe(300);
  });

  it("cancels during synthesis after text and synthesis milestones were recorded", () => {
    const time = clock(3000);
    const life = createSamGenerationLifecycle("gen_synthesis_cancel", time.now);
    time.set(3010);
    life.recordModelTiming("model_dispatch");
    time.set(3110);
    life.recordModelTiming("provider_response");
    time.set(3210);
    life.recordModelTiming("first_text");
    time.set(3310);
    life.recordModelTiming("synthesis_start");
    time.set(3610);
    life.recordModelTiming("last_text");
    time.set(3700);
    const finalized = life.finalize("aborted");

    expect(finalized.terminalState).toBe("aborted");
    const snapshot = finalized.snapshot;
    expect(snapshot.timestamps.synthesisStartedAt).toBe(3310);
    expect(snapshot.timestamps.firstTextTokenAt).toBe(3210);
    expect(snapshot.timestamps.lastTextDeltaAt).toBe(3610);
    expect(snapshot.latencies.ttftMs).toBe(200);
    expect(snapshot.latencies.providerFirstResponseMs).toBe(100);
    expect(snapshot.latencies.modelExecutionMs).toBe(600);
    expect(snapshot.latencies.totalBackendMs).toBe(700);
  });

  it("adds generation lifecycle fields to terminal telemetry only when provided", () => {
    const life = createSamGenerationLifecycle("gen_telemetry", () => 1000);
    life.markBackendGenerationCompleted(1500);
    life.markPersistenceCompleted("persisted", 1520);
    const finalized = life.finalize("completed", 1540);
    const base = {
      taskType: "focused" as const,
      model: "glm-5.3",
      provider: "ollama_cloud",
      totalElapsedMs: 1540,
      modelSteps: 1,
      toolCalls: 0,
      recoveryAttempts: 0,
      completionStatus: "completed",
      events: [],
    };
    const omitted = buildSamTerminalTelemetry(base);
    expect("generation_id" in omitted).toBe(false);
    expect("lifecycle" in omitted).toBe(false);
    expect("terminal_emitted_at" in omitted).toBe(false);

    const telemetry = buildSamTerminalTelemetry({
      ...base,
      generationId: "gen_telemetry",
      lifecycle: finalized.snapshot,
    });
    expect(telemetry.generation_id).toBe("gen_telemetry");
    expect(telemetry.lifecycle).toEqual(finalized.snapshot);
    expect(telemetry.terminal_emitted_at).toBe(1540);
  });
});
