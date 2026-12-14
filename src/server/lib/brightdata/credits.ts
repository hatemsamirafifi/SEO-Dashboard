/* eslint-disable eslint/max-lines */
import { createHash } from "node:crypto";
import type { KgrStatus } from "@/shared/kgr";
import {
  acquireBrightDataRateSlot,
  consumeBrightDataConfirmationTokenRow,
  getBrightDataDayKey,
  getBrightDataMonthKey,
  getBrightDataSpendFromStore,
  insertBrightDataConfirmationTokenRow,
  insertBrightDataUsageEventRow,
  listBrightDataUncertainReservationsFromStore,
  listBrightDataUsageEventsFromStore,
  reserveBrightDataReservationAtomic,
  resetBrightDataMemoryStoreForTests,
  updateBrightDataReservationRow,
} from "./quotaRepository";
import {
  BRIGHTDATA_ALLOWANCE_MAX_AGE_MS,
  BRIGHTDATA_LIVE_CHECK_MAX_AGE_MS,
  type BrightDataAccountAndOrgSpend,
  type BrightDataKgrSettings,
  type BrightDataOperationType,
  type BrightDataQuotaReservation,
  type BrightDataUsageEvent,
} from "./types";

const TOKEN_TTL_MS = 10 * 60 * 1000;
const RATE_MIN_SPACING_MS = 1000;

const inFlightRequests = new Map<string, Promise<unknown>>();
const reservationLocks = new Map<string, Promise<unknown>>();

export function buildBrightDataAccountHash(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 32);
}

export function computeBrightDataRequestHash(
  input: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex")
    .slice(0, 32);
}

export class BrightDataQuotaError extends Error {
  readonly code: KgrStatus;
  constructor(code: KgrStatus, message: string) {
    super(message);
    this.name = "BrightDataQuotaError";
    this.code = code;
  }
}

/**
 * Post-acknowledgement hardening gates: the operator checkbox alone NEVER
 * satisfies paid overage protection. Verified hard-cap evidence, a fresh
 * non-billable live account check (active zone, non-notify bust action),
 * complete & consistent quota fields, and a known future reset schedule are
 * all required. Returns the first blocking gate, or null when all pass.
 */
function evaluateBrightDataHardeningGates(input: {
  settings: BrightDataKgrSettings;
  nowMs: number;
}): { status: KgrStatus; reason: string } | null {
  const { settings, nowMs } = input;

  if (settings.paidOverageEvidenceStatus !== "hard_cap_verified") {
    return {
      status: "BILLING_UNCERTAIN",
      reason: `Paid overage hard-cap evidence status is '${settings.paidOverageEvidenceStatus}' (must be 'hard_cap_verified'); the operator checkbox alone is not sufficient.`,
    };
  }
  if (!settings.paidOverageEvidenceNote?.trim()) {
    return {
      status: "BILLING_UNCERTAIN",
      reason:
        "Paid overage hard-cap evidence note is missing (describe the verified provider-side cap).",
    };
  }
  const lastLiveCheckMs = settings.lastLiveCheckAt
    ? Date.parse(settings.lastLiveCheckAt)
    : Number.NaN;
  if (
    !settings.lastLiveCheckAt ||
    !Number.isFinite(lastLiveCheckMs) ||
    nowMs - lastLiveCheckMs > BRIGHTDATA_LIVE_CHECK_MAX_AGE_MS
  ) {
    return {
      status: "BILLING_UNCERTAIN",
      reason:
        "Fresh non-billable live account check is missing or older than 7 days.",
    };
  }
  if (!settings.lastLiveCheckZoneActive) {
    return {
      status: "BILLING_UNCERTAIN",
      reason:
        "Last live account check did not confirm the SERP zone is active.",
    };
  }
  if (settings.lastLiveCheckBustAction === "notify") {
    return {
      status: "BILLING_UNCERTAIN",
      reason:
        "Provider usage-limit bust action is 'notify': a $10/mo notification limit is NOT a hard spending cap and cannot prevent paid overage.",
    };
  }

  // Complete & consistent quota fields: confirmed consumption plus the
  // verified remaining balance must fit inside the total free allowance.
  if (
    settings.totalMonthlyFreeAllowance === null ||
    !Number.isFinite(settings.totalMonthlyFreeAllowance) ||
    settings.totalMonthlyFreeAllowance <= 0
  ) {
    return {
      status: "BILLING_UNCERTAIN",
      reason: "Total monthly free allowance is unknown or zero.",
    };
  }
  if (
    settings.previouslyConfirmedConsumption === null ||
    !Number.isFinite(settings.previouslyConfirmedConsumption) ||
    settings.previouslyConfirmedConsumption < 0
  ) {
    return {
      status: "BILLING_UNCERTAIN",
      reason: "Previously confirmed consumption is unknown or negative.",
    };
  }
  if (
    settings.verifiedFreeAllowance === null ||
    !Number.isFinite(settings.verifiedFreeAllowance) ||
    settings.verifiedFreeAllowance <= 0
  ) {
    return {
      status: "BILLING_UNCERTAIN",
      reason: "Last verified remaining free balance is unknown or zero.",
    };
  }
  if (
    settings.previouslyConfirmedConsumption + settings.verifiedFreeAllowance >
    settings.totalMonthlyFreeAllowance
  ) {
    return {
      status: "BILLING_UNCERTAIN",
      reason:
        "Quota fields are inconsistent: previously confirmed consumption + verified remaining balance exceed the total monthly free allowance.",
    };
  }

  // Known & future reset schedule: an unknown or already-past reset means the
  // free-pool math above cannot be trusted for the rest of the period.
  if (settings.quotaResetPeriod === "unknown") {
    return {
      status: "BILLING_UNCERTAIN",
      reason: "Quota reset period is unknown.",
    };
  }
  const quotaResetMs = settings.quotaResetAt
    ? Date.parse(settings.quotaResetAt)
    : Number.NaN;
  if (
    !settings.quotaResetAt ||
    !Number.isFinite(quotaResetMs) ||
    quotaResetMs <= nowMs
  ) {
    return {
      status: "BILLING_UNCERTAIN",
      reason:
        "Quota reset timestamp is missing, unparseable, or not in the future.",
    };
  }

  return null;
}

