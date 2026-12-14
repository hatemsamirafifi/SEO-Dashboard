// Prompt-context deduplication and payload optimization for SAM generation.
//
// SAM's multi-step prompts accumulate bulk the model cannot use twice:
// repeated identical system instructions, prior-turn tool results whose raw
// payloads (hundreds of KB) only matter as provenance once a newer turn
// exists, the same tool executed again with identical arguments (the dedup
// cache replays byte-identical outputs), and text summaries duplicated next
// to the structured rows they were generated from.
//
// This runs inside the generation middleware on EVERY model call (gather,
// analyze, synthesize, recover), before the input estimate and before
// doStream. It is strictly lossless where it must be:
//   - the role sequence is preserved (only exact duplicate system messages
//     are dropped, keeping the first),
//   - every user message is preserved intact (reference-identical),
//   - assistant tool-call parts are never touched, so every tool-result part
//     keeps its `toolCallId`/`toolName` pairing and a valid `output` wrapper
//     ({ type: "json", value } — the AI SDK tool-result shape),
//   - calls with different arguments/markets are never merged.
// Only the copy handed to the model changes — never the persisted UI
// transcript or the tool's raw return value.

import type { LanguageModelMiddleware } from "ai";
import {
  buildHistoricalDigest,
  isRecord,
  trimRedundantCopies,
  utf8Bytes,
  type OptimizerJsonValue,
  type OptimizerToolOutput,
} from "./samContextDigest";

type StreamHook = NonNullable<LanguageModelMiddleware["wrapStream"]>;
/** The exact prompt type the middleware receives (@ai-sdk/provider LanguageModelV3Prompt). */
type Prompt = Parameters<StreamHook>[0]["params"]["prompt"];
type ToolMessage = Extract<Prompt[number], { role: "tool" }>;
type ToolOutput = OptimizerToolOutput;
type JsonValue = OptimizerJsonValue;

export type SamContextOptimizationMetrics = {
  contextSizeBefore: number;
  contextSizeAfter: number;
  deduplicatedContentSize: number;
  deduplicatedItems: number;
};

// Prior-turn tool results larger than this become a structured historical
// digest (the current turn's evidence is never compacted).
const HISTORICAL_COMPACT_BYTES = 1_500;
// Two results with byte-identical serialized outputs above this size are
// interchangeable regardless of their call arguments.
const IDENTICAL_OUTPUT_BYTES = 800;
// Replacing an output smaller than this with a supersession stub would grow
// the context, so duplicates below it are left alone.
const DEDUP_MIN_BYTES = 256;
// An output of at most this many bytes is "empty" ({}/null) and can never
// cleanly supersede an earlier real payload.
const EMPTY_OUTPUT_BYTES = 2;

const DEDUP_NOTE =
  "Earlier duplicate tool result superseded by later call in this context.";

// Mirrors FRESH_READ_TOOLS in samChatTools.ts: progress reads over mutable
// workflow state. Their outputs are snapshots, so two calls with DIFFERENT
// outputs both carry information (a state transition) and are never merged.
const FRESH_READ_TOOLS = new Set([
  "get_audit_status",
  "get_autopilot_run",
  "list_autopilot_runs",
]);

const encoder = new TextEncoder();

function jsonBytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

