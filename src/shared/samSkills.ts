import { z } from "zod";

export const SAM_SKILL_FORMAT_VERSION = "sam-skill/v1";

export const samSkillInputFieldSchema = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(
      /^[a-zA-Z][a-zA-Z0-9_]*$/,
      "Input key must be alphanumeric/underscore",
    ),
  label: z.string().trim().min(1).max(120),
  type: z.enum(["string", "url", "number", "boolean", "string_list", "select"]),
  required: z.boolean().default(false),
  description: z.string().max(300).default(""),
  defaultValue: z
    .union([z.string(), z.number(), z.boolean(), z.array(z.string())])
    .optional(),
  options: z.array(z.string().max(80)).max(20).optional(),
});
export type SamSkillInputField = z.infer<typeof samSkillInputFieldSchema>;

export const samSkillWorkflowStageSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  description: z.string().max(400).default(""),
  optional: z.boolean().default(false),
});
export type SamSkillWorkflowStage = z.infer<typeof samSkillWorkflowStageSchema>;

export const samSkillVersionSnapshotSchema = z.object({
  version: z.string().min(1).max(32),
  instructions: z.string(),
  description: z.string(),
  allowedTools: z.array(z.string()),
  updatedAt: z.string(),
  note: z.string().max(200).optional(),
});
export type SamSkillVersionSnapshot = z.infer<
  typeof samSkillVersionSnapshotSchema
>;

export const samSkillDefinitionSchema = z.object({
  formatVersion: z
    .literal(SAM_SKILL_FORMAT_VERSION)
    .default(SAM_SKILL_FORMAT_VERSION),
  id: z.string().min(1).max(100),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(
      /^[a-z0-9][a-z0-9-]*$/,
      "Slug must be lowercase letters, numbers, hyphens",
    ),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(600),
  version: z.string().trim().min(1).max(32).default("1.0.0"),
  languages: z
    .array(z.enum(["ar", "en"]))
    .min(1)
    .default(["en", "ar"]),
  activationTriggers: z
    .array(z.string().trim().min(1).max(100))
    .max(30)
    .default([]),
  inputSchema: z.array(samSkillInputFieldSchema).max(30).default([]),
  requiredCapabilities: z.array(z.string().max(100)).max(40).default([]),
  optionalCapabilities: z.array(z.string().max(100)).max(40).default([]),
  allowedTools: z.array(z.string().max(100)).max(80).default([]),
  workflowStages: z.array(samSkillWorkflowStageSchema).max(20).default([]),
  instructions: z.string().min(1).max(40_000),
  outputSchema: z.array(z.string().max(160)).max(30).default([]),
  qualityChecks: z.array(z.string().max(240)).max(30).default([]),
  evidenceRequirements: z.array(z.string().max(240)).max(30).default([]),
  executionRestrictions: z.array(z.string().max(240)).max(20).default([]),
  budgetPolicy: z
    .enum(["free_first", "cache_only", "require_approval_for_paid"])
    .default("free_first"),
  requiredApprovals: z.array(z.string().max(120)).max(15).default([]),
  enabled: z.boolean().default(true),
  builtin: z.boolean().default(false),
  origin: z.enum(["builtin", "user", "imported"]).default("user"),
  organizationId: z.string().nullable().default(null),
  versions: z.array(samSkillVersionSnapshotSchema).max(30).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SamSkillDefinition = z.infer<typeof samSkillDefinitionSchema>;

export const saveSamSkillInputSchema = samSkillDefinitionSchema
  .omit({
    id: true,
    builtin: true,
    origin: true,
    organizationId: true,
    versions: true,
    createdAt: true,
    updatedAt: true,
  })
  .extend({
    id: z.string().min(1).max(100).optional(),
    versionNote: z.string().max(200).optional(),
  });
export type SaveSamSkillInput = z.infer<typeof saveSamSkillInputSchema>;

export type SamSkillSecurityReport = {
  safe: boolean;
  warnings: string[];
  blockedReasons: string[];
  rejectedTools: string[];
};
