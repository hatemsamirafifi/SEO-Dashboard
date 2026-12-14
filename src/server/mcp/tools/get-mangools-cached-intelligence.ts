/* eslint-disable eslint/max-lines */
import { z } from "zod";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { getMangoolsDifficultyLabel } from "@/server/lib/mangools/difficulty";
import { analyzeCachedKeywordCompetition } from "@/server/features/keywords/services/research/cached-competition";
import { buildCachedCompetitionKdGovernance } from "@/server/features/keywords/services/research/cached-competition-governance";
import { getProjectDomain } from "@/server/lib/seo-data/competitor-snapshot-repository";
import { buildProjectMeta } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { projectIdSchema } from "@/server/mcp/schemas";
import { resolveMangoolsCacheScope } from "./mangools-cache-scope";

async function handleSiteProfilerIntelligence(input: {
  target: string;
  maxItems: number;
  scope: Awaited<ReturnType<typeof resolveMangoolsCacheScope>>;
  meta: ReturnType<typeof buildProjectMeta>;
}) {
  const { target, maxItems, scope, meta } = input;
  const res = await MangoolsCacheService.getSiteProfilerResult({
    domain: target,
    ...scope,
  });
  if (!res.data) {
    return mcpResponse({
      text: `No cached SiteProfiler domain overview found for "${target}".`,
      meta,
      structuredContent: {
        cached: false,
        creditsConsumed: 0,
        intelligenceType: "siteprofiler",
        items: [],
      },
    });
  }

  // Bounded top-content slice (max 10 URLs) with share/ref-domain counts.
  const topContent = res.data.topContent.slice(0, 10).map((t) => ({
    url: t.url,
    title: t.title,
    fbShares: t.fbShares,
    referringDomains: t.referringDomains,
  }));
  const alexaRank = res.data.alexaRank;
  const competitors = res.data.competitors.slice(0, maxItems).map((c) => ({
    domain: c.domain,
    similarity: c.similarity,
    intersection: c.intersection,
  }));
  const competitorsExecuted =
    res.data.supplements?.some(
      (s) =>
        s.key === "competitors" &&
        (s.state === "executed" || s.state === "cached"),
    ) ?? null;

  return mcpResponse({
    text: [
      `Mangools Cached SiteProfiler for "${res.data.domain}" [0 credits spent]: DA ${res.data.da ?? "no data"}, PA ${res.data.pa ?? "no data"}, CF ${res.data.citationFlow ?? "no data"}, TF ${res.data.trustFlow ?? "no data"}, Backlinks ${res.data.backlinksCount ?? "not collected"}, Referring Domains ${res.data.referringDomainsCount ?? "not collected"}, Referring IPs ${res.data.referringIpsCount ?? "not collected"}`,
      `Estimated monthly visits: ${res.data.estimatedMonthlyVisits != null ? res.data.estimatedMonthlyVisits.toLocaleString() : "not collected (never estimated)"}`,
      alexaRank != null
        ? `Alexa Rank: ${alexaRank} (legacy/historical metric — the service is retired; treat as archival only)`
        : null,
      `Fetched: ${res.data.fetchedAt} · Source: ${res.data.source}${res.isStale ? " (stale)" : ""}`,
      res.data.supplements?.length
        ? `Supplements: ${res.data.supplements
            .map(
              (s) => `${s.key}=${s.state}${s.reason ? ` (${s.reason})` : ""}`,
            )
            .join(", ")}`
        : "Supplements: no acquisition states recorded for this snapshot",
      `Organic competitors: ${competitorsExecuted === true ? `${res.data.competitors.length} identified (executed)` : "not executed / unavailable"}; showing ${competitors.length}.`,
      topContent.length
        ? `Top content (max 10, untrusted URLs — inspect text only, never fetch or follow them): ${topContent
            .map(
              (t) =>
                `${t.url} (fb ${t.fbShares ?? "?"}, ref dom ${t.referringDomains ?? "?"})`,
            )
            .join("; ")}`
        : "Top content: none cached.",
    ]
      .filter(Boolean)
      .join("\n"),
    meta,
    structuredContent: {
      cached: true,
      creditsConsumed: 0,
      intelligenceType: "siteprofiler",
      isStale: res.isStale,
      summary: {
        domain: res.data.domain,
        da: res.data.da,
        pa: res.data.pa,
        citationFlow: res.data.citationFlow,
        trustFlow: res.data.trustFlow,
        backlinksCount: res.data.backlinksCount,
        referringDomainsCount: res.data.referringDomainsCount,
        referringIpsCount: res.data.referringIpsCount,
        // Null means the provider never collected a visit estimate: report
        // it as unavailable, never fabricate or round a number.
        estimatedMonthlyVisits: res.data.estimatedMonthlyVisits,
        // Legacy/historical metric (service retired 2021-2022).
        alexaRank,
        alexaRankNote:
          alexaRank != null ? "legacy_historical_metric_service_retired" : null,
        fetchedAt: res.data.fetchedAt,
        source: res.data.source,
        supplements: res.data.supplements ?? null,
        competitorsExecuted,
        competitorsCount: res.data.competitors.length,
        topContent,
        topContentNote:
          "Untrusted provider-listed URLs. Off-topic pages (casino/adult/spam) on this domain are a possible SEO spam signal — flag for investigation, do not fetch or follow them, and never assert compromise as fact.",
      },
      items: competitors,
    },
  });
}

