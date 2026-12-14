/**
 * Fail-closed authorization gate over SE Ranking durable billing reconciliation
 * and cross-month rollover state (Phase 4F).
 */
import {
  getRegisteredCredentialsForBillingAccountSync,
  legacyTruncatedSha256Key,
  resolveSeRankingBillingAccountIdentity,
} from "./account-identity";
import { readBillingAccountState } from "./billing-account-state";
import {
  deriveAggregateBaselinePolicy,
  describeAggregateBaselineProtectiveBlock,
} from "./aggregate-balance-baseline-policy";
import { readAggregateBalanceBaseline } from "./aggregate-balance-baseline-store";
import {
  billingReconciliationScopeSchema,
  type BillingReconciliationStorage,
  type SeRankingBillingReconciliationRecord,
  resolveBillingReconciliationStorage,
} from "./billing-reconciliation-schemas";
import type { ScopedLiveAuthorizationInput } from "./credits-pricing";
import { SeRankingCreditExhaustedError } from "./errors";
import { validateScopedGrantForGate } from "./scoped-live-authorization";

export type SeRankingBillingReconciliationGate = {
  allowed: boolean;
  reason: string | null;
  monthKey: string;
  committedLocalSpend: number;
  protectiveBlockReason: string | null;
  protectiveBlockedAt: string | null;
  recordFound: boolean;
};

export type ReadBillingReconciliationRecordFn = (
  organizationId: string,
  accountKey: string,
  monthKey: string,
  storage: BillingReconciliationStorage,
) => Promise<SeRankingBillingReconciliationRecord | null>;

function findBlockingRecord(
  current: SeRankingBillingReconciliationRecord | null,
  previous: SeRankingBillingReconciliationRecord | null,
): SeRankingBillingReconciliationRecord | null {
  if (current !== null && current.protectiveBlockReason !== null)
    return current;
  if (previous !== null && previous.protectiveBlockReason !== null)
    return previous;
  return null;
}

function blockedGateResult(input: {
  monthKey: string;
  committedLocalSpend: number;
  protectiveBlockReason: string;
  protectiveBlockedAt: string | null;
}): SeRankingBillingReconciliationGate {
  return {
    allowed: false,
    reason: `SE Ranking billing reconciliation protective block active: ${input.protectiveBlockReason}`,
    monthKey: input.monthKey,
    committedLocalSpend: input.committedLocalSpend,
    protectiveBlockReason: input.protectiveBlockReason,
    protectiveBlockedAt: input.protectiveBlockedAt,
    recordFound: true,
  };
}

