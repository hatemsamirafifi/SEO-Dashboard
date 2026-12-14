/**
 * Historical Phase 4D 528-credit billing recovery module (Phase 4F Task 2).
 *
 * STRICTLY OFFLINE: validates the recorded Phase 4D live pilot artifact
 * (`phase-4d-live-pilot-result.json` — 4 HTTP requests, 528 conservatively
 * committed credits, 0 observed immediate deduction) and imports that
 * committed spend into the durable billing-reconciliation ledger so the
 * account stays protectively blocked until an exact verified reconciliation
 * arrives.
 *
 * Safety contract:
 * - `planHistoricalPhase4dBillingRecovery` is a PURE dry-run planner: it
 *   never touches storage, never issues HTTP requests, and always returns
 *   `applied: false`.
 * - `importHistoricalPhase4dBillingRecovery` defaults to `dryRun: true` and
 *   only writes when BOTH `dryRun: false` AND
 *   `confirmHistoricalImport: true` AND an explicit `storage` (or an
 *   intentionally-resolved R2 CAS binding) is supplied.
 * - The deterministic `reconciliationEventId` makes re-imports idempotent:
 *   the same artifact can never double-charge the 528 committed credits.
 */
import { z } from "zod";
import {
  isUnverifiedBillingIdentityToken,
  resolveSeRankingBillingAccountIdentity,
} from "./account-identity";
import {
  billingReconciliationCacheKey,
  billingReconciliationEventSchema,
  loadBillingReconciliationCas,
  recordSeRankingBillingReconciliationOutcome,
  type BillingReconciliationStorage,
  type SeRankingBillingReconciliationOutcome,
} from "./billing-reconciliation";
import {
  durableCreditLedgerCacheKey,
  recordDurableCommittedHistoricalEntry,
} from "./durable-credit-ledger";

/** Pinned Phase 4D pilot facts (validated, never invented). */
export const PHASE_4D_EXPECTED = {
  mode: "execute_live",
  authorityCredits: 440,
  authorityReservationId: "res_54wsc31j9tp",
  refdomainsCredits: 88,
  refdomainsReservationId: "res_8eft9hgp2as",
  totalCommittedSpend: 528,
  observedImmediateDeduction: 0,
  subscriptionUnitsLeft: 100000,
  subscriptionStatus: "active",
  authorityDispatchedAtUtc: "2026-12-06T22:45:17.208Z",
  lastTraceCompletedAtUtc: "2026-12-06T22:45:23.291Z",
  monthKey: "2026-12",
} as const;

const guardTraceEntrySchema = z.object({
  stage: z.string().min(1),
  endpointKind: z.string().min(1),
  dispatchedAtUtc: z.string().min(1).nullable().optional(),
  completedAtUtc: z.string().min(1).nullable(),
});

const reservationAuditSchema = z.object({
  operation: z.enum(["backlinks_authority", "backlinks_refdomains_count"]),
  reservationId: z.string().min(1),
  estimatedUnits: z.number().int().min(0),
  state: z.string().min(1),
});

const subscriptionSnapshotSchema = z.object({
  status: z.string().min(1),
  units_left: z.number().int().nullable(),
});

export const historicalPhase4dArtifactSchema = z
  .object({
    tool: z.string().min(1).optional(),
    mode: z.literal(PHASE_4D_EXPECTED.mode),
    credentialResolution: z.object({
      source: z.string().min(1),
      fpPrefix: z
        .string()
        .regex(
          /^[0-9a-f]{12}$/u,
          "fpPrefix must be the 12-hex-char fingerprint prefix",
        ),
      matchedActiveBinding: z.string().min(1),
    }),
    guardTrace: z.array(guardTraceEntrySchema).min(4),
    expectedCredits: z.number().int().min(0),
    observedConsumedCredits: z.number().int().nullable(),
    reconciliation: z
      .object({
        reservations: z.array(reservationAuditSchema).min(1),
      })
      .passthrough(),
    subscriptionBefore: subscriptionSnapshotSchema,
    subscriptionAfter: subscriptionSnapshotSchema,
    coverageReport: z.object({
      organizationId: z.string().min(1),
    }),
  })
  .passthrough();

export type HistoricalPhase4dArtifact = z.infer<
  typeof historicalPhase4dArtifactSchema
