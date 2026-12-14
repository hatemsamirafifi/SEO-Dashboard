/**
 * Conservative aggregate balance baseline for SE Ranking billing.
 *
 * The provider dashboard is the only authority for the live aggregate balance
 * (e.g. `units_left: 99372` after `628` consumed from a `100000` allowance).
 * This module stores an operator-authorized baseline and derives conservative
 * policy from it:
 * - `628` aggregate consumption is kept as the monthly-cap floor even when
 *   only `528` is locally committed and `100` remains uncertain.
 * - The `100` baseline-covered uncertain units are already inside the
 *   provider's remaining balance, so they must never be subtracted a second
 *   time from `units_left`.
 * - New post-baseline holds are NOT covered by the baseline and remain fully
 *   deducted from `units_left`.
 * - Unknown attribution is a first-class state and never resolves the
 *   historical uncertainty.
 * - The protective block stays active unless an explicit operator-authorized
 *   conservative resumption is recorded, and any drift below the expected
 *   post-baseline balance fails closed immediately.
 */
import { z } from "zod";
import { legacyTruncatedSha256Key } from "./account-identity";
import {
  CONCURRENT_ACTIVITY_STATUSES,
  type ConcurrentActivityStatus,
} from "./billing-reconciliation-schemas";
import { SeRankingCreditExhaustedError } from "./errors";

export const AGGREGATE_BALANCE_BASELINE_CAS_ATTEMPTS = 6;

/** Deterministic legacy 32-char uncertain reservation covered by the baseline. */
export const AGGREGATE_BASELINE_HISTORICAL_UNCERTAIN_RESERVATION_ID =
  "dres_850dongy75tmxd84ueg";

const isoTimestampSchema = z
  .string()
  .min(1)
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}$/u.test(value) || Number.isFinite(Date.parse(value)),
    {
      message: "observedAt must be a YYYY-MM-DD date or ISO-8601 timestamp",
    },
  );

export const observedAtPrecisionSchema = z.enum([
  "date_only_exact_time_unknown",
  "exact_iso_timestamp",
]);

/**
 * Operator-provided evidence. Strongly validated so an incomplete or
 * self-contradictory baseline can never be adopted.
 */
export const aggregateBalanceBaselineSchema = z.object({
  providerRemainingBalance: z.number().int().min(0),
  initialAllowance: z.number().int().min(0),
  aggregateProviderConsumption: z.number().int().min(0),
  historicalCommittedSpend: z.number().int().min(0),
  historicalUncertainAttribution: z.number().int().min(0),
  attributionStatus: z.enum(CONCURRENT_ACTIVITY_STATUSES),
  historicalAttributionResolved: z.boolean(),
  baselineCoveredUncertainReservationIds: z.array(z.string().min(1)),
  baselineCoveredUncertainUnits: z.number().int().min(0),
  source: z.literal("user_provided_dashboard_evidence"),
  observedAt: isoTimestampSchema,
  observedAtPrecision: observedAtPrecisionSchema.default("exact_iso_timestamp"),
  observedAtNote: z.string().min(1).optional(),
  /** Optional known trial/subscription expiration date or ISO timestamp (e.g. `"2026-12-17"`). */
  subscriptionExpiresAt: z
    .string()
    .min(1)
    .refine(
      (value) =>
        /^\d{4}-\d{2}-\d{2}(?:[ T].*)?$/u.test(value) &&
        Number.isFinite(
          Date.parse(
            value.includes("T") || value.includes(" ")
              ? value.replace(" ", "T")
              : `${value}T00:00:00Z`,
          ),
        ),
      {
        message: "subscriptionExpiresAt must be a valid date or ISO timestamp",
      },
    )
    .optional(),
  operatorAuthorized: z.boolean(),
  policyMode: z.enum([
    "protective_block_retained",
    "conservative_baseline_resumption",
  ]),
  protectiveBlockRetained: z.boolean(),
  /**
   * `true` only when the historical uncertain units have been ESTABLISHED as
   * already included in the observed provider balance. Until that is proven the
   * conservative default is `false`, which keeps the uncertain units as a
   * safety buffer against `units_left` instead of assuming they are covered.
   */
  baselineUncertainIncludedInBalance: z.boolean().default(false),
});

export type AggregateBalanceBaseline = z.infer<
  typeof aggregateBalanceBaselineSchema
>;

function addBaselineIssue(
  ctx: z.RefinementCtx,
  path: string,
  message: string,
): void {
  ctx.addIssue({ code: "custom", path: [path], message });
}

