import { z } from "zod";
import { MangoolsCacheService } from "@/server/lib/mangools/cache";
import { getProjectDomain } from "@/server/lib/seo-data/competitor-snapshot-repository";
import { buildProjectMeta } from "@/server/mcp/context";
import { mcpResponse } from "@/server/mcp/formatters";
import { optionalMetaOutputSchema } from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { projectIdSchema } from "@/server/mcp/schemas";
import { resolveMangoolsCacheScope } from "./mangools-cache-scope";

const inputSchema = {
  projectId: projectIdSchema,
  targetDomain: z
    .string()
    .optional()
    .describe("Target domain to check. Defaults to project domain."),
  competitorDomains: z
    .array(z.string().min(1).max(253))
    .min(1)
    .max(5)
    .optional()
    .describe("Competitor domains to check gap against."),
  locationCode: z.number().optional().default(2818),
  languageCode: z.string().optional().default("ar"),
} as const;

type Args = z.infer<z.ZodObject<typeof inputSchema>>;

export const getKeywordGapTool = {
  name: "get_keyword_gap",
  config: {
    title: "Get cached competitor keyword gap",
    description:
      "Inspect cached Keyword Gap opportunities from Mangools. Identifies keywords your competitors rank for in Egypt and Saudi Arabia that your domain is missing. Read-only; consumes 0 credits. Never initiates paid lookups automatically.",
    inputSchema,
    outputSchema: z
      .object({
        cached: z.boolean(),
        targetDomain: z.string().optional(),
        competitorDomains: z.array(z.string()).optional(),
        opportunities: z.array(
          z.object({
            keyword: z.string(),
            searchVolume: z.number().nullable(),
            kd: z.number().nullable(),
            targetPosition: z.number().nullable(),
            bestCompetitorPosition: z.number().nullable(),
            opportunityScore: z.number(),
          }),
        ),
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
    const targetDomain =
      args.targetDomain || (await getProjectDomain(args.projectId)) || "";

    if (!targetDomain) {
      return mcpResponse({
        text: "Project domain is not set. Please specify a target domain or configure the project domain.",
        meta: buildProjectMeta(
          context,
          args.projectId,
          `/p/${args.projectId}/keywords`,
        ),
        structuredContent: {
          cached: false,
          opportunities: [],
          message: "No project domain configured.",
        },
      });
    }

    const competitorDomains = args.competitorDomains || [];
    const scope = await resolveMangoolsCacheScope(
      context.auth.organizationId,
      args.projectId,
    );
    const cached = await MangoolsCacheService.getKeywordGapResult({
      targetDomain,
      competitorDomains,
      locationCode: args.locationCode ?? 2818,
      languageCode: args.languageCode ?? "ar",
      ...scope,
    });

    if (!cached.data) {
      return mcpResponse({
        text: `No cached Keyword Gap analysis found for domain ${targetDomain}. To run an on-demand gap analysis, visit Keyword Research -> Competitor Gap.`,
        meta: buildProjectMeta(
          context,
          args.projectId,
          `/p/${args.projectId}/keywords`,
        ),
        structuredContent: {
          cached: false,
          targetDomain,
          competitorDomains,
          opportunities: [],
          message: "No cached Keyword Gap analysis available.",
        },
      });
    }

    // Bound output to top 20 opportunities by score to protect SAM context
    const opportunities = cached.data.keywords
      .filter((k) => k.targetPosition === null)
      .slice(0, 20)
      .map((k) => {
        const positions = Object.values(k.competitorPositions);
        const bestPos = positions.length > 0 ? Math.min(...positions) : null;
        return {
          keyword: k.keyword,
          searchVolume: k.searchVolume,
          kd: k.keywordDifficulty,
          targetPosition: k.targetPosition,
          bestCompetitorPosition: bestPos,
          opportunityScore: k.opportunityScore,
        };
      });

    const lines = [
      `Keyword Gap Analysis (Mangools Cached - ${new Date(cached.data.fetchedAt).toLocaleDateString()}):`,
      `Target: ${targetDomain}`,
      `Competitors: ${cached.data.competitorDomains.join(", ")}`,
      `Missing Keyword Opportunities: ${opportunities.length}`,
      "",
      ...opportunities.map(
        (op) =>
          `• "${op.keyword}" — Vol: ${op.searchVolume ?? "?"}, KD: ${op.kd ?? "?"}, Best Comp: #${op.bestCompetitorPosition ?? "?"}, Score: ${op.opportunityScore}`,
      ),
    ];

    return mcpResponse({
      text: lines.join("\n"),
      meta: buildProjectMeta(
        context,
        args.projectId,
        `/p/${args.projectId}/keywords`,
      ),
      structuredContent: {
        cached: true,
        targetDomain,
        competitorDomains: cached.data.competitorDomains,
        opportunities,
      },
    });
  }),
};
