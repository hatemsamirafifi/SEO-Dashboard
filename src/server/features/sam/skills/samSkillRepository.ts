import { z } from "zod";
import {
  samSkillDefinitionSchema,
  type SamSkillDefinition,
  type SaveSamSkillInput,
} from "@/shared/samSkills";
import type { SamKvNamespace } from "../samKvBinding";
import { getBuiltinSamSkills } from "./builtinSkills";
import {
  parseSamSkillMarkdown,
  serializeSamSkillToMarkdown,
  validateSamSkillSecurity,
} from "./samSkillParser";

const memoryMap = new Map<string, string>();
const memoryKv: SamKvNamespace = {
  get: (key) => Promise.resolve(memoryMap.get(key) ?? null),
  put: (key, value) => {
    memoryMap.set(key, value);
    return Promise.resolve();
  },
  delete: (key) => {
    memoryMap.delete(key);
    return Promise.resolve();
  },
};

export function resetSamSkillMemoryStoreForTests(): void {
  memoryMap.clear();
}

const kvKey = (orgId: string) => `sam3:skills:${orgId}`;

async function readOrgSkills(
  organizationId: string,
  env?: { KV?: SamKvNamespace },
): Promise<SamSkillDefinition[]> {
  const raw = await (env?.KV ?? memoryKv).get(kvKey(organizationId));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const results: SamSkillDefinition[] = [];
    for (const item of parsed) {
      const checked = samSkillDefinitionSchema.safeParse(item);
      if (checked.success && checked.data.organizationId === organizationId) {
        results.push(checked.data);
      }
    }
    return results;
  } catch {
    return [];
  }
}

async function writeOrgSkills(
  organizationId: string,
  skills: SamSkillDefinition[],
  env?: { KV?: SamKvNamespace },
): Promise<void> {
  await (env?.KV ?? memoryKv).put(
    kvKey(organizationId),
    JSON.stringify(skills),
  );
}

export async function listSamSkills(
  organizationId: string,
  env?: { KV?: SamKvNamespace },
): Promise<SamSkillDefinition[]> {
  const builtins = getBuiltinSamSkills();
  const custom = await readOrgSkills(organizationId, env);
  const disabledBuiltins = new Set(
    custom.filter((s) => s.slug.startsWith("override:")).map((s) => s.slug),
  );
  const mergedBuiltins = builtins.map((builtin) => {
    const override = custom.find(
      (s) =>
        s.id === `override:${builtin.slug}` ||
        (s.slug === builtin.slug && !s.builtin),
    );
    if (override) return override;
    if (disabledBuiltins.has(`override:${builtin.slug}`)) {
      return { ...builtin, enabled: false };
    }
    return builtin;
  });
  const builtinSlugs = new Set(builtins.map((b) => b.slug));
  const userSkills = custom.filter((s) => !builtinSlugs.has(s.slug));
  return [...mergedBuiltins, ...userSkills];
}

export async function getSamSkillBySlug(
  organizationId: string,
  slug: string,
  env?: { KV?: SamKvNamespace },
): Promise<SamSkillDefinition | null> {
  const all = await listSamSkills(organizationId, env);
  return all.find((skill) => skill.slug === slug) ?? null;
}

export async function saveSamSkill(input: {
  organizationId: string;
  skill: SaveSamSkillInput;
  env?: { KV?: SamKvNamespace };
  expectedUpdatedAt?: string;
}): Promise<
  | { ok: true; skill: SamSkillDefinition }
  | { ok: false; error: string; conflict?: boolean }
