import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireProjectContext } from "@/serverFunctions/middleware";
import {
  domainOverviewSchema,
  domainKeywordSuggestionsSchema,
  domainKeywordsPageRequestSchema,
  domainPagesPageRequestSchema,
} from "@/types/schemas/domain";
import { DomainService } from "@/server/features/domain/services/DomainService";
import { resolveLabsMarket } from "@/shared/keyword-locations";

function shouldUseDomainE2eFixtures() {
  return import.meta.env.VITE_E2E_DOMAIN_FIXTURES === "1";
}

async function getDomainE2eFixtures() {
  return import("../../e2e/fixtures/domain-overview-fixtures");
}

export const getDomainOverview = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(domainOverviewSchema)
  .handler(async ({ data, context }) => {
    const input = {
      ...data,
      ...resolveLabsMarket(data, context.project),
      projectId: context.projectId,
    };
    if (shouldUseDomainE2eFixtures()) {
      const fixtures = await getDomainE2eFixtures();
      return fixtures.getFixtureOverview(input.domain);
    }

    return DomainService.getOverview(input, context);
  });

export const getDomainKeywordSuggestions = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(domainKeywordSuggestionsSchema)
  .handler(async ({ data, context }) =>
    DomainService.getSuggestedKeywords(
      {
        ...data,
        ...resolveLabsMarket(data, context.project),
        organizationId: context.organizationId,
        projectId: context.projectId,
      },
      context,
    ),
  );

export const getDomainKeywordsPage = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(domainKeywordsPageRequestSchema)
  .handler(async ({ data, context }) => {
    const input = {
      ...data,
      ...resolveLabsMarket(data, context.project),
      projectId: context.projectId,
    };
    if (shouldUseDomainE2eFixtures()) {
      const fixtures = await getDomainE2eFixtures();
      return fixtures.getFixtureKeywordsPage(input);
    }

    return DomainService.getKeywordsPage(input, context);
  });

export const getDomainPagesPage = createServerFn({ method: "POST" })
  .middleware(requireProjectContext)
  .validator(domainPagesPageRequestSchema)
  .handler(async ({ data, context }) => {
    const input = {
      ...data,
      ...resolveLabsMarket(data, context.project),
      projectId: context.projectId,
    };
    if (shouldUseDomainE2eFixtures()) {
      const fixtures = await getDomainE2eFixtures();
      return fixtures.getFixturePagesPage(input);
    }

    return DomainService.getPagesPage(input, context);
  });

export const checkMangoolsSiteProfilerStatus = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(domainOverviewSchema)
  .handler(async ({ data, context }) => {
    const { MangoolsSiteProfilerService } =
      await import("@/server/features/domain/services/MangoolsSiteProfilerService");
    return MangoolsSiteProfilerService.checkStatus(
      {
        projectId: context.projectId,
        domain: data.domain,
      },
      context,
    );
  });

export const fetchMangoolsSiteProfilerOverview = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(
    domainOverviewSchema.extend({
      confirmedByUser: z.boolean().optional(),
      confirmationToken: z.string().min(1).max(128).optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { MangoolsSiteProfilerService } =
      await import("@/server/features/domain/services/MangoolsSiteProfilerService");
    return MangoolsSiteProfilerService.fetchDomainOverview(
      {
        projectId: context.projectId,
        domain: data.domain,
        confirmedByUser: data.confirmedByUser,
        confirmationToken: data.confirmationToken,
      },
      context,
    );
  });

export const fetchMangoolsSiteProfilerSupplements = createServerFn({
  method: "POST",
})
  .middleware(requireProjectContext)
  .validator(
    domainOverviewSchema.extend({
      supplements: z
        .array(
          z.enum([
            "top-content",
            "competitors",
            "backlink-profile",
            "audience",
          ]),
        )
        .max(4)
        .optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const { MangoolsSiteProfilerService } =
      await import("@/server/features/domain/services/MangoolsSiteProfilerService");
    return MangoolsSiteProfilerService.fetchSupplements(
      {
        projectId: context.projectId,
        domain: data.domain,
        supplements: data.supplements,
      },
      context,
    );
  });