function expectedProtectiveBlockRetained(baseline: {
  policyMode: AggregateBalanceBaseline["policyMode"];
  operatorAuthorized: boolean;
}): boolean {
  return !(
    baseline.policyMode === "conservative_baseline_resumption" &&
    baseline.operatorAuthorized
  );
}

/**
 * Shared consistency refinement applied to BOTH operator input and persisted
 * records, so a corrupt stored baseline can never be treated as valid evidence.
 */
function refineAggregateBaselineConsistency(
  baseline: AggregateBalanceBaseline,
  ctx: z.RefinementCtx,
): void {
  if (
    baseline.initialAllowance - baseline.providerRemainingBalance !==
    baseline.aggregateProviderConsumption
  ) {
    addBaselineIssue(
      ctx,
      "aggregateProviderConsumption",
      "initialAllowance - providerRemainingBalance must equal aggregateProviderConsumption",
    );
  }
  if (
    baseline.historicalCommittedSpend +
      baseline.historicalUncertainAttribution !==
    baseline.aggregateProviderConsumption
  ) {
    addBaselineIssue(
      ctx,
      "aggregateProviderConsumption",
      "historicalCommittedSpend + historicalUncertainAttribution must equal aggregateProviderConsumption",
    );
  }
  if (baseline.baselineUncertainIncludedInBalance) {
    // Defense in depth: an explicitly "included" baseline must prove that the
    // uncertain units really are inside the observed provider balance.
    if (
      baseline.historicalCommittedSpend +
        baseline.historicalUncertainAttribution >
      baseline.aggregateProviderConsumption
    ) {
      addBaselineIssue(
        ctx,
        "baselineUncertainIncludedInBalance",
        "baselineUncertainIncludedInBalance=true requires historicalCommittedSpend + historicalUncertainAttribution <= aggregateProviderConsumption",
      );
    }
  }
  if (
    baseline.attributionStatus === "unknown" &&
    baseline.historicalAttributionResolved
  ) {
    addBaselineIssue(
      ctx,
      "historicalAttributionResolved",
      "unknown attribution can never be marked resolved",
    );
  }
  if (
    baseline.baselineCoveredUncertainUnits >
    baseline.historicalUncertainAttribution
  ) {
    addBaselineIssue(
      ctx,
      "baselineCoveredUncertainUnits",
      "baseline-covered uncertain units cannot exceed historicalUncertainAttribution",
    );
  }
  if (
    baseline.baselineCoveredUncertainUnits > 0 &&
    baseline.baselineCoveredUncertainReservationIds.length === 0
  ) {
    addBaselineIssue(
      ctx,
      "baselineCoveredUncertainReservationIds",
      "covered uncertain units require at least one covered reservation id",
    );
  }
  if (
    baseline.policyMode === "conservative_baseline_resumption" &&
    !baseline.operatorAuthorized
  ) {
    addBaselineIssue(
      ctx,
      "operatorAuthorized",
      "conservative_baseline_resumption requires operatorAuthorized=true",
    );
  }
  const expectedRetained = expectedProtectiveBlockRetained(baseline);
  if (baseline.protectiveBlockRetained !== expectedRetained) {
    addBaselineIssue(
      ctx,
      "protectiveBlockRetained",
      `protectiveBlockRetained must be ${String(expectedRetained)}`,
    );
  }
  if (baseline.observedAtPrecision === "date_only_exact_time_unknown") {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(baseline.observedAt)) {
      addBaselineIssue(
        ctx,
        "observedAt",
        "date_only_exact_time_unknown requires a YYYY-MM-DD observedAt date",
      );
    }
    if (!baseline.observedAtNote) {
      addBaselineIssue(
        ctx,
        "observedAtNote",
        "date_only_exact_time_unknown requires observedAtNote",
      );
    }
  }
}

/** Operator input is stricter than the persisted representation. */
export const operatorAggregateBalanceBaselineSchema =
  aggregateBalanceBaselineSchema.superRefine(
    refineAggregateBaselineConsistency,
  );

