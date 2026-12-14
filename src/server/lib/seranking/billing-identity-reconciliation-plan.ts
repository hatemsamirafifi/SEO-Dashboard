/**
 * Phase 5C — Read-Only Legacy Billing Identity Dry-Run Reconciliation Planner.
 *
 * Inspects canonical 64-char SHA-256 billing records alongside any deterministic
 * legacy 32-char SHA-256 shadow records in read-only mode (`dryRunOnly: true`),
 * producing a structured reconciliation plan without deleting, rewriting, or
 * merging any active R2 objects or clearing any protective block.
 */
import { z } from "zod";
import { legacyTruncatedSha256Key } from "./account-identity";
import { readBillingAccountState } from "./billing-account-state";
import {
  billingReconciliationCacheKey,
  type BillingReconciliationStorage,
} from "./billing-reconciliation";
import { billingReconciliationRecordSchema } from "./billing-reconciliation-schemas";
import {
  durableCreditLedgerCacheKey,
  durableCreditLedgerRecordSchema,
  durableLedgerUsage,
  type DurableCreditLedgerReservation,
} from "./durable-credit-ledger-schema";

export type HistoricalLedgerDryRunPlan = {
  dryRunOnly: true;
  mutatedActiveStorage: false;
  clearedProtectiveBlock: false;
  organizationId: string;
  canonicalAccountKey: string;
  truncatedLegacyAccountKey: string | null;
  monthKey: string;
  canonicalRecordSummary: {
    reconciliationPresent: boolean;
    committedLocalSpend: number;
    protectiveBlockActive: boolean;
    ledgerPresent: boolean;
    ledgerCommittedUnits: number;
    ledgerUnresolvedUnits: number;
    reservationIds: string[];
  };
  truncatedLegacySummary: {
    reconciliationPresent: boolean;
    accountStatePresent: boolean;
    ledgerPresent: boolean;
    blockedMonths: string[];
    unresolvedUnitsByMonth: Record<string, number>;
    splitReservations: DurableCreditLedgerReservation[];
  };
  consolidatedTotalsWithoutDoubleCount: {
    committedSpendFloor: number;
    unresolvedUnits: number;
    totalExposureUnits: number;
    protectiveBlockActive: boolean;
  };
  requiresActiveStorageRepair: boolean;
  recommendedSteps: string[];
};

async function readAccountSlice(
  organizationId: string,
  accountKey: string,
  monthKey: string,
  storage: BillingReconciliationStorage,
) {
  const [reconRaw, state, ledgerRaw] = await Promise.all([
    storage.getCachedWithEtag(
      billingReconciliationCacheKey(organizationId, accountKey, monthKey),
    ),
    readBillingAccountState({
      organizationId,
      billingAccountKey: accountKey,
      storage,
    }),
    storage.getCachedWithEtag(
      durableCreditLedgerCacheKey(organizationId, accountKey, monthKey),
    ),
  ]);
  const recon = reconRaw.data
    ? billingReconciliationRecordSchema.parse(reconRaw.data)
    : null;
  const ledger = ledgerRaw.data
    ? durableCreditLedgerRecordSchema.parse(ledgerRaw.data)
    : null;
  return { recon, state, ledger };
}

type AccountSliceResult = Awaited<ReturnType<typeof readAccountSlice>>;

