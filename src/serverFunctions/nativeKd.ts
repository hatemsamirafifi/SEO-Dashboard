import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import { NativeKdEvidenceRepository } from "@/server/features/keywords/repositories/NativeKdEvidenceRepository";
import {
  calculateNativeKdBatch,
  estimateNativeKdQuota,
  nativeKdRequestItemSchema,
} from "@/server/features/keywords/services/native-kd-calculation";
import { AppError } from "@/server/lib/errors";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";

const scopeBaseSchema = z.object({
  projectId: z.string().min(1),
  locationCode: z.union([z.literal(2818), z.literal(2682)]),
  languageCode: z.enum(["ar", "en"]),
  items: z.array(nativeKdRequestItemSchema).min(1).max(50),
  forceRefresh: z.boolean().optional(),
});

async function assertProject(projectId: string, organizationId: string) {
  const project = await ProjectRepository.getProjectForOrganization(
    projectId,
    organizationId,
  );
  if (!project) {
    throw new AppError("FORBIDDEN", "Project not found in this organization.");
  }
}

export const previewNativeKdQuotaFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(scopeBaseSchema)
  .handler(async ({ context, data }) => {
    await assertProject(data.projectId, context.organizationId);
    return estimateNativeKdQuota({
      organizationId: context.organizationId,
      projectId: data.projectId,
      locationCode: data.locationCode,
      languageCode: data.languageCode,
      items: data.items,
      forceRefresh: data.forceRefresh ?? false,
    });
  });

export const calculateNativeKdFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    scopeBaseSchema.extend({
      confirmQuotaSpend: z.boolean(),
    }),
  )
  .handler(async ({ context, data }) => {
    await assertProject(data.projectId, context.organizationId);
    return calculateNativeKdBatch({
      organizationId: context.organizationId,
      projectId: data.projectId,
      locationCode: data.locationCode,
      languageCode: data.languageCode,
      items: data.items,
      forceRefresh: data.forceRefresh ?? false,
      confirmQuotaSpend: data.confirmQuotaSpend,
    });
  });

export const getRetainedNativeKdFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(z.object({ projectId: z.string().min(1) }))
  .handler(async ({ context, data }) => {
    await assertProject(data.projectId, context.organizationId);
    return NativeKdEvidenceRepository.listProjectRecords({
      organizationId: context.organizationId,
      projectId: data.projectId,
    });
  });

export const purgeNativeKdFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    z.object({
      projectId: z.string().min(1),
      keyword: z.string().optional(),
      locationCode: z.union([z.literal(2818), z.literal(2682)]).optional(),
      languageCode: z.enum(["ar", "en"]).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    await assertProject(data.projectId, context.organizationId);
    if (data.keyword && data.locationCode && data.languageCode) {
      await NativeKdEvidenceRepository.purgeRecord({
        organizationId: context.organizationId,
        projectId: data.projectId,
        locationCode: data.locationCode,
        languageCode: data.languageCode,
        keyword: data.keyword,
      });
      return { purgedCount: 1 };
    }
    const count = await NativeKdEvidenceRepository.purgeProjectRecords({
      organizationId: context.organizationId,
      projectId: data.projectId,
    });
    return { purgedCount: count };
  });
