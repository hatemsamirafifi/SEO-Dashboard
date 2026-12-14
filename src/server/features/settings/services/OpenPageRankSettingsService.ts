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
  assessOpenPageRankGovernance,
  fingerprintOpenPageRankKey,
  getOpenPageRankQuotaSummary,
  OpenPageRankClient,
  type OpenPageRankGovernanceAssessment,
} from "@/server/lib/openpagerank";
import {
  DEFAULT_OPEN_PAGE_RANK_SETTINGS,
  OPEN_PAGE_RANK_FREE_MONTHLY_DOMAINS,
  OPEN_PAGE_RANK_MAX_BULK_DOMAINS,
  OpenPageRankError,
  type OpenPageRankSettingsConfig,
  type OpenPageRankUsageSnapshot,
} from "@/server/lib/openpagerank/types";

export const OPEN_PAGE_RANK_PROVIDER_ID = "open_page_rank" as const;

export type OpenPageRankConfigSource =
  | "project"
  | "organization"
  | "environment"
  | "env_file"
  | "none";

const usageSnapshotSchema = z.object({
  tier: z.enum(["free", "bronze", "silver", "gold", "platinum", "unknown"]),
  monthlyDomainLimit: z.number().int().min(0),
  domainsUsed: z.number().int().min(0),
  domainsRemaining: z.number().int().min(0),
  resetsAt: z.string().nullable(),
  requestsPerMinute: z.number().int().min(1),
  checkedAt: z.string().min(1),
});

const storedOprPayloadSchema = z.object({
  apiKey: z.string().optional(),
  settings: z
    .object({
      enabled: z.boolean().optional(),
      allowPaidPlans: z.boolean().optional(),
      monthlyDomainBudget: z.number().int().min(0).max(4_000_000).optional(),
      maxDomainsPerOperation: z
        .number()
        .int()
        .min(1)
        .max(OPEN_PAGE_RANK_MAX_BULK_DOMAINS)
        .optional(),
      cachePolicy: z
        .enum(["request_scoped", "ephemeral_24h", "disabled"])
        .optional(),
      allowExternalAiTransmission: z.boolean().optional(),
      lastHealthAsOf: z.string().nullable().optional(),
      lastUsageSnapshot: usageSnapshotSchema.nullable().optional(),
      lastCheckedAt: z.string().nullable().optional(),
      lastTestError: z.string().nullable().optional(),
    })
    .optional(),
});

type StoredOprPayload = z.infer<typeof storedOprPayloadSchema>;

async function readLocalEnvFileApiKey(): Promise<string | null> {
  try {
    if (typeof process === "undefined") return null;
    const fs = await import("node:fs");
    const path = await import("node:path");
    const envPath = path.join(process.cwd(), ".env.openpagerank");
    if (!fs.existsSync(envPath)) return null;
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      if (trimmed.slice(0, eq).trim() === "OPENPAGERANK_API_KEY") {
        const val = trimmed.slice(eq + 1).trim();
        if (val) return val;
      }
    }
  } catch {
    // Graceful no-op in edge runtimes or missing file
  }
  return null;
}

async function resolveFallbackEnvKey(): Promise<{
  apiKey: string | null;
  source: "environment" | "env_file" | "none";
}> {
  const fromEnv = (await getOptionalEnvValue("OPENPAGERANK_API_KEY"))?.trim();
  if (fromEnv) return { apiKey: fromEnv, source: "environment" };
  const fromFile = await readLocalEnvFileApiKey();
  if (fromFile) return { apiKey: fromFile, source: "env_file" };
  return { apiKey: null, source: "none" };
}

function parseStoredPayload(decrypted: string): StoredOprPayload {
  try {
    const parsed = storedOprPayloadSchema.safeParse(JSON.parse(decrypted));
    if (parsed.success) return parsed.data;
  } catch {
    // Plain key fallback
  }
  return { apiKey: decrypted };
}

async function decryptOprPayload(
  ciphertext: string | null | undefined,
): Promise<StoredOprPayload | null> {
  if (!ciphertext) return null;
  const decrypted = await decryptSerpApiKey(
    OPEN_PAGE_RANK_PROVIDER_ID,
    ciphertext,
  );
  return decrypted ? parseStoredPayload(decrypted) : null;
}

