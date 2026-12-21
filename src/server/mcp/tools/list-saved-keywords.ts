import { z } from "zod";
import { KeywordResearchService } from "@/server/features/keywords/services/KeywordResearchService";
import { mcpResponse } from "@/server/mcp/formatters";
import { buildProjectMeta } from "@/server/mcp/context";
import {
  looseObjectOutputSchema,
  optionalMetaOutputSchema,
} from "@/server/mcp/output-schemas";
import { withMcpProjectAuth } from "@/server/mcp/project-auth";
import { projectIdSchema } from "@/server/mcp/schemas";

// Upper bound for the page argument. 1000 pages at the largest limit (250)
// covers 250k rows — far beyond any real saved-keyword dataset — while keeping
// the OFFSET arithmetic cheap and blocking runaway page values.
const MAX_PAGE = 1000;

const inputSchema = {
  projectId: projectIdSchema,
  search: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Optional keyword text filter."),
  tags: z
    .array(z.string().min(1).max(64))
    .max(20)
    .optional()
    .describe("Optional tag-name filters. Multiple tags match ANY tag."),
  limit: z
    .union([z.literal(50), z.literal(100), z.literal(250)])
    .optional()
    .describe("Maximum rows to return per page. Defaults to 100."),
  page: z
    .number()
    .int()
    .positive()
    .max(MAX_PAGE)
    .default(1)
    .describe(
      `1-indexed results page over the stable createdAt+id sort. Defaults to 1. Keep limit fixed and walk page by page (response hasMore/nextPage/totalPages) to cover a whole dataset without overlap.`,
    ),
} as const;

export const listSavedKeywordsTool = {
  name: "list_saved_keywords",
  config: {
    title: "List saved keywords",
    description:
      "Lists keywords saved to a project (with cached metrics like search volume, difficulty, CPC, and tags if available). Uses no credits — reads from OpenSEO's database, no DataForSEO call. Use tag filters when the user asks for a saved segment; multiple tags match ANY tag. Paginate with page + a fixed limit; the response reports rowCount, hasMore, nextPage, totalPages, and whether totalCount is the filtered match count or the whole project's count.",
    inputSchema,
    outputSchema: {
      rows: z.array(looseObjectOutputSchema),
      totalCount: z.number(),
      tags: z.array(looseObjectOutputSchema),
      page: z.number(),
      limit: z.number(),
      rowCount: z.number(),
      totalPages: z.number(),
      hasMore: z.boolean(),
      nextPage: z.number().nullable(),
      matchedCountScope: z.enum(["filters", "project"]),
      ...optionalMetaOutputSchema,
    },
    annotations: {
      readOnlyHint: true,
      openWorldHint: false,
      destructiveHint: false,
    },
  },
  handler: withMcpProjectAuth(
    async (args: z.input<z.ZodObject<typeof inputSchema>>, context) => {
      // Default at the handler too: direct (non-SDK) callers may omit page.
      const page = args.page ?? 1;
      const limit = args.limit ?? 100;
      const { rows, totalCount, tags } =
        await KeywordResearchService.getSavedKeywords(
          {
            projectId: args.projectId,
            search: args.search,
            tagNames: args.tags,
            page,
            pageSize: limit,
            sort: "createdAt",
            order: "desc",
          },
          { organizationId: context.billing.organizationId },
        );
      // Deterministic pagination metadata: same args + service result → same
      // values. totalCount is the count matching the CURRENT filters (or the
      // whole project when unfiltered) — matchedCountScope says which.
      const totalPages = Math.ceil(totalCount / limit);
      const hasMore = page * limit < totalCount;
      const nextPage = hasMore && page < MAX_PAGE ? page + 1 : null;
      const filtered = args.search != null || (args.tags?.length ?? 0) > 0;
      const matchedCountScope = filtered ? "filters" : "project";
      const rowLines = rows.map((row) => {
        const tagText =
          row.tags.length > 0
            ? `  tags:${row.tags.map((tag) => tag.name).join(",")}`
            : "";
        return `- ${row.keyword}  vol:${row.searchVolume ?? "?"}  kd:${row.keywordDifficulty ?? "?"}  cpc:${row.cpc != null ? `$${row.cpc.toFixed(2)}` : "?"}${tagText}`;
      });
      const lines = [
        `Saved keywords (${rows.length} of ${totalCount}${filtered ? " matching filters" : ""}):`,
        ...rowLines,
      ];
      if (totalCount === 0) {
        lines.push(
          filtered
            ? "No keywords match the filters."
            : "No saved keywords yet.",
        );
      } else if (rows.length === 0) {
        lines.push(
          `Page ${page} has no results. The last page is ${totalPages}.`,
        );
      } else {
        lines.push(`Page ${page} of ${totalPages} (limit ${limit}).`);
        if (nextPage !== null) lines.push(`Continue with page=${nextPage}.`);
        else if (hasMore)
          lines.push("The page limit was reached. More matching rows exist.");
        else lines.push("This is the final page.");
      }
      if (filtered)
        lines.push("totalCount counts only rows matching the current filters.");
      return mcpResponse({
        text: lines.join("\n"),
        meta: buildProjectMeta(
          context,
          args.projectId,
          `/p/${args.projectId}/saved`,
        ),
        structuredContent: {
          rows,
          totalCount,
          tags,
          page,
          limit,
          rowCount: rows.length,
          totalPages,
          hasMore,
          nextPage,
          matchedCountScope,
        },
      });
    },
  ),
};
