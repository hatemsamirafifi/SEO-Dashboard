import { z } from "zod";
import { BacklinksService } from "@/server/features/backlinks/services/BacklinksService";
import { mcpResponse } from "@/server/mcp/formatters";
import { buildProjectMeta } from "@/server/mcp/context";
import {
  looseObjectOutputSchema,
  optionalMetaOutputSchema,
} from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import {
  formatMcpTable,
  readPath,
  type McpTableColumn,
} from "@/server/mcp/table";
import { projectIdSchema } from "@/server/mcp/schemas";

import { resolveMangoolsCacheScope } from "./mangools-cache-scope";

const REFERRING_DOMAIN_COLUMNS: McpTableColumn<unknown>[] = [
  { header: "domain", value: (row) => readPath(row, "domain") },
  { header: "backlinks", value: (row) => readPath(row, "backlinks") },
  {
    header: "referring pages",
    value: (row) => readPath(row, "referringPages"),
  },
  { header: "rank", value: (row) => readPath(row, "rank") },
];

const inputSchema = {
  projectId: projectIdSchema,
  target: z
    .string()
    .min(1)
    .describe(
      "Domain or URL to analyze (e.g. 'example.com' or 'https://example.com/blog').",
    ),
  scope: z
    .enum(["domain", "page"])
    .optional()
    .describe(
      "'domain' analyzes the whole domain; 'page' analyzes a specific URL. Defaults to 'domain'.",
    ),
  hideSpam: z
    .boolean()
    .optional()
    .describe("Filter out spammy referring domains. Defaults to true."),
} as const;

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

function formatMetric(value: unknown) {
  return typeof value === "number" || typeof value === "string" ? value : "?";
}

export const getBacklinksOverviewTool = {
  name: "get_backlinks_overview",
  config: {
    title: "Get backlinks overview",
    description:
      "Returns a backlinks profile summary (total backlinks, referring domains, top referring domains). Charges credits (~50 typical for a domain, ~25 for a single page). Self-hosted deployments need the Backlinks API enabled on their DataForSEO account.",
    inputSchema,
    outputSchema: {
      overview: looseObjectOutputSchema,
      referringDomains: looseObjectOutputSchema,
      ...optionalMetaOutputSchema,
    },
    annotations: {
      readOnlyHint: false,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  handler: withMcpProjectAuth(async (args: Args, context) => {
    const lookup = { target: args.target, scope: args.scope };
    const spamOptions = { hideSpam: args.hideSpam ?? true };
    const scope = await resolveMangoolsCacheScope(
      context.auth.organizationId,
      args.projectId,
    );
    const { MangoolsCacheService } =
      await import("@/server/lib/mangools/cache");
    const linkMiner = await MangoolsCacheService.getLinkMinerResult({
      target: args.target,
      scope: args.scope === "page" ? "url" : "domain",
      ...scope,
    });

    let overview: Awaited<
      ReturnType<typeof BacklinksService.profileOverview>
    > | null = null;
    let refDomains: Awaited<
      ReturnType<typeof BacklinksService.profileReferringDomainsPage>
    > | null = null;

    try {
      [overview, refDomains] = await Promise.all([
        BacklinksService.profileOverview(lookup, context.billing),
        BacklinksService.profileReferringDomainsPage(
          {
            ...lookup,
            page: 1,
            pageSize: 100,
            sortField: "backlinks",
            sortOrder: "desc",
            filters: {},
          },
          context.billing,
          spamOptions,
        ),
      ]);
    } catch (err) {
      if (!linkMiner.data) {
        throw err;
      }
    }

    if (!overview && linkMiner.data) {
      const text = [
        `Backlinks overview for ${linkMiner.data.target} from Mangools LinkMiner Cache (0 credits consumed):`,
        `- total backlinks: ${linkMiner.data.totalBacklinks}`,
        `- referring domains: ${linkMiner.data.referringDomains}`,
        `- referring IPs: ${linkMiner.data.referringIps}`,
        `- Citation Flow: ${linkMiner.data.citationFlow ?? "?"}`,
        `- Trust Flow: ${linkMiner.data.trustFlow ?? "?"}`,
        `- Dofollow ratio: ${linkMiner.data.dofollowRatio != null ? `${linkMiner.data.dofollowRatio}%` : "?"}`,
      ].join("\n");

      return mcpResponse({
        text,
        meta: buildProjectMeta(
          context,
          args.projectId,
          `/p/${args.projectId}/backlinks`,
          { target: args.target },
        ),
        structuredContent: {
          overview: {
            provider: "mangools",
            fromCache: true,
            summary: {
              backlinks: linkMiner.data.totalBacklinks,
              referringDomains: linkMiner.data.referringDomains,
              referringIps: linkMiner.data.referringIps,
            },
          },
          referringDomains: { rows: [] },
          mangoolsLinkMiner: linkMiner.data,
        },
      });
    }

    const topDomains = refDomains?.rows ?? [];
    const summary = overview!.overview.summary;

    const textLines = [
      `Backlinks profile for ${args.target} (${args.scope ?? "domain"}):`,
      `- backlinks: ${formatMetric(summary.backlinks)}`,
      `- referring domains: ${formatMetric(summary.referringDomains)}`,
      `- referring pages: ${formatMetric(summary.referringPages)}`,
      `- rank: ${formatMetric(summary.rank)}`,
      "",
      topDomains.length === 0
        ? "No referring domains found."
        : `Referring domains (${topDomains.length}):\n${formatMcpTable(topDomains, REFERRING_DOMAIN_COLUMNS)}`,
    ];

    if (linkMiner.data) {
      textLines.push(
        "",
        `Mangools LinkMiner (Cached):`,
        `- Trust Flow: ${linkMiner.data.trustFlow ?? "?"}`,
        `- Citation Flow: ${linkMiner.data.citationFlow ?? "?"}`,
        `- Referring domains: ${linkMiner.data.referringDomains}`,
        `- Backlinks: ${linkMiner.data.totalBacklinks}`,
      );
    }

    const text = textLines.join("\n");
    return mcpResponse({
      text,
      meta: buildProjectMeta(
        context,
        args.projectId,
        `/p/${args.projectId}/backlinks`,
        { target: args.target },
      ),
      structuredContent: {
        overview: overview!,
        referringDomains: refDomains!,
        mangoolsLinkMiner: linkMiner.data ?? null,
      },
    });
  }),
};