function normalizeSettingsConfig(
  raw?: StoredOprPayload["settings"],
): OpenPageRankSettingsConfig {
  return {
    enabled: raw?.enabled ?? DEFAULT_OPEN_PAGE_RANK_SETTINGS.enabled,
    allowPaidPlans:
      raw?.allowPaidPlans ?? DEFAULT_OPEN_PAGE_RANK_SETTINGS.allowPaidPlans,
    monthlyDomainBudget:
      raw?.monthlyDomainBudget ??
      DEFAULT_OPEN_PAGE_RANK_SETTINGS.monthlyDomainBudget,
    maxDomainsPerOperation: Math.min(
      OPEN_PAGE_RANK_MAX_BULK_DOMAINS,
      raw?.maxDomainsPerOperation ??
        DEFAULT_OPEN_PAGE_RANK_SETTINGS.maxDomainsPerOperation,
    ),
    cachePolicy:
      raw?.cachePolicy ?? DEFAULT_OPEN_PAGE_RANK_SETTINGS.cachePolicy,
    automaticEnrichmentEnabled: false,
    maxRetries: 0,
    allowExternalAiTransmission:
      raw?.allowExternalAiTransmission ??
      DEFAULT_OPEN_PAGE_RANK_SETTINGS.allowExternalAiTransmission,
    lastHealthAsOf: raw?.lastHealthAsOf ?? null,
    lastUsageSnapshot: raw?.lastUsageSnapshot ?? null,
    lastCheckedAt: raw?.lastCheckedAt ?? null,
    lastTestError: raw?.lastTestError ?? null,
  };
}

export type OpenPageRankEffectiveConfig = {
  configured: boolean;
  source: OpenPageRankConfigSource;
  apiKey: string | null;
  settings: OpenPageRankSettingsConfig;
};

export async function resolveOpenPageRankConfig(input: {
  organizationId: string;
  projectId?: string;
}): Promise<OpenPageRankEffectiveConfig> {
  const row = input.projectId
    ? ((await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        OPEN_PAGE_RANK_PROVIDER_ID,
      )) ??
      (await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        OPEN_PAGE_RANK_PROVIDER_ID,
      )))
    : await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        OPEN_PAGE_RANK_PROVIDER_ID,
      );

  const rowSource: OpenPageRankConfigSource = row
    ? row.projectId
      ? "project"
      : "organization"
    : "none";
  const payload = await decryptOprPayload(row?.credentialsCiphertext);
  const storedKey = payload?.apiKey?.trim() || null;
  const fallback = storedKey ? null : await resolveFallbackEnvKey();
  const apiKey = storedKey ?? fallback?.apiKey ?? null;
  const source: OpenPageRankConfigSource = storedKey
    ? rowSource
    : fallback && fallback.source !== "none"
      ? fallback.source
      : rowSource;

  const settings = normalizeSettingsConfig({
    ...payload?.settings,
    enabled: payload?.settings?.enabled ?? (row ? row.enabled : false),
  });

  return {
    configured: Boolean(apiKey),
    source,
    apiKey,
    settings,
  };
}

export type OpenPageRankSettingsView = {
  configured: boolean;
  source: OpenPageRankConfigSource;
  maskedApiKey: string | null;
  settings: OpenPageRankSettingsConfig;
  localMonthlyQuota: {
    monthKey: string;
    committedUnits: number;
    degradedUnits: number;
    reservedUnits: number;
    effectiveMonthlyExposure: number;
    lastProviderUsed: number | null;
    lastProviderRemaining: number | null;
  };
  governance: OpenPageRankGovernanceAssessment;
};

export type OpenPageRankConnectionTestResult = {
  ok: boolean;
  checkedAt: string;
  latencyMs: number;
  asOf: string | null;
  usage: OpenPageRankUsageSnapshot | null;
  errorCode: string | null;
  message: string;
};

