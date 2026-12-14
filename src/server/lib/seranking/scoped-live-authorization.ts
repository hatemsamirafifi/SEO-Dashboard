/**
 * Auditable, single-use, operation-scoped ETag-CAS lifecycle helpers for
 * bounded SE Ranking Data API execution under `conservative_baseline_resumption`.
 */
import { NON_EXPIRING_BILLING_TTL_SECONDS } from "@/server/lib/billing-protection-persistence";
import { resolveSeRankingBillingAccountIdentity } from "./account-identity";
import type { StoredAggregateBalanceBaseline } from "./aggregate-balance-baseline";
import { deriveAggregateBaselinePolicy } from "./aggregate-balance-baseline-policy";
import {
  resolveBillingReconciliationStorage,
  type BillingReconciliationStorage,
} from "./billing-reconciliation-schemas";
import type { ScopedLiveAuthorizationInput } from "./credits-pricing";
import { evaluateSubscriptionExpiration } from "./entitlement";
import { SeRankingCreditExhaustedError } from "./errors";
import {
  computeScopedLiveAuthorizationDigest,
  scopedLiveAuditSummarySchema,
  scopedLiveAuthorizationGrantSchema,
  scopedLiveGrantCacheKey,
  verifyPriorLiveApprovalDigest,
  type ScopedLiveAuditSummary,
  type ScopedLiveAuthorizationGrant,
} from "./scoped-live-authorization-schema";

export {
  computeScopedLiveAuthorizationDigest,
  scopedLiveAuditSummarySchema,
  scopedLiveAuthorizationGrantSchema,
  scopedLiveAuthorizationStatusSchema,
  scopedLiveGrantCacheKey,
  verifyPriorLiveApprovalDigest,
  type ScopedLiveAuditSummary,
  type ScopedLiveAuthorizationGrant,
} from "./scoped-live-authorization-schema";

const SCOPED_GRANT_CAS_ATTEMPTS = 6;

function failClosedScopedGrantError(operation: string, err: unknown): never {
  if (err instanceof SeRankingCreditExhaustedError) throw err;
  const detail = err instanceof Error ? err.message : String(err);
  throw new SeRankingCreditExhaustedError(
    `SE Ranking scoped live authorization failed closed during ${operation}: ${detail}`,
  );
}

function assertBaselineEligibleForScopedGrant(
  baseline: StoredAggregateBalanceBaseline,
  now: Date,
): void {
  const policy = deriveAggregateBaselinePolicy(baseline);
  if (!policy.resumptionAuthorized || policy.protectiveBlockRetained) {
    throw new SeRankingCreditExhaustedError(
      "Scoped live grant refused: aggregate baseline does not authorize conservative resumption or has protectiveBlockRetained/drift.",
    );
  }
  if (baseline.subscriptionExpiresAt !== undefined) {
    const exp = evaluateSubscriptionExpiration(
      baseline.subscriptionExpiresAt,
      now,
    );
    if (exp.expired) {
      throw new SeRankingCreditExhaustedError(
        `Scoped live grant refused: ${exp.reason ?? "subscription expired"}.`,
      );
    }
  }
}

