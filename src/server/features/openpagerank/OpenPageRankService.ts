/**
 * Application service for explicit user-triggered Open Page Rank enrichment
 * (SERP domain authority, Domain Overview + competitor comparison + on-demand history).
 *
 * Zero automatic lookups on page load; enforces Settings enablement, free-only
 * policy, monthly budget, atomic R2 quota reservation, and no-retry execution.
 */
import {
  fingerprintOpenPageRankKey,
  OpenPageRankClient,
  planOpenPageRankBulkTargets,
  recordOpenPageRankCooldown,
  reserveOpenPageRankQuota,
  type OpenPageRankCasStorage,
} from "@/server/lib/openpagerank";
import {
  OPEN_PAGE_RANK_MAX_BULK_DOMAINS,
  OpenPageRankError,
  type OpenPageRankDomainMetric,
  type OpenPageRankQuotaHeaders,
} from "@/server/lib/openpagerank/types";
import { resolveOpenPageRankConfig } from "@/server/features/settings/services/OpenPageRankSettingsService";

export type OpenPageRankBulkEnrichmentResult = {
  executed: true;
  asOf: string;
  retrievedAt: string;
  latencyMs: number;
  estimatedQuotaCost: number;
  actualQuotaConsumedEstimate: number;
  quotaHeaders: OpenPageRankQuotaHeaders;
  invalidInputs: string[];
  items: OpenPageRankDomainMetric[];
};

export type OpenPageRankCostPreview = {
  enabled: boolean;
  configured: boolean;
  uniqueDomainsCount: number;
  uniqueSubdomainsCount: number;
  estimatedQuotaCost: number;
  invalidInputs: string[];
  monthlyDomainBudget: number;
  lastKnownRemaining: number | null;
  lastKnownAsOf: string | null;
  maxDomainsPerOperation: number;
};

