import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { keywordMetrics } from "@/db/schema";
import { KgrObservationRepository } from "@/server/features/keywords/repositories/KgrObservationRepository";
import {
  type CachedVolumeProvenance,
  normalizeKeywordKey,
  resolveCachedVolumeProvidersForKeywords,
  toKgrVolumeFreshness,
} from "@/server/lib/kgr/volume-provenance";
import { buildProjectMeta } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { projectIdSchema } from "@/server/mcp/schemas";
import {
  GOLDEN_OPPORTUNITIES_PRESET,
  calculateKgr,
  locationCodeToCountryCode,
  matchesGoldenOpportunitiesPreset,
  type KgrStatus,
} from "@/shared/kgr";
import { VOLUME_PROVIDER_UNKNOWN } from "@/shared/kgr-volume-provenance";
import { resolveMarket } from "@/shared/keyword-locations";

const inputSchema = {
  projectId: projectIdSchema,
  query: z
    .string()
    .trim()
    .max(200)
    .optional()
    .describe("Optional keyword substring filter for cached KGR observations."),
  locationCode: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Google location code (defaults to the authenticated project location).",
    ),
  languageCode: z
    .string()
    .trim()
    .min(2)
    .max(8)
    .optional()
    .describe(
      "Language code (defaults to the authenticated project language).",
    ),
  goldenOnly: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "When true, return only cached Golden Opportunities (KD <= 25, KGR <= 0.25, 20 <= monthly volume <= 250).",
    ),
  limit: z.number().int().min(1).max(100).optional().default(50),
} as const;

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