export async function issueScopedLiveAuthorizationGrant(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  baseline: StoredAggregateBalanceBaseline;
  unrelatedKeysPreserved: ReadonlyArray<string>;
  expectedPriorLiveApprovalDigest: string;
  targetUrl: string;
  expectedConservativeBalance: number;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  now?: Date;
}): Promise<ScopedLiveAuthorizationGrant> {
  const now = input.now ?? new Date();
  const identity = await resolveSeRankingBillingAccountIdentity({
    accountKey: input.accountKey,
  });
  const accountKey = identity.billingAccountKey;
  assertBaselineEligibleForScopedGrant(input.baseline, now);

  const { approvalDigest, liveApprovalDigest } = verifyPriorLiveApprovalDigest({
    organizationId: input.organizationId,
    canonicalAccountKey: accountKey,
    monthKey: input.monthKey,
    baseline: input.baseline,
    unrelatedKeysPreserved: input.unrelatedKeysPreserved,
    expectedLiveApprovalDigest: input.expectedPriorLiveApprovalDigest,
  });

  const { scopedAuthorizationDigest, grantId } =
    computeScopedLiveAuthorizationDigest({
      organizationId: input.organizationId,
      canonicalAccountKey: accountKey,
      monthKey: input.monthKey,
      baselineReconciliationEventId:
        input.baseline.baselineReconciliationEventId,
      priorLiveApprovalDigest: liveApprovalDigest,
      operation: "backlinks_authority",
      endpoint: "POST /v1/backlinks/authority",
      targets: [input.targetUrl],
      maxTargets: 1,
      maxBillableCredits: 10,
      maxBillableRequests: 1,
      maxTotalExternalHttpRequests: 4,
      maxRps: 1,
      minPostCompletionMs: 2000,
      maxRetries: 0,
      expectedBaselineBalance: input.baseline.providerRemainingBalance,
      expectedConservativeBalance: input.expectedConservativeBalance,
    });

  const storage = await resolveBillingReconciliationStorage(
    input.storage,
    input.requireDurableStorage === true,
  );
  const key = scopedLiveGrantCacheKey(
    input.organizationId,
    accountKey,
    input.monthKey,
    grantId,
  );
  const grant = scopedLiveAuthorizationGrantSchema.parse({
    version: 1,
    grantId,
    scopedAuthorizationDigest,
    priorLiveApprovalDigest: liveApprovalDigest,
    baselineApprovalDigest: approvalDigest,
    baselineReconciliationEventId: input.baseline.baselineReconciliationEventId,
    organizationId: input.organizationId,
    accountKey,
    monthKey: input.monthKey,
    operation: "backlinks_authority",
    endpoint: "POST /v1/backlinks/authority",
    targets: [input.targetUrl],
    maxTargets: 1,
    maxBillableCredits: 10,
    maxBillableRequests: 1,
    maxTotalExternalHttpRequests: 4,
    maxRps: 1,
    minPostCompletionMs: 2000,
    maxRetries: 0,
    expectedBaselineBalance: input.baseline.providerRemainingBalance,
    expectedConservativeBalance: input.expectedConservativeBalance,
    status: "issued",
    issuedAt: now.toISOString(),
    consumedAt: null,
    finalizedAt: null,
    auditSummary: null,
  });

  let written: boolean;
  try {
    written = await storage.putCachedIfMatch(
      key,
      grant,
      NON_EXPIRING_BILLING_TTL_SECONDS,
      null,
    );
  } catch (err) {
    failClosedScopedGrantError(`issue of ${key}`, err);
  }
  if (!written) {
    throw new SeRankingCreditExhaustedError(
      `Scoped live authorization grant '${grantId}' already exists for this exact scope and target; replay is forbidden.`,
    );
  }
  return grant;
}

function assertGrantMatchesRequest(
  grant: ScopedLiveAuthorizationGrant,
  input: {
    organizationId: string;
    accountKey: string;
    monthKey: string;
    baselineReconciliationEventId: string;
    scopedAuthorization: ScopedLiveAuthorizationInput;
    estimatedUnits?: number;
  },
): void {
  const s = input.scopedAuthorization;
  const targetsMatch =
    grant.targets.length === s.targets.length &&
    grant.targets.every((t, i) => t === s.targets[i]);
  if (
    grant.organizationId !== input.organizationId ||
    grant.accountKey !== input.accountKey ||
    grant.monthKey !== input.monthKey ||
    grant.grantId !== s.grantId ||
    grant.scopedAuthorizationDigest !== s.scopedAuthorizationDigest ||
    grant.baselineReconciliationEventId !==
      input.baselineReconciliationEventId ||
    grant.operation !== s.operation ||
    !targetsMatch ||
    s.maxBillableCredits > grant.maxBillableCredits ||
    (input.estimatedUnits !== undefined &&
      input.estimatedUnits > grant.maxBillableCredits)
  ) {
    throw new SeRankingCreditExhaustedError(
      `Scoped live authorization mismatch for grant '${s.grantId}'; failing closed without bypassing protective block.`,
    );
  }
}

export async function validateScopedGrantForGate(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  baseline: StoredAggregateBalanceBaseline;
  scopedAuthorization: ScopedLiveAuthorizationInput;
  estimatedUnits?: number;
  storage: BillingReconciliationStorage;
  now: Date;
}): Promise<ScopedLiveAuthorizationGrant> {
  assertBaselineEligibleForScopedGrant(input.baseline, input.now);
  const key = scopedLiveGrantCacheKey(
    input.organizationId,
    input.accountKey,
    input.monthKey,
    input.scopedAuthorization.grantId,
  );
  let cached: Awaited<
    ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
  >;
  try {
    cached = await input.storage.getCachedWithEtag(key);
  } catch (err) {
    failClosedScopedGrantError(`gate read of ${key}`, err);
  }
  if (cached.data === null) {
    throw new SeRankingCreditExhaustedError(
      `Scoped live authorization grant '${input.scopedAuthorization.grantId}' not found.`,
    );
  }
  const parsed = scopedLiveAuthorizationGrantSchema.safeParse(cached.data);
  if (!parsed.success || parsed.data.status !== "issued") {
    throw new SeRankingCreditExhaustedError(
      `Scoped live authorization grant '${input.scopedAuthorization.grantId}' cannot be used (invalid state or already consumed).`,
    );
  }
  assertGrantMatchesRequest(parsed.data, {
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    monthKey: input.monthKey,
    baselineReconciliationEventId: input.baseline.baselineReconciliationEventId,
    scopedAuthorization: input.scopedAuthorization,
    estimatedUnits: input.estimatedUnits,
  });
  return parsed.data;
}