/** Stable serialization (recursively key-sorted) for comparing call inputs. */
function normalizeJsonKey(value: unknown): string {
  if (typeof value !== "object" || value === null) {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) return `[${value.map(normalizeJsonKey).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, entryValue]) => entryValue !== undefined)
    .map(
      ([key, entryValue]) =>
        `${JSON.stringify(key)}:${normalizeJsonKey(entryValue)}`,
    );
  return `{${entries.toSorted().join(",")}}`;
}

/** Map of toolCallId → call input, from assistant tool-call parts. */
function collectToolInputs(prompt: Prompt): Map<string, unknown> {
  const inputs = new Map<string, unknown>();
  for (const message of prompt) {
    if (message.role !== "assistant") continue;
    for (const part of message.content) {
      if (part.type === "tool-call") inputs.set(part.toolCallId, part.input);
    }
  }
  return inputs;
}

type ToolResultRef = {
  order: number;
  messageIndex: number;
  location: string;
  toolCallId: string;
  toolName: string;
  output: ToolOutput;
  serialized: string;
  bytes: number;
  /** `${toolName}::${normalizedInput}` — undefined when the call part is missing. */
  key: string | undefined;
};

function collectToolResultRefs(
  prompt: Prompt,
  inputs: Map<string, unknown>,
): ToolResultRef[] {
  const refs: ToolResultRef[] = [];
  let order = 0;
  for (const [messageIndex, message] of prompt.entries()) {
    if (message.role !== "tool") continue;
    for (const part of message.content.entries()) {
      if (part[1].type !== "tool-result") continue;
      const input = inputs.get(part[1].toolCallId);
      const serialized = JSON.stringify(part[1].output);
      refs.push({
        order: order++,
        messageIndex,
        location: `${messageIndex}:${part[0]}`,
        toolCallId: part[1].toolCallId,
        toolName: part[1].toolName,
        output: part[1].output,
        serialized,
        bytes: utf8Bytes(serialized),
        key:
          input === undefined
            ? undefined
            : `${part[1].toolName}::${normalizeJsonKey(input)}`,
      });
    }
  }
  return refs;
}

/** A tool result is "successful" when it is not an explicit failure signal. */
function isSuccessfulOutput(output: ToolOutput): boolean {
  if (
    output.type === "error-text" ||
    output.type === "error-json" ||
    output.type === "execution-denied"
  )
    return false;
  if (output.type !== "json" && output.type !== "text") return true;
  const value = output.value;
  if (!isRecord(value)) return true;
  if (value.ok === false) return false;
  if (value.error !== undefined && value.error !== null) return false;
  if (value.recoveryBlocked === true) return false;
  const data = isRecord(value.data) ? value.data : undefined;
  if (data) {
    if (data.ok === false) return false;
    if (data.error !== undefined && data.error !== null) return false;
  }
  return true;
}

/**
 * May `later` replace `earlier` with a supersession stub? Exact-duplicate
 * outputs always may. Different outputs may only when it is the exact same
 * (toolName, normalizedInput) call, the later result is successful and
 * non-empty, and the tool is not a fresh read over mutable state.
 */
function canSupersede(earlier: ToolResultRef, later: ToolResultRef): boolean {
  if (earlier.bytes < DEDUP_MIN_BYTES) return false;
  if (earlier.output.type !== "json" && earlier.output.type !== "text")
    return false;
  if (later.output.type !== "json" && later.output.type !== "text")
    return false;
  const sameKey = earlier.key !== undefined && earlier.key === later.key;
  const identicalOutput =
    earlier.bytes > IDENTICAL_OUTPUT_BYTES &&
    earlier.serialized === later.serialized;
  if (!sameKey && !identicalOutput) return false;
  if (earlier.serialized === later.serialized) return true;
  if (!sameKey) return false;
  if (FRESH_READ_TOOLS.has(earlier.toolName)) return false;
  if (later.bytes <= EMPTY_OUTPUT_BYTES) return false;
  return isSuccessfulOutput(later.output);
}

function findSuperseder(
  ref: ToolResultRef,
  latestByKey: Map<string, ToolResultRef>,
  latestByOutput: Map<string, ToolResultRef>,
): ToolResultRef | undefined {
  const sameKey = ref.key !== undefined ? latestByKey.get(ref.key) : undefined;
  const candidate =
    sameKey !== undefined && sameKey.order > ref.order
      ? sameKey
      : ref.bytes > IDENTICAL_OUTPUT_BYTES
        ? latestByOutput.get(ref.serialized)
        : undefined;
  if (candidate === undefined || candidate.order <= ref.order) return undefined;
  return canSupersede(ref, candidate) ? candidate : undefined;
}

function dedupStub(
  earlier: ToolResultRef,
  superseder: ToolResultRef,
): Record<string, JsonValue> {
  return {
    deduplicated: true,
    toolName: earlier.toolName,
    supersededByToolCallId: superseder.toolCallId,
    originalBytes: earlier.bytes,
    note: DEDUP_NOTE,
  };
}

type Plan = {
  /** Replacement output values keyed `${messageIndex}:${partIndex}`. */
  replacements: Map<string, JsonValue>;
  /** Total transformations: system drops + output replacements. */
  items: number;
};

function countDuplicateSystemMessages(prompt: Prompt): number {
  const seen = new Set<string>();
  let duplicates = 0;
  for (const message of prompt) {
    if (message.role !== "system") continue;
    if (seen.has(message.content)) duplicates += 1;
    else seen.add(message.content);
  }
  return duplicates;
}

function isHistoricalOversize(ref: ToolResultRef, lastUser: number): boolean {
  if (ref.messageIndex >= lastUser) return false;
  if (ref.bytes <= HISTORICAL_COMPACT_BYTES) return false;
  return ref.output.type === "json" || ref.output.type === "text";
}

function planOptimizations(prompt: Prompt): Plan {
  const inputs = collectToolInputs(prompt);
  const lastUser = prompt.findLastIndex((message) => message.role === "user");
  const refs = collectToolResultRefs(prompt, inputs);

  // The latest execution per (toolName, normalizedInput) and per identical
  // big payload — the survivor whose output stays intact.
  const latestByKey = new Map<string, ToolResultRef>();
  const latestByOutput = new Map<string, ToolResultRef>();
  for (const ref of refs) {
    if (ref.key !== undefined) latestByKey.set(ref.key, ref);
    if (ref.bytes > IDENTICAL_OUTPUT_BYTES)
      latestByOutput.set(ref.serialized, ref);
  }

  const plan: Plan = {
    replacements: new Map(),
    items: countDuplicateSystemMessages(prompt),
  };
  for (const ref of refs) {
    const superseder = findSuperseder(ref, latestByKey, latestByOutput);
    if (superseder !== undefined) {
      plan.replacements.set(ref.location, dedupStub(ref, superseder));
      plan.items += 1;
      continue;
    }
    if (isHistoricalOversize(ref, lastUser)) {
      plan.replacements.set(
        ref.location,
        buildHistoricalDigest(ref.toolName, ref.output),
      );
      plan.items += 1;
      continue;
    }
    const trimmed = trimRedundantCopies(ref.output);
    if (trimmed !== undefined) {
      plan.replacements.set(ref.location, trimmed);
      plan.items += 1;
    }
  }
  return plan;
}

function rewriteToolMessage(
  message: ToolMessage,
  plan: Plan,
  messageIndex: number,
): ToolMessage {
  let changed = false;
  const content: ToolMessage["content"] = message.content.map(
    (part, partIndex) => {
      if (part.type !== "tool-result") return part;
      const replacement = plan.replacements.get(`${messageIndex}:${partIndex}`);
      if (replacement === undefined) return part;
      changed = true;
      // Same toolCallId/toolName pairing, still a valid AI SDK json output.
      return { ...part, output: { type: "json", value: replacement } };
    },
  );
  return changed ? { ...message, content } : message;
}

function applyPlan(prompt: Prompt, plan: Plan): Prompt {
  const optimized: Prompt = [];
  const seenSystem = new Set<string>();
  for (const [messageIndex, message] of prompt.entries()) {
    if (message.role === "system") {
      // Drop exact duplicate system instructions, keeping the first.
      if (seenSystem.has(message.content)) continue;
      seenSystem.add(message.content);
      optimized.push(message);
    } else if (message.role === "tool") {
      optimized.push(rewriteToolMessage(message, plan, messageIndex));
    } else {
      // User and assistant messages always pass through untouched.
      optimized.push(message);
    }
  }
  return optimized;
}

/**
 * Optimize one SAM model-call prompt context. Returns the optimized prompt
 * (the same reference when nothing changed) plus byte-accurate metrics:
 * `deduplicatedContentSize === contextSizeBefore - contextSizeAfter`.
 */
export function optimizeSamPromptContext(prompt: Prompt): {
  prompt: Prompt;
  metrics: SamContextOptimizationMetrics;
} {
  const contextSizeBefore = jsonBytes(prompt);
  const plan = planOptimizations(prompt);
  if (plan.items === 0) {
    return {
      prompt,
      metrics: {
        contextSizeBefore,
        contextSizeAfter: contextSizeBefore,
        deduplicatedContentSize: 0,
        deduplicatedItems: 0,
      },
    };
  }
  const optimized = applyPlan(prompt, plan);
  const contextSizeAfter = jsonBytes(optimized);
  return {
    prompt: optimized,
    metrics: {
      contextSizeBefore,
      contextSizeAfter,
      deduplicatedContentSize: Math.max(
        0,
        contextSizeBefore - contextSizeAfter,
      ),
      deduplicatedItems: plan.items,
    },
  };
}