export async function previewOpenPageRankBatchCost(input: {
  organizationId: string;
  projectId: string;
  targets: readonly string[];
}): Promise<OpenPageRankCostPreview> {
  const effective = await resolveOpenPageRankConfig({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  const plan = planOpenPageRankBulkTargets(input.targets);
  return {
    enabled: effective.settings.enabled,
    configured: effective.configured,
    uniqueDomainsCount: plan.uniqueRegisteredDomains.length,
    uniqueSubdomainsCount: plan.uniqueSubdomainHosts.length,
    estimatedQuotaCost: plan.estimatedDomainQuotaUnits,
    invalidInputs: plan.invalidInputs,
    monthlyDomainBudget: effective.settings.monthlyDomainBudget,
    lastKnownRemaining:
      effective.settings.lastUsageSnapshot?.domainsRemaining ?? null,
    lastKnownAsOf:
      effective.settings.lastHealthAsOf ??
      effective.settings.lastUsageSnapshot?.checkedAt ??
      null,
    maxDomainsPerOperation: effective.settings.maxDomainsPerOperation,
  };
}

export async function enrichWithOpenPageRank(input: {
  organizationId: string;
  projectId: string;
  targets: readonly string[];
  includeHistory: boolean;
  fetchFn?: typeof fetch;
  storage?: OpenPageRankCasStorage;
  requireEnabled?: boolean;
}): Promise<OpenPageRankBulkEnrichmentResult> {
  const effective = await resolveOpenPageRankConfig({
    organizationId: input.organizationId,
    projectId: input.projectId,
  });
  if ((input.requireEnabled ?? true) && !effective.settings.enabled) {
    throw new OpenPageRankError(
      "DISABLED",
      "Open Page Rank is disabled in Settings. Enable it before fetching authority metrics.",
    );
  }
  if (!effective.configured || !effective.apiKey) {
    throw new OpenPageRankError(
      "AUTH_FAILED",
      "No Open Page Rank API key is configured in Settings or .env.openpagerank.",
    );
  }

  const plan = planOpenPageRankBulkTargets(input.targets);
  if (plan.queryTargets.length === 0) {
    return {
      executed: true,
      asOf: effective.settings.lastHealthAsOf ?? "",
      retrievedAt: new Date().toISOString(),
      latencyMs: 0,
      estimatedQuotaCost: 0,
      actualQuotaConsumedEstimate: 0,
      quotaHeaders: {
        rateLimitLimit: null,
        rateLimitRemaining: null,
        rateLimitReset: null,
        domainsLimit: null,
        domainsRemaining: null,
        domainsReset: null,
        retryAfterSeconds: null,
      },
      invalidInputs: plan.invalidInputs,
      items: [],
    };
  }

  const maxAllowed = Math.min(
    OPEN_PAGE_RANK_MAX_BULK_DOMAINS,
    effective.settings.maxDomainsPerOperation,
  );
  if (plan.queryTargets.length > maxAllowed) {
    throw new OpenPageRankError(
      "QUOTA_EXHAUSTED",
      `Requested ${plan.queryTargets.length} targets exceeds configured max domains per operation (${maxAllowed}).`,
    );
  }

  const client = new OpenPageRankClient({
    apiKey: effective.apiKey,
    fetchFn: input.fetchFn,
  });
  const acctFp = await fingerprintOpenPageRankKey(effective.apiKey);

  // Fresh non-consuming usage check (0 domain quota cost) ensures free-only
  // plan compliance & current monthly remaining before dispatching bulk lookup.
  const usageBefore = await client.getUsage();
  const reservation = await reserveOpenPageRankQuota({
    organizationId: input.organizationId,
    accountFingerprint: acctFp,
    estimatedUnits: plan.estimatedDomainQuotaUnits,
    monthlyBudget: effective.settings.monthlyDomainBudget,
    maxDomainsPerOperation: effective.settings.maxDomainsPerOperation,
    allowPaidPlans: effective.settings.allowPaidPlans,
    providerTier: usageBefore.usage.tier,
    providerDomainsRemaining: usageBefore.usage.domainsRemaining,
    providerDomainsUsed: usageBefore.usage.domainsUsed,
    requestsPerMinute: usageBefore.usage.requestsPerMinute,
    storage: input.storage,
  });

  try {
    const response = await client.lookupDomainsBulk({
      domains: input.targets,
      includeHistory: input.includeHistory,
    });
    const invalidSet = new Set(
      response.invalidInputs.map((v) => v.toLowerCase()),
    );
    const validDomainsCount = plan.uniqueRegisteredDomains.filter(
      (d) => !invalidSet.has(d.toLowerCase()),
    ).length;
    await reservation.commit(
      validDomainsCount,
      response.quotaHeaders.domainsRemaining ??
        Math.max(0, usageBefore.usage.domainsRemaining - validDomainsCount),
    );
    return {
      executed: true,
      asOf: response.asOf,
      retrievedAt: response.retrievedAt,
      latencyMs: response.latencyMs,
      estimatedQuotaCost: plan.estimatedDomainQuotaUnits,
      actualQuotaConsumedEstimate: validDomainsCount,
      quotaHeaders: response.quotaHeaders,
      invalidInputs: response.invalidInputs,
      items: response.items,
    };
  } catch (err) {
    if (err instanceof OpenPageRankError) {
      if (err.code === "AUTH_FAILED" || err.code === "IPV4_RESTRICTION") {
        await reservation.release();
      } else if (err.code === "RATE_LIMITED") {
        await reservation.release();
        await recordOpenPageRankCooldown({
          organizationId: input.organizationId,
          accountFingerprint: acctFp,
          retryAfterSeconds: err.retryAfterSeconds ?? 60,
          storage: input.storage,
        });
      } else if (err.code === "DEGRADED_METERING") {
        await reservation.markDegraded(err.message);
      } else {
        await reservation.release();
      }
      throw err;
    }
    await reservation.markDegraded(
      err instanceof Error
        ? err.message
        : "Unknown Open Page Rank dispatch error",
    );
    throw err;
  }
}
