import { createServerFn } from "@tanstack/react-start";
import {
  deleteSavedKeywordTagSchema,
  researchKeywordsSchema,
  keywordResearchSeedMetricsSchema,
  enrichKeywordResearchCandidatesSchema,
  saveKeywordsSchema,
  getSavedKeywordsSchema,
  exportSavedKeywordsSchema,
  removeSavedKeywordsSchema,
  refreshSavedKeywordMetricsSchema,
  serpAnalysisSchema,
  updateSavedKeywordTagSchema,
  updateSavedKeywordTagsSchema,
  checkOnDemandKdSchema,
  calculateOnDemandKdSchema,
  cachedMangoolsKdHydrationSchema,
  analyzeCachedCompetitionSchema,
  checkSerperDiscoverySchema,
  getUnifiedCachedKeywordsSchema,
  getKeywordSavedAndTrackedStatusSchema,
  runSerperDiscoverySchema,
} from "@/types/schemas/keywords";
import {
  KeywordResearchService,
  type SerpAnalysisResult,
} from "@/server/features/keywords/services/KeywordResearchService";
import { requireProjectContext } from "@/serverFunctions/middleware";
import { resolveMarket } from "@/shared/keyword-locations";

function shouldUseKeywordE2eFixtures() {
  return import.meta.env.VITE_E2E_KEYWORD_FIXTURES === "1";
}

async function getKeywordE2eFixtures() {
  return import("../../e2e/fixtures/keyword-research-fixtures");
}

async function getKdE2eFixtures() {
  return import("../../e2e/fixtures/keyword-difficulty-e2e-fixtures");
}

export const researchKeywords = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(researchKeywordsSchema)
  .handler(async ({ data, context }) => {
    const input = {
      ...data,
      ...resolveMarket(data, context.project),
      projectId: context.projectId,
    };
    if (shouldUseKeywordE2eFixtures()) {
      const fixtures = await getKeywordE2eFixtures();
      return fixtures.getKeywordResearchFixture(input);
    }

    return KeywordResearchService.research(input, context);
  });

export const getKeywordResearchSeedMetrics = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(keywordResearchSeedMetricsSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(data, context.project);
    if (shouldUseKeywordE2eFixtures()) {
      return (await getKeywordE2eFixtures()).getSeedMetricsFixture(
        data.keyword,
        market.locationCode,
      );
    }
    const service =
      await import("@/server/features/keywords/services/research/market-metrics");
    return service.getKeywordResearchSeedMetrics(
      { ...market, projectId: context.projectId, keyword: data.keyword },
      context,
    );
  });

export const enrichKeywordResearchCandidates = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(enrichKeywordResearchCandidatesSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(data, context.project);
    if (shouldUseKeywordE2eFixtures()) {
      return (await getKeywordE2eFixtures()).getCandidateMetricsFixture(
        data.keywords,
        market.locationCode,
      );
    }
    const service =
      await import("@/server/features/keywords/services/research/market-metrics");
    return service.enrichKeywordResearchCandidates(
      { ...market, projectId: context.projectId, keywords: data.keywords },
      context,
    );
  });

export const saveKeywords = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(saveKeywordsSchema)
  .handler(async ({ data, context }) => {
    return KeywordResearchService.saveKeywords({
      ...data,
      ...resolveMarket(data, context.project),
      projectId: context.projectId,
    });
  });

export const getSavedKeywords = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getSavedKeywordsSchema)
  .handler(async ({ data, context }) => {
    return KeywordResearchService.getSavedKeywords(
      {
        ...data,
        projectId: context.projectId,
      },
      { organizationId: context.organizationId },
    );
  });

export const exportSavedKeywords = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(exportSavedKeywordsSchema)
  .handler(async ({ data, context }) => {
    return KeywordResearchService.exportSavedKeywords(
      {
        ...data,
        projectId: context.projectId,
      },
      { organizationId: context.organizationId },
    );
  });

