import { AppError } from "@/server/lib/errors";
import { SeoProviderSettingsRepository } from "@/server/features/settings/repositories/SeoProviderSettingsRepository";
import {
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
  OpenPageRankError,
  type OpenPageRankSettingsConfig,
  type OpenPageRankUsageSnapshot,
} from "@/server/lib/openpagerank/types";
import {
  OPEN_PAGE_RANK_PROVIDER_ID,
  decryptOprPayload,
  normalizeSettingsConfig,
  openPageRankSettingsPatchSchema,
  resolveOpenPageRankConfig,
  type OpenPageRankConfigSource,
  type OpenPageRankEffectiveConfig,
  type SaveOpenPageRankSettingsPatch,
  type StoredOprPayload,
} from "./OpenPageRankConfigResolver";

export {
  OPEN_PAGE_RANK_PROVIDER_ID,
  openPageRankSettingsPatchSchema,
  resolveOpenPageRankConfig,
};
export type {
  OpenPageRankConfigSource,
  OpenPageRankEffectiveConfig,
  SaveOpenPageRankSettingsPatch,
};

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
