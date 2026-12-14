import { z } from "zod";
import { TAG_COLOR_KEYS } from "@/shared/tag-colors";
import { booleanSearchParamSchema } from "@/types/schemas/domain";

const savedKeywordTagSchema = z.string().trim().min(1).max(64);
const tagColorSchema = z.enum(TAG_COLOR_KEYS);
const savedKeywordSortFields = [
  "createdAt",
  "keyword",
  "searchVolume",
  "cpc",
  "competition",
  "keywordDifficulty",
  "kgr",
  "fetchedAt",
] as const;
const sortDirs = ["asc", "desc"] as const;

export const researchKeywordsSchema = z.object({
  projectId: z.string().min(1),
  keywords: z.array(z.string().min(1)).min(1).max(200),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
  resultLimit: z
    .union([z.literal(150), z.literal(300), z.literal(500), z.literal(1000)])
    .default(300),
  mode: z
    .enum([
      "auto",
      "related",
      "suggestions",
      "ideas",
      "similar",
      "longtail",
      "questions",
      "autocomplete",
      "competitor",
      "gap",
    ])
    .optional()
    .default("auto"),
  // Clickstream-refined volumes double the DataForSEO request cost; opt-in.
  clickstream: z.boolean().optional().default(false),
});

/**
 * Exact seed lookup: the user clicked "Get exact metrics" for one keyword.
 * Market resolution (location/language) happens server-side from the project
 * when omitted, matching `researchKeywords`.
 */
export const keywordResearchSeedMetricsSchema = z.object({
  projectId: z.string().min(1),
  keyword: z.string().trim().min(1).max(200),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
});

/**
 * Bulk candidate enrichment: the user clicked "Get metrics for N ideas".
 * Bounded server-side to 200 unique candidates in batches of 100.
 */
export const enrichKeywordResearchCandidatesSchema = z.object({
  projectId: z.string().min(1),
  keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(200),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
});

export const checkOnDemandKdSchema = z.object({
  projectId: z.string().min(1),
  keyword: z.string().trim().min(1).max(200),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
  platform: z.enum(["desktop", "mobile"]).optional(),
});

export const calculateOnDemandKdSchema = z.object({
  projectId: z.string().min(1),
  keyword: z.string().trim().min(1).max(200),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
  platform: z.enum(["desktop", "mobile"]).optional(),
  confirmedByUser: z.boolean().optional(),
  confirmationToken: z.string().min(1).max(128).optional(),
});

/**
 * 0-credit cache-only hydration: reads cached Mangools KD results for exact
 * (keyword, location, language, platform) scopes. NEVER triggers a provider
 * request — no `/kwfinder/requests` or `/limits` is contacted on page load or
 * search. Keywords are bounded to 50 per call.
 */
export const cachedMangoolsKdHydrationSchema = z.object({
  projectId: z.string().min(1),
  keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(50),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
  platform: z.enum(["desktop", "mobile"]).optional(),
});

export const analyzeCachedCompetitionSchema = z.object({
  projectId: z.string().min(1),
  keyword: z.string().trim().min(1).max(200),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
  platform: z.enum(["desktop", "mobile"]).optional(),
});

export const checkSerperDiscoverySchema = z.object({
  projectId: z.string().min(1),
  query: z.string().trim().min(1).max(200),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
});

export const runSerperDiscoverySchema = checkSerperDiscoverySchema.extend({
  confirmedByUser: z.boolean().optional(),
  confirmationToken: z.string().min(1).max(128).optional(),
});

/**
 * Cache-only unified keyword discovery input. `competitorDomains` is an
 * optional explicit list of competitor domains used ONLY as cache lookup
 * keys for the project-scoped Mangools caches (0 credits). When omitted,
 * competitor context is resolved from the project's own configured or cached
 * competitors — never hardcoded.
 */
export const getUnifiedCachedKeywordsSchema = checkSerperDiscoverySchema.extend(
  {
    competitorDomains: z
      .array(z.string().trim().min(1).max(253))
      .max(10)
      .optional(),
    /** Default true: hydrate first-party Keyword Planner metrics from the
     *  project's STORED google_ads_planner_* observations (0 external calls).
     *  Set false to skip the annotation entirely. */
    includeStoredGoogleAdsPlanner: z.boolean().optional(),
  },
);

/**
 * Read-only "is it already saved / already tracked?" status check for the
 * unified keyword research table (0 provider calls, 0 mutations). Matches the
 * same normalization `saveKeywords` and rank-tracking `addKeywords` apply.
 */
export const getKeywordSavedAndTrackedStatusSchema = z.object({
  projectId: z.string().min(1),
  keywords: z.array(z.string().trim().min(1).max(500)).min(1).max(500),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
});

export type GetKeywordSavedAndTrackedStatusInput = z.infer<
  typeof getKeywordSavedAndTrackedStatusSchema
>;

