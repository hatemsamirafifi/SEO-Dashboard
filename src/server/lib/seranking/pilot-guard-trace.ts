/**
 * Sanitized trace construction for the SE Ranking Phase 4C pilot guard. Trace
 * entries record method, pathname, endpoint kind, status, and timings only —
 * NEVER Authorization headers, API keys, or raw provider payloads.
 */
import {
  SeRankingPilotBlockedError,
  type SeRankingPilotEndpointKind,
  type SeRankingPilotTraceEntry,
  type SeRankingPilotTraceStage,
} from "./pilot-guard-types";

export function makeTraceEntry(
  index: number,
  stage: SeRankingPilotTraceStage,
  origFetchInvoked: boolean,
  fields: Omit<
    SeRankingPilotTraceEntry,
    "index" | "stage" | "origFetchInvoked"
  >,
): SeRankingPilotTraceEntry {
  return { index, stage, origFetchInvoked, ...fields };
}

/**
 * Build the `pre_dispatch_guard_blocked` trace entry plus the fail-closed
 * error for a denied request. `origFetchInvoked` is always false: every
 * allow/deny decision runs BEFORE `baseFetch`.
 */
export function buildPreDispatchBlock(input: {
  index: number;
  method: string;
  path: string;
  endpointKind: SeRankingPilotEndpointKind;
  reason: string;
}): {
  entry: SeRankingPilotTraceEntry;
  error: SeRankingPilotBlockedError;
} {
  return {
    entry: makeTraceEntry(input.index, "pre_dispatch_guard_blocked", false, {
      method: input.method,
      path: input.path,
      endpointKind: input.endpointKind,
      httpStatus: null,
      durationMs: 0,
      dispatchedAtUtc: null,
      completedAtUtc: null,
      dispatchedMonotonicMs: null,
      completedMonotonicMs: null,
      interRequestIntervalFromPrevCompletionMs: null,
      rateLimitHeaders: {},
      retryAfterMs: null,
      sanitizedErrorSnippet: null,
      reason: input.reason,
    }),
    error: new SeRankingPilotBlockedError(input.reason),
  };
}
