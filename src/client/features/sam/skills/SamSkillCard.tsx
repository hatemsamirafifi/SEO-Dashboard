import { Copy, Download, Play, ShieldCheck, Trash2 } from "lucide-react";
import type { SamSkillDefinition } from "@/shared/samSkills";

export function SamSkillCard({
  skill,
  isActive,
  onToggle,
  onRun,
  onPin,
  onDetails,
  onDuplicate,
  onExport,
  onDelete,
}: {
  skill: SamSkillDefinition;
  isActive: boolean;
  onToggle: (enabled: boolean) => void;
  onRun: () => void;
  onPin: () => void;
  onDetails: () => void;
  onDuplicate: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      data-testid={`sam-skill-${skill.slug}`}
      className="rounded-lg border border-base-300 bg-base-100 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{skill.name}</span>
            <code className="text-xs text-base-content/60">
              {skill.slug} v{skill.version}
            </code>
            <span className="badge badge-outline badge-xs">
              {skill.builtin ? "Built-in" : skill.origin}
            </span>
            <span className="badge badge-ghost badge-xs">
              {skill.budgetPolicy}
            </span>
            {isActive ? (
              <span className="badge badge-primary badge-xs">
                Active in chat
              </span>
            ) : null}
          </div>
          <p className="text-xs text-base-content/70">{skill.description}</p>
          <div className="flex flex-wrap gap-1 pt-1 text-[10px] text-base-content/60">
            <ShieldCheck className="size-3 text-success" />
            <span>
              Tools ({skill.allowedTools.length}):{" "}
              {skill.allowedTools.slice(0, 6).join(", ")}
              {skill.allowedTools.length > 6 ? "…" : ""}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="checkbox"
            className="toggle toggle-xs toggle-primary"
            checked={skill.enabled}
            aria-label={`Enable ${skill.slug}`}
            onChange={(e) => onToggle(e.target.checked)}
          />
          <button
            type="button"
            className="btn btn-primary btn-xs gap-1"
            onClick={onRun}
          >
            <Play className="size-3" />
            Run
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={onPin}
          >
            {isActive ? "Remove" : "Pin"}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={onDetails}
          >
            Details
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            title="Duplicate"
            onClick={onDuplicate}
          >
            <Copy className="size-3" />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            title="Export SKILL.md"
            onClick={onExport}
          >
            <Download className="size-3" />
          </button>
          {!skill.builtin ? (
            <button
              type="button"
              className="btn btn-ghost btn-xs text-error"
              title="Delete"
              onClick={onDelete}
            >
              <Trash2 className="size-3" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
