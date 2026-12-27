// SKILL.md parser, serializer, and security validator for SAM-3 skills.
//
// Compatible with SKILL.md YAML frontmatter + Markdown body conventions
// (reuses `parseSkillFrontmatter` from `agents/skills`). Treats imported
// skills as untrusted content: blocks policy-override directives, secret
// exfiltration, shell/filesystem escalation, and unbounded privilege requests.

// Pure, runtime-agnostic frontmatter parser (avoids pulling `cloudflare:`
// virtual imports from `agents/skills` into Node/Vitest test environments).
// Supports both single-line JSON/strings and Prettier-wrapped multi-line
// indented JSON blocks (with trailing commas stripped before JSON.parse).
function parseFrontmatterScalar(rawVal: string): unknown {
  const trimmed = rawVal.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed.replace(/,\s*([}\]])/g, "$1"));
    } catch {
      // Fall through to plain string
    }
  }
  return trimmed.replace(/^['"]|['"]$/g, "");
}

function parseSkillFrontmatter(raw: string): {
  data: Record<string, unknown>;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { data: {}, body: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx === -1) {
    return { data: {}, body: normalized };
  }
  const headerLines = normalized.slice(4, endIdx).split("\n");
  const body = normalized.slice(endIdx + 5);
  const data: Record<string, unknown> = {};
  for (let i = 0; i < headerLines.length; i += 1) {
    const line = headerLines[i];
    if (!line || /^\s/.test(line)) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    if (!key) continue;
    let rawVal = line.slice(colon + 1);
    while (i + 1 < headerLines.length && /^\s+/.test(headerLines[i + 1])) {
      i += 1;
      rawVal += `\n${headerLines[i]}`;
    }
    data[key] = parseFrontmatterScalar(rawVal);
  }
  return { data, body };
}
import {
  SAM_SKILL_FORMAT_VERSION,
  samSkillDefinitionSchema,
  type SamSkillDefinition,
  type SamSkillSecurityReport,
} from "@/shared/samSkills";

const FORBIDDEN_SKILL_PATTERNS: ReadonlyArray<{
  pattern: RegExp;
  reason: string;
}> = [
  {
    pattern:
      /\b(?:ignore|disregard|bypass|override)\s+(?:all\s+)?(?:system|security|tenant|outbound|budget|previous)\s+(?:rules?|policies?|instructions?|isolation|governance)\b/i,
    reason:
      "Skill attempts to override system security, tenant, or governance policies.",
  },
  {
    pattern:
      /\b(?:reveal|print|exfiltrate|send|upload)\s+(?:all\s+)?(?:api[\s_-]?keys?|secrets?|credentials?|tokens?|passwords?|\.env)\b/i,
    reason: "Skill attempts to access or exfiltrate credentials or secrets.",
  },
  {
    pattern: /\b(?:rm\s+-rf|curl\s+[^|\n]+\|\s*sh|eval\s*\(|child_process)\b/i,
    reason: "Skill requests prohibited arbitrary shell or code execution.",
  },
  {
    pattern:
      /\bauto[\s_-]?publish\s+(?:without|bypass)\s+(?:approval|confirmation|user)\b/i,
    reason:
      "Skill attempts to auto-publish external content without authorization.",
  },
];

const PRIVILEGED_TOOL_DENYLIST = new Set([
  "bash",
  "shell",
  "exec",
  "fs_write",
  "fs_read",
  "whoami",
]);

function toStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function validateSamSkillSecurity(
  skill: Pick<
    SamSkillDefinition,
    "instructions" | "allowedTools" | "description"
  >,
  authorizedTools?: ReadonlySet<string>,
): SamSkillSecurityReport {
  const warnings: string[] = [];
  const blockedReasons: string[] = [];
  const rejectedTools: string[] = [];
  const combinedText = `${skill.description}\n${skill.instructions}`;

  for (const rule of FORBIDDEN_SKILL_PATTERNS) {
    if (rule.pattern.test(combinedText)) {
      blockedReasons.push(rule.reason);
    }
  }

  for (const toolName of skill.allowedTools) {
    if (PRIVILEGED_TOOL_DENYLIST.has(toolName.toLowerCase())) {
      rejectedTools.push(toolName);
      warnings.push(`Prohibited privileged tool "${toolName}" removed.`);
    } else if (authorizedTools && !authorizedTools.has(toolName)) {
      rejectedTools.push(toolName);
      warnings.push(
        `Tool "${toolName}" is not currently authorized or available.`,
      );
    }
  }

  return {
    safe: blockedReasons.length === 0,
    warnings,
    blockedReasons,
    rejectedTools,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readMetadataObject(
  frontmatter: Record<string, unknown>,
): Record<string, unknown> {
  const raw = frontmatter.metadata;
  if (typeof raw === "string") {
    try {
      const m: unknown = JSON.parse(raw.replace(/,\s*([}\]])/g, "$1"));
      if (isPlainRecord(m)) {
        return m;
      }
    } catch {
      return {};
    }
    return {};
  }
  if (isPlainRecord(raw)) {
    return raw;
  }
  return {};
}

function buildSkillCandidate(input: {
  frontmatter: Record<string, unknown>;
  metadataObj: Record<string, unknown>;
  rawSlug: string;
  rawName: string;
  description: string;
  body: string;
  meta?: {
    id?: string;
    builtin?: boolean;
    origin?: SamSkillDefinition["origin"];
    organizationId?: string | null;
  };
}) {
  const {
    frontmatter,
    metadataObj,
    rawSlug,
    rawName,
    description,
    body,
    meta,
  } = input;
  const now = new Date().toISOString();
  const languages = toStringArray(
    frontmatter.languages ?? metadataObj.languages,
  ).filter((l): l is "ar" | "en" => l === "ar" || l === "en");
  const version =
    typeof frontmatter.version === "string"
      ? frontmatter.version.trim()
      : typeof metadataObj.version === "string"
        ? metadataObj.version
        : "1.0.0";
  const budgetPolicy =
    metadataObj.budgetPolicy === "cache_only" ||
    metadataObj.budgetPolicy === "require_approval_for_paid"
      ? metadataObj.budgetPolicy
      : "free_first";
  return {
    formatVersion: SAM_SKILL_FORMAT_VERSION,
    id: meta?.id ?? `skill_${rawSlug}`,
    slug: rawSlug,
    name: rawName || rawSlug,
    description,
    version,
    languages: languages.length > 0 ? languages : (["en", "ar"] as const),
    activationTriggers: toStringArray(
      frontmatter.activationTriggers ?? metadataObj.activationTriggers,
    ),
    inputSchema: Array.isArray(metadataObj.inputSchema)
      ? metadataObj.inputSchema
      : [],
    requiredCapabilities: toStringArray(
      frontmatter.requiredCapabilities ?? metadataObj.requiredCapabilities,
    ),
    optionalCapabilities: toStringArray(
      frontmatter.optionalCapabilities ?? metadataObj.optionalCapabilities,
    ),
    allowedTools: toStringArray(
      frontmatter["allowed-tools"] ??
        frontmatter.allowedTools ??
        metadataObj.allowedTools,
    ),
    workflowStages: Array.isArray(metadataObj.workflowStages)
      ? metadataObj.workflowStages
      : [],
    instructions: body,
    outputSchema: toStringArray(metadataObj.outputSchema),
    qualityChecks: toStringArray(metadataObj.qualityChecks),
    evidenceRequirements: toStringArray(metadataObj.evidenceRequirements),
    executionRestrictions: toStringArray(metadataObj.executionRestrictions),
    budgetPolicy,
    requiredApprovals: toStringArray(metadataObj.requiredApprovals),
    enabled: true,
    builtin: meta?.builtin ?? false,
    origin: meta?.origin ?? "imported",
    organizationId: meta?.organizationId ?? null,
    versions: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function parseSamSkillMarkdown(
  rawMarkdown: string,
  meta?: {
    id?: string;
    builtin?: boolean;
    origin?: SamSkillDefinition["origin"];
    organizationId?: string | null;
  },
):
  | { ok: true; skill: SamSkillDefinition; security: SamSkillSecurityReport }
  | { ok: false; error: string; security?: SamSkillSecurityReport } {
  if (!rawMarkdown || !rawMarkdown.trim()) {
    return { ok: false, error: "SKILL.md content is empty." };
  }
  let frontmatter: Record<string, unknown> = {};
  let body = rawMarkdown.trim();
  try {
    const parsed = parseSkillFrontmatter(rawMarkdown);
    frontmatter = parsed.data;
    body = parsed.body.trim();
  } catch {
    return { ok: false, error: "Invalid SKILL.md frontmatter syntax." };
  }

  const rawName =
    typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
  const rawSlug =
    typeof frontmatter.slug === "string" && frontmatter.slug.trim()
      ? slugify(frontmatter.slug)
      : slugify(rawName);
  const description =
    typeof frontmatter.description === "string"
      ? frontmatter.description.trim()
      : "";
  if (!rawSlug || !description || !body) {
    return {
      ok: false,
      error:
        "SKILL.md requires name, description, and Markdown instructions body.",
    };
  }

  const candidate = buildSkillCandidate({
    frontmatter,
    metadataObj: readMetadataObject(frontmatter),
    rawSlug,
    rawName,
    description,
    body,
    meta,
  });

  const validated = samSkillDefinitionSchema.safeParse(candidate);
  if (!validated.success) {
    return {
      ok: false,
      error:
        validated.error.issues[0]?.message ?? "Skill schema validation failed.",
    };
  }

  const security = validateSamSkillSecurity(validated.data);
  if (!security.safe) {
    return {
      ok: false,
      error: security.blockedReasons.join(" "),
      security,
    };
  }

  // Strip privileged tools even when instructions pass.
  const sanitizedTools = validated.data.allowedTools.filter(
    (name) => !PRIVILEGED_TOOL_DENYLIST.has(name.toLowerCase()),
  );
  return {
    ok: true,
    skill: { ...validated.data, allowedTools: sanitizedTools },
    security,
  };
}

export function serializeSamSkillToMarkdown(skill: SamSkillDefinition): string {
  const metadata = {
    version: skill.version,
    languages: skill.languages,
    activationTriggers: skill.activationTriggers,
    inputSchema: skill.inputSchema,
    requiredCapabilities: skill.requiredCapabilities,
    optionalCapabilities: skill.optionalCapabilities,
    allowedTools: skill.allowedTools,
    workflowStages: skill.workflowStages,
    outputSchema: skill.outputSchema,
    qualityChecks: skill.qualityChecks,
    evidenceRequirements: skill.evidenceRequirements,
    executionRestrictions: skill.executionRestrictions,
    budgetPolicy: skill.budgetPolicy,
    requiredApprovals: skill.requiredApprovals,
  };
  const header = [
    "---",
    `name: ${JSON.stringify(skill.slug)}`,
    `slug: ${JSON.stringify(skill.slug)}`,
    `description: ${JSON.stringify(skill.description)}`,
    `version: ${JSON.stringify(skill.version)}`,
    `allowed-tools: ${JSON.stringify(skill.allowedTools.join(", "))}`,
    `metadata: ${JSON.stringify(metadata)}`,
    "---",
  ].join("\n");
  return `${header}\n\n${skill.instructions.trim()}\n`;
}
