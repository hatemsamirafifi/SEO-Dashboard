import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyExternalMcpMigration,
  createExternalMcpTestDb,
} from "./samExternalMcpTestFixtures";

const connectionSql = `INSERT INTO sam_mcp_connections
  (id, organization_id, project_id, owner_user_id, created_by_user_id, kind, name,
   endpoint_url, transport, auth_kind, cost_class, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, 'generic_mcp', 'fixture', 'https://mcp.example/', 'streamable_http',
    'none', 'unknown', 'now', 'now')`;
const credentialSql = `INSERT INTO sam_mcp_credentials
  (organization_id, connection_id, version, key_id, ciphertext, created_at, revoked_at)
  VALUES (?, 'conn', ?, 'key', 'encrypted-fixture', 'now', ?)`;
const quarantineSql = `INSERT INTO sam_mcp_legacy_quarantine
  (id, organization_id, legacy_server_id, name, endpoint_url, transport, auth_kind, cost_class, imported_at)
  VALUES (?, 'org-a', 'legacy', 'fixture', 'https://mcp.example/', 'streamable_http', 'none', 'free', 'now')`;
const operationSql = `INSERT INTO sam_mcp_operations
  (id, organization_id, connection_id, operation_kind, idempotency_key, status, created_at)
  VALUES (?, 'org-a', 'conn', 'read', 'same-key', 'done', 'now')`;

describe("SAM external MCP SQLite migration", () => {
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;

  beforeEach(async () => {
    fixture = await createExternalMcpTestDb({ migrate: false });
  });
  afterEach(() => fixture.client.close());

  it("registers SQLite and Postgres journal entries after their predecessor", () => {
    for (const [folder, idx, version, previous, tag] of [
      ["drizzle", 85, "6", "0084_kgr_brightdata", "0085_sam_external_mcp"],
      ["drizzle-pg", 62, "7", "0061_kgr_brightdata", "0062_sam_external_mcp"],
    ] as const) {
      const raw = readFileSync(`${folder}/meta/_journal.json`, "utf8");
      const { entries } = JSON.parse(raw) as {
        entries: {
          idx: number;
          version: string;
          tag: string;
          when: number;
          breakpoints: boolean;
        }[];
      };
      const entryIndex = entries.findIndex((entry) => entry.tag === tag);
      expect(entryIndex).toBeGreaterThan(0);
      expect(entries[entryIndex - 1]?.tag).toBe(previous);
      expect(entries[entryIndex]).toMatchObject({
        idx,
        version,
        tag,
        breakpoints: true,
      });
      expect(entries[entryIndex]?.when).toBeGreaterThan(
        entries[entryIndex - 1]?.when ?? 0,
      );
    }
  });

  it("adds seven tables to an existing database and preserves rows on re-run", async () => {
    const { client } = fixture;
    await applyExternalMcpMigration(client);
    await client.execute({
      sql: connectionSql,
      args: ["conn", "org-a", "project-a", null, "owner-a"],
    });
    await applyExternalMcpMigration(client);
    const result = await client.execute(
      "select name from sqlite_schema where type = 'table' and name like 'sam_mcp_%' order by name",
    );
    expect(result.rows.map(({ name }) => name)).toEqual([
      "sam_mcp_connections",
      "sam_mcp_credentials",
      "sam_mcp_legacy_quarantine",
      "sam_mcp_operation_events",
      "sam_mcp_operations",
      "sam_mcp_tool_grants",
      "sam_mcp_tools",
    ]);
    expect(
      (
        await client.execute(
          "select id, status, config_version from sam_mcp_connections",
        )
      ).rows[0],
    ).toMatchObject({ id: "conn", status: "disabled", config_version: 1 });
    expect((await client.execute("select id from projects")).rows).toHaveLength(
      3,
    );
  });

  it("enforces exactly one scope and binds child rows to the connection organization", async () => {
    const { client } = fixture;
    await applyExternalMcpMigration(client);
    for (const scope of [
      [null, null],
      ["project-a", "owner-a"],
    ]) {
      await expect(
        client.execute({
          sql: connectionSql,
          args: ["invalid", "org-a", ...scope, "owner-a"],
        }),
      ).rejects.toThrow(/check constraint/i);
    }
    await client.execute({
      sql: connectionSql,
      args: ["conn", "org-a", null, "owner-a", "owner-a"],
    });
    await expect(
      client.execute({ sql: credentialSql, args: ["org-b", 1, null] }),
    ).rejects.toThrow(/foreign key/i);
  });

  it("enforces active-credential, legacy import, and operation uniqueness", async () => {
    const { client } = fixture;
    await applyExternalMcpMigration(client);
    await client.execute({
      sql: connectionSql,
      args: ["conn", "org-a", "project-a", null, "owner-a"],
    });
    await client.execute({ sql: credentialSql, args: ["org-a", 1, null] });
    await expect(
      client.execute({ sql: credentialSql, args: ["org-a", 2, null] }),
    ).rejects.toThrow(/unique/i);
    await client.execute({ sql: credentialSql, args: ["org-a", 2, "revoked"] });
    for (const sql of [quarantineSql, operationSql]) {
      await client.execute({ sql, args: ["first"] });
      await expect(
        client.execute({ sql, args: ["duplicate"] }),
      ).rejects.toThrow(/unique/i);
    }
  });

  it("cascades connection children and preserves quarantined history", async () => {
    const { client } = fixture;
    await applyExternalMcpMigration(client);
    await client.execute({
      sql: connectionSql,
      args: ["conn", "org-a", "project-a", null, "owner-a"],
    });
    await client.execute({ sql: credentialSql, args: ["org-a", 1, null] });
    await client.execute({ sql: quarantineSql, args: ["quarantine"] });
    await client.execute({ sql: operationSql, args: ["operation"] });
    await client.executeMultiple(`
      UPDATE sam_mcp_legacy_quarantine SET import_status = 'promoted', promoted_connection_id = 'conn';
      INSERT INTO sam_mcp_operation_events
        (id, organization_id, connection_id, operation_id, event_type, created_at)
        VALUES ('event', 'org-a', 'conn', 'operation', 'completed', 'now');
      DELETE FROM projects WHERE id = 'project-a';
    `);
    for (const table of [
      "connections",
      "credentials",
      "operations",
      "operation_events",
    ]) {
      expect(
        (await client.execute(`select 1 from sam_mcp_${table}`)).rows,
      ).toEqual([]);
    }
    expect(
      (
        await client.execute(
          "select import_status, promoted_connection_id from sam_mcp_legacy_quarantine",
        )
      ).rows[0],
    ).toMatchObject({
      import_status: "promoted",
      promoted_connection_id: null,
    });
    await client.execute("delete from organization where id = 'org-a'");
    expect(
      (await client.execute("select id from sam_mcp_legacy_quarantine")).rows,
    ).toEqual([]);
  });
});
