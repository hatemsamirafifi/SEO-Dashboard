import { describe, expect, it } from "vitest";
import {
  DEFAULT_SAM_EXECUTION_PROFILE,
  parseSamExecutionSettings,
  resolveDefaultExecutionProfile,
  resolveSamSegmentPolicy,
  samStallWatchdogMs,
  samTimeoutConfigForProfile,
} from "@/shared/samExecutionProfile";
import { createSamProgressGuard } from "./samProgressGuard";
import {
  createInMemoryTaskStorage,
  createSamTaskStore,
  toSamTaskPublicSnapshot,
} from "./samTaskLifecycle";
import {
  evaluateAutoContinuation,
  extractContinuationPromptFromBody,
  samScheduledContinuationPayloadSchema,
} from "./samAutoContinuation";
import {
  handleTraceHttpRequest,
  handleTraceWebSocketMessage,
  sendTraceSnapshotOnConnect,
} from "./samTraceBroadcast";
import { createSamTraceBus } from "./samTraceBus";
import { createSamGeneration } from "./samGenerationModel";
import { samGenerationLimits, samGenerationStep } from "./samGenerationPolicy";
import { countToolCalls, samStepToolChoice } from "./samTurnControls";

describe("SAM-3.1 adaptive execution & timeout removal", () => {
  it("defaults to unlimited profile with no fixed totalMs timeout and never passes Infinity", () => {
    expect(DEFAULT_SAM_EXECUTION_PROFILE).toBe("unlimited");
    expect(resolveDefaultExecutionProfile(() => undefined)).toBe("unlimited");
    expect(resolveDefaultExecutionProfile(() => "balanced")).toBe("balanced");

    const unlimited = resolveSamSegmentPolicy("unlimited", () => undefined);
    expect(unlimited.totalTurnMs).toBeUndefined();
    expect(unlimited.maxSegments).toBeNull();
    expect(unlimited.autoContinue).toBe(true);

    const timeout = samTimeoutConfigForProfile(unlimited);
    expect("totalMs" in timeout).toBe(false);
    expect(Number.isFinite(timeout.stepMs)).toBe(true);
    expect(Number.isFinite(timeout.chunkMs)).toBe(true);
    expect(Number.isFinite(samStallWatchdogMs(unlimited, 150_000))).toBe(true);
  });

  it("keeps balanced profile bounded with explicit totalMs", () => {
    const balanced = resolveSamSegmentPolicy("balanced", () => undefined);
    const timeout = samTimeoutConfigForProfile(balanced);
    expect("totalMs" in timeout && timeout.totalMs).toBe(240_000);
    expect(balanced.autoContinue).toBe(false);
    expect(balanced.maxSegments).toBe(1);
  });

  it("allows tasks exceeding 4 minutes, 48 steps, and 24 tool calls across segments", async () => {
    const storage = createInMemoryTaskStorage();
    const store = createSamTaskStore(storage);
    const guard = createSamProgressGuard({ maxSegments: null });
    const settings = parseSamExecutionSettings({
      profile: "unlimited",
      autoContinue: true,
    });

    let task = await store.createTask({
      generationId: "gen_1",
      sessionId: "sess_1",
      organizationId: "org_1",
      projectId: "proj_1",
      researchMode: "connected_project",
      targetWebsite: null,
      executionProfile: "unlimited",
      userObjective: "Exhaustive multi-stage keyword & competitor research",
    });

    // Simulate 3 segments totaling 360s (>4m), 72 steps (>48), 45 tools (>24)
    for (let seg = 0; seg < 3; seg += 1) {
      task = {
        ...task,
        segmentIndex: seg,
        completedToolKeys: Array.from(
          { length: (seg + 1) * 15 },
          (_, i) => `tool_${i}`,
        ),
        progressCounters: {
          ...task.progressCounters,
          totalSteps: (seg + 1) * 24,
          totalToolCalls: (seg + 1) * 15,
          elapsedMs: (seg + 1) * 120_000,
        },
        partialOutputChars: (seg + 1) * 2_000,
        partialOutputTail: `Segment ${seg + 1} findings...`,
      };
      const progress = guard.recordSegment({
        completedToolCount: task.completedToolKeys.length,
        evidenceCount: seg + 1,
        cursorTotal: (seg + 1) * 50,
        visibleOutputChars: task.partialOutputChars,
        stageKey: task.stageKey,
        spendUsd: 0,
        segmentIndex: seg,
      });
      const decision = evaluateAutoContinuation({
        checkpoint: task,
        outcome: {
          status: "completed",
          pauseReason: seg < 2 ? "output_window" : null,
          awaitingApproval: false,
          hasVisibleText: true,
          partialText: task.partialOutputTail,
          inputTokens: 1000,
          outputTokens: 1000,
          steps: 24,
          toolCalls: 15,
          elapsedMs: 120_000,
          spendUsd: 0,
        },
        progressDecision: progress,
        settings,
      });
      if (seg < 2) {
        expect(decision.shouldContinue).toBe(true);
      } else {
        expect(decision.shouldContinue).toBe(false);
        if (!decision.shouldContinue) {
          expect(decision.terminalState).toBe("completed");
        }
      }
    }
    expect(task.progressCounters.elapsedMs).toBe(360_000);
    expect(task.progressCounters.totalSteps).toBe(72);
    expect(task.progressCounters.totalToolCalls).toBe(45);
  });

  it("stops no-progress loops, repeated tool loops, budget exhaustion, and cancelled tasks", async () => {
    const guard = createSamProgressGuard({ maxStagnantSegments: 2 });
    const base = {
      completedToolCount: 3,
      evidenceCount: 1,
      cursorTotal: 50,
      visibleOutputChars: 100,
      stageKey: "researching_keywords",
      spendUsd: 0,
      segmentIndex: 0,
    };
    expect(guard.recordSegment(base).allowed).toBe(true);
    expect(guard.recordSegment({ ...base, segmentIndex: 1 }).allowed).toBe(
      true,
    );
    const stalled = guard.recordSegment({ ...base, segmentIndex: 2 });
    expect(stalled.allowed).toBe(false);
    if (!stalled.allowed) expect(stalled.reason).toBe("no_progress_loop");

    const budgetGuard = createSamProgressGuard({ maxBudgetUsd: 1.0 });
    const over = budgetGuard.recordSegment({ ...base, spendUsd: 1.25 });
    expect(over.allowed).toBe(false);
    if (!over.allowed) expect(over.reason).toBe("budget_exhausted");

    const toolGuard = createSamProgressGuard({ maxRepeatedToolCalls: 3 });
    expect(toolGuard.recordToolSignature("crawl:a").allowed).toBe(true);
    expect(toolGuard.recordToolSignature("crawl:a").allowed).toBe(true);
    expect(toolGuard.recordToolSignature("crawl:a").allowed).toBe(false);

    // Cancellation prevents future continuation
    const storage = createInMemoryTaskStorage();
    const store = createSamTaskStore(storage);
    const task = await store.createTask({
      generationId: "gen_c",
      sessionId: "sess_c",
      organizationId: "org_1",
      projectId: "proj_1",
      researchMode: "connected_project",
      targetWebsite: null,
      executionProfile: "unlimited",
      userObjective: "Long research",
    });
    const cancelled = await store.markCancelled(task.taskId);
    expect(cancelled?.state).toBe("cancelled");
    expect(await store.isTaskCancelled(task.taskId)).toBe(true);

    const cont = evaluateAutoContinuation({
      checkpoint: cancelled!,
      outcome: {
        status: "aborted",
        pauseReason: "output_window",
        awaitingApproval: false,
        hasVisibleText: true,
        partialText: "partial",
        inputTokens: 0,
        outputTokens: 0,
        steps: 1,
        toolCalls: 1,
        elapsedMs: 1000,
        spendUsd: 0,
      },
      progressDecision: {
        allowed: true,
        madeProgress: true,
        stagnantSegments: 0,
      },
      settings: parseSamExecutionSettings({ profile: "unlimited" }),
    });
    expect(cont.shouldContinue).toBe(false);
    if (!cont.shouldContinue) expect(cont.terminalState).toBe("cancelled");

    const pub = toSamTaskPublicSnapshot(cancelled!);
    expect(pub.canResume).toBe(false);
    expect(pub.canCancel).toBe(false);
  });

  it("wires step/tool budget exhaustion into segment pause reasons and validates scheduled continuation payloads", () => {
    const limits = { maxSteps: 2, maxToolCalls: 3 };
    const ctxAtToolCap = {
      stepNumber: 0,
      steps: [{ toolCalls: [{}, {}, {}], toolResults: [] }],
    };
    const hit = Boolean(samStepToolChoice(ctxAtToolCap, limits));
    expect(hit).toBe(true);
    expect(countToolCalls(ctxAtToolCap.steps)).toBe(3);

    const gen = createSamGeneration({
      provider: "ollama_cloud",
      model: "glm-5.3",
      task: "standard",
      limits: samGenerationLimits(() => undefined, { autoContinue: true }),
      trace: () => {},
      billRecovery: () => {},
    });
    expect(gen.segmentPauseReason()).toBeNull();
    gen.markSegmentPause(
      countToolCalls(ctxAtToolCap.steps) >= limits.maxToolCalls
        ? "tool_budget"
        : "step_budget",
    );
    expect(gen.segmentPauseReason()).toBe("tool_budget");

    const stepResult = samGenerationStep(
      ctxAtToolCap,
      limits,
      "standard",
      16_384,
    );
    expect(stepResult.reserved).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
    expect(stepResult.stage).toBe("synthesize");

    const validPayload = samScheduledContinuationPayloadSchema.safeParse({
      taskId: "task_123",
      executionSettings: { profile: "unlimited", autoContinue: true },
      replyLanguage: "en",
      continuationPrompt: "Resume from cursor abc",
    });
    expect(validPayload.success).toBe(true);

    const invalidPayload = samScheduledContinuationPayloadSchema.safeParse({
      taskId: "",
      executionSettings: { profile: "unlimited" },
      replyLanguage: "fr",
      continuationPrompt: "bad",
    });
    expect(invalidPayload.success).toBe(false);

    expect(
      extractContinuationPromptFromBody({
        samContinuationPrompt: "  Continue section 5  ",
      }),
    ).toBe("Continue section 5");
    expect(extractContinuationPromptFromBody({})).toBeNull();
  });

  it("includes task snapshot with segmentIndex >= 1 across HTTP/WS trace reconnect replay", async () => {
    const bus = createSamTraceBus();
    bus.startTurn();
    const storage = createInMemoryTaskStorage();
    const store = createSamTaskStore(storage);
    const created = await store.createTask({
      generationId: "gen_replay",
      sessionId: "standalone_replay",
      organizationId: "org_1",
      projectId: null,
      researchMode: "external_website",
      targetWebsite: "https://example.com",
      executionProfile: "unlimited",
      userObjective: "Multi-segment replay test",
    });
    const checkpointed = await store.transitionState(
      { ...created, segmentIndex: 2 },
      "checkpointed",
      { pauseReason: "output_window" },
    );
    const getSnap = () => toSamTaskPublicSnapshot(checkpointed);

    const httpResp = handleTraceHttpRequest(
      new Request("https://local.test/agents/sam-chat/standalone_replay/trace"),
      bus,
      getSnap,
    );
    expect(httpResp).not.toBeNull();
    const httpBody: { task?: { segmentIndex: number; state: string } } =
      await httpResp!.json();
    expect(httpBody.task?.segmentIndex).toBe(2);
    expect(httpBody.task?.state).toBe("checkpointed");

    const sentConnect: string[] = [];
    sendTraceSnapshotOnConnect(
      { send: (msg: string) => sentConnect.push(msg) } as never,
      bus,
      getSnap,
    );
    expect(sentConnect).toHaveLength(1);
    expect(JSON.parse(sentConnect[0]).task.segmentIndex).toBe(2);

    const sentWs: string[] = [];
    const handled = handleTraceWebSocketMessage(
      { send: (msg: string) => sentWs.push(msg) } as never,
      JSON.stringify({ type: "sam_trace_request" }),
      bus,
      getSnap,
    );
    expect(handled).toBe(true);
    expect(sentWs).toHaveLength(1);
    expect(JSON.parse(sentWs[0]).task.segmentIndex).toBe(2);
  });

  it("does not force continuation on exploratory crawl_website cursors when the segment finished cleanly", async () => {
    const storage = createInMemoryTaskStorage();
    const store = createSamTaskStore(storage);
    const created = await store.createTask({
      generationId: "gen_crawl_cursor",
      sessionId: "standalone_crawl",
      organizationId: "org_1",
      projectId: null,
      researchMode: "external_website",
      targetWebsite: "https://example.com",
      executionProfile: "unlimited",
      userObjective: "Research site",
    });
    const withCrawlCursor = store.updateDatasetCursor(created, {
      datasetKey: "crawl_website",
      totalAvailableRows: 69,
      retrievedRows: 15,
      uniqueRows: 15,
      duplicateRows: 0,
      omittedRows: 54,
      nextCursor: "cursor_crawl_15",
      completed: false,
    });
    const baseOutcome = {
      status: "completed" as const,
      awaitingApproval: false,
      hasVisibleText: true,
      partialText: "Complete report.",
      inputTokens: 1000,
      outputTokens: 500,
      steps: 2,
      toolCalls: 3,
      elapsedMs: 10_000,
      spendUsd: 0,
    };
    const progress = {
      allowed: true as const,
      madeProgress: true,
      stagnantSegments: 0,
    };
    const settings = parseSamExecutionSettings({
      profile: "unlimited",
      autoContinue: true,
    });

    // Clean stop (pauseReason: null) with exploratory crawl cursor -> complete
    const cleanCrawlStop = evaluateAutoContinuation({
      checkpoint: withCrawlCursor,
      outcome: { ...baseOutcome, pauseReason: null },
      progressDecision: progress,
      settings,
    });
    expect(cleanCrawlStop.shouldContinue).toBe(false);
    if (!cleanCrawlStop.shouldContinue) {
      expect(cleanCrawlStop.terminalState).toBe("completed");
    }

    // Real segment pause with crawl cursor -> continue AND preserve cursor
    const pausedCrawl = evaluateAutoContinuation({
      checkpoint: withCrawlCursor,
      outcome: { ...baseOutcome, pauseReason: "tool_budget" },
      progressDecision: progress,
      settings,
    });
    expect(pausedCrawl.shouldContinue).toBe(true);
    if (pausedCrawl.shouldContinue) {
      expect(pausedCrawl.continuationPrompt).toContain("cursor_crawl_15");
    }

    // Explicit process_complete_dataset pending cursor -> continue even with pauseReason: null
    const withDatasetCursor = store.updateDatasetCursor(created, {
      datasetKey: "process_complete_dataset:saved_keywords",
      totalAvailableRows: 200,
      retrievedRows: 50,
      uniqueRows: 50,
      duplicateRows: 0,
      omittedRows: 150,
      nextCursor: "cursor_ds_50",
      completed: false,
    });
    const exhaustiveStop = evaluateAutoContinuation({
      checkpoint: withDatasetCursor,
      outcome: { ...baseOutcome, pauseReason: null },
      progressDecision: progress,
      settings,
    });
    expect(exhaustiveStop.shouldContinue).toBe(true);
    if (exhaustiveStop.shouldContinue) {
      expect(exhaustiveStop.continuationPrompt).toContain("cursor_ds_50");
    }
  });
});
