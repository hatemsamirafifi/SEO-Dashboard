import { Radio } from "lucide-react";
import { SamDebugTracePanel } from "@/client/features/sam/SamDebugTrace";
import {
  SUGGESTIONS,
  WORKFLOW_PRESETS,
} from "@/client/features/sam/samConversationPresets";
import type { SamTraceFrame } from "@/shared/samToolTraceTypes";

export function SamSuggestions({
  onSelect,
}: {
  onSelect: (prompt: string) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {WORKFLOW_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className="rounded-full border border-primary/40 bg-primary/5 px-3 py-1.5 text-xs font-medium text-base-content/80 transition-colors hover:border-primary/70 hover:bg-primary/10"
            onClick={() => onSelect(preset.prompt)}
          >
            <bdi dir="ltr">{preset.label}</bdi>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {SUGGESTIONS.map((question) => (
          <button
            key={question}
            type="button"
            className="rounded-full border border-base-300 bg-base-100 px-3 py-1.5 text-xs font-medium text-base-content/70 transition-colors hover:border-primary/50 hover:text-base-content"
            onClick={() => onSelect(question)}
          >
            <bdi dir="ltr">{question}</bdi>
          </button>
        ))}
      </div>
    </div>
  );
}

export function SamDebugTraceToolbar({
  tracePanelOpen,
  traceFrame,
  isBusy,
  onOpen,
  onClose,
  onClearFrame,
  onClearHistory,
}: {
  tracePanelOpen: boolean;
  traceFrame: SamTraceFrame | null;
  isBusy: boolean;
  onOpen: () => void;
  onClose: () => void;
  onClearFrame: () => void;
  onClearHistory: () => void;
}) {
  return (
    <div className="relative z-10 flex min-h-8 shrink-0 items-center justify-end gap-1 px-3">
      {!tracePanelOpen ? (
        <button
          type="button"
          className="btn btn-ghost btn-xs gap-1 text-base-content/40"
          title="Show SAM Debug Trace"
          onClick={onOpen}
        >
          <Radio className="size-3" />
          Trace
        </button>
      ) : null}
      {import.meta.env.DEV ? (
        <button
          type="button"
          className="btn btn-ghost btn-xs text-base-content/40"
          onClick={onClearHistory}
        >
          Clear history (dev)
        </button>
      ) : null}
      {tracePanelOpen ? (
        <div className="pointer-events-none absolute end-3 top-full z-20 flex justify-end">
          <SamDebugTracePanel
            frame={traceFrame}
            live={isBusy}
            onClose={onClose}
            onClear={onClearFrame}
          />
        </div>
      ) : null}
    </div>
  );
}
