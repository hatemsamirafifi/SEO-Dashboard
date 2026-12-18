// Per-generation backend lifecycle instrumentation for SAM.
//
// Every generation is identified by one generationId (the trace-bus turn id)
// shared by all lifecycle milestones, terminal telemetry, and browser-side
// reconciliation. All measurements come from observed timestamps only.

export type SamAuthoritativeTerminalState = "completed" | "aborted" | "failed";

export type SamPersistenceStatus =
  | "pending"
  | "persisted"
  | "failed"
  | "skipped";

export type SamModelTimingEvent =
  | "model_dispatch"
  | "provider_response"
  | "first_text"
  | "last_text"
  | "synthesis_start";

export type SamToolInvocationTiming = {
  toolName: string;
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  status: "running" | "ok" | "error";
};

export type SamToolLoadTiming = {
  durationMs: number;
  attempts: number;
  fromCache: boolean;
};

export type SamGenerationTimestamps = {
  requestAcceptedAt: number;
  projectContextReadyAt?: number;
  toolRegistryReadyAt?: number;
  firstModelDispatchAt?: number;
  firstProviderResponseAt?: number;
  firstTextTokenAt?: number;
  synthesisStartedAt?: number;
  lastTextDeltaAt?: number;
  backendGenerationCompletedAt?: number;
  persistenceCompletedAt?: number;
  terminalEventEmittedAt?: number;
};

export type SamGenerationLatencies = {
  contextInitMs?: number;
  toolLoadMs?: number;
  ttftMs?: number;
  providerFirstResponseMs?: number;
  toolExecutionMs?: number;
  modelExecutionMs?: number;
  persistenceMs?: number;
  totalBackendMs?: number;
};

export type SamGenerationLifecycleSnapshot = {
  generationId: string;
  timestamps: SamGenerationTimestamps;
  toolInvocations: SamToolInvocationTiming[];
  toolLoad: SamToolLoadTiming | null;
  persistenceStatus: SamPersistenceStatus;
  terminalState: SamAuthoritativeTerminalState | null;
  latencies: SamGenerationLatencies;
};

const MAX_TOOL_INVOCATIONS = 50;
const MAX_TOOL_NAME_LENGTH = 120;

function elapsed(
  from: number | undefined,
  to: number | undefined,
): number | undefined {
  if (from === undefined || to === undefined) return undefined;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  return Math.max(0, to - from);
}

function sanitizeToolName(toolName: string): string {
  let cleaned = "";
  for (const char of toolName) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f) cleaned += char;
  }
  const normalized = cleaned
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TOOL_NAME_LENGTH);
  return normalized.length > 0 ? normalized : "unknown";
}

export function verifyAssistantPersistence(input: {
  status: string;
  message: { id: string; parts: ReadonlyArray<{ type: string }> };
  persistedMessages: ReadonlyArray<{
    id: string;
    role: string;
    parts: ReadonlyArray<unknown>;
  }>;
}): SamPersistenceStatus {
  const containsMessage = input.persistedMessages.some(
    (message) => message.id === input.message.id,
  );
  const hasUserFacingParts = input.message.parts.some(
    (part) => part.type !== "step-start",
  );
  if (input.status !== "completed" || !hasUserFacingParts) {
    return containsMessage ? "persisted" : "skipped";
  }
  const persisted = input.persistedMessages.some(
    (message) =>
      message.id === input.message.id &&
      message.role === "assistant" &&
      message.parts.length > 0,
  );
  return persisted ? "persisted" : "failed";
}

