import type {
  KgrConfidence,
  KgrCountProvenance,
  KgrStatus,
} from "@/shared/kgr";

export type BrightDataOperationType =
  | "kgr_allintitle_count"
  | "connection_test";

export type BrightDataMode = "on_demand" | "cache_only";

/**
 * Maximum age for verified Bright Data free-tier allowance evidence
 * (operator Control Panel screenshot). Older evidence fails closed.
 */
export const BRIGHTDATA_ALLOWANCE_MAX_AGE_MS = 30 * 86_400_000; // 30 days

/**
 * Maximum age for a fresh, non-billable live account check (Control Panel /
 * API connection test). An older live check fails closed: provider-side
 * quota, zone, and overage configuration may have changed since.
 */
export const BRIGHTDATA_LIVE_CHECK_MAX_AGE_MS = 7 * 86_400_000; // 7 days

export type BrightDataBillingReconciliationStatus =
  | "pending"
  | "verified"
  | "discrepancy"
  | "unknown";

export type BrightDataQuotaResetPeriod =
  | "monthly_calendar"
  | "billing_cycle"
  | "unknown";

export type BrightDataPaidOverageEvidenceStatus =
  | "unverified"
  | "notify_only_risk"
  | "hard_cap_verified";

export type BrightDataKgrSettings = {
  enabled: boolean;
  zone: string;
  mode: BrightDataMode;
  cacheTtlSeconds: number;
  dailyRequestLimit: number;
  monthlyRequestLimit: number;
  maxOutboundAttemptsPerDay: number;
  maxBatchSize: number;
  automaticRetries: false;
  automaticFallback: false;
  /** OpenSEO local policy metadata only — never satisfies paidOveragePreventionVerified. */
  paidOverageProhibited: true;
  /** Operator-verified provider-side paid overage & auto-recharge prevention (a notification-only spend limit is NOT a hard cap). */
  paidOveragePreventionVerified: boolean;
  samCacheOnly: true;
  verifiedFreeAllowance: number | null;
  billingReconciliationStatus: BrightDataBillingReconciliationStatus;
  lastValidatedAt: string | null;
  freeCreditEvidenceNote: string | null;
  /** Total provider-side free allowance for the month (e.g. 5000). Fail-closed: unknown blocks activation. */
  totalMonthlyFreeAllowance: number | null;
  /** Consumption already confirmed against the provider since the quota period started (e.g. 8). Fail-closed: unknown blocks activation. */
  previouslyConfirmedConsumption: number | null;
  /** Usage consumed outside OpenSEO since the last verification — reduces the shared remaining pool. */
  sharedExternalUsage: number;
  /** When the provider resets the free quota. Fail-closed: unknown or missing blocks activation. */
  quotaResetPeriod: BrightDataQuotaResetPeriod;
  /** ISO timestamp when the provider quota resets; must be in the future. */
  quotaResetAt: string | null;
  /** Hard-cap evidence for paid overage prevention. The operator checkbox alone NEVER satisfies this. */
  paidOverageEvidenceStatus: BrightDataPaidOverageEvidenceStatus;
  /** Human note describing the verified hard-cap evidence (required when status is hard_cap_verified). */
  paidOverageEvidenceNote: string | null;
  /** Timestamp of the last non-billable live Control Panel/API account check. */
  lastLiveCheckAt: string | null;
  /** Whether the last live check confirmed the SERP zone is active. */
  lastLiveCheckZoneActive: boolean;
  /** Provider usage-limit bust action observed at the last live check. `notify` is NOT a hard cap. */
  lastLiveCheckBustAction: string | null;
  /** Account balance observed at the last live check. */
  lastLiveCheckBalance: number | null;
};

export const DEFAULT_BRIGHTDATA_KGR_SETTINGS: BrightDataKgrSettings = {
  enabled: false,
  zone: "",
  mode: "on_demand",
  cacheTtlSeconds: 2_592_000, // 30 days
  dailyRequestLimit: 100,
  monthlyRequestLimit: 3000,
  maxOutboundAttemptsPerDay: 120,
  maxBatchSize: 25,
  automaticRetries: false,
  automaticFallback: false,
  paidOverageProhibited: true,
  paidOveragePreventionVerified: false,
  samCacheOnly: true,
  verifiedFreeAllowance: null,
  billingReconciliationStatus: "pending",
  lastValidatedAt: null,
  freeCreditEvidenceNote: null,
  totalMonthlyFreeAllowance: null,
  previouslyConfirmedConsumption: null,
  sharedExternalUsage: 0,
  quotaResetPeriod: "unknown",
  quotaResetAt: null,
  paidOverageEvidenceStatus: "unverified",
  paidOverageEvidenceNote: null,
  lastLiveCheckAt: null,
  lastLiveCheckZoneActive: false,
  lastLiveCheckBustAction: null,
  lastLiveCheckBalance: null,
};

