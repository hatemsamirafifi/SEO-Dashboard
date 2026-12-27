import { z } from "zod";

export const samExecutionProfileSchema = z.enum([
  "balanced",
  "deep_research",
  "unlimited",
]);
export type SamExecutionProfile = z.infer<typeof samExecutionProfileSchema>;

export const samResearchModeSchema = z.enum([
  "connected_project",
  "external_website",
  "hybrid",
]);
export type SamResearchMode = z.infer<typeof samResearchModeSchema>;

export const samDatasetCoverageSchema = z.enum(["standard", "complete"]);
export type SamDatasetCoverage = z.infer<typeof samDatasetCoverageSchema>;

export const samReasoningOverrideSchema = z.enum([
  "auto",
  "low",
  "medium",
  "high",
  "max",
]);
export type SamReasoningOverride = z.infer<typeof samReasoningOverrideSchema>;

export const samExecutionSettingsSchema = z.object({
  profile: samExecutionProfileSchema.default("unlimited"),
  autoContinue: z.boolean().default(true),
  researchMode: samResearchModeSchema.default("connected_project"),
  targetWebsite: z.string().trim().max(500).nullable().optional(),
  datasetCoverage: samDatasetCoverageSchema.default("complete"),
  reasoningEffortOverride: samReasoningOverrideSchema.default("auto"),
  allowExternalMcp: z.boolean().default(true),
  allowSkills: z.boolean().default(true),
  autoActivateSkills: z.boolean().default(true),
  activeSkillSlugs: z.array(z.string().min(1).max(100)).max(8).optional(),
  maxLogicalSegments: z.number().int().min(1).max(200).nullable().optional(),
  maxBudgetUsd: z.number().positive().max(500).nullable().optional(),
});
export type SamExecutionSettings = z.infer<typeof samExecutionSettingsSchema>;

export const DEFAULT_SAM_EXECUTION_PROFILE: SamExecutionProfile = "unlimited";

export const DEFAULT_SAM_EXECUTION_SETTINGS: SamExecutionSettings = {
  profile: DEFAULT_SAM_EXECUTION_PROFILE,
  autoContinue: true,
  researchMode: "connected_project",
  targetWebsite: null,
  datasetCoverage: "complete",
  reasoningEffortOverride: "auto",
  allowExternalMcp: true,
  allowSkills: true,
  autoActivateSkills: true,
  activeSkillSlugs: [],
  maxLogicalSegments: null,
  maxBudgetUsd: null,
};

export type SamSegmentPolicy = {
  profile: SamExecutionProfile;
  totalTurnMs: number | undefined;
  stepTimeoutMs: number;
  chunkTimeoutMs: number;
  segmentSteps: number;
  segmentToolCalls: number;
  segmentInputTokens: number;
  segmentOutputTokens: number;
  autoContinue: boolean;
  maxSegments: number | null;
};

export type SamTimeoutConfiguration =
  | { totalMs: number; stepMs: number; chunkMs: number }
  | { stepMs: number; chunkMs: number };

function parsePositiveInt(
  raw: string | null | undefined,
  fallback: number,
): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function resolveDefaultExecutionProfile(
  readEnv: (key: string) => string | null | undefined,
): SamExecutionProfile {
  const raw = readEnv("AI_AGENT_DEFAULT_PROFILE")?.trim().toLowerCase();
  const parsed = samExecutionProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_SAM_EXECUTION_PROFILE;
}

export function parseSamExecutionSettings(
  raw: unknown,
  defaultProfile: SamExecutionProfile = DEFAULT_SAM_EXECUTION_PROFILE,
): SamExecutionSettings {
  const parsed = samExecutionSettingsSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  return {
    ...DEFAULT_SAM_EXECUTION_SETTINGS,
    profile: defaultProfile,
    autoContinue: defaultProfile !== "balanced",
  };
}

