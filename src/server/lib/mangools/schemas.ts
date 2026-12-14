/* eslint-disable eslint/max-lines */
import { z } from "zod";

export const mangoolsCompetitorMetricTimestampsSchema = z.object({
  mozTs: z.number().nullable(),
  majesticTs: z.number().nullable(),
  rankTs: z.number().nullable(),
  fbTs: z.number().nullable(),
});

export const mangoolsNonOrganicSerpItemSchema = z.object({
  rank: z.number().int().nullable(),
  type: z.string().nullable(),
  title: z.string().nullable(),
});

export const mangoolsCompetitorMetricSchema = z.object({
  rank: z.number().int(),
  resultType: z.string().nullable().optional(),
  url: z.string(),
  title: z.string(),
  domain: z.string(),
  description: z.string(),
  da: z.number().nullable(),
  pa: z.number().nullable(),
  cf: z.number().nullable(),
  tf: z.number().nullable(),
  lps: z.number().nullable(),
  ev: z.number().nullable(),
  ctr: z.number().nullable().optional(),
  links: z.number().nullable(),
  refDomains: z.number().nullable().optional(),
  refIps: z.number().nullable().optional(),
  topRank: z.number().nullable().optional(),
  fbShares: z.number().nullable(),
  metricTimestamps: mangoolsCompetitorMetricTimestampsSchema
    .nullable()
    .optional(),
  mId: z.union([z.string(), z.number()]).optional().nullable(),
});

export const mangoolsSerpRawItemSchema = z
  .object({
    rank: z.number().int().optional().nullable(),
    type: z.string().optional().nullable(),
    url: z.string().optional().nullable(),
    title: z.string().optional().nullable(),
    domain: z.string().optional().nullable(),
    base_url: z.string().optional().nullable(),
    description: z.string().optional().nullable(),
    desc: z.string().optional().nullable(),
    snippet: z.string().optional().nullable(),
    da: z.number().optional().nullable(),
    pa: z.number().optional().nullable(),
    cf: z.number().optional().nullable(),
    tf: z.number().optional().nullable(),
    lps: z.number().optional().nullable(),
    ev: z.number().optional().nullable(),
    links: z.number().optional().nullable(),
    external_links: z.number().optional().nullable(),
    ref_domains: z.number().optional().nullable(),
    referring_domains: z.number().optional().nullable(),
    ref_ips: z.number().optional().nullable(),
    referring_ips: z.number().optional().nullable(),
    fb_shares: z.number().optional().nullable(),
    topRank: z.number().optional().nullable(),
    ctr: z.number().optional().nullable(),
    mId: z.union([z.string(), z.number()]).optional().nullable(),
    metrics: z
      .object({
        da: z.number().optional().nullable(),
        pa: z.number().optional().nullable(),
        cf: z.number().optional().nullable(),
        tf: z.number().optional().nullable(),
        lps: z.number().optional().nullable(),
        ev: z.number().optional().nullable(),
      })
      .optional()
      .nullable(),
    m: z
      .object({
        fb: z
          .object({
            v: z
              .object({ l: z.number().optional().nullable() })
              .optional()
              .nullable(),
            ts: z.number().optional().nullable(),
          })
          .optional()
          .nullable(),
        moz: z
          .object({
            v: z
              .object({
                pda: z.number().optional().nullable(),
                upa: z.number().optional().nullable(),
              })
              .optional()
              .nullable(),
            ts: z.number().optional().nullable(),
          })
          .optional()
          .nullable(),
        majestic: z
          .object({
            v: z
              .object({
                CitationFlow: z.number().optional().nullable(),
                TrustFlow: z.number().optional().nullable(),
                ExtBackLinks: z.number().optional().nullable(),
                RefDomains: z.number().optional().nullable(),
                RefIPs: z.number().optional().nullable(),
              })
              .optional()
              .nullable(),
            ts: z.number().optional().nullable(),
          })
          .optional()
          .nullable(),
        rank: z
          .object({
            v: z
              .object({ r: z.number().optional().nullable() })
              .optional()
              .nullable(),
            ts: z.number().optional().nullable(),
          })
          .optional()
          .nullable(),
      })
      .optional()
      .nullable(),
  })
  .passthrough();

