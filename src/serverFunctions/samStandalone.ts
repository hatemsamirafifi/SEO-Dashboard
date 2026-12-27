import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import { AppError } from "@/server/lib/errors";
import {
  createStandaloneSamSession,
  listStandaloneSamSessions,
  type StandaloneSamSession,
} from "@/server/features/sam/samStandaloneSessionStore";

const createStandaloneSessionSchema = z.object({
  targetWebsite: z.string().trim().max(2048).nullable().optional(),
  title: z.string().trim().max(200).nullable().optional(),
});

// Creates a project-independent standalone web research session. No `projects`
// row is created; the session is stored per organization in KV.
export const createStandaloneSamSessionFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(createStandaloneSessionSchema)
  .handler(async ({ data, context }): Promise<StandaloneSamSession> => {
    try {
      return await createStandaloneSamSession({
        organizationId: context.organizationId,
        userId: context.userId,
        targetWebsite: data.targetWebsite ?? null,
        title: data.title ?? null,
      });
    } catch {
      throw new AppError(
        "INTERNAL_ERROR",
        "Failed to create standalone research session",
      );
    }
  });

// Lists the caller's own standalone research sessions in their organization.
export const listStandaloneSamSessionsFn = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .handler(async ({ context }): Promise<StandaloneSamSession[]> => {
    try {
      return await listStandaloneSamSessions({
        organizationId: context.organizationId,
        userId: context.userId,
      });
    } catch {
      throw new AppError(
        "INTERNAL_ERROR",
        "Failed to load standalone research sessions",
      );
    }
  });
