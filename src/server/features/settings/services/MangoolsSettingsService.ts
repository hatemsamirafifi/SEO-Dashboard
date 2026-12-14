/* eslint-disable eslint/max-lines, complexity, eslint/complexity */
import { z } from "zod";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import { AppError } from "@/server/lib/errors";
import { SeoProviderSettingsRepository } from "@/server/features/settings/repositories/SeoProviderSettingsRepository";
import {
  decryptSerpApiKey,
  encryptSerpApiKey,
  maskSerpApiKey,
} from "@/server/features/settings/serpProviderCrypto";
import {
  closeProviderCircuit,
  fingerprintProviderCredential,
  getProviderCircuitView,
  type ProviderCircuitView,
} from "@/server/features/serp/circuitBreaker";
import { MangoolsClient } from "@/server/lib/mangools/client";
import {
  getMangoolsUsageHistory,
  getOrganizationMangoolsSpendAsync,
} from "@/server/lib/mangools/credits";
import type { MangoolsUsageEventRecord } from "@/server/lib/mangools/quotaRepository";
import {
  getMangoolsCacheTelemetry,
  type MangoolsCacheTelemetry,
} from "@/server/lib/mangools/telemetry";
import {
  DEFAULT_MANGOOLS_CREDIT_SETTINGS,
  DEFAULT_MANGOOLS_FEATURE_FLAGS,
  type MangoolsCreditSettings,
  type MangoolsFeatureFlags,
  type MangoolsLimitsSummary,
} from "@/server/lib/mangools/types";
import { getCached, setCached } from "@/server/lib/r2-cache";

export type MangoolsConfigSource =
  | "project"
  | "organization"
  | "environment"
  | "none";

export const DEFAULT_MANGOOLS_PRIORITY = 2;

const ENV_NAMES = {
  key: "MANGOOLS_API_KEY",
  enabled: "MANGOOLS_ENABLED",
  circuitBreaker: "MANGOOLS_CIRCUIT_BREAKER_ENABLED",
} as const;

const mangoolsStoredCredentialsSchema = z.object({
  apiKey: z.string().min(1),
  featureFlags: z
    .object({
      masterEnabled: z.boolean().optional(),
      kdCalculation: z.boolean().optional(),
      serpCompetitors: z.boolean().optional(),
      linkMinerBacklinks: z.boolean().optional(),
      siteProfilerDomainOverview: z.boolean().optional(),
      competitorKeywords: z.boolean().optional(),
      keywordGap: z.boolean().optional(),
    })
    .optional(),
  creditSettings: z
    .object({
      dailySpendLimit: z.number().optional(),
      monthlySpendLimit: z.number().optional(),
      serpDailyLimit: z.number().optional(),
      serpMonthlyLimit: z.number().optional(),
      keywordDailyLimit: z.number().optional(),
      keywordMonthlyLimit: z.number().optional(),
      siteDailyLimit: z.number().optional(),
      siteMonthlyLimit: z.number().optional(),
      backlinkRowsDailyLimit: z.number().optional(),
      backlinkRowsMonthlyLimit: z.number().optional(),
      maxBacklinkRowsPerRequest: z.number().optional(),
      maxCompetitorsKeywordGap: z.number().optional(),
      cacheTtlSeconds: z.number().optional(),
    })
    .optional(),
});

type MangoolsStoredCredentials = z.infer<
  typeof mangoolsStoredCredentialsSchema
>;

function parseStoredPayload(decrypted: string): MangoolsStoredCredentials {
  try {
    const obj = JSON.parse(decrypted);
    if (
      typeof obj === "object" &&
      obj !== null &&
      typeof obj.apiKey === "string"
    ) {
      return obj;
    }
  } catch {
    // plain string
  }
  return { apiKey: decrypted };
}

export async function encryptMangoolsCredentials(
  data: MangoolsStoredCredentials,
): Promise<string | null> {
  return encryptSerpApiKey("mangools", JSON.stringify(data));
}

export async function decryptMangoolsCredentials(
  ciphertext: string | null | undefined,
): Promise<MangoolsStoredCredentials | null> {
  if (!ciphertext) return null;
  const decrypted = await decryptSerpApiKey("mangools", ciphertext);
  return decrypted ? parseStoredPayload(decrypted) : null;
}

export type EffectiveMangoolsConfig = {
  provider: "mangools";
  enabled: boolean;
  circuitBreakerEnabled: boolean;
  /** Policy invariant: always 0 automatic retries for credit-consuming Mangools endpoints. */
  maxRetries: 0;
  configured: boolean;
  apiKey?: string;
  source: MangoolsConfigSource;
  priority: number;
  featureFlags: MangoolsFeatureFlags;
  creditSettings: MangoolsCreditSettings;
};

