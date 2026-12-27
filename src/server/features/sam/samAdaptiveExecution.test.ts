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
import { evaluateAutoContinuation } from "./samAutoContinuation";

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
});