export const getKgrCachedIntelligenceTool = {
  name: "get_kgr_cached_intelligence",
  config: {
    title: "Read cached KGR intelligence & Golden Opportunities (0 credits)",
    description:
      "Read-only, 0-credit inspector for cached Keyword Golden Ratio (KGR) allintitle observations joined with compatible cached keyword search volume and Keyword Difficulty (KD) in the active project and market. Identifies Golden Opportunities (KD <= 25, KGR <= 0.25, 20 <= volume <= 250), contrasts KGR against KD, and flags stale/missing/unverified counts. Never triggers Bright Data or external API lookups.",
    inputSchema,
    outputSchema: z
      .object({
        cached: z.boolean(),
        creditsConsumed: z.literal(0),
        projectId: z.string(),
        locationCode: z.number().int(),
        languageCode: z.string(),
        countryCode: z.string().nullable(),
        totalCachedObservations: z.number().int(),
        returnedCount: z.number().int(),
        items: z.array(z.record(z.string(), z.unknown())),
        goldenOpportunities: z.array(z.record(z.string(), z.unknown())),
        kgrVsKdComparison: z.array(z.record(z.string(), z.unknown())),
        staleOrUnverifiedFlags: z.array(z.record(z.string(), z.unknown())),
        goldenPresetCriteria: z.record(z.string(), z.number()),
        heuristicNote: z.string(),
        readOnlyNote: z.string(),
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
    const market = resolveMarket(
      {
        locationCode: args.locationCode,
        languageCode: args.languageCode,
      },
      context.project,
    );
    const countryCode = locationCodeToCountryCode(market.locationCode);
    const meta = buildProjectMeta(
      context,
      args.projectId,
      `/p/${args.projectId}/keywords`,
    );

    const observations =
      await KgrObservationRepository.listObservationsForProject({
        projectId: args.projectId,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        limit: 200,
      });

    const queryFilter = args.query?.trim().toLowerCase() ?? "";
    const compactQuery = queryFilter.replace(/\s+/g, "");
    const filteredObs = queryFilter
      ? observations.filter((obs) => {
          const keywordLower = obs.keyword.toLowerCase();
          return (
            keywordLower.includes(queryFilter) ||
            (compactQuery.length > 0 &&
              keywordLower.replace(/\s+/g, "").includes(compactQuery))
          );
        })
      : observations;

    const uniqueKeywords = [
      ...new Set(filteredObs.map((obs) => obs.keyword).filter(Boolean)),
    ];

    const metricByKey = new Map<
      string,
      {
        searchVolume: number | null;
        keywordDifficulty: number | null;
        fetchedAt: string | null;
      }
    >();

    if (uniqueKeywords.length > 0) {
      for (let i = 0; i < uniqueKeywords.length; i += 80) {
        const chunk = uniqueKeywords.slice(i, i + 80);
        const rows = await db
          .select({
            keyword: keywordMetrics.keyword,
            searchVolume: keywordMetrics.searchVolume,
            keywordDifficulty: keywordMetrics.keywordDifficulty,
            fetchedAt: keywordMetrics.fetchedAt,
          })
          .from(keywordMetrics)
          .where(
            and(
              eq(keywordMetrics.projectId, args.projectId),
              eq(keywordMetrics.locationCode, market.locationCode),
              eq(keywordMetrics.languageCode, market.languageCode),
              inArray(keywordMetrics.keyword, chunk),
            ),
          );
        for (const row of rows) {
          metricByKey.set(normalizeKeywordKey(row.keyword), {
            searchVolume: row.searchVolume,
            keywordDifficulty: row.keywordDifficulty,
            fetchedAt: row.fetchedAt,
          });
        }
      }
    }

    // Read-only provenance resolution: verify WHICH upstream provider
    // originally produced each stored volume. A `keyword_metrics` storage row
    // without verified provenance reports UNKNOWN truthfully — never a
    // storage table name and never an invented provider.
    let provenanceByKey = new Map<string, CachedVolumeProvenance>();
    try {
      provenanceByKey = await resolveCachedVolumeProvidersForKeywords({
        organizationId: context.auth.organizationId,
        projectId: args.projectId,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        keywords: uniqueKeywords,
        fallbackMetrics: filteredObs.map((obs) => ({
          keyword: obs.keyword,
          searchVolume:
            metricByKey.get(normalizeKeywordKey(obs.keyword))?.searchVolume ??
            null,
          fetchedAt:
            metricByKey.get(normalizeKeywordKey(obs.keyword))?.fetchedAt ??
            null,
        })),
      });
    } catch {
      // Provenance resolution is best-effort; unverified volumes report UNKNOWN.
    }

    const enriched = filteredObs.map((obs) => {
      const metric = metricByKey.get(normalizeKeywordKey(obs.keyword)) ?? null;
      const monthlySearchVolume = metric?.searchVolume ?? null;
      const kd = metric?.keywordDifficulty ?? null;
      const expired =
        obs.expiresAt != null && Date.parse(obs.expiresAt) < Date.now();
      const countIsValid =
        obs.validationStatus === "AVAILABLE" && obs.allintitleCount !== null;
      const provenance =
        provenanceByKey.get(normalizeKeywordKey(obs.keyword)) ?? null;
      const verifiedVolumeSource = provenance?.source ?? null;
      const volumeObservedAt =
        provenance?.observedAt ?? metric?.fetchedAt ?? null;
      const volumeFreshness = provenance?.freshness ?? "unknown";

      const kgr = calculateKgr({
        allintitleCount: obs.allintitleCount,
        monthlySearchVolume,
        countStatus: countIsValid
          ? undefined
          : ((obs.lastAttemptStatus as KgrStatus) ?? "UNVERIFIED_COUNT"),
        countReason: obs.lastErrorReason ?? null,
        countStale: obs.isStale || expired,
        expectedCountryCode: countryCode,
        expectedLocationCode: market.locationCode,
        expectedLanguageCode: market.languageCode,
        countProvenance: {
          provider: obs.provider,
          outboundQuery: obs.outboundQuery,
          countryCode: obs.countryCode,
          locationCode: obs.locationCode,
          languageCode: obs.languageCode,
          searchEngine: "google",
          device: "desktop",
          observedAt: obs.observedAt,
          confidence:
            obs.confidence === "high" ||
            obs.confidence === "medium" ||
            obs.confidence === "low"
              ? obs.confidence
              : "medium",
          querySemanticsVersion: obs.querySemanticsVersion,
        },
        volumeProvenance: metric
          ? {
              // Verified upstream provider when R2 evidence matched; UNKNOWN
              // truthfully otherwise. Never the `keyword_metrics` table name.
              source:
                verifiedVolumeSource ??
                (monthlySearchVolume != null ? VOLUME_PROVIDER_UNKNOWN : null),
              keyword: obs.keyword,
              countryCode,
              locationCode: market.locationCode,
              languageCode: market.languageCode,
              observedAt: volumeObservedAt,
              freshness: toKgrVolumeFreshness(volumeFreshness),
            }
          : null,
        cacheStatus: obs.isStale || expired ? "stale" : "stored",
      });

      const isGoldenOpportunity = matchesGoldenOpportunitiesPreset({
        keywordDifficulty: kd,
        searchVolume: monthlySearchVolume,
        kgr,
      });

      return {
        keyword: obs.keyword,
        outboundQuery: obs.outboundQuery,
        locationCode: obs.locationCode,
        languageCode: obs.languageCode,
        monthlySearchVolume,
        keywordDifficulty: kd,
        allintitleCount: kgr.allintitleCount,
        kgr: kgr.kgr,
        roundedKgr: kgr.roundedKgr,
        status: kgr.status,
        classification: kgr.classification,
        confidence: kgr.confidence,
        isStale: kgr.isStale,
        lastAttemptStatus: obs.lastAttemptStatus,
        lastErrorReason: obs.lastErrorReason,
        observedAt: obs.observedAt,
        provider: obs.provider,
        countProvider: obs.provider,
        volumeProvider:
          verifiedVolumeSource ??
          (metric?.searchVolume != null ? VOLUME_PROVIDER_UNKNOWN : null),
        volumeObservedAt,
        volumeFreshness,
        isGoldenOpportunity,
      };
    });

    const goldenOpportunities = enriched.filter(
      (item) => item.isGoldenOpportunity,
    );

    const kgrVsKdComparison = enriched
      .filter((item) => item.kgr !== null && item.keywordDifficulty !== null)
      .slice(0, 20)
      .map((item) => {
        let comparisonSignal = "aligned";
        if (
          (item.keywordDifficulty ?? 100) <= 25 &&
          item.classification === "GOLDEN"
        ) {
          comparisonSignal = "golden_and_low_kd";
        } else if (
          (item.keywordDifficulty ?? 100) <= 25 &&
          item.classification === "HIGH_COMPETITION"
        ) {
          comparisonSignal = "low_kd_but_high_allintitle_competition";
        } else if (
          (item.keywordDifficulty ?? 0) > 25 &&
          item.classification === "GOLDEN"
        ) {
          comparisonSignal = "golden_kgr_but_higher_kd";
        }
        return {
          keyword: item.keyword,
          kgr: item.kgr,
          roundedKgr: item.roundedKgr,
          kgrClassification: item.classification,
          keywordDifficulty: item.keywordDifficulty,
          monthlySearchVolume: item.monthlySearchVolume,
          comparisonSignal,
        };
      });

    const staleOrUnverifiedFlags = enriched
      .filter((item) => item.isStale || item.status !== "AVAILABLE")
      .slice(0, args.limit)
      .map((item) => ({
        keyword: item.keyword,
        status: item.status,
        isStale: item.isStale,
        lastAttemptStatus: item.lastAttemptStatus,
        lastErrorReason: item.lastErrorReason,
      }));

    const items = (args.goldenOnly ? goldenOpportunities : enriched).slice(
      0,
      args.limit,
    );

    const textSummary =
      items.length === 0
        ? `No cached KGR observations found for project ${args.projectId} in market ${market.locationCode}/${market.languageCode}. 0 credits consumed.`
        : `Found ${enriched.length} cached KGR observation(s) (${goldenOpportunities.length} Golden Opportunities) in market ${market.locationCode}/${market.languageCode}. 0 credits consumed.`;

    return mcpResponse({
      text: textSummary,
      meta,
      structuredContent: {
        cached: enriched.length > 0,
        creditsConsumed: 0 as const,
        projectId: args.projectId,
        locationCode: market.locationCode,
        languageCode: market.languageCode,
        countryCode,
        totalCachedObservations: enriched.length,
        returnedCount: items.length,
        items,
        goldenOpportunities: goldenOpportunities.slice(0, args.limit),
        kgrVsKdComparison,
        staleOrUnverifiedFlags,
        goldenPresetCriteria: { ...GOLDEN_OPPORTUNITIES_PRESET },
        heuristicNote:
          "KGR is an estimated SEO opportunity heuristic (allintitleCount / monthlySearchVolume for monthly volume 1-250), NOT a Google ranking factor or ranking guarantee. Never conflate KGR with KD.",
        readOnlyNote:
          "Strictly cache-only read of local KGR observations and keyword metrics. 0 credits consumed; never triggers Bright Data or external API lookups.",
      },
    });
  }),
};