export type MangoolsQuotasView = {
  serpsRemaining: number;
  serpsLimit: number;
  keywordsRemaining: number;
  keywordsLimit: number;
  linksRemaining: number;
  linksLimit: number;
  sitesRemaining: number;
  sitesLimit: number;
  pools?: MangoolsLimitsSummary["pools"];
  welcomeCredits?: {
    serps: { limit: number; remaining: number };
    keywords: { limit: number; remaining: number };
  };
  reqsPerShortPeriod?: number;
  highestPlan?: string | null;
  lastCheckedAt: string | null;
  resetAt: string | null;
};

export type MangoolsLocalSpendView = Awaited<
  ReturnType<typeof getOrganizationMangoolsSpendAsync>
>;

/**
 * Bounded cache/request telemetry plus budget-ledger cross-checks. The
 * counters come from the bounded daily telemetry record; `ledger*` fields
 * aggregate the same day from the reservation/usage-event ledger so the
 * settings card can show both sides without double counting.
 */
export type MangoolsCacheTelemetryView = MangoolsCacheTelemetry & {
  ledgerUnitsToday: number;
  ledgerBillableEvents: number;
  ledgerCacheHitEvents: number;
};

export type MangoolsSettingsView = Omit<EffectiveMangoolsConfig, "apiKey"> & {
  apiKeyMasked: string | null;
  scope: "organization" | "project";
  override: {
    configured: boolean;
    enabled: boolean;
    circuitBreakerEnabled: boolean;
    maxRetries: 0;
    priority: number;
    apiKeyMasked: string | null;
    featureFlags?: MangoolsFeatureFlags;
    creditSettings?: MangoolsCreditSettings;
  } | null;
  circuit: ProviderCircuitView;
  quotas: MangoolsQuotasView | null;
  localSpend: MangoolsLocalSpendView;
  usageHistory: MangoolsUsageEventRecord[];
  cacheTelemetry: MangoolsCacheTelemetryView;
};

export type MangoolsConnectionTestResult = {
  ok: boolean;
  status: number;
  reason:
    | "CONNECTED"
    | "INVALID_CREDENTIALS"
    | "CREDITS_UNAVAILABLE"
    | "RATE_LIMITED"
    | "TRANSIENT_UPSTREAM"
    | "NOT_CONFIGURED"
    | "DISABLED";
  quotas?: MangoolsQuotasView | null;
  serpsRemaining?: number | null;
  serpsLimit?: number | null;
};

function envEnabled(value: string | null | undefined): boolean {
  return value === "true" || value === "1";
}

function envCircuitBreakerEnabled(value: string | null | undefined): boolean {
  return !["false", "0"].includes(value ?? "");
}

function mergeCreditSettings(
  stored?: Partial<MangoolsCreditSettings> | null,
): MangoolsCreditSettings {
  return {
    ...DEFAULT_MANGOOLS_CREDIT_SETTINGS,
    ...stored,
    cacheTtlSeconds: Math.max(
      86400,
      stored?.cacheTtlSeconds ??
        DEFAULT_MANGOOLS_CREDIT_SETTINGS.cacheTtlSeconds,
    ),
    maxBacklinkRowsPerRequest: Math.max(
      1,
      Math.min(
        500,
        stored?.maxBacklinkRowsPerRequest ??
          DEFAULT_MANGOOLS_CREDIT_SETTINGS.maxBacklinkRowsPerRequest,
      ),
    ),
    maxCompetitorsKeywordGap: Math.max(
      1,
      Math.min(
        5,
        stored?.maxCompetitorsKeywordGap ??
          DEFAULT_MANGOOLS_CREDIT_SETTINGS.maxCompetitorsKeywordGap,
      ),
    ),
  };
}

/**
 * Resolves effective Mangools configuration.
 * All billable features disabled by default; maxRetries forced to 0.
 */
