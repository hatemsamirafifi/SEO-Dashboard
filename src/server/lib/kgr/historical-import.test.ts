import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Client } from "@libsql/client";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type * as HistoricalImporterCli from "../../../../scripts/import-kgr-historical-observations.mjs";

vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: vi.fn() }));
import {
  DEFAULT_PROJECT_EG,
  DEFAULT_PROJECT_SA,
  parseHistoricalPilotDocument,
  recomputeHistoricalKgrValues,
  routeHistoricalImportTargets,
  type RoutedHistoricalImportRow,
} from "./historical-import";
import {
  KgrObservationRepository,
  type UpsertHistoricalObservationInput,
} from "@/server/features/keywords/repositories/KgrObservationRepository";

// Load the standalone importer through Node, as the CLI does.
const cli = createRequire(import.meta.url)(
  "../../../../scripts/import-kgr-historical-observations.mjs",
) as typeof HistoricalImporterCli;

/**
 * Phase KGR-1B historical import: parsing, validation, market routing,
 * read-only KGR recomputation, and the idempotent monotonic upsert against
 * REAL SQLite (node:sqlite DatabaseSync(":memory:") for the CLI path and a
 * libsql in-memory drizzle instance for the repository path). Zero live
 * network calls, zero synthetic keyword_metrics rows, zero .wrangler access.
 */

const harness = vi.hoisted(() => ({
  client: null as Client | null,
}));

vi.mock("@/db", async () => {
  const { createClient } = await import("@libsql/client");
  const { drizzle } = await import("drizzle-orm/libsql");
  const client = createClient({ url: ":memory:" });
  harness.client = client;
  return { db: drizzle(client) };
});

const PROJECT_EG = "eg-project-0001";
const PROJECT_SA = "sa-project-0002";

const repoRoot = process.cwd();
const rawDocument: unknown = JSON.parse(
  readFileSync(
    path.join(repoRoot, "docs/kgr/phase-kgr-1b-brightdata-live-results.json"),
    "utf8",
  ),
);
const migrationSql = readFileSync(
  path.join(repoRoot, "drizzle/0084_kgr_brightdata.sql"),
  "utf8",
);
// `--> statement-breakpoint` lines are SQL comments, so the whole migration
// file executes as-is.
const PROJECTS_SEED_SQL = `
  CREATE TABLE IF NOT EXISTS projects (
    id text PRIMARY KEY,
    name text,
    location_code integer NOT NULL DEFAULT 2840,
    language_code text NOT NULL DEFAULT 'en',
    archived_at text
  );
  CREATE TABLE IF NOT EXISTS keyword_metrics (
    id integer PRIMARY KEY AUTOINCREMENT,
    project_id text NOT NULL,
    keyword text NOT NULL,
    location_code integer NOT NULL,
    language_code text NOT NULL DEFAULT 'en',
    search_volume integer,
    fetched_at text NOT NULL DEFAULT (current_timestamp)
  );
  INSERT INTO projects (id, name, location_code, language_code)
    VALUES ('${PROJECT_EG}', 'Egypt pilot', 2818, 'ar');
  INSERT INTO projects (id, name, location_code, language_code)
    VALUES ('${PROJECT_SA}', 'Saudi pilot', 2682, 'ar');
`;

function createSqliteTestDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(migrationSql);
  db.exec(PROJECTS_SEED_SQL);
  return db;
}

function observationCount(db: DatabaseSync): number {
  return Number(
    db
      .prepare("SELECT COUNT(*) AS count FROM kgr_allintitle_observations")
      .get()?.count ?? 0,
  );
}

function keywordMetricsCount(db: DatabaseSync): number {
  return Number(
    db.prepare("SELECT COUNT(*) AS count FROM keyword_metrics").get()?.count ??
      0,
  );
}

const expectedValidIds = [
  "eg-1",
  "eg-2",
  "eg-3",
  "sa-1",
  "sa-2",
  "sa-3",
  "supp-eg-1",
  "supp-eg-2",
];