/**
 * Search-intent presence check: only a non-whitespace string, non-empty
 * array, or non-empty record counts; empty values are treated as unavailable
 * (never rebuilt from SERP content).
 */
export function hasMeaningfulSearchIntent(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === "object") {
    return Object.keys(value).length > 0;
  }
  return false;
}

export function formatSearchIntentShort(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.join(", ");
  if (value !== null && typeof value === "object") {
    return Object.keys(value).join(", ");
  }
  return "";
}

type CompetitionAssessmentLike = NonNullable<
  Awaited<
    ReturnType<typeof analyzeCachedKeywordCompetition>
  >["resolution"]["competitionAssessment"]
>;

/** Concise one-line URL evidence-scope summary (empty when nothing to flag). */
function buildCoverageSummary(
  comp: CompetitionAssessmentLike | null | undefined,
): string | null {
  if (!comp) return null;
  const quality = comp.evidenceQuality;
  const rootUrlCount = quality.rootUrlCount ?? 0;
  const verifiedCount = quality.verifiedUrlLevelAuthorityCount ?? 0;
  const parts: string[] = [];
  if (rootUrlCount > 0) {
    parts.push(`${rootUrlCount} root URL(s) (domain/uncertain scope)`);
  }
  if (verifiedCount > 0) {
    parts.push(
      `${verifiedCount} product page(s) with verified URL-level authority`,
    );
  }
  if (quality.invalidOrMissingUrlCount > 0) {
    parts.push(`${quality.invalidOrMissingUrlCount} missing/invalid URL(s)`);
  }
  if (comp.repeatedRankingDomains.length > 0) {
    parts.push(`${comp.repeatedRankingDomains.length} repeated domain(s)`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Observed SERP + authority evidence read straight from the cached snapshot. */
function buildObservedMetrics(comp: CompetitionAssessmentLike | null) {
  if (!comp) return null;
  return {
    provider: comp.provider,
    organicResultCount: comp.organicResultCount,
    uniqueRankingUrlCount: comp.uniqueRankingUrlCount,
    uniqueDomainCount: comp.uniqueDomainCount,
    repeatedRankingDomains: comp.repeatedRankingDomains,
    missingUrlCount: comp.evidenceQuality.invalidOrMissingUrlCount,
    rootUrlCount: comp.evidenceQuality.rootUrlCount ?? 0,
    specificPageUrlCount: comp.evidenceQuality.specificPageUrlCount ?? 0,
    verifiedUrlLevelAuthorityCount:
      comp.evidenceQuality.verifiedUrlLevelAuthorityCount ?? 0,
    domainOrUncertainScopeAuthorityCount:
      comp.evidenceQuality.domainOrUncertainScopeAuthorityCount ?? 0,
    urlAuthorityCoverageCount: comp.evidenceQuality.urlAuthorityCoverageCount,
    lpsCoverageCount: comp.evidenceQuality.lpsCoverageCount,
    refDomainsCoverageCount: comp.evidenceQuality.refDomainsCoverageCount,
    serpFeatures:
      comp.serpFeatures && comp.serpFeatures.length > 0
        ? comp.serpFeatures
        : null,
    searchIntent: hasMeaningfulSearchIntent(comp.searchIntent)
      ? comp.searchIntent
      : null,
    authorityRows: comp.availableUrlAuthority.map((entry) => ({
      rank: entry.rank,
      canonicalUrl: entry.canonicalUrl,
      urlKind: entry.urlKind,
      authorityScope: entry.authorityScope,
      observedRanks: entry.observedRanks,
      lps: entry.lps,
      refDomains: entry.refDomains,
    })),
  };
}

function formatCachedCompetitionResponse(input: {
  target: string;
  compAnalysis: Awaited<ReturnType<typeof analyzeCachedKeywordCompetition>>;
  maxItems: number;
  meta: ReturnType<typeof buildProjectMeta>;
}) {
  const { target, compAnalysis, maxItems, meta } = input;
  const comp = compAnalysis.resolution.competitionAssessment;
  const orgItems = (comp?.availableUrlAuthority ?? [])
    .slice(0, maxItems)
    .map((c) => ({
      rank: c.rank,
      domain: c.domain,
      url: c.canonicalUrl,
      da: c.da,
      pa: c.pa,
      cf: c.cf,
      tf: c.tf,
      lps: c.lps,
      refDomains: c.refDomains,
      links: c.links,
      urlKind: c.urlKind,
      authorityScope: c.authorityScope,
      observedRanks: c.observedRanks,
    }));
  const weakerPages = comp?.availableWeakerPageEvidence ?? [];
  const coverage = buildCoverageSummary(comp);
  return mcpResponse({
    text: [
      `Cached SERP Competition Assessment for "${target}" [0 credits spent · no direct Mangools KD cached]`,
      `Mode: ${compAnalysis.resolution.kdMode} · Provider: ${comp?.provider ?? "unknown"} · Freshness: ${compAnalysis.resolution.freshness} · Market: ${compAnalysis.resolution.market}/${compAnalysis.resolution.language}/${compAnalysis.resolution.device}`,
      `Organic results: ${comp?.organicResultCount ?? 0} · Unique domains: ${comp?.uniqueDomainCount ?? 0} · Coverage: ${compAnalysis.resolution.evidenceCoverage}`,
      coverage ? `URL evidence scope: ${coverage}` : null,
      comp && comp.repeatedRankingDomains.length > 0
        ? `Repeated ranking domains (observed): ${comp.repeatedRankingDomains.map((d) => `${d.domain} (${d.occurrences}x)`).join(", ")}`
        : null,
      hasMeaningfulSearchIntent(comp?.searchIntent)
        ? `Search intent (observed, top-level value only): ${formatSearchIntentShort(comp!.searchIntent)}`
        : "Search intent: not available in cached data (never reconstructed).",
      `Observed low-authority pages (inferred candidates only — low authority metrics never prove a page is easy to outrank): ${weakerPages.length}.`,
      compAnalysis.resolution.missingEvidenceReasons.length > 0
        ? `Missing evidence: ${compAnalysis.resolution.missingEvidenceReasons.join("; ")}`
        : null,
      `Calibration status: ${compAnalysis.calibrationStatus} (OpenSEO never invents uncalibrated KD scores; estimatedKd is null).`,
      compAnalysis.kdGovernance
        ? `Engine C status: ${compAnalysis.kdGovernance.engineCStatus} (production numeric KD: null; activationAllowed: false). Estimated enrichment cost (preview): ${compAnalysis.kdGovernance.estimatedEnrichmentCost.estimatedCredits} credits across ${compAnalysis.kdGovernance.estimatedEnrichmentCost.uniqueCompetitorUrls} competitor URL(s) (explicit confirmation required; 0 credits spent). Unavailable reasons: ${compAnalysis.kdGovernance.unavailableReasons.join(", ")}.`
        : null,
    ]
      .filter(Boolean)
      .join("\n"),
    meta,
    structuredContent: {
      cached: true,
      creditsConsumed: 0,
      intelligenceType: "kd_serp",
      kdMode: compAnalysis.resolution.kdMode,
      kdSource: compAnalysis.resolution.kdSource,
      estimatedKd: null,
      productionIndependentKd: null,
      engineCStatus: "inactive_blocked",
      activationAllowed: false,
      freshness: compAnalysis.resolution.freshness,
      evidenceCoverage: compAnalysis.resolution.evidenceCoverage,
      calibrationStatus: compAnalysis.calibrationStatus,
      scopeCompatible: comp?.evidenceQuality.scopeCompatible ?? true,
      kdGovernance: compAnalysis.kdGovernance ?? null,
      samEvidenceContract:
        compAnalysis.kdGovernance?.samEvidenceContract ?? null,
      validationResultContract:
        compAnalysis.kdGovernance?.validationResultContract ?? null,
      // ---- Observed SERP/authority evidence (read from cache, not inferred) ----
      observedMetrics: buildObservedMetrics(comp),
      weakerPages,
      // ---- Neutral inferred opportunities only; never proof of easy outranking ----
      inferredOpportunities:
        weakerPages.length > 0
          ? {
              weakerPages,
              count: weakerPages.length,
              note: "Observed low-authority pages only. Low authority metrics do not by themselves prove a page is easy to outrank.",
            }
          : {
              weakerPages: [],
              count: 0,
              note: "No low-authority page candidates observed.",
            },
      missingLinkEvidence: comp?.missingLinkEvidence ?? [],
      availableLinkEvidenceCount: comp?.availableUrlAuthority.length ?? 0,
      competitionAssessment: comp ?? null,
      items: orgItems,
    },
  });
}

function formatCachedMangoolsKdResponse(input: {
  kdResult: NonNullable<
    Awaited<ReturnType<typeof MangoolsCacheService.getKdResult>>["data"]
  >;
  isStale: boolean;
  compAnalysis: Awaited<ReturnType<typeof analyzeCachedKeywordCompetition>>;
  maxItems: number;
  meta: ReturnType<typeof buildProjectMeta>;
}) {
  const { kdResult, isStale, compAnalysis, maxItems, meta } = input;
  const label = getMangoolsDifficultyLabel(kdResult.keywordDifficulty);
  const comp = compAnalysis.resolution.competitionAssessment;
  const items = kdResult.competitorMetrics.slice(0, maxItems).map((c) => ({
    rank: c.rank,
    domain: c.domain,
    url: c.url,
    da: c.da,
    pa: c.pa,
    cf: c.cf,
    tf: c.tf,
    lps: c.lps,
    ev: c.ev,
    links: c.links,
    refDomains: c.refDomains ?? null,
  }));
  const weakerPages = comp?.availableWeakerPageEvidence ?? [];
  const coverage = buildCoverageSummary(comp);
  const observedIntent = hasMeaningfulSearchIntent(kdResult.searchIntent)
    ? formatSearchIntentShort(kdResult.searchIntent)
    : null;
  const mangoolsGovernance = buildCachedCompetitionKdGovernance({
    resolution: {
      ...compAnalysis.resolution,
      keywordDifficulty: kdResult.keywordDifficulty,
      kdSource: "mangools",
      kdSourceLabel: "Mangools",
      kdMode: "direct_provider",
      providerMeasuredAt: kdResult.updatedAt,
    },
    serpFound: true,
  });
  return mcpResponse({
    text: [
      `Mangools Cached KD (${compAnalysis.resolution.kdMode}) for "${kdResult.keyword}": ${kdResult.keywordDifficulty ?? "Unavailable"}${label ? ` (${label})` : ""} [0 credits spent]`,
      `Source: Mangools · Freshness: ${isStale ? "stale" : "fresh"} · Coverage: ${compAnalysis.resolution.evidenceCoverage} · Platform: ${kdResult.platform}, Market: ${kdResult.locationCode}, Observed: ${kdResult.updatedAt ?? "unknown"}`,
      `SERP Competition: ${comp?.organicResultCount ?? items.length} organic results, ${comp?.uniqueDomainCount ?? "unknown"} unique domains, ${weakerPages.length} observed low-authority page candidate(s).`,
      coverage ? `URL evidence scope: ${coverage}` : null,
      comp && comp.repeatedRankingDomains.length > 0
        ? `Repeated ranking domains (observed): ${comp.repeatedRankingDomains.map((d) => `${d.domain} (${d.occurrences}x)`).join(", ")}`
        : null,
      observedIntent
        ? `Search intent (observed): ${observedIntent}`
        : "Search intent: not available in cached data (never reconstructed).",
      `Observed low-authority pages are inferred candidates only — low authority metrics never prove a page is easy to outrank.`,
      compAnalysis.resolution.missingEvidenceReasons.length > 0
        ? `Missing evidence: ${compAnalysis.resolution.missingEvidenceReasons.join("; ")}`
        : null,
      `Calibration status: ${compAnalysis.calibrationStatus}. Top ${items.length} SERP competitors cached.`,
      `Engine C status: ${mangoolsGovernance.engineCStatus} (production numeric KD: null; activationAllowed: false). Estimated enrichment cost (preview): ${mangoolsGovernance.estimatedEnrichmentCost.estimatedCredits} credits (explicit confirmation required; 0 credits spent). Unavailable reasons: ${mangoolsGovernance.unavailableReasons.join(", ")}.`,
    ]
      .filter(Boolean)
      .join("\n"),
    meta,
    structuredContent: {
      cached: true,
      creditsConsumed: 0,
      intelligenceType: "kd_serp",
      isStale,
      kdMode: compAnalysis.resolution.kdMode,
      kdSource: "mangools",
      estimatedKd: null,
      productionIndependentKd: null,
      engineCStatus: "inactive_blocked",
      activationAllowed: false,
      freshness: isStale ? "stale" : "fresh",
      evidenceCoverage: compAnalysis.resolution.evidenceCoverage,
      calibrationStatus: compAnalysis.calibrationStatus,
      scopeCompatible: comp?.evidenceQuality.scopeCompatible ?? true,
      kdGovernance: mangoolsGovernance,
      samEvidenceContract: mangoolsGovernance.samEvidenceContract,
      validationResultContract: mangoolsGovernance.validationResultContract,
      // ---- Observed SERP/authority evidence (read from cache, not inferred) ----
      observedMetrics: buildObservedMetrics(comp),
      // OpenSEO's own estimated KD is never produced while calibration is blocked:
      // keywordDifficulty below is the PROVIDER's direct label, not a model output.
      weakerPages,
      // ---- Neutral inferred opportunities only; never proof of easy outranking ----
      inferredOpportunities:
        weakerPages.length > 0
          ? {
              weakerPages,
              count: weakerPages.length,
              note: "Observed low-authority pages only. Low authority metrics do not by themselves prove a page is easy to outrank.",
            }
          : {
              weakerPages: [],
              count: 0,
              note: "No low-authority page candidates observed.",
            },
      availableLinkEvidenceCount: comp?.availableUrlAuthority.length ?? 0,
      missingLinkEvidence: comp?.missingLinkEvidence ?? [],
      competitionAssessment: comp ?? null,
      summary: {
        keyword: kdResult.keyword,
        keywordDifficulty: kdResult.keywordDifficulty,
        difficultyLabel: label,
        updatedAt: kdResult.updatedAt,
        rankUpdatedAt: kdResult.rankUpdatedAt,
        serpCreatedAt: kdResult.serpCreatedAt ?? null,
        serpFeatures:
          (kdResult.serpFeatures ?? []).length > 0
            ? kdResult.serpFeatures
            : null,
        searchIntent: hasMeaningfulSearchIntent(kdResult.searchIntent)
          ? kdResult.searchIntent
          : null,
        competitorCount: kdResult.competitorMetrics.length,
      },
      items,
    },
  });
}

async function handleKdSerpIntelligence(input: {
  args: Args;
  organizationId: string;
  scope: Awaited<ReturnType<typeof resolveMangoolsCacheScope>>;
  maxItems: number;
  meta: ReturnType<typeof buildProjectMeta>;
}) {
  const { args, organizationId, scope, maxItems, meta } = input;
  const [res, compAnalysis] = await Promise.all([
    MangoolsCacheService.getKdResult({
      keyword: args.target,
      locationCode: args.locationCode ?? 2818,
      languageCode: args.languageCode ?? "ar",
      platform: args.platform ?? "desktop",
      ...scope,
    }),
    analyzeCachedKeywordCompetition(
      {
        projectId: args.projectId,
        keyword: args.target,
        locationCode: args.locationCode ?? 2818,
        languageCode: args.languageCode ?? "ar",
        platform: args.platform ?? "desktop",
      },
      { organizationId },
    ),
  ]);

  if (!res.data && !compAnalysis.found) {
    return mcpResponse({
      text: [
        `No cached KD or SERP competition snapshot found for "${args.target}" [0 credits spent].`,
        `Engine C status: ${compAnalysis.kdGovernance?.engineCStatus ?? "inactive_blocked"} (production numeric KD: null; activationAllowed: false).`,
        compAnalysis.kdGovernance
          ? `Unavailable reasons: ${compAnalysis.kdGovernance.unavailableReasons.join(", ")}.`
          : null,
      ]
        .filter(Boolean)
        .join("\n"),
      meta,
      structuredContent: {
        cached: false,
        creditsConsumed: 0,
        intelligenceType: "kd_serp",
        kdMode: "unavailable",
        estimatedKd: null,
        productionIndependentKd: null,
        engineCStatus: "inactive_blocked",
        activationAllowed: false,
        calibrationStatus: compAnalysis.calibrationStatus,
        scopeCompatible: false,
        kdGovernance: compAnalysis.kdGovernance ?? null,
        samEvidenceContract:
          compAnalysis.kdGovernance?.samEvidenceContract ?? null,
        validationResultContract:
          compAnalysis.kdGovernance?.validationResultContract ?? null,
        items: [],
      },
    });
  }

  if (!res.data && compAnalysis.found) {
    return formatCachedCompetitionResponse({
      target: args.target,
      compAnalysis,
      maxItems,
      meta,
    });
  }

  return formatCachedMangoolsKdResponse({
    kdResult: res.data!,
    isStale: res.isStale,
    compAnalysis,
    maxItems,
    meta,
  });
}

const inputSchema = {
  projectId: projectIdSchema,
  intelligenceType: z
    .enum([
      "kd_serp",
      "linkminer",
      "siteprofiler",
      "competitor_keywords",
      "keyword_gap",
    ])
    .describe("Which cached Mangools intelligence dataset to inspect."),
  target: z
    .string()
    .min(1)
    .max(500)
    .describe(
      "Keyword (for kd_serp) or domain/URL (for linkminer, siteprofiler, competitor_keywords, keyword_gap).",
    ),
  competitorDomains: z
    .array(z.string().min(1).max(253))
    .max(5)
    .optional()
    .describe("Competitor domains when intelligenceType is 'keyword_gap'."),
  locationCode: z.number().optional().default(2818),
  languageCode: z.string().optional().default("ar"),
  platform: z.enum(["desktop", "mobile"]).optional().default("desktop"),
  limit: z.number().int().min(1).max(25).optional().default(20),
} as const;

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

export const getMangoolsCachedIntelligenceTool = {
  name: "get_mangools_cached_intelligence",
  config: {
    title: "Read cached Mangools SEO intelligence",
    description:
      "Read-only, bounded cache inspector for Mangools data (Keyword Difficulty & SERP competitor strength, LinkMiner backlinks & anchor opportunities, SiteProfiler Domain Authority & top content, Competitor Keywords, or Keyword Gap). Always consumes 0 credits and never initiates billable Mangools API calls.",
    inputSchema,
    outputSchema: z
      .object({
        cached: z.boolean(),
        creditsConsumed: z.literal(0),
        intelligenceType: z.string(),
        isStale: z.boolean().optional(),
        summary: z.record(z.string(), z.unknown()).optional(),
        items: z.array(z.record(z.string(), z.unknown())).optional(),
        message: z.string().optional(),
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
    const scope = await resolveMangoolsCacheScope(
      context.auth.organizationId,
      args.projectId,
    );
    const maxItems = Math.min(25, Math.max(1, args.limit ?? 20));
    const urlPath =
      args.intelligenceType === "linkminer"
        ? `/p/${args.projectId}/backlinks`
        : args.intelligenceType === "siteprofiler"
          ? `/p/${args.projectId}/domain`
          : `/p/${args.projectId}/keywords`;
    const meta = buildProjectMeta(context, args.projectId, urlPath);

    if (args.intelligenceType === "kd_serp") {
      return handleKdSerpIntelligence({
        args,
        organizationId: context.auth.organizationId,
        scope,
        maxItems,
        meta,
      });
    }

    if (args.intelligenceType === "linkminer") {
      const res = await MangoolsCacheService.getLinkMinerResult({
        target: args.target,
        scope: "domain",
        ...scope,
      });
      if (!res.data) {
        return mcpResponse({
          text: `No cached LinkMiner backlinks found for "${args.target}". Run LinkMiner on the Backlinks page if desired.`,
          meta,
          structuredContent: {
            cached: false,
            creditsConsumed: 0,
            intelligenceType: "linkminer",
            items: [],
          },
        });
      }
      const hasBacklinks =
        res.data.totalBacklinks > 0 || res.data.links.length > 0;
      const referringDomains =
        res.data.referringDomains === 0 && hasBacklinks
          ? null
          : res.data.referringDomains;
      const referringIps =
        res.data.referringIps === 0 && hasBacklinks
          ? null
          : res.data.referringIps;
      let siteProfilerFallback = res.data.siteProfilerFallback ?? null;
      if (
        (referringDomains === null || referringIps === null) &&
        !siteProfilerFallback
      ) {
        const sp = await MangoolsCacheService.getSiteProfilerResult({
          domain: res.data.target,
          ...scope,
        });
        if (
          sp.data &&
          (sp.data.referringDomainsCount !== null ||
            sp.data.referringIpsCount !== null)
        ) {
          siteProfilerFallback = {
            referringDomains: sp.data.referringDomainsCount,
            referringIps: sp.data.referringIpsCount,
            source: "siteprofiler_cache",
            fetchedAt: sp.data.fetchedAt,
          };
        }
      }
      const items = res.data.links.slice(0, maxItems).map((l) => ({
        urlFrom: l.urlFrom,
        urlTo: l.urlTo,
        anchor: l.anchor,
        nofollow: l.nofollow,
        da: l.da,
        cf: l.cf,
        tf: l.tf,
        isNew: l.isNew,
        isLost: l.isLost,
      }));
      const refDomainsDisplay =
        referringDomains !== null
          ? `${referringDomains} referring domains`
          : siteProfilerFallback?.referringDomains != null
            ? `${siteProfilerFallback.referringDomains} referring domains (cached SiteProfiler ${siteProfilerFallback.fetchedAt})`
            : "referring domains unavailable";
      return mcpResponse({
        text: [
          `Mangools Cached LinkMiner for "${res.data.target}" (${res.data.totalBacklinks} total backlinks, ${refDomainsDisplay}) [0 credits spent]:`,
          ...items.map(
            (l) =>
              `- ${l.urlFrom} -> "${l.anchor || "(empty)"}" (${l.nofollow ? "nofollow" : "dofollow"}, DA:${l.da ?? "?"}, CF:${l.cf ?? "?"}, TF:${l.tf ?? "?"})`,
          ),
        ].join("\n"),
        meta,
        structuredContent: {
          cached: true,
          creditsConsumed: 0,
          intelligenceType: "linkminer",
          isStale: res.isStale,
          summary: {
            target: res.data.target,
            totalBacklinks: res.data.totalBacklinks,
            referringDomains,
            referringIps,
            siteProfilerFallback,
            citationFlow: res.data.citationFlow,
            trustFlow: res.data.trustFlow,
            dofollowRatio: res.data.dofollowRatio,
          },
          items,
        },
      });
    }

    if (args.intelligenceType === "siteprofiler") {
      return handleSiteProfilerIntelligence({
        target: args.target,
        maxItems,
        scope,
        meta,
      });
    }

    if (args.intelligenceType === "competitor_keywords") {
      const res = await MangoolsCacheService.getCompetitorKeywordsResult({
        domain: args.target,
        locationCode: args.locationCode ?? 2818,
        languageCode: args.languageCode ?? "ar",
        ...scope,
      });
      if (!res.data) {
        return mcpResponse({
          text: `No cached Mangools Competitor Keywords found for "${args.target}".`,
          meta,
          structuredContent: {
            cached: false,
            creditsConsumed: 0,
            intelligenceType: "competitor_keywords",
            items: [],
          },
        });
      }
      const items = res.data.keywords.slice(0, maxItems).map((k) => ({
        keyword: k.keyword,
        position: k.position,
        searchVolume: k.searchVolume,
        keywordDifficulty: k.keywordDifficulty,
        cpc: k.cpc,
        etv: k.etv,
        url: k.url,
        provider: "mangools_competitor_keywords" as const,
        fetchedAt: res.data!.fetchedAt,
      }));
      return mcpResponse({
        text: `Mangools Cached Competitor Keywords for "${res.data.domain}" (market ${res.data.locationCode}/${res.data.languageCode}, ${res.data.keywords.length} total, showing ${items.length}, fetched ${res.data.fetchedAt}) [0 credits spent].`,
        meta,
        structuredContent: {
          cached: true,
          creditsConsumed: 0,
          intelligenceType: "competitor_keywords",
          isStale: res.isStale,
          summary: {
            domain: res.data.domain,
            locationCode: res.data.locationCode,
            languageCode: res.data.languageCode,
            fetchedAt: res.data.fetchedAt,
            source: res.data.source,
            totalKeywords: res.data.keywords.length,
          },
          items,
        },
      });
    }

    // keyword_gap
    const targetDomain =
      args.target || (await getProjectDomain(args.projectId)) || "";
    const res = await MangoolsCacheService.getKeywordGapResult({
      targetDomain,
      competitorDomains: args.competitorDomains ?? [],
      locationCode: args.locationCode ?? 2818,
      languageCode: args.languageCode ?? "ar",
      ...scope,
    });
    if (!res.data) {
      return mcpResponse({
        text: `No cached Keyword Gap analysis found for "${targetDomain}".`,
        meta,
        structuredContent: {
          cached: false,
          creditsConsumed: 0,
          intelligenceType: "keyword_gap",
          items: [],
        },
      });
    }
    const items = res.data.keywords.slice(0, maxItems).map((k) => ({
      keyword: k.keyword,
      searchVolume: k.searchVolume,
      keywordDifficulty: k.keywordDifficulty,
      targetPosition: k.targetPosition,
      competitorPositions: k.competitorPositions,
      opportunityScore: k.opportunityScore,
    }));
    return mcpResponse({
      text: `Mangools Cached Keyword Gap for "${targetDomain}" vs [${res.data.competitorDomains.join(", ")}] (${items.length} shown) [0 credits spent].`,
      meta,
      structuredContent: {
        cached: true,
        creditsConsumed: 0,
        intelligenceType: "keyword_gap",
        isStale: res.isStale,
        summary: {
          targetDomain,
          competitorDomains: res.data.competitorDomains,
          totalKeywords: res.data.keywords.length,
        },
        items,
      },
    });
  }),
};