export const mangoolsSerpRawDataSchema = z
  .object({
    keyword: z.string().optional().nullable(),
    kw: z.string().optional().nullable(),
    location_id: z.number().optional().nullable(),
    language_id: z.number().optional().nullable(),
    platform_id: z.number().optional().nullable(),
    // Preserve 0 as valid numeric KD! null when provider has no score.
    rank: z.number().optional().nullable(),
    rank_updated_at: z.union([z.number(), z.string()]).optional().nullable(),
    created_at: z.union([z.number(), z.string()]).optional().nullable(),
    serpFeatures: z.unknown().optional().nullable(),
    serp_features: z.unknown().optional().nullable(),
    serpFeaturesImpact: z.unknown().optional().nullable(),
    serp_features_impact: z.unknown().optional().nullable(),
    searchIntent: z.unknown().optional().nullable(),
    search_intent: z.unknown().optional().nullable(),
    contentTypes: z.unknown().optional().nullable(),
    content_types: z.unknown().optional().nullable(),
    kwOpps: z.unknown().optional().nullable(),
    kw_opps: z.unknown().optional().nullable(),
    totalResults: z.unknown().optional().nullable(),
    total_results: z.unknown().optional().nullable(),
    // Official OpenAPI SERP array
    items: z.array(mangoolsSerpRawItemSchema).optional().nullable(),
    // In OpenAPI `results` is total result count integer; in legacy fixtures it can be object/array.
    results: z
      .union([
        z.number(),
        z.object({
          organic: z.array(mangoolsSerpRawItemSchema).optional().nullable(),
        }),
        z.array(mangoolsSerpRawItemSchema),
      ])
      .optional()
      .nullable(),
  })
  .passthrough();

export const mangoolsSerpRawResponseSchema = z
  .object({
    status: z.string().optional(),
    rkID: z.string().optional().nullable(),
    serp: mangoolsSerpRawDataSchema.optional().nullable(),
    // Stage A live evidence: SERP metadata keys sit at the TOP LEVEL of the
    // response JSON. Declared explicitly (unknown/nullable) so they survive
    // parsing while remaining shape-agnostic; the parser resolves precedence.
    kwOpps: z.unknown().optional().nullable(),
    kw_opps: z.unknown().optional().nullable(),
    searchIntent: z.unknown().optional().nullable(),
    search_intent: z.unknown().optional().nullable(),
    contentTypes: z.unknown().optional().nullable(),
    content_types: z.unknown().optional().nullable(),
    serpFeatures: z.unknown().optional().nullable(),
    serp_features: z.unknown().optional().nullable(),
    serpFeaturesImpact: z.unknown().optional().nullable(),
    serp_features_impact: z.unknown().optional().nullable(),
    totalResults: z.unknown().optional().nullable(),
    total_results: z.unknown().optional().nullable(),
    data: z
      .object({
        serp: mangoolsSerpRawDataSchema.optional().nullable(),
        kwOpps: z.unknown().optional().nullable(),
        kw_opps: z.unknown().optional().nullable(),
        searchIntent: z.unknown().optional().nullable(),
        search_intent: z.unknown().optional().nullable(),
        contentTypes: z.unknown().optional().nullable(),
        content_types: z.unknown().optional().nullable(),
        serpFeatures: z.unknown().optional().nullable(),
        serp_features: z.unknown().optional().nullable(),
        serpFeaturesImpact: z.unknown().optional().nullable(),
        serp_features_impact: z.unknown().optional().nullable(),
        totalResults: z.unknown().optional().nullable(),
        total_results: z.unknown().optional().nullable(),
      })
      .passthrough()
      .optional()
      .nullable(),
  })
  .passthrough();

