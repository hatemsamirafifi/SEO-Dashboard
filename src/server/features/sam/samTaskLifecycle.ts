import {
  isSamTaskActive,
  isSamTaskTerminal,
  samTaskCheckpointSchema,
  type SamDatasetCursor,
  type SamEvidenceRef,
  type SamTaskCheckpoint,
  type SamTaskLifecycleState,
  type SamTaskPublicSnapshot,
  type SamTaskStageKey,
} from "@/shared/samTaskState";
import type {
  SamExecutionProfile,
  SamResearchMode,
} from "@/shared/samExecutionProfile";

export interface SamKeyValueStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean | void>;
}

const ACTIVE_TASK_KEY = "sam:task:active";
const cancelKey = (taskId: string) => `sam:task:cancelled:${taskId}`;
const MAX_COMPLETED_TOOL_KEYS = 256;
const MAX_EVIDENCE_REFS = 128;
const PARTIAL_TAIL_CHARS = 800;

export function createInMemoryTaskStorage(): SamKeyValueStorage {
  const map = new Map<string, unknown>();
  return {
    get(key: string): Promise<unknown> {
      return Promise.resolve(map.get(key));
    },
    put(key: string, value: unknown): Promise<void> {
      map.set(key, value);
      return Promise.resolve();
    },
    delete(key: string): Promise<boolean> {
      return Promise.resolve(map.delete(key));
    },
  };
}

export function inferStageKeyFromTool(
  toolName: string,
  fallback: SamTaskStageKey = "analyzing_evidence",
): SamTaskStageKey {
  if (
    /^(web_fetch|analyze_page|crawl_website|map_links|read_pages|inspect_robots|discover_sitemap|run_site_audit|poll_site_audit)$/.test(
      toolName,
    )
  ) {
    return "inspecting_website";
  }
  if (
    /^(discover_competitors|find_serp_competitors|get_keyword_gap|analyze_content_gap)$/.test(
      toolName,
    )
  ) {
    return "discovering_competitors";
  }
  if (
    /^(research_keywords|extract_keyword_ideas|get_kgr_cached_intelligence|get_mangools_cached_intelligence|get_serper_cached_keywords|get_keyword_metrics|web_search|research_serp|get_serp_results)$/.test(
      toolName,
    )
  ) {
    return "researching_keywords";
  }
  if (
    /^(process_complete_dataset|list_saved_keywords|get_search_console_performance|get_rank_tracker|get_audit_pages|get_audit_issues)$/.test(
      toolName,
    )
  ) {
    return "processing_dataset";
  }
  return fallback;
}

export function toSamTaskPublicSnapshot(
  checkpoint: SamTaskCheckpoint,
): SamTaskPublicSnapshot {
  const canCancel =
    isSamTaskActive(checkpoint.state) ||
    checkpoint.state === "waiting_for_approval";
  const canResume =
    (checkpoint.state === "checkpointed" ||
      checkpoint.state === "blocked" ||
      checkpoint.state === "failed") &&
    checkpoint.cancelledAt === null;

  return {
    taskId: checkpoint.taskId,
    generationId: checkpoint.generationId,
    researchMode: checkpoint.researchMode,
    targetWebsite: checkpoint.targetWebsite,
    executionProfile: checkpoint.executionProfile,
    state: checkpoint.state,
    stageKey: checkpoint.stageKey,
    completedStepsCount: checkpoint.completedSteps.length,
    outstandingStepsCount: checkpoint.outstandingSteps.length,
    completedToolsCount: checkpoint.completedToolKeys.length,
    evidenceCount: checkpoint.evidenceRefs.length,
    activeSkills: checkpoint.activeSkills,
    segmentIndex: checkpoint.segmentIndex,
    progressCounters: { ...checkpoint.progressCounters },
    partialOutputChars: checkpoint.partialOutputChars,
    canResume,
    canCancel,
    blockReason: checkpoint.blockReason,
    pauseReason: checkpoint.pauseReason,
    updatedAt: checkpoint.updatedAt,
  };
}

export type CreateSamTaskInput = {
  taskId?: string;
  generationId: string;
  sessionId: string;
  organizationId: string;
  projectId: string | null;
  researchMode: SamResearchMode;
  targetWebsite: string | null;
  executionProfile: SamExecutionProfile;
  userObjective: string;
  planSteps?: string[];
  activeSkills?: Array<{ slug: string; version: string }>;
};

function updateDatasetCursor(
  task: SamTaskCheckpoint,
  cursor: SamDatasetCursor,
): SamTaskCheckpoint {
  const others = task.datasetCursors.filter(
    (item) => item.datasetKey !== cursor.datasetKey,
  );
  const datasetCursors = [...others, cursor].slice(-32);
  const datasetRetrieved = datasetCursors.reduce(
    (sum, item) => sum + item.retrievedRows,
    0,
  );
  const knownTotals = datasetCursors
    .map((item) => item.totalAvailableRows)
    .filter((val): val is number => val !== null);
  const datasetTotal =
    knownTotals.length === datasetCursors.length && knownTotals.length > 0
      ? knownTotals.reduce((sum, val) => sum + val, 0)
      : null;
  return {
    ...task,
    datasetCursors,
    progressCounters: {
      ...task.progressCounters,
      datasetRetrieved,
      datasetTotal,
    },
  };
}

