import { eq } from "drizzle-orm";
import { z } from "zod";
import type {
  KeywordCurrencyConversion,
  KeywordGoogleAdsPlannerMetrics,
} from "@/types/keywords";
import { resolveProjectCompetitorDomains } from "@/server/features/keywords/services/research/competitor-context";
import { getProviderCapabilityMatrix } from "@/server/features/keywords/services/research/provider-capabilities";
import { listCachedSerperAutocompleteForProject } from "@/server/features/keywords/services/research/serper-discovery";
import { assembleUnifiedCachedKeywords } from "@/server/features/keywords/services/research/unified-discovery";
import { buildProjectMeta } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { projectIdSchema } from "@/server/mcp/schemas";

const inputSchema = {
  projectId: projectIdSchema,
  query: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe("Optional seed keyword filter for cached keyword intelligence."),
  competitorDomains: z
    .array(z.string().trim().min(1).max(253))
    .max(10)
    .optional()
    .describe(
      "Optional explicit competitor domains (cache lookup keys only, 0 credits). Invalid entries and the target domain itself are filtered out. When omitted, competitor context is resolved from this project's own configured or cached competitors — never hardcoded.",
    ),
  locationCode: z.number().int().positive().optional().default(2818),
  languageCode: z.string().trim().min(2).max(8).optional().default("ar"),
  limit: z.number().int().min(1).max(100).optional().default(50),
} as const;

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

const uniqueCodes = (values: Array<string | null | undefined>): string[] => [
  ...new Set(
    values.filter(
      (code): code is string =>
        code !== null && code !== undefined && code !== "",
    ),
  ),
];

/** Read-only summary of the SHARED planner independent cache: 0 API operations,
 *  0 FX requests, and no project advertising connection. Display currencies and
 *  conversion statuses come straight from hydrated provenance. */
export function buildPlannerCacheSummary(
  plannerItems: Array<{
    sourceCurrencyCode?: string | null;
    displayCurrencyCode?: string | null;
    cpcCurrencyCode?: string | null;
    currencyConversion?: KeywordCurrencyConversion | null;
    googleAdsMetrics?: KeywordGoogleAdsPlannerMetrics | null;
  }>,
): Record<string, unknown> {
  const conversionStatuses: string[] = [];
  for (const item of plannerItems) {
    const metrics =
      item.currencyConversion?.metrics ??
      item.googleAdsMetrics?.currencyConversion?.metrics;
    for (const provenance of [
      metrics?.averageCpc,
      metrics?.lowTopOfPageBid,
      metrics?.highTopOfPageBid,
    ]) {
      if (
        provenance &&
        !conversionStatuses.includes(provenance.conversionStatus)
      ) {
        conversionStatuses.push(provenance.conversionStatus);
      }
    }
  }
  return {
    cachedCount: plannerItems.length,
    currencies: uniqueCodes(
      plannerItems.map((i) => i.googleAdsMetrics?.currencyCode),
    ),
    apiOperationsConsumed: 0,
    fxRequestsConsumed: 0,
    requiresProjectAdvertisingConnection: false,
    sourceCurrencies: uniqueCodes(
      plannerItems.map(
        (i) =>
          i.sourceCurrencyCode ??
          i.googleAdsMetrics?.sourceCurrencyCode ??
          i.googleAdsMetrics?.currencyCode,
      ),
    ),
    displayCurrencies: uniqueCodes(
      plannerItems.map(
        (i) =>
          i.displayCurrencyCode ??
          i.cpcCurrencyCode ??
          i.googleAdsMetrics?.displayCurrencyCode,
      ),
    ),
    conversionStatuses,
    metricDistinctionNote:
      "google_ads_keyword_planner metrics are Google Ads HISTORICAL estimates: Search Volume, Average CPC and Top-of-Page Bids in the research customer billing currency (SOURCE currency), monthly trends and PAID-search advertising competition. They are NOT Mangools Organic Keyword Difficulty and NOT GSC site impressions, and they never overwrite organic provider values. Converted amounts (displayCurrencyCode) are derived display values produced ONLY by the independent SEO currency engine from a cached verified FX snapshot, each carrying full provenance (originalAmount, originalCurrency, exchangeRate, exchangeRateSource, exchangeRateTimestamp, isExchangeRateStale, conversionStatus). SAM never invents exchange rates and never triggers Google Ads, FX or OAuth network requests (fxRequestsConsumed and apiOperationsConsumed are always 0).",
  };
}

