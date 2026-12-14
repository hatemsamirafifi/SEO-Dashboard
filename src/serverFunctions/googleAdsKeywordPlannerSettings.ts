import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import {
  getGoogleAdsKeywordPlannerSettingsView,
  keywordPlannerSettingsSaveSchema,
  saveGoogleAdsKeywordPlannerSettings,
  type KeywordPlannerSettingsView,
} from "@/server/features/settings/services/GoogleAdsKeywordPlannerSettingsService";
import {
  verifyKeywordPlannerConnection,
  type KeywordPlannerVerificationResult,
} from "@/server/features/settings/services/GoogleAdsKeywordPlannerConnection";

/**
 * Server functions for the organization-scoped shared
 * `google_ads_keyword_planner` settings (never project-scoped). All three
 * follow the requireAuthenticatedContext middleware pattern of
 * src/serverFunctions/mangoolsSettings.ts; the view is strictly read-only,
 * and only `verifyGoogleAdsKeywordPlannerConnectionFn` can issue a single
 * read-only API call (explicit manual verification).
 */

const emptySchema = z.object({}).optional();

export const getGoogleAdsKeywordPlannerSettings = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(emptySchema)
  .handler(async ({ context }): Promise<KeywordPlannerSettingsView> => {
    return getGoogleAdsKeywordPlannerSettingsView({
      organizationId: context.organizationId,
      userId: context.userId,
    });
  });

export const saveGoogleAdsKeywordPlannerSettingsFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(keywordPlannerSettingsSaveSchema)
  .handler(async ({ context, data }): Promise<KeywordPlannerSettingsView> => {
    return saveGoogleAdsKeywordPlannerSettings({
      organizationId: context.organizationId,
      userId: context.userId,
      patch: data,
    });
  });

export const verifyGoogleAdsKeywordPlannerConnectionFn = createServerFn({
  method: "POST",
})
  .middleware(requireAuthenticatedContext)
  .validator(emptySchema)
  .handler(
    async ({ context, data }): Promise<KeywordPlannerVerificationResult> => {
      void data;
      return verifyKeywordPlannerConnection({
        organizationId: context.organizationId,
        userId: context.userId,
      });
    },
  );
