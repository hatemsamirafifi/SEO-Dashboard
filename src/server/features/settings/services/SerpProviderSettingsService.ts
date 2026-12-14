/* eslint-disable eslint/max-lines, complexity, eslint/complexity */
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
import { clampProviderRetries } from "@/server/features/serp/retryPolicy";
import {
  DEFAULT_SERPER_CREDIT_SETTINGS,
  DEFAULT_SERPER_FEATURE_FLAGS,
  type SerperCreditSettings,
  type SerperFeatureFlags,
  type SerperUsageEvent,
} from "@/server/lib/serper/types";
import {
  buildSerperAccountHash,
  getSerperAccountAndOrgSpendAsync,
  getSerperUncertainReservations,
  getSerperUsageHistory,
} from "@/server/lib/serper/credits";
import { getCached } from "@/server/lib/r2-cache";

export type AdditionalSerpProviderId = "serper" | "zenserp";
export type SerpCredentialSource =
  | "project"
  | "organization"
  | "environment"
  | "none";

export const DEFAULT_SERP_PRIORITIES = {
  dataforseo: 1,
  serper: 2,
  zenserp: 3,
} as const;

const ENV_NAMES = {
  serper: {
    key: "SERPER_API_KEY",
    enabled: "SERPER_ENABLED",
    circuitBreaker: "SERPER_CIRCUIT_BREAKER_ENABLED",
    retries: "SERPER_MAX_RETRIES",
  },
  zenserp: {
    key: "ZENSERP_API_KEY",
    enabled: "ZENSERP_ENABLED",
    circuitBreaker: "ZENSERP_CIRCUIT_BREAKER_ENABLED",
    retries: "ZENSERP_MAX_RETRIES",
  },
} as const;

export type EffectiveSerpProviderConfig = {
  provider: AdditionalSerpProviderId;
  enabled: boolean;
  circuitBreakerEnabled: boolean;
  maxRetries: number;
  configured: boolean;
  apiKey?: string;
  source: SerpCredentialSource;
  priority: number;
  featureFlags: SerperFeatureFlags;
  creditSettings: SerperCreditSettings;
};

export type SerpProviderSettingsView = Omit<
  EffectiveSerpProviderConfig,
  "apiKey"
> & {
  apiKeyMasked: string | null;
  scope: "organization" | "project";
  override: {
    configured: boolean;
    enabled: boolean;
    circuitBreakerEnabled: boolean;
    maxRetries: number;
    priority: number;
    apiKeyMasked: string | null;
    featureFlags?: SerperFeatureFlags;
    creditSettings?: SerperCreditSettings;
  } | null;
  circuit: ProviderCircuitView;
  localSpend?: {
    dailySpent: number;
    dailyReserved: number;
    dailyUncertain?: number;
    monthlySpent: number;
    monthlyReserved: number;
    monthlyUncertain?: number;
  };
  accountSpend?: {
    dailySpent: number;
    dailyReserved: number;
    dailyUncertain: number;
    monthlySpent: number;
    monthlyReserved: number;
    monthlyUncertain: number;
    searchConsumption: number;
    autocompleteConsumption: number;
    connectionTestConsumption: number;
  };
  uncertainReservationsCount?: number;
  usageHistory?: SerperUsageEvent[];
  lastVerifiedAt?: string | null;
  balanceNote?: string;
};

type StoredSerperPayload = {
  apiKey: string;
  featureFlags?: Partial<SerperFeatureFlags>;
  creditSettings?: Partial<SerperCreditSettings>;
};

function parseStoredSerperPayload(
  decrypted: string | null,
): StoredSerperPayload | null {
  if (!decrypted) return null;
  try {
    const obj = JSON.parse(decrypted) as Record<string, unknown>;
    if (obj && typeof obj === "object" && typeof obj.apiKey === "string") {
      return obj as unknown as StoredSerperPayload;
    }
  } catch {
    // Plain API key string
  }
  return { apiKey: decrypted };
}

function mergeSerperFeatureFlags(
  stored?: Partial<SerperFeatureFlags> | null,
): SerperFeatureFlags {
  return {
    ...DEFAULT_SERPER_FEATURE_FLAGS,
    ...stored,
  };
}

