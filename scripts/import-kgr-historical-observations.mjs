#!/usr/bin/env node
/**
 * Idempotent historical KGR observations importer for the Phase KGR-1B
 * Bright Data pilot (docs/kgr/phase-kgr-1b-brightdata-live-results.json).
 *
 * DRY-RUN IS THE DEFAULT: nothing is written unless --apply is passed.
 * With --apply every write happens inside BEGIN IMMEDIATE ... COMMIT and is
 * rolled back on any error. The script NEVER creates or modifies
 * keyword_metrics rows (read-only join only) and only writes to the two
 * explicitly market-matched projects (--project-eg / --project-sa).
 *
 * This plain-JS mirror of src/server/lib/kgr/historical-import.ts exists so
 * the CLI can run under plain `node` (node:sqlite) without a TS loader;
 * src/server/lib/kgr/historical-import.test.ts cross-checks that both
 * implementations produce identical output on the real pilot document.
 */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_JSON_PATH = path.resolve(
  process.cwd(),
  "docs/kgr/phase-kgr-1b-brightdata-live-results.json",
);
const D1_STATE_DIR = path.resolve(
  process.cwd(),
  ".wrangler/state/v3/d1/miniflare-D1DatabaseObject",
);
const DEFAULT_PROJECT_EG = "367587e1-0c77-4d58-a2f8-7d7a171adfcb";
const DEFAULT_PROJECT_SA = "9012b88a-029b-47c3-82d3-3c076ffe13e0";
const HISTORICAL_IMPORT_LAST_ATTEMPT_STATUS = "HISTORICAL_PILOT_IMPORT";
const HISTORICAL_IMPORT_TTL_DAYS = 30;
const QUERY_SEMANTICS_VERSION = "v1-unquoted-allintitle";
const KGR_GOLDEN_MAX_INCLUSIVE = 0.25;
const KGR_MODERATE_MAX_INCLUSIVE = 1;
const KGR_TRADITIONAL_VOLUME_MAX = 250;
const MARKET_LOCATION_CODES = { EG: 2818, SA: 2682 };

export function parseArgs(argv) {
  const args = {
    dryRun: true,
    apply: false,
    projectEg: DEFAULT_PROJECT_EG,
    projectSa: DEFAULT_PROJECT_SA,
    dbPath: null,
    jsonPath: DEFAULT_JSON_PATH,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    if (flag === "--dry-run") {
      args.dryRun = true;
      args.apply = false;
    } else if (flag === "--apply") {
      args.apply = true;
      args.dryRun = false;
    } else if (flag === "--project-eg") {
      if (!next) throw new Error("--project-eg requires a project id");
      args.projectEg = next;
      i += 1;
    } else if (flag === "--project-sa") {
      if (!next) throw new Error("--project-sa requires a project id");
      args.projectSa = next;
      i += 1;
    } else if (flag === "--db") {
      if (!next) throw new Error("--db requires a database file path");
      args.dbPath = next;
      i += 1;
    } else if (flag === "--json") {
      if (!next) throw new Error("--json requires a JSON document path");
      args.jsonPath = path.resolve(next);
      i += 1;
    } else if (flag === "--help" || flag === "-h") {
      args.help = true;
    } else {
      throw new Error(`Unknown flag: ${flag}`);
    }
  }
  return args;
}

/** Auto-discovers the active local D1 SQLite file (largest candidate). */
export function findActiveDatabaseFile(explicitPath) {
  if (explicitPath) return path.resolve(explicitPath);
  if (!fs.existsSync(D1_STATE_DIR)) {
    throw new Error(`D1 state directory not found: ${D1_STATE_DIR}`);
  }
  const files = fs.readdirSync(D1_STATE_DIR).filter((f) => {
    if (!f.endsWith(".sqlite")) return false;
    if (f === "d1.sqlite" || f === "metadata.sqlite") return false;
    if (f.includes(".backup") || f.includes(".staging")) return false;
    return true;
  });
  if (files.length === 0) {
    throw new Error(
      "No active SQLite database file found in D1 state directory",
    );
  }
  files.sort(
    (a, b) =>
      fs.statSync(path.join(D1_STATE_DIR, b)).size -
      fs.statSync(path.join(D1_STATE_DIR, a)).size,
  );
  return path.join(D1_STATE_DIR, files[0]);
}