export function createSamGenerationLifecycle(
  generationId: string,
  now: () => number = Date.now,
) {
  const timestamps: SamGenerationTimestamps = { requestAcceptedAt: now() };
  const toolInvocations: SamToolInvocationTiming[] = [];
  let toolLoad: SamToolLoadTiming | null = null;
  let persistenceStatus: SamPersistenceStatus = "pending";
  let terminalState: SamAuthoritativeTerminalState | null = null;

  const computeLatencies = (): SamGenerationLatencies => {
    const toolDurations = toolInvocations
      .map((invocation) => invocation.durationMs)
      .filter((value): value is number => value !== undefined);
    const toolExecutionMs =
      toolDurations.length > 0
        ? toolDurations.reduce((total, value) => total + value, 0)
        : undefined;
    const modelEnd =
      timestamps.backendGenerationCompletedAt ?? timestamps.lastTextDeltaAt;
    return {
      contextInitMs: elapsed(
        timestamps.requestAcceptedAt,
        timestamps.projectContextReadyAt,
      ),
      toolLoadMs:
        elapsed(
          timestamps.projectContextReadyAt,
          timestamps.toolRegistryReadyAt,
        ) ?? (toolLoad ? toolLoad.durationMs : undefined),
      ttftMs: elapsed(
        timestamps.firstModelDispatchAt,
        timestamps.firstTextTokenAt,
      ),
      providerFirstResponseMs: elapsed(
        timestamps.firstModelDispatchAt,
        timestamps.firstProviderResponseAt,
      ),
      toolExecutionMs,
      modelExecutionMs: elapsed(timestamps.firstModelDispatchAt, modelEnd),
      persistenceMs: elapsed(
        timestamps.backendGenerationCompletedAt,
        timestamps.persistenceCompletedAt,
      ),
      totalBackendMs: elapsed(
        timestamps.requestAcceptedAt,
        timestamps.terminalEventEmittedAt ??
          timestamps.backendGenerationCompletedAt,
      ),
    };
  };

  const snapshot = (): SamGenerationLifecycleSnapshot => ({
    generationId,
    timestamps: { ...timestamps },
    toolInvocations: toolInvocations.map((invocation) => ({
      ...invocation,
    })),
    toolLoad: toolLoad ? { ...toolLoad } : null,
    persistenceStatus,
    terminalState,
    latencies: computeLatencies(),
  });

  return {
    markProjectContextReady(ts: number = now()) {
      timestamps.projectContextReadyAt ??= ts;
    },
    markToolRegistryReady(meta?: SamToolLoadTiming, ts: number = now()) {
      timestamps.toolRegistryReadyAt ??= ts;
      if (
        meta &&
        Number.isFinite(meta.durationMs) &&
        Number.isFinite(meta.attempts)
      ) {
        toolLoad = {
          durationMs: Math.max(0, meta.durationMs),
          attempts: Math.max(0, Math.trunc(meta.attempts)),
          fromCache: Boolean(meta.fromCache),
        };
      }
    },
    recordModelTiming(event: SamModelTimingEvent, ts: number = now()) {
      switch (event) {
        case "model_dispatch":
          timestamps.firstModelDispatchAt ??= ts;
          break;
        case "provider_response":
          timestamps.firstProviderResponseAt ??= ts;
          break;
        case "first_text":
          timestamps.firstTextTokenAt ??= ts;
          break;
        case "last_text":
          timestamps.lastTextDeltaAt = ts;
          break;
        case "synthesis_start":
          timestamps.synthesisStartedAt ??= ts;
          break;
      }
    },
    startToolInvocation(toolName: string, ts: number = now()): number {
      if (toolInvocations.length >= MAX_TOOL_INVOCATIONS) {
        toolInvocations.shift();
      }
      toolInvocations.push({
        toolName: sanitizeToolName(toolName),
        startedAt: ts,
        status: "running",
      });
      return toolInvocations.length - 1;
    },
    completeToolInvocation(
      index: number,
      status: "ok" | "error",
      ts: number = now(),
    ) {
      const invocation = toolInvocations[index];
      if (!invocation || invocation.status !== "running") return;
      invocation.completedAt = ts;
      invocation.durationMs = Math.max(0, ts - invocation.startedAt);
      invocation.status = status;
    },
    markBackendGenerationCompleted(ts: number = now()) {
      timestamps.backendGenerationCompletedAt ??= ts;
    },
    markPersistenceCompleted(status: SamPersistenceStatus, ts: number = now()) {
      persistenceStatus = status;
      timestamps.persistenceCompletedAt ??= ts;
    },
    finalize(
      requestedState: SamAuthoritativeTerminalState,
      ts: number = now(),
    ) {
      if (terminalState !== null) {
        return { accepted: false, terminalState, snapshot: snapshot() };
      }
      terminalState =
        persistenceStatus === "failed" ? "failed" : requestedState;
      timestamps.terminalEventEmittedAt = ts;
      return { accepted: true, terminalState, snapshot: snapshot() };
    },
    snapshot,
  };
}