function mergeSerperCreditSettings(
  stored?: Partial<SerperCreditSettings> | null,
): SerperCreditSettings {
  return {
    ...DEFAULT_SERPER_CREDIT_SETTINGS,
    ...stored,
    dailyLimit: Math.max(
      1,
      stored?.dailyLimit ?? DEFAULT_SERPER_CREDIT_SETTINGS.dailyLimit,
    ),
    monthlyLimit: Math.max(
      1,
      stored?.monthlyLimit ?? DEFAULT_SERPER_CREDIT_SETTINGS.monthlyLimit,
    ),
    maxRequestsPerAction: Math.max(
      1,
      Math.min(
        10,
        stored?.maxRequestsPerAction ??
          DEFAULT_SERPER_CREDIT_SETTINGS.maxRequestsPerAction,
      ),
    ),
    cacheTtlSeconds: Math.max(
      3600,
      Math.min(
        2592000,
        stored?.cacheTtlSeconds ??
          DEFAULT_SERPER_CREDIT_SETTINGS.cacheTtlSeconds,
      ),
    ),
  };
}

export { type SerpProviderConnectionTestResult } from "@/server/features/settings/services/SerpProviderConnectionTest";

export { testSerpProviderConnection } from "@/server/features/settings/services/SerpProviderConnectionTest";

function envEnabled(value: string | null | undefined): boolean {
  return value === "true" || value === "1";
}

// Circuit breaker defaults to ON; only an explicit "false"/"0" turns it off.
function envCircuitBreakerEnabled(value: string | null | undefined): boolean {
  return !["false", "0"].includes(value ?? "");
}

export async function resolveEffectiveSerpProviderConfig(input: {
  provider: AdditionalSerpProviderId;
  organizationId?: string | null;
  projectId?: string | null;
}): Promise<EffectiveSerpProviderConfig> {
  const { provider } = input;
  const defaults = DEFAULT_SERP_PRIORITIES[provider];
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
    const decrypted = await decryptSerpApiKey(
      provider,
      row.credentialsCiphertext,
    );
    const parsed = parseStoredSerperPayload(decrypted);
    if (parsed?.apiKey) {
      return {
        provider,
        enabled: settingsRow?.enabled ?? row.enabled,
        circuitBreakerEnabled: row.circuitBreakerEnabled,
        maxRetries: clampProviderRetries(row.maxRetries),
        configured: true,
        apiKey: parsed.apiKey,
        source,
        priority: settingsRow?.priority ?? row.priority ?? defaults,
        featureFlags: mergeSerperFeatureFlags(parsed.featureFlags),
        creditSettings: mergeSerperCreditSettings(parsed.creditSettings),
      };
    }
  }

  const apiKey = await getOptionalEnvValue(ENV_NAMES[provider].key);
  const enabled = envEnabled(
    await getOptionalEnvValue(ENV_NAMES[provider].enabled),
  );
  const circuitBreakerEnabled = envCircuitBreakerEnabled(
    await getOptionalEnvValue(ENV_NAMES[provider].circuitBreaker),
  );
  const envRetriesRaw = await getOptionalEnvValue(ENV_NAMES[provider].retries);
  const envRetries = clampProviderRetries(
    envRetriesRaw === null || envRetriesRaw === undefined
      ? 2
      : Number(envRetriesRaw),
  );
  if (apiKey?.trim()) {
    return {
      provider,
      enabled: settingsRow?.enabled ?? enabled,
      circuitBreakerEnabled:
        settingsRow?.circuitBreakerEnabled ?? circuitBreakerEnabled,
      maxRetries: clampProviderRetries(settingsRow?.maxRetries ?? envRetries),
      configured: true,
      apiKey: apiKey.trim(),
      source: "environment",
      priority: settingsRow?.priority ?? defaults,
      featureFlags: mergeSerperFeatureFlags(null),
      creditSettings: mergeSerperCreditSettings(null),
    };
  }
  return {
    provider,
    enabled: settingsRow?.enabled ?? false,
    circuitBreakerEnabled:
      settingsRow?.circuitBreakerEnabled ?? circuitBreakerEnabled,
    maxRetries: clampProviderRetries(settingsRow?.maxRetries ?? envRetries),
    configured: false,
    source: "none",
    priority: settingsRow?.priority ?? defaults,
    featureFlags: mergeSerperFeatureFlags(null),
    creditSettings: mergeSerperCreditSettings(null),
  };
}