export function evaluateBrightDataActivationGates(input: {
  apiKey: string | null | undefined;
  settings: BrightDataKgrSettings;
  spend?: BrightDataAccountAndOrgSpend;
  requiredUnits?: number;
  nowMs?: number;
}):
  | { ok: true; effectiveMonthlyLimit: number }
  | { ok: false; status: KgrStatus; reason: string } {
  const {
    apiKey,
    settings,
    spend,
    requiredUnits = 1,
    nowMs = Date.now(),
  } = input;

  if (!settings.enabled) {
    return {
      ok: false,
      status: "PROVIDER_DISABLED",
      reason: "Bright Data KGR provider is disabled.",
    };
  }
  if (!apiKey || !apiKey.trim() || !settings.zone.trim()) {
    return {
      ok: false,
      status: "AUTH_REQUIRED",
      reason: "Bright Data API token and SERP zone must both be configured.",
    };
  }
  if (settings.mode === "cache_only") {
    return {
      ok: false,
      status: "PROVIDER_DISABLED",
      reason: "Bright Data is configured in Cache Only mode.",
    };
  }
  if (!settings.paidOveragePreventionVerified) {
    return {
      ok: false,
      status: "BILLING_UNCERTAIN",
      reason:
        "Provider-side paid overage and auto-recharge prevention is not verified (a notification-only spend limit is not a hard cap).",
    };
  }
  const lastValidatedMs = settings.lastValidatedAt
    ? Date.parse(settings.lastValidatedAt)
    : Number.NaN;
  if (
    !settings.lastValidatedAt ||
    !Number.isFinite(lastValidatedMs) ||
    nowMs - lastValidatedMs > BRIGHTDATA_ALLOWANCE_MAX_AGE_MS
  ) {
    return {
      ok: false,
      status: "BILLING_UNCERTAIN",
      reason:
        "Verified Bright Data free-tier allowance evidence is missing or stale (>30 days old).",
    };
  }
  if (
    settings.verifiedFreeAllowance === null ||
    !Number.isFinite(settings.verifiedFreeAllowance) ||
    settings.verifiedFreeAllowance <= 0
  ) {
    return {
      ok: false,
      status: "BILLING_UNCERTAIN",
      reason: "Verified Bright Data free-tier allowance is unknown or zero.",
    };
  }
  if (settings.billingReconciliationStatus !== "verified") {
    return {
      ok: false,
      status: "BILLING_UNCERTAIN",
      reason: `Billing reconciliation status is '${settings.billingReconciliationStatus}' (must be 'verified').`,
    };
  }

  // The operator checkbox alone NEVER satisfies paid overage protection.
  const hardeningBlock = evaluateBrightDataHardeningGates({ settings, nowMs });
  if (hardeningBlock) {
    return { ok: false, ...hardeningBlock };
  }

  // Remaining capacity accounts strictly for usage outside OpenSEO since the
  // last verification: the shared free pool shrinks, never the local cap.
  const sharedExternalUsage = Number.isFinite(settings.sharedExternalUsage)
    ? Math.max(0, settings.sharedExternalUsage)
    : 0;
  const remainingPool = Math.max(
    0,
    settings.verifiedFreeAllowance - sharedExternalUsage,
  );
  const effectiveMonthlyLimit = Math.min(
    settings.monthlyRequestLimit,
    remainingPool,
  );

  if (spend) {
    if (spend.account.monthlyUncertain > 0) {
      return {
        ok: false,
        status: "BILLING_UNCERTAIN",
        reason: "Account has un-reconciled uncertain Bright Data charges.",
      };
    }
    const dailyUsed = spend.account.dailySpent + spend.account.dailyReserved;
    const monthlyUsed =
      spend.account.monthlySpent + spend.account.monthlyReserved;
    if (
      spend.account.dailyOutboundAttempts + requiredUnits >
        settings.maxOutboundAttemptsPerDay ||
      dailyUsed + requiredUnits > settings.dailyRequestLimit ||
      monthlyUsed + requiredUnits > effectiveMonthlyLimit
    ) {
      return {
        ok: false,
        status: "BUDGET_EXHAUSTED",
        reason:
          "Bright Data daily, monthly, outbound attempt, or verified free-pool limit reached.",
      };
    }
  }

  return { ok: true, effectiveMonthlyLimit };
}