const poolEntrySchema = z
  .object({
    limit: z.number().optional().nullable(),
    remaining: z.number().optional().nullable(),
    reset: z.union([z.number(), z.string()]).optional().nullable(),
    reset_in_seconds: z.number().optional().nullable(),
  })
  .passthrough();

const permanentCreditEntrySchema = z.union([
  z.number(),
  z
    .object({
      limit: z.number().optional().nullable(),
      remaining: z.number().optional().nullable(),
    })
    .passthrough(),
]);

export const mangoolsLimitsRawResponseSchema = z
  .object({
    "competitor-keywords-rows": z.number().optional().nullable(),
    "related-keywords-rows": z.number().optional().nullable(),
    "reqs-per-short-period": z.number().optional().nullable(),
    highestPlan: z.string().optional().nullable(),
    platformPlan: z.string().optional().nullable(),
    upgraded_account: z.boolean().optional().nullable(),
    verified_reduced_daily_billing: z.boolean().optional().nullable(),
    api_quota: z
      .object({
        limit: z.number().optional().nullable(),
        remaining: z.number().optional().nullable(),
        reset: z.union([z.number(), z.string()]).optional().nullable(),
        serps: poolEntrySchema.optional().nullable(),
        "related-keywords": poolEntrySchema.optional().nullable(),
      })
      .passthrough()
      .optional()
      .nullable(),
    resources: z
      .object({
        serps: poolEntrySchema.optional().nullable(),
        "related-keywords": poolEntrySchema.optional().nullable(),
        links: poolEntrySchema.optional().nullable(),
        "sp-overview": poolEntrySchema.optional().nullable(),
      })
      .passthrough()
      .optional()
      .nullable(),
    pools: z
      .object({
        serps: poolEntrySchema.optional().nullable(),
        "related-keywords": poolEntrySchema.optional().nullable(),
        links: poolEntrySchema.optional().nullable(),
        siteprofiler: poolEntrySchema.optional().nullable(),
        sites: poolEntrySchema.optional().nullable(),
      })
      .optional()
      .nullable(),
    permanent_credits: z
      .object({
        serps: permanentCreditEntrySchema.optional().nullable(),
        keywords: z.number().optional().nullable(),
        "related-keywords": permanentCreditEntrySchema.optional().nullable(),
      })
      .passthrough()
      .optional()
      .nullable(),
  })
  .passthrough();

export const mangoolsSerpMetadataStateSchema = z.enum([
  "present",
  "empty",
  "null",
  "missing",
  "unknown_shape",
]);

export const mangoolsSerpMetadataStatusSchema = z.object({
  searchIntent: mangoolsSerpMetadataStateSchema.optional(),
  serpFeatures: mangoolsSerpMetadataStateSchema.optional(),
  serpFeaturesImpact: mangoolsSerpMetadataStateSchema.optional(),
  contentTypes: mangoolsSerpMetadataStateSchema.optional(),
  kwOpps: mangoolsSerpMetadataStateSchema.optional(),
  totalResults: mangoolsSerpMetadataStateSchema.optional(),
});