export async function resolveEffectiveMangoolsConfig(input: {
  organizationId?: string | null;
  projectId?: string | null;
}): Promise<EffectiveMangoolsConfig> {
  const provider = "mangools";
  const defaults = DEFAULT_MANGOOLS_PRIORITY;

  const projectRow = input.projectId
    ? await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        provider,
      )
    : null;
  const orgRow = input.organizationId
    ? await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        provider,
      )
    : null;
  const settingsRow = projectRow ?? orgRow;

  for (const [source, row] of [
    ["project", projectRow],
    ["organization", orgRow],
  ] as const) {
    if (!row) continue;
    const creds = await decryptMangoolsCredentials(row.credentialsCiphertext);
    if (creds?.apiKey) {
      const featureFlags: MangoolsFeatureFlags = {
        ...DEFAULT_MANGOOLS_FEATURE_FLAGS,
        ...creds.featureFlags,
        masterEnabled: settingsRow?.enabled ?? row.enabled ?? false,
      };
      const creditSettings = mergeCreditSettings(creds.creditSettings);

      return {
        provider,
        enabled: settingsRow?.enabled ?? row.enabled ?? false,
        circuitBreakerEnabled: row.circuitBreakerEnabled,
        maxRetries: 0,
        configured: true,
        apiKey: creds.apiKey,
        source,
        priority: settingsRow?.priority ?? row.priority ?? defaults,
        featureFlags,
        creditSettings,
      };
    }
  }

  const envKey = await getOptionalEnvValue(ENV_NAMES.key);
  const enabled = envEnabled(await getOptionalEnvValue(ENV_NAMES.enabled));
  const circuitBreakerEnabled = envCircuitBreakerEnabled(
    await getOptionalEnvValue(ENV_NAMES.circuitBreaker),
  );

  const defaultFeatures: MangoolsFeatureFlags = {
    ...DEFAULT_MANGOOLS_FEATURE_FLAGS,
    masterEnabled: settingsRow?.enabled ?? enabled,
  };
  const defaultCredits = mergeCreditSettings(null);

  if (envKey?.trim()) {
    return {
      provider,
      enabled: settingsRow?.enabled ?? enabled,
      circuitBreakerEnabled:
        settingsRow?.circuitBreakerEnabled ?? circuitBreakerEnabled,
      maxRetries: 0,
      configured: true,
      apiKey: envKey.trim(),
      source: "environment",
      priority: settingsRow?.priority ?? defaults,
      featureFlags: defaultFeatures,
      creditSettings: defaultCredits,
    };
  }

  return {
    provider,
    enabled: settingsRow?.enabled ?? false,
    circuitBreakerEnabled:
      settingsRow?.circuitBreakerEnabled ?? circuitBreakerEnabled,
    maxRetries: 0,
    configured: false,
    source: "none",
    priority: settingsRow?.priority ?? defaults,
    featureFlags: defaultFeatures,
    creditSettings: defaultCredits,
  };
}

const QUOTA_CACHE_TTL = 300; // 5 minutes cache for quota view

function buildQuotaCacheKey(input: {
  organizationId: string;
  projectId?: string | null;
  credentialFingerprint?: string | null;
}): string {
  return `mangools:quotas:org=${input.organizationId}:proj=${input.projectId ?? "orgwide"}:fp=${input.credentialFingerprint ?? "none"}`;
}

export async function getMangoolsSettingsView(input: {
  organizationId: string;
  projectId?: string | null;
}): Promise<MangoolsSettingsView> {
  const provider = "mangools";
  const effective = await resolveEffectiveMangoolsConfig(input);
  const row = input.projectId
    ? await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        provider,
      )
    : await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        provider,
      );

  const overrideCreds = row
    ? await decryptMangoolsCredentials(row.credentialsCiphertext)
    : null;

  const { apiKey: _apiKey, ...safeEffective } = effective;
  const credentialFingerprint = await fingerprintProviderCredential(provider, [
    effective.apiKey,
  ]);

  let quotas: MangoolsQuotasView | null = null;
  if (effective.configured && effective.apiKey) {
    const quotaCacheKey = buildQuotaCacheKey({
      organizationId: input.organizationId,
      projectId: effective.source === "project" ? input.projectId : null,
      credentialFingerprint,
    });
    const cachedQuotas = (await getCached(
      quotaCacheKey,
    )) as MangoolsQuotasView | null;
    if (cachedQuotas) {
      quotas = cachedQuotas;
    }
  }

  const [localSpend, usageHistory] = await Promise.all([
    getOrganizationMangoolsSpendAsync(input.organizationId),
    getMangoolsUsageHistory(input.organizationId, 25),
  ]);

  const telemetry = await getMangoolsCacheTelemetry(input.organizationId);
  const telemetryDay = telemetry.dayKey;
  const cacheTelemetry: MangoolsCacheTelemetryView = {
    ...telemetry,
    // Reservation-ledger cross-check for the same day (reserved worst case +
    // verified spend + uncertain holds).
    ledgerUnitsToday:
      localSpend.dailySpent +
      localSpend.dailyReserved +
      localSpend.dailyUncertain,
    // Bounded usage-event cross-checks (25-event sample) for the same day.
    ledgerBillableEvents: usageHistory.filter(
      (event) => !event.cacheHit && event.createdAt.startsWith(telemetryDay),
    ).length,
    ledgerCacheHitEvents: usageHistory.filter(
      (event) => event.cacheHit && event.createdAt.startsWith(telemetryDay),
    ).length,
  };

  return {
    ...safeEffective,
    apiKeyMasked: maskSerpApiKey(effective.apiKey),
    scope: input.projectId ? "project" : "organization",
    override: row
      ? {
          configured: Boolean(overrideCreds?.apiKey),
          enabled: row.enabled,
          circuitBreakerEnabled: row.circuitBreakerEnabled,
          maxRetries: 0,
          priority: row.priority ?? DEFAULT_MANGOOLS_PRIORITY,
          apiKeyMasked: maskSerpApiKey(overrideCreds?.apiKey),
          featureFlags: overrideCreds?.featureFlags
            ? {
                ...DEFAULT_MANGOOLS_FEATURE_FLAGS,
                ...overrideCreds.featureFlags,
                masterEnabled: row.enabled,
              }
            : undefined,
          creditSettings: overrideCreds?.creditSettings
            ? mergeCreditSettings(overrideCreds.creditSettings)
            : undefined,
        }
      : null,
    circuit: getProviderCircuitView({
      provider,
      organizationId: input.organizationId,
      projectId: effective.source === "project" ? input.projectId : null,
      credentialFingerprint,
    }),
    quotas,
    localSpend,
    usageHistory,
    cacheTelemetry,
  };
}

