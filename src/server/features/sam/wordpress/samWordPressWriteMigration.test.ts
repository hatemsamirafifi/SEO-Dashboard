import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyExternalMcpMigration,
  createExternalMcpTestDb,
} from "../mcp/samExternalMcpTestFixtures";

const wpReadMigration = readFileSync(
  "drizzle/0086_sam_wordpress_read.sql",
  "utf8",
);
const wpWriteMigration = readFileSync(
  "drizzle/0087_sam_wordpress_write_approvals.sql",
  "utf8",
);

async function applySqlFile(
  client: Awaited<ReturnType<typeof createExternalMcpTestDb>>["client"],
  sqlText: string,
) {
  for (const statement of sqlText.split("--> statement-breakpoint")) {
    const trimmed = statement.trim();
    if (trimmed) await client.execute(trimmed);
  }
}

describe("Phase 3 WordPress write approvals migration (0087 / 0064)", () => {
  let fixture: Awaited<ReturnType<typeof createExternalMcpTestDb>>;

  beforeEach(async () => {
    fixture = await createExternalMcpTestDb({ migrate: false });
    await applyExternalMcpMigration(fixture.client);
    await applySqlFile(fixture.client, wpReadMigration);
  });
  afterEach(() => fixture.client.close());

  it("registers SQLite and Postgres journal entries after Phase 2 migrations", () => {
    for (const [folder, idx, version, previous, tag] of [
      [
        "drizzle",
        87,
        "6",
        "0086_sam_wordpress_read",
        "0087_sam_wordpress_write_approvals",
      ],
      [
        "drizzle-pg",
        64,
        "7",
        "0063_sam_wordpress_read",
        "0064_sam_wordpress_write_approvals",
      ],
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

  it("upgrades Phase 2 tables safely, adds approval tables, and enforces scope & idempotency invariants", async () => {
    const { client } = fixture;
    await applySqlFile(client, wpWriteMigration);

    const tables = await client.execute(
      "select name from sqlite_schema where type = 'table' and name like 'sam_mcp_approval%' order by name",
    );
    expect(tables.rows.map((row) => row.name)).toEqual([
      "sam_mcp_approval_events",
      "sam_mcp_approvals",
    ]);

    const cols = await client.execute(
      "pragma table_info('sam_wordpress_sites')",
    );
    const colNames = cols.rows.map((r) => r.name);
    expect(colNames).toContain("write_create_draft_granted");
    expect(colNames).toContain("write_edit_draft_granted");
    expect(colNames).toContain("write_edit_draft_seo_granted");

    // Seed valid connection
    await client.execute({
      sql: `INSERT INTO sam_mcp_connections
        (id, organization_id, project_id, owner_user_id, created_by_user_id, kind, name,
         endpoint_url, transport, auth_kind, cost_class, execution_mode, created_at, updated_at)
        VALUES ('conn-wp', 'org-a', 'project-a', null, 'owner-a', 'wordpress', 'WP Write',
          'https://wp.example/wp-json/openseo-mcp/v1/write', 'streamable_http',
          'basic_app_password', 'free', 'approval_required', 'now', 'now')`,
      args: [],
    });

    const insertApproval = `INSERT INTO sam_mcp_approvals
      (id, organization_id, connection_id, project_id, owner_user_id, site_identity_hash,
       remote_tool_name, ability_slug, target_object_kind, canonical_args_json, payload_hash,
       diff_summary_json, credential_version, catalog_version, schema_fingerprint,
       execution_policy, risk_level, idempotency_key, expires_at, created_at, updated_at)
      VALUES (?, ?, 'conn-wp', ?, ?, 'hash', 'openseo-create-draft-post', 'openseo/create-draft-post',
        'new_post', '{}', 'phash', '{}', 1, 1, 'sfp', 'approval_required', 'medium', ?, '2099-01-01', 'now', 'now')`;

    // Reject both null or both populated scope
    await expect(
      client.execute({
        sql: insertApproval,
        args: ["a1", "org-a", null, null, "k1"],
      }),
    ).rejects.toThrow(/check constraint/i);
    await expect(
      client.execute({
        sql: insertApproval,
        args: ["a2", "org-a", "project-a", "owner-a", "k2"],
      }),
    ).rejects.toThrow(/check constraint/i);

    // Reject cross-org FK mismatch
    await expect(
      client.execute({
        sql: insertApproval,
        args: ["a3", "org-b", "project-b", null, "k3"],
      }),
    ).rejects.toThrow(/foreign key/i);

    // Valid row + duplicate idempotency_key rejected
    await client.execute({
      sql: insertApproval,
      args: ["a-ok", "org-a", "project-a", null, "idem-key-00000001"],
    });
    await expect(
      client.execute({
        sql: insertApproval,
        args: ["a-dup", "org-a", "project-a", null, "idem-key-00000001"],
      }),
    ).rejects.toThrow(/unique/i);

    // Cascade delete when project removed
    await client.execute("DELETE FROM projects WHERE id = 'project-a'");
    const left = await client.execute("SELECT id FROM sam_mcp_approvals");
    expect(left.rows).toEqual([]);
  });
});
