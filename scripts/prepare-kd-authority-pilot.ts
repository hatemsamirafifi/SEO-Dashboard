/**
 * Phase 3B Part 1 — offline pilot preparation for independent URL authority.
 *
 * READ-ONLY: opens the local D1 SQLite snapshot with
 * `DatabaseSync(path, { readOnly: true })` (built-in `node:sqlite`, Node 26),
 * reads the latest cached Serper SERP snapshots, and prepares:
 *
 * - a deterministic mocked verification (in-memory payload construction only)
 *   exercising all 11 verification checks,
 * - the 20-scope coherent manifest (18 Egypt + 2 Saudi Arabia),
 * - the bounded credit budget plan (<= 100 unique specific-page URLs,
 *   <= 1200 SE Ranking credits, 3 HTTP requests).
 *
 * It NEVER issues HTTP requests to SE Ranking, Serper, Mangools,
 * DataForSEO, or any other provider: `externalHttpRequestsIssued` is
 * structurally zero because no network-capable module is used for provider
 * calls here. `seo_provider_settings.credentials` and any secret-bearing
 * columns are never selected or printed.
 *
 * Usage:
 *   pnpm exec tsx scripts/prepare-kd-authority-pilot.ts
 *   pnpm exec tsx scripts/prepare-kd-authority-pilot.ts --db /path/to/db.sqlite
 */

import process from "node:process";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  buildIndependentAuthorityPilotBudget,
  parseAndMergeIndependentAuthorityPilotBatch,
  selectCoherentOfflinePilotManifest,
  type PilotManifestScope,
  type SerpPilotScopeInput,
} from "../src/server/lib/keyword-difficulty/independent-authority-pilot";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.join(
  SCRIPT_DIR,
  "..",
  ".wrangler",
  "state",
  "v3",
  "d1",
  "miniflare-D1DatabaseObject",
  "8776b4b8f1ef4325faa1c4edcc1d76726313abcd813c380a6b567bfe699b1f34.sqlite",
);

const EGYPT_SCOPE_COUNT = 18;
const KSA_SCOPE_COUNT = 2;
// 1 subscription preflight + 1 authority batch + 1 refdomains count batch.
// Deterministic fetchedAt keeps the report reproducible run over run.
const MOCK_FETCHED_AT = "2026-12-01T12:00:00.000Z";

function parseDbArg(argv: string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--db") return argv[i + 1] ?? DEFAULT_DB_PATH;
    if (arg.startsWith("--db=")) return arg.slice("--db=".length);
  }
  return DEFAULT_DB_PATH;
}

type ScopeKey = string;

function scopeKey(row: {
  project_id: string;
  keyword: string;
  location_code: number;
  language_code: string;
  device: string;
}): ScopeKey {
  return `${row.project_id}|${row.keyword}|${row.location_code}|${row.language_code}|${row.device}`;
}

type SnapshotRow = {
  project_id: string;
  keyword: string;
  location_code: number;
  language_code: string;
  device: string;
  position: number;
  url: string;
  run_id: string;
  observed_at: string;
};

