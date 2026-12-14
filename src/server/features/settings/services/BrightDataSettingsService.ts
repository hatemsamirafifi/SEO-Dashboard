/* eslint-disable eslint/max-lines */
import { z } from "zod";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import { AppError } from "@/server/lib/errors";
import { SeoProviderSettingsRepository } from "@/server/features/settings/repositories/SeoProviderSettingsRepository";
import {
  decryptSerpApiKey,
  encryptSerpApiKey,
  maskSerpApiKey,
} from "@/server/features/settings/serpProviderCrypto";
import { testBrightDataAccountConnection } from "@/server/lib/brightdata/provider";
import {
  buildBrightDataAccountHash,
  getBrightDataSpendAsync,
  getBrightDataUncertainReservations,
  getBrightDataUsageHistory,
} from "@/server/lib/brightdata/credits";
import {
  BRIGHTDATA_ALLOWANCE_MAX_AGE_MS,
  BRIGHTDATA_LIVE_CHECK_MAX_AGE_MS,
  DEFAULT_BRIGHTDATA_KGR_SETTINGS,
  type BrightDataBillingReconciliationStatus,
  type BrightDataConnectionTestResult,
  type BrightDataKgrSettings,
  type BrightDataMode,
  type BrightDataPaidOverageEvidenceStatus,
  type BrightDataQuotaResetPeriod,
  type BrightDataQuotaReservation,
  type BrightDataSpendBucket,
  type BrightDataTelemetrySnapshot,
  type BrightDataUsageEvent,
} from "@/server/lib/brightdata/types";

export type BrightDataConfigSource =
  | "project"
  | "organization"
  | "environment"
  | "none";

const storedPayloadSchema = z.object({
  apiKey: z.string().min(1),
  settings: z
    .object({
      enabled: z.boolean().optional(),
      zone: z.string().optional(),
      mode: z.enum(["on_demand", "cache_only"]).optional(),
      cacheTtlSeconds: z.number().optional(),
      dailyRequestLimit: z.number().optional(),
      monthlyRequestLimit: z.number().optional(),
      maxOutboundAttemptsPerDay: z.number().optional(),
      maxBatchSize: z.number().optional(),
      verifiedFreeAllowance: z.number().nullable().optional(),
      paidOveragePreventionVerified: z.boolean().optional(),
      billingReconciliationStatus: z
        .enum(["pending", "verified", "discrepancy", "unknown"])
        .optional(),
      lastValidatedAt: z.string().nullable().optional(),
      freeCreditEvidenceNote: z.string().nullable().optional(),
      totalMonthlyFreeAllowance: z.number().nullable().optional(),
      previouslyConfirmedConsumption: z.number().nullable().optional(),
      sharedExternalUsage: z.number().optional(),
      quotaResetPeriod: z
        .enum(["monthly_calendar", "billing_cycle", "unknown"])
        .optional(),
      quotaResetAt: z.string().nullable().optional(),
      paidOverageEvidenceStatus: z
        .enum(["unverified", "notify_only_risk", "hard_cap_verified"])
        .optional(),
      paidOverageEvidenceNote: z.string().nullable().optional(),
      lastLiveCheckAt: z.string().nullable().optional(),
      lastLiveCheckZoneActive: z.boolean().optional(),
      lastLiveCheckBustAction: z.string().nullable().optional(),
      lastLiveCheckBalance: z.number().nullable().optional(),
    })
    .optional(),
});

type StoredBrightDataCredentials = z.infer<typeof storedPayloadSchema>;

function parseStoredPayload(decrypted: string): StoredBrightDataCredentials {
  try {
    const parsed = storedPayloadSchema.safeParse(JSON.parse(decrypted));
    if (parsed.success) return parsed.data;
  } catch {
    // legacy plain key fallback
  }
  return { apiKey: decrypted };
}

export async function encryptBrightDataCredentials(
  data: StoredBrightDataCredentials,
): Promise<string | null> {
  return encryptSerpApiKey("brightdata", JSON.stringify(data));
}