export const saveKeywordsSchema = z
  .object({
    projectId: z.string().min(1),
    keywords: z.array(z.string().min(1)).min(1).max(500),
    locationCode: z.number().int().positive().optional(),
    languageCode: z.string().min(2).max(8).optional(),
    tags: z.array(savedKeywordTagSchema).max(20).optional(),
    tagMode: z.enum(["append", "replace"]).optional(),
    metrics: z
      .array(
        z.object({
          keyword: z.string().min(1),
          searchVolume: z.number().int().nonnegative().nullable().optional(),
          cpc: z.number().nonnegative().nullable().optional(),
          competition: z.number().min(0).max(1).nullable().optional(),
          keywordDifficulty: z
            .number()
            .int()
            .min(0)
            .max(100)
            .nullable()
            .optional(),
          intent: z
            .enum([
              "informational",
              "commercial",
              "transactional",
              "navigational",
              "unknown",
            ])
            .nullable()
            .optional(),
          monthlySearches: z
            .array(
              z.object({
                year: z.number().int().positive(),
                month: z.number().int().min(1).max(12),
                searchVolume: z.number().int().nonnegative(),
              }),
            )
            .optional(),
        }),
      )
      .max(500)
      .optional(),
  })
  .refine(
    (value) => value.tagMode !== "replace" || (value.tags?.length ?? 0) > 0,
    "Replacement tags are required when tagMode is replace.",
  );

export const removeSavedKeywordsSchema = z.object({
  projectId: z.string().min(1),
  savedKeywordIds: z.array(z.string().min(1)).min(1).max(2000),
});

export const getSavedKeywordsSchema = z.object({
  projectId: z.string().min(1),
  search: z.string().trim().max(200).optional(),
  includeTerms: z.array(z.string().trim().min(1)).max(20).optional(),
  excludeTerms: z.array(z.string().trim().min(1)).max(20).optional(),
  minVolume: z.number().int().nonnegative().nullable().optional(),
  maxVolume: z.number().int().nonnegative().nullable().optional(),
  minCpc: z.number().nonnegative().nullable().optional(),
  maxCpc: z.number().nonnegative().nullable().optional(),
  minDifficulty: z.number().int().min(0).max(100).nullable().optional(),
  maxDifficulty: z.number().int().min(0).max(100).nullable().optional(),
  tagIds: z.array(z.string().min(1)).max(50).optional(),
  tagNames: z.array(savedKeywordTagSchema).max(50).optional(),
  page: z.number().int().positive().default(1),
  pageSize: z
    .union([z.literal(50), z.literal(100), z.literal(250)])
    .default(50),
  sort: z.enum(savedKeywordSortFields).default("createdAt"),
  order: z.enum(sortDirs).default("desc"),
});

export const exportSavedKeywordsSchema = getSavedKeywordsSchema.omit({
  page: true,
  pageSize: true,
});

export const updateSavedKeywordTagsSchema = z
  .object({
    projectId: z.string().min(1),
    savedKeywordIds: z.array(z.string().min(1)).min(1).max(2000),
    addTags: z.array(savedKeywordTagSchema).max(20).optional(),
    removeTagIds: z.array(z.string().min(1)).max(50).optional(),
  })
  .refine(
    (value) =>
      (value.addTags?.length ?? 0) > 0 || (value.removeTagIds?.length ?? 0) > 0,
    "Add or remove at least one tag.",
  );

export const updateSavedKeywordTagSchema = z
  .object({
    projectId: z.string().min(1),
    tagId: z.string().min(1),
    name: savedKeywordTagSchema.optional(),
    color: tagColorSchema.nullable().optional(),
  })
  .refine(
    (value) => value.name !== undefined || value.color !== undefined,
    "Provide a name or color to update.",
  );

export const deleteSavedKeywordTagSchema = z.object({
  projectId: z.string().min(1),
  tagId: z.string().min(1),
});

export const refreshSavedKeywordMetricsSchema = z.object({
  projectId: z.string().min(1),
});

export type ResearchKeywordsInput = z.infer<typeof researchKeywordsSchema>;
export type KeywordResearchSeedMetricsInput = z.infer<
  typeof keywordResearchSeedMetricsSchema
>;
export type EnrichKeywordResearchCandidatesInput = z.infer<
  typeof enrichKeywordResearchCandidatesSchema
>;
export type SaveKeywordsInput = z.infer<typeof saveKeywordsSchema>;
type ResolvedMarket = { locationCode: number; languageCode: string };
export type ResolvedResearchKeywordsInput = Omit<
  ResearchKeywordsInput,
  keyof ResolvedMarket | "resultLimit"
> &
  ResolvedMarket & { resultLimit: number };
export type ResolvedSaveKeywordsInput = Omit<
  SaveKeywordsInput,
  keyof ResolvedMarket
> &
  ResolvedMarket;
export type RemoveSavedKeywordsInput = z.infer<
  typeof removeSavedKeywordsSchema
>;
export type GetSavedKeywordsInput = z.infer<typeof getSavedKeywordsSchema>;
export type ExportSavedKeywordsInput = z.infer<
  typeof exportSavedKeywordsSchema
>;
export type UpdateSavedKeywordTagsInput = z.infer<
  typeof updateSavedKeywordTagsSchema
