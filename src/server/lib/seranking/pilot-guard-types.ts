/**
 * Constants, types, and the fail-closed block error for the SE Ranking Phase 4C
 * live URL authority feasibility pilot guard (`pilot-guard.ts`).
 */
import { SeRankingError } from "./errors";

export const SERANKING_PILOT_HTTP_LIMITS = {
  maxTotalRequests: 4,
  maxSubscriptionRequests: 2,
  maxAuthorityRequests: 1,
  maxRefdomainsRequests: 1,
  maxTargetsPerBatch: 44,
  maxBillableCredits: 528,
  maxRetries: 0,
} as const;

export const DEFAULT_SERANKING_PILOT_BASE_URL = "https://api.seranking.com";

export type SeRankingPilotEndpointKind =
  | "account_subscription"
  | "backlinks_authority"
  | "backlinks_refdomains_count"
  | "disallowed";

export type SeRankingPilotTraceStage =
  | "pre_dispatch_guard_blocked"
  | "upstream_dispatched";

export type SeRankingPilotTraceEntry = {
  index: number;
  stage: SeRankingPilotTraceStage;
  origFetchInvoked: boolean;
  method: string;
  /** URL pathname only (never credentials or full URL). */
  path: string;
  endpointKind: SeRankingPilotEndpointKind;
  httpStatus: number | null;
  durationMs: number;
  dispatchedAtUtc: string | null;
  completedAtUtc: string | null;
  dispatchedMonotonicMs: number | null;
  completedMonotonicMs: number | null;
  interRequestIntervalFromPrevCompletionMs: number | null;
  rateLimitHeaders: Record<string, string>;
  retryAfterMs: number | null;
  sanitizedErrorSnippet: string | null;
  reason: string;
};

export type SeRankingPilotCounts = {
  total: number;
  dispatched: number;
  subscriptionDispatched: number;
  authorityDispatched: number;
  refdomainsDispatched: number;
  blockedPreDispatch: number;
  blockedAfterLock: number;
  billableFailureLatched: boolean;
  subscriptionLatchedFailure: boolean;
};

export type SeRankingAuthorityPilotGuard = {
  fetch: typeof fetch;
  lock: () => void;
  isLocked: () => boolean;
  latchBillableFailure: (reason: string) => void;
  getCounts: () => SeRankingPilotCounts;
  getTrace: () => readonly SeRankingPilotTraceEntry[];
  getLimits: () => typeof SERANKING_PILOT_HTTP_LIMITS;
};

export class SeRankingPilotBlockedError extends SeRankingError {
  constructor(reason: string) {
    super(`SE RANKING PILOT GUARD BLOCKED: ${reason}`, 403);
    this.name = "SeRankingPilotBlockedError";
    this.reason = reason;
  }
  public readonly reason: string;
}