export async function consumeScopedLiveAuthorizationGrant(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  baselineReconciliationEventId: string;
  scopedAuthorization: ScopedLiveAuthorizationInput;
  estimatedUnits: number;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  now?: Date;
}): Promise<ScopedLiveAuthorizationGrant> {
  const now = input.now ?? new Date();
  const storage = await resolveBillingReconciliationStorage(
    input.storage,
    input.requireDurableStorage === true,
  );
  const key = scopedLiveGrantCacheKey(
    input.organizationId,
    input.accountKey,
    input.monthKey,
    input.scopedAuthorization.grantId,
  );
  for (let attempt = 0; attempt < SCOPED_GRANT_CAS_ATTEMPTS; attempt++) {
    let cached: Awaited<
      ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
    >;
    try {
      cached = await storage.getCachedWithEtag(key);
    } catch (err) {
      failClosedScopedGrantError(`consume read of ${key}`, err);
    }
    if (cached.data === null) {
      throw new SeRankingCreditExhaustedError(
        `Scoped live authorization grant '${input.scopedAuthorization.grantId}' missing at consumption.`,
      );
    }
    const parsed = scopedLiveAuthorizationGrantSchema.safeParse(cached.data);
    if (!parsed.success || parsed.data.status !== "issued") {
      throw new SeRankingCreditExhaustedError(
        `Scoped live authorization grant '${input.scopedAuthorization.grantId}' cannot be consumed (single-use violation or invalid state).`,
      );
    }
    assertGrantMatchesRequest(parsed.data, {
      organizationId: input.organizationId,
      accountKey: input.accountKey,
      monthKey: input.monthKey,
      baselineReconciliationEventId: input.baselineReconciliationEventId,
      scopedAuthorization: input.scopedAuthorization,
      estimatedUnits: input.estimatedUnits,
    });
    const next: ScopedLiveAuthorizationGrant = {
      ...parsed.data,
      status: "consumed",
      consumedAt: now.toISOString(),
    };
    let written: boolean;
    try {
      written = await storage.putCachedIfMatch(
        key,
        next,
        NON_EXPIRING_BILLING_TTL_SECONDS,
        cached.etag,
      );
    } catch (err) {
      failClosedScopedGrantError(`consume write of ${key}`, err);
    }
    if (written) return next;
  }
  throw new SeRankingCreditExhaustedError(
    "Scoped live authorization grant could not be atomically consumed due to concurrent contention.",
  );
}

export async function finalizeScopedLiveAuthorizationGrant(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  grantId: string;
  status: "completed" | "completed_with_reconciliation_stop" | "aborted";
  auditSummary: ScopedLiveAuditSummary;
  storage?: BillingReconciliationStorage;
  requireDurableStorage?: boolean;
  now?: Date;
}): Promise<ScopedLiveAuthorizationGrant> {
  const now = input.now ?? new Date();
  const storage = await resolveBillingReconciliationStorage(
    input.storage,
    input.requireDurableStorage === true,
  );
  const key = scopedLiveGrantCacheKey(
    input.organizationId,
    input.accountKey,
    input.monthKey,
    input.grantId,
  );
  const summary = scopedLiveAuditSummarySchema.parse(input.auditSummary);
  for (let attempt = 0; attempt < SCOPED_GRANT_CAS_ATTEMPTS; attempt++) {
    let cached: Awaited<
      ReturnType<BillingReconciliationStorage["getCachedWithEtag"]>
    >;
    try {
      cached = await storage.getCachedWithEtag(key);
    } catch (err) {
      failClosedScopedGrantError(`finalize read of ${key}`, err);
    }
    if (cached.data === null) {
      throw new SeRankingCreditExhaustedError(
        `Scoped live grant '${input.grantId}' not found for finalization.`,
      );
    }
    const existing = scopedLiveAuthorizationGrantSchema.parse(cached.data);
    const next: ScopedLiveAuthorizationGrant = {
      ...existing,
      status: input.status,
      finalizedAt: now.toISOString(),
      auditSummary: summary,
    };
    let written: boolean;
    try {
      written = await storage.putCachedIfMatch(
        key,
        next,
        NON_EXPIRING_BILLING_TTL_SECONDS,
        cached.etag,
      );
    } catch (err) {
      failClosedScopedGrantError(`finalize write of ${key}`, err);
    }
    if (written) return next;
  }
  throw new SeRankingCreditExhaustedError(
    "Scoped live authorization grant could not be atomically finalized due to concurrent contention.",
  );
}