function toUpsertHistoricalInput(
  row: RoutedHistoricalImportRow,
): UpsertHistoricalObservationInput {
  return {
    projectId: row.projectId,
    keyword: row.keyword,
    outboundQuery: row.outboundQuery,
    countryCode: row.countryCode,
    locationCode: row.locationCode,
    languageCode: row.languageCode,
    allintitleCount: row.allintitleCount,
    provider: row.provider,
    observedAt: row.observedAt,
    expiresAt: row.expiresAt,
    confidence: row.confidence,
    providerAccountHash: null,
    querySemanticsVersion: row.querySemanticsVersion,
    lastAttemptStatus: row.lastAttemptStatus,
  };
}

describe("KGR historical pilot import (Phase KGR-1B)", () => {
  describe("document parsing & validation", () => {
    it("extracts exactly the 8 valid observations from BOTH pilot sections", () => {
      const parsed = parseHistoricalPilotDocument(rawDocument);
      expect(parsed.generatedAt).toBe("2026-12-07T15:12:00.000Z");
      expect(parsed.validObservations).toHaveLength(8);
      expect(parsed.validObservations.map((row) => row.id).toSorted()).toEqual(
        expectedValidIds.toSorted(),
      );
      expect(parsed.exclusions).toHaveLength(1);
    });

    it("excludes supp-eg-3 as UNVERIFIED_EMPTY_HTTP_200 and never coerces it to 0", () => {
      const parsed = parseHistoricalPilotDocument(rawDocument);
      const exclusion = parsed.exclusions[0];
      expect(exclusion?.id).toBe("supp-eg-3");
      expect(exclusion?.keyword).toBe("نجيل صناعي للحوائط");
      expect(exclusion?.reason).toBe("UNVERIFIED_EMPTY_HTTP_200");
      expect(exclusion?.detail).toContain("0-byte body");
      expect(
        parsed.validObservations.some((row) => row.id === "supp-eg-3"),
      ).toBe(false);
    });

    it("preserves the exact observation contract for every valid row", () => {
      const parsed = parseHistoricalPilotDocument(rawDocument);
      for (const row of parsed.validObservations) {
        expect(row.observedAt).toBe("2026-12-07T15:12:00.000Z");
        expect(row.expiresAt).toBe("2027-01-06T15:12:00.000Z");
        expect(row.outboundQuery).toBe(`allintitle:${row.keyword}`);
        expect(row.provider).toBe("brightdata");
        expect(row.confidence).toBe("medium");
        expect(row.validationStatus).toBe("AVAILABLE");
        expect(row.querySemanticsVersion).toBe("v1-unquoted-allintitle");
        expect(row.lastAttemptStatus).toBe("HISTORICAL_PILOT_IMPORT");
        expect(row.languageCode).toBe("ar");
        expect(["eg", "sa"]).toContain(row.countryCode);
        expect(Number.isInteger(row.allintitleCount)).toBe(true);
        expect(row.allintitleCount).toBeGreaterThanOrEqual(0);
      }
      // Arabic regional language tags normalize to the project-configured
      // base `ar` while counts stay exact.
      const sa1 = parsed.validObservations.find((row) => row.id === "sa-1");
      expect(sa1?.languageCode).toBe("ar");
      expect(sa1?.allintitleCount).toBe(56);
      const suppEg1 = parsed.validObservations.find(
        (row) => row.id === "supp-eg-1",
      );
      expect(suppEg1?.allintitleCount).toBe(75);
      expect(suppEg1?.pilotVolume).toBe(160);
    });

    it("the plain-JS CLI parser produces identical output to the TS module", () => {
      const tsParsed = parseHistoricalPilotDocument(rawDocument);
      const cliParsed = cli.parseHistoricalPilotDocument(rawDocument);
      expect(cliParsed.generatedAt).toBe(tsParsed.generatedAt);
      expect(cliParsed.validObservations).toHaveLength(
        tsParsed.validObservations.length,
      );
      expect(cliParsed.exclusions).toEqual(tsParsed.exclusions);
      for (const tsRow of tsParsed.validObservations) {
        const cliRow = cliParsed.validObservations.find(
          (row: { id: string }) => row.id === tsRow.id,
        );
        expect(cliRow).toBeDefined();
        if (!cliRow) throw new Error(`Missing CLI row for ${tsRow.id}`);
        expect({
          id: cliRow.id,
          keyword: cliRow.keyword,
          outboundQuery: cliRow.outboundQuery,
          countryCode: cliRow.countryCode,
          locationCode: cliRow.locationCode,
          languageCode: cliRow.languageCode,
          allintitleCount: cliRow.allintitleCount,
          observedAt: cliRow.observedAt,
          expiresAt: cliRow.expiresAt,
          pilotVolume: cliRow.pilotVolume,
        }).toEqual({
          id: tsRow.id,
          keyword: tsRow.keyword,
          outboundQuery: tsRow.outboundQuery,
          countryCode: tsRow.countryCode,
          locationCode: tsRow.locationCode,
          languageCode: tsRow.languageCode,
          allintitleCount: tsRow.allintitleCount,
          observedAt: tsRow.observedAt,
          expiresAt: tsRow.expiresAt,
          pilotVolume: tsRow.pilotVolume,
        });
      }
    });
  });

  describe("market-split routing", () => {
    const parsed = parseHistoricalPilotDocument(rawDocument);

    it("routes 2818/ar rows to --project-eg and 2682/ar rows to --project-sa", () => {
      const routing = routeHistoricalImportTargets({
        rows: parsed.validObservations,
        projectEg: PROJECT_EG,
        projectSa: PROJECT_SA,
      });
      expect(routing.refused).toHaveLength(0);
      expect(routing.routed).toHaveLength(8);
      const egRows = routing.routed.filter(
        (row) => row.projectId === PROJECT_EG,
      );
      const saRows = routing.routed.filter(
        (row) => row.projectId === PROJECT_SA,
      );
      expect(egRows).toHaveLength(5);
      expect(saRows).toHaveLength(3);
      for (const row of egRows) expect(row.locationCode).toBe(2818);
      for (const row of saRows) expect(row.locationCode).toBe(2682);
    });

    it("refuses rows whose market target is not configured (never writes to another project)", () => {
      const routing = routeHistoricalImportTargets({
        rows: parsed.validObservations,
        projectEg: PROJECT_EG,
        projectSa: "  ",
      });
      expect(routing.routed).toHaveLength(5);
      expect(routing.refused).toHaveLength(3);
      for (const refusal of routing.refused) {
        expect(refusal.reason).toBe("MARKET_TARGET_MISSING");
        expect(refusal.row.locationCode).toBe(2682);
      }
    });
  });

  describe("read-only KGR recomputation", () => {
    const parsed = parseHistoricalPilotDocument(rawDocument);
    const routing = routeHistoricalImportTargets({
      rows: parsed.validObservations,
      projectEg: PROJECT_EG,
      projectSa: PROJECT_SA,
    });

    it("recomputes exact KGR values from pilot volume evidence without any synthetic keyword_metrics", () => {
      const recomputed = recomputeHistoricalKgrValues({
        rows: routing.routed,
        localMetrics: [],
      });
      expect(recomputed).toHaveLength(8);

      const landscape = recomputed.find((item) => item.keyword === "لاندسكيب");
      expect(landscape?.status).toBe("AVAILABLE");
      expect(landscape?.allintitleCount).toBe(75);
      expect(landscape?.monthlySearchVolume).toBe(160);
      expect(landscape?.kgr).toBe(0.46875);
      expect(landscape?.classification).toBe("MODERATE");
      expect(landscape?.volumeOrigin).toBe("pilot_document");

      const landscapeCompanies = recomputed.find(
        (item) => item.keyword === "شركات لاند سكيب",
      );
      expect(landscapeCompanies?.status).toBe("AVAILABLE");
      expect(landscapeCompanies?.allintitleCount).toBe(291);
      expect(landscapeCompanies?.monthlySearchVolume).toBe(90);
      expect(landscapeCompanies?.kgr).toBeCloseTo(291 / 90, 12);
      expect(landscapeCompanies?.classification).toBe("HIGH_COMPETITION");

      const others = recomputed.filter(
        (item) =>
          item.keyword !== "لاندسكيب" && item.keyword !== "شركات لاند سكيب",
      );
      expect(others).toHaveLength(6);
      for (const item of others) {
        expect(item.status).toBe("MISSING_VOLUME");
        expect(item.kgr).toBeNull();
        expect(item.monthlySearchVolume).toBeNull();
        expect(item.volumeOrigin).toBeNull();
      }
    });

    it("prefers a compatible local keyword_metrics volume when one exists", () => {
      const recomputed = recomputeHistoricalKgrValues({
        rows: routing.routed,
        localMetrics: [
          {
            projectId: PROJECT_EG,
            keyword: "إنشاء ملاعب صناعية",
            locationCode: 2818,
            languageCode: "ar",
            searchVolume: 71,
          },
          // Same keyword, incompatible market — must NOT match.
          {
            projectId: PROJECT_SA,
            keyword: "إنشاء ملاعب صناعية",
            locationCode: 2682,
            languageCode: "ar",
            searchVolume: 999,
          },
        ],
      });
      const eg1 = recomputed.find(
        (item) => item.keyword === "إنشاء ملاعب صناعية",
      );
      expect(eg1?.status).toBe("AVAILABLE");
      expect(eg1?.monthlySearchVolume).toBe(71);
      expect(eg1?.volumeOrigin).toBe("local_keyword_metrics");
      expect(eg1?.kgr).toBe(1);
      expect(eg1?.classification).toBe("MODERATE");
    });

    it("the CLI recomputation mirror produces identical KGR values", () => {
      const tsRecomputed = recomputeHistoricalKgrValues({
        rows: routing.routed,
        localMetrics: [],
      });
      const cliRecomputed = cli.recomputeKgrValues({
        rows: routing.routed,
        localMetrics: [],
      });
      for (const tsItem of tsRecomputed) {
        const cliItem = cliRecomputed.find(
          (item: { keyword: string }) => item.keyword === tsItem.keyword,
        );
        expect(cliItem).toBeDefined();
        expect(cliItem.status).toBe(tsItem.status);
        expect(cliItem.classification ?? null).toBe(tsItem.classification);
        if (tsItem.kgr === null) {
          expect(cliItem.kgr).toBeNull();
        } else {
          expect(cliItem.kgr).toBeCloseTo(tsItem.kgr, 12);
        }
        expect(cliItem.volumeOrigin ?? null).toBe(tsItem.volumeOrigin);
      }
    });
  });

  describe("CLI import against real SQLite (node:sqlite :memory:)", () => {
    it("dry-run (default) writes nothing and reports the full plan", () => {
      const db = createSqliteTestDb();
      const summary = cli.runImport(rawDocument, db, {
        projectEg: PROJECT_EG,
        projectSa: PROJECT_SA,
        writeEnabled: false,
      });
      expect(summary.mode).toBe("dry-run");
      expect(summary.inserted).toBe(8);
      expect(summary.updated).toBe(0);
      expect(summary.skippedNewerOrEqual).toBe(0);
      expect(summary.excluded).toBe(1);
      expect(summary.keywordMetricsRowsCreated).toBe(0);
      expect(observationCount(db)).toBe(0);
      expect(keywordMetricsCount(db)).toBe(0);
      db.close();
    });

    it("applies inside a transaction: inserted 8, idempotent re-run skipped 8, zero keyword_metrics rows", () => {
      const db = createSqliteTestDb();
      const first = cli.runImport(rawDocument, db, {
        projectEg: PROJECT_EG,
        projectSa: PROJECT_SA,
        writeEnabled: true,
      });
      expect(first.mode).toBe("apply");
      expect(first.inserted).toBe(8);
      expect(first.updated).toBe(0);
      expect(first.skippedNewerOrEqual).toBe(0);
      expect(observationCount(db)).toBe(8);
      expect(keywordMetricsCount(db)).toBe(0);
      expect(first.keywordMetricsRowsCreated).toBe(0);

      const second = cli.runImport(rawDocument, db, {
        projectEg: PROJECT_EG,
        projectSa: PROJECT_SA,
        writeEnabled: true,
      });
      expect(second.inserted).toBe(0);
      expect(second.updated).toBe(0);
      expect(second.skippedNewerOrEqual).toBe(8);
      expect(observationCount(db)).toBe(8);
      expect(keywordMetricsCount(db)).toBe(0);

      // Preserved contract on the persisted rows.
      const sa1 = db
        .prepare(
          "SELECT keyword, allintitle_count, observed_at, expires_at, provider, confidence, validation_status, query_semantics_version, last_attempt_status, country_code, language_code FROM kgr_allintitle_observations WHERE outbound_query = ?",
        )
        .get("allintitle:شركة إنشاء ملاعب عشب صناعي في الرياض");
      expect(sa1?.allintitle_count).toBe(56);
      expect(sa1?.observed_at).toBe("2026-12-07T15:12:00.000Z");
      expect(sa1?.expires_at).toBe("2027-01-06T15:12:00.000Z");
      expect(sa1?.provider).toBe("brightdata");
      expect(sa1?.confidence).toBe("medium");
      expect(sa1?.validation_status).toBe("AVAILABLE");
      expect(sa1?.query_semantics_version).toBe("v1-unquoted-allintitle");
      expect(sa1?.last_attempt_status).toBe("HISTORICAL_PILOT_IMPORT");
      expect(sa1?.country_code).toBe("sa");
      expect(sa1?.language_code).toBe("ar");
      db.close();
    });

    it("monotonic guard: never overwrites a newer valid observation, but replaces older or unverified rows", () => {
      const db = createSqliteTestDb();
      cli.runImport(rawDocument, db, {
        projectEg: PROJECT_EG,
        projectSa: PROJECT_SA,
        writeEnabled: true,
      });

      // Newer valid observation for sa-1: must be preserved, never overwritten.
      db.prepare(
        "UPDATE kgr_allintitle_observations SET allintitle_count = 999, observed_at = '2026-12-08T15:12:00.000Z' WHERE outbound_query = ?",
      ).run("allintitle:شركة إنشاء ملاعب عشب صناعي في الرياض");
      // Older valid observation for eg-1: must be replaced (updated).
      db.prepare(
        "UPDATE kgr_allintitle_observations SET allintitle_count = 123, observed_at = '2026-12-01T00:00:00.000Z' WHERE outbound_query = ?",
      ).run("allintitle:إنشاء ملاعب صناعية");
      // Unverified row (null count) for eg-2: must be replaced (updated).
      db.prepare(
        "UPDATE kgr_allintitle_observations SET allintitle_count = NULL, validation_status = 'UNVERIFIED_COUNT' WHERE outbound_query = ?",
      ).run("allintitle:شركة إنشاء ملاعب صناعية");

      const rerun = cli.runImport(rawDocument, db, {
        projectEg: PROJECT_EG,
        projectSa: PROJECT_SA,
        writeEnabled: true,
      });
      const sa1Outcome = rerun.perRow.find(
        (row: { id: string }) => row.id === "sa-1",
      );
      const eg1Outcome = rerun.perRow.find(
        (row: { id: string }) => row.id === "eg-1",
      );
      const eg2Outcome = rerun.perRow.find(
        (row: { id: string }) => row.id === "eg-2",
      );
      expect(sa1Outcome?.outcome).toBe("skipped_newer_or_equal");
      expect(eg1Outcome?.outcome).toBe("updated");
      expect(eg2Outcome?.outcome).toBe("updated");
      expect(rerun.skippedNewerOrEqual).toBe(6);
      expect(rerun.updated).toBe(2);

      const sa1Count = db
        .prepare(
          "SELECT allintitle_count FROM kgr_allintitle_observations WHERE outbound_query = ?",
        )
        .get("allintitle:شركة إنشاء ملاعب عشب صناعي في الرياض");
      expect(sa1Count?.allintitle_count).toBe(999);
      const eg1Count = db
        .prepare(
          "SELECT allintitle_count FROM kgr_allintitle_observations WHERE outbound_query = ?",
        )
        .get("allintitle:إنشاء ملاعب صناعية");
      expect(eg1Count?.allintitle_count).toBe(71);
      const eg2Count = db
        .prepare(
          "SELECT allintitle_count, validation_status FROM kgr_allintitle_observations WHERE outbound_query = ?",
        )
        .get("allintitle:شركة إنشاء ملاعب صناعية");
      expect(eg2Count?.allintitle_count).toBe(331);
      expect(eg2Count?.validation_status).toBe("AVAILABLE");
      db.close();
    });

    it("refuses to import when a target project is missing, archived, or market-incompatible", () => {
      const db = createSqliteTestDb();
      // Wrong market for --project-eg (US project at 2840/en).
      db.prepare(
        "INSERT INTO projects (id, name, location_code, language_code) VALUES ('us-project', 'US project', 2840, 'en')",
      ).run();
      expect(() =>
        cli.runImport(rawDocument, db, {
          projectEg: "us-project",
          projectSa: PROJECT_SA,
          writeEnabled: true,
        }),
      ).toThrowError(/Refusing import — pre-flight failed/);
      expect(observationCount(db)).toBe(0);

      // Archived project for --project-sa.
      db.prepare(
        "INSERT INTO projects (id, name, location_code, language_code, archived_at) VALUES ('archived-sa', 'Archived', 2682, 'ar', '2026-12-01')",
      ).run();
      expect(() =>
        cli.runImport(rawDocument, db, {
          projectEg: PROJECT_EG,
          projectSa: "archived-sa",
          writeEnabled: true,
        }),
      ).toThrowError(/archived/);
      expect(observationCount(db)).toBe(0);

      // Missing project entirely.
      expect(() =>
        cli.runImport(rawDocument, db, {
          projectEg: PROJECT_EG,
          projectSa: "does-not-exist",
          writeEnabled: true,
        }),
      ).toThrowError(/not found in projects/);
      expect(observationCount(db)).toBe(0);
      db.close();
    });

    it("uses compatible local keyword_metrics volumes in the recomputed KGR summary", () => {
      const db = createSqliteTestDb();
      db.prepare(
        "INSERT INTO keyword_metrics (project_id, keyword, location_code, language_code, search_volume) VALUES (?, ?, 2818, 'ar', 71)",
      ).run(PROJECT_EG, "إنشاء ملاعب صناعية");
      const summary = cli.runImport(rawDocument, db, {
        projectEg: PROJECT_EG,
        projectSa: PROJECT_SA,
        writeEnabled: false,
      });
      const eg1 = summary.recomputedKgr.find(
        (item: { keyword: string }) => item.keyword === "إنشاء ملاعب صناعية",
      );
      expect(eg1?.status).toBe("AVAILABLE");
      expect(eg1?.monthlySearchVolume).toBe(71);
      expect(eg1?.kgr).toBe(1);
      expect(eg1?.classification).toBe("MODERATE");
      expect(eg1?.volumeOrigin).toBe("local_keyword_metrics");
      // The read-only lookup never created a keyword_metrics row.
      expect(keywordMetricsCount(db)).toBe(1);
      db.close();
    });

    it("rejects unknown CLI flags and exposes the default operator targets", () => {
      expect(() => cli.parseArgs(["--nonsense"])).toThrowError(/Unknown flag/);
      const defaults = cli.parseArgs([]);
      expect(defaults.dryRun).toBe(true);
      expect(defaults.apply).toBe(false);
      expect(defaults.projectEg).toBe(DEFAULT_PROJECT_EG);
      expect(defaults.projectSa).toBe(DEFAULT_PROJECT_SA);
      const apply = cli.parseArgs(["--apply"]);
      expect(apply.apply).toBe(true);
      expect(apply.dryRun).toBe(false);
    });
  });

  describe("repository monotonic upsert (drizzle over libsql :memory:)", () => {
    const parsed = parseHistoricalPilotDocument(rawDocument);
    const routing = routeHistoricalImportTargets({
      rows: parsed.validObservations,
      projectEg: PROJECT_EG,
      projectSa: PROJECT_SA,
    });

    beforeAll(async () => {
      const client = harness.client;
      if (!client) throw new Error("libsql test client not initialised");
      await client.executeMultiple(migrationSql);
      await client.executeMultiple(PROJECTS_SEED_SQL);
    });

    it("inserts, then skips on idempotent re-run, and refuses to overwrite newer valid observations", async () => {
      const eg1 = routing.routed.find((row) => row.id === "eg-1");
      if (!eg1) throw new Error("eg-1 not routable");
      const input = toUpsertHistoricalInput(eg1);

      const inserted =
        await KgrObservationRepository.upsertHistoricalObservationIfNewer(
          input,
        );
      expect(inserted).toBe("inserted");

      const rerun =
        await KgrObservationRepository.upsertHistoricalObservationIfNewer(
          input,
        );
      expect(rerun).toBe("skipped_newer_or_equal");

      // Newer valid observation must never be overwritten.
      const newer = await KgrObservationRepository.upsertValidObservation({
        projectId: input.projectId,
        keyword: input.keyword,
        outboundQuery: input.outboundQuery,
        countryCode: input.countryCode,
        locationCode: input.locationCode,
        languageCode: input.languageCode,
        allintitleCount: 999,
        provider: input.provider,
        observedAt: "2026-12-08T15:12:00.000Z",
        expiresAt: "2027-01-07T15:12:00.000Z",
        confidence: "medium",
        providerAccountHash: "newer-hash",
        querySemanticsVersion: input.querySemanticsVersion,
      });
      expect(newer).toBeUndefined();
      const guarded =
        await KgrObservationRepository.upsertHistoricalObservationIfNewer(
          input,
        );
      expect(guarded).toBe("skipped_newer_or_equal");
      const stored = await harness.client?.execute({
        sql: "SELECT allintitle_count, observed_at FROM kgr_allintitle_observations WHERE outbound_query = ?",
        args: [input.outboundQuery],
      });
      expect(Number(stored?.rows[0]?.allintitle_count)).toBe(999);

      // An older or unverified existing row IS replaced (updated).
      await harness.client?.execute({
        sql: "UPDATE kgr_allintitle_observations SET allintitle_count = 123, observed_at = '2026-12-01T00:00:00.000Z' WHERE outbound_query = ?",
        args: [input.outboundQuery],
      });
      const updated =
        await KgrObservationRepository.upsertHistoricalObservationIfNewer(
          input,
        );
      expect(updated).toBe("updated");
      const replaced = await harness.client?.execute({
        sql: "SELECT allintitle_count, observed_at, last_attempt_status FROM kgr_allintitle_observations WHERE outbound_query = ?",
        args: [input.outboundQuery],
      });
      expect(Number(replaced?.rows[0]?.allintitle_count)).toBe(71);
      expect(replaced?.rows[0]?.observed_at).toBe("2026-12-07T15:12:00.000Z");
      expect(replaced?.rows[0]?.last_attempt_status).toBe(
        "HISTORICAL_PILOT_IMPORT",
      );
    });

    it("safe batch wrapper imports all 8 rows and is idempotent on re-run", async () => {
      await harness.client?.execute("DELETE FROM kgr_allintitle_observations");
      const results =
        await KgrObservationRepository.importHistoricalObservationsSafely({
          observations: routing.routed.map(toUpsertHistoricalInput),
        });
      expect(results).toHaveLength(8);
      expect(
        results.filter((item) => item.outcome === "inserted"),
      ).toHaveLength(8);
      expect(results.filter((item) => item.outcome === "error")).toHaveLength(
        0,
      );

      const rerunResults =
        await KgrObservationRepository.importHistoricalObservationsSafely({
          observations: routing.routed.map(toUpsertHistoricalInput),
        });
      expect(
        rerunResults.filter(
          (item) => item.outcome === "skipped_newer_or_equal",
        ),
      ).toHaveLength(8);
      expect(
        rerunResults.filter((item) => item.outcome === "inserted"),
      ).toHaveLength(0);
    });

    it("queries observations for 110 keywords across SQL chunk boundaries without exceeding SQLite/D1 variable limits", async () => {
      await harness.client?.execute("DELETE FROM kgr_allintitle_observations");
      const keywords = Array.from(
        { length: 110 },
        (_, idx) => `تدفئة سكنية ${idx + 1}`,
      );
      const boundaryIndices = [0, 79, 80, 109];
      for (const idx of boundaryIndices) {
        const keyword = keywords[idx];
        await KgrObservationRepository.upsertValidObservation({
          projectId: PROJECT_EG,
          keyword,
          outboundQuery: `allintitle:${keyword}`,
          countryCode: "eg",
          locationCode: 2818,
          languageCode: "ar",
          allintitleCount: idx + 1,
          provider: "brightdata",
          observedAt: "2026-12-10T00:00:00.000Z",
          expiresAt: "2027-01-09T00:00:00.000Z",
          confidence: "medium",
          providerAccountHash: "chunk-test-hash",
          querySemanticsVersion: "v1-unquoted-allintitle",
        });
      }

      const found =
        await KgrObservationRepository.getObservationsForProjectKeywords({
          projectId: PROJECT_EG,
          keywords,
          locationCode: 2818,
          languageCode: "ar",
          provider: "brightdata",
        });
      expect(found).toHaveLength(boundaryIndices.length);
      expect(
        found
          .map((row) => row.allintitleCount)
          .toSorted((a, b) => (a ?? 0) - (b ?? 0)),
      ).toEqual([1, 80, 81, 110]);
    });

    it.each([0, 80, 81, 105, 205, 1000])(
      "returns complete results in real SQLite across chunk boundaries for %i mixed Arabic/English keywords",
      async (count) => {
        await harness.client?.execute(
          "DELETE FROM kgr_allintitle_observations",
        );
        const keywords = Array.from({ length: count }, (_, i) =>
          i % 2 === 0 ? `نظام تدفئة ${i + 1}` : `boiler system ${i + 1}`,
        );
        const storedIndices =
          count === 0
            ? []
            : [
                ...new Set([
                  0,
                  Math.min(79, count - 1),
                  Math.min(80, count - 1),
                  count - 1,
                ]),
              ];
        for (const idx of storedIndices) {
          const kw = keywords[idx];
          if (!kw) continue;
          await KgrObservationRepository.upsertValidObservation({
            projectId: PROJECT_EG,
            keyword: kw,
            outboundQuery: `allintitle:${kw}`,
            countryCode: "eg",
            locationCode: 2818,
            languageCode: "ar",
            allintitleCount: idx + 1,
            provider: "brightdata",
            observedAt: "2026-12-27T00:00:00.000Z",
            expiresAt: "2027-01-26T00:00:00.000Z",
            confidence: "medium",
            providerAccountHash: "hash-eg",
            querySemanticsVersion: "v1-unquoted-allintitle",
          });
        }
        const withDupesAndBlanks =
          count > 0 ? [...keywords, keywords[0] ?? "", "  ", ""] : ["", "   "];
        const found =
          await KgrObservationRepository.getObservationsForProjectKeywords({
            projectId: PROJECT_EG,
            keywords: withDupesAndBlanks,
            locationCode: 2818,
            languageCode: "ar",
            provider: "brightdata",
          });
        expect(found).toHaveLength(storedIndices.length);
        expect(
          found
            .map((r) => r.allintitleCount)
            .toSorted((a, b) => (a ?? 0) - (b ?? 0)),
        ).toEqual(storedIndices.map((idx) => idx + 1));
      },
    );
  });
});