async function runSerializedByAccount<T>(
  accountHash: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = reservationLocks.get(accountHash) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(
    () => undefined,
    () => undefined,
  );
  reservationLocks.set(accountHash, cleanup);
  try {
    return await next;
  } finally {
    if (reservationLocks.get(accountHash) === cleanup) {
      reservationLocks.delete(accountHash);
    }
  }
}

export async function getBrightDataSpendAsync(input: {
  organizationId: string;
  accountHash: string;
  now?: Date;
}): Promise<BrightDataAccountAndOrgSpend> {
  return getBrightDataSpendFromStore(input);
}

export async function getBrightDataUsageHistory(
  organizationId: string,
  limit = 20,
): Promise<BrightDataUsageEvent[]> {
  return listBrightDataUsageEventsFromStore(organizationId, limit);
}

export async function getBrightDataUncertainReservations(
  organizationId: string,
  limit = 20,
): Promise<BrightDataQuotaReservation[]> {
  return listBrightDataUncertainReservationsFromStore(organizationId, limit);
}

export async function recordBrightDataCacheHitEvent(input: {
  organizationId: string;
  accountHash: string;
  projectId?: string | null;
  summary: string;
}): Promise<void> {
  const now = new Date();
  await insertBrightDataUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.organizationId,
    accountHash: input.accountHash,
    projectId: input.projectId ?? null,
    reservationId: null,
    operationType: "kgr_allintitle_count",
    cacheHit: true,
    attemptedRequests: 0,
    validatedRequests: 0,
    upstreamRequests: 0,
    billableRequests: 0,
    successfulDeliveries: 0,
    logicalLookups: 1,
    avoidedRequests: 1,
    observedUnits: 0,
    reservedUnits: 0,
    uncertainUnits: 0,
    status: "cache_hit",
    summary: input.summary,
    dayKey: getBrightDataDayKey(now),
    monthKey: getBrightDataMonthKey(now),
    createdAt: now.toISOString(),
  });
}

export async function recordBrightDataValidationRejectedEvent(input: {
  organizationId: string;
  accountHash: string;
  projectId?: string | null;
  summary: string;
}): Promise<void> {
  const now = new Date();
  await insertBrightDataUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.organizationId,
    accountHash: input.accountHash,
    projectId: input.projectId ?? null,
    reservationId: null,
    operationType: "kgr_allintitle_count",
    cacheHit: false,
    attemptedRequests: 1,
    validatedRequests: 0,
    upstreamRequests: 0,
    billableRequests: 0,
    successfulDeliveries: 0,
    logicalLookups: 1,
    avoidedRequests: 1,
    observedUnits: 0,
    reservedUnits: 0,
    uncertainUnits: 0,
    status: "failed",
    summary: input.summary,
    dayKey: getBrightDataDayKey(now),
    monthKey: getBrightDataMonthKey(now),
    createdAt: now.toISOString(),
  });
}