function normalizeKeyword(keyword) {
  return String(keyword).normalize("NFC").trim();
}

function normalizeKeywordKey(keyword) {
  return normalizeKeyword(keyword).toLowerCase();
}

function normalizeLanguageBase(language) {
  const trimmed = String(language ?? "")
    .trim()
    .toLowerCase();
  if (!trimmed) return "";
  return trimmed.split("-")[0] || trimmed;
}

function buildAllintitleQuery(keyword) {
  return `allintitle:${normalizeKeyword(keyword)}`;
}

function buildHistoricalExpiresAt(observedAt) {
  const parsed = Date.parse(observedAt);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid historical observation timestamp: ${observedAt}`);
  }
  return new Date(
    parsed + HISTORICAL_IMPORT_TTL_DAYS * 86_400_000,
  ).toISOString();
}

function exclude(id, keyword, reason, detail) {
  return { id, keyword: keyword ?? null, reason, detail };
}

/**
 * Parses + validates the pilot document under the strict eligibility gate.
 * Mirrors parseHistoricalPilotDocument in the TS module.
 */
export function parseHistoricalPilotDocument(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.generatedAt !== "string") {
    throw new Error(
      "Not a Phase KGR-1B brightdata-live-results document (missing generatedAt).",
    );
  }
  const generatedAtMs = Date.parse(raw.generatedAt);
  if (!Number.isFinite(generatedAtMs)) {
    throw new Error(`Invalid pilot generatedAt timestamp: ${raw.generatedAt}`);
  }

  const validObservations = [];
  const exclusions = [];
  const sections = [
    ["providerPilot", "provider_pilot"],
    ["supplementalEndToEndPilot", "supplemental_end_to_end_pilot"],
  ];
  for (const [sectionKey, sourcePilot] of sections) {
    const results = raw?.[sectionKey]?.results;
    if (!Array.isArray(results)) continue;
    for (const result of results) {
      const outcome = validatePilotResult(result, sourcePilot, raw.generatedAt);
      if (outcome.row) validObservations.push(outcome.row);
      else exclusions.push(outcome.exclusion);
    }
  }
  return { generatedAt: raw.generatedAt, validObservations, exclusions };
}

function validatePilotResult(result, sourcePilot, generatedAt) {
  if (!result || typeof result !== "object" || typeof result.id !== "string") {
    return {
      exclusion: exclude(
        "unknown",
        null,
        "MALFORMED_RESULT",
        "Result object failed schema validation.",
      ),
    };
  }
  const id = result.id;
  const keyword = typeof result.keyword === "string" ? result.keyword : null;
  if (
    typeof result.keyword !== "string" ||
    !result.keyword ||
    typeof result.query !== "string" ||
    !result.query ||
    typeof result.http !== "number" ||
    typeof result.responseBytes !== "number" ||
    typeof result.locationCode !== "number" ||
    typeof result.market !== "string"
  ) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "MALFORMED_RESULT",
        "Result object failed schema validation.",
      ),
    };
  }
  const marketCode = result.market.trim().toUpperCase();

  if (result.http !== 200) {
    return {
      exclusion: exclude(id, keyword, "HTTP_NOT_200", `HTTP ${result.http}`),
    };
  }
  // Empty 0-byte HTTP 200 bodies were never coerced to 0 and stay excluded.
  if (!(result.responseBytes > 0)) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "UNVERIFIED_EMPTY_HTTP_200",
        `Empty ${result.responseBytes}-byte body with allintitleCount ${result.allintitleCount}`,
      ),
    };
  }
  const count = result.allintitleCount;
  if (
    count === null ||
    typeof count !== "number" ||
    !Number.isFinite(count) ||
    !Number.isInteger(count) ||
    count < 0 ||
    !Number.isSafeInteger(count)
  ) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "INVALID_ALLINTITLE_COUNT",
        `allintitleCount is not a finite non-negative integer (${String(count)})`,
      ),
    };
  }
  if (result.generalQuery !== result.query) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "GENERAL_QUERY_MISMATCH",
        `generalQuery "${result.generalQuery}" !== query "${result.query}"`,
      ),
    };
  }
  if (result.detectedQuery !== result.query) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "DETECTED_QUERY_MISMATCH",
        `detectedQuery "${result.detectedQuery}" !== query "${result.query}"`,
      ),
    };
  }
  const expectedOutboundQuery = buildAllintitleQuery(result.keyword);
  if (result.query !== expectedOutboundQuery) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "OUTBOUND_QUERY_KEYWORD_MISMATCH",
        `query "${result.query}" !== allintitle form of keyword "${expectedOutboundQuery}"`,
      ),
    };
  }
  const expectedLocationCode = MARKET_LOCATION_CODES[marketCode];
  if (expectedLocationCode === undefined) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "COUNTRY_LOCATION_MISMATCH",
        `Unsupported market "${result.market}"`,
      ),
    };
  }
  if (result.locationCode !== expectedLocationCode) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "COUNTRY_LOCATION_MISMATCH",
        `Market ${marketCode} expects locationCode ${expectedLocationCode}, got ${result.locationCode}`,
      ),
    };
  }
  const languageCode = normalizeLanguageBase(result.language);
  if (!languageCode) {
    return {
      exclusion: exclude(
        id,
        keyword,
        "COUNTRY_LOCATION_MISMATCH",
        "Missing observed language metadata",
      ),
    };
  }

  return {
    row: {
      id,
      sourcePilot,
      keyword: normalizeKeyword(result.keyword),
      outboundQuery: result.query,
      countryCode: marketCode.toLowerCase(),
      locationCode: result.locationCode,
      languageCode,
      allintitleCount: count,
      provider: "brightdata",
      observedAt: generatedAt,
      expiresAt: buildHistoricalExpiresAt(generatedAt),
      confidence: "medium",
      validationStatus: "AVAILABLE",
      querySemanticsVersion: QUERY_SEMANTICS_VERSION,
      lastAttemptStatus: HISTORICAL_IMPORT_LAST_ATTEMPT_STATUS,
      pilotVolume:
        typeof result.volume === "number" && Number.isFinite(result.volume)
          ? result.volume
          : null,
      pilotVolumeObservedAt:
        typeof result.volumeTimestamp === "string"
          ? result.volumeTimestamp
          : null,
    },
  };
}

/**
 * Market-split routing. Mirrors routeHistoricalImportTargets in the TS module.
 */
export function routeHistoricalImportTargets(input) {
  const routed = [];
  const refused = [];
  for (const row of input.rows) {
    if (row.locationCode === 2818) {
      if (!input.projectEg || !String(input.projectEg).trim()) {
        refused.push({ row, reason: "MARKET_TARGET_MISSING" });
        continue;
      }
      routed.push({ ...row, projectId: input.projectEg });
    } else if (row.locationCode === 2682) {
      if (!input.projectSa || !String(input.projectSa).trim()) {
        refused.push({ row, reason: "MARKET_TARGET_MISSING" });
        continue;
      }
      routed.push({ ...row, projectId: input.projectSa });
    } else {
      refused.push({ row, reason: "UNSUPPORTED_MARKET" });
    }
  }
  return { routed, refused };
}

function normalizeKeyForMetric(metric) {
  return `${metric.projectId}:${metric.locationCode}:${normalizeLanguageBase(metric.languageCode)}:${normalizeKeywordKey(metric.keyword)}`;
}

/**
 * Read-only KGR recomputation against compatible local keyword_metrics rows.
 * Mirrors recomputeHistoricalKgrValues (the AVAILABLE / MISSING_VOLUME /
 * ZERO_VOLUME / OUTSIDE_TRADITIONAL_RANGE subset of @/shared/kgr
 * calculateKgr). NEVER writes keyword_metrics.
 */
export function recomputeKgrValues(input) {
  const metricsByKey = new Map();
  for (const metric of input.localMetrics ?? []) {
    metricsByKey.set(normalizeKeyForMetric(metric), metric);
  }
  return input.rows.map((row) => {
    const metric = metricsByKey.get(
      `${row.projectId}:${row.locationCode}:${normalizeLanguageBase(row.languageCode)}:${normalizeKeywordKey(row.keyword)}`,
    );
    const localVolume = metric ? metric.searchVolume : null;
    const monthlySearchVolume =
      localVolume != null ? localVolume : row.pilotVolume;
    const volumeOrigin =
      monthlySearchVolume == null
        ? null
        : localVolume != null
          ? "local_keyword_metrics"
          : "pilot_document";

    let status = "AVAILABLE";
    let kgr = null;
    let roundedKgr = null;
    let classification = null;
    if (monthlySearchVolume == null) {
      status = "MISSING_VOLUME";
    } else if (monthlySearchVolume === 0) {
      status = "ZERO_VOLUME";
    } else if (monthlySearchVolume > KGR_TRADITIONAL_VOLUME_MAX) {
      status = "OUTSIDE_TRADITIONAL_RANGE";
    } else {
      kgr = row.allintitleCount / monthlySearchVolume;
      roundedKgr = kgr.toFixed(2);
      classification =
        kgr <= KGR_GOLDEN_MAX_INCLUSIVE
          ? "GOLDEN"
          : kgr <= KGR_MODERATE_MAX_INCLUSIVE
            ? "MODERATE"
            : "HIGH_COMPETITION";
    }

    return {
      keyword: row.keyword,
      outboundQuery: row.outboundQuery,
      projectId: row.projectId,
      allintitleCount: row.allintitleCount,
      monthlySearchVolume,
      volumeOrigin,
      status,
      kgr,
      roundedKgr,
      classification,
    };
  });
}

function tableExists(db, name) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return Boolean(row);
}

function compatibleRankTrackingMarket(db, projectId, expectedLocationCode) {
  try {
    if (!tableExists(db, "rank_tracking_configs")) return false;
    const rows = db
      .prepare(
        "SELECT location_code, language_code FROM rank_tracking_configs WHERE project_id = ?",
      )
      .all(projectId);
    return rows.some(
      (row) =>
        row.location_code === expectedLocationCode &&
        normalizeLanguageBase(row.language_code) === "ar",
    );
  } catch {
    return false;
  }
}

/**
 * Pre-flight verification before ANY write: both target projects must exist,
 * be unarchived, and be market-compatible (2818/ar for --project-eg, 2682/ar
 * for --project-sa, directly or via a matching rank tracking config). The
 * KGR observations table must exist. Refuses the whole import on any error.
 */
export function preflightProjects(db, input) {
  const errors = [];
  const targets = [
    {
      label: "--project-eg",
      projectId: input.projectEg,
      expectedLocationCode: 2818,
    },
    {
      label: "--project-sa",
      projectId: input.projectSa,
      expectedLocationCode: 2682,
    },
  ];
  if (!tableExists(db, "kgr_allintitle_observations")) {
    errors.push(
      "Table kgr_allintitle_observations does not exist in the target database.",
    );
  }
  for (const target of targets) {
    let row;
    try {
      row = db
        .prepare(
          "SELECT id, location_code, language_code, archived_at FROM projects WHERE id = ?",
        )
        .get(target.projectId);
    } catch {
      errors.push("Table projects does not exist in the target database.");
      continue;
    }
    if (!row) {
      errors.push(
        `${target.label}: project ${target.projectId} not found in projects.`,
      );
      continue;
    }
    if (row.archived_at != null) {
      errors.push(`${target.label}: project ${target.projectId} is archived.`);
      continue;
    }
    const languageOk = normalizeLanguageBase(row.language_code) === "ar";
    const locationOk =
      row.location_code === target.expectedLocationCode ||
      compatibleRankTrackingMarket(
        db,
        target.projectId,
        target.expectedLocationCode,
      );
    if (!locationOk || !languageOk) {
      errors.push(
        `${target.label}: project ${target.projectId} is not compatible with market ${target.expectedLocationCode}/ar (found ${row.location_code}/${row.language_code}).`,
      );
    }
  }
  return { ok: errors.length === 0, errors };
}

const SELECT_EXISTING_OBSERVATION = `
  SELECT id, allintitle_count, validation_status, observed_at
  FROM kgr_allintitle_observations
  WHERE project_id = ? AND outbound_query = ? AND location_code = ?
    AND language_code = ? AND search_engine = 'google' AND device = 'desktop'
    AND provider = ?`;

const INSERT_OBSERVATION = `
  INSERT INTO kgr_allintitle_observations (
    id, project_id, keyword, outbound_query, country_code, location_code,
    language_code, search_engine, device, allintitle_count, provider,
    observed_at, expires_at, confidence, validation_status,
    provider_account_hash, query_semantics_version, is_stale,
    last_attempt_status, last_attempt_at, last_error_reason,
    created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, 'google', 'desktop', ?, 'brightdata', ?, ?, 'medium', 'AVAILABLE', NULL, ?, 0, ?, ?, NULL, ?, ?)`;

const UPDATE_OBSERVATION = `
  UPDATE kgr_allintitle_observations
  SET keyword = ?, country_code = ?, allintitle_count = ?, observed_at = ?,
      expires_at = ?, confidence = 'medium', validation_status = 'AVAILABLE',
      provider_account_hash = NULL, query_semantics_version = ?, is_stale = 0,
      last_attempt_status = ?, last_attempt_at = ?, last_error_reason = NULL,
      updated_at = ?
  WHERE id = ?`;

/** Monotonic guard: an existing valid observation at least as new as the
 * incoming one is NEVER overwritten. Mirrors
 * KgrObservationRepository.upsertHistoricalObservationIfNewer. */
function classifyHistoricalUpsert(db, row) {
  const existing = db
    .prepare(SELECT_EXISTING_OBSERVATION)
    .get(
      row.projectId,
      row.outboundQuery,
      row.locationCode,
      row.languageCode,
      row.provider,
    );
  if (!existing) return "inserted";
  const existingValid =
    existing.validation_status === "AVAILABLE" &&
    existing.allintitle_count !== null &&
    existing.allintitle_count !== undefined;
  const existingObservedMs = existing.observed_at
    ? Date.parse(existing.observed_at)
    : Number.NaN;
  const incomingObservedMs = Date.parse(row.observedAt);
  if (
    existingValid &&
    existing.observed_at != null &&
    Number.isFinite(existingObservedMs) &&
    Number.isFinite(incomingObservedMs) &&
    existingObservedMs >= incomingObservedMs
  ) {
    return "skipped_newer_or_equal";
  }
  return { updated: true, existingId: existing.id };
}

function upsertHistoricalRow(db, row, write) {
  const outcome = classifyHistoricalUpsert(db, row);
  if (!write) return typeof outcome === "string" ? outcome : "updated";
  const nowIso = new Date().toISOString();
  if (outcome === "inserted") {
    db.prepare(INSERT_OBSERVATION).run(
      crypto.randomUUID(),
      row.projectId,
      row.keyword,
      row.outboundQuery,
      row.countryCode,
      row.locationCode,
      row.languageCode,
      row.allintitleCount,
      row.observedAt,
      row.expiresAt,
      row.querySemanticsVersion,
      row.lastAttemptStatus,
      nowIso,
      nowIso,
      nowIso,
    );
    return "inserted";
  }
  if (outcome === "skipped_newer_or_equal") return "skipped_newer_or_equal";
  db.prepare(UPDATE_OBSERVATION).run(
    row.keyword,
    row.countryCode,
    row.allintitleCount,
    row.observedAt,
    row.expiresAt,
    row.querySemanticsVersion,
    row.lastAttemptStatus,
    nowIso,
    nowIso,
    outcome.existingId,
  );
  return "updated";
}

/**
 * Applies (or dry-runs) the routed historical observations. With
 * writeEnabled=true every write happens inside BEGIN IMMEDIATE ... COMMIT
 * and the whole transaction rolls back on any error.
 */
export function applyHistoricalImport(db, routedRows, options = {}) {
  const writeEnabled = Boolean(options.writeEnabled);
  const outcomes = { inserted: 0, updated: 0, skipped_newer_or_equal: 0 };
  const perRow = [];
  if (writeEnabled) db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of routedRows) {
      const outcome = upsertHistoricalRow(db, row, writeEnabled);
      outcomes[outcome] += 1;
      perRow.push({ id: row.id, keyword: row.keyword, outcome });
    }
    if (writeEnabled) db.exec("COMMIT");
  } catch (error) {
    if (writeEnabled) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Connection already closed / transaction already rolled back.
      }
    }
    throw error;
  }
  return { outcomes, perRow };
}

/** Read-only compatible keyword_metrics lookup for the routed markets. */
export function loadCompatibleKeywordMetrics(db, routedRows) {
  if (!tableExists(db, "keyword_metrics")) return [];
  const metrics = [];
  const seenScopes = new Set();
  for (const row of routedRows) {
    const scopeKey = `${row.projectId}:${row.locationCode}:${row.languageCode}`;
    if (seenScopes.has(scopeKey)) continue;
    seenScopes.add(scopeKey);
    const rows = db
      .prepare(
        "SELECT keyword, search_volume FROM keyword_metrics WHERE project_id = ? AND location_code = ? AND language_code = ?",
      )
      .all(row.projectId, row.locationCode, row.languageCode);
    for (const metricRow of rows) {
      metrics.push({
        projectId: row.projectId,
        keyword: metricRow.keyword,
        locationCode: row.locationCode,
        languageCode: row.languageCode,
        searchVolume: metricRow.search_volume,
      });
    }
  }
  return metrics;
}

export function runImport(rawDocument, db, options = {}) {
  const projectEg = options.projectEg ?? DEFAULT_PROJECT_EG;
  const projectSa = options.projectSa ?? DEFAULT_PROJECT_SA;
  const writeEnabled = Boolean(options.writeEnabled);

  const parsed = parseHistoricalPilotDocument(rawDocument);
  const routing = routeHistoricalImportTargets({
    rows: parsed.validObservations,
    projectEg,
    projectSa,
  });
  if (routing.refused.length > 0) {
    const reasons = routing.refused
      .map((refusal) => `${refusal.row.id}: ${refusal.reason}`)
      .join("; ");
    throw new Error(`Refusing import — unroutable market targets: ${reasons}`);
  }

  const preflight = preflightProjects(db, { projectEg, projectSa });
  if (!preflight.ok) {
    throw new Error(
      `Refusing import — pre-flight failed: ${preflight.errors.join(" ")}`,
    );
  }

  const localMetrics = loadCompatibleKeywordMetrics(db, routing.routed);
  const keywordMetricsRowsBefore = tableExists(db, "keyword_metrics")
    ? db.prepare("SELECT COUNT(*) AS count FROM keyword_metrics").get().count
    : 0;

  const result = applyHistoricalImport(db, routing.routed, { writeEnabled });

  const keywordMetricsRowsAfter = tableExists(db, "keyword_metrics")
    ? db.prepare("SELECT COUNT(*) AS count FROM keyword_metrics").get().count
    : 0;
  if (keywordMetricsRowsAfter !== keywordMetricsRowsBefore) {
    throw new Error(
      "Invariant violated: keyword_metrics row count changed (this importer never writes keyword_metrics).",
    );
  }

  return {
    mode: writeEnabled ? "apply" : "dry-run",
    generatedAt: parsed.generatedAt,
    routedCount: routing.routed.length,
    inserted: result.outcomes.inserted,
    updated: result.outcomes.updated,
    skippedNewerOrEqual: result.outcomes.skipped_newer_or_equal,
    excluded: parsed.exclusions.length,
    exclusions: parsed.exclusions,
    refused: routing.refused.map((refusal) => ({
      id: refusal.row.id,
      reason: refusal.reason,
    })),
    keywordMetricsRowsCreated:
      keywordMetricsRowsAfter - keywordMetricsRowsBefore,
    recomputedKgr: recomputeKgrValues({
      rows: routing.routed,
      localMetrics,
    }),
    perRow: result.perRow,
  };
}

function printSummary(summary, dbPath, jsonPath) {
  const lines = [];
  lines.push(
    `=== KGR historical observations import (${summary.mode}) ===`,
    `JSON document: ${jsonPath}`,
    `Database: ${dbPath}`,
    `Pilot generatedAt: ${summary.generatedAt}`,
    `inserted: ${summary.inserted}`,
    `updated: ${summary.updated}`,
    `skippedNewerOrEqual: ${summary.skippedNewerOrEqual}`,
    `excluded: ${summary.excluded}`,
    `keywordMetricsRowsCreated: ${summary.keywordMetricsRowsCreated}`,
  );
  if (summary.exclusions.length > 0) {
    lines.push("Exclusions:");
    for (const exclusion of summary.exclusions) {
      lines.push(
        `  - ${exclusion.id} (${exclusion.keyword ?? "?"}): ${exclusion.reason} — ${exclusion.detail}`,
      );
    }
  }
  lines.push("Recomputed KGR (read-only join against local keyword_metrics):");
  for (const item of summary.recomputedKgr) {
    const volumeText =
      item.monthlySearchVolume == null
        ? "no volume"
        : `${item.allintitleCount} / ${item.monthlySearchVolume}${item.kgr != null ? ` = ${item.kgr}` : ""}`;
    lines.push(
      `  - ${item.keyword} [${item.projectId.slice(0, 8)}]: ${item.status}${item.classification ? ` (${item.classification})` : ""} — ${volumeText}${item.volumeOrigin ? ` [volume: ${item.volumeOrigin}]` : ""}`,
    );
  }
  console.log(lines.join("\n"));
  console.log("Summary JSON:");
  console.log(JSON.stringify(summary, null, 2));
}

const HELP_TEXT = `Usage: node scripts/import-kgr-historical-observations.mjs [flags]

Flags:
  --dry-run              Default. Parse, pre-flight, and report outcomes without writing.
  --apply                Actually write inside BEGIN IMMEDIATE ... COMMIT (rolls back on any error).
  --project-eg <id>      Egypt (2818/ar) target project. Default: SMS ${DEFAULT_PROJECT_EG}
  --project-sa <id>      Saudi Arabia (2682/ar) target project. Default: Hattrick Ksa ${DEFAULT_PROJECT_SA}
  --db <path>            SQLite database file. Default: auto-discover the largest .sqlite
                         under .wrangler/state/v3/d1/miniflare-D1DatabaseObject.
  --json <path>          Pilot results document. Default: docs/kgr/phase-kgr-1b-brightdata-live-results.json

Safety:
  - Dry-run is the default; nothing is written without --apply.
  - Pre-flight verifies both target projects exist, are unarchived, and are
    market-compatible (2818/ar and 2682/ar, or a matching rank tracking config).
  - The importer NEVER creates or modifies keyword_metrics rows.
  - supp-eg-3 (empty 0-byte HTTP 200) is excluded as UNVERIFIED_EMPTY_HTTP_200.
`;

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(HELP_TEXT);
    return null;
  }
  const dbPath = findActiveDatabaseFile(args.dbPath);
  const rawDocument = JSON.parse(fs.readFileSync(args.jsonPath, "utf8"));
  const db = new DatabaseSync(dbPath, args.apply ? {} : { readOnly: true });
  try {
    const summary = runImport(rawDocument, db, {
      projectEg: args.projectEg,
      projectSa: args.projectSa,
      writeEnabled: args.apply,
    });
    printSummary(summary, dbPath, args.jsonPath);
    return summary;
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main().catch((error) => {
    console.error(`[kgr-import:error] ${error.message}`);
    process.exit(1);
  });
}
