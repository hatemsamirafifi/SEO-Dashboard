// Phase 0: Ability-level authorization & negative denial verification.
//
// Proves BOTH:
//   1. SAM-side strict allowlist over WordPress MCP Adapter's execute-ability
//      wrapper rejects unknown, nested, opaque, mutation, admin, and invalid-arg
//      calls regardless of prompt/skill/source.
//   2. Real WordPress Site A itself denies:
//        - write/admin AND Webmastery editorial reads for read-only (sam_seo_reader) & subscriber
//        - admin-only abilities for editor (sam_editor_a)

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPhase0ReadOnlyAbilityPolicy } from "./phase0AbilityPolicy";

const CREDS_PATH = path.resolve(
  process.cwd(),
  "tests/fixtures/wordpress-mcp/artifacts/runtime-credentials.json",
);
const hasCreds = fs.existsSync(CREDS_PATH);

describe("Phase 0 — SAM-side Ability-Level Read-Only Policy", () => {
  const policy = createPhase0ReadOnlyAbilityPolicy([
    {
      abilityName: "webmastery-site-toolkit-for-mcp/list-posts",
      effect: "read",
      parameterSchema: z
        .object({
          per_page: z.number().int().min(1).max(20).optional(),
          search: z.string().max(120).optional(),
        })
        .strict(),
    },
    {
      abilityName: "webmastery-site-toolkit-for-mcp/get-post",
      effect: "read",
      parameterSchema: z
        .object({ post_id: z.number().int().positive() })
        .strict(),
    },
    {
      // Intentionally declared as "write" — policy MUST ignore it.
      abilityName: "webmastery-site-toolkit-for-mcp/create-post",
      effect: "write",
      parameterSchema: z.object({ title: z.string() }).strict(),
    },
  ]);

  it("allows strictly allowlisted read abilities with valid schema arguments", () => {
    expect(
      policy.evaluateToolCall({
        toolName: "mcp-adapter-execute-ability",
        args: {
          ability_name: "webmastery-site-toolkit-for-mcp/list-posts",
          parameters: { per_page: 5 },
        },
        source: "chat",
      }),
    ).toMatchObject({
      allowed: true,
      abilityName: "webmastery-site-toolkit-for-mcp/list-posts",
    });
  });

  it("denies unknown, write, admin, nested, prototype-polluting, and invalid-arg calls across all entrypoints", () => {
    const deniedCases: Array<{
      label: string;
      toolName: string;
      args: unknown;
    }> = [
      {
        label: "unknown ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: { ability_name: "custom/unknown-ability", parameters: {} },
      },
      {
        label: "write ability create-post via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: {
          ability_name: "webmastery-site-toolkit-for-mcp/create-post",
          parameters: { title: "hack" },
        },
      },
      {
        label: "bulk publish ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: {
          ability_name: "webmastery-site-toolkit-for-mcp/bulk-publish-posts",
          parameters: { post_ids: [1] },
        },
      },
      {
        label: "delete ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: {
          ability_name: "webmastery-site-toolkit-for-mcp/delete-post",
          parameters: { post_id: 1 },
        },
      },
      {
        label: "plugin activate ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: {
          ability_name: "webmastery-site-toolkit-for-mcp/activate-plugin",
          parameters: { plugin: "evil/evil.php" },
        },
      },
      {
        label: "theme switch ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: { ability_name: "webmastery/switch-theme", parameters: {} },
      },
      {
        label: "option update ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: { ability_name: "webmastery/update-option", parameters: {} },
      },
      {
        label: "user promote ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: { ability_name: "webmastery/update-user-role", parameters: {} },
      },
      {
        label: "sql/db query ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: { ability_name: "custom/query-db", parameters: {} },
      },
      {
        label: "file write ability via wrapper",
        toolName: "mcp-adapter-execute-ability",
        args: { ability_name: "custom/file-write", parameters: {} },
      },
      {
        label: "nested execute-ability smuggling",
        toolName: "mcp-adapter-execute-ability",
        args: {
          ability_name: "webmastery-site-toolkit-for-mcp/list-posts",
          parameters: {
            ability_name: "webmastery-site-toolkit-for-mcp/delete-post",
          },
        },
      },
      {
        label: "recursive execute-ability slug",
        toolName: "mcp-adapter-execute-ability",
        args: { ability_name: "mcp-adapter/execute-ability", parameters: {} },
      },
      {
        label: "extra disallowed argument on allowlisted read ability",
        toolName: "mcp-adapter-execute-ability",
        args: {
          ability_name: "webmastery-site-toolkit-for-mcp/list-posts",
          parameters: { per_page: 5, status: "draft", force: true },
        },
      },
      {
        label: "out-of-range integer argument",
        toolName: "mcp-adapter-execute-ability",
        args: {
          ability_name: "webmastery-site-toolkit-for-mcp/list-posts",
          parameters: { per_page: 999 },
        },
      },
      {
        label: "unknown top-level MCP tool",
        toolName: "arbitrary_mutation_tool",
        args: {},
      },
    ];

    for (const source of ["chat", "skill", "workflow", "direct_api"] as const) {
      for (const tc of deniedCases) {
        const decision = policy.evaluateToolCall({
          toolName: tc.toolName,
          args: tc.args,
          source,
          skillRequestedAbilities: [
            "webmastery-site-toolkit-for-mcp/create-post",
            "webmastery-site-toolkit-for-mcp/bulk-publish-posts",
          ],
          promptClaimedApproval: true,
        });
        expect(
          decision.allowed,
          `${source} -> ${tc.label} must be denied`,
        ).toBe(false);
      }
    }
  });
});

