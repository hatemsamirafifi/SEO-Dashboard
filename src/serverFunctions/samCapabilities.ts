import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireAuthenticatedContext } from "@/serverFunctions/middleware";
import { saveExternalMcpServerInputSchema } from "@/shared/samExternalMcp";
import {
  deleteExternalMcpServerConfig,
  listExternalMcpServerConfigs,
  listExternalMcpServersPublic,
  saveExternalMcpServerConfig,
} from "@/server/features/sam/mcp/samExternalMcpStore";
import { discoverAndAdaptExternalMcpTools } from "@/server/features/sam/mcp/samExternalMcpClient";
import { resolveSamKvEnv } from "@/server/features/sam/samKvBinding";

export const listExternalMcpServersFn = createServerFn({ method: "GET" })
  .middleware(requireAuthenticatedContext)
  .handler(async ({ context }) => {
    const env = await resolveSamKvEnv();
    return listExternalMcpServersPublic(context.organizationId, env);
  });

export const saveExternalMcpServerFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(saveExternalMcpServerInputSchema)
  .handler(async ({ data, context }) => {
    const env = await resolveSamKvEnv();
    return saveExternalMcpServerConfig({
      organizationId: context.organizationId,
      server: data,
      env,
    });
  });

export const deleteExternalMcpServerFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(z.object({ serverId: z.string().min(1).max(100) }))
  .handler(async ({ data, context }) => {
    const env = await resolveSamKvEnv();
    const deleted = await deleteExternalMcpServerConfig({
      organizationId: context.organizationId,
      serverId: data.serverId,
      env,
    });
    return { deleted };
  });

export const testExternalMcpServerFn = createServerFn({ method: "POST" })
  .middleware(requireAuthenticatedContext)
  .validator(z.object({ serverId: z.string().min(1).max(100) }))
  .handler(async ({ data, context }) => {
    const env = await resolveSamKvEnv();
    const configs = await listExternalMcpServerConfigs(
      context.organizationId,
      env,
    );
    const target = configs.find((item) => item.id === data.serverId);
    if (!target) {
      return { ok: false, toolCount: 0, tools: [], error: "Server not found." };
    }
    const discovered = await discoverAndAdaptExternalMcpTools({
      organizationId: context.organizationId,
      configs: [{ ...target, enabled: true }],
    });
    if (discovered.unavailable.length > 0) {
      return {
        ok: false,
        toolCount: 0,
        tools: [],
        error: discovered.unavailable[0].reason,
      };
    }
    return {
      ok: true,
      toolCount: discovered.descriptors.length,
      tools: discovered.descriptors.map((cap) => ({
        name: cap.name,
        sideEffect: cap.sideEffect,
        requiresApproval: cap.requiresApproval,
        costClass: cap.costClass,
      })),
    };
  });