export function resolveSamSegmentPolicy(
  profile: SamExecutionProfile,
  readEnv: (key: string) => string | null | undefined = () => undefined,
  overrides?: {
    autoContinue?: boolean;
    maxLogicalSegments?: number | null;
  },
): SamSegmentPolicy {
  const stepOverride = parsePositiveInt(readEnv("AI_AGENT_STEP_TIMEOUT_MS"), 0);
  const chunkOverride = parsePositiveInt(
    readEnv("AI_AGENT_CHUNK_TIMEOUT_MS"),
    0,
  );
  const envInputCap = parsePositiveInt(
    readEnv("AI_AGENT_MAX_TURN_INPUT_TOKENS"),
    524_288,
  );
  const envOutputCap = parsePositiveInt(
    readEnv("AI_AGENT_MAX_TURN_OUTPUT_TOKENS"),
    65_536,
  );

  if (profile === "balanced") {
    const totalTurnMs = parsePositiveInt(
      readEnv("AI_AGENT_MAX_TURN_MS"),
      240_000,
    );
    return {
      profile,
      totalTurnMs,
      stepTimeoutMs: stepOverride > 0 ? stepOverride : 120_000,
      chunkTimeoutMs: chunkOverride > 0 ? chunkOverride : 60_000,
      segmentSteps: parsePositiveInt(readEnv("AI_AGENT_BALANCED_STEPS"), 24),
      segmentToolCalls: parsePositiveInt(
        readEnv("AI_AGENT_BALANCED_TOOL_CALLS"),
        16,
      ),
      segmentInputTokens: envInputCap,
      segmentOutputTokens: envOutputCap,
      autoContinue: overrides?.autoContinue ?? false,
      maxSegments: overrides?.maxLogicalSegments ?? 1,
    };
  }

  const maxSegments =
    profile === "deep_research"
      ? (overrides?.maxLogicalSegments ??
        parsePositiveInt(readEnv("AI_AGENT_DEEP_MAX_SEGMENTS"), 8))
      : (overrides?.maxLogicalSegments ?? null);

  return {
    profile,
    totalTurnMs: undefined,
    stepTimeoutMs: stepOverride > 0 ? stepOverride : 180_000,
    chunkTimeoutMs: chunkOverride > 0 ? chunkOverride : 90_000,
    segmentSteps: parsePositiveInt(readEnv("AI_AGENT_MAX_STEPS"), 48),
    segmentToolCalls: parsePositiveInt(readEnv("AI_AGENT_MAX_TOOL_CALLS"), 32),
    segmentInputTokens: envInputCap,
    segmentOutputTokens: envOutputCap,
    autoContinue: overrides?.autoContinue ?? true,
    maxSegments,
  };
}

/**
 * Builds an AI SDK TimeoutConfiguration without ever passing `Infinity`.
 * In `deep_research` and `unlimited` modes, omits `totalMs` so legitimate
 * multi-step tasks are not killed by a fixed 4-minute wall-clock deadline,
 * while keeping per-step and per-chunk stall timeouts active.
 */
export function samTimeoutConfigForProfile(
  policy: SamSegmentPolicy,
): SamTimeoutConfiguration {
  if (policy.totalTurnMs !== undefined) {
    return {
      totalMs: policy.totalTurnMs,
      stepMs: policy.stepTimeoutMs,
      chunkMs: policy.chunkTimeoutMs,
    };
  }
  return {
    stepMs: policy.stepTimeoutMs,
    chunkMs: policy.chunkTimeoutMs,
  };
}

/**
 * Computes Think's stall watchdog window above the active per-step timeout
 * and audit poller timeout without ever passing Infinity.
 */
export function samStallWatchdogMs(
  policy: SamSegmentPolicy,
  pollTimeoutMs: number,
): number {
  return Math.max(
    180_000,
    pollTimeoutMs + 30_000,
    policy.stepTimeoutMs + 30_000,
    policy.totalTurnMs !== undefined ? policy.totalTurnMs + 5_000 : 0,
  );
}