export async function getOpenPageRankSettingsView(input: {
  organizationId: string;
  projectId?: string;
}): Promise<OpenPageRankSettingsView> {
  const effective = await resolveOpenPageRankConfig(input);
  const acctFp = effective.apiKey
    ? await fingerprintOpenPageRankKey(effective.apiKey)
    : "opr_unconfigured";
  const quotaSummary = await getOpenPageRankQuotaSummary({
    organizationId: input.organizationId,
    accountFingerprint: acctFp,
  }).catch(() => ({
    monthKey: new Date().toISOString().slice(0, 7),
    committedUnits: 0,
    degradedUnits: 0,
    reservedUnits: 0,
    effectiveMonthlyExposure: 0,
    lastProviderUsed: null,
    lastProviderRemaining: null,
  }));

  return {
    configured: effective.configured,
    source: effective.source,
    maskedApiKey: maskSerpApiKey(effective.apiKey),
    settings: effective.settings,
    localMonthlyQuota: {
      monthKey: quotaSummary.monthKey,
      committedUnits: quotaSummary.committedUnits,
      degradedUnits: quotaSummary.degradedUnits,
      reservedUnits: quotaSummary.reservedUnits,
      effectiveMonthlyExposure: quotaSummary.effectiveMonthlyExposure,
      lastProviderUsed: quotaSummary.lastProviderUsed,
      lastProviderRemaining: quotaSummary.lastProviderRemaining,
    },
    governance: assessOpenPageRankGovernance({
      planTier: effective.settings.lastUsageSnapshot?.tier ?? "free",
      cachePolicy: effective.settings.cachePolicy,
    }),
  };
}

export const openPageRankSettingsPatchSchema = z.object({
  apiKey: z.string().max(300).optional(),
  enabled: z.boolean().optional(),
  allowPaidPlans: z.boolean().optional(),
  monthlyDomainBudget: z
    .number()
    .int()
    .min(0)
    .max(OPEN_PAGE_RANK_FREE_MONTHLY_DOMAINS * 134)
    .optional(),
  maxDomainsPerOperation: z
    .number()
    .int()
    .min(1)
    .max(OPEN_PAGE_RANK_MAX_BULK_DOMAINS)
    .optional(),
  cachePolicy: z
    .enum(["request_scoped", "ephemeral_24h", "disabled"])
    .optional(),
  allowExternalAiTransmission: z.boolean().optional(),
  lastHealthAsOf: z.string().nullable().optional(),
  lastUsageSnapshot: usageSnapshotSchema.nullable().optional(),
  lastCheckedAt: z.string().nullable().optional(),
  lastTestError: z.string().nullable().optional(),
});

export type SaveOpenPageRankSettingsPatch = z.infer<
  typeof openPageRankSettingsPatchSchema
>;

