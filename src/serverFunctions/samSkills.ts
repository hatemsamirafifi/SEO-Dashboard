import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import { saveSamSkillInputSchema } from "@/shared/samSkills";
import {
  deleteSamSkill,
  duplicateSamSkill,
  exportSamSkillToMarkdown,
  getSamSkillBySlug,
  importSamSkillFromMarkdown,
  listSamSkills,
  saveSamSkill,
  toggleSamSkill,
} from "@/server/features/sam/skills/samSkillRepository";
import { validateSamSkillSecurity } from "@/server/features/sam/skills/samSkillParser";
import { resolveSamKvEnv } from "@/server/features/sam/samKvBinding";

export const listSamSkillsFn = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .handler(async ({ context }) =>
    listSamSkills(context.organizationId, await resolveSamKvEnv()),
  );

export const getSamSkillFn = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .validator(z.object({ slug: z.string().min(1).max(80) }))
  .handler(async ({ data, context }) =>
    getSamSkillBySlug(
      context.organizationId,
      data.slug,
      await resolveSamKvEnv(),
    ),
  );

export const saveSamSkillFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(saveSamSkillInputSchema)
  .handler(async ({ data, context }) =>
    saveSamSkill({
      organizationId: context.organizationId,
      skill: data,
      env: await resolveSamKvEnv(),
    }),
  );

export const deleteSamSkillFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(z.object({ slug: z.string().min(1).max(80) }))
  .handler(async ({ data, context }) =>
    deleteSamSkill({
      organizationId: context.organizationId,
      slug: data.slug,
      env: await resolveSamKvEnv(),
    }),
  );

export const toggleSamSkillFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    z.object({ slug: z.string().min(1).max(80), enabled: z.boolean() }),
  )
  .handler(async ({ data, context }) =>
    toggleSamSkill({
      organizationId: context.organizationId,
      slug: data.slug,
      enabled: data.enabled,
      env: await resolveSamKvEnv(),
    }),
  );

export const duplicateSamSkillFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    z.object({
      sourceSlug: z.string().min(1).max(80),
      newSlug: z
        .string()
        .min(2)
        .max(80)
        .regex(/^[a-z0-9][a-z0-9-]*$/),
      newName: z.string().min(1).max(120),
    }),
  )
  .handler(async ({ data, context }) =>
    duplicateSamSkill({
      organizationId: context.organizationId,
      ...data,
      env: await resolveSamKvEnv(),
    }),
  );

export const importSamSkillFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(z.object({ markdown: z.string().min(1).max(80_000) }))
  .handler(async ({ data, context }) =>
    importSamSkillFromMarkdown({
      organizationId: context.organizationId,
      markdown: data.markdown,
      env: await resolveSamKvEnv(),
    }),
  );

export const exportSamSkillFn = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .validator(z.object({ slug: z.string().min(1).max(80) }))
  .handler(async ({ data, context }) =>
    exportSamSkillToMarkdown({
      organizationId: context.organizationId,
      slug: data.slug,
      env: await resolveSamKvEnv(),
    }),
  );

export const validateSamSkillFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(
    z.object({
      description: z.string().max(600),
      instructions: z.string().max(40_000),
      allowedTools: z.array(z.string().max(100)).max(80),
    }),
  )
  .handler(({ data }) => Promise.resolve(validateSamSkillSecurity(data)));
