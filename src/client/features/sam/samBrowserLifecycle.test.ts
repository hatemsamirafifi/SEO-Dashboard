import { afterEach, expect, it } from "vitest";
import type { SamTraceFrame } from "@/shared/samToolTraceTypes";
import {
  createSamBrowserLifecycle,
  deduplicateSamMessages,
} from "./samBrowserLifecycle";

function snapshot(
  turnId: string,
  sequence = 1,
  done = false,
  metadata?: Record<string, unknown>,
): SamTraceFrame {
  return {
    type: "sam_trace",
    turnId,
    ai: { provider: "fixture", model: null },
    events: [
      {
        turnId,
        timestamp: sequence,
        sequence,
        id: String(sequence),
        event: done ? "generation_terminal" : "generation_request",
        metadata,
      },
    ],
  };
}

afterEach(() => {
  for (const name of [
    "terminal-received",
    "loading-cleared",
    "terminal-hydrated",
  ]) {
    performance.clearMarks("sam:" + name);
  }
});

it("records a single terminal and loading transition across reconnect replay", () => {
  const life = createSamBrowserLifecycle();
  life.loading(true);
  life.accept(snapshot("one"));
  expect(life.accept(snapshot("one", 2, true))).toBe(true);
  expect(life.accept(snapshot("one", 2, true))).toBe(false);
  expect(life.accept(snapshot("one"), true)).toBe(false);
  life.loading(false);
  life.loading(false);
  expect(performance.getEntriesByName("sam:terminal-received")).toHaveLength(1);
  expect(performance.getEntriesByName("sam:loading-cleared")).toHaveLength(1);
});

it("records a delayed terminal independently of the loading transition", () => {
  const life = createSamBrowserLifecycle();
  life.accept(snapshot("one"));
  life.loading(true);
  life.loading(false);
  expect(performance.getEntriesByName("sam:terminal-received")).toHaveLength(0);
  expect(life.accept(snapshot("one", 3, true))).toBe(true);
});

it("rejects late cancelled-turn frames and stale HTTP hydration during a follow-up", () => {
  const life = createSamBrowserLifecycle();
  life.accept(snapshot("old"));
  life.accept(snapshot("new"));
  expect(life.accept(snapshot("old", 5, true))).toBe(false);
  expect(life.accept(snapshot("earlier"), true)).toBe(false);
  expect(life.accept(snapshot("new", 2, true))).toBe(true);
});

it("distinguishes a completed snapshot on reload from a live terminal", () => {
  const life = createSamBrowserLifecycle();
  expect(life.accept(snapshot("one", 3, true), true)).toBe(true);
  expect(life.accept(snapshot("one", 3, true))).toBe(false);
  expect(performance.getEntriesByName("sam:terminal-hydrated")).toHaveLength(1);
  expect(performance.getEntriesByName("sam:terminal-received")).toHaveLength(0);
});

it("deduplicates repeated message ids while preserving order", () => {
  const messages = [
    { id: "u1", role: "user" },
    { id: "a1", role: "assistant" },
    { id: "u1", role: "user" },
    { id: "a1", role: "assistant" },
    { id: "a2", role: "assistant" },
  ];
  expect(deduplicateSamMessages(messages).map((message) => message.id)).toEqual(
    ["u1", "a1", "a2"],
  );
});

it("extracts authoritative terminal state and transport latency once", () => {
  let now = 5000;
  const life = createSamBrowserLifecycle(() => now);
  life.loading(true);
  expect(life.accept(snapshot("one"))).toBe(true);
  now = 5125;
  expect(
    life.accept(
      snapshot("one", 2, true, {
        completion_status: "paused",
        terminal_emitted_at: 5000,
      }),
    ),
  ).toBe(true);
  expect(life.accept(snapshot("one", 2, true, { status: "failed" }))).toBe(
    false,
  );
  life.loading(false);
  expect(life.snapshot()).toEqual({
    currentTurnId: "one",
    terminalState: "completed",
    terminalReceivedAt: 5125,
    loadingClearedAt: 5125,
    serverTerminalEmittedAt: 5000,
    wsTransportMs: 125,
    frontendRenderMs: 0,
    reconcileRequested: true,
  });
  expect(performance.getEntriesByName("sam:terminal-received")).toHaveLength(1);
});

