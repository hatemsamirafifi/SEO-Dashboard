import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import {
  getKeywordDifficultySettingsView,
  nativeKdGovernancePatchSchema,
  saveKeywordDifficultySettings,
  type KeywordDifficultySettingsView,
} from "@/server/features/settings/services/KeywordDifficultySettingsService";
import { AppError } from "@/server/lib/errors";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";

export type { KeywordDifficultySettingsView };

const baseSchema = z.object({
  projectId: z.string().min(1).optional(),
});

const patchSchema = z.object({
  preferredKdSource: z
    .enum(["direct_provider", "cache_only_competition"])
    .optional(),
  retentionTier: z.enum(["24h", "7d", "30d"]).optional(),
  monthlyCreditBudget: z.number().int().min(0).max(100_000).optional(),
  maxUrlsPerOperation: z.number().int().min(1).max(100).optional(),
  maxKeywordsPerOperation: z.number().int().min(1).max(500).optional(),
  nativeKd: nativeKdGovernancePatchSchema.optional(),
});

async function assertProject(
  projectId: string | undefined,
  organizationId: string,
) {
  if (!projectId) return;
  const project = await ProjectRepository.getProjectForOrganization(
    projectId,
    organizationId,
  );
  if (!project) {
    throw new AppError("FORBIDDEN", "Project not found in this organization.");
  }
}

export const getKeywordDifficultySettingsFn = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema)
  .handler(
    async ({ context, data }): Promise<KeywordDifficultySettingsView> => {
      await assertProject(data.projectId, context.organizationId);
      return getKeywordDifficultySettingsView({
        organizationId: context.organizationId,
        projectId: data.projectId,
      });
    },
  );

export const saveKeywordDifficultySettingsFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema.extend({ patch: patchSchema }))
  .handler(
    async ({ context, data }): Promise<KeywordDifficultySettingsView> => {
      await assertProject(data.projectId, context.organizationId);
      return saveKeywordDifficultySettings({
        organizationId: context.organizationId,
        projectId: data.projectId,
        patch: data.patch,
      });
    },
  );