export async function decryptBrightDataCredentials(
  ciphertext: string | null | undefined,
): Promise<StoredBrightDataCredentials | null> {
  if (!ciphertext) return null;
  const decrypted = await decryptSerpApiKey("brightdata", ciphertext);
  return decrypted ? parseStoredPayload(decrypted) : null;
}

/** Merges the fail-closed hardening fields (quota, overage evidence, live-check snapshot). */
function mergeBrightDataHardeningFields(
  stored?: StoredBrightDataCredentials["settings"],
): Pick<
  BrightDataKgrSettings,
  | "totalMonthlyFreeAllowance"
  | "previouslyConfirmedConsumption"
  | "sharedExternalUsage"
  | "quotaResetPeriod"
  | "quotaResetAt"
  | "paidOverageEvidenceStatus"
  | "paidOverageEvidenceNote"
  | "lastLiveCheckAt"
  | "lastLiveCheckZoneActive"
  | "lastLiveCheckBustAction"
  | "lastLiveCheckBalance"
> {
  return {
    totalMonthlyFreeAllowance: stored?.totalMonthlyFreeAllowance ?? null,
    previouslyConfirmedConsumption:
      stored?.previouslyConfirmedConsumption ?? null,
    sharedExternalUsage: Math.max(
      0,
      Number.isFinite(stored?.sharedExternalUsage)
        ? (stored?.sharedExternalUsage ?? 0)
        : 0,
    ),
    quotaResetPeriod:
      stored?.quotaResetPeriod ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.quotaResetPeriod,
    quotaResetAt: stored?.quotaResetAt ?? null,
    paidOverageEvidenceStatus:
      stored?.paidOverageEvidenceStatus ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.paidOverageEvidenceStatus,
    paidOverageEvidenceNote: stored?.paidOverageEvidenceNote ?? null,
    lastLiveCheckAt: stored?.lastLiveCheckAt ?? null,
    lastLiveCheckZoneActive:
      stored?.lastLiveCheckZoneActive ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.lastLiveCheckZoneActive,
    lastLiveCheckBustAction: stored?.lastLiveCheckBustAction ?? null,
    lastLiveCheckBalance: stored?.lastLiveCheckBalance ?? null,
  };
}

function mergeBrightDataSettings(
  stored?: StoredBrightDataCredentials["settings"],
  enabledOverride?: boolean,
): BrightDataKgrSettings {
  return {
    ...DEFAULT_BRIGHTDATA_KGR_SETTINGS,
    enabled:
      enabledOverride ??
      stored?.enabled ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.enabled,
    zone: stored?.zone ?? DEFAULT_BRIGHTDATA_KGR_SETTINGS.zone,
    mode: stored?.mode ?? DEFAULT_BRIGHTDATA_KGR_SETTINGS.mode,
    cacheTtlSeconds:
      stored?.cacheTtlSeconds ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.cacheTtlSeconds,
    dailyRequestLimit:
      stored?.dailyRequestLimit ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.dailyRequestLimit,
    monthlyRequestLimit:
      stored?.monthlyRequestLimit ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.monthlyRequestLimit,
    maxOutboundAttemptsPerDay:
      stored?.maxOutboundAttemptsPerDay ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.maxOutboundAttemptsPerDay,
    maxBatchSize:
      stored?.maxBatchSize ?? DEFAULT_BRIGHTDATA_KGR_SETTINGS.maxBatchSize,
    automaticRetries: false,
    automaticFallback: false,
    paidOverageProhibited: true,
    paidOveragePreventionVerified:
      stored?.paidOveragePreventionVerified ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.paidOveragePreventionVerified,
    samCacheOnly: true,
    verifiedFreeAllowance: stored?.verifiedFreeAllowance ?? null,
    billingReconciliationStatus:
      stored?.billingReconciliationStatus ??
      DEFAULT_BRIGHTDATA_KGR_SETTINGS.billingReconciliationStatus,
    lastValidatedAt: stored?.lastValidatedAt ?? null,
    freeCreditEvidenceNote: stored?.freeCreditEvidenceNote ?? null,
    ...mergeBrightDataHardeningFields(stored),
  };
}