function readSerperPilotScopes(db: DatabaseSync): {
  scopes: SerpPilotScopeInput[];
  scopeCountRaw: number;
  rowCountRaw: number;
} {
  const rows = db
    .prepare(
      `SELECT project_id, keyword, location_code, language_code, device,
              position, url, run_id, observed_at
         FROM serp_organic_snapshots
        WHERE provider = 'serper'
        ORDER BY observed_at ASC, run_id ASC, position ASC`,
    )
    .all() as unknown as SnapshotRow[];

  const projectRows = db
    .prepare(`SELECT id, name, organization_id FROM projects`)
    .all() as unknown as Array<{
    id: string;
    name: string | null;
    organization_id: string;
  }>;
  const projectById = new Map(
    projectRows.map((project) => [project.id, project]),
  );

  // Group rows per scope; track the run owning the latest observed_at per
  // scope ("latest snapshot" = newest run of the scope; ties broken by the
  // lexicographically greatest run_id for determinism).
  const rowsByScope = new Map<ScopeKey, SnapshotRow[]>();
  const latestRunByScope = new Map<ScopeKey, string>();
  for (const row of rows) {
    const key = scopeKey(row);
    const existing = rowsByScope.get(key);
    if (existing) {
      existing.push(row);
      const currentLatest = latestRunByScope.get(key);
      if (currentLatest === undefined) {
        latestRunByScope.set(key, row.run_id);
      } else if (row.run_id > currentLatest) {
        latestRunByScope.set(key, row.run_id);
      }
    } else {
      rowsByScope.set(key, [row]);
      latestRunByScope.set(key, row.run_id);
    }
  }

  const scopes: SerpPilotScopeInput[] = [];
  for (const [key, scopeRows] of rowsByScope) {
    const latestRun = latestRunByScope.get(key) ?? "";
    const latestRows = scopeRows.filter((row) => row.run_id === latestRun);
    if (latestRows.length === 0) continue;
    const first = latestRows[0];
    const project = projectById.get(first.project_id);
    scopes.push({
      organizationId: project?.organization_id ?? "unknown-organization",
      projectId: first.project_id,
      projectName: project?.name ?? first.project_id,
      keyword: first.keyword,
      locationCode: first.location_code,
      languageCode: first.language_code,
      device: first.device,
      runId: first.run_id,
      observedAt: first.observed_at,
      // A scope's SERP list is never truncated: every positional row is kept.
      rows: latestRows.map((row) => ({
        position: row.position,
        url: row.url,
      })),
    });
  }

  return {
    scopes: scopes.toSorted((a, b) =>
      `${a.locationCode}|${a.keyword}` < `${b.locationCode}|${b.keyword}`
        ? -1
        : 1,
    ),
    scopeCountRaw: countDistinctScopes(rows),
    rowCountRaw: rows.length,
  };
}

function countDistinctScopes(rows: SnapshotRow[]): number {
  return new Set(rows.map(scopeKey)).size;
}

type BindingMetadata = {
  organizationId: string;
  status: string | null;
  lastValidatedAt: string | null;
};

function readSeRankingAccountBindingMetadata(
  db: DatabaseSync,
): BindingMetadata[] {
  // Metadata only — never credentials or secrets.
  const rows = db
    .prepare(
      `SELECT organization_id, status, last_validated_at
         FROM se_ranking_account_bindings
        ORDER BY organization_id ASC`,
    )
    .all() as unknown as Array<{
    organization_id: string;
    status: string | null;
    last_validated_at: string | null;
  }>;
  return rows.map((row) => ({
    organizationId: row.organization_id,
    status: row.status,
    lastValidatedAt: row.last_validated_at,
  }));
}

type ProviderSettingMetadata = {
  provider: string;
  organizationId: string;
  projectId: string | null;
  enabled: number | null;
  priority: number | null;
  circuitBreakerEnabled: number | null;
  maxRetries: number | null;
};

function readSeoProviderSettingMetadata(
  db: DatabaseSync,
): ProviderSettingMetadata[] {
  // Metadata only — `credentials` is never selected.
  const rows = db
    .prepare(
      `SELECT provider, organization_id, project_id, enabled, priority,
              circuit_breaker_enabled, max_retries
         FROM seo_provider_settings
        ORDER BY provider ASC, organization_id ASC, project_id ASC`,
    )
    .all() as unknown as Array<{
    provider: string;
    organization_id: string;
    project_id: string | null;
    enabled: number | null;
    priority: number | null;
    circuit_breaker_enabled: number | null;
    max_retries: number | null;
  }>;
  return rows.map((row) => ({
    provider: row.provider,
    organizationId: row.organization_id,
    projectId: row.project_id,
    enabled: row.enabled,
    priority: row.priority,
    circuitBreakerEnabled: row.circuit_breaker_enabled,
    maxRetries: row.max_retries,
  }));
}

// ---------------------------------------------------------------------------
// Deterministic mocked verification (all 11 checks, numericKd null)
// ---------------------------------------------------------------------------

type MockCheck = {
  id: string;
  name: string;
  passed: boolean;
  details: string;
};

