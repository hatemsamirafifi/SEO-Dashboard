/**
 * Zod schemas, cache-key builder, and SHA-256 digest binding helpers for
 * single-use scoped SE Ranking Data API live authorization grants.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  aggregateBalanceBaselineSchema,
  type StoredAggregateBalanceBaseline,
} from "./aggregate-balance-baseline";
import { computeBaselineApprovalDigests } from "./aggregate-balance-baseline-policy";
import { aggregateBalanceBaselineCacheKey } from "./aggregate-balance-baseline-store";
import { SeRankingCreditExhaustedError } from "./errors";

export const scopedLiveAuthorizationStatusSchema = z.enum([
  "issued",
  "consumed",
  "completed",
  "completed_with_reconciliation_stop",
  "aborted",
]);

export const scopedLiveAuditSummarySchema = z.object({
  requestCount: z.number().int().min(0),
  billableRequestCount: z.number().int().min(0),
  httpStatuses: z.array(z.number().int().nullable()),
  rateLimitIntervalsMs: z.array(z.number().nullable()),
  balanceBefore: z.number().int().nullable(),
  balanceAfter: z.number().int().nullable(),
  actualCreditDeduction: z.number().int().nullable(),
  reservationId: z.string().nullable(),
  reservationState: z.string().nullable(),
  driftDetected: z.boolean(),
  note: z.string().min(1),
});

export const scopedLiveAuthorizationGrantSchema = z.object({
  version: z.literal(1),
  grantId: z.string().min(1),
  scopedAuthorizationDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  priorLiveApprovalDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  baselineApprovalDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  baselineReconciliationEventId: z.string().min(1),
  organizationId: z.string().min(1),
  accountKey: z.string().min(1),
  monthKey: z.string().regex(/^\d{4}-\d{2}$/u),
  operation: z.literal("backlinks_authority"),
  endpoint: z.literal("POST /v1/backlinks/authority"),
  targets: z.array(z.string().min(1)).length(1),
  maxTargets: z.literal(1),
  maxBillableCredits: z.literal(10),
  maxBillableRequests: z.literal(1),
  maxTotalExternalHttpRequests: z.literal(4),
  maxRps: z.literal(1),
  minPostCompletionMs: z.literal(2000),
  maxRetries: z.literal(0),
  expectedBaselineBalance: z.number().int().min(0),
  expectedConservativeBalance: z.number().int().min(0),
  status: scopedLiveAuthorizationStatusSchema,
  issuedAt: z.string().min(1),
  consumedAt: z.string().nullable(),
  finalizedAt: z.string().nullable(),
  auditSummary: scopedLiveAuditSummarySchema.nullable(),
});

export type ScopedLiveAuthorizationGrant = z.infer<
  typeof scopedLiveAuthorizationGrantSchema
>;
export type ScopedLiveAuditSummary = z.infer<
  typeof scopedLiveAuditSummarySchema
>;

export function scopedLiveGrantCacheKey(
  organizationId: string,
  accountKey: string,
  monthKey: string,
  grantId: string,
): string {
  return `seranking:scoped-live-grant:v1:org=${organizationId}:acct=${accountKey}:month=${monthKey}:grant=${grantId}`;
}

/**
 * Recompute both the baseline approval digest and the prior live approval digest
 * against the stored baseline record and fail closed on any discrepancy.
 */
export function verifyPriorLiveApprovalDigest(input: {
  organizationId: string;
  canonicalAccountKey: string;
  monthKey: string;
  baseline: StoredAggregateBalanceBaseline;
  unrelatedKeysPreserved: ReadonlyArray<string>;
  expectedLiveApprovalDigest: string;
}): { approvalDigest: string; liveApprovalDigest: string } {
  const baselinePayload = aggregateBalanceBaselineSchema.parse(input.baseline);
  const targetCacheKey = aggregateBalanceBaselineCacheKey(
    input.organizationId,
    input.canonicalAccountKey,
    input.monthKey,
  );
  const digests = computeBaselineApprovalDigests({
    organizationId: input.organizationId,
    canonicalAccountKey: input.canonicalAccountKey,
    monthKey: input.monthKey,
    targetCacheKey,
    unrelatedKeysPreserved: input.unrelatedKeysPreserved,
    baselinePayload,
  });
  if (digests.liveApprovalDigest !== input.expectedLiveApprovalDigest) {
    throw new SeRankingCreditExhaustedError(
      `Prior live approval digest mismatch against persisted baseline (expected=${digests.liveApprovalDigest}, got=${input.expectedLiveApprovalDigest}); failing closed.`,
    );
  }
  return digests;
}

/**
 * Compute deterministic SHA-256 digest & grantId binding the single operation,
 * exact target URL, canonical account, credit cap, and persisted baseline event.
 */
export function computeScopedLiveAuthorizationDigest(input: {
  organizationId: string;
  canonicalAccountKey: string;
  monthKey: string;
  baselineReconciliationEventId: string;
  priorLiveApprovalDigest: string;
  operation: "backlinks_authority";
  endpoint: "POST /v1/backlinks/authority";
  targets: readonly [string];
  maxTargets: 1;
  maxBillableCredits: 10;
  maxBillableRequests: 1;
  maxTotalExternalHttpRequests: 4;
  maxRps: 1;
  minPostCompletionMs: 2000;
  maxRetries: 0;
  expectedBaselineBalance: number;
  expectedConservativeBalance: number;
}): { scopedAuthorizationDigest: string; grantId: string } {
  const canonical = JSON.stringify({
    organizationId: input.organizationId,
    canonicalAccountKey: input.canonicalAccountKey,
    monthKey: input.monthKey,
    baselineReconciliationEventId: input.baselineReconciliationEventId,
    priorLiveApprovalDigest: input.priorLiveApprovalDigest,
    operation: input.operation,
    endpoint: input.endpoint,
    targets: [...input.targets],
    maxTargets: input.maxTargets,
    maxBillableCredits: input.maxBillableCredits,
    maxBillableRequests: input.maxBillableRequests,
    maxTotalExternalHttpRequests: input.maxTotalExternalHttpRequests,
    maxRps: input.maxRps,
    minPostCompletionMs: input.minPostCompletionMs,
    maxRetries: input.maxRetries,
    expectedBaselineBalance: input.expectedBaselineBalance,
    expectedConservativeBalance: input.expectedConservativeBalance,
  });
  const scopedAuthorizationDigest = createHash("sha256")
    .update(canonical)
    .digest("hex");
  return {
    scopedAuthorizationDigest,
    grantId: `scoped_grant_${scopedAuthorizationDigest.slice(0, 16)}`,
  };
}
