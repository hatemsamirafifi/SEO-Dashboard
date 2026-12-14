import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import { AppError } from "@/server/lib/errors";
import {
  getMangoolsSettingsView,
  removeMangoolsSettings,
  saveMangoolsSettings,
  testMangoolsConnection,
  type MangoolsConnectionTestResult,
  type MangoolsSettingsView,
} from "@/server/features/settings/services/MangoolsSettingsService";

export type { MangoolsConnectionTestResult, MangoolsSettingsView };

const baseSchema = z.object({
  projectId: z.string().min(1).optional(),
});

const featureFlagsSchema = z.object({
  masterEnabled: z.boolean().optional(),
  kdCalculation: z.boolean().optional(),
  serpCompetitors: z.boolean().optional(),
  linkMinerBacklinks: z.boolean().optional(),
  siteProfilerDomainOverview: z.boolean().optional(),
  competitorKeywords: z.boolean().optional(),
  keywordGap: z.boolean().optional(),
});

const creditSettingsSchema = z.object({
  dailySpendLimit: z.number().int().min(1).max(10000).optional(),
  monthlySpendLimit: z.number().int().min(1).max(100000).optional(),
  serpDailyLimit: z.number().int().min(1).max(5000).optional(),
  serpMonthlyLimit: z.number().int().min(1).max(50000).optional(),
  keywordDailyLimit: z.number().int().min(1).max(5000).optional(),
  keywordMonthlyLimit: z.number().int().min(1).max(50000).optional(),
  siteDailyLimit: z.number().int().min(1).max(5000).optional(),
  siteMonthlyLimit: z.number().int().min(1).max(50000).optional(),
  backlinkRowsDailyLimit: z.number().int().min(10).max(50000).optional(),
  backlinkRowsMonthlyLimit: z.number().int().min(10).max(500000).optional(),
  maxBacklinkRowsPerRequest: z.number().int().min(10).max(500).optional(),
  maxCompetitorsKeywordGap: z.number().int().min(1).max(5).optional(),
  cacheTtlSeconds: z.number().int().min(86400).max(2592000).optional(),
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

export const getMangoolsSettings = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema)
  .handler(async ({ context, data }): Promise<MangoolsSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return getMangoolsSettingsView({
      organizationId: context.organizationId,
      projectId: data.projectId,
    });
  });

export const saveMangoolsSettingsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    baseSchema.extend({
      patch: z.object({
        apiKey: z.string().max(500).optional(),
        enabled: z.boolean().optional(),
        circuitBreakerEnabled: z.boolean().optional(),
        maxRetries: z.literal(0).optional(),
        priority: z.number().int().min(1).max(5).optional(),
        featureFlags: featureFlagsSchema.optional(),
        creditSettings: creditSettingsSchema.optional(),
      }),
    }),
  )
  .handler(async ({ context, data }): Promise<MangoolsSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return saveMangoolsSettings({
      organizationId: context.organizationId,
      projectId: data.projectId,
      patch: data.patch,
    });
  });

export const removeMangoolsSettingsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema)
  .handler(async ({ context, data }): Promise<MangoolsSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return removeMangoolsSettings({
      organizationId: context.organizationId,
      projectId: data.projectId,
    });
  });

export const testMangoolsConnectionFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema.extend({ apiKey: z.string().max(500).optional() }))
  .handler(async ({ context, data }): Promise<MangoolsConnectionTestResult> => {
    await assertProject(data.projectId, context.organizationId);
    return testMangoolsConnection({
      organizationId: context.organizationId,
      projectId: data.projectId,
      apiKey: data.apiKey,
    });
  });