export async function saveOpenPageRankSettings(input: {
  organizationId: string;
  projectId?: string;
  patch: SaveOpenPageRankSettingsPatch;
}): Promise<OpenPageRankSettingsView> {
  const safePatch = openPageRankSettingsPatchSchema.parse(input.patch);
  const existingRow = input.projectId
    ? await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        OPEN_PAGE_RANK_PROVIDER_ID,
      )
    : await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        OPEN_PAGE_RANK_PROVIDER_ID,
      );
  const existingPayload = await decryptOprPayload(
    existingRow?.credentialsCiphertext,
  );
  const current = await resolveOpenPageRankConfig({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const nextKey =
    safePatch.apiKey?.trim() || existingPayload?.apiKey || undefined;
  const merged = normalizeSettingsConfig({ ...current.settings, ...safePatch });

  const ciphertext = await encryptSerpApiKey(
    OPEN_PAGE_RANK_PROVIDER_ID,
    JSON.stringify({
      ...(nextKey ? { apiKey: nextKey } : {}),
      settings: {
        enabled: merged.enabled,
        allowPaidPlans: merged.allowPaidPlans,
        monthlyDomainBudget: merged.monthlyDomainBudget,
        maxDomainsPerOperation: merged.maxDomainsPerOperation,
        cachePolicy: merged.cachePolicy,
        allowExternalAiTransmission: merged.allowExternalAiTransmission,
        lastHealthAsOf: merged.lastHealthAsOf,
        lastUsageSnapshot: merged.lastUsageSnapshot,
        lastCheckedAt: merged.lastCheckedAt,
        lastTestError: merged.lastTestError,
      },
    } satisfies StoredOprPayload),
  );
  if (!ciphertext) {
    throw new AppError(
      "INTERNAL_ERROR",
      "Server encryption secret unavailable for Open Page Rank settings.",
    );
  }

  const rowInput = {
    enabled: merged.enabled,
    circuitBreakerEnabled: true,
    maxRetries: 0,
    priority: 4,
    credentialsCiphertext: ciphertext,
  };
  if (input.projectId) {
    await SeoProviderSettingsRepository.upsertProjectProviderSettingsRow(
      input.projectId,
      OPEN_PAGE_RANK_PROVIDER_ID,
      rowInput,
    );
  } else {
    await SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow(
      input.organizationId,
      OPEN_PAGE_RANK_PROVIDER_ID,
      rowInput,
    );
  }
  return getOpenPageRankSettingsView({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
}

export async function removeOpenPageRankSettings(input: {
  organizationId: string;
  projectId?: string;
}): Promise<OpenPageRankSettingsView> {
  if (input.projectId) {
    await SeoProviderSettingsRepository.deleteProjectProviderSettings(
      input.projectId,
      OPEN_PAGE_RANK_PROVIDER_ID,
    );
  } else {
    await SeoProviderSettingsRepository.deleteOrganizationProviderSettings(
      input.organizationId,
      OPEN_PAGE_RANK_PROVIDER_ID,
    );
  }
  return getOpenPageRankSettingsView(input);
}

/** Tests Open Page Rank connectivity via `/v1/health` and `/v1/usage` ONLY (0 domains, 0 retries, $0). */
export async function testOpenPageRankConnection(input: {
  organizationId: string;
  projectId?: string;
  apiKey?: string;
  fetchFn?: typeof fetch;
}): Promise<OpenPageRankConnectionTestResult> {
  const effective = await resolveOpenPageRankConfig({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const candidateKey = input.apiKey?.trim() || effective.apiKey;
  const checkedAt = new Date().toISOString();
  if (!candidateKey) {
    return {
      ok: false,
      checkedAt,
      latencyMs: 0,
      asOf: null,
      usage: null,
      errorCode: "AUTH_FAILED",
      message: "No Open Page Rank API key is configured.",
    };
  }

  const client = new OpenPageRankClient({
    apiKey: candidateKey,
    fetchFn: input.fetchFn,
  });
  try {
    const [health, usageRes] = await Promise.all([
      client.getHealth(),
      client.getUsage(),
    ]);
    await saveOpenPageRankSettings({
      organizationId: input.organizationId,
      projectId: input.projectId,
      patch: {
        lastHealthAsOf: health.asOf,
        lastUsageSnapshot: usageRes.usage,
        lastCheckedAt: checkedAt,
        lastTestError: null,
      },
    }).catch(() => undefined);

    return {
      ok: true,
      checkedAt,
      latencyMs: Math.round(Math.max(health.latencyMs, usageRes.latencyMs)),
      asOf: health.asOf,
      usage: usageRes.usage,
      errorCode: null,
      message: `Connected (${usageRes.usage.tier} tier · ${usageRes.usage.domainsRemaining.toLocaleString()}/${usageRes.usage.monthlyDomainLimit.toLocaleString()} domains remaining · ${usageRes.usage.requestsPerMinute} req/min).`,
    };
  } catch (err) {
    const oprErr =
      err instanceof OpenPageRankError
        ? err
        : new OpenPageRankError(
            "NETWORK_ERROR",
            err instanceof Error
              ? err.message
              : "Open Page Rank connection test failed.",
          );
    await saveOpenPageRankSettings({
      organizationId: input.organizationId,
      projectId: input.projectId,
      patch: {
        lastCheckedAt: checkedAt,
        lastTestError: `${oprErr.code}: ${oprErr.message}`,
      },
    }).catch(() => undefined);
    return {
      ok: false,
      checkedAt,
      latencyMs: 0,
      asOf: null,
      usage: null,
      errorCode: oprErr.code,
      message: oprErr.message,
    };
  }
}