it("maps failed and aborted terminal metadata from the lifecycle fallback", () => {
  const life = createSamBrowserLifecycle(() => 8000);
  expect(
    life.accept(
      snapshot("failed-turn", 1, true, {
        status: "error",
        lifecycle: { timestamps: { terminalEventEmittedAt: 7900 } },
      }),
    ),
  ).toBe(true);
  expect(life.snapshot().terminalState).toBe("failed");
  expect(life.snapshot().serverTerminalEmittedAt).toBe(7900);
  expect(life.snapshot().wsTransportMs).toBe(100);

  life.accept(
    snapshot("aborted-turn", 1, true, { completion_status: "aborted" }),
  );
  expect(life.snapshot().terminalState).toBe("aborted");
  expect(life.snapshot().wsTransportMs).toBeNull();
});

it("requests reconciliation once when a terminal arrives across a socket disconnect", () => {
  const life = createSamBrowserLifecycle();
  life.loading(true);
  life.accept(snapshot("one"));
  life.markSocketDisconnected();
  expect(life.needsReconciliation()).toBe(false);
  life.accept(snapshot("one", 2, true));
  expect(life.needsReconciliation()).toBe(true);
  expect(life.snapshot().reconcileRequested).toBe(true);
  life.markReconciled();
  expect(life.needsReconciliation()).toBe(false);
  expect(life.needsReconciliation()).toBe(false);
});

it("reconciles once after backend completion when reconnect replays the terminal", () => {
  const life = createSamBrowserLifecycle();
  life.loading(true);
  life.accept(snapshot("one"));
  life.markSocketDisconnected();
  life.loading(false);
  life.accept(snapshot("one", 3, true));
  expect(life.needsReconciliation()).toBe(true);
  life.markReconciled();
  expect(life.needsReconciliation()).toBe(false);
  expect(life.isTerminalSettled()).toBe(true);
  life.beginSubmit();
  expect(life.isTerminalSettled()).toBe(false);
  expect(performance.getEntriesByName("sam:terminal-received")).toHaveLength(1);
});

it("retires a cancelled turn so an immediate follow-up is not contaminated", () => {
  let now = 1000;
  const life = createSamBrowserLifecycle(() => now);
  life.loading(true);
  life.accept(snapshot("first"));
  now = 1100;
  life.accept(snapshot("first", 2, true, { completion_status: "aborted" }));
  expect(life.snapshot().terminalState).toBe("aborted");
  life.loading(false);

  now = 1200;
  life.accept(snapshot("follow-up"));
  life.loading(true);
  expect(life.snapshot().currentTurnId).toBe("follow-up");
  expect(life.snapshot().terminalState).toBeNull();
  expect(life.accept(snapshot("first", 4, true))).toBe(false);
  expect(life.accept(snapshot("first", 2, true), true)).toBe(false);
  expect(life.snapshot().terminalState).toBeNull();
  expect(life.needsReconciliation()).toBe(false);
});

it("hydrates a reloaded terminal and deduplicates the persisted transcript", () => {
  const life = createSamBrowserLifecycle(() => 4000);
  const persisted = [
    { id: "u1", role: "user", parts: [] },
    { id: "a1", role: "assistant", parts: [] },
    { id: "a1", role: "assistant", parts: [] },
  ];
  expect(
    life.accept(
      snapshot("reloaded", 4, true, {
        completion_status: "completed",
        terminal_emitted_at: 3000,
      }),
      true,
    ),
  ).toBe(true);
  expect(life.snapshot().terminalState).toBe("completed");
  expect(life.snapshot().wsTransportMs).toBeNull();
  expect(life.snapshot().terminalReceivedAt).toBe(4000);
  expect(life.needsReconciliation()).toBe(false);
  expect(
    deduplicateSamMessages(persisted).map((message) => message.id),
  ).toEqual(["u1", "a1"]);
});
