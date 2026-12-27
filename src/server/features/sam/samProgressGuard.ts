// Progress-based loop, stall, and budget guard for SAM-3 adaptive execution.
//
// Unlimited logical execution must NEVER become an infinite loop or runaway
// spend. This guard compares measurable progress fingerprints across steps and
// segments (new completed tools, new evidence items, dataset cursor movement,
// visible output growth, stage transitions) and halts cleanly when consecutive
// steps or segments produce zero progress or exceed an approved budget.

export type SamProgressSnapshot = {
  completedToolCount: number;
  evidenceCount: number;
  cursorTotal: number;
  visibleOutputChars: number;
  stageKey: string;
  spendUsd: number;
  segmentIndex: number;
};

export type SamProgressStopReason =
  | "no_progress_loop"
  | "repeated_tool_loop"
  | "budget_exhausted"
  | "max_segments_reached";

export type SamProgressDecision =
  | { allowed: true; madeProgress: boolean; stagnantSegments: number }
  | {
      allowed: false;
      reason: SamProgressStopReason;
      detail: string;
      stagnantSegments: number;
    };

export type SamProgressGuardOptions = {
  maxStagnantSegments?: number;
  maxRepeatedToolCalls?: number;
  maxBudgetUsd?: number | null;
  maxSegments?: number | null;
};

function hasProgress(
  prev: SamProgressSnapshot,
  next: SamProgressSnapshot,
): boolean {
  return (
    next.completedToolCount > prev.completedToolCount ||
    next.evidenceCount > prev.evidenceCount ||
    next.cursorTotal > prev.cursorTotal ||
    next.visibleOutputChars > prev.visibleOutputChars ||
    next.stageKey !== prev.stageKey
  );
}

export function createSamProgressGuard(options: SamProgressGuardOptions = {}) {
  const maxStagnantSegments = Math.max(1, options.maxStagnantSegments ?? 2);
  const maxRepeatedToolCalls = Math.max(2, options.maxRepeatedToolCalls ?? 3);
  const maxBudgetUsd =
    typeof options.maxBudgetUsd === "number" && options.maxBudgetUsd > 0
      ? options.maxBudgetUsd
      : null;
  const maxSegments =
    typeof options.maxSegments === "number" && options.maxSegments > 0
      ? options.maxSegments
      : null;

  let baseline: SamProgressSnapshot | null = null;
  let stagnantSegments = 0;
  let lastToolSignature: string | null = null;
  let consecutiveSameTool = 0;

  return {
    recordSegment(snapshot: SamProgressSnapshot): SamProgressDecision {
      if (maxBudgetUsd !== null && snapshot.spendUsd >= maxBudgetUsd) {
        return {
          allowed: false,
          reason: "budget_exhausted",
          detail: `Approved task budget ($${maxBudgetUsd.toFixed(2)}) reached at $${snapshot.spendUsd.toFixed(4)}.`,
          stagnantSegments,
        };
      }

      if (maxSegments !== null && snapshot.segmentIndex >= maxSegments) {
        return {
          allowed: false,
          reason: "max_segments_reached",
          detail: `Reached configured segment limit (${maxSegments}).`,
          stagnantSegments,
        };
      }

      if (baseline === null) {
        baseline = { ...snapshot };
        stagnantSegments = 0;
        return { allowed: true, madeProgress: true, stagnantSegments };
      }

      const madeProgress = hasProgress(baseline, snapshot);
      baseline = { ...snapshot };

      if (madeProgress) {
        stagnantSegments = 0;
        return { allowed: true, madeProgress: true, stagnantSegments };
      }

      stagnantSegments += 1;
      if (stagnantSegments >= maxStagnantSegments) {
        return {
          allowed: false,
          reason: "no_progress_loop",
          detail: `Stopped after ${stagnantSegments} consecutive segments without measurable progress.`,
          stagnantSegments,
        };
      }

      return { allowed: true, madeProgress: false, stagnantSegments };
    },

    recordToolSignature(signature: string): SamProgressDecision {
      if (signature === lastToolSignature) {
        consecutiveSameTool += 1;
      } else {
        lastToolSignature = signature;
        consecutiveSameTool = 1;
      }

      if (consecutiveSameTool >= maxRepeatedToolCalls) {
        return {
          allowed: false,
          reason: "repeated_tool_loop",
          detail: `Stopped repeated identical tool call (${consecutiveSameTool} consecutive attempts).`,
          stagnantSegments,
        };
      }

      return { allowed: true, madeProgress: true, stagnantSegments };
    },

    isStagnant(): boolean {
      return stagnantSegments >= maxStagnantSegments;
    },

    snapshot() {
      return {
        stagnantSegments,
        consecutiveSameTool,
        baseline: baseline ? { ...baseline } : null,
      };
    },
  };
}