export const getSerperCachedKeywordsTool = {
  name: "get_serper_cached_keywords",
  config: {
    title: "Read cached keyword discovery intelligence (0 credits)",
    description:
      "Read-only, 0-credit inspector for unified cached Serper Autocomplete, Related Searches, People Also Ask, standalone seed KD evidence, project-aware relevance categories, and actionable enrichment proposals. Never initiates live paid API requests.",
    inputSchema,
    outputSchema: z
      .object({
        cached: z.boolean(),
        creditsConsumed: z.literal(0),
        snapshotsCount: z.number().int(),
        items: z.array(z.record(z.string(), z.unknown())),
        seedEvidence: z.record(z.string(), z.unknown()).nullable().optional(),
        seedSerp: z.record(z.string(), z.unknown()).nullable().optional(),
        relatedSearches: z.array(z.record(z.string(), z.unknown())).optional(),
        peopleAlsoAsk: z.array(z.record(z.string(), z.unknown())).optional(),
        coverage: z.record(z.string(), z.unknown()).optional(),
        capabilityMatrix: z.array(z.record(z.string(), z.unknown())).optional(),
        enrichmentProposals: z
          .array(z.record(z.string(), z.unknown()))
          .optional(),
        competitorContext: z.record(z.string(), z.unknown()).optional(),
        competitorContextStatus: z.enum(["resolved", "unavailable"]).optional(),
        competitorContextSource: z
          .enum([
            "explicit",
            "competitor_snapshots",
            "mangools_cache",
            "sam_memory",
            "none",
          ])
          .optional(),
        competitorDomains: z.array(z.string()).optional(),
        readOnlyNote: z.string().optional(),
        ...optionalMetaOutputSchema,
      })
      .passthrough(),
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  handler: withMcpProjectAuth(async (args: Args, context) => {
    const meta = buildProjectMeta(
      context,
      args.projectId,
      `/p/${args.projectId}/keywords`,
    );
    const cachedList = await listCachedSerperAutocompleteForProject({
      organizationId: context.auth.organizationId,
      projectId: args.projectId,
    });
    const filterQ = args.query?.trim().toLowerCase();
    const filteredSnaps = filterQ
      ? cachedList.filter(
          (c) =>
            c.seedKeyword.toLowerCase().includes(filterQ) ||
            c.normalizedQuery.toLowerCase().includes(filterQ),
        )
      : cachedList;

    const effectiveSeed =
      args.query?.trim() || filteredSnaps[0]?.seedKeyword || "";
    const locationCode =
      args.locationCode ?? filteredSnaps[0]?.locationCode ?? 2818;
    const languageCode = (
      args.languageCode ??
      filteredSnaps[0]?.hl ??
      "ar"
    ).toLowerCase();

    let targetDomain: string | undefined;
    if (!process.env.VITEST) {
      try {
        const [{ db }, schema] = await Promise.all([
          import("@/db"),
          import("@/db/schema"),
        ]);
        const rows = await db
          .select({ domain: schema.projects.domain })
          .from(schema.projects)
          .where(eq(schema.projects.id, args.projectId))
          .limit(1);
        targetDomain = rows[0]?.domain ?? undefined;
      } catch {
        // best effort
      }
    }

    const competitorContext = await resolveProjectCompetitorDomains({
      projectId: args.projectId,
      organizationId: context.auth.organizationId,
      targetDomain,
      explicitCompetitorDomains: args.competitorDomains,
    });
    const competitorDomains =
      competitorContext.domains.length > 0
        ? competitorContext.domains
        : undefined;

    const unified = await assembleUnifiedCachedKeywords(
      {
        projectId: args.projectId,
        seedKeyword: effectiveSeed || undefined,
        locationCode,
        languageCode,
        targetDomain,
        competitorDomains,
      },
      { organizationId: context.auth.organizationId },
    );

    const readOnlyNote =
      "Cache-only inspector: reads project-scoped caches only, spends 0 credits, and never auto-enriches or auto-saves keyword rows. Run enrichment or saving from the Keyword Research UI with explicit user confirmation.";

    const seedSerp = unified.seedEvidence
      ? {
          keyword: unified.seedEvidence.keyword,
          foundInCache: unified.seedEvidence.foundInCache,
          keywordDifficulty: unified.seedEvidence.keywordDifficulty,
          searchVolume: unified.seedEvidence.searchVolume,
          cpc: unified.seedEvidence.cpc,
          serpCompetitorsCount: unified.seedEvidence.serpCompetitorsCount,
          kdSource: unified.seedEvidence.kdSource,
          kdUpdatedAt: unified.seedEvidence.kdUpdatedAt,
          kdStale: unified.seedEvidence.kdStale,
        }
      : null;

    const competitorContextFields = {
      competitorContext: {
        status: competitorContext.status,
        source: competitorContext.source,
        domains: competitorContext.domains,
        reason: competitorContext.reason ?? null,
      },
      competitorContextStatus: competitorContext.status,
      competitorContextSource: competitorContext.source,
      competitorDomains: competitorContext.domains,
      seedSerp,
      readOnlyNote,
    };

    const maxItems = Math.min(100, Math.max(1, args.limit ?? 50));
    const shownItems = unified.items.slice(0, maxItems).map((item) => ({
      keyword: item.keyword,
      seedKeyword: effectiveSeed || null,
      locationCode: item.locationCode,
      languageCode: item.languageCode,
      source: item.discoveryModes.includes("autocomplete")
        ? "serper_autocomplete"
        : (item.discoveryModes[0] ?? "cached"),
      discoveryModes: item.discoveryModes,
      searchVolume: item.searchVolume,
      keywordDifficulty: item.keywordDifficulty,
      cpc: item.cpc,
      cpcCurrencyCode: item.cpcCurrencyCode ?? null,
      sourceCurrencyCode: item.sourceCurrencyCode ?? null,
      marketCurrencyCode: item.marketCurrencyCode ?? null,
      displayCurrencyCode: item.displayCurrencyCode ?? null,
      currencyConversion: item.currencyConversion ?? null,
      googleAdsMetrics: item.googleAdsMetrics ?? null,
      intent: item.intent,
      projectRelevanceCategory: item.projectRelevanceCategory,
      relevanceCategory: item.relevanceCategory,
      relevanceExplanation: item.relevanceExplanation,
      relevanceOverridden: item.relevanceOverridden,
      isSeedKeyword: Boolean(item.isSeedKeyword),
      metricSources: item.metricSources,
      competitorBestPosition: item.competitorBestPosition,
      projectPosition: item.projectPosition,
      attribution: item.attribution ?? [],
      fetchedAt: item.attribution?.[0]?.observedAt ?? null,
    }));

    const relevantMissingKd = unified.items
      .filter(
        (i) =>
          i.projectRelevanceCategory !== "low_relevance" &&
          i.keywordDifficulty === null,
      )
      .map((i) => i.keyword);
    const relevantMissingVol = unified.items
      .filter(
        (i) =>
          i.projectRelevanceCategory !== "low_relevance" &&
          i.searchVolume === null,
      )
      .map((i) => i.keyword);

    // Read-only summary of the SHARED Google Ads Keyword Planner independent
    // cache: 0 API operations, 0 FX requests and no project advertising
    // connection involved. Display currencies come from hydrated provenance.
    const plannerItems = unified.items.filter(
      (i) => i.googleAdsMetrics?.source === "google_ads_keyword_planner",
    );
    const googleAdsKeywordPlannerCache = buildPlannerCacheSummary(plannerItems);

    const enrichmentProposals = [
      {
        provider: "mangools_kd",
        fields: ["keywordDifficulty"],
        candidateCount: relevantMissingKd.length,
        sampleKeywords: relevantMissingKd.slice(0, 10),
        authorizationRequired: true,
        autoExecute: false,
        estimatedUnitModel: "1 Mangools SERP lookup unit per keyword",
        notes:
          "Read-only proposal only. Requires explicit user confirmation in Keyword Research UI before consuming any Mangools credits.",
      },
      {
        provider: "seranking_export",
        fields: ["searchVolume", "cpc", "keywordDifficulty"],
        candidateCount: relevantMissingVol.length,
        sampleKeywords: relevantMissingVol.slice(0, 10),
        authorizationRequired: true,
        autoExecute: false,
        estimatedUnitModel: "100 SE Ranking credits per export batch",
        egyptArabicWarning:
          locationCode === 2818 && languageCode === "ar"
            ? "Egyptian Arabic exact-keyword coverage in SE Ranking is sparse (no_coverage observed previously)."
            : null,
      },
      {
        provider: "google_ads_keyword_planner",
        fields: ["searchVolume", "cpc"],
        candidateCount: relevantMissingVol.length,
        sampleKeywords: relevantMissingVol.slice(0, 10),
        authorizationRequired: true,
        autoExecute: false,
        estimatedUnitModel:
          "1 Google Ads API operation per batch (shared organization research account; not credit-billed; organic KD unsupported)",
        notes:
          "Read-only proposal only. Uses the shared organization research account from SEO Provider Settings; requires explicit user confirmation in Keyword Research UI before consuming any Google Ads API operation. Individual projects do NOT need their own Google Ads advertising connection.",
      },
    ];

    const hasCached =
      shownItems.length > 0 || Boolean(unified.seedEvidence?.foundInCache);
    if (!hasCached) {
      return mcpResponse({
        text: `No cached keyword intelligence found for this project (0 credits spent). Competitor context: ${competitorContext.status}/${competitorContext.source}${competitorContext.domains.length > 0 ? ` (${competitorContext.domains.join(", ")})` : ""}. ${readOnlyNote}`,
        meta,
        structuredContent: {
          cached: false,
          creditsConsumed: 0,
          snapshotsCount: 0,
          items: [],
          seedEvidence: unified.seedEvidence,
          relatedSearches: [],
          peopleAlsoAsk: [],
          coverage: unified.coverage,
          capabilityMatrix: getProviderCapabilityMatrix(),
          enrichmentProposals,
          googleAdsKeywordPlannerCache,
          ...competitorContextFields,
        },
      });
    }

    return mcpResponse({
      text: `Cached Unified Keyword Intelligence (${unified.coverage.totalUnique} unique keywords, ${filteredSnaps.length} Serper snapshots, Seed KD=${unified.seedEvidence?.keywordDifficulty ?? "N/A"}) [0 credits spent]. Competitor context: ${competitorContext.status}/${competitorContext.source}${competitorContext.domains.length > 0 ? ` (${competitorContext.domains.join(", ")})` : ""}. ${readOnlyNote}`,
      meta,
      structuredContent: {
        cached: true,
        creditsConsumed: 0,
        snapshotsCount: filteredSnaps.length,
        items: shownItems,
        seedEvidence: unified.seedEvidence,
        relatedSearches: unified.relatedSearches,
        peopleAlsoAsk: unified.peopleAlsoAsk,
        serpFeaturesMeta: unified.serpFeaturesMeta,
        coverage: unified.coverage,
        capabilityMatrix: getProviderCapabilityMatrix(),
        enrichmentProposals,
        googleAdsKeywordPlannerCache,
        ...competitorContextFields,
      },
    });
  }),
};