export async function saveMangoolsSettings(input: {
  organizationId: string;
  projectId?: string | null;
  patch: {
    apiKey?: string;
    enabled?: boolean;
    circuitBreakerEnabled?: boolean;
    maxRetries?: number;
    priority?: number;
    featureFlags?: Partial<MangoolsFeatureFlags>;
    creditSettings?: Partial<MangoolsCreditSettings>;
  };
}): Promise<MangoolsSettingsView> {
  const provider = "mangools";
  const row = input.projectId
    ? await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        provider,
      )
    : await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        provider,
      );

  const existingCreds = row
    ? await decryptMangoolsCredentials(row.credentialsCiphertext)
    : null;

  const apiKey = input.patch.apiKey?.trim() || existingCreds?.apiKey;

  const updatedFeatureFlags: MangoolsFeatureFlags = {
    ...DEFAULT_MANGOOLS_FEATURE_FLAGS,
    ...existingCreds?.featureFlags,
    ...input.patch.featureFlags,
    masterEnabled:
      input.patch.enabled ??
      input.patch.featureFlags?.masterEnabled ??
      row?.enabled ??
      false,
  };

  const updatedCreditSettings = mergeCreditSettings({
    ...existingCreds?.creditSettings,
    ...input.patch.creditSettings,
  });

  let ciphertext = row?.credentialsCiphertext ?? null;
  if (apiKey) {
    ciphertext = await encryptMangoolsCredentials({
      apiKey,
      featureFlags: updatedFeatureFlags,
      creditSettings: updatedCreditSettings,
    });
    if (!ciphertext) {
      throw new AppError(
        "INTERNAL_ERROR",
        "Credential encryption is not configured on this deployment. Set AI_CREDENTIALS_ENCRYPTION_KEY or BETTER_AUTH_SECRET.",
      );
    }
  }

  const update = {
    enabled: updatedFeatureFlags.masterEnabled,
    circuitBreakerEnabled:
      input.patch.circuitBreakerEnabled ?? row?.circuitBreakerEnabled ?? true,
    // Strictly zero retries for all Mangools endpoints
    maxRetries: 0,
    priority:
      input.patch.priority ?? row?.priority ?? DEFAULT_MANGOOLS_PRIORITY,
    credentialsCiphertext: ciphertext,
  };

  if (input.projectId) {
    await SeoProviderSettingsRepository.upsertProjectProviderSettingsRow(
      input.projectId,
      provider,
      update,
    );
  } else {
    await SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow(
      input.organizationId,
      provider,
      update,
    );
  }

  if (input.patch.circuitBreakerEnabled !== undefined) {
    const effective = await resolveEffectiveMangoolsConfig(input);
    const projectId = effective.source === "project" ? input.projectId : null;
    closeProviderCircuit({
      provider,
      organizationId: input.organizationId,
      projectId,
      credentialFingerprint: await fingerprintProviderCredential(provider, [
        effective.apiKey,
      ]),
    });
  }

  return getMangoolsSettingsView(input);
}

