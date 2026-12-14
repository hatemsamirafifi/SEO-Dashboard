import { createServerFn } from "@tanstack/react-start";
import { requireProjectContext } from "@/serverFunctions/middleware";
import { resolveMarket } from "@/shared/keyword-locations";
import {
  cachedKgrHydrationSchema,
  executeKgrEnrichmentSchema,
  previewKgrEnrichmentSchema,
} from "@/types/schemas/keywords";
import {
  executeKgrEnrichment,
  hydrateCachedKgrForRows,
  previewKgrEnrichment,
  type ExecuteKgrEnrichmentResult,
  type KgrEnrichmentPreview,
} from "@/server/features/keywords/services/research/kgr";
import type { KeywordKgrData } from "@/shared/kgr";

export const getCachedKgrHydrationFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(cachedKgrHydrationSchema)
  .handler(
    async ({
      context,
      data,
    }): Promise<Array<{ keyword: string; kgr: KeywordKgrData }>> => {
      const { locationCode, languageCode } = resolveMarket(
        data,
        context.project,
      );
      const map = await hydrateCachedKgrForRows({
        projectId: context.projectId,
        organizationId: context.organizationId,
        rows: data.items,
        locationCode,
        languageCode,
      });
      return Array.from(map.entries()).map(([keyword, kgr]) => ({
        keyword,
        kgr,
      }));
    },
  );

export const previewKgrEnrichmentFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(previewKgrEnrichmentSchema)
  .handler(async ({ context, data }): Promise<KgrEnrichmentPreview> => {
    const { locationCode, languageCode } = resolveMarket(data, context.project);
    return previewKgrEnrichment(
      {
        projectId: context.projectId,
        items: data.items,
        locationCode,
        languageCode,
        forceRefresh: data.forceRefresh,
      },
      { organizationId: context.organizationId },
    );
  });

export const executeKgrEnrichmentFn = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(executeKgrEnrichmentSchema)
  .handler(async ({ context, data }): Promise<ExecuteKgrEnrichmentResult> => {
    const { locationCode, languageCode } = resolveMarket(data, context.project);
    return executeKgrEnrichment(
      {
        projectId: context.projectId,
        items: data.items,
        locationCode,
        languageCode,
        forceRefresh: data.forceRefresh,
        confirmedByUser: data.confirmedByUser,
        confirmationToken: data.confirmationToken,
      },
      { organizationId: context.organizationId },
    );
  });
