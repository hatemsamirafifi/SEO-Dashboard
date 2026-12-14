import { getOptionalEnvValue } from "@/server/lib/runtime-env";
import { SeoProviderSettingsRepository } from "@/server/features/settings/repositories/SeoProviderSettingsRepository";
import {
  decryptSerpApiKey,
  encryptSerpApiKey,
} from "@/server/features/settings/serpProviderCrypto";
import {
  DEFAULT_KEYWORD_PLANNER_CONFIG,
  parseKeywordPlannerConfig,
  type GoogleAdsKeywordPlannerConfig,
} from "@/server/lib/google-ads-keyword-planner/config";
import { resolveCloudProjectContext } from "@/server/lib/google-ads-keyword-planner/auth";
import {
  GOOGLE_ADS_KEYWORD_PLANNER_ENABLED_ENV,
  GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
  computeKeywordPlannerAccountHash,
  computeKeywordPlannerAuthContextHash,
  isKeywordPlannerEnvEnabled,
} from "@/server/lib/google-ads-keyword-planner/types";

/**
 * Encrypted config storage plumbing for the organization-scoped shared
 * planner provider: load (decrypt + Zod-parse + clamp), persist
 * (encrypt + org-row upsert) and effective resolution, shared by the
 * settings service and the manual connection verification. Rows are keyed
 * by (organizationId, provider) with projectId NULL — never project-scoped.
 */

export type ResolvedKeywordPlannerConfig = {
  config: GoogleAdsKeywordPlannerConfig;
  envEnabled: boolean;
  effectiveEnabled: boolean;
  /**
   * Customer-level budget + rate-limit quota key (SHA-256 of the customer id
   * ONLY — `loginCustomerId` / `grantAccountId` can never fork a bucket).
   */
  accountHash: string | null;
  /** Auth-context attribution hash (recorded on ledgers; never a quota key). */
  authContextHash: string | null;
  /** Non-secret Cloud project context for the independent cloud ledger. */
  cloudProjectContext: string | null;
};

export async function loadStoredKeywordPlannerConfig(
  organizationId: string,
): Promise<GoogleAdsKeywordPlannerConfig> {
  try {
    const row =
      await SeoProviderSettingsRepository.getOrganizationProviderSettingsRow(
        organizationId,
        GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
      );
    if (!row?.credentialsCiphertext)
      return { ...DEFAULT_KEYWORD_PLANNER_CONFIG };
    const decrypted = await decryptSerpApiKey(
      GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
      row.credentialsCiphertext,
    );
    if (!decrypted) return { ...DEFAULT_KEYWORD_PLANNER_CONFIG };
    return parseKeywordPlannerConfig(JSON.parse(decrypted));
  } catch {
    // Unavailable settings storage (or isolated unit tests without a DB):
    // the provider resolves to its default disabled configuration — reads
    // fail safe (blocked), writes keep propagating their own errors.
    return { ...DEFAULT_KEYWORD_PLANNER_CONFIG };
  }
}

export async function persistMergedKeywordPlannerConfig(
  organizationId: string,
  merged: GoogleAdsKeywordPlannerConfig,
): Promise<boolean> {
  const ciphertext = await encryptSerpApiKey(
    GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
    JSON.stringify(merged),
  );
  if (!ciphertext) return false; // never replace good settings with nothing
  await SeoProviderSettingsRepository.upsertOrganizationProviderSettingsRow(
    organizationId,
    GOOGLE_ADS_KEYWORD_PLANNER_PROVIDER_ID,
    {
      enabled: merged.enabled,
      circuitBreakerEnabled: true,
      maxRetries: 0,
      priority: null,
      credentialsCiphertext: ciphertext,
    },
  );
  return true;
}

async function resolveIdentityKeys(
  config: GoogleAdsKeywordPlannerConfig,
): Promise<{
  accountHash: string | null;
  authContextHash: string | null;
  cloudProjectContext: string | null;
}> {
  if (!config.customerId || !config.grantAccountId) {
    return {
      accountHash: null,
      authContextHash: null,
      cloudProjectContext: null,
    };
  }
  // Customer-level quota key depends ONLY on the 10-digit customer id, so
  // the same physical customer keeps ONE budget & rate-limit bucket no
  // matter which grant reference or manager (login) id is configured.
  const accountHash = await computeKeywordPlannerAccountHash({
    customerId: config.customerId,
    loginCustomerId: config.loginCustomerId,
    grantAccountId: config.grantAccountId,
  });
  const authContextHash = await computeKeywordPlannerAuthContextHash({
    customerId: config.customerId,
    loginCustomerId: config.loginCustomerId,
    grantAccountId: config.grantAccountId,
  });
  const cloudProjectContext = await resolveCloudProjectContext();
  return { accountHash, authContextHash, cloudProjectContext };
}

/**
 * Org-isolated resolution for Keyword Research & SAM (Brief 2): env flag +
 * stored config + customer quota key + auth-context attribution + Cloud
 * project context. Strictly organization-scoped.
 */
export async function resolveEffectiveKeywordPlannerConfig(input: {
  organizationId: string;
}): Promise<ResolvedKeywordPlannerConfig> {
  const config = await loadStoredKeywordPlannerConfig(input.organizationId);
  const envEnabled = isKeywordPlannerEnvEnabled(
    await getOptionalEnvValue(GOOGLE_ADS_KEYWORD_PLANNER_ENABLED_ENV),
  );
  const identity = await resolveIdentityKeys(config);
  return {
    config,
    envEnabled,
    effectiveEnabled: envEnabled && config.enabled,
    accountHash: identity.accountHash,
    authContextHash: identity.authContextHash,
    cloudProjectContext: identity.cloudProjectContext,
  };
}
