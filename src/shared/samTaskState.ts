import { z } from "zod";
import {
  samExecutionProfileSchema,
  samResearchModeSchema,
} from "./samExecutionProfile";

export const samTaskLifecycleStateSchema = z.enum([
  "queued",
  "planning",
  "researching",
  "executing",
  "waiting_for_tool",
  "synthesizing",
  "checkpointed",
  "resuming",
  "waiting_for_approval",
  "blocked",
  "completed",
  "cancelled",
  "failed",
]);
export type SamTaskLifecycleState = z.infer<typeof samTaskLifecycleStateSchema>;

export const samTaskStageKeySchema = z.enum([
  "planning",
  "inspecting_website",
  "discovering_competitors",
  "researching_keywords",
  "processing_dataset",
  "analyzing_evidence",
  "generating_brief",
  "writing_article",
  "reviewing_quality",
  "resuming_checkpoint",
  "preparing_deliverables",
]);
export type SamTaskStageKey = z.infer<typeof samTaskStageKeySchema>;

export const samDatasetCursorSchema = z.object({
  datasetKey: z.string().min(1).max(160),
  nextCursor: z.string().nullable(),
  retrievedRows: z.number().int().min(0),
  totalAvailableRows: z.number().int().min(0).nullable(),
  uniqueRows: z.number().int().min(0),
  duplicateRows: z.number().int().min(0),
  omittedRows: z.number().int().min(0),
  completed: z.boolean(),
});
export type SamDatasetCursor = z.infer<typeof samDatasetCursorSchema>;

export const samEvidenceRefSchema = z.object({
  id: z.string().min(1).max(120),
  source: z.string().min(1).max(80),
  label: z.string().min(1).max(200),
  provenance: z.enum([
    "measured_metric",
    "cached_provider_metric",
    "public_search_observation",
    "first_party_observation",
    "public_web_observation",
    "ai_inferred_idea",
    "external_untrusted",
    "unknown",
  ]),
  observedAt: z.string().nullable(),
});
export type SamEvidenceRef = z.infer<typeof samEvidenceRefSchema>;

export const samTaskProgressCountersSchema = z.object({
  totalSteps: z.number().int().min(0),
  totalToolCalls: z.number().int().min(0),
  totalInputTokens: z.number().int().min(0),
  totalOutputTokens: z.number().int().min(0),
  elapsedMs: z.number().int().min(0),
  datasetRetrieved: z.number().int().min(0),
  datasetTotal: z.number().int().min(0).nullable(),
});
export type SamTaskProgressCounters = z.infer<
  typeof samTaskProgressCountersSchema
>;

export const samTaskCheckpointSchema = z.object({
  taskId: z.string().min(1).max(120),
  generationId: z.string().min(1).max(120),
  sessionId: z.string().min(1).max(120),
  organizationId: z.string().min(1).max(120),
  projectId: z.string().min(1).max(120).nullable(),
  researchMode: samResearchModeSchema,
  targetWebsite: z.string().max(500).nullable(),
  executionProfile: samExecutionProfileSchema,
  state: samTaskLifecycleStateSchema,
  stageKey: samTaskStageKeySchema,
  userObjectiveSummary: z.string().max(500),
  planSteps: z.array(z.string().max(240)).max(32),
  completedSteps: z.array(z.string().max(240)).max(32),
  outstandingSteps: z.array(z.string().max(240)).max(32),
  completedToolKeys: z.array(z.string().max(300)).max(256),
  evidenceRefs: z.array(samEvidenceRefSchema).max(128),
  datasetCursors: z.array(samDatasetCursorSchema).max(32),
  activeSkills: z
    .array(z.object({ slug: z.string(), version: z.string() }))
    .max(8)
    .default([]),
  partialOutputTail: z.string().max(1000),
  partialOutputChars: z.number().int().min(0),
  segmentIndex: z.number().int().min(0),
  progressCounters: samTaskProgressCountersSchema,
  providerSpendUsd: z.number().min(0),
  cancelledAt: z.string().nullable(),
  blockReason: z.string().max(300).nullable(),
  pauseReason: z
    .enum(["output_window", "context_compaction", "step_budget", "tool_budget"])
    .nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SamTaskCheckpoint = z.infer<typeof samTaskCheckpointSchema>;

export const samTaskPublicSnapshotSchema = z.object({
  taskId: z.string(),
  generationId: z.string(),
  researchMode: samResearchModeSchema,
  targetWebsite: z.string().nullable(),
  executionProfile: samExecutionProfileSchema,
  state: samTaskLifecycleStateSchema,
  stageKey: samTaskStageKeySchema,
  completedStepsCount: z.number().int().min(0),
  outstandingStepsCount: z.number().int().min(0),
  completedToolsCount: z.number().int().min(0),
  evidenceCount: z.number().int().min(0),
  activeSkills: z.array(z.object({ slug: z.string(), version: z.string() })),
  segmentIndex: z.number().int().min(0),
  progressCounters: samTaskProgressCountersSchema,
  partialOutputChars: z.number().int().min(0),
  canResume: z.boolean(),
  canCancel: z.boolean(),
  blockReason: z.string().nullable(),
  pauseReason: z.string().nullable(),
  updatedAt: z.string(),
});
export type SamTaskPublicSnapshot = z.infer<typeof samTaskPublicSnapshotSchema>;

const TERMINAL_STATES = new Set<SamTaskLifecycleState>([
  "completed",
  "cancelled",
  "failed",
]);

const ACTIVE_STATES = new Set<SamTaskLifecycleState>([
  "queued",
  "planning",
  "researching",
  "executing",
  "waiting_for_tool",
  "synthesizing",
  "checkpointed",
  "resuming",
]);

export function isSamTaskTerminal(state: SamTaskLifecycleState): boolean {
  return TERMINAL_STATES.has(state);
}

export function isSamTaskActive(state: SamTaskLifecycleState): boolean {
  return ACTIVE_STATES.has(state);
}
