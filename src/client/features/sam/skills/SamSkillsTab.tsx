import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Upload } from "lucide-react";
import { useState } from "react";
import type { SamSkillDefinition } from "@/shared/samSkills";
import {
  deleteSamSkillFn,
  duplicateSamSkillFn,
  exportSamSkillFn,
  importSamSkillFn,
  listSamSkillsFn,
  saveSamSkillFn,
  toggleSamSkillFn,
} from "@/serverFunctions/samSkills";
import { SamExternalMcpSummaryCard } from "../mcp-manager/SamExternalMcpSummaryCard";
import { SamSkillCard } from "./SamSkillCard";

export function SamSkillsTab({
  onRunSkillInChat,
  activeSkillSlugs,
  onToggleActiveSkill,
  projectId,
}: {
  onRunSkillInChat: (slug: string) => void;
  activeSkillSlugs: readonly string[];
  onToggleActiveSkill: (slug: string) => void;
  projectId?: string;
}) {
  const queryClient = useQueryClient();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [importText, setImportText] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [allowedTools, setAllowedTools] = useState(
    "web_fetch, analyze_page, extract_keyword_ideas",
  );
  const [selectedSkill, setSelectedSkill] = useState<SamSkillDefinition | null>(
    null,
  );

  const skillsQuery = useQuery({
    queryKey: ["sam", "skills"],
    queryFn: () => listSamSkillsFn(),
  });

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["sam", "skills"] });

  const createMutation = useMutation({
    mutationFn: () =>
      saveSamSkillFn({
        data: {
          formatVersion: "sam-skill/v1",
          slug: slug.trim().toLowerCase(),
          name: name.trim(),
          description: description.trim(),
          version: "1.0.0",
          languages: ["en", "ar"],
          activationTriggers: [slug.trim().toLowerCase()],
          inputSchema: [],
          requiredCapabilities: [],
          optionalCapabilities: [],
          allowedTools: allowedTools
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          workflowStages: [],
          instructions,
          outputSchema: [],
          qualityChecks: [],
          evidenceRequirements: [],
          executionRestrictions: [],
          budgetPolicy: "free_first",
          requiredApprovals: [],
          enabled: true,
        },
      }),
    onSuccess: (res) => {
      if (res.ok) {
        setStatusMessage(`Saved skill "${res.skill.slug}".`);
        setShowCreate(false);
        setSlug("");
        setName("");
        setDescription("");
        setInstructions("");
        void refresh();
      } else {
        setStatusMessage(`Blocked: ${res.error}`);
      }
    },
  });

  const importMutation = useMutation({
    mutationFn: () => importSamSkillFn({ data: { markdown: importText } }),
    onSuccess: (res) => {
      if (res.ok) {
        setStatusMessage(`Imported "${res.skill.slug}" successfully.`);
        setImportText("");
        void refresh();
      } else {
        setStatusMessage(`Import rejected: ${res.error}`);
      }
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (input: { slug: string; enabled: boolean }) =>
      toggleSamSkillFn({ data: input }),
    onSuccess: () => void refresh(),
  });

  const duplicateMutation = useMutation({
    mutationFn: (skill: SamSkillDefinition) =>
      duplicateSamSkillFn({
        data: {
          sourceSlug: skill.slug,
          newSlug: `${skill.slug}-copy-${Date.now().toString().slice(-4)}`,
          newName: `${skill.name} (Copy)`,
        },
      }),
    onSuccess: (res) => {
      setStatusMessage(
        res.ok ? `Duplicated as "${res.skill.slug}".` : `Error: ${res.error}`,
      );
      void refresh();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (skillSlug: string) =>
      deleteSamSkillFn({ data: { slug: skillSlug } }),
    onSuccess: (res) => {
      setStatusMessage(
        res.deleted ? "Skill deleted." : (res.error ?? "Cannot delete skill."),
      );
      void refresh();
    },
  });

  const handleExport = async (skillSlug: string) => {
    const md = await exportSamSkillFn({ data: { slug: skillSlug } });
    if (!md) return;
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${skillSlug}.SKILL.md`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const skills = skillsQuery.data ?? [];

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">SAM Skills & Capabilities</h2>
          <p className="text-xs text-base-content/70">
            Create, import/export (
            <code className="rounded bg-base-200 px-1 py-0.5 font-mono text-[11px]">
              SKILL.md
            </code>
            ), review permissions, and execute reusable SEO workflows. Skills
            cannot override security or budgets.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-xs gap-1"
          onClick={() => setShowCreate((prev) => !prev)}
        >
          <Plus className="size-3" />
          New skill
        </button>
      </div>

      {statusMessage ? (
        <div role="status" className="alert alert-info py-2 text-xs">
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {showCreate ? (
        <section className="space-y-2 rounded-lg border border-base-300 bg-base-200/40 p-4">
          <h3 className="text-sm font-semibold">Create custom skill</h3>
          <div className="grid gap-2 md:grid-cols-2">
            <input
              aria-label="Skill slug"
              className="input input-sm"
              placeholder="slug (e.g. local-seo-brief)"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
            <input
              aria-label="Skill display name"
              className="input input-sm"
              placeholder="Display name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <input
            aria-label="Skill short description"
            className="input input-sm w-full"
            placeholder="Short description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <input
            aria-label="Skill allowed tools"
            className="input input-sm w-full"
            placeholder="Allowed tools (comma-separated)"
            value={allowedTools}
            onChange={(e) => setAllowedTools(e.target.value)}
          />
          <textarea
            aria-label="Skill workflow instructions"
            className="textarea textarea-sm h-28 w-full"
            placeholder="Markdown workflow instructions..."
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary btn-xs"
            disabled={!slug.trim() || !name.trim() || !instructions.trim()}
            onClick={() => createMutation.mutate()}
          >
            Save skill
          </button>
        </section>
      ) : null}

      <div className="space-y-3">
        {skills.map((skill) => (
          <SamSkillCard
            key={skill.id}
            skill={skill}
            isActive={activeSkillSlugs.includes(skill.slug)}
            onToggle={(enabled) =>
              toggleMutation.mutate({ slug: skill.slug, enabled })
            }
            onRun={() => onRunSkillInChat(skill.slug)}
            onPin={() => onToggleActiveSkill(skill.slug)}
            onDetails={() => setSelectedSkill(skill)}
            onDuplicate={() => duplicateMutation.mutate(skill)}
            onExport={() => void handleExport(skill.slug)}
            onDelete={() => deleteMutation.mutate(skill.slug)}
          />
        ))}
      </div>

      {selectedSkill ? (
        <section className="space-y-2 rounded-lg border border-base-300 bg-base-200/40 p-4 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">
              {selectedSkill.name} — Permissions & Stages
            </h3>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setSelectedSkill(null)}
            >
              Close
            </button>
          </div>
          <p>
            <strong>Required approvals:</strong>{" "}
            {selectedSkill.requiredApprovals.join(", ") || "None"}
          </p>
          <p>
            <strong>Stages:</strong>{" "}
            {selectedSkill.workflowStages.map((s) => s.title).join(" → ") ||
              "Custom instructions"}
          </p>
          <p>
            <strong>Versions saved:</strong> {selectedSkill.versions.length}
          </p>
        </section>
      ) : null}

      <section className="space-y-2 rounded-lg border border-base-300 bg-base-200/40 p-4">
        <div className="flex items-center gap-2">
          <Upload className="size-4 text-primary" />
          <h3 className="text-sm font-semibold">Import SKILL.md</h3>
        </div>
        <textarea
          aria-label="Import SKILL.md markdown"
          className="textarea textarea-sm h-24 w-full font-mono text-xs"
          placeholder="Paste SKILL.md with YAML frontmatter and Markdown instructions..."
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
        />
        <button
          type="button"
          className="btn btn-outline btn-xs"
          disabled={!importText.trim() || importMutation.isPending}
          onClick={() => importMutation.mutate()}
        >
          Validate & import
        </button>
      </section>

      <SamExternalMcpSummaryCard
        scope={
          projectId ? { kind: "project", projectId } : { kind: "standalone" }
        }
      />
    </div>
  );
}