function buildMockedUpstreamPayloads(batchTargetUrls: string[]): {
  authorityRawResponse: unknown;
  refdomainsRawResponse: unknown;
} {
  const urls = batchTargetUrls;
  const zeroIdx = 0;
  const missingDomainRankIdx = 1;
  const authorityOnlyIdx = 2;
  const refdomainsOnlyIdx = 3;
  const missingBothIdx = 4;
  const trackedDustIdx = 5;

  const authorityPages = urls.flatMap((url, index) => {
    if (index === refdomainsOnlyIdx) {
      // Partial: this URL appears ONLY in the refdomains response.
      return [];
    }
    if (index === missingBothIdx) {
      // Partial: this URL appears in NEITHER response.
      return [];
    }
    // tracking dust exercises exact canonical-URL matching after stripping.
    const responseUrl =
      index === trackedDustIdx ? `${url}?srsltid=MOCKED-ONLY` : url;
    return [
      {
        url: responseUrl,
        // index 0: measured zero stays numeric 0; index 1: authority value
        // present; index 2: numeric string ("7") parses to 7.
        inlink_rank:
          index === zeroIdx
            ? 0
            : index === authorityOnlyIdx
              ? "7"
              : (index * 7) % 89,
        // index 1 omits domain rank entirely -> null.
        ...(index === missingDomainRankIdx
          ? {}
          : { domain_inlink_rank: (index * 11) % 67 }),
      },
    ];
  });

  const refdomainsMetrics = urls.flatMap((url, index) => {
    if (index === authorityOnlyIdx) {
      // Partial: this URL appears ONLY in the authority response.
      return [];
    }
    if (index === missingBothIdx) {
      return [];
    }
    return [
      {
        target: url,
        refdomains:
          index === zeroIdx
            ? 0
            : index === trackedDustIdx
              ? "64" // numeric string -> 64
              : (index * 13) % 97,
      },
    ];
  });

  // Unrequested targets exercise target-mismatch reporting.
  authorityPages.push({
    url: "https://unrequested-mock.example/some-page",
    inlink_rank: 99,
    domain_inlink_rank: 99,
  });
  refdomainsMetrics.push({
    target: "https://unrequested-mock.example/some-page",
    refdomains: 9,
  });

  return {
    authorityRawResponse: { pages: authorityPages },
    refdomainsRawResponse: { metrics: refdomainsMetrics },
  };
}