function summarizeConsolidatedTotals(params: {
  organizationId: string;
  canonicalAccountKey: string;
  monthKey: string;
  canonical: AccountSliceResult;
  legacy: AccountSliceResult | null;
}) {
  const { organizationId, canonicalAccountKey, monthKey, canonical, legacy } =
    params;
  const usage64 = canonical.ledger
    ? durableLedgerUsage(canonical.ledger)
    : null;
  const seenIds = new Set(
    canonical.ledger?.reservations.map((r) => r.reservationId) ?? [],
  );
  const splitReservations = (legacy?.ledger?.reservations ?? []).filter(
    (r) => !seenIds.has(r.reservationId),
  );
  const splitUnresolvedUnits = splitReservations
    .filter((r) => r.status === "dispatched" || r.status === "uncertain")
    .reduce((sum, r) => sum + r.estimatedUnits, 0);

  const canonicalCommitted = Math.max(
    canonical.recon?.committedLocalSpend ?? 0,
    usage64?.committedUnits ?? 0,
    canonical.state?.committedSpendByMonth[monthKey] ?? 0,
  );
  const legacyCommitted = legacy?.ledger
    ? durableLedgerUsage(legacy.ledger).committedUnits
    : 0;
  const committedFloor = Math.max(canonicalCommitted, legacyCommitted);

  const canonicalUnresolved =
    (usage64?.activeReservedUnits ?? 0) +
    (usage64?.dispatchedUnits ?? 0) +
    (usage64?.uncertainUnits ?? 0);
  const unresolvedUnits = canonicalUnresolved + splitUnresolvedUnits;

  const protectiveBlockActive =
    Boolean(canonical.recon?.protectiveBlockReason) ||
    Object.keys(canonical.state?.blockedMonths ?? {}).length > 0 ||
    Object.keys(legacy?.state?.blockedMonths ?? {}).length > 0;

  const requiresRepair =
    legacy !== null &&
    (legacy.recon !== null || legacy.state !== null || legacy.ledger !== null);

  const recommendedSteps = requiresRepair
    ? [
        `Copy unresolved reservation(s) [${splitReservations.map((r) => r.reservationId).join(", ")}] under idempotent ETag-CAS into ${durableCreditLedgerCacheKey(organizationId, canonicalAccountKey, monthKey)} without overwriting existing rows or clearing uncertain exposure (such as dres_850dongy75tmxd84ueg without provider usage proof).`,
        `Sync canonical committedSpendByMonth[${monthKey}]=${committedFloor} and unresolvedUnitsByMonth[${monthKey}]=${unresolvedUnits} in billing-account-state while retaining blockedMonths[${monthKey}] intact.`,
        "Preserve or explicitly tombstone legacy 32-char R2 keys only during an operator-approved maintenance window (zero runtime risk now because legacy32 shadow reads already inherit blocks & unresolved exposure fail-closed).",
      ]
    : ["No truncated 32-char billing records exist; no repair needed."];

  return {
    usage64,
    splitReservations,
    committedFloor,
    canonicalUnresolved,
    unresolvedUnits,
    protectiveBlockActive,
    requiresRepair,
    recommendedSteps,
  };
}

/**
 * Generates an idempotent read-only dry-run plan reconciling a 64-char SHA-256
 * billing account with its pre-fix 32-char truncated shadow (if present).
 * Never mutates storage.
 */
export async function buildHistoricalBillingIdentityDryRunPlan(input: {
  organizationId: string;
  canonicalAccountKey: string;
  monthKey: string;
  storage: BillingReconciliationStorage;
}): Promise<HistoricalLedgerDryRunPlan> {
  const organizationId = z.string().min(1).parse(input.organizationId);
  const canonicalAccountKey = z
    .string()
    .min(1)
    .parse(input.canonicalAccountKey);
  const monthKey = z
    .string()
    .regex(/^\d{4}-\d{2}$/u)
    .parse(input.monthKey);
  const legacyKey = legacyTruncatedSha256Key(canonicalAccountKey);

  const canonical = await readAccountSlice(
    organizationId,
    canonicalAccountKey,
    monthKey,
    input.storage,
  );
  const hasDistinctLegacy = Boolean(
    legacyKey && legacyKey !== canonicalAccountKey,
  );
  const legacy =
    hasDistinctLegacy && legacyKey
      ? await readAccountSlice(
          organizationId,
          legacyKey,
          monthKey,
          input.storage,
        )
      : null;

  const s = summarizeConsolidatedTotals({
    organizationId,
    canonicalAccountKey,
    monthKey,
    canonical,
    legacy,
  });

  return {
    dryRunOnly: true,
    mutatedActiveStorage: false,
    clearedProtectiveBlock: false,
    organizationId,
    canonicalAccountKey,
    truncatedLegacyAccountKey: legacyKey,
    monthKey,
    canonicalRecordSummary: {
      reconciliationPresent: canonical.recon !== null,
      committedLocalSpend: canonical.recon?.committedLocalSpend ?? 0,
      protectiveBlockActive: Boolean(canonical.recon?.protectiveBlockReason),
      ledgerPresent: canonical.ledger !== null,
      ledgerCommittedUnits: s.usage64?.committedUnits ?? 0,
      ledgerUnresolvedUnits: s.canonicalUnresolved,
      reservationIds:
        canonical.ledger?.reservations.map((r) => r.reservationId) ?? [],
    },
    truncatedLegacySummary: {
      reconciliationPresent: legacy?.recon !== null,
      accountStatePresent: legacy?.state !== null,
      ledgerPresent: legacy?.ledger !== null,
      blockedMonths: Object.keys(legacy?.state?.blockedMonths ?? {}),
      unresolvedUnitsByMonth: legacy?.state?.unresolvedUnitsByMonth ?? {},
      splitReservations: s.splitReservations,
    },
    consolidatedTotalsWithoutDoubleCount: {
      committedSpendFloor: s.committedFloor,
      unresolvedUnits: s.unresolvedUnits,
      totalExposureUnits: s.committedFloor + s.unresolvedUnits,
      protectiveBlockActive: s.protectiveBlockActive,
    },
    requiresActiveStorageRepair: s.requiresRepair,
    recommendedSteps: s.recommendedSteps,
  };
}
