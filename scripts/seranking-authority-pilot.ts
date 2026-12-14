/**
 * Phase 4C — Guarded 4-Request SE Ranking URL Authority Feasibility Pilot CLI.
 *
 * SAFETY CONTRACT:
 * - `--offline-verify` (DEFAULT): read-only D1 manifest verification +
 *   in-memory 4-request protected-workflow simulation (happy path, billable
 *   failure latch, schema mismatch abort). ZERO external HTTP requests.
 * - `--execute-live --confirm-528-credit-pilot`: requires BOTH flags. Never run
 *   without explicit user confirmation. Executes at most 4 HTTP requests:
 *     1. GET  /v1/account/subscription      (0 credits — preflight)
 *     2. POST /v1/backlinks/authority       (440 credits — 44 URLs, NO mode)
 *     3. POST /v1/backlinks/refdomains/count (88 credits — 44 URLs, mode="url")
 *     4. GET  /v1/account/subscription      (0 credits — reconciliation)
 *   Forces `noRetry: true` and `maxRetries: 0`, locks immediately afterward,
 *   never persists raw payloads, never logs API keys or full fingerprints,
 *   and keeps Engine C `inactive_blocked` (`numericKd: null`).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type {
  CoherentOfflinePilotManifest,
  SerpPilotScopeInput,
} from "../src/server/lib/keyword-difficulty/independent-authority-pilot";
import type { SeRankingSubscription } from "../src/server/lib/seranking/types";

declare global {
  // oxlint-disable-next-line no-var -- required for `declare global` augmentation
  var __OPENSEO_MINIFLARE_ENV__: Record<string, unknown> | undefined;
  // oxlint-disable-next-line no-var -- required for `declare global` augmentation
  var __OPENSEO_IMPORT_META_ENV__: Record<string, unknown> | undefined;
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const WRANGLER_STATE_DIR = path.join(REPO_ROOT, ".wrangler", "state", "v3");
const D1_OBJECT_DIR = path.join(
  WRANGLER_STATE_DIR,
  "d1",
  "miniflare-D1DatabaseObject",
);
const ORG_ID = "delegated-local-admin";
const EXPECTED_ACTIVE_FP_PREFIX = "40eabf651529";
const LEGACY_EXPIRED_FP_PREFIX = "3fd8591b1c16";
const KNOWN_FLAGS = new Set([
  "help",
  "offline-verify",
  "execute-live",
  "confirm-528-credit-pilot",
]);

const CLOUDFLARE_WORKERS_GATEWAY_SHIM = `
globalThis.__OPENSEO_MINIFLARE_ENV_GATEWAY__ ??= new Proxy(
  {},
  {
    get(_target, property) {
      const backing = globalThis.__OPENSEO_MINIFLARE_ENV__;
      return backing === undefined ? undefined : Reflect.get(backing, property);
    },
    has(_target, property) {
      const backing = globalThis.__OPENSEO_MINIFLARE_ENV__;
      return backing !== undefined && Reflect.has(backing, property);
    },
    getOwnPropertyDescriptor(_target, property) {
      const backing = globalThis.__OPENSEO_MINIFLARE_ENV__;
      return backing === undefined
        ? undefined
        : Reflect.getOwnPropertyDescriptor(backing, property);
    },
    ownKeys() {
      const backing = globalThis.__OPENSEO_MINIFLARE_ENV__;
      return backing === undefined ? [] : Reflect.ownKeys(backing);
    },
  },
);
`;

function registerCloudflareWorkersGatewayShim(): void {
  const hooks = `export function resolve(specifier, context, nextResolve) {
  if (specifier === "cloudflare:workers") {
    return {
      url: "data:text/javascript,${encodeURIComponent(
        `${CLOUDFLARE_WORKERS_GATEWAY_SHIM}export const env = globalThis.__OPENSEO_MINIFLARE_ENV_GATEWAY__;export const waitUntil = () => {};export default { env, waitUntil };`,
      )}",
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}`;
  register(
    `data:text/javascript,${encodeURIComponent(hooks)}`,
    import.meta.url,
  );
}

function registerImportMetaEnvPolyfill(): void {
  globalThis.__OPENSEO_IMPORT_META_ENV__ ??= { MODE: "node-cli" };
  const srcPrefix = `${path.join(REPO_ROOT, "src")}${path.sep}`;
  const hooks = `
const SRC_PREFIX = ${JSON.stringify(srcPrefix)};
export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!url.startsWith("file:") || result.source == null) return result;
  let filePath = "";
  try { filePath = decodeURIComponent(new URL(url).pathname); } catch { return result; }
  if (!filePath.startsWith(SRC_PREFIX)) return result;
  const source = typeof result.source === "string"
    ? result.source
    : Buffer.from(result.source).toString("utf8");
  if (!source.includes("import.meta.env")) return result;
  const rewritten = source
    .split("import.meta.env")
    .join("(globalThis.__OPENSEO_IMPORT_META_ENV__ ?? { MODE: undefined })");
  return { ...result, source: rewritten };
}`;
  register(
    `data:text/javascript,${encodeURIComponent(hooks)}`,
    import.meta.url,
  );
}

function refuse(message: string): never {
  console.log(
    JSON.stringify(
      { tool: "seranking-authority-pilot", refused: true, reason: message },
      null,
      2,
    ),
  );
  process.exit(1);
}

function parseCliFlags(argv: string[]): {
  flags: Set<string>;
  unknown: string[];
} {
  const flags = new Set<string>();
  const unknown: string[] = [];
  for (const token of argv) {
    if (!token.startsWith("--") || !KNOWN_FLAGS.has(token.slice(2))) {
      unknown.push(token);
      continue;
    }
    flags.add(token.slice(2));
  }
  return { flags, unknown };
}

function findD1SqlitePath(): string {
  if (!existsSync(D1_OBJECT_DIR)) {
    throw new Error(`D1 directory not found: ${D1_OBJECT_DIR}`);
  }
  const candidates: Array<{ sqlitePath: string; rowCount: number }> = [];
  for (const entry of readdirSync(D1_OBJECT_DIR)) {
    if (!entry.endsWith(".sqlite") || entry === "metadata.sqlite") continue;
    const candidate = path.join(D1_OBJECT_DIR, entry);
    try {
      const db = new DatabaseSync(candidate, { readOnly: true });
      try {
        const hasTable = db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'serp_organic_snapshots'",
          )
          .get();
        if (hasTable === undefined) continue;
        const count = db
          .prepare("SELECT COUNT(*) AS n FROM serp_organic_snapshots")
          .get() as { n: number | bigint } | undefined;
        candidates.push({
          sqlitePath: candidate,
          rowCount:
            typeof count?.n === "bigint" ? Number(count.n) : (count?.n ?? 0),
        });
      } finally {
        db.close();
      }
    } catch {
      // skip unreadable sqlite file
    }
  }
  const best = candidates.toSorted((a, b) => b.rowCount - a.rowCount)[0];
  if (!best)
    throw new Error("No local D1 SQLite with serp_organic_snapshots found.");
  return best.sqlitePath;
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

async function loadCoherentPilotManifest(now: Date): Promise<{
  sqlitePath: string;
  manifest: CoherentOfflinePilotManifest;
  accountBindings: Array<{
    id: string;
    organizationId: string;
    status: string;
    fpPrefix: string | null;
  }>;
}> {
  const pilotModule =
    await import("../src/server/lib/keyword-difficulty/independent-authority-pilot");
  const sqlitePath = findD1SqlitePath();
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT project_id, keyword, location_code, language_code, device, position, url, run_id, observed_at
         FROM serp_organic_snapshots
         WHERE provider = 'serper'
         ORDER BY observed_at ASC, run_id ASC, position ASC`,
      )
      .all() as unknown as SnapshotRow[];
    const projects = db
      .prepare("SELECT id, name, organization_id FROM projects")
      .all() as unknown as Array<{
      id: string;
      name: string | null;
      organization_id: string;
    }>;
    const bindings = db
      .prepare(
        "SELECT id, organization_id, status, substr(account_fingerprint, 1, 12) AS fp_prefix FROM se_ranking_account_bindings ORDER BY created_at",
      )
      .all() as unknown as Array<{
      id: string;
      organization_id: string;
      status: string;
      fp_prefix: string | null;
    }>;

    const projectById = new Map(projects.map((p) => [p.id, p]));
    const rowsByScope = new Map<string, SnapshotRow[]>();
    const latestRunByScope = new Map<string, string>();
    for (const row of rows) {
      const key = `${row.project_id}|${row.keyword}|${row.location_code}|${row.language_code}|${row.device}`;
      const list = rowsByScope.get(key);
      if (list) {
        list.push(row);
        if (row.run_id > (latestRunByScope.get(key) ?? ""))
          latestRunByScope.set(key, row.run_id);
      } else {
        rowsByScope.set(key, [row]);
        latestRunByScope.set(key, row.run_id);
      }
    }

    const scopes: SerpPilotScopeInput[] = [];
    for (const [key, list] of rowsByScope) {
      const latestRun = latestRunByScope.get(key) ?? "";
      const latestRows = list.filter((r) => r.run_id === latestRun);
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
        rows: latestRows.map((r) => ({ position: r.position, url: r.url })),
      });
    }

    const manifest = pilotModule.selectCoherentOfflinePilotManifest({
      scopes: scopes.toSorted((a, b) =>
        `${a.locationCode}|${a.keyword}` < `${b.locationCode}|${b.keyword}`
          ? -1
          : 1,
      ),
      egyptScopeCount: 18,
      ksaScopeCount: 2,
      maxUniqueSpecificUrls: 100,
      evaluatedAt: now,
    });

    return {
      sqlitePath,
      manifest,
      accountBindings: bindings.map((b) => ({
        id: b.id,
        organizationId: b.organization_id,
        status: b.status,
        fpPrefix: b.fp_prefix,
      })),
    };
  } finally {
    db.close();
  }
}

function assertManifestInvariants(
  manifest: CoherentOfflinePilotManifest,
): void {
  const egyptCount = manifest.scopes.filter(
    (s) => s.locationCode === 2818,
  ).length;
  const ksaCount = manifest.scopes.filter(
    (s) => s.locationCode === 2682,
  ).length;
  if (
    manifest.scopes.length !== 20 ||
    egyptCount !== 18 ||
    ksaCount !== 2 ||
    manifest.uniqueSpecificUrlCount !== 44 ||
    manifest.rawPositionCount !== 192 ||
    manifest.rawSpecificPageRowCount !== 161
  ) {
    throw new Error(
      `Manifest mismatch: scopes=${manifest.scopes.length}, eg=${egyptCount}, ksa=${ksaCount}, urls=${manifest.uniqueSpecificUrlCount}, positions=${manifest.rawPositionCount}, specificRows=${manifest.rawSpecificPageRowCount}`,
    );
  }
}

async function runGuardedFourRequestSequence(params: {
  manifest: CoherentOfflinePilotManifest;
  apiKey: string;
  baseUrl?: string;
  baseFetch?: typeof fetch;
  organizationId: string;
  now: Date;
  minPostCompletionMs?: number;
  storage?: import("../src/server/lib/seranking/billing-reconciliation").BillingReconciliationStorage;
}) {
  const pilotBillingModule =
    await import("../src/server/lib/seranking/pilot-billing");
  const rateLimiterModule =
    await import("../src/server/lib/seranking/rateLimiter");
  const coverageModule =
    await import("../src/server/lib/keyword-difficulty/pilot-coverage-report");

  const billing =
    await pilotBillingModule.runGuardedSeRankingPilotBillingSequence({
      targets: params.manifest.batchTargetUrls,
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      baseFetch: params.baseFetch,
      organizationId: params.organizationId,
      planClass: "trial",
      minPostCompletionMs:
        params.minPostCompletionMs ??
        pilotBillingModule.SERANKING_PILOT_MIN_POST_COMPLETION_MS,
      rateLimiter: new rateLimiterModule.InMemoryRateLimiterCoordinator(50),
      ...(params.storage ? { storage: params.storage } : {}),
    });

  const coverageReport =
    billing.authorityRaw !== null && billing.refdomainsRaw !== null
      ? coverageModule.evaluateAuthorityPilotCoverage({
          manifest: params.manifest,
          authorityRawResponse: billing.authorityRaw,
          refdomainsRawResponse: billing.refdomainsRaw,
          fetchedAt: params.now.toISOString(),
          authorityFetchedAtUtc: billing.authorityCompletedAtUtc,
          refdomainsFetchedAtUtc: billing.refdomainsCompletedAtUtc,
          organizationId: params.organizationId,
        })
      : null;

  return {
    guardCounts: billing.guardCounts,
    guardTrace: billing.guardTrace,
    guardLimits: billing.guardLimits,
    guardLocked: billing.guardLocked,
    executionError: billing.executionError,
    expectedCredits: billing.expectedCredits,
    observedConsumedCredits: billing.observedConsumedCredits,
    ledgerSpendRecorded: billing.ledgerSpendRecorded,
    pendingUnitsRemaining: billing.pendingUnitsRemaining,
    reconciliation: billing.reconciliation,
    subscriptionBefore: billing.subscriptionBefore,
    subscriptionAfter: billing.subscriptionAfter,
    authorityCompletedAtUtc: billing.authorityCompletedAtUtc,
    refdomainsCompletedAtUtc: billing.refdomainsCompletedAtUtc,
    coverageReport,
    rawPayloadPersisted: false,
    secretsLogged: false,
  };
}

async function runOfflineVerify(): Promise<void> {
  registerCloudflareWorkersGatewayShim();
  registerImportMetaEnvPolyfill();
  const now = new Date();
  const { sqlitePath, manifest, accountBindings } =
    await loadCoherentPilotManifest(now);
  assertManifestInvariants(manifest);

  const creditsModule = await import("../src/server/lib/seranking/credits");
  creditsModule.resetCreditGuardState();

  const targets = manifest.batchTargetUrls;
  const happyStub: typeof fetch = async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes("/v1/account/subscription")) {
      return Response.json({
        subscription_info: {
          status: "active",
          expiraton_date: "2026-12-17 02:27:51",
          units_limit: 100000,
          units_left: happyStubCalls <= 1 ? 100000 : 99472,
        },
      });
    }
    if (url.includes("/v1/backlinks/authority")) {
      return Response.json({
        pages: targets.map((u, idx) => ({
          url: u,
          inlink_rank: idx % 5 === 0 ? 0 : 12 + (idx % 20),
          domain_inlink_rank: 30,
        })),
      });
    }
    return Response.json({
      metrics: targets.map((t, idx) => ({
        target: t,
        refdomains: idx % 7 === 0 ? 0 : 4 + idx,
      })),
    });
  };
  let happyStubCalls = 0;
  const countedHappyStub: typeof fetch = async (input, init) => {
    happyStubCalls += 1;
    return happyStub(input, init);
  };

  const billingReconModule =
    await import("../src/server/lib/seranking/billing-reconciliation");
  const happyResult = await runGuardedFourRequestSequence({
    manifest,
    apiKey: "offline-stub-key-alpha",
    baseFetch: countedHappyStub,
    organizationId: ORG_ID,
    now,
    storage: billingReconModule.createInMemoryBillingReconciliationStorage(),
  });

  // Failure-latch offline simulation: Request 2 returns HTTP 500 -> blocks Request 3 pre-dispatch & reconciles with 0 retries.
  creditsModule.resetCreditGuardState();
  const failingPostStub: typeof fetch = async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes("/v1/backlinks/authority")) {
      return new Response(JSON.stringify({ message: "upstream 500" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return Response.json({
      subscription_info: {
        status: "active",
        units_limit: 100000,
        units_left: 100000,
      },
    });
  };
  const failedResult = await runGuardedFourRequestSequence({
    manifest,
    apiKey: "offline-stub-key-beta",
    baseFetch: failingPostStub,
    organizationId: ORG_ID,
    now,
    minPostCompletionMs: 20,
    storage: billingReconModule.createInMemoryBillingReconciliationStorage(),
  });

  // Malformed schema offline simulation: Request 2 returns invalid schema -> stops Request 3 pre-dispatch.
  creditsModule.resetCreditGuardState();
  const badSchemaStub: typeof fetch = async (input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes("/v1/backlinks/authority")) {
      return Response.json({ unexpected_shape: true });
    }
    return Response.json({
      subscription_info: {
        status: "active",
        units_limit: 100000,
        units_left: 100000,
      },
    });
  };
  const badSchemaResult = await runGuardedFourRequestSequence({
    manifest,
    apiKey: "offline-stub-key-gamma",
    baseFetch: badSchemaStub,
    organizationId: ORG_ID,
    now,
    minPostCompletionMs: 20,
    storage: billingReconModule.createInMemoryBillingReconciliationStorage(),
  });

  const happyIntervalsMs = happyResult.guardTrace
    .slice(1)
    .map((entry) => entry.interRequestIntervalFromPrevCompletionMs);
  const pacingVerified =
    happyIntervalsMs.length === 3 &&
    happyIntervalsMs.every((v) => typeof v === "number" && v >= 1950);

  // localFetchedAt must be resolved from post-response completions, so it can
  // never be earlier than the actual authority/refdomains completion times.
  const localFetchedAtNotEarlierThan = (
    bound: string | null | undefined,
  ): boolean => {
    const localMs = happyResult.coverageReport
      ? Date.parse(happyResult.coverageReport.localFetchedAt)
      : Number.NaN;
    if (!Number.isFinite(localMs)) return false;
    if (bound === null || bound === undefined) return true;
    const boundMs = Date.parse(bound);
    return Number.isFinite(boundMs) ? localMs >= boundMs : true;
  };

  const checks = [
    {
      check: "manifest_20_scopes_18eg_2ksa",
      passed: manifest.scopes.length === 20,
    },
    {
      check: "manifest_44_unique_specific_urls",
      passed: manifest.uniqueSpecificUrlCount === 44,
    },
    {
      check: "manifest_192_positions_161_specific",
      passed:
        manifest.rawPositionCount === 192 &&
        manifest.rawSpecificPageRowCount === 161,
    },
    {
      check: "workflow_fits_exact_4_http_requests",
      passed:
        happyResult.guardCounts.dispatched === 4 &&
        happyResult.guardCounts.subscriptionDispatched === 2 &&
        happyResult.guardCounts.authorityDispatched === 1 &&
        happyResult.guardCounts.refdomainsDispatched === 1,
    },
    {
      check: "workflow_paces_all_4_requests_min_2000ms_post_completion",
      passed: pacingVerified,
    },
    {
      check: "workflow_reconciles_528_credits_and_ledger",
      passed:
        happyResult.observedConsumedCredits === 528 &&
        happyResult.ledgerSpendRecorded === 528 &&
        happyResult.reconciliation.status === "reconciled_exact",
    },
    {
      check: "workflow_evaluates_coverage_and_keeps_engine_c_blocked",
      passed:
        happyResult.coverageReport?.uniqueUrlCoverage.completeEvidencePct ===
          100 &&
        happyResult.coverageReport?.modelGuard.engineC === "inactive_blocked" &&
        happyResult.coverageReport?.modelGuard.numericKd === null,
    },
    {
      check: "local_fetched_at_not_earlier_than_authority_completed_at",
      passed: localFetchedAtNotEarlierThan(happyResult.authorityCompletedAtUtc),
    },
    {
      check: "local_fetched_at_not_earlier_than_refdomains_completed_at",
      passed: localFetchedAtNotEarlierThan(
        happyResult.refdomainsCompletedAtUtc,
      ),
    },
    {
      check: "coverage_measurement_timestamps_expose_post_response_completions",
      passed:
        happyResult.coverageReport?.measurementTimestamps
          .authorityFetchedAtUtc === happyResult.authorityCompletedAtUtc &&
        happyResult.coverageReport?.measurementTimestamps
          .refdomainsFetchedAtUtc === happyResult.refdomainsCompletedAtUtc,
    },
    {
      check:
        "failure_on_authority_stops_refdomains_and_reconciles_verified_uncharged",
      passed:
        failedResult.guardCounts.dispatched === 3 &&
        failedResult.guardCounts.refdomainsDispatched === 0 &&
        failedResult.ledgerSpendRecorded === 0 &&
        failedResult.reconciliation.status ===
          "reconciled_verified_uncharged" &&
        failedResult.guardCounts.billableFailureLatched,
    },
    {
      check:
        "schema_mismatch_stops_refdomains_and_reconciles_verified_uncharged",
      passed:
        badSchemaResult.guardCounts.dispatched === 3 &&
        badSchemaResult.guardCounts.refdomainsDispatched === 0 &&
        badSchemaResult.ledgerSpendRecorded === 0 &&
        badSchemaResult.reconciliation.status ===
          "reconciled_verified_uncharged",
    },
  ];

  const allPassed = checks.every((c) => c.passed);
  console.log(
    JSON.stringify(
      {
        tool: "seranking-authority-pilot",
        mode: "offline_verify",
        clock: { utcNow: now.toISOString() },
        sqlitePath,
        accountBindings,
        manifestSummary: {
          scopes: manifest.scopes.length,
          egyptScopes: 18,
          ksaScopes: 2,
          uniqueSpecificUrls: manifest.uniqueSpecificUrlCount,
          rawPositionCount: manifest.rawPositionCount,
          rawSpecificPageRowCount: manifest.rawSpecificPageRowCount,
          oldestObservedAt: manifest.oldestObservedAt,
          newestObservedAt: manifest.newestObservedAt,
        },
        checks,
        happyWorkflowSummary: {
          guardCounts: happyResult.guardCounts,
          happyIntervalsMs,
          observedConsumedCredits: happyResult.observedConsumedCredits,
          ledgerSpendRecorded: happyResult.ledgerSpendRecorded,
          authorityCompletedAtUtc: happyResult.authorityCompletedAtUtc,
          refdomainsCompletedAtUtc: happyResult.refdomainsCompletedAtUtc,
          measurementTimestamps:
            happyResult.coverageReport?.measurementTimestamps,
          sharedUrlReuse: happyResult.coverageReport?.sharedUrlReuse,
        },
        externalHttpRequestsIssued: 0,
        secretsLogged: false,
      },
      null,
      2,
    ),
  );
  if (!allPassed) process.exit(1);
}

async function runLivePilot(): Promise<void> {
  const { loadLocalEnv } = await import("./cli-utils");
  loadLocalEnv();
  registerCloudflareWorkersGatewayShim();
  registerImportMetaEnvPolyfill();
  const { getPlatformProxy } = await import("wrangler");
  const proxy = await getPlatformProxy({
    persist: { path: ".wrangler/state/v3" },
    remoteBindings: false,
  });
  globalThis.__OPENSEO_MINIFLARE_ENV__ = proxy.env as Record<string, unknown>;

  const now = new Date();
  let failed = false;
  try {
    const { manifest, accountBindings } = await loadCoherentPilotManifest(now);
    assertManifestInvariants(manifest);
    const settingsModule =
      await import("@/server/features/settings/services/SeRankingSettingsService");
    const config = await settingsModule.resolveEffectiveSeRankingConfig({
      organizationId: ORG_ID,
    });
    if (!config.configured || !config.enabled || !config.apiKey) {
      throw new Error(
        "SE Ranking config missing or disabled for delegated-local-admin.",
      );
    }
    const fpPrefix = createHash("sha256")
      .update(config.apiKey.trim())
      .digest("hex")
      .slice(0, 12);
    if (
      fpPrefix === LEGACY_EXPIRED_FP_PREFIX ||
      fpPrefix !== EXPECTED_ACTIVE_FP_PREFIX
    ) {
      throw new Error(
        `Credential fingerprint mismatch (${fpPrefix}): expected ${EXPECTED_ACTIVE_FP_PREFIX} before live pilot dispatch.`,
      );
    }

    const result = await runGuardedFourRequestSequence({
      manifest,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      organizationId: ORG_ID,
      now,
    });
    if (result.executionError !== null || result.coverageReport === null)
      failed = true;
    console.log(
      JSON.stringify(
        {
          tool: "seranking-authority-pilot",
          mode: "execute_live",
          clock: { utcNow: now.toISOString() },
          credentialResolution: {
            source: config.source,
            fpPrefix,
            matchedActiveBinding:
              accountBindings.find((b) => b.fpPrefix === fpPrefix)?.id ?? null,
          },
          ...result,
          externalHttpRequestsIssued: result.guardCounts.dispatched,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    failed = true;
    console.log(
      JSON.stringify(
        {
          tool: "seranking-authority-pilot",
          mode: "execute_live",
          error: err instanceof Error ? err.message : String(err),
          externalHttpRequestsIssued: 0,
          secretsLogged: false,
        },
        null,
        2,
      ),
    );
  } finally {
    await proxy.dispose().catch(() => {});
  }
  if (failed) process.exit(1);
}

async function main(): Promise<void> {
  const { flags, unknown } = parseCliFlags(process.argv.slice(2));
  if (unknown.length > 0) refuse(`unknown arguments: ${unknown.join(", ")}`);
  if (flags.has("help")) {
    console.log(
      "Usage: tsx scripts/seranking-authority-pilot.ts [--offline-verify | --execute-live --confirm-528-credit-pilot]",
    );
    return;
  }
  if (flags.has("execute-live")) {
    if (!flags.has("confirm-528-credit-pilot")) {
      refuse(
        "--execute-live REQUIRES --confirm-528-credit-pilot. Zero HTTP requests issued.",
      );
    }
    await runLivePilot();
    return;
  }
  await runOfflineVerify();
}

await main();