export function createSamTaskStore(
  storage: SamKeyValueStorage,
  now: () => number = Date.now,
) {
  const isoNow = () => new Date(now()).toISOString();

  async function loadActiveTask(): Promise<SamTaskCheckpoint | null> {
    const raw = await storage.get(ACTIVE_TASK_KEY);
    if (!raw) return null;
    const parsed = samTaskCheckpointSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  async function saveCheckpoint(
    checkpoint: SamTaskCheckpoint,
  ): Promise<SamTaskCheckpoint> {
    const next: SamTaskCheckpoint = {
      ...checkpoint,
      completedToolKeys: checkpoint.completedToolKeys.slice(
        -MAX_COMPLETED_TOOL_KEYS,
      ),
      evidenceRefs: checkpoint.evidenceRefs.slice(-MAX_EVIDENCE_REFS),
      partialOutputTail:
        checkpoint.partialOutputTail.slice(-PARTIAL_TAIL_CHARS),
      updatedAt: isoNow(),
    };
    await storage.put(ACTIVE_TASK_KEY, next);
    return next;
  }

  async function createTask(
    input: CreateSamTaskInput,
  ): Promise<SamTaskCheckpoint> {
    const timestamp = isoNow();
    const planSteps = (input.planSteps ?? []).slice(0, 32);
    const checkpoint: SamTaskCheckpoint = {
      taskId: input.taskId ?? `task_${crypto.randomUUID()}`,
      generationId: input.generationId,
      sessionId: input.sessionId,
      organizationId: input.organizationId,
      projectId: input.projectId,
      researchMode: input.researchMode,
      targetWebsite: input.targetWebsite,
      executionProfile: input.executionProfile,
      state: "planning",
      stageKey: "planning",
      userObjectiveSummary: input.userObjective.trim().slice(0, 500),
      planSteps,
      completedSteps: [],
      outstandingSteps: [...planSteps],
      completedToolKeys: [],
      evidenceRefs: [],
      datasetCursors: [],
      activeSkills: (input.activeSkills ?? []).slice(0, 8),
      partialOutputTail: "",
      partialOutputChars: 0,
      segmentIndex: 0,
      progressCounters: {
        totalSteps: 0,
        totalToolCalls: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        elapsedMs: 0,
        datasetRetrieved: 0,
        datasetTotal: null,
      },
      providerSpendUsd: 0,
      cancelledAt: null,
      blockReason: null,
      pauseReason: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    return saveCheckpoint(checkpoint);
  }

  async function isTaskCancelled(taskId: string): Promise<boolean> {
    const marker = await storage.get(cancelKey(taskId));
    if (marker) return true;
    const active = await loadActiveTask();
    return active?.taskId === taskId && active.cancelledAt !== null;
  }

  async function markCancelled(
    taskId?: string,
  ): Promise<SamTaskCheckpoint | null> {
    const active = await loadActiveTask();
    const targetId = taskId ?? active?.taskId;
    const ts = isoNow();
    if (targetId) {
      await storage.put(cancelKey(targetId), ts);
    }
    if (!active || (taskId && active.taskId !== taskId)) return active;
    if (isSamTaskTerminal(active.state) && active.state !== "cancelled") {
      return active;
    }
    return saveCheckpoint({
      ...active,
      state: "cancelled",
      cancelledAt: active.cancelledAt ?? ts,
      pauseReason: null,
    });
  }

  async function transitionState(
    task: SamTaskCheckpoint,
    nextState: SamTaskLifecycleState,
    patch?: {
      stageKey?: SamTaskStageKey;
      blockReason?: string | null;
      pauseReason?: SamTaskCheckpoint["pauseReason"];
    },
  ): Promise<SamTaskCheckpoint> {
    if (task.cancelledAt !== null && nextState !== "cancelled") {
      return task;
    }
    return saveCheckpoint({
      ...task,
      state: nextState,
      stageKey: patch?.stageKey ?? task.stageKey,
      blockReason:
        patch && "blockReason" in patch
          ? (patch.blockReason ?? null)
          : task.blockReason,
      pauseReason:
        patch && "pauseReason" in patch
          ? (patch.pauseReason ?? null)
          : task.pauseReason,
    });
  }

  function recordToolCompletion(
    task: SamTaskCheckpoint,
    signature: string,
    evidence?: SamEvidenceRef,
  ): SamTaskCheckpoint {
    const completedToolKeys = task.completedToolKeys.includes(signature)
      ? task.completedToolKeys
      : [...task.completedToolKeys, signature].slice(-MAX_COMPLETED_TOOL_KEYS);
    const evidenceRefs =
      evidence && !task.evidenceRefs.some((item) => item.id === evidence.id)
        ? [...task.evidenceRefs, evidence].slice(-MAX_EVIDENCE_REFS)
        : task.evidenceRefs;
    return {
      ...task,
      completedToolKeys,
      evidenceRefs,
    };
  }

  async function clearActiveTask(): Promise<void> {
    await storage.delete(ACTIVE_TASK_KEY);
  }

  return {
    loadActiveTask,
    saveCheckpoint,
    createTask,
    isTaskCancelled,
    markCancelled,
    transitionState,
    recordToolCompletion,
    updateDatasetCursor,
    clearActiveTask,
  };
}
