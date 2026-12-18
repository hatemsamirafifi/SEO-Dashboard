import type { SamTraceFrame } from "@/shared/samToolTraceTypes";

export type SamBrowserTerminalState = "completed" | "aborted" | "failed";

export type SamBrowserLifecycleSnapshot = {
  currentTurnId: string | null;
  terminalState: SamBrowserTerminalState | null;
  terminalReceivedAt: number | null;
  loadingClearedAt: number | null;
  serverTerminalEmittedAt: number | null;
  wsTransportMs: number | null;
  frontendRenderMs: number | null;
  reconcileRequested: boolean;
};

export function deduplicateSamMessages<T extends { id: string }>(
  messages: readonly T[],
): T[] {
  const seen = new Set<string>();
  return messages.filter((message) => {
    if (seen.has(message.id)) return false;
    seen.add(message.id);
    return true;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function terminalStateFromStatus(
  value: unknown,
): SamBrowserTerminalState | null {
  if (value === "paused" || value === "completed") return "completed";
  if (value === "error" || value === "failed") return "failed";
  if (value === "aborted") return "aborted";
  return null;
}

// Trace snapshots are cumulative, including on reconnect. The chat protocol
// owns message persistence and loading state. These marks only observe them.
export function createSamBrowserLifecycle(now: () => number = Date.now) {
  const retired = new Set<string>();
  let current: string | undefined;
  let sequence = -1;
  let terminal = false;
  let busy = false;
  let loadingTurn: string | undefined;

  let terminalState: SamBrowserTerminalState | null = null;
  let terminalReceivedAt: number | null = null;
  let loadingClearedAt: number | null = null;
  let serverTerminalEmittedAt: number | null = null;
  let wsTransportMs: number | null = null;
  let reconcilePending = false;
  let reconcileRequested = false;
  let socketDisconnected = false;
  let submitPending = false;

  const resetGenerationState = () => {
    terminalState = null;
    terminalReceivedAt = null;
    loadingClearedAt = null;
    serverTerminalEmittedAt = null;
    wsTransportMs = null;
    reconcilePending = false;
    reconcileRequested = false;
    socketDisconnected = false;
    submitPending = false;
  };

  const snapshot = (): SamBrowserLifecycleSnapshot => {
    const frontendRenderMs =
      terminalReceivedAt !== null &&
      loadingClearedAt !== null &&
      loadingClearedAt >= terminalReceivedAt
        ? loadingClearedAt - terminalReceivedAt
        : null;
    return {
      currentTurnId: current ?? null,
      terminalState,
      terminalReceivedAt,
      loadingClearedAt,
      serverTerminalEmittedAt,
      wsTransportMs,
      frontendRenderMs,
      reconcileRequested,
    };
  };

  return {
    loading(value: boolean) {
      if (busy && !value && loadingTurn) {
        loadingClearedAt = now();
        performance.mark("sam:loading-cleared", {
          detail: { turnId: loadingTurn },
        });
      }
      busy = value;
      loadingTurn = value && !terminal ? current : undefined;
    },
    accept(frame: SamTraceFrame, hydration = false) {
      const id = frame.turnId;
      if (!id) return !current;
      if (id !== current) {
        if (retired.has(id) || (hydration && current)) return false;
        if (current) retired.add(current);
        current = id;
        sequence = -1;
        terminal = false;
        loadingTurn = busy ? id : undefined;
        resetGenerationState();
      }
      const last = frame.events.at(-1)?.sequence ?? 0;
      const finishedEvent = frame.events.find(
        (event) => event?.event === "generation_terminal",
      );
      const finished = Boolean(finishedEvent);
      if (last < sequence || (terminal && (!finished || last === sequence))) {
        return false;
      }
      sequence = last;
      if (finished && !terminal) {
        terminal = true;
        const metadata = finishedEvent?.metadata;
        terminalState = terminalStateFromStatus(
          metadata?.completion_status ?? metadata?.status,
        );
        const receivedAt = now();
        terminalReceivedAt = receivedAt;
        const lifecycle = isRecord(metadata?.lifecycle)
          ? metadata.lifecycle
          : undefined;
        const timestamps = isRecord(lifecycle?.timestamps)
          ? lifecycle.timestamps
          : undefined;
        const emittedAt = finiteNumber(
          metadata?.terminal_emitted_at ?? timestamps?.terminalEventEmittedAt,
        );
        serverTerminalEmittedAt = emittedAt;
        if (emittedAt !== null && !hydration) {
          wsTransportMs = Math.max(0, receivedAt - emittedAt);
        }
        if (busy || socketDisconnected) {
          reconcilePending = true;
          reconcileRequested = true;
        }
        socketDisconnected = false;
        performance.mark(
          hydration ? "sam:terminal-hydrated" : "sam:terminal-received",
          {
            detail: { turnId: id },
          },
        );
      }
      return true;
    },
    needsReconciliation(): boolean {
      return reconcilePending;
    },
    markReconciled() {
      reconcilePending = false;
    },
    markSocketDisconnected() {
      socketDisconnected = true;
    },
    beginSubmit() {
      submitPending = true;
    },
    isTerminalSettled(): boolean {
      return !submitPending && terminal && !reconcilePending;
    },
    snapshot,
  };
}