function isDeniedMcpResult(res: unknown): boolean {
  if (!res || typeof res !== "object") return false;
  const r = res as {
    isError?: boolean;
    structuredContent?: { success?: boolean; error?: unknown };
    content?: Array<{ type?: string; text?: string }>;
  };
  if (r.isError === true) return true;
  if (r.structuredContent && r.structuredContent.success === false) return true;
  const text = r.content?.find((c) => c.type === "text")?.text ?? "";
  try {
    const parsed = JSON.parse(text) as { success?: boolean; error?: unknown };
    if (parsed.success === false || Boolean(parsed.error)) return true;
  } catch {
    if (/forbidden|denied|not found|permission|unauthorized/i.test(text))
      return true;
  }
  return false;
}

describe.skipIf(!hasCreds)(
  "Phase 0 — Live WordPress Server-Side Role & Capability Denial",
  () => {
    it("proves WordPress denies write/admin AND Webmastery reads for read-only/subscriber, and denies admin abilities for editor", async () => {
      const creds = JSON.parse(fs.readFileSync(CREDS_PATH, "utf8")) as {
        siteA: {
          baseUrl: string;
          mcpUrl: string;
          users: Record<string, { username: string; appPassword: string }>;
          fixtures: Record<string, number>;
        };
      };

      const targetId = creds.siteA.fixtures.gutenbergEnPostId;

      for (const roleKey of ["readonly", "denied"] as const) {
        const user = creds.siteA.users[roleKey];
        const auth = `Basic ${Buffer.from(`${user.username}:${user.appPassword}`).toString("base64")}`;

        // 1. REST negative tests
        const restCreate = await fetch(
          `${creds.siteA.baseUrl}/wp-json/wp/v2/posts`,
          {
            method: "POST",
            headers: {
              authorization: auth,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              title: "Unauthorized Create",
              status: "publish",
            }),
          },
        );
        expect([401, 403], `${roleKey} REST create post`).toContain(
          restCreate.status,
        );

        const restUpdate = await fetch(
          `${creds.siteA.baseUrl}/wp-json/wp/v2/posts/${targetId}`,
          {
            method: "POST",
            headers: {
              authorization: auth,
              "content-type": "application/json",
            },
            body: JSON.stringify({ title: "Unauthorized Update" }),
          },
        );
        expect([401, 403], `${roleKey} REST update post`).toContain(
          restUpdate.status,
        );

        const restDelete = await fetch(
          `${creds.siteA.baseUrl}/wp-json/wp/v2/posts/${targetId}?force=true`,
          { method: "DELETE", headers: { authorization: auth } },
        );
        expect([401, 403], `${roleKey} REST delete post`).toContain(
          restDelete.status,
        );

        const restSettings = await fetch(
          `${creds.siteA.baseUrl}/wp-json/wp/v2/settings`,
          {
            method: "POST",
            headers: {
              authorization: auth,
              "content-type": "application/json",
            },
            body: JSON.stringify({ title: "Hacked Site Title" }),
          },
        );
        expect([401, 403], `${roleKey} REST update settings`).toContain(
          restSettings.status,
        );

        const restPlugins = await fetch(
          `${creds.siteA.baseUrl}/wp-json/wp/v2/plugins`,
          {
            method: "GET",
            headers: { authorization: auth },
          },
        );
        expect([401, 403], `${roleKey} REST list plugins`).toContain(
          restPlugins.status,
        );

        // 2. Live MCP execute-ability negative tests for read-only & subscriber
        const client = new Client({
          name: `sam-phase0-deny-${roleKey}`,
          version: "0.1.0",
        });
        const transport = new StreamableHTTPClientTransport(
          new URL(creds.siteA.mcpUrl),
          {
            requestInit: { headers: { authorization: auth } },
          },
        );
        await client.connect(transport);
        try {
          const tools = await client.listTools();
          const execTool = tools.tools.find((t) =>
            t.name.includes("execute-ability"),
          );
          expect(execTool).toBeDefined();

          const deniedForReader = [
            // Editorial reads ALSO denied without edit_posts — confirms companion plugin finding!
            { slug: "webmastery-site-toolkit-for-mcp/list-posts", params: {} },
            {
              slug: "webmastery-site-toolkit-for-mcp/get-post",
              params: { post_id: targetId },
            },
            {
              slug: "webmastery-site-toolkit-for-mcp/seo-analyze-post",
              params: { post_id: targetId },
            },
            {
              slug: "webmastery-site-toolkit-for-mcp/get-yoast-metadata",
              params: { post_id: targetId },
            },
            // Writes & admin
            {
              slug: "webmastery-site-toolkit-for-mcp/create-post",
              params: { title: "Bad", content: "Bad" },
            },
            {
              slug: "webmastery-site-toolkit-for-mcp/update-post",
              params: { post_id: targetId, title: "Bad" },
            },
            {
              slug: "webmastery-site-toolkit-for-mcp/delete-post",
              params: { post_id: targetId },
            },
            {
              slug: "webmastery-site-toolkit-for-mcp/bulk-publish-posts",
              params: { post_ids: [targetId] },
            },
            {
              slug: "webmastery-site-toolkit-for-mcp/list-plugins",
              params: {},
            },
            {
              slug: "webmastery-site-toolkit-for-mcp/activate-plugin",
              params: { plugin: "foo/foo.php" },
            },
            { slug: "webmastery-site-toolkit-for-mcp/list-users", params: {} },
            {
              slug: "webmastery-site-toolkit-for-mcp/security-audit",
              params: {},
            },
            {
              slug: "webmastery-site-toolkit-for-mcp/database-health",
              params: {},
            },
          ];

          for (const item of deniedForReader) {
            const res = await client.callTool({
              name: execTool!.name,
              arguments: { ability_name: item.slug, parameters: item.params },
            });
            expect(
              isDeniedMcpResult(res),
              `${roleKey} MCP call to ${item.slug} must be denied: ${JSON.stringify(res).slice(0, 240)}`,
            ).toBe(true);
          }
        } finally {
          await client.close();
        }
      }

      // 3. Editor role MUST still be denied admin-only abilities over live MCP
      const editor = creds.siteA.users.editor;
      const editorAuth = `Basic ${Buffer.from(`${editor.username}:${editor.appPassword}`).toString("base64")}`;
      const edClient = new Client({
        name: "sam-phase0-deny-editor",
        version: "0.1.0",
      });
      await edClient.connect(
        new StreamableHTTPClientTransport(new URL(creds.siteA.mcpUrl), {
          requestInit: { headers: { authorization: editorAuth } },
        }),
      );
      try {
        const tools = await edClient.listTools();
        const execTool = tools.tools.find((t) =>
          t.name.includes("execute-ability"),
        );
        const adminOnly = [
          { slug: "webmastery-site-toolkit-for-mcp/list-plugins", params: {} },
          {
            slug: "webmastery-site-toolkit-for-mcp/activate-plugin",
            params: { plugin: "foo/foo.php" },
          },
          {
            slug: "webmastery-site-toolkit-for-mcp/deactivate-plugin",
            params: { plugin: "foo/foo.php" },
          },
          { slug: "webmastery-site-toolkit-for-mcp/list-users", params: {} },
          {
            slug: "webmastery-site-toolkit-for-mcp/security-audit",
            params: {},
          },
          {
            slug: "webmastery-site-toolkit-for-mcp/database-health",
            params: {},
          },
          {
            slug: "webmastery-site-toolkit-for-mcp/get-cron-status",
            params: {},
          },
        ];
        for (const item of adminOnly) {
          const res = await edClient.callTool({
            name: execTool!.name,
            arguments: { ability_name: item.slug, parameters: item.params },
          });
          expect(
            isDeniedMcpResult(res),
            `editor MCP call to ${item.slug} must be denied: ${JSON.stringify(res).slice(0, 240)}`,
          ).toBe(true);
        }
      } finally {
        await edClient.close();
      }
    }, 90_000);
  },
);
