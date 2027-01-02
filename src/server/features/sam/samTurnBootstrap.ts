// SAM-3 per-turn bootstrap helper extracted from SamChatAgent.beforeTurn:
// loads custom skills (progressive disclosure + tool intersection), resolves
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
import type { SamCapabilityDescriptor } from "./capabilities/samCapabilityRegistry";
import {
  buildAuthorizedExternalMcpToolset,
  type SamExternalMcpExecutionService,
} from "./mcp/SamExternalMcpExecutionService";
import { buildWordPressProposalToolset } from "./wordpress/samWordPressProposalTools";
import { withExternalMcpAbort } from "./mcp/samExternalMcpEgress";
import { selectRequestedSamExternalCapabilities } from "./samToolSelection";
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
      externalDescriptors: SamCapabilityDescriptor[];
      externalMcpUnavailable: boolean;
      progressGuardReset: boolean;
    };

export function registerSamTurnTools(input: {
  tools: ToolSet;
  externalTools: ToolSet;
  isSamMcpBackedTool: (tool: ToolSet[string]) => boolean;
  wrapWithLifecycle: (
    tools: ToolSet,
    externalMcpToolNames: ReadonlySet<string>,
  ) => void;
}) {
  const { tools, externalTools } = input;
  const mcpToolNames = new Set(
    Object.keys(tools).filter((name) => input.isSamMcpBackedTool(tools[name])),
  );
  const externalMcpToolNames = new Set(
    Object.keys(externalTools).filter((name) => !Object.hasOwn(tools, name)),
  );
  for (const name of externalMcpToolNames) tools[name] = externalTools[name];
  input.wrapWithLifecycle(tools, externalMcpToolNames);
  return { mcpToolNames, externalMcpToolNames };
}

export async function prepareSam3TurnBootstrap(input: {
  organizationId: string;
  projectId: string | null;
  actorUserId?: string;
  externalMcpService?: SamExternalMcpExecutionService;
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
  const installedSkills = input.settings.allowSkills
    ? await listSamSkills(input.organizationId, input.kvEnv)
    : [];
  const matched = matchRelevantSkills({
    request: input.userPrompt,
    skills: installedSkills,
    explicitSlugs: input.settings.activeSkillSlugs,
    autoActivate: input.settings.autoActivateSkills,
  });
  const external = await resolveTurnExternalMcp(
    input,
    matched.length > 0
      ? matched.flatMap((skill) => skill.allowedTools)
      : undefined,
  );
  const skillCtx = buildActiveSkillExecutionContext({
    activeSkills: matched,
    authorizedToolNames: [
      ...input.baseToolNames,
      ...Object.keys(external.externalTools),
    ],
    externalToolDescriptors: external.externalDescriptors,
  });
  const capabilities = {
    ...external,
    skillCatalogPrompt: buildSkillCatalogPrompt(installedSkills),
    activeSkillPrompt: skillCtx.promptSection,
    allowedSkillTools: skillCtx.allowedToolsIntersection,
  };
  const { activeSkillRefs } = skillCtx;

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
      ...capabilities,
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
    ...capabilities,
    progressGuardReset: true,
  };
}

async function resolveTurnExternalMcp(
  input: Parameters<typeof prepareSam3TurnBootstrap>[0],
  allowedSkillTools?: readonly string[],
) {
  const empty = {
    externalTools: {} as ToolSet,
    externalDescriptors: [] as SamCapabilityDescriptor[],
    externalMcpUnavailable: false,
  };
  if (
    !input.settings.allowExternalMcp ||
    input.settings.researchMode === "external_website" ||
    !input.actorUserId ||
    allowedSkillTools?.length === 0
  )
    return empty;
  const scope = input.projectId
    ? { organizationId: input.organizationId, projectId: input.projectId }
    : { organizationId: input.organizationId, ownerUserId: input.actorUserId };
  try {
    const built = await withExternalMcpAbort(
      buildAuthorizedExternalMcpToolset(
        {
          scope,
          actorUserId: input.actorUserId,
          sessionRef: input.sessionId,
          entryPoint: input.continuation
            ? "resumed_session"
            : allowedSkillTools !== undefined
              ? "skill"
              : input.projectId
                ? "chat_project"
                : "chat_standalone",
        },
        input.externalMcpService,
      ),
      AbortSignal.timeout(1_000),
    );
    const proposalBuilt = await withExternalMcpAbort(
      buildWordPressProposalToolset({
        scope,
        actorUserId: input.actorUserId,
        entryPoint: input.projectId ? "chat_project" : "chat_standalone",
      }),
      AbortSignal.timeout(1_000),
    ).catch(() => ({ tools: {}, descriptors: [] }));
    const combinedDescriptors = [
      ...built.descriptors,
      ...proposalBuilt.descriptors,
    ];
    const combinedTools = { ...built.tools, ...proposalBuilt.tools };
    const externalDescriptors = selectRequestedSamExternalCapabilities({
      request: input.userPrompt,
      descriptors: combinedDescriptors,
      allowedSkillTools,
    }).filter((cap) => !input.baseToolNames.includes(cap.name));
    const externalTools = Object.fromEntries(
      externalDescriptors.map((cap) => [cap.name, combinedTools[cap.name]]),
    );
    return {
      externalTools,
      externalDescriptors,
      externalMcpUnavailable: built.unavailable,
    };
  } catch {
    return { ...empty, externalMcpUnavailable: true };
  }
}