export type EffectiveBrightDataConfig = {
  provider: "brightdata";
  configured: boolean;
  source: BrightDataConfigSource;
  apiKey?: string;
  settings: BrightDataKgrSettings;
};

export async function resolveEffectiveBrightDataConfig(input: {
  organizationId: string;
  projectId?: string;
}): Promise<EffectiveBrightDataConfig> {
  if (input.projectId) {
    const projRow =
      await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        "brightdata",
      );
    if (projRow) {
      const creds = await decryptBrightDataCredentials(
        projRow.credentialsCiphertext,
      );
      const settings = mergeBrightDataSettings(
        creds?.settings,
        Boolean(projRow.enabled),
      );
      if (creds?.apiKey) {
        return {
          provider: "brightdata",
          configured: true,
          source: "project",
          apiKey: creds.apiKey,
          settings,
        };
      }
    }
  }

  const orgRow =
    await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
      input.organizationId,
      "brightdata",
    );
  if (orgRow) {
    const creds = await decryptBrightDataCredentials(
      orgRow.credentialsCiphertext,
    );
    const settings = mergeBrightDataSettings(
      creds?.settings,
      Boolean(orgRow.enabled),
    );
    if (creds?.apiKey) {
      return {
        provider: "brightdata",
        configured: true,
        source: "organization",
        apiKey: creds.apiKey,
        settings,
      };
    }
  }

  const envKey = await getOptionalEnvValue("BRIGHTDATA_API_KEY");
  const envZone = await getOptionalEnvValue("BRIGHTDATA_SERP_ZONE");
  const envEnabled = await getOptionalEnvValue("BRIGHTDATA_KGR_ENABLED");
  if (envKey) {
    return {
      provider: "brightdata",
      configured: true,
      source: "environment",
      apiKey: envKey,
      settings: mergeBrightDataSettings(
        {
          zone: envZone ?? "",
          enabled: envEnabled === "true",
        },
        envEnabled === "true",
      ),
    };
  }

  return {
    provider: "brightdata",
    configured: false,
    source: "none",
    settings: { ...DEFAULT_BRIGHTDATA_KGR_SETTINGS },
  };
}

export type BrightDataSettingsView = {
  provider: "brightdata";
  scope: "organization" | "project";
  projectId?: string;
  configured: boolean;
  source: BrightDataConfigSource;
  apiKeyMasked: string | null;
  settings: BrightDataKgrSettings;
  spend: {
    account: BrightDataSpendBucket;
    organization: BrightDataSpendBucket;
    telemetry: BrightDataTelemetrySnapshot;
  };
  uncertainReservations: BrightDataQuotaReservation[];
  recentUsage: BrightDataUsageEvent[];
  activationReady: boolean;
  activationBlockers: string[];
};