export async function reserveBrightDataCredits(input: {
  organizationId: string;
  projectId: string | null;
  accountHash: string;
  apiKey: string | null | undefined;
  settings: BrightDataKgrSettings;
  requestFingerprint: string;
  confirmationToken?: string | null;
  cacheKey?: string | null;
  units?: number;
}): Promise<BrightDataQuotaReservation> {
  const units = input.units ?? 1;
  if (units !== 1) {
    throw new BrightDataQuotaError(
      "BUDGET_EXHAUSTED",
      "Each Bright Data KGR request is restricted to 1 unit.",
    );
  }

  return runSerializedByAccount(input.accountHash, async () => {
    const spend = await getBrightDataSpendFromStore({
      organizationId: input.organizationId,
      accountHash: input.accountHash,
    });
    const gate = evaluateBrightDataActivationGates({
      apiKey: input.apiKey,
      settings: input.settings,
      spend,
      requiredUnits: units,
    });
    if (!gate.ok) {
      throw new BrightDataQuotaError(gate.status, gate.reason);
    }

    const now = new Date();
    const row: BrightDataQuotaReservation = {
      id: crypto.randomUUID(),
      organizationId: input.organizationId,
      accountHash: input.accountHash,
      projectId: input.projectId,
      operationType: "kgr_allintitle_count",
      reservedUnits: units,
      verifiedUnits: null,
      outboundAttempts: 1,
      status: "reserved",
      requestFingerprint: input.requestFingerprint,
      confirmationToken: input.confirmationToken ?? null,
      cacheKey: input.cacheKey ?? null,
      errorMessage: null,
      dayKey: getBrightDataDayKey(now),
      monthKey: getBrightDataMonthKey(now),
      expiresAt: new Date(now.getTime() + 120_000).toISOString(),
      createdAt: now.toISOString(),
    };

    const reserved = await reserveBrightDataReservationAtomic({
      row,
      dailyLimit: input.settings.dailyRequestLimit,
      monthlyLimit: gate.effectiveMonthlyLimit,
      maxOutboundAttemptsPerDay: input.settings.maxOutboundAttemptsPerDay,
    });

    if (!reserved.ok) {
      throw new BrightDataQuotaError(
        reserved.reason,
        reserved.reason === "BILLING_UNCERTAIN"
          ? "Account has un-reconciled uncertain charges."
          : "Bright Data daily, monthly, outbound attempt, or verified free-pool cap exceeded.",
      );
    }

    return row;
  });
}

export async function commitBrightDataReservation(input: {
  reservation: BrightDataQuotaReservation;
  summary: string;
}): Promise<void> {
  const now = new Date();
  await updateBrightDataReservationRow({
    id: input.reservation.id,
    status: "committed",
    verifiedUnits: input.reservation.reservedUnits,
  });
  await insertBrightDataUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.reservation.organizationId,
    accountHash: input.reservation.accountHash,
    projectId: input.reservation.projectId,
    reservationId: input.reservation.id,
    operationType: input.reservation.operationType,
    cacheHit: false,
    attemptedRequests: 1,
    validatedRequests: 1,
    upstreamRequests: 1,
    billableRequests: 1,
    successfulDeliveries: 1,
    logicalLookups: 1,
    avoidedRequests: 0,
    observedUnits: input.reservation.reservedUnits,
    reservedUnits: input.reservation.reservedUnits,
    uncertainUnits: 0,
    status: "success",
    summary: input.summary,
    dayKey: input.reservation.dayKey,
    monthKey: input.reservation.monthKey,
    createdAt: now.toISOString(),
  });
}

export async function markBrightDataReservationUncertain(input: {
  reservation: BrightDataQuotaReservation;
  errorMessage: string;
  summary: string;
}): Promise<void> {
  const now = new Date();
  await updateBrightDataReservationRow({
    id: input.reservation.id,
    status: "uncertain",
    verifiedUnits: input.reservation.reservedUnits,
    errorMessage: input.errorMessage,
  });
  await insertBrightDataUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.reservation.organizationId,
    accountHash: input.reservation.accountHash,
    projectId: input.reservation.projectId,
    reservationId: input.reservation.id,
    operationType: input.reservation.operationType,
    cacheHit: false,
    attemptedRequests: 1,
    validatedRequests: 1,
    upstreamRequests: 1,
    billableRequests: 0,
    successfulDeliveries: 0,
    logicalLookups: 1,
    avoidedRequests: 0,
    observedUnits: 0,
    reservedUnits: input.reservation.reservedUnits,
    uncertainUnits: input.reservation.reservedUnits,
    status: "uncertain",
    summary: input.summary,
    dayKey: input.reservation.dayKey,
    monthKey: input.reservation.monthKey,
    createdAt: now.toISOString(),
  });
}

