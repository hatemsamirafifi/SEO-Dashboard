import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { BacklinksService } from "@/server/features/backlinks/services/BacklinksService";
import { requireProjectContext } from "@/serverFunctions/middleware";
import {
  backlinksOverviewInputSchema,
  backlinksRowsPageRequestSchema,
  referringDomainsPageRequestSchema,
  topPagesPageRequestSchema,
} from "@/types/schemas/backlinks";

// The web UI exposes spam score as a regular user filter, so the implicit
// DataForSEO spam-score cutoff stays off for all web requests.
const WEB_SPAM_OPTIONS = { hideSpam: false };

export const getBacklinksOverview = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(backlinksOverviewInputSchema)
  .handler(async ({ data, context }) => {
    const profile = await BacklinksService.profileOverview(
      {
        target: data.target,
        scope: data.scope,
      },
      context,
    );
    return profile.overview;
  });

export const getBacklinksRows = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(backlinksRowsPageRequestSchema)
  .handler(({ data, context }) =>
    BacklinksService.profileBacklinksPage(data, context, WEB_SPAM_OPTIONS),
  );

export const getBacklinksReferringDomains = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(referringDomainsPageRequestSchema)
  .handler(({ data, context }) =>
    BacklinksService.profileReferringDomainsPage(
      data,
      context,
      WEB_SPAM_OPTIONS,
    ),
  );

export const getBacklinksTopPages = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(topPagesPageRequestSchema)
  .handler(({ data, context }) =>
    BacklinksService.profileTopPagesPage(data, context),
  );

const mangoolsBacklinksCheckSchema = z.object({
  projectId: z.string().min(1),
  target: z.string().min(1),
  scope: z.enum(["domain", "url"]).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  filter: z.enum(["all", "dofollow", "nofollow", "new", "lost"]).optional(),
});

export const checkMangoolsBacklinksStatus = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(mangoolsBacklinksCheckSchema)
  .handler(async ({ data, context }) => {
    const { MangoolsLinkMinerService } =
      await import("@/server/features/backlinks/services/MangoolsLinkMinerService");
    return MangoolsLinkMinerService.checkStatus(
      {
        projectId: context.projectId,
        target: data.target,
        scope: data.scope,
        limit: data.limit,
        filter: data.filter,
      },
      context,
    );
  });

const fetchMangoolsBacklinksSchema = mangoolsBacklinksCheckSchema.extend({
  confirmedByUser: z.boolean().optional(),
  confirmationToken: z.string().min(1).max(128).optional(),
});

export const fetchMangoolsBacklinks = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(fetchMangoolsBacklinksSchema)
  .handler(async ({ data, context }) => {
    const { MangoolsLinkMinerService } =
      await import("@/server/features/backlinks/services/MangoolsLinkMinerService");
    return MangoolsLinkMinerService.fetchBacklinks(
      {
        projectId: context.projectId,
        target: data.target,
        scope: data.scope,
        limit: data.limit,
        filter: data.filter,
        confirmedByUser: data.confirmedByUser,
        confirmationToken: data.confirmationToken,
      },
      context,
    );
  });
