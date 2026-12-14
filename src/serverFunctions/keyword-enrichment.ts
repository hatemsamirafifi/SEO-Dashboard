import { createServerFn } from "@tanstack/react-start";
import { requireProjectContext } from "@/serverFunctions/middleware";
import { resolveMarket } from "@/shared/keyword-locations";
import {
  executeSelectiveEnrichmentSchema,
  getProviderCapabilitiesSchema,
  previewSelectiveEnrichmentSchema,
  saveKeywordRelevanceOverrideSchema,
} from "@/types/schemas/keywords";

/**
 * Persist or clear a user relevance classification override for a keyword in R2 (0 credits).
 */
export const saveKeywordRelevanceOverrideFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(saveKeywordRelevanceOverrideSchema)
  .handler(async ({ data, context }) => {
    const mod =
      await import("@/server/features/keywords/services/research/project-relevance");
    const overrides = await mod.saveProjectRelevanceOverride({
      organizationId: context.organizationId,
      projectId: context.projectId,
      keyword: data.keyword,
      category: data.category,
    });
    return { overrides };
  });

/**
 * Read-only provider capability matrix (0 credits).
 */
export const getProviderCapabilitiesFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getProviderCapabilitiesSchema)
  .handler(async () => {
    const mod =
      await import("@/server/features/keywords/services/research/provider-capabilities");
    return {
      capabilities: mod.getProviderCapabilityMatrix(),
      creditsConsumed: 0 as const,
    };
  });

/**
 * 0-credit cache-first preview of selective metric enrichment + independent provider budgets.
 */
export const previewSelectiveEnrichmentFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(previewSelectiveEnrichmentSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(
      {
        locationCode: data.locationCode,
        languageCode: data.languageCode,
      },
      context.project,
    );
    const mod =
      await import("@/server/features/keywords/services/research/selective-enrichment");
    return mod.previewSelectiveMetricEnrichment(
      {
        projectId: context.projectId,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        keywords: data.keywords,
        fields: data.fields,
        provider: data.provider,
        includeLowRelevance: data.includeLowRelevance,
        refreshStale: data.refreshStale,
        seedKeyword: data.seedKeyword,
      },
      context,
    );
  });

/**
 * Execute selective metric enrichment after explicit confirmation & single-use token verification.
 */
export const executeSelectiveEnrichmentFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(executeSelectiveEnrichmentSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(
      {
        locationCode: data.locationCode,
        languageCode: data.languageCode,
      },
      context.project,
    );
    const mod =
      await import("@/server/features/keywords/services/research/selective-enrichment");
    return mod.executeSelectiveMetricEnrichment(
      {
        projectId: context.projectId,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        keywords: data.keywords,
        fields: data.fields,
        provider: data.provider,
        confirmedByUser: data.confirmedByUser,
        confirmationToken: data.confirmationToken,
      },
      context,
    );
  });