> {
  const security = validateSamSkillSecurity({
    instructions: input.skill.instructions,
    allowedTools: input.skill.allowedTools,
    description: input.skill.description,
  });
  if (!security.safe) {
    return { ok: false, error: security.blockedReasons.join(" ") };
  }

  const orgSkills = await readOrgSkills(input.organizationId, input.env);
  const existingIdx = orgSkills.findIndex(
    (item) =>
      (input.skill.id && item.id === input.skill.id) ||
      item.slug === input.skill.slug,
  );
  const existing = existingIdx >= 0 ? orgSkills[existingIdx] : undefined;
  if (
    existing &&
    input.expectedUpdatedAt !== undefined &&
    existing.updatedAt !== input.expectedUpdatedAt
  ) {
    return {
      ok: false,
      error: "Conflict: skill was modified concurrently. Reload and retry.",
      conflict: true,
    };
  }
  const now = new Date().toISOString();

  const versions = existing
    ? [
        {
          version: existing.version,
          instructions: existing.instructions,
          description: existing.description,
          allowedTools: existing.allowedTools,
          updatedAt: existing.updatedAt,
          note: input.skill.versionNote,
        },
        ...existing.versions,
      ].slice(0, 30)
    : [];

  const next: SamSkillDefinition = {
    formatVersion: "sam-skill/v1",
    id: existing?.id ?? input.skill.id ?? `skill_${crypto.randomUUID()}`,
    slug: input.skill.slug,
    name: input.skill.name,
    description: input.skill.description,
    version: input.skill.version,
    languages: input.skill.languages,
    activationTriggers: input.skill.activationTriggers,
    inputSchema: input.skill.inputSchema,
    requiredCapabilities: input.skill.requiredCapabilities,
    optionalCapabilities: input.skill.optionalCapabilities,
    allowedTools: input.skill.allowedTools.filter(
      (name) => !security.rejectedTools.includes(name),
    ),
    workflowStages: input.skill.workflowStages,
    instructions: input.skill.instructions,
    outputSchema: input.skill.outputSchema,
    qualityChecks: input.skill.qualityChecks,
    evidenceRequirements: input.skill.evidenceRequirements,
    executionRestrictions: input.skill.executionRestrictions,
    budgetPolicy: input.skill.budgetPolicy,
    requiredApprovals: input.skill.requiredApprovals,
    enabled: input.skill.enabled,
    builtin: false,
    origin: existing?.origin ?? "user",
    organizationId: input.organizationId,
    versions,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  if (existingIdx >= 0) {
    orgSkills[existingIdx] = next;
  } else {
    orgSkills.push(next);
  }
  await writeOrgSkills(input.organizationId, orgSkills, input.env);
  return { ok: true, skill: next };
}

export async function toggleSamSkill(input: {
  organizationId: string;
  slug: string;
  enabled: boolean;
  env?: { KV?: SamKvNamespace };
}): Promise<SamSkillDefinition | null> {
  const target = await getSamSkillBySlug(
    input.organizationId,
    input.slug,
    input.env,
  );
  if (!target) return null;
  const saved = await saveSamSkill({
    organizationId: input.organizationId,
    skill: {
      ...target,
      id: target.builtin ? undefined : target.id,
      enabled: input.enabled,
      versionNote: input.enabled ? "Enabled" : "Disabled",
    },
    env: input.env,
  });
  return saved.ok ? saved.skill : null;
}

export async function duplicateSamSkill(input: {
  organizationId: string;
  sourceSlug: string;
  newSlug: string;
  newName: string;
  env?: { KV?: SamKvNamespace };
}): Promise<
  { ok: true; skill: SamSkillDefinition } | { ok: false; error: string }
> {
  const source = await getSamSkillBySlug(
    input.organizationId,
    input.sourceSlug,
    input.env,
  );
  if (!source) return { ok: false, error: "Source skill not found." };
  return saveSamSkill({
    organizationId: input.organizationId,
    skill: {
      ...source,
      id: undefined,
      slug: input.newSlug,
      name: input.newName,
      version: "1.0.0",
      enabled: true,
      versionNote: `Duplicated from ${source.slug}`,
    },
    env: input.env,
  });
}

export async function deleteSamSkill(input: {
  organizationId: string;
  slug: string;
  env?: { KV?: SamKvNamespace };
}): Promise<{ deleted: boolean; error?: string }> {
  const isBuiltin = getBuiltinSamSkills().some((b) => b.slug === input.slug);
  const orgSkills = await readOrgSkills(input.organizationId, input.env);
  const filtered = orgSkills.filter((item) => item.slug !== input.slug);
  if (filtered.length === orgSkills.length) {
    return isBuiltin
      ? {
          deleted: false,
          error: "Built-in skills cannot be deleted; disable instead.",
        }
      : { deleted: false, error: "Skill not found." };
  }
  await writeOrgSkills(input.organizationId, filtered, input.env);
  return { deleted: true };
}

export async function importSamSkillFromMarkdown(input: {
  organizationId: string;
  markdown: string;
  env?: { KV?: SamKvNamespace };
}): Promise<
  { ok: true; skill: SamSkillDefinition } | { ok: false; error: string }
> {
  const parsed = parseSamSkillMarkdown(input.markdown, {
    builtin: false,
    origin: "imported",
    organizationId: input.organizationId,
  });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return saveSamSkill({
    organizationId: input.organizationId,
    skill: {
      ...parsed.skill,
      id: undefined,
      versionNote: "Imported from SKILL.md",
    },
    env: input.env,
  });
}

export async function exportSamSkillToMarkdown(input: {
  organizationId: string;
  slug: string;
  env?: { KV?: SamKvNamespace };
}): Promise<string | null> {
  const skill = await getSamSkillBySlug(
    input.organizationId,
    input.slug,
    input.env,
  );
  if (!skill) return null;
  return serializeSamSkillToMarkdown(skill);
}

const samSkillsBackupSchema = z.object({
  formatVersion: z.literal("sam-skills-backup/v1"),
  exportedAt: z.string(),
  organizationId: z.string(),
  skills: z.array(samSkillDefinitionSchema),
});

export type SamSkillsBackup = {
  formatVersion: "sam-skills-backup/v1";
  exportedAt: string;
  organizationId: string;
  skills: SamSkillDefinition[];
};

export async function exportSamSkillsBackup(
  organizationId: string,
  env?: { KV?: SamKvNamespace },
): Promise<SamSkillsBackup> {
  const skills = await readOrgSkills(organizationId, env);
  return {
    formatVersion: "sam-skills-backup/v1",
    exportedAt: new Date().toISOString(),
    organizationId,
    skills,
  };
}

export async function restoreSamSkillsBackup(input: {
  organizationId: string;
  backup: unknown;
  env?: { KV?: SamKvNamespace };
}): Promise<
  { ok: true; restoredCount: number } | { ok: false; error: string }
> {
  const parsed = samSkillsBackupSchema.safeParse(input.backup);
  if (!parsed.success) {
    return { ok: false, error: "Invalid SAM skills backup format." };
  }
  if (parsed.data.organizationId !== input.organizationId) {
    return {
      ok: false,
      error: "Conflict: backup belongs to a different organization.",
    };
  }
  const restored: SamSkillDefinition[] = [];
  for (const skill of parsed.data.skills) {
    if (skill.organizationId !== input.organizationId) {
      return {
        ok: false,
        error: `Skill "${skill.slug}" does not belong to this organization.`,
      };
    }
    const security = validateSamSkillSecurity({
      instructions: skill.instructions,
      allowedTools: skill.allowedTools,
      description: skill.description,
    });
    if (!security.safe) {
      return {
        ok: false,
        error: `Skill "${skill.slug}" rejected: ${security.blockedReasons.join(" ")}`,
      };
    }
    restored.push({
      ...skill,
      builtin: false,
      allowedTools: skill.allowedTools.filter(
        (name) => !security.rejectedTools.includes(name),
      ),
    });
  }
  await writeOrgSkills(input.organizationId, restored, input.env);
  return { ok: true, restoredCount: restored.length };
}