export function computeActivationBlockers(
  config: EffectiveBrightDataConfig,
  uncertainCount: number,
  nowMs = Date.now(),
): string[] {
  const blockers: string[] = [];
  if (!config.configured || !config.apiKey)
    blockers.push("API token not configured.");
  if (!config.settings.zone.trim())
    blockers.push("SERP zone name not configured.");
  if (!config.settings.enabled)
    blockers.push("Provider is disabled (safety default).");
  if (config.settings.mode === "cache_only")
    blockers.push("Provider is set to Cache Only mode.");
  if (
    config.settings.verifiedFreeAllowance === null ||
    config.settings.verifiedFreeAllowance <= 0
  ) {
    blockers.push("Verified free-tier credit allowance is missing.");
  }
  if (config.settings.billingReconciliationStatus !== "verified") {
    blockers.push(
      `Billing reconciliation is '${config.settings.billingReconciliationStatus}' (must be 'verified').`,
    );
  }
  if (!config.settings.paidOveragePreventionVerified) {
    blockers.push(
      "Provider-side paid overage & auto-recharge prevention not verified (notification-only $10 limit is not a hard cap).",
    );
  }
  if (config.settings.paidOverageEvidenceStatus !== "hard_cap_verified") {
    blockers.push(
      `Paid overage hard-cap evidence status is '${config.settings.paidOverageEvidenceStatus}' (operator checkbox alone is not sufficient).`,
    );
  }
  if (!config.settings.paidOverageEvidenceNote?.trim()) {
    blockers.push("Paid overage hard-cap evidence note is missing.");
  }
  const lastLiveCheckMs = config.settings.lastLiveCheckAt
    ? Date.parse(config.settings.lastLiveCheckAt)
    : Number.NaN;
  if (
    !config.settings.lastLiveCheckAt ||
    !Number.isFinite(lastLiveCheckMs) ||
    nowMs - lastLiveCheckMs > BRIGHTDATA_LIVE_CHECK_MAX_AGE_MS
  ) {
    blockers.push(
      "Fresh non-billable live account check is missing or older than 7 days.",
    );
  }
  if (!config.settings.lastLiveCheckZoneActive) {
    blockers.push(
      "Last live account check did not confirm the SERP zone is active.",
    );
  }
  if (config.settings.lastLiveCheckBustAction === "notify") {
    blockers.push(
      "Provider usage-limit bust action is 'notify' (a $10/mo notification limit is NOT a hard spending cap).",
    );
  }
  if (
    config.settings.totalMonthlyFreeAllowance === null ||
    config.settings.totalMonthlyFreeAllowance <= 0
  ) {
    blockers.push("Total monthly free allowance is unknown or zero.");
  }
  if (
    config.settings.previouslyConfirmedConsumption === null ||
    config.settings.previouslyConfirmedConsumption < 0
  ) {
    blockers.push("Previously confirmed consumption is unknown.");
  }
  if (
    config.settings.totalMonthlyFreeAllowance !== null &&
    config.settings.previouslyConfirmedConsumption !== null &&
    config.settings.verifiedFreeAllowance !== null &&
    config.settings.previouslyConfirmedConsumption +
      config.settings.verifiedFreeAllowance >
      config.settings.totalMonthlyFreeAllowance
  ) {
    blockers.push(
      "Quota fields are inconsistent: previously confirmed consumption + verified remaining balance exceed the total monthly free allowance.",
    );
  }
  if (config.settings.quotaResetPeriod === "unknown") {
    blockers.push("Quota reset period is unknown.");
  }
  const quotaResetMs = config.settings.quotaResetAt
    ? Date.parse(config.settings.quotaResetAt)
    : Number.NaN;
  if (
    !config.settings.quotaResetAt ||
    !Number.isFinite(quotaResetMs) ||
    quotaResetMs <= nowMs
  ) {
    blockers.push("Quota reset timestamp is missing or not in the future.");
  }
  const lastValidatedMs = config.settings.lastValidatedAt
    ? Date.parse(config.settings.lastValidatedAt)
    : Number.NaN;
  if (
    !config.settings.lastValidatedAt ||
    !Number.isFinite(lastValidatedMs) ||
    nowMs - lastValidatedMs > BRIGHTDATA_ALLOWANCE_MAX_AGE_MS
  ) {
    blockers.push(
      "Verified free-credit evidence timestamp is missing or stale (>30 days old).",
    );
  }
  if (uncertainCount > 0) {
    blockers.push(
      `${uncertainCount} uncertain charge reservation(s) pending reconciliation.`,
    );
  }
  return blockers;
}

export async function getBrightDataSettingsView(input: {
  organizationId: string;
  projectId?: string;
}): Promise<BrightDataSettingsView> {
  const effective = await resolveEffectiveBrightDataConfig(input);
  const accountHash = effective.apiKey
    ? buildBrightDataAccountHash(effective.apiKey)
    : "unconfigured";

  const [spend, uncertainReservations, recentUsage] = await Promise.all([
    getBrightDataSpendAsync({
      organizationId: input.organizationId,
      accountHash,
    }),
    getBrightDataUncertainReservations(input.organizationId, 10),
    getBrightDataUsageHistory(input.organizationId, 15),
  ]);

  const activationBlockers = computeActivationBlockers(
    effective,
    uncertainReservations.filter((r) => r.status === "uncertain").length,
  );

  return {
    provider: "brightdata",
    scope: input.projectId ? "project" : "organization",
    projectId: input.projectId,
    configured: effective.configured,
    source: effective.source,
    apiKeyMasked: effective.apiKey ? maskSerpApiKey(effective.apiKey) : null,
    settings: effective.settings,
    spend,
    uncertainReservations,
    recentUsage,
    activationReady: activationBlockers.length === 0,
    activationBlockers,
  };
}