export async function removeMangoolsSettings(input: {
  organizationId: string;
  projectId?: string | null;
}): Promise<MangoolsSettingsView> {
  const provider = "mangools";
  if (input.projectId) {
    await SeoProviderSettingsRepository.deleteProjectProviderSettings(
      input.projectId,
      provider,
    );
  } else {
    await SeoProviderSettingsRepository.deleteOrganizationProviderSettings(
      input.organizationId,
      provider,
    );
  }

  return getMangoolsSettingsView(input);
}

/**
 * Test Mangools connection using a documented authenticated non-billable endpoint
 * (`GET /kwfinder/requests`) BEFORE loading quota pools (`GET /kwfinder/limits`).
 */
export async function testMangoolsConnection(input: {
  organizationId: string;
  projectId?: string | null;
  apiKey?: string;
  fetchFn?: typeof fetch;
}): Promise<MangoolsConnectionTestResult> {
  let apiKey = input.apiKey?.trim();
  let effectiveSource: MangoolsConfigSource = "organization";

  if (!apiKey) {
    const effective = await resolveEffectiveMangoolsConfig({
      organizationId: input.organizationId,
      projectId: input.projectId,
    });
    apiKey = effective.apiKey;
    effectiveSource = effective.source;
    if (!apiKey) {
      return { ok: false, status: 400, reason: "NOT_CONFIGURED" };
    }
  }

  try {
    const client = new MangoolsClient({ apiKey, fetchFn: input.fetchFn });
    const limits = await client.verifyAuthAndGetLimits();

    const resetSeconds =
      limits.pools.serps.resetInSeconds ??
      limits.pools.keywords.resetInSeconds ??
      null;

    const quotasView: MangoolsQuotasView = {
      serpsRemaining: limits.serpsRemaining,
      serpsLimit: limits.serpsLimit,
      keywordsRemaining: limits.keywordsRemaining,
      keywordsLimit: limits.keywordsLimit,
      linksRemaining: limits.linksRemaining,
      linksLimit: limits.linksLimit,
      sitesRemaining: limits.sitesRemaining,
      sitesLimit: limits.sitesLimit,
      pools: limits.pools,
      welcomeCredits: {
        serps: {
          limit: limits.pools.serps.welcomeLimit,
          remaining: limits.pools.serps.welcomeRemaining,
        },
        keywords: {
          limit: limits.pools.keywords.welcomeLimit,
          remaining: limits.pools.keywords.welcomeRemaining,
        },
      },
      reqsPerShortPeriod: limits.reqsPerShortPeriod,
      highestPlan: limits.highestPlan,
      lastCheckedAt: new Date().toISOString(),
      resetAt:
        resetSeconds != null
          ? new Date(Date.now() + resetSeconds * 1000).toISOString()
          : null,
    };

    const credentialFingerprint = await fingerprintProviderCredential(
      "mangools",
      [apiKey],
    );
    await setCached(
      buildQuotaCacheKey({
        organizationId: input.organizationId,
        projectId: effectiveSource === "project" ? input.projectId : null,
        credentialFingerprint,
      }),
      quotasView,
      QUOTA_CACHE_TTL,
    );

    if (
      limits.serpsRemaining <= 0 &&
      limits.keywordsRemaining <= 0 &&
      limits.linksRemaining <= 0 &&
      limits.sitesRemaining <= 0
    ) {
      return {
        ok: false,
        status: 402,
        reason: "CREDITS_UNAVAILABLE",
        quotas: quotasView,
        serpsRemaining: 0,
        serpsLimit: limits.serpsLimit,
      };
    }

    return {
      ok: true,
      status: 200,
      reason: "CONNECTED",
      quotas: quotasView,
      serpsRemaining: limits.serpsRemaining,
      serpsLimit: limits.serpsLimit,
    };
  } catch (err: unknown) {
    console.warn(
      "[Mangools] Connection test failed:",
      err instanceof Error ? err.message : String(err),
    );
    if (err && typeof err === "object" && "status" in err) {
      const status = (err as { status?: number }).status ?? 500;
      if (status === 401 || status === 403) {
        return { ok: false, status, reason: "INVALID_CREDENTIALS" };
      }
      if (status === 429) {
        return { ok: false, status: 429, reason: "RATE_LIMITED" };
      }
    }
    return { ok: false, status: 502, reason: "TRANSIENT_UPSTREAM" };
  }
}
