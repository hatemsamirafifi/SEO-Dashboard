import { readFileSync } from "node:fs";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { SamExternalMcpRepository } from "./SamExternalMcpRepository";

export const now = "2027-01-01T00:00:00.000Z";
export const projectScope = { organizationId: "org-a", projectId: "project-a" };
export const ownerScope = { organizationId: "org-a", ownerUserId: "owner-a" };

export async function applyExternalMcpMigration(client: Client) {
  const sql = readFileSync("drizzle/0085_sam_external_mcp.sql", "utf8");
  await client.executeMultiple(sql.replaceAll("--> statement-breakpoint", ""));
}

export async function createExternalMcpTestDb(
  options: { migrate?: boolean } = {},
) {
  const client = createClient({ url: "file::memory:" });
  await client.executeMultiple(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE "organization" (id TEXT PRIMARY KEY NOT NULL);
    CREATE TABLE "user" (id TEXT PRIMARY KEY NOT NULL);
    CREATE TABLE projects (
      id TEXT PRIMARY KEY NOT NULL,
      organization_id TEXT NOT NULL REFERENCES "organization"(id) ON DELETE CASCADE,
      archived_at TEXT
    );
    CREATE TABLE member (
      id TEXT PRIMARY KEY NOT NULL,
      organization_id TEXT NOT NULL REFERENCES "organization"(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      role TEXT NOT NULL
    );
    INSERT INTO "organization" VALUES ('org-a'), ('org-b');
    INSERT INTO "user" VALUES ('owner-a'), ('owner-b'), ('member-a');
    INSERT INTO projects (id, organization_id) VALUES
      ('project-a', 'org-a'), ('project-a2', 'org-a'), ('project-b', 'org-b');
    INSERT INTO member VALUES ('m-1', 'org-a', 'owner-a', 'owner'),
      ('m-2', 'org-b', 'owner-b', 'owner'), ('m-3', 'org-a', 'member-a', 'member');
  `);
  if (options.migrate ?? true) {
    await applyExternalMcpMigration(client);
    for (const file of [
      "drizzle/0086_sam_wordpress_read.sql",
      "drizzle/0087_sam_wordpress_write_approvals.sql",
    ]) {
      const sql = readFileSync(file, "utf8");
      await client.executeMultiple(
        sql.replaceAll("--> statement-breakpoint", ""),
      );
    }
  }
  const db = drizzle(client);
  return { client, db, repo: new SamExternalMcpRepository(db) };
}