>;

/**
 * Parse the raw Phase 4D live pilot artifact, tolerating leading non-JSON
 * preamble lines (e.g. `Using secrets defined in .dev.vars`) before the
 * opening `{`. Validates every pinned Phase 4D invariant — the artifact is
 * historical evidence, so the exact credit schedule, reservation ids,
 * balances, and trace window are all pinned.
 */
export function parseHistoricalPhase4dPilotArtifact(
  rawText: string,
): HistoricalPhase4dArtifact {
  const jsonStart = rawText.indexOf("{");
  if (jsonStart < 0) {
    throw new Error(
      "Historical Phase 4D artifact contains no JSON object (no opening '{' found).",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.slice(jsonStart)) as unknown;
  } catch (err) {
    throw new Error(
      `Historical Phase 4D artifact is not parseable JSON after the preamble: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  const artifact = historicalPhase4dArtifactSchema.parse(parsed);
  assertHistoricalPhase4dInvariants(artifact);
  return artifact;
}

function assertHistoricalPhase4dInvariants(
  artifact: HistoricalPhase4dArtifact,
): void {
  const authority = artifact.reconciliation.reservations.find(
    (r) => r.operation === "backlinks_authority",
  );
  const refdomains = artifact.reconciliation.reservations.find(
    (r) => r.operation === "backlinks_refdomains_count",
  );
  if (
    !authority ||
    authority.estimatedUnits !== PHASE_4D_EXPECTED.authorityCredits ||
    authority.reservationId !== PHASE_4D_EXPECTED.authorityReservationId
  ) {
    throw new Error(
      `Historical Phase 4D artifact must contain the backlinks_authority reservation (${PHASE_4D_EXPECTED.authorityCredits} credits, ${PHASE_4D_EXPECTED.authorityReservationId}).`,
    );
  }
  if (
    !refdomains ||
    refdomains.estimatedUnits !== PHASE_4D_EXPECTED.refdomainsCredits ||
    refdomains.reservationId !== PHASE_4D_EXPECTED.refdomainsReservationId
  ) {
    throw new Error(
      `Historical Phase 4D artifact must contain the backlinks_refdomains_count reservation (${PHASE_4D_EXPECTED.refdomainsCredits} credits, ${PHASE_4D_EXPECTED.refdomainsReservationId}).`,
    );
  }
  if (artifact.expectedCredits !== PHASE_4D_EXPECTED.totalCommittedSpend) {
    throw new Error(
      `Historical Phase 4D artifact total must be ${PHASE_4D_EXPECTED.totalCommittedSpend} credits (got ${artifact.expectedCredits}).`,
    );
  }
  if (
    artifact.observedConsumedCredits !==
    PHASE_4D_EXPECTED.observedImmediateDeduction
  ) {
    throw new Error(
      `Historical Phase 4D artifact observed immediate deduction must be ${PHASE_4D_EXPECTED.observedImmediateDeduction} (got ${String(artifact.observedConsumedCredits)}).`,
    );
  }
  if (
    artifact.subscriptionBefore.units_left !==
      PHASE_4D_EXPECTED.subscriptionUnitsLeft ||
    artifact.subscriptionAfter.units_left !==
      PHASE_4D_EXPECTED.subscriptionUnitsLeft
  ) {
    throw new Error(
      `Historical Phase 4D artifact subscription units_left must be ${PHASE_4D_EXPECTED.subscriptionUnitsLeft} both before and after the run.`,
    );
  }
  if (
    artifact.subscriptionAfter.status !== PHASE_4D_EXPECTED.subscriptionStatus
  ) {
    throw new Error(
      `Historical Phase 4D artifact subscription status must be '${PHASE_4D_EXPECTED.subscriptionStatus}' (got '${artifact.subscriptionAfter.status}').`,
    );
  }
  const authorityDispatch = artifact.guardTrace.find(
    (entry) =>
      entry.endpointKind === "backlinks_authority" &&
      entry.stage === "upstream_dispatched" &&
      entry.dispatchedAtUtc === PHASE_4D_EXPECTED.authorityDispatchedAtUtc,
  );
  if (!authorityDispatch) {
    throw new Error(
      `Historical Phase 4D artifact guard trace must contain the authority dispatch at ${PHASE_4D_EXPECTED.authorityDispatchedAtUtc}.`,
    );
  }
  const lastCompletedAt = artifact.guardTrace.at(-1)?.completedAtUtc ?? null;
  if (lastCompletedAt !== PHASE_4D_EXPECTED.lastTraceCompletedAtUtc) {
    throw new Error(
      `Historical Phase 4D artifact guard trace must end at ${PHASE_4D_EXPECTED.lastTraceCompletedAtUtc} (got ${String(lastCompletedAt)}).`,
    );
  }
}

export type HistoricalPhase4dRecoveryPlan = {
  mode: "dry_run";
  applied: false;
  organizationId: string;
  accountKey: string;
  /** How `accountKey` was resolved (canonical billing key, D1 binding, or placeholder). */
  accountKeySource: string;
  monthKey: string;
  /** Deterministic target cache key for the durable reconciliation record. */
  targetKey: string;
  /** Deterministic target cache key for the durable credit-ledger record. */
  creditLedgerKey: string;
  reconciliationEventId: string;
  breakdown: {
    authorityCredits: number;
    refdomainsCredits: number;
    totalCommittedSpend: number;
    observedImmediateDeduction: number;
  };
  expectedClassification: "delayed_metering_pending";
  protectiveBlockPreserved: true;
  liveApiRequestsIssued: 0;
};

export function buildHistoricalPhase4dReconciliationEventId(
  artifact: HistoricalPhase4dArtifact,
): string {
  const sortedReservationIds = artifact.reconciliation.reservations
    .map((r) => r.reservationId)
    .toSorted()
    .join(",");
  const lastCompletedAt = artifact.guardTrace.at(-1)?.completedAtUtc ?? "";
  return `historical-phase-4d:org=${artifact.coverageReport.organizationId}:fp=${artifact.credentialResolution.fpPrefix}:res=${sortedReservationIds}:at=${lastCompletedAt}`;
}

export function deriveHistoricalPhase4dMonthKey(
  artifact: HistoricalPhase4dArtifact,
): string {
  const lastCompletedAt = artifact.guardTrace.at(-1)?.completedAtUtc ?? "";
  const monthKey = lastCompletedAt.slice(0, 7);
  if (!/^\d{4}-\d{2}$/u.test(monthKey)) {
    throw new Error(
      `Cannot derive the Phase 4D month key from the guard trace (last completedAtUtc: ${String(lastCompletedAt)}).`,
    );
  }
  return monthKey;
}

/**
 * Pure dry-run planner over the validated Phase 4D artifact. Touches NO
 * storage, issues NO HTTP requests, and always returns `applied: false`.
 */
export function planHistoricalPhase4dBillingRecovery(input: {
  artifact: HistoricalPhase4dArtifact;
  accountKey: string;
  accountKeySource: string;
}): HistoricalPhase4dRecoveryPlan {
  const organizationId = input.artifact.coverageReport.organizationId;
  const monthKey = deriveHistoricalPhase4dMonthKey(input.artifact);
  return {
    mode: "dry_run",
    applied: false,
    organizationId,
    accountKey: input.accountKey,
    accountKeySource: input.accountKeySource,
    monthKey,
    targetKey: billingReconciliationCacheKey(
      organizationId,
      input.accountKey,
      monthKey,
    ),
    creditLedgerKey: durableCreditLedgerCacheKey(
      organizationId,
      input.accountKey,
      monthKey,
    ),
    reconciliationEventId: buildHistoricalPhase4dReconciliationEventId(
      input.artifact,
    ),
    breakdown: {
      authorityCredits: PHASE_4D_EXPECTED.authorityCredits,
      refdomainsCredits: PHASE_4D_EXPECTED.refdomainsCredits,
      totalCommittedSpend: PHASE_4D_EXPECTED.totalCommittedSpend,
      observedImmediateDeduction: PHASE_4D_EXPECTED.observedImmediateDeduction,
    },
    expectedClassification: "delayed_metering_pending",
    protectiveBlockPreserved: true,
    liveApiRequestsIssued: 0,
  };
}

export type HistoricalPhase4dImportResult =
  | ({
      applied: true;
      plan: HistoricalPhase4dRecoveryPlan;
      creditLedgerCommittedUnits: number;
      creditLedgerReplayed: boolean;
    } & Pick<
      SeRankingBillingReconciliationOutcome,
      "status" | "replayed" | "committedLocalSpend" | "protectiveBlockReason"
    >)
  | { applied: false; plan: HistoricalPhase4dRecoveryPlan; reason: string };

/**
 * Import the historical Phase 4D committed spend (528 credits, 0 observed
 * immediate deduction) into BOTH durable ledgers (`billing-reconciliation` and
 * `durable-credit-ledger`) using canonical billing account identity.
 *
 * Defaults to a dry run (`applied: false`, storage untouched). Real writes
 * require ALL of: `dryRun: false`, `confirmHistoricalImport: true`, a verified
 * non-placeholder account identity, and an explicit `storage` (or an R2 CAS
 * binding when invoked intentionally). Replay is idempotent on both ledgers.
 */
export async function importHistoricalPhase4dBillingRecovery(input: {
  artifact: HistoricalPhase4dArtifact;
  accountKey: string;
  accountKeySource: string;
  billingAccountKey?: string;
  credentialFingerprint?: string;
  dryRun?: boolean;
  confirmHistoricalImport?: boolean;
  storage?: BillingReconciliationStorage;
}): Promise<HistoricalPhase4dImportResult> {
  const effectiveBillingKey = input.billingAccountKey ?? input.accountKey;
  const plan = planHistoricalPhase4dBillingRecovery({
    artifact: input.artifact,
    accountKey: effectiveBillingKey,
    accountKeySource: input.accountKeySource,
  });

  if ((input.dryRun ?? true) || input.confirmHistoricalImport !== true) {
    return {
      applied: false,
      plan,
      reason:
        (input.dryRun ?? true)
          ? "dry_run_default_no_storage_touched"
          : "confirmHistoricalImport_not_true",
    };
  }

  if (isUnverifiedBillingIdentityToken(effectiveBillingKey)) {
    return {
      applied: false,
      plan,
      reason: "unverified_account_identity_refused",
    };
  }

  const identity = await resolveSeRankingBillingAccountIdentity({
    billingAccountKey: input.billingAccountKey,
    accountKey: input.accountKey,
    credentialFingerprint: input.credentialFingerprint,
  });

  const storage =
    input.storage ?? (await loadBillingReconciliationCas()) ?? null;
  if (!storage) {
    return {
      applied: false,
      plan,
      reason: "no_durable_storage_explicit_seam_or_r2_binding_required",
    };
  }

  const event = billingReconciliationEventSchema.parse({
    organizationId: plan.organizationId,
    accountKey: identity.billingAccountKey,
    billingAccountKey: identity.billingAccountKey,
    credentialFingerprint: identity.credentialFingerprint ?? undefined,
    monthKey: plan.monthKey,
    reconciliationEventId: plan.reconciliationEventId,
    expectedCommittedSpend: plan.breakdown.totalCommittedSpend,
    observedConsumed: plan.breakdown.observedImmediateDeduction,
    subscriptionStatus: input.artifact.subscriptionAfter.status as "active",
  });
  const outcome = await recordSeRankingBillingReconciliationOutcome({
    ...event,
    storage,
  });
  const ledgerEntry = await recordDurableCommittedHistoricalEntry({
    organizationId: plan.organizationId,
    accountKey: identity.billingAccountKey,
    billingAccountKey: identity.billingAccountKey,
    monthKey: plan.monthKey,
    reservationId: plan.reconciliationEventId,
    operation: "backlinks_authority+backlinks_refdomains_count",
    committedUnits: plan.breakdown.totalCommittedSpend,
    dispatchedAt: PHASE_4D_EXPECTED.authorityDispatchedAtUtc,
    settledAt: PHASE_4D_EXPECTED.lastTraceCompletedAtUtc,
    storage,
  });
  return {
    applied: true,
    plan,
    status: outcome.status,
    replayed: outcome.replayed,
    committedLocalSpend: outcome.committedLocalSpend,
    protectiveBlockReason: outcome.protectiveBlockReason,
    creditLedgerCommittedUnits: ledgerEntry.committedUnits,
    creditLedgerReplayed: ledgerEntry.replayed,
  };
}
