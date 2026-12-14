import {
  computeKeywordPlannerCloudProjectQuotaKey,
  type KeywordPlannerUsageEvent,
  KeywordPlannerQuotaError,
} from "./types";
import {
  buildKeywordPlannerCloudLedgerKey,
  emptyLedgerBucket,
  keywordPlannerDayKey,
  keywordPlannerMonthKey,
  mutateLedger,
  pushLedgerEvent,
  type LedgerInFlight,
  type LedgerState,
} from "./ledger-core";

export type SettleResult =
  | { ok: true }
  | { ok: false; reason: "ALREADY_SETTLED" };

/** Explicit split of one reservation's reserved operations. The remainder
 *  (operationsReserved − committed − uncertain) is implicitly released. */
export type KeywordPlannerPartialSettlement = {
  operationsCommitted: number;
  operationsUncertain: number;
};

export type SettleAction = "commit" | "release" | "uncertain" | "partial";

function actionBuckets(
  entry: LedgerInFlight,
  action: SettleAction,
  split: KeywordPlannerPartialSettlement,
): Array<{
  operations: number;
  committed: number;
  uncertain: number;
  status: "committed" | "uncertain" | "released";
}> {
  if (action === "commit") {
    return [
      {
        operations: entry.operationsReserved,
        committed: entry.operationsReserved,
        uncertain: 0,
        status: "committed",
      },
    ];
  }
  if (action === "uncertain") {
    return [
      {
        operations: entry.operationsReserved,
        committed: 0,
        uncertain: entry.operationsReserved,
        status: "uncertain",
      },
    ];
  }
  if (action === "release") {
    return [
      {
        operations: entry.operationsReserved,
        committed: 0,
        uncertain: 0,
        status: "released",
      },
    ];
  }
  const committed = Math.max(0, Math.round(split.operationsCommitted));
  const uncertain = Math.max(0, Math.round(split.operationsUncertain));
  const released = entry.operationsReserved - committed - uncertain;
  if (committed + uncertain > entry.operationsReserved) {
    throw new KeywordPlannerQuotaError(
      "Keyword Planner partial settlement exceeds the reserved operation count.",
    );
  }
  const buckets: Array<{
    operations: number;
    committed: number;
    uncertain: number;
    status: "committed" | "uncertain" | "released";
  }> = [];
  if (committed > 0)
    buckets.push({
      operations: committed,
      committed,
      uncertain: 0,
      status: "committed",
    });
  if (uncertain > 0)
    buckets.push({
      operations: uncertain,
      committed: 0,
      uncertain,
      status: "uncertain",
    });
  if (released > 0)
    buckets.push({
      operations: released,
      committed: 0,
      uncertain: 0,
      status: "released",
    });
  return buckets;
}

function applySettlement(input: {
  state: LedgerState;
  entry: LedgerInFlight;
  now: Date;
  action: SettleAction;
  split: KeywordPlannerPartialSettlement;
  summary: string;
}): void {
  const { state, entry, now, action, split, summary } = input;
  const dayKey = keywordPlannerDayKey(now);
  const monthKey = keywordPlannerMonthKey(now);
  const daily = state.daily[dayKey] ?? emptyLedgerBucket();
  const monthly = state.monthly[monthKey] ?? emptyLedgerBucket();
  delete state.inFlight[entry.reservationId];
  const buckets = actionBuckets(entry, action, split);
  for (const bucket of buckets) {
    if (bucket.committed > 0) {
      daily.operations += bucket.committed;
      monthly.operations += bucket.committed;
    }
    if (bucket.uncertain > 0) {
      daily.uncertainOperations += bucket.uncertain;
      monthly.uncertainOperations += bucket.uncertain;
    }
  }
  state.daily[dayKey] = daily;
  state.monthly[monthKey] = monthly;
  for (const bucket of buckets) {
    const status: KeywordPlannerUsageEvent["status"] =
      bucket.status === "committed"
        ? "committed"
        : bucket.status === "uncertain"
          ? "uncertain"
          : "released";
    pushLedgerEvent(state, {
      timestamp: now.toISOString(),
      organizationId: entry.organizationId,
      projectId: entry.projectId,
      operationType: entry.operationType,
      status,
      operationsReserved: bucket.operations,
      operationsCommitted:
        bucket.status === "committed" ? bucket.operations : 0,
      keywordCount: entry.keywordCount,
      summary,
      authContextHash: entry.authContextHash,
      cloudProjectContext: entry.cloudProjectContext,
    });
  }
}

export async function settleBothLedgers(input: {
  accountHash: string;
  reservationId: string;
  cloudProjectContext?: string;
  now: Date;
  summary: string;
  action: SettleAction;
  split: KeywordPlannerPartialSettlement;
}): Promise<SettleResult> {
  const mutated = await mutateLedger<{
    result: SettleResult;
    cloudProjectContext: string;
  }>({
    accountHash: input.accountHash,
    now: input.now,
    mutation: (state) => {
      const entry = state.inFlight[input.reservationId];
      if (!entry || entry.status !== "reserved") {
        return {
          state,
          result: {
            result: { ok: false, reason: "ALREADY_SETTLED" },
            cloudProjectContext: "",
          },
        };
      }
      applySettlement({
        state,
        entry,
        now: input.now,
        action: input.action,
        split: input.split,
        summary: input.summary,
      });
      return {
        state,
        result: {
          result: { ok: true },
          cloudProjectContext: entry.cloudProjectContext,
        },
      };
    },
  });
  const customerResult = mutated.result;
  let cloudProjectContext: string | null = mutated.cloudProjectContext;
  if (cloudProjectContext === null || cloudProjectContext === "") {
    cloudProjectContext = input.cloudProjectContext ?? null;
  }
  if (cloudProjectContext !== null && cloudProjectContext !== "") {
    const cloudQuotaKey =
      await computeKeywordPlannerCloudProjectQuotaKey(cloudProjectContext);
    await mutateLedger<void>({
      accountHash: cloudQuotaKey,
      ledgerKey: buildKeywordPlannerCloudLedgerKey(cloudQuotaKey),
      now: input.now,
      mutation: (state) => {
        const entry = state.inFlight[input.reservationId];
        if (!entry || entry.status !== "reserved") {
          return { state, result: undefined };
        }
        applySettlement({
          state,
          entry,
          now: input.now,
          action: input.action,
          split: input.split,
          summary: input.summary,
        });
        return { state, result: undefined };
      },
    });
  }
  return customerResult;
}
