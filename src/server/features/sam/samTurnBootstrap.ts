// SAM-3 per-turn bootstrap helper extracted from SamChatAgent.beforeTurn:
// loads custom skills (progressive disclosure + tool intersection), discovers
// authorized external MCP tools (with SSRF, credential isolation, untrusted
// output wrapping), and initializes or resumes the durable task checkpoint.

import type { ToolSet } from "ai";
import type {
  SamExecutionSettings,
  SamSegmentPolicy,
} from "@/shared/samExecutionProfile";
import type { SamTaskCheckpoint } from "@/shared/samTaskState";
import { listSamSkills } from "./skills/samSkillRepository";
import {
  buildActiveSkillExecutionContext,
  buildSkillCatalogPrompt,
  matchRelevantSkills,
} from "./skills/samSkillOrchestrator";
import { listExternalMcpServerConfigs } from "./mcp/samExternalMcpStore";
import { discoverAndAdaptExternalMcpTools } from "./mcp/samExternalMcpClient";
import type { createSamProgressGuard } from "./samProgressGuard";
import type { createSamTaskStore } from "./samTaskLifecycle";
import type { SamKvNamespace } from "./samKvBinding";

export type Sam3TurnBootstrapResult =
  | { cancelled: true }
  | {
      cancelled: false;
      activeTask: SamTaskCheckpoint;
      skillCatalogPrompt: string;
      activeSkillPrompt: string;
      allowedSkillTools: string[] | undefined;
      externalTools: ToolSet;
      progressGuardReset: boolean;
    };

export async function prepareSam3TurnBootstrap(input: {
  organizationId: string;
  projectId: string | null;
  sessionId: string;
  turnId: string;
  userPrompt: string;
  continuation: boolean;
  settings: SamExecutionSettings;
  baseToolNames: string[];
  taskStore: ReturnType<typeof createSamTaskStore>;
  segmentPolicy: SamSegmentPolicy;
  progressGuard?: ReturnType<typeof createSamProgressGuard>;
  kvEnv?: { KV?: SamKvNamespace };
}): Promise<Sam3TurnBootstrapResult> {
  let externalTools: ToolSet = {};
  if (input.settings.allowExternalMcp) {
    try {
      const configs = await listExternalMcpServerConfigs(
        input.organizationId,
        input.kvEnv,
      );
      if (configs.length > 0) {
        const discovered = await discoverAndAdaptExternalMcpTools({
          organizationId: input.organizationId,
          configs,
        });
        externalTools = discovered.tools;
      }
    } catch {
      externalTools = {};
    }
  }

  const allAuthorizedNames = [
    ...input.baseToolNames,
    ...Object.keys(externalTools),
  ];

  let skillCatalogPrompt = "";
  let activeSkillPrompt = "";
  let activeSkillRefs: Array<{ slug: string; version: string }> = [];
  let allowedSkillTools: string[] | undefined;

  if (input.settings.allowSkills) {
    const installedSkills = await listSamSkills(
      input.organizationId,
      input.kvEnv,
    );
    skillCatalogPrompt = buildSkillCatalogPrompt(installedSkills);
    const matched = matchRelevantSkills({
      request: input.userPrompt,
      skills: installedSkills,
      explicitSlugs: input.settings.activeSkillSlugs,
      autoActivate: input.settings.autoActivateSkills,
    });
    const skillCtx = buildActiveSkillExecutionContext({
      activeSkills: matched,
      authorizedToolNames: allAuthorizedNames,
    });
    activeSkillPrompt = skillCtx.promptSection;
    allowedSkillTools = skillCtx.allowedToolsIntersection;
    activeSkillRefs = skillCtx.activeSkillRefs;
  }

  const resolvedProjectId =
    input.settings.researchMode === "external_website" ? null : input.projectId;

  if (input.continuation) {
    const existingTask = await input.taskStore.loadActiveTask();
    if (existingTask && existingTask.cancelledAt !== null) {
      return { cancelled: true };
    }
    const activeTask = existingTask
      ? await input.taskStore.transitionState(existingTask, "resuming", {
          stageKey: "resuming_checkpoint",
          pauseReason: null,
        })
      : await input.taskStore.createTask({
          generationId: input.turnId,
          sessionId: input.sessionId,
          organizationId: input.organizationId,
          projectId: resolvedProjectId,
          researchMode: input.settings.researchMode,
          targetWebsite: input.settings.targetWebsite ?? null,
          executionProfile: input.settings.profile,
          userObjective: input.userPrompt,
          activeSkills: activeSkillRefs,
        });
    return {
      cancelled: false,
      activeTask,
      skillCatalogPrompt,
      activeSkillPrompt,
      allowedSkillTools,
      externalTools,
      progressGuardReset: false,
    };
  }

  const activeTask = await input.taskStore.createTask({
    generationId: input.turnId,
    sessionId: input.sessionId,
    organizationId: input.organizationId,
    projectId: resolvedProjectId,
    researchMode: input.settings.researchMode,
    targetWebsite: input.settings.targetWebsite ?? null,
    executionProfile: input.settings.profile,
    userObjective: input.userPrompt,
    activeSkills: activeSkillRefs,
  });

  return {
    cancelled: false,
    activeTask,
    skillCatalogPrompt,
    activeSkillPrompt,
    allowedSkillTools,
    externalTools,
    progressGuardReset: true,
  };
}