export const mangoolsKdCalculationResultSchema = z.object({
  keyword: z.string(),
  keywordDifficulty: z.number().nullable(),
  difficultyLabel: z.string().nullable().optional(),
  source: z.literal("mangools"),
  status: z.enum(["available", "unavailable"]),
  rankUpdatedAt: z.number().nullable(),
  updatedAt: z.string().nullable(),
  serpCreatedAt: z.string().nullable().optional(),
  // Provider keyword request id (top-level `rkID`); undefined when absent, null when non-string.
  rkId: z.string().nullable().optional(),
  totalResults: z.number().nullable().optional(),
  serpFeatures: z.array(z.string()).nullable().optional(),
  serpFeaturesImpact: z
    .union([z.number(), z.record(z.string(), z.unknown())])
    .nullable()
    .optional(),
  searchIntent: z
    .union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())])
    .nullable()
    .optional(),
  contentTypes: z
    .union([z.array(z.string()), z.record(z.string(), z.unknown())])
    .nullable()
    .optional(),
  kwOpps: z
    .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
    .nullable()
    .optional(),
  serpMetadataStatus: mangoolsSerpMetadataStatusSchema.optional(),
  nonOrganicItems: z.array(mangoolsNonOrganicSerpItemSchema).optional(),
  evidenceReference: z.string().nullable().optional(),
  evidencePersistenceStatus: z
    .enum(["stored", "partial_failed", "skipped"])
    .optional(),
  evidencePersistenceWarning: z.string().nullable().optional(),
  platform: z.enum(["desktop", "mobile"]),
  locationCode: z.number(),
  languageCode: z.string(),
  fromCache: z.boolean(),
  stale: z.boolean().optional(),
  confidence: z.enum(["provider_estimate", "observed"]),
  competitorMetrics: z.array(mangoolsCompetitorMetricSchema),
});

// ================= LinkMiner Schemas =================
export const linkMinerRawLinkSchema = z
  .object({
    // OpenAPI fields
    source: z.string().optional().nullable(),
    target: z.string().optional().nullable(),
    url: z.string().optional().nullable(),
    title: z.string().optional().nullable(),
    no_follow: z.union([z.boolean(), z.number()]).optional().nullable(),
    deleted: z.union([z.boolean(), z.number()]).optional().nullable(),
    source_tf: z.number().optional().nullable(),
    source_cf: z.number().optional().nullable(),
    external_links: z.number().optional().nullable(),
    ls: z.number().optional().nullable(),
    // Legacy/fixture fields
    url_from: z.string().optional().nullable(),
    url_to: z.string().optional().nullable(),
    anchor: z.string().optional().nullable(),
    nofollow: z.union([z.boolean(), z.number()]).optional().nullable(),
    is_new: z.union([z.boolean(), z.number()]).optional().nullable(),
    is_lost: z.union([z.boolean(), z.number()]).optional().nullable(),
    da: z.number().optional().nullable(),
    pa: z.number().optional().nullable(),
    cf: z.number().optional().nullable(),
    tf: z.number().optional().nullable(),
    el_count: z.number().optional().nullable(),
    first_seen: z.union([z.string(), z.number()]).optional().nullable(),
    last_seen: z.union([z.string(), z.number()]).optional().nullable(),
  })
  .passthrough();

export const linkMinerRawResponseSchema = z
  .object({
    status: z.string().optional(),
    meta: z
      .object({
        url_type: z.string().optional().nullable(),
        available_links: z.number().optional().nullable(),
      })
      .passthrough()
      .optional()
      .nullable(),
    links: z.array(linkMinerRawLinkSchema).optional().nullable(),
    data: z
      .object({
        target: z.string().optional().nullable(),
        total: z.number().optional().nullable(),
        backlinks_count: z.number().optional().nullable(),
        referring_domains_count: z.number().optional().nullable(),
        referring_ips_count: z.number().optional().nullable(),
        citation_flow: z.number().optional().nullable(),
        trust_flow: z.number().optional().nullable(),
        dofollow_ratio: z.number().optional().nullable(),
        links: z.array(linkMinerRawLinkSchema).optional().nullable(),
      })
      .optional()
      .nullable(),
  })
  .passthrough();

export const linkMinerOverviewResultSchema = z.object({
  target: z.string(),
  scope: z.enum(["domain", "url"]),
  totalBacklinks: z.number(),
  referringDomains: z.number(),
  referringIps: z.number(),
  citationFlow: z.number().nullable(),
  trustFlow: z.number().nullable(),
  dofollowRatio: z.number().nullable(),
  rawReturnedRows: z.number().optional(),
  links: z.array(
    z.object({
      urlFrom: z.string(),
      urlTo: z.string(),
      anchor: z.string(),
      nofollow: z.boolean(),
      isNew: z.boolean(),
      isLost: z.boolean(),
      da: z.number().nullable(),
      pa: z.number().nullable(),
      cf: z.number().nullable(),
      tf: z.number().nullable(),
      ls: z.number().nullable().optional(),
      elCount: z.number().nullable(),
      firstSeen: z.string().nullable(),
      lastSeen: z.string().nullable(),
    }),
  ),
  fetchedAt: z.string(),
  source: z.literal("mangools"),
  fromCache: z.boolean(),
  stale: z.boolean().optional(),
});