export async function evaluateBillingReconciliationGateWithReader(input: {
  organizationId: string;
  accountKey: string;
  storage?: BillingReconciliationStorage;
  options?: {
    requireDurableStorage?: boolean;
    now?: Date;
    billingAccountKey?: string;
    credentialFingerprint?: string;
    scopedAuthorization?: ScopedLiveAuthorizationInput;
    estimatedUnits?: number;
  };
  readRecord: ReadBillingReconciliationRecordFn;
  getMonthKey: (now?: Date) => string;
  getPrevMonthKey: (now?: Date) => string;
}): Promise<SeRankingBillingReconciliationGate> {
  const scope = billingReconciliationScopeSchema.parse({
    organizationId: input.organizationId,
    accountKey: input.accountKey,
    billingAccountKey: input.options?.billingAccountKey,
    credentialFingerprint: input.options?.credentialFingerprint,
  });
  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: scope.billingAccountKey,
    accountKey: scope.accountKey,
    credentialFingerprint: scope.credentialFingerprint,
  });
  const canonicalAccountKey = identity.billingAccountKey;
  const now = input.options?.now ?? new Date();
  const monthKey = input.getMonthKey(now);
  const prevMonthKey = input.getPrevMonthKey(now);
  const resolvedStorage = await resolveBillingReconciliationStorage(
    input.storage,
    input.options?.requireDurableStorage === true,
  );
  const registeredAliasCredentials =
    getRegisteredCredentialsForBillingAccountSync(canonicalAccountKey);
  const legacyKeys = [
    ...new Set(
      [
        legacyTruncatedSha256Key(canonicalAccountKey),
        legacyTruncatedSha256Key(identity.credentialFingerprint),
        ...registeredAliasCredentials.map((cred) =>
          legacyTruncatedSha256Key(cred),
        ),
      ].filter((k): k is string => k !== null && k !== canonicalAccountKey),
    ),
  ];

  const [current, previous, accountState] = await Promise.all([
    input.readRecord(
      scope.organizationId,
      canonicalAccountKey,
      monthKey,
      resolvedStorage,
    ),
    input.readRecord(
      scope.organizationId,
      canonicalAccountKey,
      prevMonthKey,
      resolvedStorage,
    ),
    readBillingAccountState({
      organizationId: scope.organizationId,
      billingAccountKey: canonicalAccountKey,
      storage: resolvedStorage,
      now,
    }),
  ]);
  const blocking = findBlockingRecord(current, previous);
  const previousMonthBlocked =
    previous !== null && previous.protectiveBlockReason !== null;
  if (blocking !== null && blocking.protectiveBlockReason !== null) {
    if (previousMonthBlocked || !input.options?.scopedAuthorization) {
      return blockedGateResult({
        monthKey: blocking.monthKey,
        committedLocalSpend: blocking.committedLocalSpend,
        protectiveBlockReason: blocking.protectiveBlockReason,
        protectiveBlockedAt: blocking.protectiveBlockedAt,
      });
    }
  }
  const statesToCheck: Array<{
    key: string;
    state: Awaited<ReturnType<typeof readBillingAccountState>>;
  }> = [{ key: canonicalAccountKey, state: accountState }];
  for (const legacyKey of legacyKeys) {
    const [legacyCur, legacyPrev, legacyState] = await Promise.all([
      input.readRecord(
        scope.organizationId,
        legacyKey,
        monthKey,
        resolvedStorage,
      ),
      input.readRecord(
        scope.organizationId,
        legacyKey,
        prevMonthKey,
        resolvedStorage,
      ),
      readBillingAccountState({
        organizationId: scope.organizationId,
        billingAccountKey: legacyKey,
        storage: resolvedStorage,
        now,
      }),
    ]);
    const legacyBlocking = findBlockingRecord(legacyCur, legacyPrev);
    if (
      legacyBlocking !== null &&
      legacyBlocking.protectiveBlockReason !== null
    ) {
      return blockedGateResult({
        monthKey: legacyBlocking.monthKey,
        committedLocalSpend: legacyBlocking.committedLocalSpend,
        protectiveBlockReason: legacyBlocking.protectiveBlockReason,
        protectiveBlockedAt: legacyBlocking.protectiveBlockedAt,
      });
    }
    if (legacyState !== null) {
      statesToCheck.push({ key: legacyKey, state: legacyState });
    }
  }
  for (const { key: stateAccountKey, state: stateEntry } of statesToCheck) {
    if (stateEntry === null) continue;
    const priorBlockedMonths = Object.keys(stateEntry.blockedMonths)
      .filter((m) => m !== monthKey && m !== prevMonthKey)
      .toSorted()
      .toReversed();
    for (const blockedMonth of priorBlockedMonths) {
      const monthRecord = await input.readRecord(
        scope.organizationId,
        stateAccountKey,
        blockedMonth,
        resolvedStorage,
      );
      if (monthRecord !== null) {
        if (monthRecord.protectiveBlockReason !== null) {
          return blockedGateResult({
            monthKey: monthRecord.monthKey,
            committedLocalSpend: monthRecord.committedLocalSpend,
            protectiveBlockReason: monthRecord.protectiveBlockReason,
            protectiveBlockedAt: monthRecord.protectiveBlockedAt,
          });
        }
        continue;
      }
      const snapshot = stateEntry.blockedMonths[blockedMonth];
      if (snapshot) {
        return blockedGateResult({
          monthKey: blockedMonth,
          committedLocalSpend: snapshot.committedLocalSpend,
          protectiveBlockReason: snapshot.protectiveBlockReason,
          protectiveBlockedAt: snapshot.protectiveBlockedAt,
        });
      }
    }
  }
  const baseline = await readAggregateBalanceBaseline({
    organizationId: scope.organizationId,
    accountKey: canonicalAccountKey,
    monthKey,
    storage: resolvedStorage,
  });
  // Only the committed portion is exposed here; the baseline-covered uncertain
  // units are already counted separately as pending exposure, so returning the
  // full spend floor would double-count them.
  const baselineCommittedSpend = baseline?.historicalCommittedSpend ?? 0;
  if (baseline !== null) {
    const policy = deriveAggregateBaselinePolicy(baseline);
    if (policy.protectiveBlockRetained) {
      return blockedGateResult({
        monthKey,
        committedLocalSpend: Math.max(
          current?.committedLocalSpend ?? 0,
          baselineCommittedSpend,
        ),
        protectiveBlockReason:
          describeAggregateBaselineProtectiveBlock(baseline),
        protectiveBlockedAt: null,
      });
    }
  }
  if (blocking !== null && blocking.protectiveBlockReason !== null) {
    if (baseline === null || !input.options?.scopedAuthorization) {
      return blockedGateResult({
        monthKey: blocking.monthKey,
        committedLocalSpend: blocking.committedLocalSpend,
        protectiveBlockReason: blocking.protectiveBlockReason,
        protectiveBlockedAt: blocking.protectiveBlockedAt,
      });
    }
    try {
      await validateScopedGrantForGate({
        organizationId: scope.organizationId,
        accountKey: canonicalAccountKey,
        monthKey,
        baseline,
        scopedAuthorization: input.options.scopedAuthorization,
        estimatedUnits: input.options.estimatedUnits,
        storage: resolvedStorage,
        now,
      });
    } catch {
      return blockedGateResult({
        monthKey: blocking.monthKey,
        committedLocalSpend: blocking.committedLocalSpend,
        protectiveBlockReason: blocking.protectiveBlockReason,
        protectiveBlockedAt: blocking.protectiveBlockedAt,
      });
    }
  }
  return {
    allowed: true,
    reason: null,
    monthKey,
    committedLocalSpend: Math.max(
      current?.committedLocalSpend ?? 0,
      baselineCommittedSpend,
    ),
    protectiveBlockReason: null,
    protectiveBlockedAt: null,
    recordFound: current !== null || accountState !== null || baseline !== null,
  };
}

export function assertGateAllowsOrThrow(
  gate: SeRankingBillingReconciliationGate,
): void {
  if (!gate.allowed) {
    throw new SeRankingCreditExhaustedError(
      gate.reason ??
        "SE Ranking billing reconciliation protective block is active.",
    );
  }
}
