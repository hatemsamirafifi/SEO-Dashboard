import humanFirstSeoWriterMarkdown from "./builtin/human-first-seo-writer/SKILL.md?raw";
import type { SamSkillDefinition } from "@/shared/samSkills";
import { parseSamSkillMarkdown } from "./samSkillParser";

let cachedBuiltins: SamSkillDefinition[] | null = null;

export function getBuiltinSamSkills(): SamSkillDefinition[] {
  if (cachedBuiltins) return cachedBuiltins;
  const parsed = parseSamSkillMarkdown(humanFirstSeoWriterMarkdown, {
    id: "builtin:human-first-seo-writer",
    builtin: true,
    origin: "builtin",
    organizationId: null,
  });
  if (!parsed.ok) {
    throw new Error(
      `Built-in skill human-first-seo-writer failed validation: ${parsed.error}`,
    );
  }
  cachedBuiltins = [parsed.skill];
  return cachedBuiltins;
}

export function getBuiltinSkillMarkdown(slug: string): string | null {
  if (slug === "human-first-seo-writer") return humanFirstSeoWriterMarkdown;
  return null;
}
