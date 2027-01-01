import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { z } from "zod";

export const MAX_SCHEMA_BYTES = 65_536;
export const MAX_SCHEMA_DEPTH = 12;
export const MAX_SCHEMA_NODES = 2_000;

export type RemoteJsonSchemaOptions = {
  maxBytes?: number;
  maxDepth?: number;
  maxNodes?: number;
};

type SchemaValidationFailure = {
  valid: false;
  errorCode: "INVALID_TOOL_SCHEMA";
  message: string;
};

export type RemoteJsonSchemaValidation =
  | { valid: true; schema: Record<string, unknown> }
  | SchemaValidationFailure;

export type ExternalMcpToolValidation =
  | { valid: true; data: unknown }
  | SchemaValidationFailure
  | { valid: false; errorCode: "INVALID_TOOL_INPUT"; message: string };

const validator = new CfWorkerJsonSchemaValidator({ draft: "2020-12" });

function isJsonObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function canonicalizeJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${Array.from(value, (item: unknown) => canonicalizeJson(item)).join(",")}]`;
  }
  if (isJsonObject(value)) {
    const entries = Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return JSON.stringify(value);
  }
  throw new Error("Expected a JSON value.");
}

export async function computeSchemaFingerprint(
  schema: unknown,
): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalizeJson(schema));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function invalidSchema(message: string): SchemaValidationFailure {
  return { valid: false, errorCode: "INVALID_TOOL_SCHEMA", message };
}

const schemaType = z.enum([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);
const uniqueStrings = z
  .array(z.string())
  .refine((items) => new Set(items).size === items.length);
const subschema = z.union([
  z.boolean(),
  z.custom<Record<string, unknown>>(isJsonObject),
]);
const subschemaMap = z.record(z.string(), subschema);
const subschemaList = z.array(subschema).min(1);
const count = z.number().int().nonnegative();

const singleSubschemas = [
  "additionalProperties",
  "propertyNames",
  "unevaluatedProperties",
  "additionalItems",
  "contains",
  "unevaluatedItems",
  "not",
  "if",
  "then",
  "else",
] as const;
const subschemaMaps = [
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
] as const;
const subschemaLists = ["allOf", "anyOf", "oneOf", "prefixItems"] as const;

// The Workers validator interprets a schema without checking keyword shapes.
const schemaKeywords = z.object({
  type: z
    .union([
      schemaType,
      z
        .array(schemaType)
        .min(1)
        .refine((items) => new Set(items).size === items.length),
    ])
    .optional(),
  required: uniqueStrings.optional(),
  enum: z.array(z.unknown()).min(1).optional(),
  $id: z.string().optional(),
  id: z.string().optional(),
  $anchor: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_.-]*$/)
    .optional(),
  $schema: z
    .string()
    .regex(
      /^https?:\/\/json-schema\.org\/(?:draft\/2020-12\/schema|draft-07\/schema)#?$/,
    )
    .optional(),
  pattern: z.string().optional(),
  format: z.string().optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  exclusiveMinimum: z.number().optional(),
  exclusiveMaximum: z.number().optional(),
  multipleOf: z.number().positive().optional(),
  minLength: count.optional(),
  maxLength: count.optional(),
  minItems: count.optional(),
  maxItems: count.optional(),
  minContains: count.optional(),
  maxContains: count.optional(),
  minProperties: count.optional(),
  maxProperties: count.optional(),
  uniqueItems: z.boolean().optional(),
  dependentRequired: z.record(z.string(), uniqueStrings).optional(),
  dependencies: z
    .record(z.string(), z.union([uniqueStrings, subschema]))
    .optional(),
  items: z.union([subschema, subschemaList]).optional(),
  additionalProperties: subschema.optional(),
  propertyNames: subschema.optional(),
  unevaluatedProperties: subschema.optional(),
  additionalItems: subschema.optional(),
  contains: subschema.optional(),
  unevaluatedItems: subschema.optional(),
  not: subschema.optional(),
  if: subschema.optional(),
  // eslint-disable-next-line unicorn/no-thenable -- JSON Schema conditional keyword
  then: subschema.optional(),
  else: subschema.optional(),
  properties: subschemaMap.optional(),
  patternProperties: subschemaMap.optional(),
  $defs: subschemaMap.optional(),
  definitions: subschemaMap.optional(),
  dependentSchemas: subschemaMap.optional(),
  allOf: subschemaList.optional(),
  anyOf: subschemaList.optional(),
  oneOf: subschemaList.optional(),
  prefixItems: subschemaList.optional(),
});

function pointerSegment(key: string): string {
  return encodeURI(key.replaceAll("~", "~0").replaceAll("/", "~1"));
}

function collectSubschemas(root: Record<string, unknown>): void {
  const edges = new Map<string, string[]>();
  function visit(value: boolean | Record<string, unknown>, path: string): void {
    const targets: string[] = [];
    edges.set(path, targets);
    if (typeof value === "boolean") return;
    const parsed = schemaKeywords.safeParse(value);
    if (!parsed.success) throw new Error("Invalid JSON Schema keyword.");
    if (
      path !== "#" &&
      (value.$id !== undefined ||
        value.id !== undefined ||
        value.$schema !== undefined)
    ) {
      throw new Error("Nested JSON Schema resources are unsupported.");
    }
    const keywords = parsed.data;
    const reference = value.$ref;
    if (typeof reference === "string") targets.push(reference);
    if (keywords.pattern !== undefined) RegExp(keywords.pattern, "u");
    for (const key of Object.keys(keywords.patternProperties ?? {}))
      RegExp(key, "u");

    for (const key of singleSubschemas) {
      const child = keywords[key];
      if (child === undefined) continue;
      const childPath = `${path}/${key}`;
      if (key === "not" || key === "if" || key === "then" || key === "else")
        targets.push(childPath);
      visit(child, childPath);
    }
    for (const key of subschemaMaps) {
      for (const [name, child] of Object.entries(keywords[key] ?? {})) {
        const childPath = `${path}/${key}/${pointerSegment(name)}`;
        if (key === "dependentSchemas") targets.push(childPath);
        visit(child, childPath);
      }
    }
    for (const key of subschemaLists) {
      keywords[key]?.forEach((child, index) => {
        const childPath = `${path}/${key}/${index}`;
        if (key !== "prefixItems") targets.push(childPath);
        visit(child, childPath);
      });
    }
    if (Array.isArray(keywords.items)) {
      keywords.items.forEach((child, index) =>
        visit(child, `${path}/items/${index}`),
      );
    } else if (keywords.items !== undefined) {
      visit(keywords.items, `${path}/items`);
    }
    for (const [name, child] of Object.entries(keywords.dependencies ?? {})) {
      if (Array.isArray(child)) continue;
      const childPath = `${path}/dependencies/${pointerSegment(name)}`;
      targets.push(childPath);
      visit(child, childPath);
    }
  }

  visit(root, "#");
  // References and applicators must make progress through the instance.
  // Recursion through properties/items is allowed because it visits child data.
  const active = new Set<string>();
  const costs = new Map<string, number>();
  function check(path: string): number {
    const known = costs.get(path);
    if (known !== undefined) return known;
    const targets = edges.get(path);
    if (!targets) throw new Error("Unresolved local JSON Schema reference.");
    if (active.has(path))
      throw new Error("JSON Schema contains an unbounded reference cycle.");
    active.add(path);
    const cost = targets.reduce((total, target) => total + check(target), 1);
    if (cost > MAX_SCHEMA_NODES)
      throw new Error("JSON Schema reference expansion exceeds its limit.");
    active.delete(path);
    costs.set(path, cost);
    return cost;
  }
  for (const path of edges.keys()) check(path);
}

function copyJson(serialized: string): unknown {
  // cfworker tests required properties with `in` and annotates schemas while
  // compiling. Null prototypes keep inherited names out of both operations.
  return JSON.parse(serialized, (_key: string, value: unknown) => {
    if (isJsonObject(value)) Object.setPrototypeOf(value, null);
    return value;
  });
}

function prepareSchema(
  rawSchema: unknown,
  opts: RemoteJsonSchemaOptions,
): RemoteJsonSchemaValidation {
  if (!isJsonObject(rawSchema))
    return invalidSchema("Expected a JSON Schema object.");
  let nodes = 0;
  const maxDepth = Math.min(
    opts.maxDepth ?? MAX_SCHEMA_DEPTH,
    MAX_SCHEMA_DEPTH,
  );
  const maxNodes = Math.min(
    opts.maxNodes ?? MAX_SCHEMA_NODES,
    MAX_SCHEMA_NODES,
  );
  const maxBytes = Math.min(
    opts.maxBytes ?? MAX_SCHEMA_BYTES,
    MAX_SCHEMA_BYTES,
  );
  function inspect(value: unknown, depth: number): void {
    if (depth > maxDepth) throw new Error("JSON Schema depth limit exceeded.");
    if (++nodes > maxNodes) throw new Error("JSON Schema node limit exceeded.");
    if (Array.isArray(value)) {
      for (const child of value as unknown[]) inspect(child, depth + 1);
    } else if (isJsonObject(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (
          key === "$ref" &&
          (typeof child !== "string" ||
            (child !== "#" && !child.startsWith("#/")))
        ) {
          throw new Error("Only local JSON Schema references are allowed.");
        }
        if (
          key === "$dynamicRef" ||
          key === "$recursiveRef" ||
          key === "$vocabulary" ||
          key === "__absolute_ref__" ||
          key === "__absolute_uri__" ||
          key === "__absolute_recursive_ref__"
        ) {
          throw new Error("Unsupported JSON Schema keyword.");
        }
        inspect(child, depth + 1);
      }
    } else {
      canonicalizeJson(value);
    }
  }

  try {
    inspect(rawSchema, 1);
    const serialized = canonicalizeJson(rawSchema);
    if (new TextEncoder().encode(serialized).byteLength > maxBytes) {
      return invalidSchema("JSON Schema byte limit exceeded.");
    }
    const schema = copyJson(serialized);
    if (!isJsonObject(schema))
      return invalidSchema("Expected a JSON Schema object.");
    collectSubschemas(schema);
    return { valid: true, schema };
  } catch (error) {
    return invalidSchema(
      error instanceof Error && !(error instanceof SyntaxError)
        ? error.message
        : "Malformed JSON Schema.",
    );
  }
}

export function validateRemoteJsonSchema(
  rawSchema: unknown,
  opts: RemoteJsonSchemaOptions = {},
): RemoteJsonSchemaValidation {
  const checked = prepareSchema(rawSchema, opts);
  if (!checked.valid) return checked;
  try {
    validator.getValidator(checked.schema);
    return checked;
  } catch {
    return invalidSchema("Unable to compile remote JSON Schema.");
  }
}

function validateValue(
  schema: unknown,
  value: unknown,
): ExternalMcpToolValidation {
  const checked = prepareSchema(schema, {});
  if (!checked.valid) return checked;

  let json: unknown;
  try {
    json = copyJson(canonicalizeJson(value));
  } catch {
    return {
      valid: false,
      errorCode: "INVALID_TOOL_INPUT",
      message: "Expected a JSON value.",
    };
  }

  try {
    const result = validator.getValidator(checked.schema)(json);
    return result.valid
      ? { valid: true, data: json }
      : {
          valid: false,
          errorCode: "INVALID_TOOL_INPUT",
          message: result.errorMessage,
        };
  } catch {
    return invalidSchema("Unable to evaluate remote JSON Schema.");
  }
}

export function compileAndValidateToolInput(
  schema: unknown,
  args: unknown,
): ExternalMcpToolValidation {
  return validateValue(schema, args);
}

export function compileAndValidateToolOutput(
  outputSchema: unknown,
  structuredContent: unknown,
): ExternalMcpToolValidation {
  return outputSchema === undefined
    ? { valid: true, data: structuredContent }
    : validateValue(outputSchema, structuredContent);
}
