import { z } from "zod";
import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import { SeoProviderSettingsRepository } from "@/server/features/settings/repositories/SeoProviderSettingsRepository";
import { decryptSerpApiKey } from "@/server/features/settings/serpProviderCrypto";
import {
  DEFAULT_OPEN_PAGE_RANK_SETTINGS,
  OPEN_PAGE_RANK_FREE_MONTHLY_DOMAINS,
  OPEN_PAGE_RANK_MAX_BULK_DOMAINS,
  type OpenPageRankSettingsConfig,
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

export type StoredOprPayload = z.infer<typeof storedOprPayloadSchema>;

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

export async function decryptOprPayload(
  ciphertext: string | null | undefined,
): Promise<StoredOprPayload | null> {
  if (!ciphertext) return null;
  const decrypted = await decryptSerpApiKey(
    OPEN_PAGE_RANK_PROVIDER_ID,
    ciphertext,
  );
  return decrypted ? parseStoredPayload(decrypted) : null;
}

export function normalizeSettingsConfig(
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