/** Append-only post-baseline dashboard observation record (never overwrites original baseline). */
export const aggregateBalanceObservationSchema = z
  .object({
    observationEventId: z.string().min(1),
    observedAt: isoTimestampSchema,
    observedAtPrecision: observedAtPrecisionSchema.default(
      "exact_iso_timestamp",
    ),
    observedAtNote: z.string().min(1).optional(),
    source: z.literal("user_provided_dashboard_evidence"),
    previousBalance: z.number().int().min(0),
    observedRemainingBalance: z.number().int().min(0),
    incrementalObservedDeduction: z.number().int().min(0),
    aggregateObservedConsumption: z.number().int().min(0),
    reconciledReservationIds: z.array(z.string().min(1)),
    reconciledPostBaselineUnits: z.number().int().min(0),
    historicalCommittedSpend: z.number().int().min(0),
    historicalUncertainAttribution: z.number().int().min(0),
    conservativeSafetyBuffer: z.number().int().min(0),
    conservativeAvailableBalance: z.number().int().min(0),
    arithmeticDiscrepancy: z.literal(0),
    externalActivityStatus: z.enum(CONCURRENT_ACTIVITY_STATUSES),
    historicalAttributionResolved: z.boolean(),
    recordedAt: z.string().min(1),
  })
  .superRefine((obs, ctx) => {
    if (obs.observedAtPrecision === "date_only_exact_time_unknown") {
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(obs.observedAt)) {
        addBaselineIssue(
          ctx,
          "observedAt",
          "date_only_exact_time_unknown requires YYYY-MM-DD observedAt",
        );
      }
      if (!obs.observedAtNote) {
        addBaselineIssue(
          ctx,
          "observedAtNote",
          "date_only_exact_time_unknown requires observedAtNote",
        );
      }
    }
  });

export type AggregateBalanceObservation = z.infer<
  typeof aggregateBalanceObservationSchema
>;

/** Persisted representation adds scope, replay identity, drift state, and append-only observation history. */
export const storedAggregateBalanceBaselineSchema =
  aggregateBalanceBaselineSchema
    .extend({
      organizationId: z.string().min(1),
      accountKey: z.string().min(1),
      monthKey: z.string().regex(/^\d{4}-\d{2}$/u),
      baselineReconciliationEventId: z.string().min(1),
      driftDiscrepancy: z.boolean().default(false),
      lastDriftObservedUnitsLeft: z.number().int().nullable().default(null),
      balanceObservations: z
        .array(aggregateBalanceObservationSchema)
        .default([]),
    })
    .superRefine(refineAggregateBaselineConsistency);

export type StoredAggregateBalanceBaseline = z.infer<
  typeof storedAggregateBalanceBaselineSchema
>;

export function latestObservedProviderBalance(
  baseline: AggregateBalanceBaseline | StoredAggregateBalanceBaseline,
): number {
  if (
    "balanceObservations" in baseline &&
    baseline.balanceObservations.length > 0
  ) {
    return baseline.balanceObservations[baseline.balanceObservations.length - 1]
      .observedRemainingBalance;
  }
  return baseline.providerRemainingBalance;
}

export function aggregateBaselineReconciliationEventId(input: {
  organizationId: string;
  accountKey: string;
  monthKey: string;
  baseline: AggregateBalanceBaseline;
}): string {
  const covered = [...input.baseline.baselineCoveredUncertainReservationIds]
    .toSorted()
    .join(",");
  return `aggregate-baseline:org=${input.organizationId}:acct=${input.accountKey}:month=${input.monthKey}:consumption=${input.baseline.aggregateProviderConsumption}:committed=${input.baseline.historicalCommittedSpend}:uncertain=${input.baseline.historicalUncertainAttribution}:covered=${covered}:at=${input.baseline.observedAt}`;
}

export type AggregateBaselineConsolidationInput = {
  canonicalAccountKey: string;
  /** Locally committed spend under the canonical 64-char key (e.g. 528). */
  canonicalCommittedUnits: number;
  /** Deterministic 32-char shadow of the canonical key. */
  legacyShadowAccountKey: string;
  /** Uncertain reservations recorded under the legacy 32-char shadow. */
  legacyUncertainReservations: ReadonlyArray<{
    reservationId: string;
    estimatedUnits: number;
  }>;
  /** Separate historical keys that MUST stay isolated and untouched. */
  unrelatedAccountKeys: ReadonlyArray<string>;
  initialAllowance: number;
  providerRemainingBalance: number;
  observedAt: string;
  observedAtPrecision?: z.infer<typeof observedAtPrecisionSchema>;
  observedAtNote?: string;
  operatorAuthorized?: boolean;
  policyMode?: AggregateBalanceBaseline["policyMode"];
  /** Optional known trial/subscription expiration date or ISO timestamp (e.g. `"2026-12-17"`). */
  subscriptionExpiresAt?: string;
  /**
   * Only set `true` when the historical uncertain units are PROVEN to already
   * be inside `providerRemainingBalance` (e.g. `initialAllowance -
   * providerRemainingBalance === historicalCommittedSpend +
   * historicalUncertainAttribution`). Conservative default: `false`.
   */
  baselineUncertainIncludedInBalance?: boolean;
};