export const updateSavedKeywordTags = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(updateSavedKeywordTagsSchema)
  .handler(async ({ data, context }) => {
    return KeywordResearchService.updateSavedKeywordTags({
      ...data,
      projectId: context.projectId,
    });
  });

export const updateSavedKeywordTag = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(updateSavedKeywordTagSchema)
  .handler(async ({ data, context }) => {
    return KeywordResearchService.updateSavedKeywordTag({
      ...data,
      projectId: context.projectId,
    });
  });

export const deleteSavedKeywordTag = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(deleteSavedKeywordTagSchema)
  .handler(async ({ data, context }) => {
    return KeywordResearchService.deleteSavedKeywordTag({
      ...data,
      projectId: context.projectId,
    });
  });

export const removeSavedKeywords = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(removeSavedKeywordsSchema)
  .handler(async ({ data, context }) => {
    return KeywordResearchService.removeSavedKeywords(context.projectId, data);
  });

export const refreshSavedKeywordMetrics = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(refreshSavedKeywordMetricsSchema)
  .handler(async ({ context }) => {
    return KeywordResearchService.refreshSavedKeywordMetrics(
      { projectId: context.projectId },
      context,
    );
  });

export const getSerpAnalysis = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(serpAnalysisSchema)
  .handler(async ({ data, context }): Promise<SerpAnalysisResult> => {
    // E2E fixture branch (spec 011, T017): deterministic analysis so the
    // mobile card view is verifiable without a live provider. Production
    // path unchanged.
    if (shouldUseKeywordE2eFixtures()) {
      const fixtures = await getKeywordE2eFixtures();
      return fixtures.getSerpAnalysisFixture(data.keyword);
    }
    return KeywordResearchService.getSerpAnalysis(
      {
        ...data,
        ...resolveMarket(data, context.project),
        projectId: context.projectId,
      },
      context,
    );
  });

export const checkOnDemandKeywordDifficulty = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(checkOnDemandKdSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(data, context.project);
    if (shouldUseKeywordE2eFixtures()) {
      return (await getKdE2eFixtures()).getCheckOnDemandKdFixture({
        ...market,
        keyword: data.keyword,
        platform: data.platform ?? "desktop",
      });
    }
    const service =
      await import("@/server/features/keywords/services/research/on-demand-kd");
    return service.checkOnDemandKdStatus(
      {
        ...market,
        projectId: context.projectId,
        keyword: data.keyword,
        platform: data.platform,
      },
      context,
    );
  });

export const calculateOnDemandKeywordDifficulty = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(calculateOnDemandKdSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(data, context.project);
    const service =
      await import("@/server/features/keywords/services/research/on-demand-kd");
    return service.calculateOnDemandKd(
      {
        ...market,
        projectId: context.projectId,
        keyword: data.keyword,
        platform: data.platform,
        confirmedByUser: data.confirmedByUser,
        confirmationToken: data.confirmationToken,
      },
      context,
    );
  });

/**
 * 0-credit cache-only Mangools KD hydration. Reads the scoped local cache for
 * the exact (keyword, location, language, platform) scopes and NEVER calls
 * the Mangools API (no `/kwfinder/requests` or `/limits` on page load or
 * search).
 */
export const getCachedMangoolsKdHydration = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(cachedMangoolsKdHydrationSchema)
  .handler(async ({ data, context }) => {
    const locationCode = data.locationCode ?? context.project.locationCode;
    if (shouldUseKeywordE2eFixtures()) {
      return (await getKdE2eFixtures()).getCachedMangoolsKdHydrationFixture({
        keywords: data.keywords,
        locationCode,
        languageCode: data.languageCode ?? context.project.languageCode ?? "ar",
        platform: data.platform ?? "desktop",
      });
    }
    const service =
      await import("@/server/features/keywords/services/research/cached-kd-hydration");
    return service.getCachedKeywordKdBatch(
      {
        projectId: context.projectId,
        keywords: data.keywords,
        locationCode,
        languageCode: data.languageCode,
        platform: data.platform,
      },
      context,
    );
  });