>;
export type UpdateSavedKeywordTagInput = z.infer<
  typeof updateSavedKeywordTagSchema
>;
export type DeleteSavedKeywordTagInput = z.infer<
  typeof deleteSavedKeywordTagSchema
>;

export type RefreshSavedKeywordMetricsInput = z.infer<
  typeof refreshSavedKeywordMetricsSchema
>;
export const serpAnalysisSchema = z.object({
  projectId: z.string().min(1),
  keyword: z.string().min(1),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
  // Opt-in competitive enrichment (spec 007). Defaults off so programmatic
  // callers (MCP) never trigger paid enrichment implicitly; the UI passes
  // true as part of its explicit analysis action.
  includeCompetitiveMetrics: z.boolean().optional().default(false),
});

export const projectRelevanceCategorySchema = z.enum([
  "direct_commercial",
  "transactional",
  "informational",
  "broader_topical",
  "low_relevance",
  "unknown",
]);

export const saveKeywordRelevanceOverrideSchema = z.object({
  projectId: z.string().min(1),
  keyword: z.string().trim().min(1).max(200),
  category: projectRelevanceCategorySchema.nullable(),
});

export const getProviderCapabilitiesSchema = z.object({
  projectId: z.string().min(1),
});

export const selectiveEnrichmentFieldSchema = z.enum([
  "searchVolume",
  "cpc",
  "keywordDifficulty",
]);

export const selectiveEnrichmentProviderSchema = z.enum([
  "auto",
  "mangools_kd",
  "seranking_export",
  "google_ads_keyword_planner",
]);

export const previewSelectiveEnrichmentSchema = z.object({
  projectId: z.string().min(1),
  keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(500),
  fields: z
    .array(selectiveEnrichmentFieldSchema)
    .min(1)
    .max(3)
    .default(["searchVolume", "cpc", "keywordDifficulty"]),
  provider: selectiveEnrichmentProviderSchema.optional().default("auto"),
  includeLowRelevance: z.boolean().optional().default(false),
  refreshStale: z.boolean().optional().default(false),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
  seedKeyword: z.string().trim().max(200).optional(),
});

export const executeSelectiveEnrichmentSchema = z.object({
  projectId: z.string().min(1),
  keywords: z.array(z.string().trim().min(1).max(200)).min(1).max(500),
  fields: z.array(selectiveEnrichmentFieldSchema).min(1).max(3),
  provider: z.enum([
    "mangools_kd",
    "seranking_export",
    "google_ads_keyword_planner",
  ]),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
  confirmedByUser: z.boolean(),
  confirmationToken: z.string().min(1),
});

/* ------------------------------------------------------------------ */
/*  URL search params schema for /p/$projectId/keywords                */
/* ------------------------------------------------------------------ */

const kgrHydrationItemSchema = z.object({
  keyword: z.string().trim().min(1).max(200),
  searchVolume: z.number().int().nonnegative().nullable(),
  volumeSource: z.string().max(100).nullable().optional(),
  volumeObservedAt: z.string().max(100).nullable().optional(),
  volumeFreshness: z.enum(["fresh", "aging", "stale", "missing"]).optional(),
});

export const cachedKgrHydrationSchema = z.object({
  projectId: z.string().min(1),
  items: z.array(kgrHydrationItemSchema).min(1).max(200),
  locationCode: z.number().int().positive().optional(),
  languageCode: z.string().min(2).max(8).optional(),
});

export const previewKgrEnrichmentSchema = cachedKgrHydrationSchema.extend({
  forceRefresh: z.boolean().optional().default(false),
});

export const executeKgrEnrichmentSchema = previewKgrEnrichmentSchema.extend({
  confirmedByUser: z.boolean(),
  confirmationToken: z.string().min(1).max(128).optional(),
});

const keywordSortFields = [
  "keyword",
  "relevance",
  "searchVolume",
  "cpc",
  "competition",
  "keywordDifficulty",
  "kgr",
  "nativeKd",
] as const;

const keywordModes = [
  "auto",
  "related",
  "suggestions",
  "ideas",
  "similar",
  "longtail",
  "questions",
] as const;

export const keywordsSearchSchema = z.object({
  q: z.string().optional(),
  loc: z.coerce.number().int().positive().optional(),
  kLimit: z.union([z.literal(150), z.literal(300), z.literal(500)]).optional(),
  mode: z.enum(keywordModes).optional(),
  cs: booleanSearchParamSchema.optional(),
  sort: z.enum(keywordSortFields).optional(),
  order: z.enum(sortDirs).optional(),
  minVol: z.string().optional(),
  maxVol: z.string().optional(),
  minCpc: z.string().optional(),
  maxCpc: z.string().optional(),
  minKd: z.string().optional(),
  maxKd: z.string().optional(),
  include: z.string().optional(),
  exclude: z.string().optional(),
  kgrBand: z.string().optional(),
  minKgr: z.string().optional(),
  maxKgr: z.string().optional(),
  golden: booleanSearchParamSchema.optional(),
});
