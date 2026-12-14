import { resolveEffectiveMangoolsConfig } from "@/server/features/settings/services/MangoolsSettingsService";
import {
  buildAccountHashFromKey,
  type MangoolsCacheScope,
} from "@/server/lib/mangools/credits";

/**
 * Resolve organization + project + account fingerprint cache scope without
 * making any external network requests.
 */
export async function resolveMangoolsCacheScope(
  organizationId: string,
  projectId: string,
): Promise<MangoolsCacheScope> {
  try {
    const config = await resolveEffectiveMangoolsConfig({
      organizationId,
      projectId,
    });
    return {
      organizationId,
      projectId,
      accountFingerprint: config.apiKey
        ? buildAccountHashFromKey(config.apiKey)
        : "unconfigured",
    };
  } catch {
    return {
      organizationId,
      projectId,
    };
  }
}