function runMockedVerification(manifest: {
  scopes: PilotManifestScope[];
  batchTargetUrls: string[];
  uniqueSpecificUrlCount: number;
  warnings: string[];
}): { checks: MockCheck[]; report: Record<string, unknown> } {
  const urls = manifest.batchTargetUrls;
  if (urls.length < 6) {
    throw new Error(
      `Mock verification requires at least 6 unique specific-page URLs; manifest has ${urls.length}.`,
    );
  }
  const [
    zeroUrl,
    missingDomainRankUrl,
    authorityOnlyUrl,
    refdomainsOnlyUrl,
    missingBothUrl,
    trackedDustUrl,
  ] = urls;

  const mocked = buildMockedUpstreamPayloads(urls);
  const organizationId = manifest.scopes[0].organizationId;

  // An extra scope from a different organization exercises isolation.
  const foreignScope: PilotManifestScope = {
    organizationId: "mock-foreign-organization",
    projectId: "mock-foreign-project",
    projectName: "Foreign (mock-only)",
    keyword: "كلمة وهمية للعزل",
    locationCode: 2818,
    languageCode: "ar",
    device: "desktop",
    runId: "mock-foreign-run",
    observedAt: MOCK_FETCHED_AT,
    rows: [{ position: 1, url: "https://foreign-mock.example/page" }],
    entries: [
      {
        position: 1,
        rawUrl: "https://foreign-mock.example/page",
        canonicalUrl: "https://foreign-mock.example/page",
        urlKind: "specific_page_url",
      },
    ],
    specificPageUrls: ["https://foreign-mock.example/page"],
  };

  const merged = parseAndMergeIndependentAuthorityPilotBatch({
    organizationId,
    manifestEntries: [...manifest.scopes, foreignScope],
    authorityRawResponse: mocked.authorityRawResponse,
    refdomainsRawResponse: mocked.refdomainsRawResponse,
    fetchedAt: MOCK_FETCHED_AT,
  });

  const byUrl = new Map(
    merged.records.map((record) => [record.canonicalUrl, record]),
  );
  const zeroRec = byUrl.get(zeroUrl);
  const missingDomainRec = byUrl.get(missingDomainRankUrl);
  const authorityOnlyRec = byUrl.get(authorityOnlyUrl);
  const refdomainsOnlyRec = byUrl.get(refdomainsOnlyUrl);
  const missingBothRec = byUrl.get(missingBothUrl);
  const trackedRec = byUrl.get(trackedDustUrl);
  const foreignNeverMerged = !byUrl.has("https://foreign-mock.example/page");

  const completenessCounts: Record<string, number> = {};
  for (const record of merged.records) {
    completenessCounts[record.completeness] =
      (completenessCounts[record.completeness] ?? 0) + 1;
  }

  const checks: MockCheck[] = [];
  const addCheck = (
    id: string,
    name: string,
    passed: boolean,
    details: string,
  ) => {
    checks.push({ id, name, passed, details });
  };

  addCheck(
    "exact_url_matching",
    "Response page/target canonical URLs match requested manifest URLs exactly",
    merged.unexpectedAuthorityTargets.length === 1 &&
      merged.unexpectedRefdomainsTargets.length === 1 &&
      trackedRec !== undefined,
    `matchedAuthority=${merged.matchedAuthorityUrlCount}, matchedRefdomains=${merged.matchedRefdomainsUrlCount}, unexpected authority targets: ${JSON.stringify(merged.unexpectedAuthorityTargets)}`,
  );
  addCheck(
    "batch_deduplication",
    "Repeated SERP rows across scopes deduplicate to unique batch targets",
    merged.rawPositionCount > merged.uniqueRequestedUrlCount &&
      merged.uniqueRequestedUrlCount === manifest.uniqueSpecificUrlCount,
    `rawPositionCount=${merged.rawPositionCount}, uniqueRequestedUrlCount=${merged.uniqueRequestedUrlCount}`,
  );
  addCheck(
    "page_authority",
    "inlink_rank values flow through for all matched authority pages",
    merged.records.every(
      (record) =>
        record.inlinkRank === null || Number.isFinite(record.inlinkRank),
    ) && authorityOnlyRec?.inlinkRank === 7,
    `authority pages parsed=${merged.authorityPageCount}, matched=${merged.matchedAuthorityUrlCount}`,
  );
  addCheck(
    "domain_authority",
    "domain_inlink_rank values flow through (missing stays null)",
    missingDomainRec?.domainInlinkRank === null &&
      merged.records.every(
        (record) =>
          record.domainInlinkRank === null ||
          Number.isFinite(record.domainInlinkRank),
      ),
    `domainAuthorityUrl: domainInlinkRank=${String(missingDomainRec?.domainInlinkRank)}`,
  );
  addCheck(
    "referring_domains",
    "refdomains counts flow through for matched targets",
    merged.matchedRefdomainsUrlCount > 0 &&
      merged.records.every(
        (record) =>
          record.refDomains === null || Number.isFinite(record.refDomains),
      ),
    `refdomains items parsed=${merged.refdomainsItemCount}, matched=${merged.matchedRefdomainsUrlCount}`,
  );
  addCheck(
    "numeric_zero_preserved",
    "Measured 0 stays numeric 0 (never coerced to null)",
    zeroRec?.inlinkRank === 0 && zeroRec?.refDomains === 0,
    `zeroUrl inlinkRank=${String(zeroRec?.inlinkRank)}, refDomains=${String(zeroRec?.refDomains)}`,
  );
  addCheck(
    "missing_values_null",
    "Missing measurements stay null (never fabricated as 0)",
    missingDomainRec?.domainInlinkRank === null &&
      missingBothRec?.inlinkRank === null &&
      missingBothRec?.refDomains === null,
    `missingDomainRankUrl domainInlinkRank=${String(missingDomainRec?.domainInlinkRank)}, missingBothAuthorityUrl inlinkRank=${String(missingBothRec?.inlinkRank)}`,
  );
  addCheck(
    "response_target_mismatch",
    "Unrequested response targets are reported, never silently merged",
    merged.unexpectedAuthorityTargets.length === 1 &&
      merged.unexpectedRefdomainsTargets.length === 1 &&
      merged.unexpectedAuthorityTargets[0] ===
        "https://unrequested-mock.example/some-page" &&
      merged.unexpectedRefdomainsTargets[0] ===
        "https://unrequested-mock.example/some-page",
    `unexpectedAuthorityTargets=${JSON.stringify(merged.unexpectedAuthorityTargets)}, unexpectedRefdomainsTargets=${JSON.stringify(merged.unexpectedRefdomainsTargets)}`,
  );
  addCheck(
    "partial_responses_detected",
    "Partial upstream responses are detected per URL",
    merged.missingAuthorityUrls.includes(refdomainsOnlyUrl) &&
      merged.missingAuthorityUrls.includes(missingBothUrl) &&
      merged.missingRefdomainsUrls.includes(authorityOnlyUrl) &&
      merged.missingRefdomainsUrls.includes(missingBothUrl),
    `missingAuthorityUrls=${merged.missingAuthorityUrls.length}, missingRefdomainsUrls=${merged.missingRefdomainsUrls.length}, completeness=${JSON.stringify(completenessCounts)}`,
  );
  addCheck(
    "provider_provenance",
    "Batch provenance records the correct endpoints and metric system",
    merged.provenance.provider === "seranking" &&
      merged.provenance.authorityEndpoint === "/v1/backlinks/authority" &&
      merged.provenance.refdomainsEndpoint ===
        "/v1/backlinks/refdomains/count" &&
      merged.provenance.metricSystem === "seranking_inlink_rank" &&
      JSON.stringify(merged.provenance.notEquivalentTo) ===
        JSON.stringify(["moz_pa", "moz_da", "mangools_lps"]),
    "provenance verified (seranking_inlink_rank; not equivalent to moz_pa|moz_da|mangools_lps)",
  );
  addCheck(
    "organization_isolation",
    "Scopes from a different organization are excluded from the merge",
    merged.skippedWrongOrgCount === 1 && foreignNeverMerged,
    `skippedWrongOrgCount=${merged.skippedWrongOrgCount}, foreignScopeNeverMerged=${String(foreignNeverMerged)}`,
  );

  const report: Record<string, unknown> = {
    transport: "in-memory mocked payload construction only (no network)",
    fetchedAt: merged.fetchedAt,
    checksTotal: checks.length,
    checksPassed: checks.filter((check) => check.passed).length,
    verificationPassed: checks.every((check) => check.passed),
    results: checks,
    completenessCounts,
    engineCStateFromMerge: {
      engineCStatus: merged.engineCStatus, // "inactive_blocked"
      numericKd: merged.numericKd, // null
      activationAllowed: merged.activationAllowed, // false
    },
    provenance: merged.provenance,
  };
  return { checks, report };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const dbPath = parseDbArg(process.argv.slice(2));
  const absoluteDbPath = path.resolve(dbPath);

  // Read-only handle: SQLite refuses any write against this connection.
  const db = new DatabaseSync(absoluteDbPath, { readOnly: true });

  const serper = readSerperPilotScopes(db);
  if (serper.scopes.length === 0) {
    throw new Error(
      `No provider='serper' snapshots found in ${absoluteDbPath}; nothing to pilot.`,
    );
  }

  const manifest = selectCoherentOfflinePilotManifest({
    scopes: serper.scopes,
    egyptScopeCount: EGYPT_SCOPE_COUNT,
    ksaScopeCount: KSA_SCOPE_COUNT,
    evaluatedAt: new Date(process.env.PILOT_EVALUATED_AT ?? Date.now()),
  });

  const budget = buildIndependentAuthorityPilotBudget({
    uniqueUrlCount: manifest.uniqueSpecificUrlCount,
  });

  const { report: verificationReport } = runMockedVerification({
    scopes: manifest.scopes,
    batchTargetUrls: manifest.batchTargetUrls,
    uniqueSpecificUrlCount: manifest.uniqueSpecificUrlCount,
    warnings: manifest.warnings,
  });

  const ksaScopeCount = manifest.scopes.filter(
    (scope) => scope.locationCode === manifest.ksaLocationCode,
  ).length;
  const egyptScopeCount = manifest.scopes.filter(
    (scope) => scope.locationCode === manifest.egyptLocationCode,
  ).length;

  const report = {
    script: "prepare-kd-authority-pilot",
    purpose:
      "Phase 3B Part 1 — offline Engine C independent-authority pilot preparation (mocked verification only)",
    generatedAt: new Date().toISOString(),
    externalHttpRequestsIssued: 0,
    engineCState: {
      engineCStatus: "inactive_blocked",
      numericKd: null,
      activationAllowed: false,
      licensingGateStatus: "blocked_pending_written_confirmation",
      numericEstimatedKdGenerated: false,
    },
    database: {
      path: absoluteDbPath,
      readOnly: true,
      sqliteEngine: "node:sqlite DatabaseSync (readOnly: true)",
      serperSnapshotRowsTotal: serper.rowCountRaw,
      serperScopesTotal: serper.scopeCountRaw,
    },
    seRankingNote:
      "No SE Ranking/Serper/Mangools/DataForSEO endpoint is contacted by this script.",
    environment: {
      serankingApiKeyPresent: Boolean(process.env.SERANKING_API_KEY),
      creditCapEnvVarsPresent: {
        SERANKING_REQUEST_CREDIT_CAP: Boolean(
          process.env.SERANKING_REQUEST_CREDIT_CAP,
        ),
        SERANKING_MONTHLY_CREDIT_CAP: Boolean(
          process.env.SERANKING_MONTHLY_CREDIT_CAP,
        ),
        SERANKING_KEYWORD_RESEARCH_CREDIT_CAP: Boolean(
          process.env.SERANKING_KEYWORD_RESEARCH_CREDIT_CAP,
        ),
      },
      accountBindingsMetadata: readSeRankingAccountBindingMetadata(db),
      providerSettingsMetadata: readSeoProviderSettingMetadata(db),
    },
    manifest: {
      inputScopeCount: manifest.inputScopeCount,
      scopeCount: manifest.scopes.length,
      egyptScopeCount,
      ksaScopeCount,
      plannedCounts: { egypt: EGYPT_SCOPE_COUNT, ksa: KSA_SCOPE_COUNT },
      selectionComplete: manifest.selectionComplete,
      rawPositionCount: manifest.rawPositionCount,
      rawSpecificPageRowCount: manifest.rawSpecificPageRowCount,
      uniqueSpecificUrlCount: manifest.uniqueSpecificUrlCount,
      maxUniqueUrls: 100,
      skippedRootUrlCount: manifest.skippedRootUrlCount,
      skippedInvalidUrlCount: manifest.skippedInvalidUrlCount,
      oldestObservedAt: manifest.oldestObservedAt,
      newestObservedAt: manifest.newestObservedAt,
      minAgeDays: manifest.minAgeDays,
      maxAgeDays: manifest.maxAgeDays,
      isHistoricalNonContemporaneous: manifest.isHistoricalNonContemporaneous,
      warnings: manifest.warnings,
      scopes: manifest.scopes.map((scope) => ({
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        projectName: scope.projectName,
        keyword: scope.keyword,
        locationCode: scope.locationCode,
        languageCode: scope.languageCode,
        device: scope.device,
        runId: scope.runId,
        observedAt: scope.observedAt,
        rowCount: scope.entries.length,
        specificPageUrlCount: scope.specificPageUrls.length,
      })),
    },
    budget,
    mockedVerification: verificationReport,
  };

  db.close();

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main();
