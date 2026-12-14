import { z } from "zod";
import { DomainService } from "@/server/features/domain/services/DomainService";
import { mcpResponse } from "@/server/mcp/formatters";
import { buildProjectMeta } from "@/server/mcp/context";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { resolveLabsMarket } from "@/shared/keyword-locations";
import {
  assertLabsLocationCode,
  assertLanguageForLocation,
} from "@/server/lib/market";
import {
  languageCodeSchema,
  locationCodeSchema,
  projectIdSchema,
} from "@/server/mcp/schemas";
import { resolveMangoolsCacheScope } from "./mangools-cache-scope";

const inputSchema = {
  projectId: projectIdSchema,
  domain: z.string().min(1).describe("Domain to analyze (e.g. 'example.com')."),
  includeSubdomains: z
    .boolean()
    .optional()
    .default(false)
    .describe("Include subdomains in the domain's metrics. Defaults to false."),
  locationCode: locationCodeSchema.optional(),
  languageCode: languageCodeSchema.optional(),
} as const;

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

export const getDomainOverviewTool = {
  name: "get_domain_overview",
  config: {
    title: "Get domain overview",
    description:
      "Returns a high-level view of a domain's organic footprint: estimated organic traffic, organic keyword count, backlinks, and referring domains. Use this first for domain research; for the detailed ranked-keyword list, call get_domain_keyword_suggestions next. Source policy: fresh cache first (no paid call); otherwise DataForSEO is the primary source, with internal snapshots/GSC/audit data used only as fallback when DataForSEO is unavailable. Cached for 7 days per organization, domain, location, and language.",
    inputSchema,
    outputSchema: z
      .object({
        domain: z.string().optional(),
        organicTraffic: z.number().nullable().optional(),
        organicKeywords: z.number().nullable().optional(),
        backlinks: z.number().nullable().optional(),
        referringDomains: z.number().nullable().optional(),
        ...optionalMetaOutputSchema,
      })
      .passthrough(),
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  handler: withMcpProjectAuth(async (args: Args, context) => {
    const { locationCode, languageCode } = resolveLabsMarket(
      args,
      context.project,
    );
    assertLabsLocationCode(locationCode);
    assertLanguageForLocation(locationCode, languageCode);
    const scope = await resolveMangoolsCacheScope(
      context.auth.organizationId,
      args.projectId,
    );
    const { MangoolsCacheService } =
      await import("@/server/lib/mangools/cache");
    const siteProfiler = await MangoolsCacheService.getSiteProfilerResult({
      domain: args.domain,
      ...scope,
    });

    let result: Awaited<ReturnType<typeof DomainService.getOverview>> | null =
      null;
    try {
      result = await DomainService.getOverview(
        {
          projectId: args.projectId,
          domain: args.domain,
          includeSubdomains: args.includeSubdomains,
          locationCode,
          languageCode,
        },
        context.billing,
      );
    } catch (err) {
      if (!siteProfiler.data) {
        throw err;
      }
    }

    const textLines = result
      ? [
          `Domain: ${result.domain}`,
          `Organic traffic: ${result.organicTraffic ?? "?"}`,
          `Organic keywords: ${result.organicKeywords ?? "?"}`,
          `Backlinks: ${result.backlinks ?? "?"}`,
          `Referring domains: ${result.referringDomains ?? "?"}`,
        ]
      : [
          `Domain: ${siteProfiler.data!.domain} (from Mangools SiteProfiler Cache, 0 credits consumed)`,
          `Estimated Monthly Traffic: ${siteProfiler.data!.estimatedMonthlyVisits ?? "?"}`,
          `Backlinks: ${siteProfiler.data!.backlinksCount ?? "?"}`,
          `Referring domains: ${siteProfiler.data!.referringDomainsCount ?? "?"}`,
        ];

    if (siteProfiler.data) {
      textLines.push(
        "",
        `Mangools SiteProfiler (Cached):`,
        `Domain Authority (DA): ${siteProfiler.data.da ?? "?"}`,
        `Page Authority (PA): ${siteProfiler.data.pa ?? "?"}`,
        `Trust Flow: ${siteProfiler.data.trustFlow ?? "?"}`,
        `Citation Flow: ${siteProfiler.data.citationFlow ?? "?"}`,
        `Referring Domains: ${siteProfiler.data.referringDomainsCount ?? "?"}`,
        `Total Backlinks: ${siteProfiler.data.backlinksCount ?? "?"}`,
      );
    }

    const text = textLines.join("\n");
    return mcpResponse({
      text,
      meta: buildProjectMeta(
        context,
        args.projectId,
        `/p/${args.projectId}/domain`,
        { domain: args.domain },
      ),
      structuredContent: {
        domain: result?.domain ?? siteProfiler.data!.domain,
        organicTraffic:
          result?.organicTraffic ??
          siteProfiler.data?.estimatedMonthlyVisits ??
          null,
        organicKeywords: result?.organicKeywords ?? null,
        backlinks:
          result?.backlinks ?? siteProfiler.data?.backlinksCount ?? null,
        referringDomains:
          result?.referringDomains ??
          siteProfiler.data?.referringDomainsCount ??
          null,
        mangoolsSiteProfiler: siteProfiler.data ?? null,
      },
    });
  }),
};