export async function getSerpProviderSettingsView(input: {
  provider: AdditionalSerpProviderId;
  organizationId: string;
  projectId?: string | null;
}): Promise<SerpProviderSettingsView> {
  const effective = await resolveEffectiveSerpProviderConfig(input);
  const row = input.projectId
    ? await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        input.provider,
      )
    : await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        input.provider,
      );
  const overrideDecrypted = row
    ? await decryptSerpApiKey(input.provider, row.credentialsCiphertext)
    : null;
  const overrideParsed = parseStoredSerperPayload(overrideDecrypted);
  const overrideKey = overrideParsed?.apiKey ?? null;
  const { apiKey: _apiKey, ...safeEffective } = effective;
  const credentialFingerprint = await fingerprintProviderCredential(
    input.provider,
    [effective.apiKey],
  );
  const isSerper = input.provider === "serper";
  const accountHash =
    isSerper && effective.apiKey
      ? buildSerperAccountHash(effective.apiKey)
      : "unconfigured";
  const spendSummary = isSerper
    ? await getSerperAccountAndOrgSpendAsync({
        organizationId: input.organizationId,
        accountHash,
      })
    : undefined;
  const localSpend = spendSummary?.organization;
  const accountSpend = spendSummary
    ? {
        ...spendSummary.account,
        searchConsumption: spendSummary.telemetry.searchConsumption,
        autocompleteConsumption: spendSummary.telemetry.autocompleteConsumption,
        connectionTestConsumption:
          spendSummary.telemetry.connectionTestConsumption,
      }
    : undefined;
  const uncertainReservationsCount = isSerper
    ? (await getSerperUncertainReservations(input.organizationId, 20)).length
    : undefined;
  const usageHistory = isSerper
    ? await getSerperUsageHistory(input.organizationId, 15)
    : undefined;
  const rawLastVerified = isSerper
    ? await getCached(`serper:last_verified:org=${input.organizationId}`).catch(
        () => null,
      )
    : null;
  const lastVerifiedAt =
    typeof rawLastVerified === "string" ? rawLastVerified : null;
  return {
    ...safeEffective,
    apiKeyMasked: maskSerpApiKey(effective.apiKey),
    scope: input.projectId ? "project" : "organization",
    override: row
      ? {
          configured: Boolean(overrideKey),
          enabled: row.enabled,
          circuitBreakerEnabled: row.circuitBreakerEnabled,
          maxRetries: clampProviderRetries(row.maxRetries),
          priority: row.priority ?? DEFAULT_SERP_PRIORITIES[input.provider],
          apiKeyMasked: maskSerpApiKey(overrideKey),
          featureFlags: overrideParsed?.featureFlags
            ? mergeSerperFeatureFlags(overrideParsed.featureFlags)
            : undefined,
          creditSettings: overrideParsed?.creditSettings
            ? mergeSerperCreditSettings(overrideParsed.creditSettings)
            : undefined,
        }
      : null,
    circuit: getProviderCircuitView({
      provider: input.provider,
      organizationId: input.organizationId,
      projectId: effective.source === "project" ? input.projectId : null,
      credentialFingerprint,
    }),
    localSpend,
    accountSpend,
    uncertainReservationsCount,
    usageHistory,
    lastVerifiedAt,
    balanceNote: isSerper
      ? "Serper.dev does not expose a live balance endpoint; track local usage caps below."
      : undefined,
  };
}