export type KgrCountFetchInput = {
  keyword: string;
  countryCode: string;
  locationCode: number;
  languageCode: string;
};

export type KgrCountFetchResult = {
  status: KgrStatus;
  allintitleCount: number | null;
  confidence: KgrConfidence;
  httpStatus: number | null;
  provenance: KgrCountProvenance | null;
  reason: string | null;
  billableLikely: boolean;
  nonChargeEvidence: boolean;
  responseBytes: number;
};

export interface KgrCountProvider {
  readonly id: string;
  readonly supportsAllintitle: boolean;
  fetchAllintitleCount(input: KgrCountFetchInput): Promise<KgrCountFetchResult>;
}

export type BrightDataReservationStatus =
  | "reserved"
  | "committed"
  | "released"
  | "uncertain"
  | "reconciled";

export type BrightDataUsageStatus =
  | "success"
  | "cache_hit"
  | "failed"
  | "uncertain"
  | "reconciled";

export type BrightDataQuotaReservation = {
  id: string;
  organizationId: string;
  accountHash: string;
  projectId: string | null;
  operationType: BrightDataOperationType;
  reservedUnits: number;
  verifiedUnits: number | null;
  outboundAttempts: number;
  status: BrightDataReservationStatus;
  requestFingerprint: string;
  confirmationToken: string | null;
  cacheKey: string | null;
  errorMessage: string | null;
  dayKey: string;
  monthKey: string;
  expiresAt: string;
  createdAt: string;
  updatedAt?: string;
};

export type BrightDataTelemetrySnapshot = {
  attemptedRequests: number;
  validatedRequests: number;
  upstreamRequests: number;
  billableRequests: number;
  successfulDeliveries: number;
  logicalLookups: number;
  cacheHits: number;
  avoidedRequests: number;
  observedUnits: number;
  reservedUnits: number;
  uncertainUnits: number;
};

export type BrightDataUsageEvent = {
  id: string;
  organizationId: string;
  accountHash: string;
  projectId: string | null;
  reservationId: string | null;
  operationType: BrightDataOperationType;
  cacheHit: boolean;
  attemptedRequests: number;
  validatedRequests: number;
  upstreamRequests: number;
  billableRequests: number;
  successfulDeliveries: number;
  logicalLookups: number;
  avoidedRequests: number;
  observedUnits: number;
  reservedUnits: number;
  uncertainUnits: number;
  status: BrightDataUsageStatus;
  summary: string;
  dayKey: string;
  monthKey: string;
  createdAt: string;
};

export type BrightDataSpendBucket = {
  dailySpent: number;
  dailyReserved: number;
  dailyUncertain: number;
  dailyOutboundAttempts: number;
  monthlySpent: number;
  monthlyReserved: number;
  monthlyUncertain: number;
};

export type BrightDataAccountAndOrgSpend = {
  account: BrightDataSpendBucket;
  organization: BrightDataSpendBucket;
  telemetry: BrightDataTelemetrySnapshot;
};

export type BrightDataConnectionTestResult = {
  ok: boolean;
  zone: string;
  zoneActive: boolean;
  zoneType: string | null;
  dataFormat: string | null;
  ipsPolicy: string[];
  securityWarning: string | null;
  usageLimitBustAction: string | null;
  usageLimitValue: number | null;
  usageLimitUnit: string | null;
  usageLimitCycle: string | null;
  balanceSnapshot: {
    balance: number | null;
    credit: number | null;
    prepayment: number | null;
    pendingCosts: number | null;
  } | null;
  reqsSerpBillableToday: number | null;
  paidOverageRisk: boolean;
  /** Explicit warning when the provider limit is notification-only. */
  paidOverageRiskNote: string | null;
  message: string;
  checkedAt: string;
};
