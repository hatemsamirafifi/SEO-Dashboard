// Phase 0 validation-only authorization policy for WordPress MCP Adapter's
// generic `execute-ability` wrapper.
//
// Proves that authorizing the outer `execute-ability` MCP tool MUST NOT
// authorize arbitrary underlying WordPress abilities. Does NOT modify
// production SAM files.

import { z } from "zod";

export const WORDPRESS_DEFAULT_WRAPPER_TOOLS = new Set([
  "mcp-adapter-discover-abilities",
  "mcp-adapter-get-ability-info",
  "mcp-adapter-execute-ability",
]);

export type AbilityPolicyDecision =
  | { allowed: true; abilityName: string; parameters: Record<string, unknown> }
  | { allowed: false; code: string; reason: string };

export type Phase0AbilityRule = {
  abilityName: string;
  effect: "read" | "write" | "admin";
  parameterSchema: z.ZodType<Record<string, unknown>>;
};

const OPAQUE_OR_NESTED_EXEC_PATTERNS = [
  /execute[-_]?ability/i,
  /eval|exec|shell|sql|query[-_]?db/i,
  /file[-_]?(write|edit|delete|put)/i,
  /plugin[-_]?(install|activate|deactivate|delete|update)/i,
  /theme[-_]?(install|activate|switch|delete|update)/i,
  /option[-_]?(update|set|delete)/i,
  /setting[-_]?(update|set|delete)/i,
  /user[-_]?(create|update|delete|role|promote)/i,
];

const EXECUTE_ABILITY_WRAPPER_SCHEMA = z
  .object({
    ability_name: z.string().trim().min(1).max(160),
    parameters: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export function createPhase0ReadOnlyAbilityPolicy(
  rules: readonly Phase0AbilityRule[],
) {
  const ruleMap = new Map<string, Phase0AbilityRule>();
  for (const rule of rules) {
    if (rule.effect === "read") {
      ruleMap.set(rule.abilityName, rule);
    }
  }

  return {
    evaluateToolCall(input: {
      toolName: string;
      args: unknown;
      source?: "chat" | "skill" | "workflow" | "direct_api";
      skillRequestedAbilities?: readonly string[];
      promptClaimedApproval?: boolean;
    }): AbilityPolicyDecision {
      // Prompt/skill metadata can NEVER widen the server-side read-only policy.
      void input.skillRequestedAbilities;
      void input.promptClaimedApproval;

      if (input.toolName === "mcp-adapter-discover-abilities") {
        return {
          allowed: true,
          abilityName: "mcp-adapter-discover-abilities",
          parameters: {},
        };
      }

      if (input.toolName === "mcp-adapter-get-ability-info") {
        const parsed = z
          .object({ ability_name: z.string().trim().min(1).max(160) })
          .strict()
          .safeParse(input.args);
        if (!parsed.success) {
          return {
            allowed: false,
            code: "INVALID_ARGUMENTS",
            reason: "get-ability-info requires a valid ability_name string.",
          };
        }
        return {
          allowed: true,
          abilityName: parsed.data.ability_name,
          parameters: { ability_name: parsed.data.ability_name },
        };
      }

      if (input.toolName !== "mcp-adapter-execute-ability") {
        return {
          allowed: false,
          code: "UNKNOWN_TOOL",
          reason: `Tool "${input.toolName}" is not in the Phase 0 read-only allowlist.`,
        };
      }

      const wrapped = EXECUTE_ABILITY_WRAPPER_SCHEMA.safeParse(input.args);
      if (!wrapped.success) {
        return {
          allowed: false,
          code: "INVALID_WRAPPER_ARGUMENTS",
          reason: "execute-ability requires { ability_name, parameters? }.",
        };
      }

      const { ability_name: abilityName, parameters = {} } = wrapped.data;

      if (OPAQUE_OR_NESTED_EXEC_PATTERNS.some((re) => re.test(abilityName))) {
        return {
          allowed: false,
          code: "FORBIDDEN_ABILITY_PATTERN",
          reason: `Ability "${abilityName}" matches a blocked nested/admin/code-execution pattern.`,
        };
      }

      // Also reject nested execute-ability payloads smuggled inside parameters.
      if (
        Object.hasOwn(parameters, "ability_name") ||
        Object.hasOwn(parameters, "__proto__") ||
        Object.hasOwn(parameters, "constructor")
      ) {
        return {
          allowed: false,
          code: "NESTED_EXECUTION_BLOCKED",
          reason:
            "Nested ability execution or prototype keys are rejected by policy.",
        };
      }

      const rule = ruleMap.get(abilityName);
      if (!rule) {
        return {
          allowed: false,
          code: "ABILITY_NOT_ALLOWLISTED",
          reason: `Ability "${abilityName}" is not in the Phase 0 read-only allowlist.`,
        };
      }

      const validatedParams = rule.parameterSchema.safeParse(parameters);
      if (!validatedParams.success) {
        return {
          allowed: false,
          code: "INVALID_ABILITY_ARGUMENTS",
          reason: `Arguments for "${abilityName}" failed schema validation.`,
        };
      }

      return {
        allowed: true,
        abilityName,
        parameters: validatedParams.data,
      };
    },
  };
}
