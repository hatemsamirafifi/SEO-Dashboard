import { describe, expect, it } from "vitest";
import {
  canonicalizeJson,
  compileAndValidateToolInput,
  compileAndValidateToolOutput,
  computeSchemaFingerprint,
  MAX_SCHEMA_BYTES,
  MAX_SCHEMA_DEPTH,
  MAX_SCHEMA_NODES,
  validateRemoteJsonSchema,
} from "./samExternalMcpSchemaValidator";

const blocksToolInput = {
  $schema: "http://json-schema.org/draft-07/schema#",
  type: "object",
  properties: { content_id: { type: "integer", minimum: 1 } },
  required: ["content_id"],
  additionalProperties: false,
};

describe("remote MCP schema validation", () => {
  it("enforces the WordPress list-content-blocks content_id contract", () => {
    expect(
      compileAndValidateToolInput(blocksToolInput, { content_id: 42 }),
    ).toEqual({
      valid: true,
      data: { content_id: 42 },
    });
    const wrongId = compileAndValidateToolInput(blocksToolInput, {
      post_id: 42,
    });
    expect(wrongId).toMatchObject({
      valid: false,
      errorCode: "INVALID_TOOL_INPUT",
    });
    expect(wrongId).toHaveProperty(
      "message",
      expect.stringContaining("content_id"),
    );
    expect(
      compileAndValidateToolInput(blocksToolInput, { content_id: "42" }),
    ).toMatchObject({ valid: false, errorCode: "INVALID_TOOL_INPUT" });
    expect(
      compileAndValidateToolInput(blocksToolInput, {
        content_id: 42,
        post_id: 42,
      }),
    ).toMatchObject({ valid: false, errorCode: "INVALID_TOOL_INPUT" });
  });

  it("validates advertised structured output and permits an absent output schema", () => {
    const outputSchema = {
      type: "object",
      properties: { blocks: { type: "array", items: { type: "string" } } },
      required: ["blocks"],
    };
    expect(
      compileAndValidateToolOutput(outputSchema, { blocks: ["heading"] }),
    ).toEqual({ valid: true, data: { blocks: ["heading"] } });
    expect(
      compileAndValidateToolOutput(outputSchema, { blocks: [42] }),
    ).toMatchObject({ valid: false, errorCode: "INVALID_TOOL_INPUT" });
    expect(compileAndValidateToolOutput(outputSchema, undefined)).toMatchObject(
      { valid: false },
    );
    expect(compileAndValidateToolOutput(undefined, undefined)).toEqual({
      valid: true,
      data: undefined,
    });
  });

  it.each([
    "http://example.test/schema",
    "https://example.test/schema#/$defs/id",
    "file:///schema.json",
    "relative.json",
    "//example.test/schema",
    "#namedAnchor",
  ])("rejects a non-local pointer reference %s", ($ref) => {
    const schema = { type: "object", properties: { id: { $ref } } };
    expect(validateRemoteJsonSchema(schema)).toMatchObject({
      errorCode: "INVALID_TOOL_SCHEMA",
    });
    expect(compileAndValidateToolInput(schema, {})).toMatchObject({
      errorCode: "INVALID_TOOL_SCHEMA",
    });
  });

  it("resolves local references, including recursive references to a parent object", () => {
    const schema = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $defs: { positive: { type: "integer", minimum: 1 } },
      type: "object",
      properties: { id: { $ref: "#/$defs/positive" }, parent: { $ref: "#" } },
    };
    expect(
      compileAndValidateToolInput(schema, { id: 1, parent: { id: 2 } }),
    ).toMatchObject({ valid: true });
    expect(
      compileAndValidateToolInput(schema, { id: 1, parent: { id: 0 } }),
    ).toMatchObject({ valid: false, errorCode: "INVALID_TOOL_INPUT" });
  });

  it.each([
    null,
    [],
    true,
    "{}",
    { properties: [] },
    { required: "content_id" },
    { properties: { value: { type: "bogus" } } },
    { $schema: "https://example.test/draft" },
    { $ref: "#/missing" },
    { $ref: "#" },
    { $dynamicRef: "#/anything" },
    { pattern: "[" },
  ])("fails closed on malformed or unsupported schema %j", (schema) => {
    expect(validateRemoteJsonSchema(schema)).toMatchObject({
      errorCode: "INVALID_TOOL_SCHEMA",
    });
  });

  it("does not treat inherited properties as satisfying required keys", () => {
    expect(
      compileAndValidateToolInput(
        { type: "object", required: ["constructor"] },
        {},
      ),
    ).toMatchObject({ valid: false, errorCode: "INVALID_TOOL_INPUT" });
  });

  it("enforces UTF-8 bytes, nesting depth, and total JSON node count", () => {
    expect(
      validateRemoteJsonSchema({
        description: "é".repeat(MAX_SCHEMA_BYTES / 2),
      }),
    ).toMatchObject({ message: expect.stringContaining("byte limit") });
    let deep: Record<string, unknown> = { type: "string" };
    for (let depth = 0; depth < MAX_SCHEMA_DEPTH; depth += 1)
      deep = { items: deep };
    expect(validateRemoteJsonSchema(deep)).toMatchObject({
      message: expect.stringContaining("depth limit"),
    });
    expect(
      validateRemoteJsonSchema({
        enum: Array.from({ length: MAX_SCHEMA_NODES }, (_, i) => i),
      }),
    ).toMatchObject({ message: expect.stringContaining("node limit") });
  });

  it("canonicalizes nested keys and detects schema changes with SHA-256", async () => {
    const left = {
      type: "object",
      properties: { b: { type: "string" }, a: { type: "integer" } },
    };
    const right = {
      properties: { a: { type: "integer" }, b: { type: "string" } },
      type: "object",
    };
    expect(canonicalizeJson(left)).toBe(canonicalizeJson(right));
    const fingerprint = await computeSchemaFingerprint(left);
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    await expect(computeSchemaFingerprint(right)).resolves.toBe(fingerprint);
    await expect(
      computeSchemaFingerprint({ ...right, required: ["a"] }),
    ).resolves.not.toBe(fingerprint);
  });
});
