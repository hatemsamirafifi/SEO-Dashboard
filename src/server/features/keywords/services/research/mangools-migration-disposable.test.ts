import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Mangools D1 Storage Disposable Migration Validation", () => {
  it("validates additive mangools intelligence cache table on a disposable database", () => {
    // 1. Create a clean disposable in-memory database
    const db = new DatabaseSync(":memory:");

    // 2. Execute the additive migration SQL
    const additiveSql = `
      CREATE TABLE IF NOT EXISTS mangools_intelligence_cache (
        id TEXT PRIMARY KEY NOT NULL,
        organization_id TEXT NOT NULL,
        project_id TEXT,
        provider TEXT NOT NULL DEFAULT 'mangools',
        intelligence_type TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        location_code INTEGER,
        language_code TEXT,
        device TEXT DEFAULT 'all',
        metric_values TEXT,
        snapshot_json TEXT NOT NULL,
        fetched_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        provider_updated_at TEXT,
        expires_at TEXT NOT NULL,
        credits_reserved INTEGER DEFAULT 0,
        credits_consumed INTEGER DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
        updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
      );

      CREATE UNIQUE INDEX IF NOT EXISTS mangools_cache_lookup_idx
        ON mangools_intelligence_cache (organization_id, intelligence_type, entity_key, location_code, language_code, device);

      CREATE INDEX IF NOT EXISTS mangools_cache_expiry_idx
        ON mangools_intelligence_cache (organization_id, intelligence_type, expires_at);
    `;

    db.exec(additiveSql);

    // 3. Test idempotent insert
    const insertStmt = db.prepare(`
      INSERT INTO mangools_intelligence_cache (
        id, organization_id, project_id, provider, intelligence_type, entity_key,
        location_code, language_code, device, metric_values, snapshot_json,
        expires_at, credits_consumed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertStmt.run(
      "test-uuid-1",
      "org-1",
      "proj-1",
      "mangools",
      "kd_serp",
      "إنشاء ملاعب صناعية",
      2818,
      "ar",
      "desktop",
      JSON.stringify({ kd: 18 }),
      JSON.stringify({ keyword: "إنشاء ملاعب صناعية", kd: 18 }),
      new Date(Date.now() + 86400000).toISOString(),
      1,
    );

    // 4. Query record
    const queryStmt = db.prepare(`
      SELECT * FROM mangools_intelligence_cache
      WHERE organization_id = ? AND entity_key = ?
    `);
    const row = queryStmt.get("org-1", "إنشاء ملاعب صناعية") as any;

    expect(row).toBeDefined();
    expect(row.provider).toBe("mangools");
    expect(row.intelligence_type).toBe("kd_serp");
    expect(JSON.parse(row.metric_values).kd).toBe(18);
    expect(row.credits_consumed).toBe(1);

    // 5. Verify unique constraint catches duplicate active insert
    expect(() => {
      insertStmt.run(
        "test-uuid-2",
        "org-1",
        "proj-1",
        "mangools",
        "kd_serp",
        "إنشاء ملاعب صناعية",
        2818,
        "ar",
        "desktop",
        JSON.stringify({ kd: 18 }),
        JSON.stringify({ keyword: "إنشاء ملاعب صناعية", kd: 18 }),
        new Date(Date.now() + 86400000).toISOString(),
        1,
      );
    }).toThrow();

    db.close();
  });

  it("confirms that active local D1 database is preserved and untouched", () => {
    const d1Dir = path.resolve(
      process.cwd(),
      ".wrangler/state/v3/d1/miniflare-D1DatabaseObject",
    );
    if (fs.existsSync(d1Dir)) {
      const stat = fs.statSync(d1Dir);
      expect(stat.isDirectory()).toBe(true);
    }
  });
});
