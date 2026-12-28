// Complete-dataset server-side aggregator tool (`process_complete_dataset`)
// for SAM-3. Automatically paginates ALL accessible saved-keyword or GSC
// rows without silently truncating at 50 or 150 rows.

import { tool } from "ai";
import { z } from "zod";
import { withPgClient } from "@/db";
import { GscService } from "@/server/features/gsc/services/GscService";
import {
  GSC_DATE_RANGES,
  type GSC_DIMENSIONS,
} from "@/server/features/gsc/searchAnalytics";
import { KeywordResearchService } from "@/server/features/keywords/services/KeywordResearchService";
import {
  aggregateGscDataset,
  collectCompleteDataset,
} from "./samDatasetPaginator";

export function buildProcessCompleteDatasetTool(input: {
  projectId: string;
  organizationId: string;
}) {
  return tool({
    description:
      "Automatically paginate and deterministically aggregate ALL accessible rows from `gsc_queries`, `gsc_pages`, or `saved_keywords` without silent truncation. Reports exact coveragePercent, retrievedRows, uniqueRows, duplicateRows, and omittedRows.",
    inputSchema: z.object({
      dataset: z.enum(["gsc_queries", "gsc_pages", "saved_keywords"]),
      dateRange: z.enum(GSC_DATE_RANGES).optional(),
      maxPages: z.number().int().min(1).max(40).optional(),
      startCursor: z.string().max(200).optional(),
    }),
    execute: (args) =>
      withPgClient(async () => {
        if (args.dataset === "saved_keywords") {
          const collected = await collectCompleteDataset<
            Awaited<
              ReturnType<typeof KeywordResearchService.getSavedKeywords>
            >["rows"][number]
          >({
            maxPages: args.maxPages ?? 30,
            startCursor: args.startCursor,
            rowKey: (row) => String(row.id),
            fetchPage: async (cursor) => {
              const page = cursor ? Number(cursor) : 1;
              const res = await KeywordResearchService.getSavedKeywords(
                {
                  projectId: input.projectId,
                  page,
                  pageSize: 100,
                  sort: "createdAt",
                  order: "desc",
                },
                { organizationId: input.organizationId },
              );
              const hasMore = page * 100 < res.totalCount;
              return {
                rows: res.rows,
                totalAvailableRows: res.totalCount,
                hasMore,
                nextCursor: hasMore ? String(page + 1) : null,
              };
            },
          });
          const intentCounts: Record<string, number> = {};
          let volumeMissing = 0;
          let volumeZero = 0;
          let kdMeasured = 0;
          for (const row of collected.rows) {
            if (row.searchVolume == null) volumeMissing += 1;
            else if (row.searchVolume === 0) volumeZero += 1;
            if (typeof row.keywordDifficulty === "number") kdMeasured += 1;
            if (typeof row.intent === "string" && row.intent.trim()) {
              intentCounts[row.intent] = (intentCounts[row.intent] ?? 0) + 1;
            }
          }
          return {
            ok: true,
            dataset: args.dataset,
            coverage: collected.coverage,
            hasMore: !collected.coverage.complete,
            nextCursor: collected.coverage.nextCursor,
            metricCounts: {
              volumeMissing,
              volumeZero,
              kdMeasured,
              intentCounts,
            },
            sampleRows: collected.rows.slice(0, 60).map((row) => ({
              id: row.id,
              keyword: row.keyword,
              searchVolume: row.searchVolume,
              keywordDifficulty: row.keywordDifficulty,
              intent: row.intent,
            })),
            provenance: "first_party_observation",
          };
        }

        const dimensions: Array<(typeof GSC_DIMENSIONS)[number]> =
          args.dataset === "gsc_pages" ? ["page"] : ["query"];
        try {
          const collected = await collectCompleteDataset<
            Awaited<
              ReturnType<typeof GscService.getPerformance>
            >["rows"][number]
          >({
            maxPages: args.maxPages ?? 20,
            startCursor: args.startCursor,
            rowKey: (row) => (row.keys ?? []).join("||"),
            fetchPage: async (cursor) => {
              const startRow = cursor ? Number(cursor) : 0;
              const result = await GscService.getPerformance({
                projectId: input.projectId,
                organizationId: input.organizationId,
                dimensions,
                dateRange: args.dateRange ?? "last_28_days",
                rowLimit: 1000,
                startRow,
              });
              const hasMore = result.rows.length >= 1000;
              return {
                rows: result.rows,
                hasMore,
                nextCursor: hasMore
                  ? String(startRow + result.rows.length)
                  : null,
              };
            },
          });
          const aggregated = aggregateGscDataset(
            collected.rows,
            collected.coverage,
          );
          return {
            ok: true,
            dataset: args.dataset,
            ...aggregated,
            hasMore: !collected.coverage.complete,
            nextCursor: collected.coverage.nextCursor,
            provenance: "first_party_observation",
          };
        } catch (error) {
          return {
            ok: false,
            dataset: args.dataset,
            error:
              error instanceof Error
                ? error.message
                : "Search Console dataset unavailable.",
          };
        }
      }),
  });
}