// ================= SiteProfiler Schemas =================
export const siteProfilerRawResponseSchema = z
  .object({
    status: z.string().optional(),
    // OpenAPI fields
    domain: z.string().optional().nullable(),
    domainId: z.string().optional().nullable(),
    urlId: z.string().optional().nullable(),
    moz: z
      .object({
        pda: z.number().optional().nullable(),
        upa: z.number().optional().nullable(),
      })
      .optional()
      .nullable(),
    majestic: z
      .object({
        CitationFlow: z.number().optional().nullable(),
        TrustFlow: z.number().optional().nullable(),
        RefIPs: z.number().optional().nullable(),
        RefDomains: z.number().optional().nullable(),
        ExtBackLinks: z.number().optional().nullable(),
      })
      .passthrough()
      .optional()
      .nullable(),
    topRank: z
      .union([z.number(), z.record(z.string(), z.unknown())])
      .optional()
      .nullable(),
    rankDist: z.array(z.record(z.string(), z.unknown())).optional().nullable(),
    // Legacy fixture envelope
    data: z
      .object({
        domain: z.string().optional().nullable(),
        da: z.number().optional().nullable(),
        pa: z.number().optional().nullable(),
        citation_flow: z.number().optional().nullable(),
        trust_flow: z.number().optional().nullable(),
        alexa_rank: z.number().optional().nullable(),
        backlinks_count: z.number().optional().nullable(),
        referring_domains_count: z.number().optional().nullable(),
        referring_ips_count: z.number().optional().nullable(),
        estimated_monthly_visits: z.number().optional().nullable(),
        top_content: z
          .array(
            z
              .object({
                url: z.string().optional().nullable(),
                title: z.string().optional().nullable(),
                fb_shares: z.number().optional().nullable(),
                referring_domains: z.number().optional().nullable(),
              })
              .passthrough(),
          )
          .optional()
          .nullable(),
        competitors: z
          .array(
            z
              .object({
                domain: z.string().optional().nullable(),
                similarity: z.number().optional().nullable(),
                intersection: z.number().optional().nullable(),
              })
              .passthrough(),
          )
          .optional()
          .nullable(),
      })
      .optional()
      .nullable(),
  })
  .passthrough();

export const siteProfilerOverviewResultSchema = z.object({
  domain: z.string(),
  da: z.number().nullable(),
  pa: z.number().nullable(),
  citationFlow: z.number().nullable(),
  trustFlow: z.number().nullable(),
  alexaRank: z.number().nullable(),
  backlinksCount: z.number().nullable(),
  referringDomainsCount: z.number().nullable(),
  referringIpsCount: z.number().nullable(),
  estimatedMonthlyVisits: z.number().nullable(),
  topContent: z.array(
    z.object({
      url: z.string(),
      title: z.string(),
      fbShares: z.number().nullable(),
      referringDomains: z.number().nullable(),
    }),
  ),
  competitors: z.array(
    z.object({
      domain: z.string(),
      similarity: z.number(),
      intersection: z.number(),
    }),
  ),
  fetchedAt: z.string(),
  source: z.literal("mangools"),
  fromCache: z.boolean(),
  stale: z.boolean().optional(),
});