export async function saveSerpProviderSettings(input: {
  provider: AdditionalSerpProviderId;
  organizationId: string;
  projectId?: string | null;
  patch: {
    apiKey?: string;
    enabled?: boolean;
    circuitBreakerEnabled?: boolean;
    maxRetries?: number;
    priority?: number;
    featureFlags?: Partial<SerperFeatureFlags>;
    creditSettings?: Partial<SerperCreditSettings>;
  };
}): Promise<SerpProviderSettingsView> {
  const row = input.projectId
    ? await SeoProviderSettingsRepository.getProjectProviderSettingsRow(
        input.projectId,
        input.provider,
      )
    : await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        input.organizationId,
        input.provider,
      );
  const existingDecrypted = row?.credentialsCiphertext
    ? await decryptSerpApiKey(input.provider, row.credentialsCiphertext)
    : null;
  const existingParsed = parseStoredSerperPayload(existingDecrypted);
  const nextApiKey =
    input.patch.apiKey?.trim() || existingParsed?.apiKey || null;
  let ciphertext = row?.credentialsCiphertext ?? null;
  if (
    input.patch.apiKey?.trim() ||
    (nextApiKey &&
      (input.patch.featureFlags !== undefined ||
        input.patch.creditSettings !== undefined))
  ) {
    const payloadToEncrypt =
      input.provider === "serper" &&
      (input.patch.featureFlags !== undefined ||
        input.patch.creditSettings !== undefined ||
        existingParsed?.featureFlags !== undefined ||
        existingParsed?.creditSettings !== undefined)
        ? JSON.stringify({
            apiKey: nextApiKey,
            featureFlags: mergeSerperFeatureFlags({
              ...existingParsed?.featureFlags,
              ...input.patch.featureFlags,
            }),
            creditSettings: mergeSerperCreditSettings({
              ...existingParsed?.creditSettings,
              ...input.patch.creditSettings,
            }),
          })
        : (nextApiKey ?? "");
    ciphertext = await encryptSerpApiKey(input.provider, payloadToEncrypt);
    if (!ciphertext) {
      throw new AppError(
        "INTERNAL_ERROR",
        "Credential encryption is not configured on this deployment. Set AI_CREDENTIALS_ENCRYPTION_KEY or BETTER_AUTH_SECRET.",
      );
    }
  }
  const update = {
    enabled: input.patch.enabled ?? row?.enabled ?? true,
    circuitBreakerEnabled:
      input.patch.circuitBreakerEnabled ?? row?.circuitBreakerEnabled ?? true,
    maxRetries: clampProviderRetries(
      input.patch.maxRetries ?? row?.maxRetries ?? 2,
    ),
    priority:
      input.patch.priority ??
      row?.priority ??
      DEFAULT_SERP_PRIORITIES[input.provider],
    credentialsCiphertext: ciphertext,
  };
  if (input.projectId) {
    await SeoProviderSettingsRepository.upsertProjectProviderSettingsRow(
      input.projectId,
      input.provider,
      update,
    );
  } else {
    await SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow(
      input.organizationId,
      input.provider,
      update,
    );
  }

  // Changing the circuit-breaker setting must clear stale runtime memory so a
  // disabled breaker leaves no OPEN circuit behind and a re-enabled one starts
  // CLOSED. Mirrors the identity used by getSerpProviderSettingsView.
  if (input.patch.circuitBreakerEnabled !== undefined) {
    const effective = await resolveEffectiveSerpProviderConfig(input);
    const projectId = effective.source === "project" ? input.projectId : null;
    closeProviderCircuit({
      provider: input.provider,
      organizationId: input.organizationId,
      projectId,
      credentialFingerprint: await fingerprintProviderCredential(
        input.provider,
        [effective.apiKey],
      ),
    });
  }

  return getSerpProviderSettingsView(input);
}

export async function removeSerpProviderSettings(input: {
  provider: AdditionalSerpProviderId;
  organizationId: string;
  projectId?: string | null;
}): Promise<SerpProviderSettingsView> {
  if (input.projectId) {
    await SeoProviderSettingsRepository.deleteProjectProviderSettings(
      input.projectId,
      input.provider,
    );
  } else {
    await SeoProviderSettingsRepository.deleteOrganizationProviderSettings(
      input.organizationId,
      input.provider,
    );
  }
  return getSerpProviderSettingsView(input);
}