export const analyzeCachedKeywordCompetitionFn = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(analyzeCachedCompetitionSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(
      { locationCode: data.locationCode, languageCode: data.languageCode },
      context.project,
    );
    if (shouldUseKeywordE2eFixtures()) {
      return (await getKdE2eFixtures()).getAnalyzeCachedCompetitionFixture({
        ...market,
        keyword: data.keyword,
        platform: data.platform ?? "desktop",
      });
    }
    const service =
      await import("@/server/features/keywords/services/research/cached-competition");
    return service.analyzeCachedKeywordCompetition(
      {
        ...market,
        projectId: context.projectId,
        keyword: data.keyword,
        platform: data.platform,
      },
      context,
    );
  });

/**
 * 0-credit preflight / cache check for Serper Autocomplete discovery.
 */
export const checkSerperDiscoveryStatusFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(checkSerperDiscoverySchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(
      {
        locationCode: data.locationCode,
        languageCode: data.languageCode,
      },
      context.project,
    );
    const service =
      await import("@/server/features/keywords/services/research/serper-discovery");
    return service.checkSerperDiscoveryStatus(
      {
        projectId: context.projectId,
        query: data.query,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
      },
      context,
    );
  });

/**
 * Cache-first Serper Autocomplete discovery; requires explicit user
 * confirmation and single-use confirmationToken on cache miss.
 */
export const runSerperAutocompleteDiscoveryFn = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(runSerperDiscoverySchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(
      {
        locationCode: data.locationCode,
        languageCode: data.languageCode,
      },
      context.project,
    );
    const service =
      await import("@/server/features/keywords/services/research/serper-discovery");
    return service.runSerperAutocompleteDiscovery(
      {
        projectId: context.projectId,
        query: data.query,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        confirmedByUser: data.confirmedByUser,
        confirmationToken: data.confirmationToken,
      },
      context,
    );
  });

/**
 * 0-credit cache-only Unified Keyword Discovery across Serper Autocomplete,
 * Mangools Competitor Keywords / Keyword Gap / KD, and existing rows.
 */
export const getUnifiedCachedKeywordsFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(getUnifiedCachedKeywordsSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(
      {
        locationCode: data.locationCode,
        languageCode: data.languageCode,
      },
      context.project,
    );
    const service =
      await import("@/server/features/keywords/services/research/unified-discovery");
    const competitorContext = await (
      await import("@/server/features/keywords/services/research/competitor-context")
    ).resolveProjectCompetitorDomains({
      organizationId: context.organizationId,
      projectId: context.projectId,
      targetDomain: context.project.domain ?? undefined,
      explicitCompetitorDomains: data.competitorDomains,
    });
    const unified = await service.assembleUnifiedCachedKeywords(
      {
        projectId: context.projectId,
        seedKeyword: data.query,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        targetDomain: context.project.domain ?? undefined,
        competitorDomains:
          competitorContext.domains.length > 0
            ? competitorContext.domains
            : undefined,
        ...(data.includeStoredGoogleAdsPlanner === false
          ? { includeStoredGoogleAdsPlanner: false }
          : {}),
      },
      context,
    );
    return { ...unified, competitorContext };
  });

/**
 * Read-only saved/tracked status for candidates in the active market
 * (0 provider calls, 0 mutations): which rows are already in the project's
 * saved list, and — scope-aware — which are already in active rank-tracking
 * configs (desktop / mobile / both), so the UI can mark badges, offer a
 * config picker, or explain that no config exists.
 */
export const getKeywordSavedAndTrackedStatusFn = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(getKeywordSavedAndTrackedStatusSchema)
  .handler(async ({ data, context }) => {
    const market = resolveMarket(
      {
        locationCode: data.locationCode,
        languageCode: data.languageCode,
      },
      context.project,
    );
    const service =
      await import("@/server/features/keywords/services/research/saved-tracked-status");
    return service.getKeywordSavedAndTrackedStatus({
      projectId: context.projectId,
      keywords: data.keywords,
      locationCode: market.locationCode,
      languageCode: market.languageCode,
    });
  });
