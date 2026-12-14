import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireProjectContext } from "@/serverFunctions/middleware";
import {
  enrichWithOpenPageRank,
  previewOpenPageRankBatchCost,
  type OpenPageRankBulkEnrichmentResult,
  type OpenPageRankCostPreview,
} from "@/server/features/openpagerank/OpenPageRankService";

export type { OpenPageRankBulkEnrichmentResult, OpenPageRankCostPreview };

const targetsSchema = z.object({
  projectId: z.string().min(1),
  targets: z.array(z.string().min(1)).max(100),
});

function shouldUseE2eFixtures(): boolean {
  return (
    import.meta.env.VITE_E2E_KEYWORD_FIXTURES === "1" ||
    import.meta.env.VITE_E2E_DOMAIN_FIXTURES === "1"
  );
}

export const previewOpenPageRankCostFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(targetsSchema)
  .handler(async ({ context, data }): Promise<OpenPageRankCostPreview> => {
    return previewOpenPageRankBatchCost({
      organizationId: context.organizationId,
      projectId: context.projectId,
      targets: data.targets,
    });
  });

export const enrichSerpOpenPageRankFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(targetsSchema)
  .handler(
    async ({ context, data }): Promise<OpenPageRankBulkEnrichmentResult> => {
      if (shouldUseE2eFixtures()) {
        const { getOpenPageRankE2eFixture } =
          await import("../../e2e/fixtures/openpagerank-fixtures");
        return getOpenPageRankE2eFixture(data.targets, false);
      }
      return enrichWithOpenPageRank({
        organizationId: context.organizationId,
        projectId: context.projectId,
        targets: data.targets,
        includeHistory: false,
      });
    },
  );

export const fetchDomainOpenPageRankFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(
    targetsSchema.extend({
      includeHistory: z.boolean().default(true),
    }),
  )
  .handler(
    async ({ context, data }): Promise<OpenPageRankBulkEnrichmentResult> => {
      if (shouldUseE2eFixtures()) {
        const { getOpenPageRankE2eFixture } =
          await import("../../e2e/fixtures/openpagerank-fixtures");
        return getOpenPageRankE2eFixture(data.targets, data.includeHistory);
      }
      return enrichWithOpenPageRank({
        organizationId: context.organizationId,
        projectId: context.projectId,
        targets: data.targets,
        includeHistory: data.includeHistory,
      });
    },
  );
