import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import {
  getExperimentalCompetitionPreview,
  type ExperimentalCompetitionPreviewResult,
} from "@/server/features/keywords/services/experimental-competition-preview";
import { AppError } from "@/server/lib/errors";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";

export type { ExperimentalCompetitionPreviewResult };

const previewSchema = z.object({
  projectId: z.string().min(1),
  operatorAccessConfirmed: z.boolean(),
  keyword: z.string().max(240).nullable().optional(),
  locationCode: z.number().int().nullable().optional(),
  languageCode: z.string().max(16).nullable().optional(),
});

export const getExperimentalCompetitionPreviewFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(previewSchema)
  .handler(
    async ({
      context,
      data,
    }): Promise<ExperimentalCompetitionPreviewResult> => {
      const project = await ProjectRepository.getProjectForOrganization(
        data.projectId,
        context.organizationId,
      );
      if (!project) {
        throw new AppError(
          "FORBIDDEN",
          "Project not found in this organization.",
        );
      }

      return getExperimentalCompetitionPreview({
        operatorAccessConfirmed: data.operatorAccessConfirmed,
        organizationId: context.organizationId,
        projectId: data.projectId,
        keyword: data.keyword ?? null,
        locationCode: data.locationCode ?? null,
        languageCode: data.languageCode ?? null,
      });
    },
  );
