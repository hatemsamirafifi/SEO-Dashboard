import humanFirstSeoWriterMarkdown from "./builtin/human-first-seo-writer/SKILL.md?raw";
import wordpressDraftWorkflowMarkdown from "./builtin/wordpress-draft-workflow/SKILL.md?raw";
import wordpressSeoReadAuditMarkdown from "./builtin/wordpress-seo-read-audit/SKILL.md?raw";
import type { SamSkillDefinition } from "@/shared/samSkills";
import { parseSamSkillMarkdown } from "./samSkillParser";

let cachedBuiltins: SamSkillDefinition[] | null = null;
const builtinMarkdown = new Map([
  ["human-first-seo-writer", humanFirstSeoWriterMarkdown],
  ["wordpress-seo-read-audit", wordpressSeoReadAuditMarkdown],
  ["wordpress-draft-workflow", wordpressDraftWorkflowMarkdown],
]);

export function getBuiltinSamSkills(): SamSkillDefinition[] {
  if (cachedBuiltins) return cachedBuiltins;
  cachedBuiltins = Array.from(builtinMarkdown, ([slug, markdown]) => {
    const parsed = parseSamSkillMarkdown(markdown, {
      id: `builtin:${slug}`,
      builtin: true,
      origin: "builtin",
      organizationId: null,
    });
    if (!parsed.ok) {
      throw new Error(
        `Built-in skill ${slug} failed validation: ${parsed.error}`,
      );
    }
    return parsed.skill;
  });
  return cachedBuiltins;
}

export function getBuiltinSkillMarkdown(slug: string): string | null {
  return builtinMarkdown.get(slug) ?? null;
}