export async function releaseBrightDataReservation(input: {
  reservation: BrightDataQuotaReservation;
  reason: string;
}): Promise<void> {
  const now = new Date();
  await updateBrightDataReservationRow({
    id: input.reservation.id,
    status: "released",
    verifiedUnits: 0,
    errorMessage: input.reason,
  });
  await insertBrightDataUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.reservation.organizationId,
    accountHash: input.reservation.accountHash,
    projectId: input.reservation.projectId,
    reservationId: input.reservation.id,
    operationType: input.reservation.operationType,
    cacheHit: false,
    attemptedRequests: 1,
    validatedRequests: 1,
    upstreamRequests: 1,
    billableRequests: 0,
    successfulDeliveries: 0,
    logicalLookups: 1,
    avoidedRequests: 0,
    observedUnits: 0,
    reservedUnits: 0,
    uncertainUnits: 0,
    status: "failed",
    summary: input.reason,
    dayKey: input.reservation.dayKey,
    monthKey: input.reservation.monthKey,
    createdAt: now.toISOString(),
  });
}

export async function reconcileBrightDataUncertainReservation(input: {
  reservation: BrightDataQuotaReservation;
  verifiedUnits: number;
  auditNote: string;
}): Promise<void> {
  const now = new Date();
  await updateBrightDataReservationRow({
    id: input.reservation.id,
    status: "reconciled",
    verifiedUnits: input.verifiedUnits,
    errorMessage: input.auditNote,
  });
  await insertBrightDataUsageEventRow({
    id: crypto.randomUUID(),
    organizationId: input.reservation.organizationId,
    accountHash: input.reservation.accountHash,
    projectId: input.reservation.projectId,
    reservationId: input.reservation.id,
    operationType: input.reservation.operationType,
    cacheHit: false,
    attemptedRequests: 0,
    validatedRequests: 0,
    upstreamRequests: 0,
    billableRequests: input.verifiedUnits > 0 ? 1 : 0,
    successfulDeliveries: 0,
    logicalLookups: 0,
    avoidedRequests: 0,
    observedUnits: input.verifiedUnits,
    reservedUnits: input.reservation.reservedUnits,
    uncertainUnits: 0,
    status: "reconciled",
    summary: input.auditNote,
    dayKey: input.reservation.dayKey,
    monthKey: input.reservation.monthKey,
    createdAt: now.toISOString(),
  });
}

export async function issueBrightDataConfirmationToken(input: {
  organizationId: string;
  projectId: string;
  accountHash: string;
  operationType: BrightDataOperationType;
  requestHash: string;
  estimatedCost: number;
}): Promise<string> {
  const now = new Date();
  const token = crypto.randomUUID();
  await insertBrightDataConfirmationTokenRow({
    token,
    organizationId: input.organizationId,
    projectId: input.projectId,
    accountHash: input.accountHash,
    operationType: input.operationType,
    requestHash: input.requestHash,
    estimatedCost: input.estimatedCost,
    expiresAt: new Date(now.getTime() + TOKEN_TTL_MS).toISOString(),
    createdAt: now.toISOString(),
  });
  return token;
}

export async function verifyAndConsumeBrightDataConfirmationToken(input: {
  token: string;
  organizationId: string;
  projectId: string;
  accountHash: string;
  operationType: BrightDataOperationType;
  requestHash: string;
}): Promise<boolean> {
  return consumeBrightDataConfirmationTokenRow({
    ...input,
    nowIso: new Date().toISOString(),
  });
}

export function deduplicateBrightDataRequest<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const existing = inFlightRequests.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = fn().finally(() => {
    if (inFlightRequests.get(key) === promise) {
      inFlightRequests.delete(key);
    }
  });
  inFlightRequests.set(key, promise);
  return promise;
}

export async function enforceBrightDataRateSpacing(
  accountHash: string,
  endpoint = "request",
  minSpacingMs = RATE_MIN_SPACING_MS,
): Promise<void> {
  const waitMs = await acquireBrightDataRateSlot(
    accountHash,
    endpoint,
    minSpacingMs,
  );
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

export { resetBrightDataMemoryStoreForTests };