/** Serializes the full effective settings into the stored payload shape. */
function buildStoredSettingsPayload(
  settings: BrightDataKgrSettings,
): NonNullable<StoredBrightDataCredentials["settings"]> {
  return {
    enabled: settings.enabled,
    zone: settings.zone,
    mode: settings.mode,
    cacheTtlSeconds: settings.cacheTtlSeconds,
    dailyRequestLimit: settings.dailyRequestLimit,
    monthlyRequestLimit: settings.monthlyRequestLimit,
    maxOutboundAttemptsPerDay: settings.maxOutboundAttemptsPerDay,
    maxBatchSize: settings.maxBatchSize,
    verifiedFreeAllowance: settings.verifiedFreeAllowance,
    paidOveragePreventionVerified: settings.paidOveragePreventionVerified,
    billingReconciliationStatus: settings.billingReconciliationStatus,
    lastValidatedAt: settings.lastValidatedAt,
    freeCreditEvidenceNote: settings.freeCreditEvidenceNote,
    totalMonthlyFreeAllowance: settings.totalMonthlyFreeAllowance,
    previouslyConfirmedConsumption: settings.previouslyConfirmedConsumption,
    sharedExternalUsage: settings.sharedExternalUsage,
    quotaResetPeriod: settings.quotaResetPeriod,
    quotaResetAt: settings.quotaResetAt,
    paidOverageEvidenceStatus: settings.paidOverageEvidenceStatus,
    paidOverageEvidenceNote: settings.paidOverageEvidenceNote,
    lastLiveCheckAt: settings.lastLiveCheckAt,
    lastLiveCheckZoneActive: settings.lastLiveCheckZoneActive,
    lastLiveCheckBustAction: settings.lastLiveCheckBustAction,
    lastLiveCheckBalance: settings.lastLiveCheckBalance,
  };
}

export type SaveBrightDataSettingsPatch = {
  apiKey?: string;
  enabled?: boolean;
  zone?: string;
  mode?: BrightDataMode;
  cacheTtlSeconds?: number;
  dailyRequestLimit?: number;
  monthlyRequestLimit?: number;
  maxOutboundAttemptsPerDay?: number;
  maxBatchSize?: number;
  verifiedFreeAllowance?: number | null;
  paidOveragePreventionVerified?: boolean;
  billingReconciliationStatus?: BrightDataBillingReconciliationStatus;
  lastValidatedAt?: string | null;
  freeCreditEvidenceNote?: string | null;
  totalMonthlyFreeAllowance?: number | null;
  previouslyConfirmedConsumption?: number | null;
  sharedExternalUsage?: number;
  quotaResetPeriod?: BrightDataQuotaResetPeriod;
  quotaResetAt?: string | null;
  paidOverageEvidenceStatus?: BrightDataPaidOverageEvidenceStatus;
  paidOverageEvidenceNote?: string | null;
  lastLiveCheckAt?: string | null;
  lastLiveCheckZoneActive?: boolean;
  lastLiveCheckBustAction?: string | null;
  lastLiveCheckBalance?: number | null;
};