// ================= Competitor Research Schemas =================
export const competitorKeywordRawItemSchema = z
  .object({
    kw: z.string().optional().nullable(),
    keyword: z.string().optional().nullable(),
    // OpenAPI fields
    sv: z.number().optional().nullable(),
    svn: z.number().optional().nullable(),
    ppc: z.number().optional().nullable(),
    seo: z.number().optional().nullable(),
    // Legacy/fixture fields
    volume: z.number().optional().nullable(),
    cpc: z.number().optional().nullable(),
    competition: z.number().optional().nullable(),
    rank: z.number().optional().nullable(), // KD
    position: z.number().optional().nullable(),
    url: z.string().optional().nullable(),
    etv: z.number().optional().nullable(),
  })
  .passthrough();

export const competitorKeywordsRawResponseSchema = z
  .object({
    status: z.string().optional(),
    // OpenAPI top-level array
    keywords: z.array(competitorKeywordRawItemSchema).optional().nullable(),
    totalCount: z.number().optional().nullable(),
    page: z.number().optional().nullable(),
    // Legacy envelope
    data: z
      .object({
        domain: z.string().optional().nullable(),
        keywords: z.array(competitorKeywordRawItemSchema).optional().nullable(),
      })
      .optional()
      .nullable(),
  })
  .passthrough();

export const mangoolsCompetitorKeywordsResultSchema = z.object({
  domain: z.string(),
  locationCode: z.number(),
  languageCode: z.string(),
  keywords: z.array(
    z.object({
      keyword: z.string(),
      searchVolume: z.number().nullable(),
      cpc: z.number().nullable(),
      competition: z.number().nullable(),
      keywordDifficulty: z.number().nullable(),
      position: z.number(),
      url: z.string(),
      etv: z.number().nullable(),
    }),
  ),
  fetchedAt: z.string(),
  source: z.literal("mangools"),
  fromCache: z.boolean(),
  stale: z.boolean().optional(),
});

export const keywordGapRawItemSchema = z
  .object({
    kw: z.string().optional().nullable(),
    keyword: z.string().optional().nullable(),
    sv: z.number().optional().nullable(),
    cpc: z.number().optional().nullable(),
    ppc: z.number().optional().nullable(),
    seo: z.number().optional().nullable(),
    position: z.number().optional().nullable(),
    volume: z.number().optional().nullable(),
    competition: z.number().optional().nullable(),
    rank: z.number().optional().nullable(),
    target_position: z.number().optional().nullable(),
    competitor_positions: z
      .record(z.string(), z.number())
      .optional()
      .nullable(),
    opportunity_score: z.number().optional().nullable(),
  })
  .passthrough();

export const keywordGapRawResponseSchema = z
  .object({
    status: z.string().optional(),
    // OpenAPI results array grouped by competitor domain
    results: z
      .array(
        z
          .object({
            domain: z.string().optional().nullable(),
            totalCount: z.number().optional().nullable(),
            keywords: z.array(keywordGapRawItemSchema).optional().nullable(),
          })
          .passthrough(),
      )
      .optional()
      .nullable(),
    // Legacy fixture envelope
    data: z
      .object({
        target_domain: z.string().optional().nullable(),
        competitor_domains: z.array(z.string()).optional().nullable(),
        keywords: z.array(keywordGapRawItemSchema).optional().nullable(),
      })
      .optional()
      .nullable(),
  })
  .passthrough();

export const mangoolsKeywordGapResultSchema = z.object({
  targetDomain: z.string(),
  competitorDomains: z.array(z.string()),
  locationCode: z.number(),
  languageCode: z.string(),
  keywords: z.array(
    z.object({
      keyword: z.string(),
      searchVolume: z.number().nullable(),
      cpc: z.number().nullable(),
      competition: z.number().nullable(),
      keywordDifficulty: z.number().nullable(),
      targetPosition: z.number().nullable(),
      competitorPositions: z.record(z.string(), z.number()),
      opportunityScore: z.number(),
    }),
  ),
  fetchedAt: z.string(),
  source: z.literal("mangools"),
  fromCache: z.boolean(),
  stale: z.boolean().optional(),
});
