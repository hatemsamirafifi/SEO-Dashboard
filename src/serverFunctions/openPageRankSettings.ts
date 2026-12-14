import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import { AppError } from "@/server/lib/errors";
import {
  getOpenPageRankSettingsView,
  openPageRankSettingsPatchSchema,
  removeOpenPageRankSettings,
  saveOpenPageRankSettings,
  testOpenPageRankConnection,
  type OpenPageRankConnectionTestResult,
  type OpenPageRankSettingsView,
} from "@/server/features/settings/services/OpenPageRankSettingsService";

export type { OpenPageRankConnectionTestResult, OpenPageRankSettingsView };

const baseSchema = z.object({
  projectId: z.string().min(1).optional(),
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

export const getOpenPageRankSettingsFn = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema)
  .handler(async ({ context, data }): Promise<OpenPageRankSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return getOpenPageRankSettingsView({
      organizationId: context.organizationId,
      projectId: data.projectId,
    });
  });

export const saveOpenPageRankSettingsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    baseSchema.extend({
      patch: openPageRankSettingsPatchSchema,
    }),
  )
  .handler(async ({ context, data }): Promise<OpenPageRankSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return saveOpenPageRankSettings({
      organizationId: context.organizationId,
      projectId: data.projectId,
      patch: data.patch,
    });
  });

export const removeOpenPageRankSettingsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema)
  .handler(async ({ context, data }): Promise<OpenPageRankSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return removeOpenPageRankSettings({
      organizationId: context.organizationId,
      projectId: data.projectId,
    });
  });

export const testOpenPageRankConnectionFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema.extend({ apiKey: z.string().max(300).optional() }))
  .handler(
    async ({ context, data }): Promise<OpenPageRankConnectionTestResult> => {
      await assertProject(data.projectId, context.organizationId);
      return testOpenPageRankConnection({
        organizationId: context.organizationId,
        projectId: data.projectId,
        apiKey: data.apiKey,
      });
    },
  );
