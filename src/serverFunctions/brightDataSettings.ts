import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import { ProjectRepository } from "@/server/features/projects/repositories/ProjectRepository";
import { AppError } from "@/server/lib/errors";
import {
  getBrightDataSettingsView,
  removeBrightDataSettings,
  saveBrightDataSettings,
  testBrightDataConnection,
  type BrightDataSettingsView,
} from "@/server/features/settings/services/BrightDataSettingsService";
import type { BrightDataConnectionTestResult } from "@/server/lib/brightdata/types";

export type { BrightDataConnectionTestResult, BrightDataSettingsView };

const baseSchema = z.object({
  projectId: z.string().min(1).optional(),
});

const patchSchema = z.object({
  apiKey: z.string().max(500).optional(),
  enabled: z.boolean().optional(),
  zone: z.string().trim().max(64).optional(),
  mode: z.enum(["on_demand", "cache_only"]).optional(),
  cacheTtlSeconds: z.number().int().min(3600).max(7_776_000).optional(),
  dailyRequestLimit: z.number().int().min(1).max(1000).optional(),
  monthlyRequestLimit: z.number().int().min(1).max(10_000).optional(),
  maxOutboundAttemptsPerDay: z.number().int().min(1).max(2000).optional(),
  maxBatchSize: z.number().int().min(1).max(100).optional(),
  verifiedFreeAllowance: z
    .number()
    .int()
    .min(0)
    .max(100_000)
    .nullable()
    .optional(),
  paidOveragePreventionVerified: z.boolean().optional(),
  billingReconciliationStatus: z
    .enum(["pending", "verified", "discrepancy", "unknown"])
    .optional(),
  lastValidatedAt: z.string().max(100).nullable().optional(),
  freeCreditEvidenceNote: z.string().max(500).nullable().optional(),
  totalMonthlyFreeAllowance: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .nullable()
    .optional(),
  previouslyConfirmedConsumption: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .nullable()
    .optional(),
  sharedExternalUsage: z.number().int().min(0).max(1_000_000).optional(),
  quotaResetPeriod: z
    .enum(["monthly_calendar", "billing_cycle", "unknown"])
    .optional(),
  quotaResetAt: z.string().max(100).nullable().optional(),
  paidOverageEvidenceStatus: z
    .enum(["unverified", "notify_only_risk", "hard_cap_verified"])
    .optional(),
  paidOverageEvidenceNote: z.string().max(1000).nullable().optional(),
  lastLiveCheckAt: z.string().max(100).nullable().optional(),
  lastLiveCheckZoneActive: z.boolean().optional(),
  lastLiveCheckBustAction: z.string().max(64).nullable().optional(),
  lastLiveCheckBalance: z.number().nullable().optional(),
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

export const getBrightDataSettingsFn = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema)
  .handler(async ({ context, data }): Promise<BrightDataSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return getBrightDataSettingsView({
      organizationId: context.organizationId,
      projectId: data.projectId,
    });
  });

export const saveBrightDataSettingsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema.extend({ patch: patchSchema }))
  .handler(async ({ context, data }): Promise<BrightDataSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return saveBrightDataSettings({
      organizationId: context.organizationId,
      projectId: data.projectId,
      patch: data.patch,
    });
  });

export const removeBrightDataSettingsFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(baseSchema)
  .handler(async ({ context, data }): Promise<BrightDataSettingsView> => {
    await assertProject(data.projectId, context.organizationId);
    return removeBrightDataSettings({
      organizationId: context.organizationId,
      projectId: data.projectId,
    });
  });

export const testBrightDataConnectionFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    baseSchema.extend({
      apiKey: z.string().max(500).optional(),
      zone: z.string().trim().max(64).optional(),
    }),
  )
  .handler(
    async ({ context, data }): Promise<BrightDataConnectionTestResult> => {
      await assertProject(data.projectId, context.organizationId);
      return testBrightDataConnection({
        organizationId: context.organizationId,
        projectId: data.projectId,
        apiKey: data.apiKey,
        zone: data.zone,
      });
    },
  );