export async function saveBrightDataSettings(input: {
  organizationId: string;
  projectId?: string;
  patch: SaveBrightDataSettingsPatch;
}): Promise<BrightDataSettingsView> {
  const existingRow = input.projectId
    ? await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        "brightdata",
      )
    : await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        "brightdata",
      );

  const existingCreds = await decryptBrightDataCredentials(
    existingRow?.credentialsCiphertext,
  );
  const effective = await resolveEffectiveBrightDataConfig({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });

  const nextApiKey =
    input.patch.apiKey?.trim() || existingCreds?.apiKey || effective.apiKey;
  if (!nextApiKey) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Bright Data API token is required.",
    );
  }

  const baseSettings = existingCreds?.settings ?? effective.settings;
  const nextSettings: BrightDataKgrSettings = mergeBrightDataSettings(
    {
      ...baseSettings,
      ...input.patch,
    },
    input.patch.enabled ??
      Boolean(existingRow?.enabled ?? baseSettings.enabled),
  );

  const encrypted = await encryptBrightDataCredentials({
    apiKey: nextApiKey,
    settings: buildStoredSettingsPayload(nextSettings),
  });

  if (!encrypted) {
    throw new AppError(
      "INTERNAL_ERROR",
      "Credential encryption key is not configured on the server.",
    );
  }

  if (input.projectId) {
    await SeoProviderSettingsRepository.upsertProjectProviderSettingsRow(
      input.projectId,
      "brightdata",
      {
        enabled: nextSettings.enabled,
        credentialsCiphertext: encrypted,
      },
    );
  } else {
    await SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow(
      input.organizationId,
      "brightdata",
      {
        enabled: nextSettings.enabled,
        credentialsCiphertext: encrypted,
      },
    );
  }

  return getBrightDataSettingsView({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
}

export async function removeBrightDataSettings(input: {
  organizationId: string;
  projectId?: string;
}): Promise<BrightDataSettingsView> {
  if (input.projectId) {
    await SeoProviderSettingsRepository.deleteProjectProviderSettings(
      input.projectId,
      "brightdata",
    );
  } else {
    await SeoProviderSettingsRepository.deleteOrganizationProviderSettings(
      input.organizationId,
      "brightdata",
    );
  }
  return getBrightDataSettingsView(input);
}

export async function testBrightDataConnection(input: {
  organizationId: string;
  projectId?: string;
  apiKey?: string;
  zone?: string;
}): Promise<BrightDataConnectionTestResult> {
  const effective = await resolveEffectiveBrightDataConfig({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const apiKey = input.apiKey?.trim() || effective.apiKey || "";
  const zone = input.zone?.trim() || effective.settings.zone || "";
  const result = await testBrightDataAccountConnection({ apiKey, zone });

  // When a stored settings row exists, persist ONLY the non-billable
  // live-check snapshot metadata (checkedAt, zone activity, bust action,
  // balance). A connection test never enables the provider and never
  // satisfies the paid-overage evidence gates on its own.
  try {
    const existingRow = input.projectId
      ? await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
          input.projectId,
          "brightdata",
        )
      : await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
          input.organizationId,
          "brightdata",
        );
    const existingCreds = await decryptBrightDataCredentials(
      existingRow?.credentialsCiphertext,
    );
    if (existingRow && existingCreds?.apiKey) {
      const merged = mergeBrightDataSettings(
        existingCreds.settings,
        Boolean(existingRow.enabled),
      );
      const withLiveCheck: BrightDataKgrSettings = {
        ...merged,
        lastLiveCheckAt: result.checkedAt,
        lastLiveCheckZoneActive: result.zoneActive,
        lastLiveCheckBustAction: result.usageLimitBustAction,
        lastLiveCheckBalance: result.balanceSnapshot?.balance ?? null,
      };
      const encrypted = await encryptBrightDataCredentials({
        apiKey: existingCreds.apiKey,
        settings: buildStoredSettingsPayload(withLiveCheck),
      });
      if (encrypted) {
        if (input.projectId) {
          await SeoProviderSettingsRepository.upsertProjectProviderSettingsRow(
            input.projectId,
            "brightdata",
            {
              enabled: Boolean(existingRow.enabled),
              credentialsCiphertext: encrypted,
            },
          );
        } else {
          await SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow(
            input.organizationId,
            "brightdata",
            {
              enabled: Boolean(existingRow.enabled),
              credentialsCiphertext: encrypted,
            },
          );
        }
      }
    }
  } catch {
    // Snapshot persistence is best-effort: the connection test result is
    // still returned so the Settings UI can display it.
  }

  return result;
}
