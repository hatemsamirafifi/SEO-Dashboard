import { describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

vi.mock("cloudflare:workers", () => ({
  env: {},
  waitUntil: vi.fn(),
}));

import {
  applyMangoolsRetentionPlan,
  planMangoolsRetentionMaintenance,
  type MangoolsRetentionObject,
  type MangoolsRetentionPlan,
  type MangoolsRetentionStorageAdapter,
} from "./retention-maintenance";
import { MANGOOLS_EVIDENCE_TTL_SECONDS } from "./credits";

const DAY_MS = 86_400_000;
const T_START_MS = Date.parse("2026-11-20T12:00:00.000Z");
const SERP_KEY =
  "dataforseo-cache/mangools:serp-evidence:v1:org=org-o:proj=proj-p:acct=acct-a:2818:ar:desktop:test-keyword";
const SERP_KEY_BARE = SERP_KEY.slice("dataforseo-cache/".length);
const KD_KEY =
  "dataforseo-cache/mangools:kd:org=org-o:proj=proj-p:acct=acct-a:2818:ar:desktop:test-keyword";
const UNRELATED_KEY = "dataforseo-cache/seo:serp:abc123-unrelated";

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function serpEvidenceObject(input: {
  key?: string;
  fetchMs: number;
  expiresMs?: number;
  originalKd?: number;
}): MangoolsRetentionObject {
  const fetchMs = input.fetchMs;
  const raw: Record<string, unknown> = {
    schemaVersion: "v1",
    provider: "mangools",
    endpoint: "/kwfinder/serps",
    retentionPolicy: "bounded_structured_evidence",
    ttlSeconds: (30 * DAY_MS) / 1000,
    expiresAt: iso(input.expiresMs ?? fetchMs + 30 * DAY_MS),
    requestedKeyword: "test-keyword",
    normalizedKeyword: "test-keyword",
    countryCode: "EG",
    locationCode: 2818,
    languageCode: "ar",
    platform: "desktop",
    searchEngine: "google",
    requestTimestamp: iso(fetchMs),
    providerMeasuredAt: iso(fetchMs),
    serpCreatedAt: null,
    fetchTimestamp: iso(fetchMs),
    originalProviderKd: input.originalKd ?? 23,
    serpFeatures: [],
    serpFeaturesImpact: null,
    searchIntent: null,
    contentTypes: null,
    kwOpps: null,
    nonOrganicItems: [],
    normalizedUrlEvidence: [],
    sanitizedProviderSummary: null,
    organizationId: "org-o",
    projectId: "proj-p",
    accountFingerprint: "acct-a",
    integrityHash: "fixture-hash-not-derived",
  };
  return {
    key: input.key ?? SERP_KEY,
    rawJson: JSON.stringify(raw),
    customMetadataExpiresAt: iso(fetchMs + 30 * DAY_MS),
  };
}

function kdEnvelopeObject(input: {
  key?: string;
  fetchMs: number;
  expiresMs?: number;
  metricCount?: number;
}): MangoolsRetentionObject {
  const metricCount = input.metricCount ?? 2;
  const raw: Record<string, unknown> = {
    provider: "mangools",
    intelligenceType: "kd_serp",
    entityKey: "test-keyword",
    organizationId: "org-o",
    projectId: "proj-p",
    accountFingerprint: "acct-a",
    locationCode: 2818,
    languageCode: "ar",
    device: "desktop",
    metricValues: { kd: 23, competitorsCount: metricCount },
    snapshot: {
      keyword: "test-keyword",
      keywordDifficulty: 23,
      source: "mangools",
      status: "available",
      updatedAt: iso(input.fetchMs),
      serpCreatedAt: null,
      evidenceReference: SERP_KEY,
      fromCache: false,
      competitorMetrics: Array.from({ length: metricCount }, (_, index) => ({
        rank: index + 1,
        url: `https://example.test/rank-${index + 1}`,
      })),
    },
    fetchedAt: iso(input.fetchMs),
    providerUpdatedAt: iso(input.fetchMs),
    expiresAt: iso(input.expiresMs ?? input.fetchMs + DAY_MS),
    isStale: false,
    creditsConsumed: 1,
    lastReadConsumption: 0,
  };
  return {
    key: input.key ?? KD_KEY,
    rawJson: JSON.stringify(raw),
    customMetadataExpiresAt: null,
  };
}

function unrelatedObject(key: string): MangoolsRetentionObject {
  return { key, rawJson: JSON.stringify({ items: [], totalCount: null }) };
}

function createMemoryStorage() {
  const live = new Map<string, string>();
  const deleted: string[] = [];
  const rewritten: string[] = [];
  const adapter: MangoolsRetentionStorageAdapter = {
    async read(key: string) {
      const rawJson = live.get(key);
      return rawJson === undefined ? null : { key, rawJson };
    },
    async delete(key: string) {
      live.delete(key);
      deleted.push(key);
    },
    async put(key: string, json: string) {
      live.set(key, json);
      rewritten.push(key);
    },
  };
  return { adapter, live, deleted, rewritten };
}

describe("planMangoolsRetentionMaintenance", () => {
  const NOW = new Date(T_START_MS + 26 * 3_600_000);

  it("plans mutations via the dry-run default without modifying the input store", () => {
    const objects = [
      serpEvidenceObject({ fetchMs: T_START_MS }),
      kdEnvelopeObject({ fetchMs: T_START_MS, metricCount: 2 }),
      unrelatedObject(UNRELATED_KEY),
    ];
    const snapshot = JSON.stringify(objects);
    const plan = planMangoolsRetentionMaintenance(objects, { now: NOW });
    expect(plan.dryRunDefault).toBe(true);
    expect(plan.totalScanned).toBe(3);
    expect(plan.authorizedInspectedCount).toBe(2);
    expect(plan.skippedUnrelatedCount).toBe(1);
    expect(plan.proposedMutations).toHaveLength(2);
    expect(JSON.stringify(objects)).toBe(snapshot);
  });

  it("proposes deletion for expired serp evidence with legacy 30-day expiresAt (fetchTimestamp + 24h)", () => {
    const objects = [serpEvidenceObject({ fetchMs: T_START_MS })];
    const plan = planMangoolsRetentionMaintenance(objects, { now: NOW });
    expect(plan.proposedMutations).toHaveLength(1);
    const mutation = plan.proposedMutations[0];
    expect(mutation?.action).toBe("delete_expired_serp_evidence");
    expect(mutation?.namespace).toBe("serp_evidence");
    expect(mutation?.fetchTimestamp).toBe(iso(T_START_MS));
    expect(mutation?.storedExpiresAt).toBe(iso(T_START_MS + 30 * DAY_MS));
    expect(mutation?.effectiveExpiresAt).toBe(
      iso(T_START_MS + MANGOOLS_EVIDENCE_TTL_SECONDS * 1000),
    );
    expect(mutation?.legacyTtlDetected).toBe(true);
    expect(mutation?.ageHours).toBe(26);
    expect(mutation?.preservedKd).toBe(23);
  });

  it("never deletes active serp evidence and reports the legacy-TTL cap", () => {
    const tenHoursAfterFetchMs = T_START_MS + 10 * 3_600_000;
    const objects = [
      serpEvidenceObject({ key: SERP_KEY_BARE, fetchMs: T_START_MS }),
    ];
    const plan = planMangoolsRetentionMaintenance(objects, {
      now: new Date(tenHoursAfterFetchMs),
    });
    expect(plan.proposedMutations).toHaveLength(0);
    expect(plan.activeItems).toHaveLength(1);
    expect(plan.activeItems[0]?.status).toBe(
      "active_within_24h_legacy_ttl_detected",
    );
    expect(plan.activeItems[0]?.storedExpiresAt).toBe(
      iso(T_START_MS + 30 * DAY_MS),
    );
    expect(plan.activeItems[0]?.effectiveExpiresAt).toBe(
      iso(T_START_MS + MANGOOLS_EVIDENCE_TTL_SECONDS * 1000),
    );
  });

  it("strips duplicated competitorMetrics from expired KD envelopes and preserves everything else", () => {
    const objects = [kdEnvelopeObject({ fetchMs: T_START_MS, metricCount: 2 })];
    const plan = planMangoolsRetentionMaintenance(objects, { now: NOW });
    expect(plan.proposedMutations).toHaveLength(1);
    const mutation = plan.proposedMutations[0];
    expect(mutation?.action).toBe("strip_expired_kd_competitor_metrics");
    expect(mutation?.namespace).toBe("kd");
    expect(mutation?.originalCompetitorMetricsCount).toBe(2);
    expect(mutation?.preservedKd).toBe(23);
    expect(mutation?.preservedCreditsConsumed).toBe(1);
    expect(mutation?.effectiveExpiresAt).toBe(
      iso(T_START_MS + MANGOOLS_EVIDENCE_TTL_SECONDS * 1000),
    );
    const updated = JSON.parse(mutation?.proposedUpdatedJson ?? "{}") as Record<
      string,
      unknown
    >;
    expect(updated.fetchedAt).toBe(iso(T_START_MS));
    expect(updated.providerUpdatedAt).toBe(iso(T_START_MS));
    expect(updated.creditsConsumed).toBe(1);
    expect(updated.organizationId).toBe("org-o");
    expect(updated.projectId).toBe("proj-p");
    expect(updated.accountFingerprint).toBe("acct-a");
    expect(updated.competitorMetricsRetentionStatus).toBe("stripped_after_24h");
    expect(updated.competitorMetricsStrippedAt).toBe(NOW.toISOString());
    expect(updated.competitorMetricsOriginalCount).toBe(2);
    const snapshot = updated.snapshot as Record<string, unknown>;
    expect(snapshot.competitorMetrics).toEqual([]);
    expect(snapshot.keywordDifficulty).toBe(23);
    expect(snapshot.evidenceReference).toBe(SERP_KEY);
    const metricValues = updated.metricValues as Record<string, unknown>;
    expect(metricValues.kd).toBe(23);
    expect(metricValues.competitorsCount).toBe(0);
  });

  it("leaves active KD envelopes untouched", () => {
    const tenHoursAfterFetchMs = T_START_MS + 10 * 3_600_000;
    const objects = [kdEnvelopeObject({ fetchMs: T_START_MS, metricCount: 3 })];
    const plan = planMangoolsRetentionMaintenance(objects, {
      now: new Date(tenHoursAfterFetchMs),
    });
    expect(plan.proposedMutations).toHaveLength(0);
    expect(plan.alreadyCleanItems).toHaveLength(0);
    expect(plan.activeItems[0]?.status).toBe("active_within_24h_no_action");
    expect(plan.activeItems[0]?.namespace).toBe("kd");
    expect(plan.activeItems[0]?.effectiveExpiresAt).toBe(
      iso(T_START_MS + MANGOOLS_EVIDENCE_TTL_SECONDS * 1000),
    );
  });

  it("reports already-cleaned no-action for expired KD envelopes without duplicated metrics", () => {
    const objects = [kdEnvelopeObject({ fetchMs: T_START_MS, metricCount: 0 })];
    const plan = planMangoolsRetentionMaintenance(objects, { now: NOW });
    expect(plan.proposedMutations).toHaveLength(0);
    expect(plan.activeItems).toHaveLength(0);
    expect(plan.alreadyCleanItems).toEqual([
      { key: KD_KEY, namespace: "kd", status: "already_cleaned_no_action" },
    ]);
  });

  it("strictly skips unrelated namespaces by prefix and never proposes them", () => {
    const unrelatedKeys = [
      "dataforseo-cache/seo:serp:abc123",
      "seo:serp:abc123",
      "serper:abc123",
      "google-ads-keyword-planner:abc123",
      "ai-models:openrouter",
      "dashboard:overview:abc123",
      "relevance:abc123",
      "selective:abc123",
      "dataforseo-cache/mangools:telemetry:day=2026-11-27:org=org-o",
      "dataforseo-cache/mangools:quotas:org=org-o",
      "dataforseo-cache/mangools:compkw:org=org-o",
      "dataforseo-cache/mangools:gap:org=org-o",
      "dataforseo-cache/mangools:linkminer:org=org-o",
      "dataforseo-cache/mangools:siteprofiler:org=org-o",
      "dataforseo-cache/mangools:serp:abc123",
      "site-audit/org/project/file.json",
      "intelligence-runs/run-1/step.json",
    ];
    const objects: MangoolsRetentionObject[] = [
      ...unrelatedKeys.map(unrelatedObject),
      serpEvidenceObject({ fetchMs: T_START_MS }),
    ];
    const plan = planMangoolsRetentionMaintenance(objects, { now: NOW });
    expect(plan.skippedUnrelatedCount).toBe(unrelatedKeys.length);
    expect(plan.proposedMutations).toHaveLength(1);
    expect(plan.proposedMutations[0]?.key).toBe(SERP_KEY);
    expect(plan.authorizedInspectedCount).toBe(1);
    expect(plan.skippedUnrelatedByPrefix).toEqual(
      expect.objectContaining({
        "seo:serp:*": 2,
        "serper:*": 1,
        "google-ads-keyword-planner:*": 1,
        "ai-models:*": 1,
        "mangools:telemetry:*": 1,
        "mangools:quotas:*": 1,
        "mangools:compkw:*": 1,
        "mangools:gap:*": 1,
        "mangools:linkminer:*": 1,
        "mangools:siteprofiler:*": 1,
        "site-audit/*": 1,
        "intelligence-runs/*": 1,
      }),
    );
  });

  it("records unparseable or non-object payloads as parse errors without proposing mutations", () => {
    const objects: MangoolsRetentionObject[] = [
      {
        key: SERP_KEY_BARE,
        rawJson: "not-json{",
        customMetadataExpiresAt: null,
      },
      { key: KD_KEY, rawJson: "[]", customMetadataExpiresAt: null },
    ];
    const plan = planMangoolsRetentionMaintenance(objects, { now: NOW });
    expect(plan.parseErrorItems).toHaveLength(2);
    expect(plan.proposedMutations).toHaveLength(0);
  });
});

describe("applyMangoolsRetentionPlan", () => {
  function seededPlan(): {
    plan: MangoolsRetentionPlan;
    storage: ReturnType<typeof createMemoryStorage>;
  } {
    const storage = createMemoryStorage();
    const plan = planMangoolsRetentionMaintenance(
      [
        serpEvidenceObject({ fetchMs: T_START_MS }),
        kdEnvelopeObject({ fetchMs: T_START_MS, metricCount: 2 }),
        unrelatedObject(UNRELATED_KEY),
      ],
      { now: new Date(T_START_MS + 26 * 3_600_000) },
    );
    storage.live.set(
      SERP_KEY,
      serpEvidenceObject({ fetchMs: T_START_MS }).rawJson,
    );
    storage.live.set(
      KD_KEY,
      kdEnvelopeObject({ fetchMs: T_START_MS, metricCount: 2 }).rawJson,
    );
    storage.live.set(UNRELATED_KEY, unrelatedObject(UNRELATED_KEY).rawJson);
    return { plan, storage };
  }

  it("refuses real application without confirmLocalMutation: true", async () => {
    const { plan, storage } = seededPlan();
    await expect(
      applyMangoolsRetentionPlan(plan, storage.adapter, { dryRun: false }),
    ).rejects.toThrow(/confirmLocalMutation/);
    expect(storage.deleted).toHaveLength(0);
    expect(storage.rewritten).toHaveLength(0);
    expect(storage.live.size).toBe(3);
  });

  it("defaults to a dry-run no-op application without the guard", async () => {
    const { plan, storage } = seededPlan();
    const report = await applyMangoolsRetentionPlan(plan, storage.adapter);
    expect(report.mode).toBe("dry_run");
    expect(report.mutationsApplied).toBe(0);
    expect(storage.live.size).toBe(3);
  });

  it("applies deletions and strips cleanly with the guard, never touching unrelated entries", async () => {
    const { plan, storage } = seededPlan();
    const report = await applyMangoolsRetentionPlan(plan, storage.adapter, {
      dryRun: false,
      confirmLocalMutation: true,
    });
    expect(report.mode).toBe("local_apply");
    expect(report.mutationsApplied).toBe(2);
    expect(report.deletedKeys).toEqual([SERP_KEY]);
    expect(report.rewrittenKeys).toEqual([KD_KEY]);
    expect(report.unrelatedKeysLeftUntouched).toBe(1);
    expect(storage.deleted).toEqual([SERP_KEY]);
    expect(storage.rewritten).toEqual([KD_KEY]);
    expect(storage.live.has(UNRELATED_KEY)).toBe(true);
    expect(storage.live.has(SERP_KEY)).toBe(false);
    const storedKd = storage.live.get(KD_KEY);
    const updated = JSON.parse(storedKd ?? "{}") as Record<string, unknown>;
    const snapshot = updated.snapshot as Record<string, unknown>;
    expect(snapshot.competitorMetrics).toEqual([]);
    expect(updated.creditsConsumed).toBe(1);
    expect(updated.fetchedAt).toBe(iso(T_START_MS));
  });

  it("refuses an authorized-guard application that contains a non-authorized key", async () => {
    const { plan, storage } = seededPlan();
    const tampered = {
      ...plan,
      proposedMutations: [
        ...plan.proposedMutations,
        {
          key: UNRELATED_KEY,
          namespace: "serp_evidence" as const,
          action: "delete_expired_serp_evidence" as const,
          reason: "tampered-plan-entry",
          organizationId: "org-o",
          projectId: "proj-p",
          accountFingerprint: "acct-a",
          contentSha256: "deadbeef",
          integrityHashValid: null,
          fetchTimestamp: iso(T_START_MS),
          storedExpiresAt: iso(T_START_MS),
          effectiveExpiresAt: null,
          ageHours: 26,
          legacyTtlDetected: false,
          preservedKd: null,
          preservedCreditsConsumed: null,
          originalCompetitorMetricsCount: null,
          proposedUpdatedJson: null,
        },
      ],
    };
    await expect(
      applyMangoolsRetentionPlan(tampered, storage.adapter, {
        dryRun: false,
        confirmLocalMutation: true,
      }),
    ).rejects.toThrow(/non-authorized key/);
    expect(storage.live.has(UNRELATED_KEY)).toBe(true);
  });

  it("skips objects whose SHA-256 changed since scan, skips scope mismatches, and refuses keys outside allowedKeys", async () => {
    const { plan, storage } = seededPlan();
    // Simulate newer evidence written to KD_KEY between dry-run scan and apply.
    storage.live.set(
      KD_KEY,
      kdEnvelopeObject({ fetchMs: T_START_MS + 25 * 3_600_000, metricCount: 5 })
        .rawJson,
    );

    const changedReport = await applyMangoolsRetentionPlan(
      plan,
      storage.adapter,
      {
        dryRun: false,
        confirmLocalMutation: true,
        expectedScope: {
          organizationId: "org-o",
          projectId: "proj-p",
          accountFingerprint: "acct-a",
        },
        now: new Date(T_START_MS + 26 * 3_600_000),
      },
    );
    expect(changedReport.deletedKeys).toEqual([SERP_KEY]);
    expect(changedReport.rewrittenKeys).toEqual([]);
    expect(changedReport.skippedChangedKeys).toEqual([KD_KEY]);
    // Newer KD object stayed intact rather than being overwritten.
    const untouchedKd = JSON.parse(storage.live.get(KD_KEY) ?? "{}") as {
      snapshot: { competitorMetrics: unknown[] };
    };
    expect(untouchedKd.snapshot.competitorMetrics).toHaveLength(5);

    // Wrong expectedScope skips all mutations cleanly without touching storage.
    const { plan: scopePlan, storage: scopeStorage } = seededPlan();
    const mismatchReport = await applyMangoolsRetentionPlan(
      scopePlan,
      scopeStorage.adapter,
      {
        dryRun: false,
        confirmLocalMutation: true,
        expectedScope: { organizationId: "other-org" },
        now: new Date(T_START_MS + 26 * 3_600_000),
      },
    );
    expect(mismatchReport.mutationsApplied).toBe(0);
    expect(mismatchReport.skippedScopeMismatchKeys).toEqual([SERP_KEY, KD_KEY]);
    expect(scopeStorage.live.size).toBe(3);

    // Refuses any mutation key outside the exact approved allowlist.
    await expect(
      applyMangoolsRetentionPlan(scopePlan, scopeStorage.adapter, {
        dryRun: false,
        confirmLocalMutation: true,
        allowedKeys: [SERP_KEY],
        now: new Date(T_START_MS + 26 * 3_600_000),
      }),
    ).rejects.toThrow(/outside exact allowlist/);
  });

  it("executes the exact 6-object cleanup (4 stripped KD + 2 deleted SERP evidence) in disposable local sqlite + blob storage without touching unrelated objects", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mangools-ret-disp-"));
    try {
      const dbPath = path.join(dir, "bucket.sqlite");
      const blobDir = path.join(dir, "blobs");
      mkdirSync(blobDir, { recursive: true });
      const db = new DatabaseSync(dbPath);
      db.exec(
        "CREATE TABLE _mf_objects (key TEXT PRIMARY KEY, blob_id TEXT NOT NULL, size INTEGER NOT NULL, custom_metadata TEXT)",
      );
      const insert = db.prepare(
        "INSERT INTO _mf_objects (key, blob_id, size, custom_metadata) VALUES (?, ?, ?, ?)",
      );

      const kdKeys = [
        "dataforseo-cache/mangools:kd:org=delegated-local-admin:proj=367587e1-0c77-4d58-a2f8-7d7a171adfcb:acct=c3bf9d2eeb69c510286cd9c17401eb5f:2682:ar:desktop:عشب صناعي",
        "dataforseo-cache/mangools:kd:org=delegated-local-admin:proj=367587e1-0c77-4d58-a2f8-7d7a171adfcb:acct=c3bf9d2eeb69c510286cd9c17401eb5f:2818:ar:desktop:إنشاء ملاعب صناعية",
        "dataforseo-cache/mangools:kd:org=delegated-local-admin:proj=367587e1-0c77-4d58-a2f8-7d7a171adfcb:acct=c3bf9d2eeb69c510286cd9c17401eb5f:2818:ar:desktop:شركة انشاء ملاعب صناعية",
        "dataforseo-cache/mangools:kd:org=delegated-local-admin:proj=367587e1-0c77-4d58-a2f8-7d7a171adfcb:acct=c3bf9d2eeb69c510286cd9c17401eb5f:2818:ar:desktop:عشب صناعي",
      ];
      const serpKeys = [
        "dataforseo-cache/mangools:serp-evidence:v1:org=delegated-local-admin:proj=367587e1-0c77-4d58-a2f8-7d7a171adfcb:acct=c3bf9d2eeb69c510286cd9c17401eb5f:2682:ar:desktop:عشب صناعي",
        "dataforseo-cache/mangools:serp-evidence:v1:org=delegated-local-admin:proj=367587e1-0c77-4d58-a2f8-7d7a171adfcb:acct=c3bf9d2eeb69c510286cd9c17401eb5f:2818:ar:desktop:عشب صناعي",
      ];

      const seedObject = (obj: MangoolsRetentionObject, idx: number) => {
        const blobId = `blob-${idx}`;
        writeFileSync(path.join(blobDir, blobId), obj.rawJson, "utf8");
        insert.run(
          obj.key,
          blobId,
          Buffer.byteLength(obj.rawJson, "utf8"),
          obj.customMetadataExpiresAt
            ? JSON.stringify({ expiresAt: obj.customMetadataExpiresAt })
            : null,
        );
      };

      const rawObjects: MangoolsRetentionObject[] = [];
      kdKeys.forEach((key, idx) => {
        const obj = kdEnvelopeObject({
          key,
          fetchMs: T_START_MS,
          metricCount: 10,
        });
        const parsed = JSON.parse(obj.rawJson) as Record<string, unknown>;
        parsed.organizationId = "delegated-local-admin";
        parsed.projectId = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
        parsed.accountFingerprint = "c3bf9d2eeb69c510286cd9c17401eb5f";
        obj.rawJson = JSON.stringify(parsed);
        rawObjects.push(obj);
        seedObject(obj, idx);
      });
      serpKeys.forEach((key, idx) => {
        const obj = serpEvidenceObject({
          key,
          fetchMs: T_START_MS,
          originalKd: idx === 0 ? 13 : 23,
        });
        const parsed = JSON.parse(obj.rawJson) as Record<string, unknown>;
        parsed.organizationId = "delegated-local-admin";
        parsed.projectId = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
        parsed.accountFingerprint = "c3bf9d2eeb69c510286cd9c17401eb5f";
        obj.rawJson = JSON.stringify(parsed);
        rawObjects.push(obj);
        seedObject(obj, 10 + idx);
      });
      const unrelated = unrelatedObject(UNRELATED_KEY);
      rawObjects.push(unrelated);
      seedObject(unrelated, 99);

      const sqliteAdapter: MangoolsRetentionStorageAdapter = {
        async read(key) {
          const row = db
            .prepare(
              "SELECT blob_id, custom_metadata FROM _mf_objects WHERE key = ?",
            )
            .get(key);
          if (!row) return null;
          const p = path.join(blobDir, String(row.blob_id));
          if (!existsSync(p)) return null;
          return {
            key,
            rawJson: readFileSync(p, "utf8"),
            customMetadataExpiresAt: null,
          };
        },
        async delete(key) {
          const row = db
            .prepare("SELECT blob_id FROM _mf_objects WHERE key = ?")
            .get(key);
          db.prepare("DELETE FROM _mf_objects WHERE key = ?").run(key);
          if (row)
            rmSync(path.join(blobDir, String(row.blob_id)), { force: true });
        },
        async put(key, json) {
          const row = db
            .prepare("SELECT blob_id FROM _mf_objects WHERE key = ?")
            .get(key);
          if (!row) throw new Error(`Missing ${key}`);
          writeFileSync(path.join(blobDir, String(row.blob_id)), json, "utf8");
          db.prepare("UPDATE _mf_objects SET size = ? WHERE key = ?").run(
            Buffer.byteLength(json, "utf8"),
            key,
          );
        },
      };

      const now = new Date(T_START_MS + 30 * 3_600_000);
      const plan = planMangoolsRetentionMaintenance(rawObjects, { now });
      expect(plan.proposedMutations).toHaveLength(6);
      expect(plan.skippedUnrelatedCount).toBe(1);

      const report = await applyMangoolsRetentionPlan(plan, sqliteAdapter, {
        dryRun: false,
        confirmLocalMutation: true,
        expectedScope: {
          organizationId: "delegated-local-admin",
          projectId: "367587e1-0c77-4d58-a2f8-7d7a171adfcb",
          accountFingerprint: "c3bf9d2eeb69c510286cd9c17401eb5f",
        },
        allowedKeys: [...kdKeys, ...serpKeys],
        now,
      });

      expect(report.mutationsApplied).toBe(6);
      expect(report.deletedKeys).toHaveLength(2);
      expect(report.rewrittenKeys).toHaveLength(4);
      expect(report.skippedChangedKeys).toEqual([]);
      expect(report.skippedScopeMismatchKeys).toEqual([]);
      expect(report.skippedNotExpiredKeys).toEqual([]);
      expect(report.unrelatedKeysLeftUntouched).toBe(1);

      for (const sKey of serpKeys) {
        expect(await sqliteAdapter.read!(sKey)).toBeNull();
      }
      for (const kKey of kdKeys) {
        const updated = await sqliteAdapter.read!(kKey);
        expect(updated).not.toBeNull();
        const parsed = JSON.parse(updated!.rawJson) as Record<string, unknown>;
        expect(
          (parsed.snapshot as Record<string, unknown>).competitorMetrics,
        ).toEqual([]);
        expect((parsed.metricValues as Record<string, unknown>).kd).toBe(23);
        expect(parsed.creditsConsumed).toBe(1);
        expect(parsed.competitorMetricsRetentionStatus).toBe(
          "stripped_after_24h",
        );
      }
      const unrelatedAfter = await sqliteAdapter.read!(UNRELATED_KEY);
      expect(unrelatedAfter?.rawJson).toBe(unrelated.rawJson);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