export type AggregateBaselineConsolidation = {
  baseline: AggregateBalanceBaseline;
  /** `historicalCommittedSpend + historicalUncertainAttribution`, counted once. */
  consolidatedAggregateConsumption: number;
  /** Keys proven unrelated; never aliased, merged, or revoked. */
  excludedAccountKeys: string[];
};

function assertUnrelatedKeysIsolated(
  input: AggregateBaselineConsolidationInput,
): void {
  for (const key of input.unrelatedAccountKeys) {
    if (
      key === input.canonicalAccountKey ||
      key === input.legacyShadowAccountKey
    ) {
      throw new SeRankingCreditExhaustedError(
        `Aggregate baseline consolidation refused: unrelated key '${key}' collides with the canonical or legacy-shadow billing key and must stay isolated.`,
      );
    }
  }
}

/**
 * Consolidate the canonical 64-char committed spend and the legacy 32-char
 * uncertain attribution into one exact aggregate total with zero double-count.
 *
 * The legacy shadow is only accepted when it is the deterministic truncation of
 * the canonical key, so an unrelated historical key can never be aliased in.
 */
export function consolidateAggregateBalanceBaseline(
  input: AggregateBaselineConsolidationInput,
): AggregateBaselineConsolidation {
  const expectedLegacyShadow = legacyTruncatedSha256Key(
    input.canonicalAccountKey,
  );
  if (
    expectedLegacyShadow === null ||
    expectedLegacyShadow !== input.legacyShadowAccountKey
  ) {
    throw new SeRankingCreditExhaustedError(
      `Aggregate baseline consolidation refused: legacy shadow '${input.legacyShadowAccountKey}' is not the deterministic 32-char truncation of canonical key '${input.canonicalAccountKey}'.`,
    );
  }
  assertUnrelatedKeysIsolated(input);
  const reservationIds = input.legacyUncertainReservations.map(
    (entry) => entry.reservationId,
  );
  if (new Set(reservationIds).size !== reservationIds.length) {
    throw new SeRankingCreditExhaustedError(
      "Aggregate baseline consolidation refused: duplicate uncertain reservation ids would double-count uncertain units.",
    );
  }
  const uncertainUnits = input.legacyUncertainReservations.reduce(
    (sum, entry) => sum + entry.estimatedUnits,
    0,
  );
  const aggregateProviderConsumption =
    input.canonicalCommittedUnits + uncertainUnits;
  const policyMode = input.policyMode ?? "protective_block_retained";
  const operatorAuthorized = input.operatorAuthorized === true;
  const baseline = operatorAggregateBalanceBaselineSchema.parse({
    providerRemainingBalance: input.providerRemainingBalance,
    initialAllowance: input.initialAllowance,
    aggregateProviderConsumption,
    historicalCommittedSpend: input.canonicalCommittedUnits,
    historicalUncertainAttribution: uncertainUnits,
    attributionStatus: "unknown" satisfies ConcurrentActivityStatus,
    historicalAttributionResolved: false,
    baselineCoveredUncertainReservationIds: reservationIds.toSorted(),
    baselineCoveredUncertainUnits: uncertainUnits,
    source: "user_provided_dashboard_evidence",
    observedAt: input.observedAt,
    observedAtPrecision: input.observedAtPrecision ?? "exact_iso_timestamp",
    ...(input.observedAtNote !== undefined
      ? { observedAtNote: input.observedAtNote }
      : {}),
    ...(input.subscriptionExpiresAt !== undefined
      ? { subscriptionExpiresAt: input.subscriptionExpiresAt }
      : {}),
    operatorAuthorized,
    policyMode,
    protectiveBlockRetained: expectedProtectiveBlockRetained({
      policyMode,
      operatorAuthorized,
    }),
    baselineUncertainIncludedInBalance:
      input.baselineUncertainIncludedInBalance ?? false,
  });
  return {
    baseline,
    consolidatedAggregateConsumption: aggregateProviderConsumption,
    excludedAccountKeys: [...input.unrelatedAccountKeys],
  };
}
